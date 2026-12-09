import {randomUUID} from 'node:crypto';
import {readFile,rename,unlink,writeFile} from 'node:fs/promises';

const maxSessions=30,maxEvents=16,maxOlderFailures=132;
export const validSession=value=>typeof value==='string'&&/^[-\w]{1,48}$/.test(value);
const uint=value=>Number.isSafeInteger(value)&&value>=0;
function normalize(raw){
  if(!raw||!validSession(raw.session)||!uint(raw.seq)||!uint(raw.at)||
    !['failed','recovered'].includes(raw.state)||typeof raw.stage!=='string'||!/^[-\w.]{1,80}$/.test(raw.stage))throw Error('invalid fault event');
  const {session,seq,state,at,stage,issue='runtime'}=raw;
  if(typeof issue!=='string'||!/^[-\w.]{1,48}$/.test(issue))throw Error('invalid fault issue');
  const event={session,seq,state,at,stage,issue};
  if(state==='failed'&&(typeof raw.message!=='string'||!raw.message))throw Error('missing fault message');
  for(const [key,size] of Object.entries({message:2048,stack:4096,source:256,code:64,eventType:48,bundle:32,renderHash:32,inputHash:32})){
    if(typeof raw[key]==='string'&&raw[key])event[key]=raw[key].slice(0,size);
  }
  for(const key of ['round','steps'])if(uint(raw[key]))event[key]=raw[key];
  return event;
}

// Keep the sequence of failures and recoveries separate from publication receipts.
// A late failure must still be available for diagnosis after the repair POST arrives.
export async function openFaultHistory(directory){
  const file=new URL('.runtime-faults.json',directory),sessions=new Map();
  let storageError=null,pending=Promise.resolve();
  function insert(event){
    const events=sessions.get(event.session)??[];
    const cutoff=events.at(-maxEvents)?.seq;
    if(events.some(old=>old.seq===event.seq)||cutoff!==undefined&&event.seq<cutoff)return false;
    events.push(event);events.sort((a,b)=>a.seq-b.seq);
    // Keep older outstanding faults while another input listener cycles through repairs.
    const recent=events.slice(-maxEvents),seen=new Set(recent.map(e=>e.issue)),older=[];
    for(let i=events.length-maxEvents-1;i>=0&&older.length<maxOlderFailures;i--){
      const e=events[i];
      if(!seen.has(e.issue)&&e.state==='failed')older.push(e);
      seen.add(e.issue);
    }
    sessions.delete(event.session);sessions.set(event.session,older.reverse().concat(recent));
    if(sessions.size>maxSessions)sessions.delete(sessions.keys().next().value);
    return true;
  }
  try{
    const saved=JSON.parse(await readFile(file,'utf8'));
    if(!Array.isArray(saved)||saved.length>maxSessions*(maxEvents+maxOlderFailures))throw Error('invalid fault history');
    for(const raw of saved){const event=normalize(raw);insert({...event,receivedAt:uint(raw.receivedAt)?raw.receivedAt:event.at});}
  }catch(error){if(error.code!=='ENOENT')storageError=String(error.message);}

  async function save(){
    const tmp=new URL(`${file.href}.${randomUUID()}.tmp`);
    try{
      await writeFile(tmp,JSON.stringify([...sessions.values()].flat()),{flag:'wx',mode:0o600});
      await rename(tmp,file);storageError=null;
    }catch(error){storageError=String(error.message);await unlink(tmp).catch(()=>{});}
  }
  return {
    async record(raw){
      if(insert({...normalize(raw),receivedAt:Date.now()})||storageError)pending=pending.then(save);
      await pending;
    },
    query(online,{session,limit=10,full=false}={}){
      const recent=[],active=[];
      for(const [id,events] of sessions){
        if(session&&id!==session)continue;
        const recoveries=new Map(),seen=new Set();
        for(let i=events.length-1;i>=0;i--){
          const e=events[i],latest=!seen.has(e.issue);seen.add(e.issue);
          if(e.state==='recovered'){recoveries.set(e.issue,e);continue;}
          const recovery=recoveries.get(e.issue),connected=online.has(id),entry={...e,connected};
          if(recovery)entry.recovered={seq:recovery.seq,at:recovery.at,stage:recovery.stage,bundle:recovery.bundle,renderHash:recovery.renderHash,inputHash:recovery.inputHash};
          if(latest&&connected)active.push(entry);
          // Collapse repeated failures without conflating different builds, inputs or recovery episodes.
          const prior=recent.at(-1);
          if(prior&&prior.issue===entry.issue&&prior.session===id&&prior.recovered?.seq===entry.recovered?.seq&&prior.stage===entry.stage&&
            prior.message===entry.message&&prior.code===entry.code&&prior.eventType===entry.eventType&&
            prior.bundle===entry.bundle&&prior.renderHash===entry.renderHash&&prior.inputHash===entry.inputHash&&
            prior.source===entry.source&&prior.stack===entry.stack){prior.count++;prior.firstAt=entry.at;}
          else recent.push({...entry,count:1,firstAt:entry.at});
        }
      }
      recent.sort((a,b)=>b.receivedAt-a.receivedAt||b.seq-a.seq);
      const newest=recent.slice(0,limit);
      if(!full)for(const entry of [...newest,...active])delete entry.stack;
      return {active,recent:newest,...(storageError?{storageError}:{})};
    },
  };
}
