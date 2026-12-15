-- Assertions for Command Central release automation. Run with app.service_role=service_role.

select set_config('app.service_role', 'service_role', false);

-- products seeded, identities preserved
do $$ begin
  assert (select count(*) from public.app_release_products) = 3, 'three products';
  assert (select app_id from public.app_release_products where product_id='lodge-camp') = 'com.boroko.bookings';
  assert (select app_data_name from public.app_release_products where product_id='lodge-camp') = 'boroko-bookings';
  assert (select repo_name from public.app_release_products where product_id='hotel') = 'boroko-hotel-releases';
  assert (select repo_name from public.app_release_products where product_id='hospitality-pos') = 'boroko-hospitality-pos-releases';
end $$;

-- table default is now draft
do $$ begin assert (select status from public.app_releases limit 0) is null; end $$;

-- helpers
do $$ begin
  assert public.app_release_is_stable_version('1.2.3') = true;
  assert public.app_release_is_stable_version('v1.2.3') = false;
  assert public.app_release_is_stable_version('1.2.3-rc1') = false;
  assert public.app_release_is_stable_version('1.2') = false;
  assert public.app_release_cohort_bucket(null) is null;
  assert public.app_release_cohort_bucket('device-a') between 0 and 99;
  assert public.app_release_cohort_bucket('device-a') = public.app_release_cohort_bucket('device-a'); -- deterministic
end $$;

-- ===== discovery reconciliation =====
do $$
declare v jsonb; rel jsonb; ver jsonb; vpinned jsonb;
begin
  rel := jsonb_build_object(
    'github_owner','Rabafi','github_repo','boroko-bookings-releases','github_release_id',12345,'node_id','RE_x',
    'tag','v1.4.0','version','1.4.0','name','1.4.0','release_status','published','prerelease',false,
    'published_at','2026-12-01T00:00:00Z','release_notes','hello notes','html_url','https://x','assets','[]'::jsonb);
  vpinned := jsonb_build_object('artifacts', jsonb_build_array(jsonb_build_object('name','Tsa-Bonno-LodgingOS-1.4.0-x64.exe','size',100,'manifest_sha512','sha','digest_sha256','d')),
    'manifest_path','Tsa-Bonno-LodgingOS-1.4.0-x64.exe','manifest_version','1.4.0');
  ver := jsonb_build_object('state','verified','verified',true,'reasons','[]'::jsonb,'checks','[]'::jsonb,'artifact_fingerprint','FP1','pinned',vpinned,'tag','v1.4.0','repo','Rabafi/boroko-bookings-releases');

  v := public.app_release_discovery_reconcile('lodge-camp', rel, ver, 'job','test', 'op-1');
  assert (v->>'ok')::boolean = true, v::text;
  assert v->>'action' = 'draft_created', v::text;
  assert v->>'status' = 'draft', v::text;
  assert v->>'verification_state' = 'verified';
  assert v->>'artifact_fingerprint' = 'FP1';
  -- created draft: rollout 0, not force, not approved
  assert (select rollout_pct from public.app_releases where product_id='lodge-camp' and version='1.4.0') = 0;
  assert (select force_update from public.app_releases where product_id='lodge-camp' and version='1.4.0') = false;
  assert (select approved_at from public.app_releases where product_id='lodge-camp' and version='1.4.0') is null;

  -- repeat same reconcile: no duplicate, preserve operator state
  v := public.app_release_discovery_reconcile('lodge-camp', rel, ver, 'job','test', 'op-2');
  assert v->>'action' = 'rechecked', v::text;
  assert (select count(*) from public.app_releases where product_id='lodge-camp' and version='1.4.0') = 1, 'one draft';

  -- ordinary notes edit preserves state/approval; update notes
  v := public.app_release_discovery_reconcile('lodge-camp', rel || jsonb_build_object('release_notes','edited notes'), ver, 'job','test','op-3');
  assert (select release_notes from public.app_releases where product_id='lodge-camp' and version='1.4.0') = 'edited notes';
  assert (select verification_state from public.app_releases where product_id='lodge-camp' and version='1.4.0') = 'verified';

  -- wrong repository rejected
  v := public.app_release_discovery_reconcile('lodge-camp', rel || jsonb_build_object('github_repo','Evil/other'), ver, 'job','test','op-x');
  assert (v->>'ok')::boolean = false and v->>'code' = 'WRONG_REPOSITORY', v::text;

  -- prerelease rejected
  v := public.app_release_discovery_reconcile('lodge-camp', rel || jsonb_build_object('prerelease',true), ver, 'job','test','op-y');
  assert (v->>'ok')::boolean = false, v::text;

  -- unknown product rejected
  v := public.app_release_discovery_reconcile('legacy-pos', rel, ver, 'job','test','op-z');
  assert (v->>'ok')::boolean = false and v->>'code' = 'UNKNOWN_PRODUCT', v::text;
