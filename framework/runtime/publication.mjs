import {stat} from 'node:fs/promises';

// The hold file may be created AND removed during one read. Track directory changes as
// well as source replacement/in-place edits. fs.watch is a hint, never the only guard.
async function stamp(file){
  try{
    const s=await stat(file,{bigint:true});
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
}

export async function readPublication(directory,files,read,generation){
  const hold=new URL('.scene-hold',directory);
  const paths=[directory,hold,...files];
  const stamps=()=>Promise.all(paths.map(stamp));
  for(;;){
    const epoch=generation();
    const before=await stamps();
    if(before[1]!==null)return null;
    // Keep failures in the batch too; a transient partial save must not emit a rejection.
    const results=await Promise.allSettled(files.map(read));
    const after=await stamps();
    if(after[1]!==null)return null;
    if(generation()===epoch&&before.every((value,i)=>value===after[i]))return results;
    // Discard ALL observations, including the independent input adapter offer, and read afresh.
  }
}
