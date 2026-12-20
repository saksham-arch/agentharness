import { createHash } from 'node:crypto'
// Evidence-backed candidates, not inferred causes or hidden model reasoning.
export function executionPatterns(events){
 const repeated=new Map(),bursts=[],gaps=[];let previous=null,burst=null
 for(const e of events){
  if(Number.isFinite(e.ts)){if(previous&&e.ts-previous.ts>=300000)gaps.push({kind:'gap',title:'Recorded gap',detail:`${Math.round((e.ts-previous.ts)/60000)} minutes between events`,count:2,metric:e.ts-previous.ts,seqs:[previous.seq,e.seq]});previous=e}
  if(e.kind==='tool.call'&&e.data){const args=e.data.arguments??e.data.input??e.data.args;if(args!=null){const signature=createHash('sha256').update(String(e.name)).update(JSON.stringify(args)).digest('hex');let g=repeated.get(signature);if(!g){g={kind:'repeated',title:String(e.name||'Tool'),detail:'Repeated recorded arguments',count:0,metric:0,seqs:[]};repeated.set(signature,g)}g.count++;g.metric=g.count;if(g.seqs.length<20)g.seqs.push(e.seq)}}
  if(e.kind==='tool.result'){if(e.status==='error'){if(!burst)burst={kind:'failures',title:'Consecutive tool failures',detail:'No successful tool result between these failures',count:0,metric:0,seqs:[]};burst.count++;burst.metric=burst.count;if(burst.seqs.length<20)burst.seqs.push(e.seq)}else{if(burst?.count>=2)bursts.push(burst);burst=null}}
 }
 if(burst?.count>=2)bursts.push(burst)
 const groups=[...[...repeated.values()].filter(g=>g.count>=3).sort((a,b)=>b.count-a.count),...bursts,...gaps.sort((a,b)=>b.metric-a.metric)]
 return {total:groups.length,groups:groups.slice(0,200),coverage:{events:events.length,returned:Math.min(200,groups.length),note:'Repeated arguments may be intentional. Gaps are recorded inactivity, not measured blocked time. Each group includes up to 20 event references.'}}
}