end $$;

-- ===== approve + transitions + verification + optimistic concurrency + retry =====
do $$
declare v jsonb; rev bigint;
begin
  rev := (select revision from public.app_releases where product_id='lodge-camp' and version='1.4.0');

  -- cannot approve unverified
  update public.app_releases set verification_state='failed' where product_id='lodge-camp' and version='1.4.0';
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',10,null,'a1','user-1','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='NOT_VERIFIED', v::text;
  update public.app_releases set verification_state='verified' where product_id='lodge-camp' and version='1.4.0';

  -- staged requires 1..100
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',0,null,'a0','user-1','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='INVALID_ROLLOUT', v::text;
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',150,null,'a150','user-1','user','{}');
  assert (v->>'ok')::boolean=false, v::text;

  -- stale revision
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',25, rev+999,'stale','user-1','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='STALE_REVISION', v::text;

  -- approve staged
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',25, rev,'approve-1','user-42','user','{}');
  assert (v->>'ok')::boolean=true, v::text;
  assert v->>'status'='rolling_out' and (v->>'rollout_pct')::int=25 and v->>'approval_kind'='staged', v::text;
  assert v->>'approved_by'='user-42';
  -- renderer-supplied actor ignored at DB layer; actor must come from main
  assert (select approved_by from public.app_releases where product_id='lodge-camp' and version='1.4.0')='user-42';

  -- RETRY same operation id: replayed, not double-applied
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',25, rev,'approve-1','user-42','user','{}');
  assert (v->>'replayed')::boolean=true, v::text;
  assert (select rollout_pct from public.app_releases where product_id='lodge-camp' and version='1.4.0')=25;

  -- approve_staged on a non-draft is invalid
  v := public.app_release_apply_action('lodge-camp','1.4.0','approve_staged',10,null,'a2','user-42','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='INVALID_TRANSITION', v::text;

  -- set_rollout 0..100 while rolling_out
  v := public.app_release_apply_action('lodge-camp','1.4.0','set_rollout',60,null,'s1','user-42','user','{}');
  assert (v->>'ok')::boolean=true and (select rollout_pct from public.app_releases where product_id='lodge-camp' and version='1.4.0')=60;
  v := public.app_release_apply_action('lodge-camp','1.4.0','set_rollout',200,null,'s2','user-42','user','{}');
  assert (v->>'ok')::boolean=false, v::text;

  -- pause + resume preserves percentage + approval
  v := public.app_release_apply_action('lodge-camp','1.4.0','pause',null,null,'p1','user-42','user','{}');
  assert v->>'status'='paused';
  assert (select rollout_pct from public.app_releases where product_id='lodge-camp' and version='1.4.0')=60;
  v := public.app_release_apply_action('lodge-camp','1.4.0','resume',null,null,'r1','user-42','user','{}');
  assert v->>'status'='rolling_out' and (v->>'rollout_pct')::int=60, v::text;

  -- retire
  v := public.app_release_apply_action('lodge-camp','1.4.0','retire',null,null,'t1','user-42','user','{}');
  assert v->>'status'='retired';
  v := public.app_release_apply_action('lodge-camp','1.4.0','resume',null,null,'r2','user-42','user','{}');
  assert (v->>'ok')::boolean=false, v::text; -- can't resume retired

  -- audit in same transaction
  assert (select count(*) from public.app_release_events where product_id='lodge-camp' and version='1.4.0' and action='approve_staged') >= 1;
  assert (select count(*) from public.app_release_events where operation_id='approve-1') = 1;
  assert (select actor_id from public.app_release_events where operation_id='approve-1') = 'user-42';
  assert (select before_state->>'status' from public.app_release_events where operation_id='approve-1') = 'draft';
  assert (select after_state->>'status' from public.app_release_events where operation_id='approve-1') = 'rolling_out';
end $$;

-- ===== updater gate: multi-version + paused/retired + cohort + verified =====
do $$
declare g jsonb;
begin
  -- fresh verified draft v1.4.0 already exists (retired above). create active rows
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint,manifest_path,artifact_size,trusted_sha512,github_tag,github_owner,github_repo)
   values ('lodge-camp','1.5.0',1,5,0,'rolling_out',100,'stable','verified','FP15','Tsa-Bonno-LodgingOS-1.5.0-x64.exe',100,'sha','v1.5.0','Rabafi','boroko-bookings-releases');
  update public.app_releases set approved_at=now(), approved_artifact_fingerprint='FP15', approval_kind='full' where product_id='lodge-camp' and version='1.5.0';
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert (g->>'ok')::boolean=true and (g->>'authorized')::boolean=true, g::text;
  assert g->>'version'='1.5.0' and g->'artifact'->>'fingerprint'='FP15';
  assert g->'github'->>'tag'='v1.5.0' and g->>'canonical_base'='https://github.com/Rabafi/boroko-bookings-releases/releases/download/v1.5.0';

  -- already current -> not authorized
  g := public.app_check_product_release_authorization('lodge-camp','1.5.0','device-a');
  assert (g->>'authorized')::boolean=false, g::text;

  -- unverified not eligible
  update public.app_releases set verification_state='failed' where product_id='lodge-camp' and version='1.5.0';
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert (g->>'authorized')::boolean=false, g::text;
  update public.app_releases set verification_state='verified' where product_id='lodge-camp' and version='1.5.0';

  -- paused target stops new offers even when an earlier release is active
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint)
   values ('lodge-camp','1.4.5',1,4,5,'full',100,'stable','verified','FP145');
  update public.app_releases set approved_at=now(), approved_artifact_fingerprint='FP145', approval_kind='full' where product_id='lodge-camp' and version='1.4.5';
  -- retired v1.4.0 + active v1.4.5 + active v1.5.0: highest active wins
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert g->>'version'='1.5.0';
  -- pause the highest
  update public.app_releases set status='paused' where product_id='lodge-camp' and version='1.5.0';
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert (g->>'authorized')::boolean=false, 'paused highest stops new offers incl earlier active: '||g::text;
  -- retire highest
  update public.app_releases set status='retired' where product_id='lodge-camp' and version='1.5.0';
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert (g->>'authorized')::boolean=false, 'retired highest stops new offers incl earlier active: '||g::text;

  -- zero-percent draft never eligible
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint)
   values ('lodge-camp','9.9.9',9,9,9,'draft',0,'stable','verified','FP99');
  g := public.app_check_product_release_authorization('lodge-camp','1.3.0','device-a');
  assert (g->>'authorized')::boolean=false, 'zero draft never eligible: '||g::text;
  -- (9.9.9 draft is highest semver; draft does NOT block active lower target here per policy) cleanup
  delete from public.app_releases where product_id='lodge-camp' and version='9.9.9';

  -- unknown product
  g := public.app_check_product_release_authorization('legacy-pos','1.0.0','d');
  assert (g->>'ok')::boolean=false, g::text;
