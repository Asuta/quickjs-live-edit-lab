// Local catalog only: resource metadata and search never import or execute payloads.
import {lstat,readdir} from 'node:fs/promises';
import {readStoredManifest} from './resource-store.mjs';
import {join} from 'node:path';

const idPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reserved=/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function validId(s){return typeof s==='string'&&s.length<=80&&idPattern.test(s)&&!reserved.test(s);}
export function parseRef(ref){
  const match=/^([^@]+)(?:@v([1-9]\d*))?$/.exec(ref??'');
  if(!match||!validId(match[1])||(match[2]&&!Number.isSafeInteger(Number(match[2]))))throw Error('资源引用应为小写字母、数字和连字符组成的 ID，或 ID@v1');
  return {id:match[1],version:match[2]?Number(match[2]):undefined};
}
function text(value,label,limit){
  if(typeof value!=='string'||!value.trim()||value.length>limit||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw Error(`资源卡 ${label} 需要 1–${limit} 字符的有效文本`);
  return value.trim();
}
export function validateCard(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||!validId(input.id))throw Error('资源卡需要有效 id（小写英数和连字符，最长 80）');
  const known=new Set(['id','title','summary','origin','tags','entry','play','notes','license']);
  for(const key of Object.keys(input))if(!known.has(key))throw Error(`未知资源卡字段：${key}`);
  const {id}=input,title=text(input.title,'title',180),summary=text(input.summary,'summary',4000),origin=text(input.origin,'origin',1000);
  if(input.tags!==undefined&&(!Array.isArray(input.tags)||input.tags.length>40))throw Error('tags 应是最多 40 项的文字数组');
  const tags=[...new Set((input.tags??[]).map(t=>text(t,'tag',80)))];
  const card={id,title,summary,origin,tags};
  for(const key of ['entry','play','notes','license'])if(input[key]!==undefined)card[key]=text(input[key],key,key==='notes'?8000:2000);
  return card;
}
async function directoryEntries(path){
  try{
    if(!(await lstat(path)).isDirectory())throw Error(`不是普通资源目录：${path}`);
    return await readdir(path,{withFileTypes:true});
  }catch(e){if(e.code==='ENOENT')return [];throw e;}
}
async function versionsAt(library,id){
  return (await directoryEntries(join(library,id))).filter(e=>e.isDirectory()&&/^v[1-9]\d*$/.test(e.name))
    .map(e=>Number(e.name.slice(1))).filter(Number.isSafeInteger).sort((a,b)=>b-a);
}
async function load(library,id,version,checkPayload=false){
  const m=await readStoredManifest(library,id,version,{checkPayload});
  return {...m,contentRoot:join(library,id,`v${version}`,'files')};
}
function summaryOf(m){const {id,version,title,summary,origin,tags,createdAt,entry,play}=m;return {id,version,title,summary,origin,tags,createdAt,entry,play,fileCount:m.files.length};}
export async function inspectResource(library,ref,checkPayload=false){
  const {id,version}=parseRef(ref);
  const ids=await directoryEntries(library);
  if(!ids.some(e=>e.name===id&&e.isDirectory()))throw Error(`找不到资源：${ref}`);
  const versions=await versionsAt(library,id),n=version??versions[0];
  if(!versions.includes(n))throw Error(`找不到资源版本：${ref}`);
  return load(library,id,n,checkPayload);
}
export async function listResources(library,id,history=false){
  if(id!==undefined&&!validId(id))throw Error('列出历史版本时请使用无版本号的资源 ID');
  const directories=(await directoryEntries(library)).filter(e=>e.isDirectory()&&validId(e.name)&&(!id||id===e.name));
  directories.sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const result=[];
  for(const item of directories){
    const versions=await versionsAt(library,item.name);
    for(const n of id||history?versions:versions.slice(0,1))result.push(summaryOf(await load(library,item.name,n)));
  }
  return result;
}
const norm=s=>String(s).normalize('NFKC').toLowerCase().trim();
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const filler=new Set(['我','我要','想','找','找个','找一下','那个','一种','这个','之前','上次','的','把','和','与','要','游戏','资源','一下','想要']);
export function matchResources(cards,raw){
  const q=norm(raw);
  if(!q||q.length>1000)throw Error('请提供 1–1000 字符的搜索文字');
  const terms=[...new Set([...segmenter.segment(q)].filter(t=>t.isWordLike&&!filler.has(t.segment)).map(t=>t.segment))];
  const singles=terms.filter(t=>[...t].length===1&&t!==q);
  const substrings=terms.filter(t=>!singles.includes(t));
  // Adjacent Han pairs recover matches across different sentence/word boundaries.
  const pairs=new Set();for(const [run] of q.matchAll(/\p{Script=Han}{2,}/gu)){const cs=[...run];for(let i=1;i<cs.length;i++){const pair=cs[i-1]+cs[i];if(!filler.has(pair))pairs.add(pair);}}
  function score(c){
    const fields=[[c.title,5],[c.tags.join(' '),4],[c.id,3],[c.summary,2],[c.origin,1]].map(([s,w])=>[norm(s),w]);
    let value=0;
    for(const [s,w] of fields){
      if(s.includes(q))value+=12*w;
      for(const term of substrings)if(s.includes(term))value+=w;
      if(singles.length){
        const words=new Set([...segmenter.segment(s)].filter(t=>t.isWordLike).map(t=>t.segment));
        for(const term of singles)if(words.has(term))value+=w;
      }
      for(const pair of pairs)if(s.includes(pair))value+=.35*w;
    }
    return value;
  }
  return cards.map(card=>({card,rank:score(card)})).filter(x=>x.rank>0).sort((a,b)=>b.rank-a.rank||a.card.id.localeCompare(b.card.id,'en')).map(x=>x.card);
}
