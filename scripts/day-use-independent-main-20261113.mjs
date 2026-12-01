/** Characterisation at the real main boundary with an isolated cache and synthetic receipt. */
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const root=resolve(import.meta.dirname,'..')
const evidence=join(root,'docs/engineering/day-use/independent-evidence-2026-11-13')
await mkdir(evidence,{recursive:true})
let original=await readFile(join(root,'scripts/verify-day-use-luna-main-20261111.mjs'),'utf8')
const start=original.indexOf('  // Disk write failure')
const end=original.lastIndexOf('} finally {')
if(start<0||end<start)throw new Error('Main fixture boundaries changed')
const probes=`
  const entryId='30000000-0000-4000-8000-000000000001'
  const request={date:'2026-11-13',guest_name:'Deleted original intent',adults:1,fee_per_adult:100,intent_id:entryId,payment_method:'Charge to booking (pending)'}
  state.isOnline=true
  const rpcCalls=[]
  const client=server([],rpcCalls)
  client.rpc=async(name,payload)=>{rpcCalls.push({name,payload});return {data:{success:true,id:entryId,total:100,balance_due:100,idempotent:true,deleted:true},error:null}}
  state.supabase=client
  seed('pool-day-use',[])
  const receiptResult=await pool.addPoolDayUse(request)
  result.probes.tombstoneMain={returned:receiptResult,cache:read('pool-day-use'),rpcCalls}
  for(const file of ['src/main/domains/pool.js','src/renderer/src/components/DayUse.jsx','src/main/domains/infrastructure.js'])result.hashes[file]=createHash('sha256').update(readFileSync(join(root,file))).digest('hex')
  writeFileSync(join(evidence,'main-probes.json'),JSON.stringify(result,null,2)+'\\n')
  console.log(JSON.stringify(result,null,2))
`
original=original.slice(0,start)+probes+original.slice(end)
original=original.replaceAll('luna-review-evidence-2026-11-11','independent-evidence-2026-11-13')
const generated=join(root,'scripts',`.day-use-main-independent-${randomBytes(5).toString('hex')}.mjs`)
await writeFile(generated,original,{flag:'wx'})
await writeFile(join(evidence,'main-runner-source.mjs'),original)
try{await import(pathToFileURL(generated).href)}finally{await unlink(generated)}