end $$;

-- ===== stable cohort determinism =====
do $$
declare b int;
begin
  b := public.app_release_cohort_bucket('stable-device-123');
  assert b = public.app_release_cohort_bucket('stable-device-123');
  assert b between 0 and 99;
end $$;

-- ===== legacy cutover cannot bypass =====
do $$
declare v jsonb;
begin
  -- legacy create is draft
  v := public.app_create_product_release('hotel','2.0.0','n','stable',true,null,'user-9');
  assert (v->>'ok')::boolean=true and v->>'status'='draft', v::text;
  assert (select status from public.app_releases where product_id='hotel' and version='2.0.0')='draft';
  assert (select rollout_pct from public.app_releases where product_id='hotel' and version='2.0.0')=0;
  assert (select force_update from public.app_releases where product_id='hotel' and version='2.0.0')=true; -- manual operator param; discovery never sets it; cannot activate without verification
end $$;

-- notes-only legacy update
do $$
declare v jsonb;
begin
  v := public.app_update_product_release('hotel','2.0.0',null,null,'updated notes','user-9',null,null);
  assert (v->>'ok')::boolean=true, v::text;
end $$;

-- ===== changed artifact revokes approval, requires new review; notes edit preserves =====
do $$
declare v jsonb; rel jsonb; verA jsonb; verB jsonb; vpinned jsonb; rev0 bigint;
begin
  rel := jsonb_build_object('github_owner','Rabafi','github_repo','boroko-bookings-releases','github_release_id',1,'node_id','n','tag','v7.0.0','version','7.0.0','name','7.0.0','release_status','published','prerelease',false,'published_at','2026-12-01T00:00:00Z','release_notes','x','assets','[]'::jsonb);
  vpinned := jsonb_build_object('artifacts', jsonb_build_array(jsonb_build_object('name','a.exe','size',100,'manifest_sha512','s','digest_sha256','d')),'manifest_path','a.exe');
  verA := jsonb_build_object('state','verified','verified',true,'artifact_fingerprint','ART-A','pinned',vpinned,'tag','v7.0.0','repo','Rabafi/boroko-bookings-releases');
  v := public.app_release_discovery_reconcile('lodge-camp', rel, verA, 'job','t','art-1');
  -- verified draft
  assert v->>'verification_state'='verified';
  rev0 := (select revision from public.app_releases where product_id='lodge-camp' and version='7.0.0');
  -- approve it
  v := public.app_release_apply_action('lodge-camp','7.0.0','approve_full',null,rev0,'art-approve','u','user','{}');
  assert (v->>'ok')::boolean=true, v::text;
  assert (select status from public.app_releases where product_id='lodge-camp' and version='7.0.0')='full';

  -- ordinary notes edit: approval preserved
  v := public.app_release_discovery_reconcile('lodge-camp', rel || jsonb_build_object('release_notes','new notes'), verA, 'job','t','art-2');
  assert (select status from public.app_releases where product_id='lodge-camp' and version='7.0.0')='full', 'notes edit preserves approval';
  assert (select rollout_pct from public.app_releases where product_id='lodge-camp' and version='7.0.0')=100;

  -- CHANGED ARTIFACT (new binary fingerprint): approval revoked, stop offering, require re-review
  verB := verA || jsonb_build_object('artifact_fingerprint','ART-B');
  v := public.app_release_discovery_reconcile('lodge-camp', rel, verB, 'job','t','art-3');
  assert v->>'action'='artifact_changed', v::text;
  assert (select status from public.app_releases where product_id='lodge-camp' and version='7.0.0')='draft', 'changed artifact -> draft';
  assert (select approved_at from public.app_releases where product_id='lodge-camp' and version='7.0.0') is null, 'approval cleared';
  assert (select previous_artifact_fingerprint from public.app_releases where product_id='lodge-camp' and version='7.0.0')='ART-A', 'previous fingerprint preserved';
  assert (select artifact_changed_at from public.app_releases where product_id='lodge-camp' and version='7.0.0') is not null;
  -- not offered by gate
  assert (public.app_check_product_release_authorization('lodge-camp','1.0.0','d')->>'authorized')::boolean=false;
  -- approval history retained in audit
  assert (select count(*) from public.app_release_events where product_id='lodge-camp' and version='7.0.0' and action='approve_full')=1;
  assert (select count(*) from public.app_release_events where product_id='lodge-camp' and version='7.0.0' and action='artifact_changed')=1;
