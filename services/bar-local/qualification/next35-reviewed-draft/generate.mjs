// Build a qualification-only overlay of the existing forecast draft command.
// This never installs a migration or grants a runtime function.
import { readFile, writeFile } from 'node:fs/promises'
const source = await readFile(new URL('../next35-forecast-integration/candidate.sql', import.meta.url), 'utf8')
const start = source.indexOf('CREATE FUNCTION bar_local.cmd_stock_forecast_draft_save(')
const end = source.indexOf('\n$$;', start) + 4
if (start < 0 || end < 4) throw Error('Forecast draft command missing.')
let command = source.slice(start, end)
function replaceOnce(from, to) {
  if (command.split(from).length !== 2) throw Error('Unexpected forecast command shape: ' + from)
  command = command.replace(from, () => to)
}
replaceOnce('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
replaceOnce("  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');", `  PERFORM bar_local.assert_owner_addon('bar_stock_purchasing_pro');
  IF c.role<>'owner' THEN
    PERFORM bar_local.raise_business('CAPABILITY_DENIED','Only the owner may confirm a reviewed draft.'); END IF;`)
replaceOnce("    SELECT * INTO r FROM bar_local.stock_forecast_reviews", `    IF jsonb_typeof(e->'payload') IS DISTINCT FROM 'object'
      OR e->'payload'->'owner_confirmed' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(e->'payload'->'review_id') IS DISTINCT FROM 'string'
      OR coalesce(e->'payload'->>'review_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR EXISTS(SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(e->'payload')='object'
        THEN e->'payload' ELSE '{}'::jsonb END) k WHERE k NOT IN ('review_id','owner_confirmed'))
    THEN PERFORM bar_local.raise_business('REVIEW_REQUIRED','Confirm the exact reviewed draft before saving.'); END IF;
    SELECT * INTO r FROM bar_local.stock_forecast_reviews`)
replaceOnce("    result:=jsonb_build_object('draft_id',draft.id", `    INSERT INTO bar_local.stock_forecast_draft_revisions
      (draft_id,version,review_id,operation_id,owner_staff_id,source_watermark,lines)
      VALUES(draft.id,draft.version,r.id,(e->>'operation_id')::uuid,c.staff_id,r.source_watermark,r.lines);
    result:=jsonb_build_object('draft_id',draft.id`)
replaceOnce("(e->>'operation_id')::uuid,NULL,result);",
  "(e->>'operation_id')::uuid,NULL,result||jsonb_build_object('review_id',r.id,'owner_confirmed',true,'source_watermark',r.source_watermark));")
const header = `-- UNINSTALLED NEXT35 overlay. Requires the forecast integration and its
-- observation candidates. The live-till fence remains fail-closed.
CREATE TABLE bar_local.stock_forecast_draft_revisions (
  draft_id uuid NOT NULL REFERENCES bar_local.stock_forecast_drafts(id),
  version integer NOT NULL CHECK (version>0),
  review_id uuid NOT NULL UNIQUE REFERENCES bar_local.stock_forecast_reviews(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES bar_local.operations(operation_id),
  owner_staff_id uuid NOT NULL REFERENCES bar_local.staff(id),
  source_watermark bigint NOT NULL CHECK (source_watermark>=0),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (draft_id,version)
);
CREATE TRIGGER stock_forecast_draft_revision_immutable BEFORE UPDATE OR DELETE
  ON bar_local.stock_forecast_draft_revisions FOR EACH ROW
  EXECUTE FUNCTION bar_local.stock_observation_immutable();
ALTER TABLE bar_local.stock_forecast_draft_revisions OWNER TO bar_local_migrator;
REVOKE ALL ON bar_local.stock_forecast_draft_revisions FROM PUBLIC,bar_local_runtime;

`
const output = header + command + `
ALTER FUNCTION bar_local.cmd_stock_forecast_draft_save(text,uuid,jsonb,text,text) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.cmd_stock_forecast_draft_save(text,uuid,jsonb,text,text) FROM PUBLIC,bar_local_runtime;
`
const file = new URL('./candidate.sql', import.meta.url)
if (process.argv.includes('--check')) {
  if ((await readFile(file, 'utf8')).replace(/\r\n/g, '\n') !== output.replace(/\r\n/g, '\n')) {
    throw Error('Reviewed draft overlay differs from its source.')
  }
} else {
  await writeFile(file, output, { flag: 'wx' })
}
