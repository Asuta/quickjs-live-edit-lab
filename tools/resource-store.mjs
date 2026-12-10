import path from 'node:path';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const excludedNames = new Set([
  '.git', '.hg', '.svn', '.agents', '.tools', 'node_modules', '.cache', '.npm', '.pnpm-store',
  '.parcel-cache', '.vite', '.next', '.turbo', 'coverage', '__pycache__', '.pytest_cache', '.venv',
  '.ssh', '.aws', '.gnupg', '.npmrc', '.netrc', '_netrc', '.pypirc', '.git-credentials',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials.json', 'secrets.json',
  '.ds_store', 'thumbs.db', '.scene-hold',
]);
function excluded(name) {
  return excludedNames.has(name.toLowerCase()) || /^(?:\.env|\.release-note-|\.runtime-faults\.json(?:\.|$))|\.(?:log|pem|key|p12|pfx|pyc)$/i.test(name);
}
function safeName(name) {
  if (!name || /[<>:"/\\|?*\x00-\x1f\x7f]|[ .]$/u.test(name) ||
      /^(?:con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(name) ||
      /~[0-9]+(?:\.|$)/.test(name)) throw Error(`不安全的路径分量：${name}`);
}
function safeId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw Error('资源 id 格式无效');
  safeName(id);
}
function payloadPath(value, allowRoot = false) {
  if (typeof value !== 'string' || !value || /^[\\/]/.test(value)) throw Error(`需要相对路径：${value}`);
  const parts = value.replaceAll('\\', '/').split('/').filter(p => p && p !== '.');
  if (!parts.length && !allowRoot) throw Error(`需要文件路径：${value}`);
  for (const p of parts) {
    safeName(p);
    if (excluded(p)) throw Error(`已排除的路径：${value}`);
  }
  return parts.join('/');
}
function selections(includes) {
  if (!Array.isArray(includes)) throw Error('includes 必须是路径列表');
  return [...new Set(includes.map(p => payloadPath(p, true)))];
}
function within(file, directory) {
  return !directory || file === directory || file.startsWith(directory + '/');
}
function requireMatches(requested, matches) {
  for (const p of requested) if (p && !matches.has(p)) throw Error(`未找到所选路径：${p}`);
}

function rootPath(input) {
  if (typeof input !== 'string' || !input.trim() || /^[\\/]{2}[?.][\\/]|^[A-Za-z]:(?![\\/])/.test(input))
    throw Error(`无效目录：${input}`);
  const full = path.resolve(input), root = path.parse(full).root;
  for (const p of full.slice(root.length).split(path.sep).filter(Boolean)) safeName(p);
  return full;
}
function folderKey(p) { return p.normalize('NFC').toUpperCase(); }
// One endpoint already exists (save source or checkout library). Walk actual parent
// identities even when the other endpoint has not been created; don't assume a volume's case rules.
async function containsDirectory(directory, candidate) {
  if (!directory?.isDirectory()) return false;
  for (let current = candidate;;) {
    const node = await existing(current);
    if (node && sameObject(directory, node)) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}
async function disjoint(a, b) {
  if (await containsDirectory(await existing(a), b) || await containsDirectory(await existing(b), a))
    throw Error(`目录不能重叠：${a} / ${b}`);
}
async function existing(file) {
  try { return await lstat(file, { bigint: true }); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}
async function checkDirectory(directory, create = false) {
  const root = path.parse(directory).root;
  let current = root;
  for (const name of directory.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, name);
    if (create && !await existing(current)) {
      try { await mkdir(current); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (!(await lstat(current)).isDirectory()) throw Error(`需要无链接的目录：${current}`);
  }
  if (folderKey(await realpath(directory)) !== folderKey(directory)) throw Error(`目录含路径别名：${directory}`);
}
function sameObject(a, b) { return a.dev === b.dev && a.ino === b.ino; }
async function regularFile(file) {
  const stat = await lstat(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw Error(`需要无链接的普通文件：${file}`);
  return stat;
}
async function withFile(file, use) {
  const before = await regularFile(file);
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
  const handle = await open(file, flags);
  try {
    const info = await handle.stat({ bigint: true });
    if (!sameObject(before, info) || !info.isFile() || info.nlink !== 1n) throw Error(`文件已变化：${file}`);
    const result = await use(handle);
    const after = await handle.stat({ bigint: true });
    if (after.size !== info.size || after.ctimeNs !== info.ctimeNs || after.mtimeNs !== info.mtimeNs)
      throw Error(`读取期间文件已变化：${file}`);
    return result;
  } finally { await handle.close(); }
}
async function digestPayload(input, relative, out) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of input.createReadStream({ autoClose: false })) {
    size += chunk.length;
    hash.update(chunk);
    if (out) await out.writeFile(chunk);
  }
  return { path: relative, size, sha256: hash.digest('hex') };
}
function checkDigest(expected, actual) {
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256)
    throw Error(`文件完整性校验失败：${expected.path}`);
}
async function copyPayload(from, to, relative) {
  await mkdir(path.dirname(to), { recursive: true });
  return withFile(from, async input => {
    const out = await open(to, 'wx');
    try { return await digestPayload(input, relative, out); }
    finally { await out.close(); }
  });
}

// Only remove a private staging directory if it still has its original parent, path and identity.
async function withStage(parent, use) {
  const stage = await mkdtemp(path.join(parent, '.resource-tmp-'));
  const owned = await lstat(stage, { bigint: true });
  try { return await use(stage); }
  finally {
    const now = await existing(stage);
    if (now) {
      await checkDirectory(parent);
      if (!sameObject(owned, now) || !now.isDirectory() || path.dirname(stage) !== parent ||
          folderKey(await realpath(stage)) !== folderKey(stage)) throw Error(`暂存目录已变化：${stage}`);
      await rm(stage, { recursive: true });
    }
  }
}
// Reject portable-name collisions (including file/directory conflicts) before checkout writes any files.
function pathIndex() {
  const seen = new Map();
  return (file, kind) => {
    const key = folderKey(file), prior = seen.get(key);
    if (prior && (prior.file !== file || prior.kind !== 'dir' || kind !== 'dir')) throw Error(`路径冲突：${file}`);
    seen.set(key, { file, kind });
  };
}
async function collect(source, to, requested) {
  const matches = new Set(), files = [], directories = [], register = pathIndex();
  async function visit(directory) {
    for (const name of (await readdir(path.join(source, directory))).sort()) {
      const file = directory ? directory + '/' + name : name;
      if (excluded(name) || (requested.length && !requested.some(p => within(file, p) || within(p, file)))) continue;
      safeName(name);
      matches.add(file);
      const from = path.join(source, file), stat = await lstat(from);
      if (stat.isDirectory()) {
        register(file, 'dir');
        directories.push(file);
        await mkdir(path.join(to, file));
        await visit(file);
      } else {
        register(file, 'file');
        files.push(await copyPayload(from, path.join(to, file), file));
      }
    }
  }
  await visit('');
  requireMatches(requested, matches);
  return { files, directories };
}

export async function saveSnapshot({ library, source, card, includes = [], request }) {
  if (typeof request !== 'string' || !request.trim()) throw Error('保存需要玩家的明确指令文字');
  safeId(card?.id);
  const entry = card.entry === undefined ? undefined : payloadPath(card.entry);
  const requested = selections(includes);
  source = rootPath(source);
  library = rootPath(library);
  await disjoint(source, library);
  await checkDirectory(source);
  const resource = path.join(library, card.id);
  await checkDirectory(resource, true);
  return withStage(resource, async stage => {
    const payload = path.join(stage, 'files');
    await mkdir(payload);
    const { files, directories } = await collect(source, payload, requested);
    if (entry && !files.some(file => file.path === entry)) throw Error(`入口未收录：${entry}`);
    let version = 0;
    for (const name of await readdir(resource)) {
      if (/^v[1-9][0-9]*$/i.test(name)) version = Math.max(version, Number(name.slice(1)));
    }
    for (;;) {
      if (!Number.isSafeInteger(++version)) throw Error('版本号超出范围');
      const manifest = { ...card, ...(entry && { entry }), version, createdAt: new Date().toISOString(), request, files, directories };
      await writeFile(path.join(stage, 'card.json'), JSON.stringify(manifest, null, 2) + '\n');
      const target = path.join(resource, `v${version}`);
      if (await existing(target)) continue;
      try { await rename(stage, target); return manifest; }
      catch (e) {
        // A competing publisher always installs a non-empty directory, which rename cannot replace.
        if (!await existing(target)) throw e;
      }
    }
  });
}

function manifestDirectories(manifest) {
  if (!Array.isArray(manifest.files) || (manifest.directories !== undefined && !Array.isArray(manifest.directories)))
    throw Error('文件或目录清单无效');
  const register = pathIndex(), directories = new Set();
  function add(relative, kind) {
    if (payloadPath(relative) !== relative) throw Error(`清单路径必须规范：${relative}`);
    let prefix = '';
    for (const part of relative.split('/')) {
      prefix = prefix ? prefix + '/' + part : part;
      if (prefix === relative && kind === 'file') register(prefix, 'file');
      else { register(prefix, 'dir'); directories.add(prefix); }
    }
  }
  for (const directory of manifest.directories ?? []) add(directory, 'dir');
  for (const file of manifest.files) {
    if (!file || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(file.sha256)) throw Error('文件清单缺少大小或有效 SHA-256');
    add(file.path, 'file');
  }
  if (manifest.entry !== undefined && !manifest.files.some(file => file.path === manifest.entry)) throw Error('资源入口未收录');
  return [...directories];
}

export async function readStoredManifest(library, id, version, { checkPayload = false } = {}) {
  safeId(id);
  if (!Number.isSafeInteger(version) || version < 1) throw Error('版本号无效');
  const snapshot = path.join(rootPath(library), id, `v${version}`), payload = path.join(snapshot, 'files');
  await checkDirectory(payload);
  const m = await withFile(path.join(snapshot, 'card.json'), async f => JSON.parse(await f.readFile('utf8')));
  if (m?.id !== id || m.version !== version || !Array.isArray(m.tags) || !m.tags.every(t => typeof t === 'string') ||
      ![m.title, m.summary, m.origin, m.request].every(t => typeof t === 'string' && t.trim()) ||
      typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt))) throw Error(`资源卡损坏：${id}@v${version}`);
  // Older manifests need no migration: their file names imply all nonempty parent directories.
  const directories = manifestDirectories(m);
  if (checkPayload) {
    for (const dir of directories) await checkDirectory(path.join(payload, dir));
    for (const file of m.files) {
      const actual = await withFile(path.join(payload, file.path), input => digestPayload(input, file.path));
      checkDigest(file, actual);
    }
  }
  return { ...m, directories };
}

