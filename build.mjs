import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
// Keep upstream's layout checks, stack check, heap scan and two-phase bytecode replacement verbatim.
// Use the last committed module bytecode as comparison root: this experiment needs consecutive edits.
const diff=fs.readFileSync('vendor/upstream.patch');
if(createHash('sha256').update(diff).digest('hex')!=='afe095ddd8da4e4f0934f8a22bd983a7c40768ada797ccfbc7c87ca14e840698')throw Error('unexpected v8x patch');
let c=diff.toString().split('diff --git a/quickjs.h')[0].split('\n').filter(line=>line.startsWith('+')&&!line.startsWith('+++')).map(line=>line.slice(1)).join('\n');
c=c.replace(/int v82jsc_live_edit_module\(JSContext \*ctx, const char \*filename,\s*JSValueConst replacement_module\)/,'static int lab_live_edit(JSContext *ctx, JSFunctionBytecode *old_root, JSFunctionBytecode *new_root)')
   .replace('    JSFunctionBytecode *old_root;','').replace('    JSFunctionBytecode *new_root;','')
   .replace(/    if \(!ctx \|\| !filename [\s\S]+?    if \(!v82jsc_bytecode_layout_matches/, '    if (!v82jsc_bytecode_layout_matches');
if(!c.includes('static int lab_live_edit(')||c.includes('if (!ctx || !filename')||!c.includes('object->u.func.function_bytecode = replacement;'))throw Error('patch shape mismatch');
fs.mkdirSync('build',{recursive:true});fs.writeFileSync('build/live-edit.inc',c);
if(process.argv.includes('--emit-inc'))process.exit(0);
const bundled=path.resolve('.tools/npm/node_modules/@ryoppippi/zig-win32-x64/zig.exe');
const zig=process.env.ZIG || (fs.existsSync(bundled)?bundled:'zig');
const arcade=process.argv.includes('--arcade');
const studio=arcade||process.argv.includes('--studio');
const arcadeExports=['arcade_paint_open','arcade_paint_drop','arcade_paint_draw','arcade_export_view','arcade_import_shadow_view','arcade_copy_buffer'];
const studioExports=['malloc','free','studio_init','studio_module','studio_start','studio_open','studio_root_identity','studio_spawns','studio_functions','studio_direct_compatible','studio_prepare','studio_commit','studio_abort','studio_close','studio_pin_helper','binding_open','advance','held_key','held_snapshot','identities','mount_count','binding_revision','binding_gc','binding_error'];
const bindings=process.argv.includes('--bindings');
const snake=process.argv.includes('--snake');
const args=['cc','-target','wasm32-wasi','-mexec-model=reactor','-std=gnu11','-O2','-D_GNU_SOURCE','-D_WASI_EMULATED_SIGNAL','-D_WASI_EMULATED_PROCESS_CLOCKS','-Ivendor/quickjs','-Ibuild',...(arcade?['-DSTUDIO_BUILD_LIMIT=64']:[]),arcade?'arcade/engine.c':studio?'studio/engine.c':bindings?'bindings/engine.c':snake?'snake/bridge.c':'native/host.c',...['dtoa','libregexp','libunicode'].map(s=>`vendor/quickjs/${s}.c`),'-lwasi-emulated-signal','-lwasi-emulated-process-clocks','-Wl,-z,stack-size=2097152','-Wl,--strip-all',...(arcade?studioExports.concat(arcadeExports):studio?studioExports:bindings?['malloc','free','binding_boot','binding_open','advance','held_snapshot','identities','mount_count','binding_revision','binding_gc','binding_close','migrate_binding','migrate_array_binding','held_key','binding_error']:['malloc','free','boot','patch_game','open_game','advance','same_callback','snapshot','grant','lab_error',...(snake?['snake_input']:[])]).map(n=>`-Wl,--export=${n}`),'-o',arcade?'build/arcade.wasm':studio?'build/studio.wasm':bindings?'build/bindings.wasm':snake?'build/snake.wasm':'build/game.wasm'];
const p=spawnSync(zig,args,{stdio:'inherit'});if(p.error)throw p.error;process.exitCode=p.status??1;
