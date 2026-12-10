// End-to-end checks against a disposable library, using only the public CLI.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isMainThread, parentPort, threadId, Worker, workerData} from 'node:worker_threads';

const cli = fileURLToPath(new URL('./game-resources.mjs', import.meta.url));
const tempParent = realpathSync(tmpdir());
const temp = isMainThread ? mkdtempSync(path.join(tempParent, 'qjs-resource-test-')) : workerData.temp;
const library = path.join(temp, '临时 库');
const source = path.join(temp, '临时 来源');
const cardPath = path.join(temp, 'card.json');
const stdoutPath = path.join(temp, `stdout-${threadId}`);
const stderrPath = path.join(temp, `stderr-${threadId}`);
const entry = '素材/验收入口.mjs';
const playScript = path.join(temp, '验收启动.mjs');
const marker = path.join(temp, '脚本被执行');
const card = {
  id: 'sample-drift', title: '验收样本', summary: '短程漂移的手感样本', tags: ['漂浮', '轻盈', '火', '冰'],
  origin: '合成验收数据', entry, play: `node "${playScript}"`, license: 'CC0-1.0',
};
const request = '请把这份漂浮体验样本存入本地资源库。';

// Regular files also work on Windows hosts that restrict child-process pipes.
function run(args, success = true, selectedLibrary = library) {
  const stdout = openSync(stdoutPath, 'w');
  const stderr = openSync(stderrPath, 'w');
  let result;
  try {
    result = spawnSync(process.execPath, [cli, ...args, '--library', selectedLibrary], {
      cwd: temp, stdio: ['ignore', stdout, stderr], timeout: 30_000,
      env: {...process.env, HOME: temp, USERPROFILE: temp, GAME_RESOURCE_LIBRARY: path.join(temp, '备用库')},
    });
  } finally {
    closeSync(stderr);
    closeSync(stdout);
  }
  if (result.error) throw result.error;
  const output = readFileSync(stdoutPath, 'utf8').trim();
  const diagnostic = `${JSON.stringify(args)}\n${readFileSync(stderrPath, 'utf8')}\n${output}`;
  assert.equal(result.signal, null, diagnostic);
  if (!success) {
    assert.notEqual(result.status, 0, diagnostic);
    assert.equal(output, '', 'a rejected CLI call must not return a success payload');
    return readFileSync(stderrPath, 'utf8');
  }
  assert.equal(result.status, 0, diagnostic);
  return JSON.parse(output);
}

function put(base, name, bytes) {
  const target = path.join(base, name);
  mkdirSync(path.dirname(target), {recursive: true});
  writeFileSync(target, bytes);
}

function filesIn(base, dir = '') {
  return readdirSync(path.join(base, dir), {withFileTypes: true}).flatMap(entry => {
    const name = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(base, name);
    assert.ok(entry.isFile(), `unexpected file type at ${name}`);
    return [name];
  }).sort();
}

function checkManifest(manifest, version, contents) {
  for (const [field, value] of Object.entries(card)) assert.deepEqual(manifest[field], value, field);
  assert.equal(manifest.request, request);
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.files.map(file => file.path).sort(), Object.keys(contents).sort());
  for (const {path: name, size, sha256} of manifest.files) {
    assert.equal(size, contents[name].length, name);
    assert.equal(sha256, createHash('sha256').update(contents[name]).digest('hex'), name);
  }
}

function checkCheckout(ref, destName, contents, ...options) {
  const dest = path.join(temp, destName);
  const receipt = run(['checkout', ref, dest, ...options]);
  assert.equal(path.resolve(temp, receipt.destination), dest);
  assert.equal(receipt.files, Object.keys(contents).length);
  assert.deepEqual(filesIn(dest), Object.keys(contents).sort());
  for (const [name, bytes] of Object.entries(contents)) {
    assert.deepEqual(readFileSync(path.join(dest, name)), bytes, name);
  }
  return dest;
}

function checkList(args, versions) {
  const rows = run(args);
  assert.ok(Array.isArray(rows));
  assert.ok(rows.every(item => item.id === card.id));
  assert.deepEqual(rows.map(item => item.version).sort((a, b) => a - b), versions);
}

// Each worker runs a real, synchronous CLI child into separate output files.
function concurrentRun(args) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {workerData: {args, temp}});
    worker.once('error', reject);
    worker.once('message', resolve);
    worker.once('exit', code => { if (code !== 0) reject(new Error(`worker exited ${code}`)); });
  });
}