async function installCheckout(stage, destination) {
  // Reserve the exact name exclusively. Windows can rename a directory over a file;
  // POSIX can rename it over an empty directory. Neither reservation contains user data.
  const windows = process.platform === 'win32';
  if (windows) await writeFile(destination, '', { flag: 'wx' });
  else await mkdir(destination);
  const owned = await lstat(destination, { bigint: true });
  try { await rename(stage, destination); }
  catch (e) {
    await checkDirectory(path.dirname(destination));
    const now = await existing(destination);
    if (now && sameObject(owned, now) && folderKey(await realpath(destination)) === folderKey(destination)) {
      if (windows && now.isFile() && now.size === 0n) await unlink(destination);
      else if (!windows && now.isDirectory()) await rmdir(destination);
    }
    throw e;
  }
}

export async function checkoutSnapshot({ library, manifest, destination, includes = [] }) {
  const { id, version } = manifest ?? {};
  const requested = selections(includes);
  library = rootPath(library);
  destination = rootPath(destination);
  await disjoint(library, destination);
  const stored = await readStoredManifest(library, id, version);
  const payload = path.join(library, id, `v${version}`, 'files');
  requireMatches(requested, new Set([...stored.directories, ...stored.files.map(f => f.path)]));
  const selected = p => !requested.length || requested.some(dir => within(p, dir));
  const files = stored.files.filter(f => selected(f.path));
  const directories = stored.directories.filter(p => selected(p) || requested.some(file => within(file, p)));
  const parent = path.dirname(destination);
  await checkDirectory(parent, true);
  if (await existing(destination)) throw Error(`目标已存在：${destination}`);
  return withStage(parent, async stage => {
    for (const dir of directories) {
      await checkDirectory(path.join(payload, dir));
      await mkdir(path.join(stage, dir), { recursive: true });
    }
    for (const file of files) {
      const from = path.join(payload, file.path);
      const actual = await copyPayload(from, path.join(stage, file.path), file.path);
      checkDigest(file, actual);
    }
    await installCheckout(stage, destination);
    return { destination, files: files.length };
  });
}
