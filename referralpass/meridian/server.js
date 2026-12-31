// Hospital B: receiving agent. The agent prepares; only staff decide.
const L=require('./lib');
const A=process.env.PEER_URL||'http://localhost:4001';
const STALE=15*60e3, VALID=+process.env.ACCEPT_MS||30*60e3;
const SERVICES=['neurosurgery','cardiology','trauma'];
const {state,save,log,sign,verify,serve}=L(__dirname,'Meridian Regional Specialist',+process.env.PORT||4002,{capacity:{icu:{},general:{}}});
const view=t=>({...t,warning:t.status==='en_route'&&t.etaAt>t.receipt.validUntil?'acceptance expires before arrival: reconfirm':undefined,status:t.status==='accepted'&&Date.now()>t.receipt.validUntil?'expired':t.status});
const holds=(bed,not)=>Object.values(state.transfers).filter(t=>t.id!==not&&t.bed===bed&&['accepted','en_route'].includes(view(t).status)).length;
const capacity=(bed,not)=>{const c=state.capacity[bed];if(!c)return'unknown';if(!c.at)return'unknown';if(Date.now()-c.at>STALE)return'stale';return c.free-holds(bed,not)>0?'verified':'unavailable'};
const missing=t=>['consentRef','report'].filter(k=>!String(t[k]||'').trim());
const get=id=>{const t=state.transfers[id];if(!t)throw Error('unknown transfer');return t};
const need=(v,msg)=>{if(!v)throw Error(msg)};
const set=(t,status,detail={})=>{t.status=status;log('transfer.'+status,{id:t.id,...detail});
  if(status==='awaiting_clinician')log('capacity.checked',{id:t.id,bed:t.bed,result:capacity(t.bed)});return view(t)};
serve({role:'receiver',protocol:'referralpass/0.1',services:SERVICES},{
  '/a2a':async msg=>{
    await verify(msg,A);
    for(const n in state.seen)if(Date.now()-state.seen[n]>120e3)delete state.seen[n];
    need(!state.seen[msg.nonce],'replayed message');state.seen[msg.nonce]=Date.now();
    const b=msg.body;let t=state.transfers[b.id];
    if(msg.type==='transfer.request'){
      if(t){need(t.patientRef===b.patientRef&&t.service===b.service,'id reused for another request')}else{need(b.patientRef&&b.approvedBy,'referrer approval missing');need(state.capacity[b.bed],'unknown bed type');
      t=state.transfers[b.id]={id:b.id,patientRef:b.patientRef,approvedBy:b.approvedBy,service:b.service,bed:b.bed,urgency:b.urgency,consentRef:b.consentRef,report:b.report};
      if(!SERVICES.includes(t.service)){t.reason='service not offered';set(t,'rejected')}
      else set(t,missing(t).length?'needs_info':'awaiting_clinician');}
    }else if(msg.type==='transfer.info'){
      need(get(b.id).status==='needs_info','no information was requested');
      Object.assign(t,{consentRef:b.consentRef,report:b.report});set(t,missing(t).length?'needs_info':'awaiting_clinician');
    }else if(msg.type==='transfer.depart'){
      need(view(get(b.id)).status==='accepted','no active acceptance');t.eta=b.etaMinutes;t.etaAt=Date.now()+t.eta*60e3;set(t,'en_route',{eta:t.eta});
    }else if(msg.type==='transfer.eta'){
      need(get(b.id).status==='en_route','not in transit');t.etaAt=Date.now()+b.etaMinutes*60e3;log('transport.eta',{id:t.id,minutes:b.etaMinutes});
    }else if(msg.type==='transfer.ack'){
      need(get(b.id).receipt,'nothing to acknowledge');log('acceptance.acknowledged',{id:t.id});
    }else need(msg.type==='transfer.status'&&get(b.id),'unknown message type');
    const v=view(t);
    return sign(A,'transfer.state',{id:v.id,status:v.status,missing:missing(v),reason:v.reason,receipt:v.receipt,warning:v.warning},msg.nonce);
  },
  '/api/capacity':async({bed,free})=>{need(state.capacity[bed]&&Number.isInteger(free)&&free>=0,'invalid capacity');state.capacity[bed]={free,at:Date.now(),ref:'CAP-'+Date.now()};log('capacity.verified',{bed,free});return{ok:true}},
  '/api/decide':async({id,action,clinician,reason,specialistConfirmed})=>{
    const t=get(id),s=view(t).status;need(clinician?.trim(),'clinician name required');
    if(action==='accept'){
      need(['awaiting_clinician','expired','revoked','accepted','en_route'].includes(s),'cannot accept from '+s);
      need(!missing(t).length,'information missing');need(specialistConfirmed,'specialist not confirmed');
      need(capacity(t.bed,id)==='verified','capacity is '+capacity(t.bed,id));
      t.receipt={requestId:id,service:t.service,bed:t.bed,capacityRef:state.capacity[t.bed].ref,authorisedBy:clinician,acceptedAt:Date.now(),validUntil:Date.now()+VALID,reservation:'demo ledger hold'};
      return set(t,s==='en_route'?'en_route':'accepted',{clinician});
    }
    need(reason?.trim()||!['reject','revoke'].includes(action),'reason required');
    if(action==='reject'){need(['awaiting_clinician','needs_info'].includes(s),'cannot reject from '+s);t.reason=reason;return set(t,'rejected',{clinician,reason})}
    if(action==='ask'){need(s==='awaiting_clinician'&&reason?.trim(),'a question is required while awaiting review');t.reason=reason;return set(t,'needs_info',{clinician,question:reason})}
    if(action==='revoke'){need(['accepted','en_route'].includes(s),'nothing to revoke');t.reason=reason;return set(t,'revoked',{clinician,reason})}
    if(action==='arrive'){
      need(t.receipt&&!['arrived','handed_over'].includes(s),'cannot record arrival');
      const active=['accepted','en_route'].includes(s);
      if(active){const c=state.capacity[t.bed];c.free=Math.max(0,c.free-1)}
      return set(t,'arrived',{clinician,acceptanceActive:active});
    }
    need(action==='handover'&&s==='arrived','record arrival first');return set(t,'handed_over',{clinician});
  }
},()=>({transfers:Object.values(state.transfers).map(view),capacity:Object.fromEntries(Object.keys(state.capacity).map(b=>[b,{state:capacity(b),free:state.capacity[b].free,held:holds(b)}]))}));
