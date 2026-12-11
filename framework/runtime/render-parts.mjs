import {createBindings} from './render-bindings.mjs';

// Mounted groups and their history belong to the current scene, independently of module URLs.
// A part factory gets only its own group, data and resource owner. Trusted render hooks must
// keep speculative effects inside that group/owner, just as a legacy candidate owns its scene.
function copyState(state, id) {
  try {
    // SharedArrayBuffer survives structuredClone by reference. Do not let speculative writes
    // to shared memory (including typed-array views) leak back into the running round.
    const seen = new Set();
    function check(value) {
      if (value === null || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (ArrayBuffer.isView(value)) return check(value.buffer);
      if (value instanceof ArrayBuffer) return;
      if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
        throw Error('只接受普通数据对象、数组及非共享的数值缓冲');
      for (const key of Reflect.ownKeys(value)) {
        const d = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !('value' in d) || (!d.enumerable && !(Array.isArray(value) && key === 'length')))
          throw Error('状态包含无法复制的数据属性');
        check(d.value);
      }
    }
    check(state);
    return structuredClone(state);
  } catch (e) { throw Error(`渲染部件 ${id} 的历史无法交接：${e.message}`, {cause:e}); }
}

// Save the actual child order and parent pointers, even when an unchanged child moves from an
// old parent part to its replacement. A probe never fires user added/removed events on live groups.
function layout(root, old, next) {
  const parents = new Map(), managed = new Set([...old.values(), ...next.values()].map(r => r.group));
  for (const group of managed) if (group.parent) parents.set(group.parent, []);
  for (const [id, part] of next) {
    let parent = root.scene;
    if (part.parent !== undefined) {
      const target = part.parent;
      if (next.has(target) && Object.hasOwn(root.anchors ?? {}, target)) throw Error(`挂载点与部件重名：${target}`);
      parent = next.get(target)?.group ?? (Object.hasOwn(root.anchors ?? {}, target) ? root.anchors[target] : null);
      if (!parent?.isObject3D) throw Error(`渲染部件 ${id} 缺少挂载点 ${target}`);
      if (!next.has(target)) {
        let ancestor = parent;
        while (ancestor && ancestor !== root.scene && !managed.has(ancestor)) ancestor = ancestor.parent;
        if (ancestor !== root.scene) throw Error(`挂载点 ${target} 必须属于场景骨架`);
      }
    }
    if (!parents.has(parent)) parents.set(parent, []);
    parents.get(parent).push(part.group);
  }
  const visited = new Set();
  for (const id of next.keys()) {
    const path = new Set();
    for (let k = id; next.has(k) && !visited.has(k); k = next.get(k).parent) {
      if (path.has(k)) throw Error(`渲染部件循环挂载：${k}`);
      path.add(k);
    }
    for (const k of path) visited.add(k);
  }
  function slots(children) {
    const result = [];
    let following;
    for (let index = children.length - 1; index >= 0; index--) {
      const group = children[index];
      if (managed.has(group)) result.push({group, index, previous:children[index - 1], following});
      else following = group;
    }
    return result.reverse();
  }
  const changes = [], replacement = new Map([...old].map(([id, part]) => [part.group, next.get(id)?.group]));
  for (const [parent, groups] of parents) {
    const before = slots(parent.children);
    if (before.length === groups.length && before.every(({group}, i) => group === groups[i])) continue;
    // Reuse the slots of parts staying under this parent, including replacements of the
    // same id. Insert new siblings in declaration order around those slots.
    const groupsHere = new Set(groups);
    const staying = new Set(before.map(({group}) => replacement.get(group)).filter(group => groupsHere.has(group)));
    const after = [];
    let i = 0;
    for (const child of parent.children) {
      if (!managed.has(child)) after.push(child);
      else if (staying.has(replacement.get(child))) {
        do { after.push(groups[i++]); } while (!staying.has(after.at(-1)));
      }
    }
    while (i < groups.length) after.push(groups[i++]);
    changes.push({parent, before, after:slots(after)});
  }
  function apply(from, to) {
    // Save managed positions again on departure. The candidate can add meshes around
    // its mounted children in update(), and the old scene can change before commit.
    for (const change of changes) {
      const children = change.parent.children, current = slots(children);
      change[from] = current;
      for (let i = current.length - 1; i >= 0; i--) {
        const {group, index} = current[i];
        children.splice(index, 1); group.parent = null;
      }
    }
    for (const change of changes) {
      const {parent} = change;
      for (const {group, index, previous, following} of change[to]) {
        let at = index;
        if (previous?.parent === parent) at = parent.children.indexOf(previous) + 1;
        else if (following?.parent === parent) at = parent.children.indexOf(following);
        parent.children.splice(at, 0, group); group.parent = parent; group.matrixWorldNeedsUpdate = true;
      }
    }
  }
  return {install:() => apply('before','after'), restore:() => apply('after','before')};
}

// Three calls these hooks while traversing even an unchanged mesh. A callback can mutate a
// retained closure or a material before another draw fails. Check the retained graph before
// drawing; callbacks on detached replacement groups belong to the candidate and may run.
function guardRetainedCallbacks(THREE, root, records, next) {
  const replaced = new Set([...records.values()].filter(r => next.get(r.id) !== r).map(r => r.group));
  const check = (value, prototype, names) => {
    for (const name of names) if (value[name] !== prototype[name])
      throw Error(`保留对象含自定义 ${name}，无法隔离该部件的局部试画`);
  };
  const seen = new Set();
  function visit(object) {
    if (!object || seen.has(object)) return;
    seen.add(object);
    if (replaced.has(object)) {
      // A retained child part can be reparented beneath a replacement.
      return;
    }
    check(object, THREE.Object3D.prototype, ['onBeforeRender','onAfterRender','onBeforeShadow','onAfterShadow']);
    for (const material of [object.material,object.customDepthMaterial,object.customDistanceMaterial,object.overrideMaterial].flat()) {
      if (material) check(material, THREE.Material.prototype, ['onBeforeRender','onBeforeCompile']);
    }
    for (const child of object.children) visit(child);
  }
  visit(root.scene); visit(root.overlay?.scene);
  for (const [id, r] of next) if (records.get(id) === r) visit(r.group);
}

