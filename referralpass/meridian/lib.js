// Identity, signed messages, hash-chained audit, tiny HTTP server. No dependencies.
const fs=require('fs'),http=require('http'),crypto=require('crypto'),path=require('path');
module.exports=(dir,name,port,init)=>{
  const data=process.env.DATA_DIR||path.join(dir,'data'); fs.mkdirSync(data,{recursive:true});
  const kf=path.join(data,'key.pem'),sf=path.join(data,'state.json');
  if(!fs.existsSync(kf))fs.writeFileSync(kf,crypto.generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const key=crypto.createPrivateKey(fs.readFileSync(kf));
  const publicKey=crypto.createPublicKey(key).export({type:'spki',format:'pem'});
  const state=fs.existsSync(sf)?JSON.parse(fs.readFileSync(sf)):{transfers:{},audit:[],seen:{},...init};
  const url=process.env.PUBLIC_URL||`http://localhost:${port}`;
  const staffKey=process.env.STAFF_KEY||crypto.randomBytes(8).toString('hex');
  const save=()=>fs.writeFileSync(sf,JSON.stringify(state,null,1));
  const hash=e=>crypto.createHash('sha256').update(JSON.stringify([e.at,e.event,e.detail,e.prev])).digest('hex');
  const log=(event,detail)=>{const e={at:new Date().toISOString(),event,detail,prev:state.audit.at(-1)?.hash||''};e.hash=hash(e);state.audit.push(e);save()};
  const intact=()=>state.audit.every((e,i)=>e.hash===hash(e)&&e.prev===(i?state.audit[i-1].hash:''));
  const bytes=m=>Buffer.from(JSON.stringify([m.from,m.to,m.type,m.body,m.at,m.nonce,m.re]));
  const sign=(to,type,body,re='')=>{const m={from:url,to,type,body,at:Date.now(),nonce:crypto.randomUUID(),re};m.sig=crypto.sign(null,bytes(m),key).toString('base64');if(!['transfer.status','transfer.state'].includes(type))log('message.sent',{id:body.id,type,body});return m};
  const getJSON=async(u,o={})=>{const r=await fetch(u,{...o,redirect:'error',signal:AbortSignal.timeout(5000)});const j=await r.json();if(!r.ok)throw Error(j.error||r.status);return j};
  // Trust only the configured peer; its public key comes from its manifest.
  const verify=async(m,peer)=>{
    if(m.from!==peer||m.to!==url)throw Error('untrusted sender or wrong recipient');
    const man=await getJSON(peer+'/.well-known/agent.json');
    if(!crypto.verify(null,bytes(m),man.publicKey,Buffer.from(m.sig,'base64')))throw Error('bad signature');
    if(Math.abs(Date.now()-m.at)>60000)throw Error('message too old');
    if(!['transfer.status','transfer.state'].includes(m.type))log('message.verified',{id:m.body.id,type:m.type});
    return m;
  };
  const serve=(manifest,routes,view)=>http.createServer(async(req,res)=>{
    const send=(c,v,t='application/json')=>{res.writeHead(c,{'content-type':t});res.end(t==='application/json'?JSON.stringify(v):v)};
    let body={};
    try{
      if(req.url==='/.well-known/agent.json')return send(200,{name,url,publicKey,...manifest});
      if(req.url==='/')return send(200,fs.readFileSync(path.join(dir,'ui.html')),'text/html; charset=utf-8');
      let s='';for await(const c of req){s+=c;if(s.length>20000)throw Error('too large')}
      body=s?JSON.parse(s):{};
      if(req.url!=='/a2a'&&req.headers['x-staff-key']!==staffKey)return send(401,{error:'staff key required'});
      if(req.url==='/api/state')return send(200,{...view(),audit:state.audit.slice(-200),auditIntact:intact()});
      const fn=routes[req.url];if(!fn||req.method!=='POST')return send(404,{error:'not found'});
      send(200,await fn(body));save();
    }catch(e){if(req.url.startsWith('/api/'))log('action.refused',{id:body.id,action:req.url,reason:e.message});send(400,{error:e.message})}
  }).listen(port,()=>console.log(`${name}: ${url}\nStaff key: ${staffKey}`));
  return{state,save,log,sign,verify,getJSON,serve,url};
};
