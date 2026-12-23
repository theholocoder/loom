const P = proto.pages.get(2); const c=P.contents; const out={};
const said=[]; c.debugger.on('detach',(e,r)=>said.push(r));
const shot=()=>Promise.race([proto.screenshot(2).then(b=>b.length+' bytes',e=>'ERR '+e.message),wait(3000).then(()=>'TIMEOUT')]);
c.openDevTools({mode:'detach',activate:false}); await wait(2500);
out.devtoolsOpen=c.isDevToolsOpened(); out.attached=c.debugger.isAttached(); out.detachReasons=[...said]; out.shot=await shot();
try { if(!c.debugger.isAttached()) { await proto.attach(P); out.reattach='ok'; } } catch(e){ out.reattach=e.message }
out.shotAfter=await shot(); await wait(500); out.devtoolsStillOpen=c.isDevToolsOpened(); 
c.closeDevTools(); await wait(800); out.attachedAfterClose=c.debugger.isAttached(); 
if(!c.debugger.isAttached()) await proto.attach(P); out.end=await shot(); return out;
