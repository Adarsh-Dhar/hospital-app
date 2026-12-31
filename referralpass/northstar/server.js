// Hospital A: referring agent.
const L=require('./lib');
const B=process.env.PEER_URL||'http://localhost:4002';
const {state,save,log,sign,verify,getJSON,serve}=L(__dirname,'Northstar District General',+process.env.PORT||4001,{});
async function ask(type,body){
  const m=sign(B,type,body);
  const r=await verify(await getJSON(B+'/a2a',{method:'POST',body:JSON.stringify(m)}),B);
  if(r.re!==m.nonce||r.body.id!==body.id)throw Error('reply does not match request');
  const t=state.transfers[body.id];
  if(r.body.status!==t.status){t.status=r.body.status;log('status.'+t.status,{id:t.id,sig:r.sig})}
  Object.assign(t,{missing:r.body.missing,reason:r.body.reason,receipt:r.body.receipt,warning:r.body.warning});
  if(['accepted','en_route'].includes(t.status)&&t.ackedAt!==t.receipt.acceptedAt){
    const prev=t.ackedAt;t.ackedAt=t.receipt.acceptedAt;t.proof=r;
    try{await ask('transfer.ack',{id:t.id});log('acceptance.verified',{id:t.id})}catch(e){t.ackedAt=prev;throw e}
  }
  save();return t;
}
const pick=p=>Object.fromEntries(['patientRef','approvedBy','service','bed','urgency','consentRef','report'].map(k=>[k,p[k]]));
const get=id=>{const t=state.transfers[id];if(!t)throw Error('unknown transfer');return t};
serve({role:'referrer'},{
  '/api/request':async p=>{
    for(const k of['patientRef','approvedBy','service','bed','urgency'])if(!String(p[k]||'').trim())throw Error(k+' is required');
    if(!p.patientRef.startsWith('SIM-'))throw Error('demo accepts synthetic SIM- references only');
    const man=await getJSON(B+'/.well-known/agent.json').catch(()=>null);
    if(man&&(man.protocol!=='referralpass/0.1'||!man.services.includes(p.service)))throw Error('receiver does not support this protocol or service');
    const id='TR-'+require('crypto').randomUUID().slice(0,8);
    state.transfers[id]={...pick(p),id,status:'sending'};log('request.approved',{id,by:p.approvedBy});
    log(man?'discovery.ok':'discovery.offline',{id,receiver:man?.name,services:man?.services,protocol:man?.protocol});
    return ask('transfer.request',{...pick(p),id}).catch(()=>state.transfers[id]);
  },
  '/api/eta':async({id,etaMinutes})=>{get(id);return ask('transfer.eta',{id,etaMinutes})},
  '/api/info':async({id,consentRef,report})=>{get(id);return ask('transfer.info',{id,consentRef,report})},
  '/api/depart':async({id,etaMinutes})=>{
    get(id);const t=await ask('transfer.status',{id});
    if(t.status!=='accepted')throw Error('no active acceptance: '+t.status);
    return ask('transfer.depart',{id,etaMinutes});
  }
},()=>({transfers:Object.values(state.transfers)}));
setInterval(()=>Object.values(state.transfers).filter(t=>!['rejected','handed_over'].includes(t.status))
  .forEach(t=>ask(t.status==='sending'?'transfer.request':'transfer.status',t.status==='sending'?{...pick(t),id:t.id}:{id:t.id}).catch(()=>{})),+process.env.POLL_MS||3000);