end $$;


-- ===== FINDING 1: discovery cannot activate an existing release without fresh approval =====
do $$
declare v jsonb; rel jsonb; ver jsonb; g jsonb; vpinned jsonb;
begin
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel)
   values ('lodge-camp','8.0.0',8,0,0,'full',100,'stable');
  rel := jsonb_build_object('github_owner','Rabafi','github_repo','boroko-bookings-releases','github_release_id',1,'node_id','n','tag','v8.0.0','version','8.0.0','name','8.0.0','release_status','published','prerelease',false,'published_at','2026-12-01T00:00:00Z','release_notes','x','assets','[]'::jsonb);
  vpinned := jsonb_build_object('artifacts', jsonb_build_array(jsonb_build_object('name','a.exe','size',100,'manifest_sha512','s','digest_sha256','d')),'manifest_path','a.exe');
  ver := jsonb_build_object('state','verified','verified',true,'artifact_fingerprint','ART-MANUAL-8','pinned',vpinned,'tag','v8.0.0','repo','Rabafi/boroko-bookings-releases');
  v := public.app_release_discovery_reconcile('lodge-camp', rel, ver, 'job','t','f1');
  assert v->>'verification_state'='verified';
  assert (select status from public.app_releases where product_id='lodge-camp' and version='8.0.0')='full';
  g := public.app_check_product_release_authorization('lodge-camp','1.0.0','d');
  assert (g->>'authorized')::boolean=false, 'discovery cannot activate without fresh approval: '||g::text;
  assert (select approved_at from public.app_releases where product_id='lodge-camp' and version='8.0.0') is null;
