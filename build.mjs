// Maintainer entry point. Project creation copies the checked-in distribution; never runs this script.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const engine = path.join(root, 'framework/engine');
const dist = path.join(root, 'framework/dist');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const diff = fs.readFileSync(path.join(root, 'vendor/upstream.patch'));
const patchSha = 'afe095ddd8da4e4f0934f8a22bd983a7c40768ada797ccfbc7c87ca14e840698';
if (hash(diff) !== patchSha) throw Error('unexpected vendored v8x patch');
// Keep upstream layout/stack checks, heap inventory and two-phase bytecode replacement. For
// consecutive edits the comparison root is the *last committed* bytecode, not the initial module.
let liveEdit = diff.toString().split('diff --git a/quickjs.h')[0].split('\n')
  .filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1)).join('\n');
liveEdit = liveEdit.replace(/int v82jsc_live_edit_module\(JSContext \*ctx, const char \*filename,\s*JSValueConst replacement_module\)/,
    'static int lab_live_edit(JSContext *ctx, JSFunctionBytecode *old_root, JSFunctionBytecode *new_root)')
  .replace('    JSFunctionBytecode *old_root;', '').replace('    JSFunctionBytecode *new_root;', '')
  .replace(/    if \(!ctx \|\| !filename [\s\S]+?    if \(!v82jsc_bytecode_layout_matches/, '    if (!v82jsc_bytecode_layout_matches');
if (!liveEdit.includes('static int lab_live_edit(') || liveEdit.includes('if (!ctx || !filename') ||
    !liveEdit.includes('object->u.func.function_bytecode = replacement;')) throw Error('unexpected live-edit patch shape');

const common = 'malloc free advance held_key held_snapshot held_snapshot_checked identities mount_count binding_revision binding_gc binding_open binding_error';
const targets = [
  {file: 'engine.wasm', src: 'framework/engine/engine.c', flags: ['-DSTUDIO_BUILD_LIMIT=64'],
    exports: common+' studio_init studio_module studio_start studio_open studio_root_identity studio_spawns studio_functions studio_direct_compatible studio_prepare studio_commit studio_abort studio_close studio_pin_helper arcade_migration_protocol arcade_migration_open arcade_paint_open arcade_paint_drop arcade_paint_draw arcade_shadow_begin arcade_shadow_exhausted held_frame_peak_bytes arcade_paint_draw_parts arcade_capture_capacity arcade_export_view arcade_import_shadow_view arcade_copy_buffer'},
  {file: 'private-binding.wasm', src: 'framework/engine/adapters/private-binding.c', flags: [],
    exports: common+' binding_boot binding_close binding_patch migrate_binding migrate_array_binding grant'},
];
if (process.argv.length > 2) throw Error('Usage: node build.mjs (builds both ABI 1 artifacts)');
const bundled = path.join(root,'.tools/npm/node_modules/@ryoppippi/zig-win32-x64/zig.exe');
const zig = process.env.ZIG || (fs.existsSync(bundled) ? bundled : 'zig');
const version = spawnSync(zig,['version'],{cwd:root,encoding:'utf8'});
if (version.error) throw version.error;
if (version.status!==0 || version.stdout.trim()!=='0.13.0') throw Error('Rebuild requires Zig 0.13.0 (set ZIG or PATH)');
const stage = fs.mkdtempSync(path.join(engine,'.native-build-'));
try {
  fs.writeFileSync(path.join(stage,'live-edit.inc'),liveEdit);
  const artifacts = {};
  for (const {file,src,exports,flags} of targets) {
    const dest = path.join(stage,file);
    const args=['cc','-target','wasm32-wasi','-mexec-model=reactor','-std=gnu11','-O2','-D_GNU_SOURCE',
      '-D_WASI_EMULATED_SIGNAL','-D_WASI_EMULATED_PROCESS_CLOCKS','-Ivendor/quickjs','-I'+stage,...flags,src,
      ...['dtoa','libregexp','libunicode'].map(name=>`vendor/quickjs/${name}.c`),'-lwasi-emulated-signal',
      '-lwasi-emulated-process-clocks','-Wl,-z,stack-size=2097152','-Wl,--strip-all',...exports.split(' ').map(n=>`-Wl,--export=${n}`),'-o',dest];
    const cc=spawnSync(zig,args,{cwd:root,stdio:'inherit'});
    if (cc.error) throw cc.error;
    if (cc.status!==0) throw Error(`zig cc failed for ${file}: ${cc.status}`);
    const bytes=fs.readFileSync(dest);
    const module=new WebAssembly.Module(bytes);
    const names=new Set(WebAssembly.Module.exports(module).map(e=>e.name));
    for (const n of [...exports.split(' '),'memory','_initialize']) if(!names.has(n)) throw Error(`missing export ${n} in ${file}`);
    artifacts[file]={sha256:hash(bytes),bytes:bytes.length};
  }
  fs.mkdirSync(dist,{recursive:true});
  for (const {file} of targets) fs.copyFileSync(path.join(stage,file),path.join(dist,file));
  fs.copyFileSync(path.join(root,'vendor/quickjs/LICENSE'),path.join(dist,'QuickJS-LICENSE'));
  const manifest={abi:1,sha256:artifacts['engine.wasm'].sha256,version:'1.1.0', artifacts, toolchain:{zig:'0.13.0',target:'wasm32-wasi',mode:'reactor'},
    provenance:{quickjs:{tag:'v0.15.1',source:'https://github.com/quickjs-ng/quickjs/tree/v0.15.1',license:'MIT',notice:'QuickJS-LICENSE'},
      liveEdit:{commit:'3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270',patchSha256:patchSha,source:'https://github.com/denoland/v8x/blob/3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270/patches/quickjs-85-module-live-edit.patch'},
      framework:'Locally extracted HotReload native host, held callbacks, module transactions, private-binding and renderer adapters.',notices:'THIRD-PARTY.md'}};
  fs.writeFileSync(path.join(dist,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  for (const [file,entry] of Object.entries(artifacts)) console.log(`${file}: ${entry.bytes} bytes, sha256 ${entry.sha256}`);
} finally {
  // This exact path was created by mkdtempSync above; never remove a caller-supplied directory.
  fs.rmSync(stage,{recursive:true,force:true});
}
