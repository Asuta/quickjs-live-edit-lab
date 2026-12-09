import {randomUUID} from 'node:crypto';
import {constants,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {open,realpath,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {readSource,sourceHash,sceneBundleHash,LISTENER_BYTES} from './publication.mjs';

export function releaseNoteFile(directory,channel){
  if(channel!=='scene'&&channel!=='input')throw Error('通道必须为 scene 或 input');
  return new URL(`.release-note-${channel}.json`,directory);
}
function normalizedSummary(value){
  if(typeof value!=='string'||/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value))return;
  const text=value.trim();
  if(text&&[...text].length<=160)return text;
}

// Optional metadata never becomes a publication error. Do not allocate an arbitrarily large
// buffer or block on a FIFO if an editor replaces a note with a non-regular file.
export async function readReleaseNote(file){
  const handle=await open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0));
  try{
    const s=await handle.stat();
    if(!s.isFile()||s.size>4096)return;
    const buffer=Buffer.alloc(s.size+1),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
    if(bytesRead!==s.size)return;
    const note=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead)));
    // Earlier CLI versions wrote no issuance ID. Each atomic replacement was a new note.
    if(note?.channel && !note.id)note.id=sourceHash(`${s.dev}:${s.ino}:${s.mtimeMs}:${buffer.toString('base64')}`);
    return note;
  }finally{await handle.close();}
}

// Observe each stable batch, including scans with unchanged source. A note arriving late or
// for a different hash expires on observation. Keep the last issuance per channel across restarts.
export async function createNoteConsumer(directory,channel){
  const marker=new URL(`.release-note-${channel}-used.json`,directory);
  let lastId,recordReadable=true;
  try{lastId=(await readReleaseNote(marker))?.id;}
  catch(error){recordReadable=error.code==='ENOENT';}
  return (note,hash)=>{
    if(note?.channel!==channel||typeof note.id!=='string'||!/^[-0-9a-f]{16,36}$/.test(note.id)||note.id===lastId)return;
    const summary=normalizedSummary(note.summary);
    if(!summary)return;
    const eligible=recordReadable&&note.hash===hash;
    lastId=note.id;
    // Replace our own marker, never remove or edit the author's file (a newer note may be in flight).
    // This is synchronous with the publication decision, after verifying the stable source snapshot.
    const tmp=new URL(`${marker.href}.${randomUUID()}.tmp`);
    try{
      writeFileSync(tmp,JSON.stringify({id:note.id}),{flag:'wx'});
      renameSync(tmp,marker);
    }catch{
      try{unlinkSync(tmp);}catch{}
      return; // Optional metadata must never block the actual release.
    }
    recordReadable=true;
    if(eligible)return summary;
  };
}

// directory is the game root URL. The standard template serves a migration-enabled scene;
// callers with migration disabled must omit that module from the bundle hash.
export async function writeReleaseNote(directory,channel,summary,{migration=true}={}){
  const target=releaseNoteFile(directory,channel),text=normalizedSummary(summary);
  if(!text)throw Error('更新说明须为 1–160 个字符的单行文字，不可含控制字符');
  const files=channel==='input'?['input.mjs']:['game.mjs','renderer.mjs','listeners.json',...(migration?['migration.mjs']:[])];
  const hashes=await Promise.all(files.map(async name=>sourceHash(await readSource(new URL(name,directory),name==='input.mjs'||name==='migration.mjs',name==='listeners.json'?LISTENER_BYTES:undefined))));
  const hash=channel==='input'?hashes[0]:sceneBundleHash(hashes),note={id:randomUUID(),channel,hash,summary:text};
  // A reader sees either the old note or the complete new one. Writers on different channels
  // never share a destination; same-channel races replace a whole note (last rename wins).
  const tmp=new URL(`${target.href}.${randomUUID()}.tmp`),handle=await open(tmp,'wx');
  try{
    try{await handle.writeFile(JSON.stringify(note)+'\n','utf8');}finally{await handle.close();}
    // Windows may briefly lock the destination during another reader/rename. Never unlink
    // the destination as a workaround: a bounded retry preserves the previous valid note.
    for(let attempt=0;;attempt++){
      try{await rename(tmp,target);break;}catch(e){
        if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=6)throw e;
        await sleep(10*(2**attempt));
      }
    }
  }catch(error){await unlink(tmp).catch(()=>{});throw error;}
  return note;
}

const usage='用法：在游戏根目录运行 node runtime/release-note.mjs <scene|input> "本次实际改动" [--no-migration]';
async function isCliEntry(){
  if(typeof import.meta.main==='boolean')return import.meta.main;
  // Node 22 before 22.18 has no import.meta.main. Resolve both sides through directory links.
  if(!process.argv[1])return false;
  const entry=await realpath(process.argv[1]).catch(()=>null);
  return entry!==null&&entry===await realpath(new URL(import.meta.url));
}
if(await isCliEntry()){
  const args=process.argv.slice(2);
  try{
    if(args.length===1&&['-h','--help'].includes(args[0]))console.log(usage);
    else{
      const [channel,summary,flag]=args;
      if(!(args.length===2||(args.length===3&&channel==='scene'&&flag==='--no-migration')))throw Error(usage);
      const note=await writeReleaseNote(pathToFileURL(process.cwd()+path.sep),channel,summary,{migration:!flag});
      console.log(`${note.channel} ${note.hash}: ${note.summary}`);
    }
  }catch(error){console.error(error.message);process.exitCode=1;}
}
