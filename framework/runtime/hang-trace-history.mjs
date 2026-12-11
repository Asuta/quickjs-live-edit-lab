import {validSession} from './fault-history.mjs';
import {slots,stages,quietStages,isStalled,silentMs} from './hang-trace-protocol.mjs';

export const maxTraceBytes=6144;
const hashes=/^[0-9a-f]{16}$/;
const backends=new Set(['canvas2d','webgl2','webgpu']);
const uint=(n,max=0x7fffffff)=>Number.isInteger(n)&&n>=0&&n<=max;
const progress=n=>n===null||uint(n);
const hash=value=>typeof value==='string'&&hashes.test(value)?value:null;

export function createHangTraceHistory(now=Date.now){
  const rows=new Map(),known=new Set(stages);
  return {
    record(data){
      if(!data||!validSession(data.session)||!Number.isSafeInteger(data.seq)||data.seq<1||
        typeof data.hidden!=='boolean'||!uint(data.mainAgeMs)||!Array.isArray(data.checkpoints)||
        data.checkpoints.length<1||data.checkpoints.length>slots)return false;
      const checkpoints=[];let prior;
      for(const p of data.checkpoints){
        if(!p||!uint(p.seq,0xffffffff)||!p.seq||prior!==undefined&&((p.seq-prior)|0)<=0||
          !known.has(p.stage)||!progress(p.round)||!progress(p.steps)||!uint(p.ageMs))return false;
        const target=p.candidate;
        const candidate=target&&{bundle:hash(target.bundle),render:hash(target.render)};
        prior=p.seq;checkpoints.push({seq:p.seq,stage:p.stage,round:p.round,steps:p.steps,ageMs:p.ageMs,
          ...(candidate?.bundle||candidate?.render?{candidate}:{})});
      }
      const previous=rows.get(data.session);
      if(previous&&previous.seq>=data.seq)return true;
      const last=checkpoints.at(-1),receivedAt=now();
      const {session,seq,mainAgeMs,hidden}=data;
      const bundle=hash(data.bundle),render=hash(data.render),backend=backends.has(data.backend)?data.backend:null;
      const state=hidden?'hidden':isStalled(hidden,mainAgeMs,last.ageMs)?'suspected-stall':
        quietStages.has(last.stage)?last.stage:'responsive';
      const priorStall=previous?.lastStall;
      const lastStall=state==='suspected-stall'&&priorStall?.last.seq!==last.seq?
        {observedAt:receivedAt,bundle,render,backend,last,mainAgeMs,checkpoints}:priorStall??null;
      rows.delete(session);
      rows.set(session,{session,seq,receivedAt,last,checkpoints,bundle,render,backend,mainAgeMs,state,lastStall});
      if(rows.size>32)rows.delete(rows.keys().next().value);
      return true;
    },
    query(online,{session=null,full=false}={}){
      const time=now(),result=[];
      for(const row of rows.values()){
        if(session&&session!==row.session)continue;
        const {checkpoints,lastStall,state,...summary}=row;
        const connected=online.has(row.session),workerAgeMs=Math.max(0,time-row.receivedAt);
        const current=!connected&&workerAgeMs>=silentMs?'disconnected':
          connected&&workerAgeMs>=silentMs&&state!=='hidden'?'worker-silent':state;
        result.push({...summary,connected,workerAgeMs,state:current,
          lastStall:full||!lastStall?lastStall:{observedAt:lastStall.observedAt,last:lastStall.last},...(full?{checkpoints}:{})});
      }
      return result.reverse();
    },
  };
}