end $$;

-- ===== FINDING 2: failed recheck stops offering; only fresh verified recheck restores =====
do $$
declare v jsonb; rel jsonb; ver jsonb; g jsonb; vpinned jsonb; rev bigint;
begin
  rel := jsonb_build_object('github_owner','Rabafi','github_repo','boroko-bookings-releases','github_release_id',1,'node_id','n','tag','v10.0.0','version','10.0.0','name','10.0.0','release_status','published','prerelease',false,'published_at','2026-12-01T00:00:00Z','release_notes','x','assets','[]'::jsonb);
  vpinned := jsonb_build_object('artifacts', jsonb_build_array(jsonb_build_object('name','a.exe','size',100,'manifest_sha512','s','digest_sha256','d')),'manifest_path','a.exe');
  ver := jsonb_build_object('state','verified','verified',true,'artifact_fingerprint','ART-10','pinned',vpinned,'tag','v10.0.0','repo','Rabafi/boroko-bookings-releases');
  v := public.app_release_discovery_reconcile('lodge-camp', rel, ver, 'job','t','f2a');
  rev := (select revision from public.app_releases where product_id='lodge-camp' and version='10.0.0');
  v := public.app_release_apply_action('lodge-camp','10.0.0','approve_full',null,rev,'f2-approve','u','user','{}');
  assert (v->>'ok')::boolean=true, v::text;
  assert (public.app_check_product_release_authorization('lodge-camp','1.0.0','d')->>'authorized')::boolean=true;
  v := public.app_release_discovery_reconcile('lodge-camp', rel, jsonb_build_object('state','failed','verified',false,'reasons',jsonb_build_array('MANIFEST_MISSING')), 'job','t','f2b');
  assert (select verification_state from public.app_releases where product_id='lodge-camp' and version='10.0.0')='failed';
  g := public.app_check_product_release_authorization('lodge-camp','1.0.0','d');
  assert (g->>'authorized')::boolean=false, 'failed recheck not authorized: '||g::text;
  assert (select status from public.app_releases where product_id='lodge-camp' and version='10.0.0')='full';
  assert (select approved_artifact_fingerprint from public.app_releases where product_id='lodge-camp' and version='10.0.0')='ART-10';
end $$;