function verifyHostPaths() {
  const root = path.join(temp, 'host-paths'), upper = path.join(root, 'Game'), lower = path.join(root, 'game');
  put(upper, entry, 'case fixture');
  const sensitive = !existsSync(lower); // Detect the temporary volume, not the OS.
  const save = ['save', upper, '--card', cardPath, '--request', request, '--include', entry];
  const nested = path.join(upper, 'nested', 'library');
  assert.match(run(save, false, nested), /目录不能重叠/);
  assert.ok(!existsSync(path.dirname(nested)), 'rejected nested save created a directory');
  assert.match(run(save, false, root), /目录不能重叠/); // Reverse containment.

  const mixed = path.join(lower, 'library');
  if (sensitive) {
    run(save, true, mixed);
    const dest = path.join(upper, 'library', 'checkout');
    run(['checkout', card.id, dest], true, mixed);
    assert.equal(readFileSync(path.join(dest, entry), 'utf8'), 'case fixture');
  } else {
    assert.match(run(save, false, mixed), /目录不能重叠/);
    assert.ok(!existsSync(mixed));
    run(['save', source, '--card', cardPath, '--request', request, '--include', entry], true, mixed);
    const aliasDest = path.join(upper, 'LIBRARY', 'checkout');
    assert.match(run(['checkout', card.id, aliasDest], false, mixed), /目录不能重叠/);
    assert.ok(!existsSync(aliasDest));
  }
  const innerDest = path.join(mixed, 'absent', 'checkout');
  assert.match(run(['checkout', card.id, innerDest], false, mixed), /目录不能重叠/);
  assert.ok(!existsSync(path.dirname(innerDest)));
  console.log(`PASS host path containment on ${sensitive ? 'case-sensitive' : 'case-insensitive'} filesystem`);
}

