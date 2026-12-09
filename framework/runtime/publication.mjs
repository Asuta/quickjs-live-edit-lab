import {readFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// The writer and publisher must hash exactly the same decoded source, in the same order.
export const sourceHash=text=>createHash('sha256').update(text).digest('hex').slice(0,16);
export const sceneBundleHash=parts=>sourceHash(parts.join(':'));
export async function readSource(file,strictUtf8=false,maxBytes=65536){
  const info=await stat(file);
  if(strictUtf8&&!info.isFile())throw Error('输入模块必须是普通文件');
  if(info.size>maxBytes)throw Error(`模块超出 ${maxBytes/1024} KiB 限制`);
  const bytes=await readFile(file);
  const s=strictUtf8?new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes):bytes.toString('utf8');
  if(Buffer.byteLength(s)>maxBytes||s.includes('\0'))throw Error('模块过大或含 NUL');return s;
}

// The hold file may be created AND removed during one read. Track directory changes as
// well as source replacement/in-place edits. fs.watch is a hint, never the only guard.
async function stamp(file,optional){
  try{
    const s=await stat(file,{bigint:true});
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  }catch(e){if(e.code==='ENOENT'||optional)return null;throw e;}
}

export async function readPublication(directory,files,read,generation,optional=new Set()){
  const hold=new URL('.scene-hold',directory);
  const paths=[directory,hold,...files];
  const stamps=()=>Promise.all(paths.map(file=>stamp(file,optional.has(file))));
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
