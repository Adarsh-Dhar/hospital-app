// ReferralPass demo launcher: links to both hospital apps and reports whether
// each is up by fetching its public agent manifest. Holds no keys or data.
const http = require('http');
const targets = {
  northstar: process.env.NORTHSTAR_URL || 'http://localhost:4001',
  meridian: process.env.MERIDIAN_URL || 'http://localhost:4002',
};
const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ReferralPass</title>
<style>body{font:15px/1.5 system-ui;max-width:640px;margin:3rem auto;padding:0 1rem;color:#17212b}
a.card{display:block;border:1px solid #cfd6dd;border-radius:8px;padding:1rem;margin:.8rem 0;text-decoration:none;color:inherit}
a.card:hover{border-color:#1b5e9e}h1{font-size:1.4rem}.tag{font-size:.75rem;border-radius:4px;padding:.1rem .4rem;background:#eef1f4}
.up{color:#17735a}.down{color:#b3261e}code{background:#eef1f4;padding:.1rem .3rem;border-radius:4px}</style>
<h1>ReferralPass — patient transfer demo</h1>
<p>Synthetic demonstration for the Cognizant Open Agentic Web challenge. Two hospitals,
each a Next.js app with a signed agent-to-agent protocol and a browser AI assistant.</p>
<div id="list">checking…</div>
<h2>Demo logins</h2>
<ul>
<li>Northstar: <code>charge.nurse / northstar-demo-1</code> (referrer)</li>
<li>Meridian: <code>dr.smith / meridian-demo-1</code> (clinician)</li>
<li>Admin on both: <code>admin / admin-demo-1</code></li>
</ul>
<script>
const names={northstar:'Northstar District General — referring hospital',meridian:'Meridian Regional Specialist — receiving hospital'};
const urls={northstar:'http://127.0.0.1:4001',meridian:'http://localhost:4002'};
fetch('/health').then(r=>r.json()).then(h=>{
  document.getElementById('list').innerHTML=Object.keys(names).map(k=>{
    const up=h[k]&&h[k].ok;
    return '<a class="card" href="'+urls[k]+'"><b>'+names[k]+'</b> <span class="tag '+(up?'up':'down')+'">'+(up?'online':'offline')+'</span><br><small>'+urls[k]+'</small></a>';
  }).join('');
});
</script>`;
http.createServer(async (req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page);
  }
  if (req.url === '/health') {
    const out = {};
    await Promise.all(Object.entries(targets).map(async ([k, base]) => {
      try {
        const r = await fetch(`${base}/.well-known/agent.json`, { signal: AbortSignal.timeout(3000) });
        out[k] = { ok: r.ok, name: r.ok ? (await r.json()).name : null };
      } catch {
        out[k] = { ok: false };
      }
    }));
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(out));
  }
  res.writeHead(404); res.end('not found');
}).listen(+process.env.PORT || 4000, '127.0.0.1', () => console.log('Console: http://localhost:' + (+process.env.PORT || 4000)));