async function verify() {
  const emptyDir = '素材/运行时空目录';
  const sentinel = Buffer.from(`import {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'executed');\n`);
  writeFileSync(playScript, sentinel);
  mkdirSync(path.join(source, emptyDir), {recursive: true});
  const wasm = 'runtime/dist/引擎.wasm';
  const binary = '素材/子目录/色卡.bin';
  const note = '说明.txt';
  const v1 = {
    [entry]: sentinel,
    [wasm]: Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]),
    [binary]: Buffer.from([0, 255, 128, 13, 10, 37]),
    [note]: Buffer.from('第一版\r\n'),
  };
  for (const [name, bytes] of Object.entries(v1)) put(source, name, bytes);
  for (const name of ['node_modules/pkg/index.js', '.git/config', '素材/.cache/partial', '.env.local', '.envrc', '素材/.ENVcredentials', 'build.log']) {
    put(source, name, 'excluded');
  }
  writeFileSync(cardPath, JSON.stringify(card));
  const save = ['save', source, '--card', cardPath];
  const allowedSave = [...save, '--request', request];
  const pinned = `${card.id}@v1`;

  checkList(['list'], []);
  assert.deepEqual(run(['search', '漂浮']), []);
  run(['show', card.id], false);
  run(save, false);
  run([...save, '--request', '  '], false);
  assert.ok(!existsSync(library), 'reads and rejected saves created a library');

  verifyHostPaths();
  const first = run(allowedSave);
  checkManifest(first, 1, v1);
  assert.deepEqual(run(['show', pinned]), first);
  checkList(['search', '漂移'], [1]);
  checkList(['search', '轻盈'], [1]);
  checkList(['search', '冰 火'], [1]);
  assert.deepEqual(run(['search', '远洋风暴']), []);
  assert.match(run([...allowedSave, '--include', entry, '--include', '.envrc'], false), /已排除的路径/);

  const outside = path.join(temp, 'outside');
  put(outside, 'marker', 'outside');
  const link = path.join(source, '目录链接');
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  run(allowedSave, false);
  for (const selection of ['目录链接', '../outside/marker', 'node_modules/pkg/index.js']) {
    run([...allowedSave, '--include', entry, '--include', selection], false);
  }
  checkList(['list', card.id], [1]);

  run([...allowedSave, '--include', wasm], false); // Declared entry would be missing.
  const v2 = {[entry]: sentinel, [binary]: Buffer.from([255, 0, 129, 10, 0, 64]), [wasm]: v1[wasm]};
  put(source, binary, v2[binary]);
  const second = run([...allowedSave, '--include', '素材', '--include', wasm]);
  checkManifest(second, 2, v2);
  assert.deepEqual(run(['show', card.id]), second);
  assert.deepEqual(run(['show', pinned]), first);
  checkList(['list'], [2]);
  checkList(['list', card.id], [1, 2]);
  checkList(['search', '轻盈', '--history'], [1, 2]);
  unlinkSync(link);
  const movedSource = path.join(temp, '已移走的来源');
  renameSync(source, movedSource);

  const full = checkCheckout(pinned, '完整旧版', v1);
  assert.deepEqual(readdirSync(path.join(full, emptyDir)), []);
  const latestDest = checkCheckout(card.id, '最新快照', v2);
  const partial = checkCheckout(pinned, '取指定目录与文件', {[entry]: sentinel, [binary]: v1[binary], [note]: v1[note]}, '--include', '素材', '--include', note);
  assert.deepEqual(readdirSync(path.join(partial, emptyDir)), []);
  const onlyEmpty = checkCheckout(pinned, '只取空目录', {}, '--include', emptyDir);
  assert.deepEqual(readdirSync(path.join(onlyEmpty, emptyDir)), []);
  const occupiedFile = path.join(temp, '已有文件');
  writeFileSync(occupiedFile, '原文件');
  run(['checkout', pinned, occupiedFile], false);
  assert.equal(readFileSync(occupiedFile, 'utf8'), '原文件');
  const occupied = path.join(temp, '已有空目录');
  mkdirSync(occupied);
  run(['checkout', pinned, occupied], false);
  assert.deepEqual(readdirSync(occupied), []);
  run(['checkout', pinned, latestDest], false);
  assert.deepEqual(filesIn(latestDest), Object.keys(v2).sort());
  assert.deepEqual(readFileSync(path.join(latestDest, binary)), v2[binary]);
  const rejectedDest = path.join(temp, '拒绝写入');
  run(['checkout', pinned, rejectedDest, '--include', '../outside/marker'], false);
  assert.ok(!existsSync(rejectedDest));
  assert.equal(readFileSync(path.join(outside, 'marker'), 'utf8'), 'outside');

  // Find the synthetic payload by content so checkout integrity is tested independently of the storage layout.
  const stored = filesIn(library).filter(name => readFileSync(path.join(library, name)).equals(v2[binary]));
  assert.equal(stored.length, 1, 'locate unique v2 binary payload for same-size corruption');
  const changed = Buffer.from(v2[binary]);
  changed[2] ^= 1;
  writeFileSync(path.join(library, stored[0]), changed);
  assert.match(run(['show', card.id], false), /文件完整性校验失败/);
  assert.deepEqual(run(['show', pinned]), first);
  checkList(['list'], [2]); // Discovery reads metadata, not the damaged payload.
  checkList(['search', '轻盈'], [2]);
  run(['checkout', card.id, rejectedDest], false);
  assert.ok(!existsSync(rejectedDest), 'corrupt checkout left a partial destination');
  checkCheckout(pinned, '旧版仍可用', v1);
  const parallelSave = ['save', movedSource, '--card', cardPath, '--request', request, '--include', entry];
  const selections = [{[entry]: sentinel}, {[entry]: sentinel, [note]: v1[note]}];
  const publications = await Promise.allSettled([concurrentRun(parallelSave), concurrentRun([...parallelSave, '--include', note])]);
  const manifests = publications.map(publication => {
    if (publication.status === 'rejected') throw publication.reason;
    return publication.value;
  });
  assert.deepEqual(manifests.map(item => item.version).sort((a, b) => a - b), [3, 4]);
  for (const [index, manifest] of manifests.entries()) {
    const ref = `${card.id}@v${manifest.version}`;
    assert.deepEqual(run(['show', ref]), manifest);
    checkCheckout(ref, `并发写入版本-${manifest.version}`, selections[index]);
  }
  checkList(['list', card.id], [1, 2, 3, 4]);
  assert.ok(!existsSync(marker), 'resource entry or play command was executed');
  assert.ok(!existsSync(path.join(temp, '备用库')), '--library did not take precedence over the environment');
  console.log('PASS game resources: Chinese search, concurrent immutable versions, offline checkout, binary integrity, empty directories, write boundaries and exclusions');
}

if (isMainThread) {
  try {
    await verify();
  } finally {
    if (path.dirname(temp) === tempParent && realpathSync(temp) === temp && path.basename(temp).startsWith('qjs-resource-test-')) {
      rmSync(temp, {recursive: true, force: true});
    }
  }
} else {
  parentPort.postMessage(run(workerData.args));
}
