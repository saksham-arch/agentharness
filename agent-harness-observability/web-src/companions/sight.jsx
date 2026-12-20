import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import {NodeOverview} from '@/components/NodeOverview'
import {SessionWorkspace} from '@/components/SessionWorkspace'
import {I18nProvider} from '@/i18n'
import {snapshotSessions} from '@/utils/sessionData'
import {LanguageSwitcher} from '@/components/common/LanguageSwitcher'
function Snapshot({snapshot}){
 const sessions=snapshotSessions(snapshot,true)
 const [id,select]=useState(sessions.at(-1)?.id||'')
 const session=sessions.find(s=>s.id===id)
 return <I18nProvider><div className="flex items-center justify-between mb-4"><b>Recorded sessions</b><select aria-label="Selected session" value={id||''} onChange={e=>select(e.target.value)}><option value="">Machine overview</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.agent_type} · {s.model||s.id}</option>)}</select><LanguageSwitcher/></div>
 {session?<SessionWorkspace key={id} snapshot={snapshot} overview={null} client={null} session={session} onBack={()=>select(null)}/>:<NodeOverview snapshot={snapshot} overview={null} organization={null} onOpenSession={select}/>}</I18nProvider>
}
document.documentElement.dataset.theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light'
const root=createRoot(document.getElementById('node'))
window.addEventListener('message',e=>{
 if(e.origin===location.origin && e.source===parent && e.data?.snapshot?.schema_version===1)
   root.render(<Snapshot snapshot={e.data.snapshot}/>)
})
parent.postMessage({type:'sight-ready'},location.origin)
