// Extra evidence for the hosted read-only demo. Never called for user workspaces.
import {saveReview} from '../analysis/review-queue.mjs'

const topics=[
 ['Address correction','Can I change the delivery address after dispatch?','No. Ask the carrier to hold the parcel for pickup.','Yes, edit the shipping details.'],
 ['Damaged parcel','What evidence is needed for a damage claim?','Attach a photo of the package and the damaged item.','Send a tracking number.'],
 ['Split order','Can I return only one item from my order?','Yes. Select the item in the returns portal.','The whole shipment needs to be returned.'],
 ['Refund window','How long does a refund take after inspection?','Allow 5–7 business days after approval.','Your account is credited immediately.'],
 ['Gift receipt','Can I return a gift without the payment card?','Yes. Use the gift receipt for store credit.','Bring the original payment card.'],
 ['Collection point','Can another person collect my package?','Yes, with authorization and matching identification.','Anyone with the tracking code can collect it.']
]
export function seedShowcase(core,now=Date.now()){
 const ids=[]
 for(let i=0;i<36;i++){
  const [title,input,reference,wrong]=topics[i%topics.length]
  const id='demo-support-'+i,start=now-600000-i*31020000,failed=i%4===1||i%9===0
  const model=['gpt-4o-mini','claude-3-5-sonnet','gpt-4o'][i%3]
  const request='LS-'+(8440+i),tool=['lookup_shipment','check_return_policy','read_order'][i%3]
  const stamp=(offset,kind,record={})=>({ts:start+offset,kind,...record})
  const elapsed=130+(i*173)%790,answer=failed?wrong:reference
  const events=[stamp(0,'thread.start'),stamp(10,'turn.start',{turn:1}),
    stamp(20,'message.user',{data:{text:input}}),
    stamp(340,'llm.response',{durationMs:320,attrs:{model,tokensIn:1240+i*47,tokensOut:58,cacheRead:400+i*12,costUsd:.003+i*.0001}}),
    stamp(350,'tool.call',{callId:id+'-1',name:tool,data:{arguments:{order:request}}}),
    stamp(350+elapsed,'tool.result',{callId:id+'-1',name:tool,status:failed?'error':'ok',durationMs:elapsed,data:{output:failed?'Policy lookup timed out':reference}}),
    stamp(1020+elapsed,'llm.response',{durationMs:660,attrs:{model,tokensIn:1410+i*52,tokensOut:38+i,cacheRead:860+i*21,costUsd:.004+i*.0002}}),
    stamp(1040+elapsed,'message.assistant',{data:{text:answer}}),
    stamp(1060+elapsed,'turn.end',{turn:1}),stamp(1070+elapsed,'thread.end',{status:failed?'error':'ok'})]
  core.ingest({id,title:title+' · '+request,harness:'custom-loop',model,source:'demo',createdAt:start,updatedAt:start+1070+elapsed,status:failed?'failed':'completed',
    meta:{project:'delivery-desk',env:'production',version:i<14?'v2.4':'v2.3',outcome:failed?'fail':'pass'}},events)
  if(i<6)ids.push(id)
 }
 const actor=core.ws.actor()
 const pending=saveReview(core,{ids},actor)
 for(const [i,item] of pending.entries()){
  if(i>=4)break
  const expected=topics[i][2],passed=expected===item.output
  saveReview(core,{id:item.id,revision:item.revision,fingerprint:item.fingerprint,expected,
   verdict:passed?'pass':'fail',note:passed?'Matches the policy.':'The lookup failed. Escalate instead of guessing.'},actor)
 }
}
