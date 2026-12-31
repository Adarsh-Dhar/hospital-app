// Serves the console and proxies /northstar/* and /meridian/* to each hospital.
// Holds no keys or data. The agents run inside each hospital's server.js.
const http=require('http'),fs=require('fs'),path=require('path');
const to={northstar:process.env.NORTHSTAR_URL||'http://localhost:4001',meridian:process.env.MERIDIAN_URL||'http://localhost:4002'};
const notFound=(res)=>{res.writeHead(404,{'content-type':'application/json'});res.end('{"error":"not found"}')};
http.createServer(async(req,res)=>{
  if(req.url==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,'index.html')))}
  const api=req.url.match(/^\/(northstar|meridian)\/(api\/[a-z]+)$/);
  const page=req.url.match(/^\/(northstar|meridian)\/?$/);
  const target=api?to[api[1]]+'/'+api[2]:page?to[page[1]]+'/':null;
  if(!target)return notFound(res);
  try{
    let s='';for await(const c of req){s+=c;if(s.length>20000)throw 0}
    const r=await fetch(target,{method:req.method,headers:{'x-staff-key':req.headers['x-staff-key']||'',accept:req.headers.accept||'*/*'},body:s||undefined,signal:AbortSignal.timeout(8000)});
    let text=await r.text();
    // Hospital pages call fetch('/api/...'); rewrite to the prefixed path so they work behind this proxy.
    if(page)text=text.replace(/(["'])\/api\//g,`$1/${page[1]}/api/`);
    res.writeHead(r.status,{'content-type':r.headers.get('content-type')||'application/json'});res.end(text);
  }catch{res.writeHead(502,{'content-type':'application/json'});res.end('{"error":"hospital server unreachable"}')}
}).listen(+process.env.PORT||4000,'127.0.0.1',()=>console.log('Console: http://localhost:'+(+process.env.PORT||4000)));
