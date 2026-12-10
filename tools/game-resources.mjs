import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {validateCard,inspectResource,listResources,matchResources} from './resource-catalog.mjs';
import {saveSnapshot,checkoutSnapshot} from './resource-store.mjs';

const help=`本地游戏资源库（不会启动或修改游戏）
  resources location                         显示资源库路径；不创建目录
  resources list [id]                        列最新资源，或某资源的全部版本
  resources search "起步快 松手不飘" [--history]  按体验查找，可包含历史版本
  resources show id[@v1]                     读取资源卡、文件清单和内容目录
  resources save <来源目录> --card <卡片.json> --request "玩家的入库指令" [--include <相对路径> ...]
  resources checkout id[@v1] <新目录> [--include <相对路径> ...]

在框架根目录调用 npm run resources -- <命令>。选项 --library <目录> 优先于 GAME_RESOURCE_LIBRARY。
默认库在当前用户主目录的 .quickjs-game/resources，所有项目共用；只在明确 save 时创建。
--include 可重复，按文件/目录筛选，不是通配符。不传时收录/取出完整内容（自动排除项见文档）。
资源卡必填 id、title、summary、origin；可填 tags、entry、play、notes、license。
除帮助以外，成功输出 JSON，失败退出码非零。资源内容和 play 说明不会自动执行。`;

const specs={location:[0,0,[]],list:[0,1,[]],search:[1,1,[]],show:[1,1,[]],save:[1,1,['--card','--request','--include']],checkout:[2,2,['--include']]};
function parse(args){
  const [command,...rest]=args;
  if(!Object.hasOwn(specs,command))throw Error(`未知资源命令：${command}；用 --help 查看用法`);
  const [min,max,allowed]=specs[command],pos=[],includes=[],options=new Map();
  let literal=false;
  for(let i=0;i<rest.length;i++){
    const k=rest[i];
    if(k==='--'&&!literal){literal=true;continue;}
    if(literal||!k.startsWith('-')){pos.push(k);continue;}
    if(k==='--history'&&command==='search'){
      if(options.has(k))throw Error(`${k} 重复`);
      options.set(k,true);continue;
    }
    if(k!=='--library'&&!allowed.includes(k))throw Error(`命令 ${command} 不接受 ${k}`);
    const value=rest[++i];
    if(typeof value!=='string'||!value.trim()||value.startsWith('--'))throw Error(`${k} 缺少参数`);
    if(k==='--include')includes.push(value);
    else if(options.has(k))throw Error(`${k} 重复`);else options.set(k,value);
  }
  if(pos.length<min||pos.length>max||pos.some(x=>!x.trim()))throw Error(`命令 ${command} 的参数数量或内容有误；请查看 --help`);
  const library=resolve(options.get('--library')||process.env.GAME_RESOURCE_LIBRARY||join(homedir(),'.quickjs-game','resources'));
  return {command,pos,options,includes,library};
}
async function main(args){
  if(!args.length||args.length===1&&['--help','-h','help'].includes(args[0]))return console.log(help);
  const {command,pos:[arg,dest],options,includes,library}=parse(args);
  let result;
  if(command==='location')result={library};
  if(command==='list')result=await listResources(library,arg);
  if(command==='search')result=matchResources(await listResources(library,undefined,options.has('--history')),arg);
  if(command==='show')result=await inspectResource(library,arg,true);
  if(command==='checkout')result=await checkoutSnapshot({library,manifest:await inspectResource(library,arg),destination:resolve(dest),includes});
  if(command==='save'){
    const request=options.get('--request')?.trim();
    if(!request)throw Error('只有玩家明确要求入库后才能 save；须用 --request 记录该指令');
    if(request.length>4000)throw Error('请只记录与本次入库相关的指令，不要保存整个对话');
    const filename=options.get('--card');if(!filename)throw Error('save 缺少 --card <资源卡 JSON 文件>');
    const card=validateCard(JSON.parse((await readFile(filename,'utf8')).replace(/^\uFEFF/,'')));
    const stored=await saveSnapshot({library,source:resolve(arg),card,request,includes});
    result={...stored,contentRoot:join(library,stored.id,`v${stored.version}`,'files')};
  }
  console.log(JSON.stringify(result,null,2));
}
main(process.argv.slice(2)).catch(e=>{console.error(`资源库：${e.message}`);process.exitCode=1;});
