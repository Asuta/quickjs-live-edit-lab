// Trusted local CLI: never eval a developer patch in Node; ship it to the page's isolated planner.
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {examples} from './examples.mjs';
const base='http://127.0.0.1:'+Number(process.env.PLATFORMER_PORT??4390);
const [verb,...args]=process.argv.slice(2);
async function api(path,body){const r=await fetch(base+path,{headers:{'X-Scene-Edit':'1',...(body?{'Content-Type':'application/json'}:{})},method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(6000)});
  const data=await r.json();if(!r.ok)throw Error(data.error??String(r.status));return data;}
function help(){throw Error('list | inspect SESSION | preview/apply GENERATION SESSION ROUND BUNDLE RECIPE-OR-JSON-FILE [ID] | result GENERATION ID');}
async function main(){
  if(verb==='list')return api('/edit/sessions');
  if(verb==='result'&&args.length===2)return api(`/edit/result?generation=${encodeURIComponent(args[0])}&id=${encodeURIComponent(args[1])}`);
  let q;
  if(verb==='inspect'&&args.length===1){const {generation}=await api('/edit/sessions');q={generation,session:args[0],kind:verb,id:randomUUID()};}
  else if(['preview','apply'].includes(verb)&&[5,6].includes(args.length)){
    const [generation,session,round,bundle,input,id=randomUUID()]=args;
    const recipe=Object.hasOwn(examples,input)?examples[input]:JSON.parse(await readFile(input,'utf8'));
    q={kind:verb,generation,session,round:Number(round),bundle,id,ops:recipe.ops,plan:recipe.plan,expectEpoch:recipe.expectEpoch};
  }else help();
  console.error(`operation=${q.id} generation=${q.generation} — 如超时，仅使用 result 查询`);
  let r=await api('/edit/request',q);const until=Date.now()+6500;
  while(r.status==='sent'&&Date.now()<until){await new Promise(k=>setTimeout(k,170));r=await api(`/edit/result?generation=${encodeURIComponent(q.generation)}&id=${encodeURIComponent(q.id)}`);}
  if(!['inspected','previewed','applied'].includes(r.status))process.exitCode=2;return {generation:q.generation,...r};
}
try{console.log(JSON.stringify(await main(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
