const p=proto.pages.get(2), c=p.contents; await proto.cdp(p,'Runtime.disable'); globalThis.S=[]; const t0=performance.now(); let last=t0;
globalThis.T=setInterval(()=>{const n=performance.now(); S.push([Math.round(n-t0),Math.round(n-last),Math.round(process.memoryUsage().rss/1e6)]); last=n;},500);
void c.executeJavaScript('flood(200)').catch(()=>0); await wait(5000); clearInterval(T); return {cdpEvents:p.consoleSeen,samples:S, loom: await Promise.race([loom('return performance.now()').then(()=> 'answers'),wait(3000).then(()=>'no answer in 3 s')])};
