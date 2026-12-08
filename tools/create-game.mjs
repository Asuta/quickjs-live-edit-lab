// Standalone, exclusive snapshot: no network access, compiler, or parent imports.
import {access,copyFile,cp,lstat,mkdir,readFile,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,basename,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const root=fileURLToPath(new URL('../',import.meta.url)), fw=join(root,'framework');
const templates=join(root,'templates'),template=join(templates,'browser-game'),threeTemplate=join(templates,'browser-three'),phaserTemplate=join(templates,'browser-phaser');
const command='npm run create:game -- <新的项目目录> [--title "游戏标题"]';
const usage=`用法：${command} [--dimension 2d|3d] [--renderer canvas2d|three]\n      ${command} --host phaser [--dimension 2d]`;
function options([dest,...args]){
  if(!dest||dest.startsWith('-')||args.length%2)throw Error(usage);
  const flags=new Map();
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1];
    if(!['--title','--dimension','--renderer','--paint','--host'].includes(key)||flags.has(key)||!value.trim())throw Error(usage);
    flags.set(key,value);
  }
  const dimension=flags.get('--dimension')??'2d',caption=flags.get('--title');
  if(flags.has('--host')){
    if(flags.get('--host')!=='phaser')throw Error(usage);
    if(dimension!=='2d'||flags.has('--renderer')||flags.has('--paint'))
      throw Error('--host phaser 只支持 2d，不能与 --renderer 或 --paint 同用');
    return {dest,caption,dimension,host:'phaser'};
  }
  const renderer=flags.get('--renderer')??(dimension==='3d'?'three':'canvas2d');
  if(!['2d','3d'].includes(dimension)||!['canvas2d','three'].includes(renderer))throw Error(usage);
  if(dimension==='3d'&&renderer==='canvas2d')throw Error('3d 项目需要 --renderer three，不支持 canvas2d');
  // Old scripts may spell out the matching mode, but cannot select a second painter.
  const paint=renderer==='three'?'browser':'quickjs';
  if(flags.has('--paint')&&flags.get('--paint')!==paint)
    throw Error(`${renderer} 项目只支持 ${paint} 画法；请移除 --paint 参数`);
  return {dest,caption,dimension,renderer};
}
async function main(args){
  if(args.length===1&&['-h','--help'].includes(args[0])){console.log(usage);return;}
  const {dest,caption,dimension,renderer,host}=options(args),three=renderer==='three',phaser=host==='phaser';
  const target=resolve(dest),name=basename(target),title=(caption??name).trim();
  if(!title||title.length>100||/[\u0000-\u001f]/.test(title))throw Error('标题须为不超过 100 字的单行文字');
  if(Number(process.versions.node.split('.')[0])<22)throw Error('需要 Node.js 22+');
  try{await lstat(target);throw Error(`目标已存在，不会覆盖：${target}`);}catch(e){if(e.code!=='ENOENT')throw e;}
  const dist=join(fw,'dist');
  const manifest=JSON.parse(await readFile(join(dist,'manifest.json'),'utf8'));
  const [bytes,optional]=await Promise.all(['engine.wasm','private-binding.wasm'].map(name=>readFile(join(dist,name))));
  const digest=b=>createHash('sha256').update(b).digest('hex');
  if(manifest.abi!==1||digest(bytes)!==manifest.sha256||manifest.sha256!==manifest.artifacts?.['engine.wasm']?.sha256||
     digest(optional)!==manifest.artifacts?.['private-binding.wasm']?.sha256)throw Error('发行引擎完整性校验失败，请重新取得完整发行版本。');
  const exports=new Set(WebAssembly.Module.exports(await WebAssembly.compile(bytes)).filter(e=>e.kind==='function').map(e=>e.name));
  if(['arcade_migration_protocol','arcade_shadow_begin','arcade_shadow_exhausted'].some(name=>!exports.has(name)))
    throw Error('发行引擎缺少迁移或影子执行预算接口，请重新取得完整发行版本。');
  const shared=['migration.mjs','input.mjs','listeners.json','style.css','.gitignore'];
  const presentation=phaser?phaserTemplate:three?threeTemplate:template,gameTemplate=phaser?phaserTemplate:template;
  const authored=shared.map(f=>join(template,f));
  authored.push(join(gameTemplate,'game.mjs'),join(presentation,'renderer.mjs'),join(presentation,'server.mjs'));
  if(three)authored.push(join(threeTemplate,'render-scene.mjs'));
  if(phaser)authored.push(join(phaserTemplate,'host.mjs'));
  const bridges=['client.js','private-binding.mjs'];
  await Promise.all([...authored,...bridges.map(f=>join(fw,'engine',f)),join(fw,'runtime'),join(fw,'adapters'),
    ...(three?[join(fw,'runtime','browser-render-host.mjs')]:[])].map(p=>access(p,constants.R_OK)));
  const [html,readme,agents,pkg,lock,entry]=await Promise.all([
    readFile(join(template,'index.html'),'utf8'),...['README.md','AGENTS.md'].map(f=>readFile(join(gameTemplate,f),'utf8')),
    ...['package.json','package-lock.json'].map(f=>readFile(join(template,f),'utf8')),
    readFile(join(presentation,'main.mjs'),'utf8')]);
  const metadata=JSON.parse(pkg),pinned=JSON.parse(lock), packageName=name.toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,100)||'browser-game';
  metadata.name=pinned.name=pinned.packages[''].name=packageName;
  if(three){
    // Exact compiler-free npm snapshot: the shared template supplies acorn, only this overlay adds three.
    const dependency=JSON.parse(await readFile(join(threeTemplate,'three-lock-entry.json'),'utf8'));
    metadata.dependencies.three=pinned.packages[''].dependencies.three=dependency.version;
    pinned.packages['node_modules/three']=dependency;
  }else if(phaser){
    const entries=JSON.parse(await readFile(join(phaserTemplate,'phaser-lock-entries.json'),'utf8'));
    metadata.dependencies.phaser=pinned.packages[''].dependencies.phaser=entries['node_modules/phaser'].version;
    Object.assign(pinned.packages,entries);
  }
  const mode=s=>s.replaceAll('__GAME_DIMENSION__',dimension).replaceAll('__GAME_RENDERER__',renderer??host);
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  await mkdir(dirname(target),{recursive:true});await mkdir(target); // Never merge with another project.
  const runtime=join(target,'runtime');
  await cp(join(fw,'runtime'),runtime,{recursive:true,force:false,errorOnExist:true,
    filter:src=>three||basename(src)!=='browser-render-host.mjs'});
  await mkdir(join(runtime,'engine'));
  const write=(f,text)=>writeFile(join(target,f),text,{flag:'wx'});
  await Promise.all([
    ...authored.map(src=>copyFile(src,join(target,basename(src)),constants.COPYFILE_EXCL)),
    ...bridges.map(f=>copyFile(join(fw,'engine',f),join(runtime,'engine',f),constants.COPYFILE_EXCL)),
    cp(dist,join(runtime,'dist'),{recursive:true,force:false,errorOnExist:true}),
    cp(join(fw,'adapters'),join(runtime,'adapters'),{recursive:true,force:false,errorOnExist:true}),
    write('index.html',html.replaceAll('__GAME_TITLE__',()=>escape(title))),write('main.mjs',mode(entry)),
    write('README.md',mode(readme).replaceAll('__GAME_TITLE__',()=>title)),write('AGENTS.md',mode(agents)),
    write('package.json',JSON.stringify(metadata,null,2)+'\n'),write('package-lock.json',JSON.stringify(pinned,null,2)+'\n')]);
  console.log(`已创建「${title}」：${target}（${dimension} / ${phaser?'host: phaser':renderer}）\n进入该目录执行 npm ci，再执行 npm start。打开终端打印的 GAME_URL。`);
}
main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