export function partTrial(active, offer, manifest, factories, signal, bindAssets) {
  const {hash} = offer;
  const sameSource = (active.offer.sourceHash ?? active.hash) === (offer.sourceHash ?? hash);
  let plan;
  return {hash, surface:active.surface, local:true,
    async validate(frame,mark) {
      mark?.('scene.update',frame);
      plan?.close();
      await active.probe(() => {
        signal.throwIfAborted();
        mark?.('scene.update',frame);
        plan = active.parts.plan(factories, manifest.entries, undefined, offer.assets, bindAssets, sameSource);
        plan.guardRetained();
        plan.preview(structuredClone(frame), () => active.draw(true,mark));
      });
    },
    present(front) {
      active.present(front);
      plan.commit(); active.hash = hash; active.offer = offer; active.parts.manifest = manifest;
    },
    abort() { plan?.close(); },
    close() { plan?.close(); },
  };
}

export function createPartScene({THREE, surface, root, owner, manifest, factories, previous, assetBindings, bindAssets}) {
  let records = new Map(), ordered = [];
  function plan(definitions, versions, history = records, descriptors, bind, sameSource = false) {
    if (!definitions || !versions || Object.keys(definitions).length !== Object.keys(versions).length)
      throw Error('渲染部件清单与模块不一致');
    const next = new Map(), created = [], retired = [], textureEdits = [];
    function discard() {
      for (const {edit} of textureEdits) edit.close();
      for (const r of created) r.scope.controller.abort();
    }
    try {
      for (const [id, factory] of Object.entries(definitions)) {
        if (!Object.hasOwn(versions, id) || typeof factory !== 'function') throw Error(`无效渲染部件 ${id}`);
        const live = records.get(id);
        if (live && live.version === versions[id]) { next.set(id, live); continue; }
        const aliases = descriptors && Object.hasOwn(descriptors,id) ? descriptors[id] : undefined;
        const edit = sameSource && live?.bindings?.textureEdit(aliases,bind);
        if (edit) {
          next.set(id,live); textureEdits.push({edit,record:live,version:versions[id]}); continue;
        }
        const scope = owner(), group = new THREE.Group();
        const record = {id, group, version:versions[id], scope};
        created.push(record);
        const state = history.has(id) ? copyState(history.get(id).state, id) : {};
        group.name = id;
        record.bindings = createBindings(id,aliases,bind,owner,scope.resources);
        const part = factory(Object.freeze({THREE, surface, group, state, resources:scope.resources, signal:scope.signal, assets:record.bindings.api}));
        if (part?.then) {
          Promise.resolve(part).then(value => value?.dispose?.()).catch(() => {});
          throw Error(`渲染部件 ${id} 需要同步工厂`);
        }
        if (part?.dispose !== undefined) {
          if (typeof part.dispose !== 'function') throw Error(`渲染部件 ${id} 的 dispose 无效`);
          scope.resources.defer(() => part.dispose());
        }
        if ((part?.update !== undefined && typeof part.update !== 'function') ||
            (part?.parent !== undefined && typeof part.parent !== 'string')) throw Error(`渲染部件 ${id} 的 update / parent 无效`);
        copyState(state, id);
        Object.assign(record, {state, update:part?.update?.bind(part), parent:part?.parent});
        next.set(id, record);
      }
      for (const [id, r] of records) if (next.get(id) !== r) retired.push(r);
      const graph = layout(root, records, next);
      let done = false;
      return {
        guardRetained() { guardRetainedCallbacks(THREE, root, records, next); },
        // Only replacement parts are allowed to consume a speculative render-only frame.
        preview(frame, draw) {
          graph.install();
          try {
            for (const {edit} of textureEdits) edit.install();
            for (const r of created) { run(r, frame); copyState(r.state, r.id); }
            draw();
          } finally {
            for (const {edit} of textureEdits) edit.restore();
            graph.restore();
          }
        },
        commit() {
          if (done) throw Error('部件事务已结束');
          for (const {edit,record,version} of textureEdits) { edit.commit(); record.version = version; }
          graph.install(); records = next; ordered = [...next.values()]; done = true;
          for (const r of retired) r.scope.controller.abort();
        },
        close() { if (!done) { done = true; discard(); } },
      };
    } catch (e) { discard(); throw e; }
  }
  function run(record, frame) {
    const value = record.update?.(frame);
    if (value?.then) {
      Promise.resolve(value).catch(() => {});
      throw Error(`渲染部件 ${record.id} 的 update 必须同步`);
    }
  }
  plan(factories, manifest.entries, previous, assetBindings, bindAssets).commit();
  return {manifest, plan, history:() => records,
    update(frame, checkHistory) {
      for (const r of ordered) {
        run(r, frame);
        if (checkHistory) copyState(r.state, r.id);
      }
    },
    close() { for (const r of records.values()) r.scope.controller.abort(); records.clear(); ordered = []; },
  };
}
