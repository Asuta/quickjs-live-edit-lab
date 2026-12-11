// Shared wire format: the page is the sole writer; the worker never waits for it.
export const stages=Object.freeze(['boot','idle','hidden','fault','between-frames','input.flush','input.command',
  'game.tick','game.ticked','frame.encode','frame.encoded','scene.update','draw.submit','draw.copy',
  'draw.present','draw.presented','hud.update','performance.sample','release','input.install']);
export const quietStages=new Set(['idle','hidden','fault']);
// Slot: seq, stage, round, steps, time, candidate hash flags, bundle hi/lo, render hi/lo.
export const slots=24, width=10, header=2, heartbeat=0, visibility=1;
export const stallMs=2500, silentMs=5000, sendMs=1250;
export const isStalled=(hidden,mainAgeMs,checkpointAgeMs)=>!hidden&&mainAgeMs>=stallMs&&checkpointAgeMs>=stallMs;
export const now32=()=>(performance.timeOrigin+performance.now())>>>0;
export function elapsed(now,then){const age=(now-then)>>>0;return age<0x80000000?age:0;}
const hexWord=n=>(n>>>0).toString(16).padStart(8,'0');
const readHash=(words,off)=>hexWord(Atomics.load(words,off))+hexWord(Atomics.load(words,off+1));

export function readCheckpoints(words){
  const rows=[];
  for(let i=0;i<slots;i++){
    const off=header+i*width, seq=Atomics.load(words,off)>>>0;
    if(!seq)continue;
    const stage=stages[Atomics.load(words,off+1)];
    const round=Atomics.load(words,off+2), steps=Atomics.load(words,off+3);
    const time=Atomics.load(words,off+4)>>>0;
    const flags=Atomics.load(words,off+5);
    const candidate=flags&&{bundle:flags&1?readHash(words,off+6):null,render:flags&2?readHash(words,off+8):null};
    // An incomplete or overwritten slot must not obscure the last complete checkpoint.
    if(stage&&(Atomics.load(words,off)>>>0)===seq)rows.push({seq,stage,round:round<0?null:round,steps:steps<0?null:steps,time,
      ...(candidate?{candidate}:{})});
  }
  return rows.sort((a,b)=>(a.seq-b.seq)|0);
}