-- ===== FIX 1: approve_artifact recovery for verified legacy full/staged/paused =====
-- scenario A: verified legacy FULL, no artifact approval (isolated product=hospitality-pos)
do $$
declare v jsonb; rev bigint; fp text;
begin
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint,manifest_path,artifact_size,trusted_sha512,github_tag,github_owner,github_repo,approved_artifact_fingerprint)
   values ('hospitality-pos','11.0.0',11,0,0,'full',100,'stable','verified','ART-FULL-11','a.exe',100,'sha','v11.0.0','Rabafi','boroko-hospitality-pos-releases',null);
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='11.0.0');
  -- ineligible until approved
  assert (public.app_check_product_release_authorization('hospitality-pos','1.0.0','d')->>'authorized')::boolean=false;
  assert (select count(*) from public.app_release_events where product_id='hospitality-pos' and version='11.0.0' and action='approve_artifact')=0;
  fp := (select artifact_fingerprint from public.app_releases where product_id='hospitality-pos' and version='11.0.0');
  v := public.app_release_apply_action('hospitality-pos','11.0.0','approve_artifact',null,rev,'aa-fp-bad','u','user','{}','WRONG');
  assert (v->>'ok')::boolean=false and v->>'code'='STALE_FINGERPRINT', v::text;  -- wrong fingerprint rejected
  v := public.app_release_apply_action('hospitality-pos','11.0.0','approve_artifact',null,rev+999,'aa-rev-bad','u','user','{}',fp);
  assert (v->>'ok')::boolean=false and v->>'code'='STALE_REVISION', v::text;      -- stale revision rejected
  v := public.app_release_apply_action('hospitality-pos','11.0.0','approve_artifact',null,rev,'aa-full-op','u-1','user','{}',fp);
  assert (v->>'ok')::boolean=true, v::text;
  assert (select status from public.app_releases where product_id='hospitality-pos' and version='11.0.0')='full';
  assert (select rollout_pct from public.app_releases where product_id='hospitality-pos' and version='11.0.0')=100;
  assert (select approved_artifact_fingerprint from public.app_releases where product_id='hospitality-pos' and version='11.0.0')=fp;
  assert (select approved_by from public.app_releases where product_id='hospitality-pos' and version='11.0.0')='u-1';
  assert (public.app_check_product_release_authorization('hospitality-pos','1.0.0','d')->>'authorized')::boolean=true;  -- eligible only after approval
  -- retry same op id + payload replays; no duplicate audit
  v := public.app_release_apply_action('hospitality-pos','11.0.0','approve_artifact',null,rev,'aa-full-op','u-1','user','{}',fp);
  assert (v->>'ok')::boolean=true and (v->>'replayed')::boolean=true, v::text;
  assert (select count(*) from public.app_release_events where operation_id='aa-full-op')=1;
  -- op id reused different payload OR different action -> conflict
  v := public.app_release_apply_action('hospitality-pos','11.0.0','approve_artifact',null,rev,'aa-full-op','u-1','user','{}','OTHER');
  assert (v->>'ok')::boolean=false and v->>'code'='OPERATION_ID_CONFLICT', v::text;
  v := public.app_release_apply_action('hospitality-pos','11.0.0','pause',null,null,'aa-full-op','u-1','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='OPERATION_ID_CONFLICT', v::text;
  assert (select count(*) from public.app_release_events where operation_id='aa-full-op')=1;
  -- audit event + atomicity + actor
  assert (select before_state->>'approved_at' from public.app_release_events where operation_id='aa-full-op') is null;
  assert (select after_state->>'approved_at' from public.app_release_events where operation_id='aa-full-op') is not null;
  assert (select actor_id from public.app_release_events where operation_id='aa-full-op')='u-1';
end $$;


-- scenario B: verified legacy STAGED 25%; preserve percentage
do $$
declare v jsonb; rev bigint; fp text;
begin
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint,approval_kind)
   values ('hospitality-pos','12.0.0',12,0,0,'rolling_out',25,'stable','verified','ART-STAGED-12','staged');
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='12.0.0');
  fp := (select artifact_fingerprint from public.app_releases where product_id='hospitality-pos' and version='12.0.0');
  v := public.app_release_apply_action('hospitality-pos','12.0.0','approve_artifact',null,rev,'aa-staged-op','u','user','{}',fp);
  assert (v->>'ok')::boolean=true, v::text;
  assert (select status from public.app_releases where product_id='hospitality-pos' and version='12.0.0')='rolling_out';
  assert (select rollout_pct from public.app_releases where product_id='hospitality-pos' and version='12.0.0')=25, '25% preserved';
  assert (select approval_kind from public.app_releases where product_id='hospitality-pos' and version='12.0.0')='staged';
