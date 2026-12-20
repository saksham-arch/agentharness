import {test} from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { navigationTarget, pageOffset, timelineDomain, timelineGroups, rangeMatches, zoomRange, panRange } from '../web/timeline.js'

const rows=Array.from({length:500},(_,i)=>({i,seq:i*2,type:i%3===0?'model':'tool',start:i*100,end:i*100+50,status:i%47===0?'error':'ok'}))
const failed=r=>r.status==='error'
test('transport advances beyond page edges and ends without repeating the last event',()=>{
 assert.equal(navigationTarget(rows,149,'next').i,150)
 assert.equal(pageOffset(rows,150,150),150)
 assert.equal(navigationTarget(rows,499,'next'),null)
 assert.equal(navigationTarget(rows,0,'prev'),null)
 assert.equal(navigationTarget(rows,null,'next').i,0)
 assert.equal(navigationTarget(rows,null,'prev').i,499)
 assert.equal(navigationTarget(rows,237,'first').i,0)
 assert.equal(navigationTarget(rows,237,'last').i,499)
})
test('error navigation searches full filtered sequence and does not silently choose the same step',()=>{
 assert.equal(navigationTarget(rows,237,'next-flag',failed).i,282)
 assert.equal(navigationTarget(rows,237,'prev-flag',failed).i,235)
 assert.equal(navigationTarget(rows,499,'next-flag',failed),null)
 assert.equal(navigationTarget(rows,0,'prev-flag',failed),null)
 assert.equal(navigationTarget([],0,'next'),null)
 const filtered=rows.filter(r=>r.i%2===0)
 assert.equal(navigationTarget(filtered,150,'next').i,152)
})
test('step axis remains usable with multi-day idle gaps; clock view retains elapsed time',()=>{
 const sparse=[{i:0,type:'tool',start:0,end:10},{i:1,type:'tool',start:700000000,end:700000020},{i:2,type:'tool',start:700000100,end:700000120}]
 const steps=timelineDomain(sparse,'steps'),clock=timelineDomain(sparse,'clock')
 assert.equal(steps.percent(steps.value(sparse[1])),50)
 assert.ok(clock.percent(clock.value(sparse[1]))>99)
 assert.equal(timelineDomain(sparse,'steps',[1,2]).records.length,2)
 assert.ok(Number.isFinite(timelineDomain([]).at(.5)))
 assert.ok(Number.isFinite(timelineDomain([{i:0,type:'tool',start:2,end:2}],'clock').percent(2)))
})
test('timeline aggregation bounds DOM work and retains error and record ranges',()=>{
 const big=Array.from({length:20000},(_,i)=>({i,type:'tool',start:i,end:i+1,status:i===173?'error':'ok'}))
 const groups=timelineGroups(timelineDomain(big),()=>2,failed,240)
 assert.ok(groups.length<=240)
 assert.equal(groups.reduce((n,g)=>n+g.count,0),20000)
 const error=groups.find(g=>g.error)
 assert.equal(error.record.i,173);assert.ok(error.first<=173&&error.last>=173)
})
test('focus ranges use step or clock semantics explicitly',()=>{
 const record=rows[237]
 assert.equal(rangeMatches(record,{mode:'steps',from:230,to:240}),true)
 assert.equal(rangeMatches(record,{mode:'steps',from:0,to:100}),false)
 assert.equal(rangeMatches(record,{mode:'clock',from:23720,to:23740}),true)
 assert.equal(rangeMatches(record,{mode:'clock',from:0,to:100}),false)
})
test('zoom stays anchored and pan retains its width at both trace boundaries',()=>{
 const zoomed=zoomRange(500,null,.5,250)
 assert.deepEqual(zoomed,[125,374])
 assert.deepEqual(panRange(500,zoomed,1000),[250,499])
 assert.deepEqual(panRange(500,zoomed,-1000),[0,249])
 assert.equal(zoomRange(500,zoomed,2,250),null)
 assert.deepEqual(zoomRange(500,[499,499],.1,499),[498,499])
 assert.equal(zoomRange(1,null,.5,0),null)
 assert.equal(panRange(0,null,1),null)
})

// Exercise the real transport handlers without starting a browser or a server.
function transportHarness() {
 const button=dir=>({dataset:{nav:dir},disabled:false,setAttribute(){}})
 const buttons=['first','prev','next','last','prev-flag','next-flag'].map(button)
 const nodes=new Map([['#play',button()],['#counter',{}],['#play-speed',{}],['#event-position',{setAttribute(){}}]])
 const callbacks=[],urls=[],timers=new Map();let timerId=0
 const context=vm.createContext({
  navigationTarget,pageOffset,timelineDomain,timelineGroups,rangeMatches,zoomRange,panRange,
  $:selector=>nodes.get(selector)??null,$$:selector=>selector==='[data-nav]'?buttons:[],
  document:{addEventListener(){}},addEventListener:(type,fn)=>{if(type==='keydown')callbacks.push(fn)},
  dispatchEvent(){},CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail}},
  history:{replaceState:(a,b,url)=>urls.push(url)},location:{hash:'#/run/run/trajectory'},toast(){},URLSearchParams,enc:encodeURIComponent,icon:name=>name,isTyping:()=>false,
  setTimeout:fn=>{timers.set(++timerId,fn);return timerId},clearTimeout:id=>timers.delete(id),
 })
 const source=readFileSync(new URL('../web/run.js',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'')
 vm.runInContext(`${source}\nglobalThis.harness={setState:s=>R=s,getState:()=>R,bindTransport,stopPlay};`,context)
 const recs=rows.map(r=>({...r,ids:[`event-${r.i}`],events:[{seq:r.seq}],children:[]}))
 const state={id:'run',tab:'trajectory',recs,sel:recs[149].seq,selectedIndex:149,filter:'all',q:'',focus:null,show:{turns:false,calls:true},folded:new Set(),flags:new Map(),speed:1}
 context.harness.setState(state);context.harness.bindTransport({})
 return {state,buttons,nodes,urls,callbacks,timers,run:context.harness}
}
test('bound transport buttons change the shared event, URL, counter and disabled states',()=>{
 const h=transportHarness(),click=dir=>h.buttons.find(b=>b.dataset.nav===dir).onclick()
 click('next');assert.equal(h.state.selectedIndex,150);assert.match(h.urls.at(-1),/sel=300$/)
 assert.equal(h.nodes.get('#counter').textContent,'Step 151 / 500')
 click('next-flag');assert.equal(h.state.selectedIndex,188)
 click('prev-flag');assert.equal(h.state.selectedIndex,141)
 click('last');assert.equal(h.state.selectedIndex,499);assert.equal(h.buttons.find(b=>b.dataset.nav==='next').disabled,true)
 click('first');assert.equal(h.state.selectedIndex,0);assert.equal(h.buttons.find(b=>b.dataset.nav==='prev').disabled,true)
 h.nodes.get('#event-position').value='237';h.nodes.get('#event-position').oninput();assert.equal(h.state.selectedIndex,237)
 h.run.stopPlay()
})
test('playback advances asynchronously and pause cancels the scheduled next event',async()=>{
 const h=transportHarness();h.nodes.get('#play').onclick()
 const [id,tick]=h.timers.entries().next().value;h.timers.delete(id);await tick()
 assert.equal(h.state.selectedIndex,150);assert.equal(h.timers.size,1)
 h.nodes.get('#play').onclick();assert.equal(h.timers.size,0)
 h.callbacks[0]({key:' ',target:{closest:()=>true},preventDefault(){throw Error('Native button key was intercepted')}})
})
