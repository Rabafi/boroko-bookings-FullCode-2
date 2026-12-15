-- CC20 successor: bind staged/full release approval to the reviewed
-- artifact fingerprint. SOURCE ONLY — not deployed by this change.
-- 20261204100000's app_release_apply_action validated the expected
-- fingerprint only for approve_artifact; approve_staged/approve_full
-- could activate bytes the operator never reviewed if discovery
-- replaced the artifact after the review screen loaded. This restates
-- the function with one added guard (supplied fingerprint must equal
-- the row's current verified fingerprint) — null continues to mean
-- legacy callers that supply none. Everything else is unchanged.

create or replace function public.app_release_apply_action(
  p_product_id text,
  p_version text,
  p_action text,
  p_rollout_pct int default null,
  p_expected_revision bigint default null,
  p_operation_id text default null,
  p_actor_user_id text default null,
  p_actor_kind text default 'user',
  p_detail jsonb default '{}'::jsonb,
  p_expected_artifact_fingerprint text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row public.app_releases%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_actor text;
  v_pct int;
  v_prior_op jsonb;
  v_op_payload jsonb;
begin
  perform public.app_release_require_service();

  if p_product_id not in (select product_id from public.app_release_products) then
    return jsonb_build_object('ok', false, 'error', 'unknown product', 'code', 'UNKNOWN_PRODUCT');
  end if;
  if not public.app_release_is_stable_version(btrim(coalesce(p_version,''))) then
    return jsonb_build_object('ok', false, 'error', 'version is not a stable normalized semver', 'code', 'INVALID_VERSION');
  end if;
  if p_action not in ('approve_staged','approve_full','approve_artifact','pause','resume','set_rollout','retire') then
    return jsonb_build_object('ok', false, 'error', 'invalid action', 'code', 'INVALID_ACTION');
  end if;

  v_actor := coalesce(nullif(btrim(coalesce(p_actor_user_id,'')),''), case when p_actor_kind='job' then 'release-discovery' else 'unknown' end);
  if p_actor_kind not in ('user','job','service') then p_actor_kind := 'user'; end if;
  -- Actor is supplied by the authenticated main process / server context, never trusted from a renderer field;
  -- here it arrives over the service-role channel only.

  -- operation payload for retry scoping
  v_op_payload := jsonb_build_object(
    'product_id', p_product_id, 'version', btrim(p_version), 'action', p_action,
    'rollout_pct', p_rollout_pct, 'expected_revision', p_expected_revision,
    'artifact_fingerprint', p_expected_artifact_fingerprint, 'detail', coalesce(p_detail,'{}'::jsonb)
  );

  -- retry safety scoped to SAME product+version+action+operation payload
  if nullif(btrim(coalesce(p_operation_id,'')),'') is not null then
    if exists (select 1 from public.app_release_events where operation_id = p_operation_id) then
      -- operation id already used
      if exists (select 1 from public.app_release_events where operation_id = p_operation_id
                  and product_id = p_product_id and version = btrim(p_version) and action = p_action
                  and coalesce(operation_payload, 'null'::jsonb) = v_op_payload) then
        select jsonb_build_object('ok', true, 'replayed', true, 'action', action, 'after_state', after_state, 'operation_id', operation_id, 'revision', (after_state->>'revision')::bigint)
          into v_prior_op from public.app_release_events where operation_id = p_operation_id limit 1;
        return v_prior_op;
      else
        return jsonb_build_object('ok', false, 'error', 'operation id reused for a different request', 'code', 'OPERATION_ID_CONFLICT', 'operation_id', p_operation_id);
      end if;
    end if;
  end if;

  -- row lock + optimistic concurrency
  select * into v_row from public.app_releases where product_id = p_product_id and version = btrim(p_version) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'product release not found', 'code', 'RELEASE_NOT_FOUND'); end if;

  if p_expected_revision is not null and p_expected_revision <> v_row.revision then
    return jsonb_build_object('ok', false, 'error', 'stale revision; reload before retrying', 'code', 'STALE_REVISION', 'current_revision', v_row.revision);
  end if;

  v_before := to_jsonb(v_row);

  -- ---- transition validation + verification gate ----
  if p_action in ('approve_staged','approve_full') then
    -- approve_staged: draft only. approve_full: draft (initial full) OR upgrade a staged rolling_out to full.
    if (p_action = 'approve_staged' and v_row.status <> 'draft')
       or (p_action = 'approve_full' and v_row.status not in ('draft','rolling_out')) then
      return jsonb_build_object('ok', false, 'error', 'invalid transition for approval', 'code', 'INVALID_TRANSITION', 'status', v_row.status);
    end if;
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then
      return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified; run Check for releases and review', 'code', 'NOT_VERIFIED', 'verification_state', v_row.verification_state);
    end if;
    -- CC20: staged/full approval binds the exact reviewed artifact when
    -- the caller supplies it; a changed artifact since review refuses.
    if p_expected_artifact_fingerprint is not null and p_expected_artifact_fingerprint <> v_row.artifact_fingerprint then
      return jsonb_build_object('ok', false, 'error', 'stale artifact fingerprint; re-review the exact artifact', 'code', 'STALE_FINGERPRINT', 'current_artifact_fingerprint', v_row.artifact_fingerprint);
    end if;
    if v_row.github_prerelease or v_row.channel <> 'stable' then return jsonb_build_object('ok', false, 'error', 'only stable non-prerelease releases can be activated', 'code', 'INELIGIBLE'); end if;
    if v_row.artifact_changed_at is not null and v_row.previous_artifact_fingerprint is not null and v_row.artifact_changed_at > coalesce(v_row.approved_at, 'epoch'::timestamptz) then
      -- artifact changed after any prior approval; require explicit re-review. (falls through; approval requires current verified fp)
      null;
    end if;
  end if;

  if p_action = 'approve_staged' then
    v_pct := p_rollout_pct;
    if v_pct is null or v_pct < 1 or v_pct > 100 then return jsonb_build_object('ok', false, 'error', 'staged rollout percentage must be 1-100', 'code', 'INVALID_ROLLOUT'); end if;
  elsif p_action = 'approve_full' then v_pct := 100;
  elsif p_action = 'set_rollout' then
    if v_row.status <> 'rolling_out' then return jsonb_build_object('ok', false, 'error', 'percentage can only be adjusted while rolling_out', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
    v_pct := p_rollout_pct;
    if v_pct is null or v_pct < 0 or v_pct > 100 then return jsonb_build_object('ok', false, 'error', 'rollout percentage must be 0-100', 'code', 'INVALID_ROLLOUT'); end if;
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified', 'code', 'NOT_VERIFIED'); end if;
    if v_row.approved_at is null or v_row.approved_artifact_fingerprint is null or v_row.approved_artifact_fingerprint <> v_row.artifact_fingerprint then return jsonb_build_object('ok', false, 'error', 'artifact approval missing; approve verified artifact first', 'code', 'APPROVAL_MISSING'); end if;
  end if;

  if p_action = 'pause' and v_row.status not in ('rolling_out','full') then return jsonb_build_object('ok', false, 'error', 'only an active release can be paused', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
  if p_action = 'resume' and v_row.status <> 'paused' then return jsonb_build_object('ok', false, 'error', 'only a paused release can be resumed', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
  if p_action = 'resume' and (v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null) then return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified', 'code', 'NOT_VERIFIED'); end if;
  -- actionable: can't resume into eligibility while artifact approval is missing
  if p_action = 'resume' and (v_row.approved_at is null or v_row.approved_artifact_fingerprint is null or v_row.approved_artifact_fingerprint <> v_row.artifact_fingerprint) then
    return jsonb_build_object('ok', false, 'error', 'artifact approval missing; approve the verified artifact first (approve_artifact), then resume', 'code', 'APPROVAL_MISSING', 'status', v_row.status);
  end if;
  if p_action = 'retire' and v_row.status = 'retired' then return jsonb_build_object('ok', false, 'error', 'already retired', 'code', 'INVALID_TRANSITION'); end if;

  -- ---- approve_artifact: bind approval to exact reviewed verified fingerprint; preserve rollout status + percentage + paused ----
  if p_action = 'approve_artifact' then
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then
      return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified; run Check for releases and review', 'code', 'NOT_VERIFIED', 'verification_state', v_row.verification_state);
    end if;
    if v_row.status = 'retired' then return jsonb_build_object('ok', false, 'error', 'a retired release cannot be reapproved', 'code', 'INVALID_TRANSITION'); end if;
    if v_row.github_prerelease or v_row.channel <> 'stable' then return jsonb_build_object('ok', false, 'error', 'only stable non-prerelease releases can be activated', 'code', 'INELIGIBLE'); end if;
    if p_expected_artifact_fingerprint is null or p_expected_artifact_fingerprint <> v_row.artifact_fingerprint then
      return jsonb_build_object('ok', false, 'error', 'stale artifact fingerprint; re-review the exact artifact', 'code', 'STALE_FINGERPRINT', 'current_artifact_fingerprint', v_row.artifact_fingerprint);
    end if;
  end if;

  -- ---- apply ----
  if p_action = 'approve_artifact' then
    -- preserve rollout status + percentage + paused_from + approval_kind; re-bind approval to exact fingerprint
    update public.app_releases set approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'approve_staged' then
    update public.app_releases set status='rolling_out', rollout_pct=v_pct, approval_kind='staged', approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'approve_full' then
    update public.app_releases set status='full', rollout_pct=100, approval_kind='full', approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'pause' then
    update public.app_releases set paused_from=v_row.status, status='paused', revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'resume' then
    update public.app_releases set status=coalesce(nullif(v_row.paused_from,''),'rolling_out'), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
    update public.app_releases set status='rolling_out' where id=v_row.id and status not in ('rolling_out','full');
  elsif p_action = 'set_rollout' then
    update public.app_releases set rollout_pct=v_pct, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'retire' then
    update public.app_releases set status='retired', paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  end if;

  select * into v_row from public.app_releases where id = v_row.id;
  v_after := to_jsonb(v_row);

  perform public.app_release_append_event(p_product_id, btrim(p_version), p_actor_kind, v_actor, p_action, v_before, v_after, nullif(btrim(coalesce(p_operation_id,'')),''), coalesce(p_detail,'{}'::jsonb), v_op_payload);

  return jsonb_build_object('ok', true, 'product_id', p_product_id, 'version', btrim(p_version), 'action', p_action,
    'status', v_row.status, 'rollout_pct', v_row.rollout_pct, 'approval_kind', v_row.approval_kind,
    'approved_at', v_row.approved_at, 'approved_by', v_row.approved_by, 'revision', v_row.revision, 'operation_id', nullif(btrim(coalesce(p_operation_id,'')),''));
end; $$;

revoke all on function public.app_release_apply_action(text,text,text,int,bigint,text,text,text,jsonb,text) from public, anon, authenticated;
grant execute on function public.app_release_apply_action(text,text,text,int,bigint,text,text,text,jsonb,text) to service_role;