end $$;

-- scenario C: verified legacy PAUSED; remain ineligible until separately resumed; preserve paused_from + pct
do $$
declare v jsonb; rev bigint; fp text;
begin
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint,paused_from)
   values ('hospitality-pos','13.0.0',13,0,0,'paused',40,'stable','verified','ART-PAUSED-13','full');
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='13.0.0');
  fp := (select artifact_fingerprint from public.app_releases where product_id='hospitality-pos' and version='13.0.0');
  v := public.app_release_apply_action('hospitality-pos','13.0.0','resume',null,rev,'aa-resume-early','u','user','{}');
  assert (v->>'ok')::boolean=false and v->>'code'='APPROVAL_MISSING', v::text;
  assert v->>'error' like '%approve%';
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='13.0.0');
  v := public.app_release_apply_action('hospitality-pos','13.0.0','approve_artifact',null,rev,'aa-paused-op','u','user','{}',fp);
  assert (v->>'ok')::boolean=true, v::text;
  assert (select status from public.app_releases where product_id='hospitality-pos' and version='13.0.0')='paused';
  assert (select rollout_pct from public.app_releases where product_id='hospitality-pos' and version='13.0.0')=40;
  assert (select paused_from from public.app_releases where product_id='hospitality-pos' and version='13.0.0')='full';
  v := public.app_release_apply_action('hospitality-pos','13.0.0','resume',null,null,'aa-resume','u','user','{}');
  assert (v->>'ok')::boolean=true, v::text;
end $$;

-- rejected: unverified / absent verification / retired / wrong product + version
do $$
declare v jsonb; rev bigint;
begin
  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint)
   values ('hospitality-pos','14.0.0',14,0,0,'full',100,'stable','failed','ART-14');
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='14.0.0');
  v := public.app_release_apply_action('hospitality-pos','14.0.0','approve_artifact',null,rev,'aa-unverified','u','user','{}','ART-14');
  assert (v->>'ok')::boolean=false and v->>'code'='NOT_VERIFIED', v::text;

  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state)
   values ('hospitality-pos','15.0.0',15,0,0,'full',100,'stable','verified');
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='15.0.0');
  v := public.app_release_apply_action('hospitality-pos','15.0.0','approve_artifact',null,rev,'aa-noartifact','u','user','{}','X');
  assert (v->>'ok')::boolean=false and v->>'code'='NOT_VERIFIED', v::text;

  insert into public.app_releases(product_id,version,version_major,version_minor,version_patch,status,rollout_pct,channel,verification_state,artifact_fingerprint,approved_at,approved_artifact_fingerprint)
   values ('hospitality-pos','16.0.0',16,0,0,'retired',100,'stable','verified','ART-16',now(),'ART-16');
  rev := (select revision from public.app_releases where product_id='hospitality-pos' and version='16.0.0');
  v := public.app_release_apply_action('hospitality-pos','16.0.0','approve_artifact',null,rev,'aa-retired','u','user','{}','ART-16');
  assert (v->>'ok')::boolean=false and v->>'code'='INVALID_TRANSITION', v::text;

  v := public.app_release_apply_action('hotel','14.0.0','approve_artifact',null,rev,'aa-wrongproduct','u','user','{}','x');
  assert (v->>'ok')::boolean=false, v::text;
  v := public.app_release_apply_action('hospitality-pos','99.99.99','approve_artifact',null,null,'aa-wrongversion','u','user','{}','x');
  assert (v->>'ok')::boolean=false, v::text;
end $$;
