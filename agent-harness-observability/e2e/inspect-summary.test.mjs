import {test} from 'node:test'
import assert from 'node:assert/strict'
import {recordedInspection} from '../src/inspection.mjs'

test('latency percentiles use all matching recorded durations across pages',()=>{
 const events=[5,10,20,400].map((durationMs,i)=>({seq:i,id:String(i),ts:500+i,kind:'tool.result',name:'read',durationMs,status:'ok'}))
 events.push({seq:4,id:'4',ts:510,kind:'tool.call',name:'write'})
 const inspect=q=>recordedInspection({id:'sample'},events,q)
 const page=inspect({limit:1,q:'read'})
 assert.equal(page.rows.length,1)
 assert.deepEqual(page.matched,{errors:0,open:0,unknownTiming:0,p50:10,p95:400})
 assert.equal(inspect({}).matched.open,1)
 assert.equal(inspect({q:'write'}).matched.p95,null)
})
