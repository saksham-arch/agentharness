export async function authenticate() {
  const response=await fetch('/api/auth/session')
  if(response.status===404)return
  const session=await response.json()
  if(!response.ok)throw new Error(session.error??'Service unavailable')
  if(session.authenticated)return
  // First visits open the sample fleet. A signed-in workspace always takes precedence.
  if(session.hosted&&!new URLSearchParams(location.search).has('login')){
    try{
      const demo=await fetch('/api/auth/demo',{method:'POST'})
      if(demo.ok&&(await demo.json()).sharedDemo)return
    }catch{}
  }
  const frame=document.querySelector('#frame')
  frame.hidden=true
  const panel=document.createElement('main');panel.className='auth-panel card uim fill-panel stroke-lit'
  panel.innerHTML=`<h1>Harness Observatory</h1><form id="workspace-login"><label>Workspace key<input class="field" name="key" type="password" autocomplete="current-password" required></label><button class="btn primary">Open workspace</button></form><button class="btn" id="workspace-create">Create workspace</button><button class="btn" id="workspace-demo">Try demo</button><p class="small faint">Private storage · save your key to reopen</p><div role="status" id="auth-status"></div>`
  document.body.append(panel)
  await new Promise(resolve=> {
    const finish=()=>{history.replaceState(null,"",location.pathname+location.hash);panel.remove();frame.hidden=false;resolve()}
    const request=async(path,body)=>{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const b=await r.json();if(!r.ok)throw new Error(b.error);return b}
    panel.querySelector('form').onsubmit=async e=>{e.preventDefault();try{await request('/api/auth/login',{key:new FormData(e.target).get('key').trim()});finish()}catch(e){panel.querySelector('#auth-status').textContent=e.message}}
    panel.querySelector('#workspace-demo').onclick=async e=>{e.target.disabled=true;try{await request('/api/auth/demo',{});finish()}catch(err){panel.querySelector('#auth-status').textContent=err.message;e.target.disabled=false}}
    panel.querySelector('#workspace-create').onclick=async e=>{e.target.disabled=true;try{const b=await request('/api/auth/create',{});const out=panel.querySelector('#auth-status');out.innerHTML='<label>Save this key<input class="field" id="workspace-secret" readonly></label><button class="btn" id="key-copy">Copy key</button><button class="btn primary" id="key-saved">Continue</button>';out.querySelector('input').value=b.key;out.querySelector('#key-copy').onclick=()=>navigator.clipboard.writeText(b.key);out.querySelector('#key-saved').onclick=finish}catch(err){panel.querySelector('#auth-status').textContent=err.message;e.target.disabled=false}}
  })
}
