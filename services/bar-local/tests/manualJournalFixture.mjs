import {randomUUID} from 'node:crypto'
import {sha256Json,sha256Text} from './harness.mjs'
// Seed accounting scenarios through the real new maker/checker commands, never a private legacy bypass.
export async function postManualFixture(h,envelope,{tokenHash=h.ownerTokenHash,deviceId=h.deviceId}={}){
 const scope={...envelope,device_id:deviceId}
 const run=async(env,token)=>{const r=await h.runtime.query('SELECT bar_local.cmd_manual_journal_action($1,$2,$3::jsonb,$4,NULL) result',[token,deviceId,JSON.stringify(env),sha256Json(env.payload)]);return r.rows[0].result}
 const make=(command,payload,operation_id=randomUUID())=>({...scope,command,payload,operation_id})
 const p=envelope.payload
 const submitted=await run(make('accounting.manual.submit',{entry_date:p.entry_date,description:p.memo,evidence_ref:'isolated-accounting-fixture',reference_number:null,lines:p.lines.map(line=>({account_id:line.account_code,debit:line.debit||'0.00',credit:line.credit||'0.00',memo:line.description||null}))}),tokenHash)
 if(!submitted.ok)return submitted
 const checkerId=tokenHash===h.ownerTokenHash?h.managerStaffId:h.ownerStaffId
 const checkerToken=sha256Text('isolated-checker-'+randomUUID())
 await h.runtime.query('SELECT bar_local.service_create_session($1,$2,$3,$4)',[checkerId,deviceId,envelope.outlet_id,checkerToken])
 const approved=await run(make('accounting.manual.approve',{draft_id:submitted.result.id,expected_version:1}),checkerToken)
 if(!approved.ok)return approved
 return run(make('accounting.manual.post',{draft_id:submitted.result.id,expected_version:2},envelope.operation_id),tokenHash)
}
