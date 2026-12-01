/** Independent extensions to Luna's isolated runner. No live DB; original runner/evidence preserved. */
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const evidence = join(root, 'docs/engineering/day-use/independent-evidence-2026-11-12')
await mkdir(evidence, { recursive: true })
const generatedName = `.day-use-independent-${randomBytes(6).toString('hex')}.mjs`
const generated = join(root, 'scripts', generatedName)
let source = await readFile(join(root, 'scripts/day-use-disposable-sql-20261112.mjs'), 'utf8')
source = source.replaceAll('luna-followup-evidence-2026-11-12', 'independent-evidence-2026-11-12')
source = source.replaceAll('scripts/day-use-disposable-sql-20261112.mjs', `scripts/${generatedName}`)
const oldDelete = (await readFile(join(root, 'supabase/migrations/20260526101632_baseline_20260526_remote_schema.sql'), 'utf8')).match(/CREATE FUNCTION public\.delete_pool_day_use\([\s\S]*?\n\$\$;/)?.[0]
if (!oldDelete) throw new Error('Existing two-argument delete definition was not found')
const installPoint = "  const authority = readFileSync"
if (!source.includes(installPoint)) throw new Error('Isolated runner install point changed')
source = source.replace(installPoint, () => `  // Preserve the actual existing overload before applying the proposed replacement.\n  await sqlClient.query(${JSON.stringify(oldDelete)})\n${installPoint}`)
const probePoint = '  await sqlClient.end()\n  writeFileSync(join(work, \'results.json\')'
if (!source.includes(probePoint)) throw new Error('Isolated runner probe point changed')
const probes = `
  // Characterisation probes record defects rather than claim additional passing acceptance.
  const defects = []
  const oneOff = (id,date) => ({...payload,id,date,template_key:null,template_name:'Independent activity',adults:1,children:0,resource_key:null,resource_name:null,resource_type:null,extras:[]})

  // An old overload survives CREATE OR REPLACE of a different signature.
  const legacyId='10000000-0000-4000-8000-000000000001'
  await auth(lodge2)
  await add({...oneOff(legacyId,'2026-12-20'),lodge_id:lodge2})
  await auth(lodge)
  let legacyResult=null,legacyError=null
  try {
    await sqlClient.query('set role anon')
    legacyResult=(await sqlClient.query('select public.delete_pool_day_use($1::uuid,$2::uuid) as result',[legacyId,lodge2])).rows[0].result
  } catch(error){legacyError={code:error.code,message:error.message}}
  finally {await sqlClient.query('reset role')}
  defects.push({case:'legacy_two_argument_delete_cross_lodge',unsafeSuccess:legacyResult?.success===true,result:legacyResult,error:legacyError})

  // Exact create intent after its successful deletion must not be a new consumption.
  const replayId='10000000-0000-4000-8000-000000000002'
  const replayInput={...oneOff(replayId,'2026-12-21'),extras:[{inventory_item_id:stockId,name:'Extra',quantity:1,unit_price:5}]}
  await add(replayInput)
  await sqlClient.query('select public.delete_pool_day_use($1,$2,$3)',[replayId,lodge,'independent-delete-create-replay'])
  const stockBeforeReplay=Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1',[stockId])).rows[0].current_stock)
  let replayResult=null,replayError=null
  try{replayResult=await add(replayInput)}catch(error){replayError={code:error.code,message:error.message}}
  const stockAfterReplay=Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1',[stockId])).rows[0].current_stock)
  const recreated=Number((await sqlClient.query('select count(*) as n from public.pool_day_use where id=$1',[replayId])).rows[0].n)
  defects.push({case:'create_replay_after_delete',recreated,stockBeforeReplay,stockAfterReplay,result:replayResult,error:replayError})

  // Changing only the event end time must extend an entire-event reservation.
  const durationEventId='10000000-0000-4000-8000-000000000003'
  await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)',[durationEventId,lodge,'reserved','2026-12-22','10:00','11:00'])
  await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,1,true)',[lodge,durationEventId,'shared-asset','2026-12-22T10:00:00+02:00','2026-12-22T11:00:00+02:00'])
  await add({...oneOff('10000000-0000-4000-8000-000000000004','2026-12-22'),start_time:'11:00',end_time:'12:00',duration_hours:1,resource_key:'shared-asset'})
  let extensionAllowed=false,extensionError=null
  try{await sqlClient.query("update public.conference_bookings set end_time='12:00' where id=$1",[durationEventId]);extensionAllowed=true}catch(error){extensionError={code:error.code,message:error.message}}
  const unchangedWindow=(await sqlClient.query('select start_at,end_at from public.event_booking_resources where event_booking_id=$1',[durationEventId])).rows[0]
  defects.push({case:'event_end_only_extension',extensionAllowed,allocationWindow:unchangedWindow,error:extensionError})

  // The same saved activity can be submitted by name or key; both must share capacity.
  const nameInput={...payload,id:'10000000-0000-4000-8000-000000000005',date:'2026-12-23',template_key:null,template_name:'Activity',adults:2,children:0,resource_key:null,resource_name:null,extras:[]}
  const keyedInput={...nameInput,id:'10000000-0000-4000-8000-000000000006',template_key:'activity'}
  let nameAccepted=false,keyAccepted=false,identityError=null
  try{await add(nameInput);nameAccepted=true;await add(keyedInput);keyAccepted=true}catch(error){identityError={code:error.code,message:error.message}}
  const guests=Number((await sqlClient.query('select coalesce(sum(adults+children),0) as n from public.pool_day_use where lodge_id=$1 and date=$2',[lodge,'2026-12-23'])).rows[0].n)
  defects.push({case:'name_then_key_capacity',nameAccepted,keyAccepted,guests,error:identityError})

  // Match the actual checked-in inventory_items column, not the fixture's invented name.
  await sqlClient.query('alter table public.inventory_items rename column unit_cost to latest_unit_cost')
  let actualSchemaError=null
  try{await add({...oneOff('10000000-0000-4000-8000-000000000007','2026-12-24'),extras:[{inventory_item_id:stockId,name:'Extra',quantity:1,unit_price:5}]})}catch(error){actualSchemaError={code:error.code,message:error.message}}
  defects.push({case:'repository_inventory_cost_column',error:actualSchemaError})
  writeFileSync(join(work,'independent-probes.json'),JSON.stringify({nonce,defects},null,2))
  console.log(JSON.stringify({independentEvidence:work,defects},null,2))
`
source = source.replace(probePoint, () => '\n  {\n' + probes + '\n  }\n' + probePoint)
await writeFile(generated, source, { flag: 'wx' })
await writeFile(join(evidence, 'independent-runner-source.mjs'), source)
try { await import(pathToFileURL(generated).href) }
finally { await unlink(generated) }
