import {readCheckpoints,heartbeat,visibility,now32,elapsed,isStalled,sendMs} from './hang-trace-protocol.mjs';

let words,session,version={},sending=false,lastAttempt=-Infinity,stallCheckpoint=0,seq=0;
async function sample(){
  if(sending)return;
  const rows=readCheckpoints(words),last=rows.at(-1);
  if(!last)return;
  const now=now32(),mainAgeMs=elapsed(now,Atomics.load(words,heartbeat)>>>0),hidden=!!Atomics.load(words,visibility);
  const stalled=isStalled(hidden,mainAgeMs,elapsed(now,last.time));
  if(performance.now()-lastAttempt<sendMs&&(!stalled||stallCheckpoint===last.seq))return;
  lastAttempt=performance.now();
  stallCheckpoint=stalled?last.seq:0;
  const checkpoints=rows.map(({time,...row})=>({...row,ageMs:elapsed(now,time)}));
  sending=true;
  try{
    await fetch('/hang-trace',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({session,seq:++seq,...version,mainAgeMs,hidden,checkpoints}),signal:AbortSignal.timeout(2500)});
  }catch{/* A later sample retries without retaining an unbounded queue. */}
  finally{sending=false;}
}
self.onmessage=({data})=>{
  if(!words&&data.memory){
    session=data.session;words=new Int32Array(data.memory);
    setInterval(sample,250);
  }else if(words){
    version={bundle:data.bundle,render:data.render,backend:data.backend};
  }
};
