// Read-only diagnostics: never fetch session tokens, hashes or passwords.
const query = `select jsonb_build_object(
 'sessions',(select coalesce(jsonb_agg(x order by x.created_at desc),'[]') from (
   select s.id,s.user_id,s.session_type,s.created_at,s.expires_at,s.revoked_at,s.last_seen_at
   from public.app_sessions s where s.lodge_id='938f5dfc-0a15-4cda-b24b-3ae04c54d0f3'
   order by s.created_at desc limit 15
 ) x),
 'validator',(select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='validate_app_session' limit 1),
 'history',(select jsonb_build_object('count',count(*),'latest',max(version)) from supabase_migrations.schema_migrations)
) diagnostic;`
const r = await fetch('https://api.supabase.com/v1/projects/oicgpknsmtvcsjacymum/database/query', {
  method:'POST',headers:{authorization:`Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`,'content-type':'application/json'},
  body:JSON.stringify({query}),signal:AbortSignal.timeout(30000)
})
const data=await r.json()
if(!r.ok) throw Error(data.message||'Read-only metadata failed')
console.log(JSON.stringify(data[0].diagnostic,null,2))
