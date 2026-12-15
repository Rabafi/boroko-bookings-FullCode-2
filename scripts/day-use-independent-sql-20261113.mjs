/** Independent isolated SQL re-review. Preserves Luna's script and historical evidence. */
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const evidence = join(root, 'docs/engineering/day-use/independent-evidence-2026-11-13')
await mkdir(evidence, { recursive: true })
const generatedName = `.day-use-independent-${randomBytes(6).toString('hex')}.mjs`
const generated = join(root, 'scripts', generatedName)
let source = await readFile(join(root, 'scripts/day-use-disposable-sql-20261112.mjs'), 'utf8')
source = source.replaceAll('luna-followup-evidence-2026-11-12', 'independent-evidence-2026-11-13')
source = source.replaceAll('scripts/day-use-disposable-sql-20261112.mjs', `scripts/${generatedName}`)
const probePoint = '  await sqlClient.end()\n  writeFileSync(join(work, \'results.json\')'
if (!source.includes(probePoint)) throw new Error('Isolated runner insertion point changed')
const probes = `
  {
    const observations=[]
    const oneOff=(id,date)=>({...payload,id,date,template_key:null,template_name:'Independent activity',adults:1,children:0,resource_key:null,resource_name:null,resource_type:null,extras:[]})
    await auth(lodge)
    const replayId='20000000-0000-4000-8000-000000000001'
    const replayInput={...oneOff(replayId,'2026-12-21'),extras:[{inventory_item_id:stockId,name:'Extra',quantity:1,unit_price:5}]}
    await add(replayInput)
    await sqlClient.query('select public.delete_pool_day_use($1,$2,$3)',[replayId,lodge,'review13-delete'])
    const beforeReplay=Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1',[stockId])).rows[0].current_stock)
    const replayResponse=await add(replayInput)
    const afterReplay=Number((await sqlClient.query('select current_stock from public.inventory_items where id=$1',[stockId])).rows[0].current_stock)
    const rowsAfterReplay=Number((await sqlClient.query('select count(*) as n from public.pool_day_use where id=$1',[replayId])).rows[0].n)
    observations.push({case:'create_after_delete',response:replayResponse,beforeReplay,afterReplay,rowsAfterReplay})

    // Check whole-event semantics at initial allocation, before any later event edit.
    const eventId='20000000-0000-4000-8000-000000000002'
    await sqlClient.query('insert into public.conference_bookings(id,lodge_id,status,booking_date,start_time,end_time) values($1,$2,$3,$4,$5,$6)',[eventId,lodge,'reserved','2026-12-22','10:00','12:00'])
    let partialAccepted=false,partialError=null
    try{await sqlClient.query('insert into public.event_booking_resources(lodge_id,event_booking_id,resource_key,start_at,end_at,quantity,exclusive_use) values($1,$2,$3,$4,$5,1,true)',[lodge,eventId,'shared-asset','2026-12-22T10:00:00+02:00','2026-12-22T11:00:00+02:00']);partialAccepted=true}catch(error){partialError={code:error.code,message:error.message}}
    let secondAccepted=false,secondError=null
    try{await add({...oneOff('20000000-0000-4000-8000-000000000003','2026-12-22'),start_time:'11:00',end_time:'12:00',duration_hours:1,resource_key:'shared-asset'});secondAccepted=true}catch(error){secondError={code:error.code,message:error.message}}
    observations.push({case:'initial_whole_event_window',partialAccepted,secondAccepted,partialError,secondError,eventSpan:'10:00-12:00',submittedResourceSpan:'10:00-11:00',secondSpan:'11:00-12:00'})

    // Catalogue date edits must preserve an existing receipt rather than rebuild an intent.
    writeFileSync(join(work,'independent-probes.json'),JSON.stringify({nonce,observations},null,2))
    console.log(JSON.stringify({independentEvidence:work,observations},null,2))
  }
`
source=source.replace(probePoint,()=>probes+'\n'+probePoint)
await writeFile(generated,source,{flag:'wx'})
await writeFile(join(evidence,'independent-runner-source.mjs'),source)
try{await import(pathToFileURL(generated).href)}finally{await unlink(generated)}
