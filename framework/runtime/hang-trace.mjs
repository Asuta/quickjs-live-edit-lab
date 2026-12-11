import {stages,slots,width,header,heartbeat,visibility,now32} from './hang-trace-protocol.mjs';

const noop=()=>{};
const disabled=Object.freeze({mark:noop,version:noop,candidate:()=>noop,close:noop});
const codes=new Map(stages.map((stage,index)=>[stage,index]));
const counter=(n,fallback)=>n===undefined?fallback:
  Number.isInteger(n)&&n>=0&&n<=0x7fffffff?n:-1;

export function createHangTrace(session){
  if(!globalThis.crossOriginIsolated||typeof SharedArrayBuffer!=='function')return disabled;
  let worker;
  try{
    const memory=new SharedArrayBuffer((header+slots*width)*Int32Array.BYTES_PER_ELEMENT);
    const words=new Int32Array(memory);
    const beat=()=>Atomics.store(words,heartbeat,now32());
    const syncVisibility=()=>{Atomics.store(words,visibility,document.hidden?1:0);beat();};
    syncVisibility();
    worker=new Worker('/hang-trace-worker.mjs',{type:'module',name:'game-hang-watchdog'});
    worker.postMessage({session,memory});
    // Prove the event loop is responsive even if rAF is paused or an async release is pending.
    const timer=setInterval(beat,500);
    let seq=0,slot=0,round=-1,steps=-1,closed=false;
    let bundle,render,backend;
    const close=()=>{
      if(closed)return;
      closed=true;clearInterval(timer);document.removeEventListener('visibilitychange',syncVisibility);worker.terminate();
    };
    document.addEventListener('visibilitychange',syncVisibility);
    worker.addEventListener('error',close,{once:true});
    function mark(stage,f,candidate){
      const code=codes.get(stage);
      if(closed||code===undefined)return;
      if(f){round=counter(f.round,-1);steps=counter(f.steps,-1);}
      seq=(seq+1)>>>0||1;
      const off=header+slot*width;slot=(slot+1)%slots;
      Atomics.store(words,off,0);
      Atomics.store(words,off+1,code);
      Atomics.store(words,off+2,round);
      Atomics.store(words,off+3,steps);
      Atomics.store(words,off+4,now32());
      Atomics.store(words,off+5,candidate?.[0]??0);
      if(candidate)for(let i=1;i<candidate.length;i++)Atomics.store(words,off+5+i,candidate[i]);
      Atomics.store(words,off,seq);
    }
    return {mark,candidate(targetBundle,targetRender){
      // Copy version words into each candidate checkpoint, not into shared mutable page metadata.
      const valid=value=>typeof value==='string'&&/^[0-9a-f]{16}$/.test(value);
      const flags=(valid(targetBundle)?1:0)|(valid(targetRender)?2:0);
      const part=(value,start)=>Number.parseInt(value.slice(start,start+8),16);
      const hashes=flags?[flags,flags&1?part(targetBundle,0):0,flags&1?part(targetBundle,8):0,
        flags&2?part(targetRender,0):0,flags&2?part(targetRender,8):0]:null;
      return (stage,f)=>mark(stage,f,hashes);
    },version(nextBundle,nextRender,nextBackend){
      if(closed||nextBundle===bundle&&nextRender===render&&nextBackend===backend)return;
      bundle=nextBundle;render=nextRender;backend=nextBackend;
      worker.postMessage({bundle,render,backend});
    },close};
  }catch{worker?.terminate();return disabled;}
}
