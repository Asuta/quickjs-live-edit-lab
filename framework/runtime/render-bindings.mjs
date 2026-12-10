// A part owns each alias separately. Explicit material bindings can exchange only their
// texture leases; arbitrary consumers of raw pixels or textures must rerun their factory.
export function createBindings(id, descriptors, bind, owner, resources) {
  const leases = new Map(), raw = new Set(), slots = [];
  function acquire(alias, description, source) {
    const scope = owner();
    try { return {description, scope, api:source(id,scope.resources,alias)}; }
    catch (e) { scope.controller.abort(); throw e; }
  }
  resources.defer(() => { for (const {scope} of leases.values()) scope.controller.abort(); leases.clear(); });
  for (const [alias, description] of Object.entries(descriptors ?? {})) leases.set(alias,acquire(alias,description,bind));
  function apiFor(alias) {
    const lease = leases.get(alias);
    if (!lease) throw Error(`部件 ${id} 缺少资源绑定 ${alias}`);
    return lease.api;
  }
  const read = (method, alias) => { raw.add(alias); return apiFor(alias)[method](alias); };
  const api = Object.freeze({
    model:alias => read('model',alias), image:alias => read('image',alias), texture:alias => read('texture',alias),
    bindTexture(alias, material, slot = 'map') {
      if (!material?.isMaterial || typeof slot !== 'string' || !(slot in material)) throw Error(`部件 ${id} 的材质贴图槽无效：${slot}`);
      apiFor(alias).bindTexture(alias,material,slot);
      const previous = slots.find(s => s.material === material && s.slot === slot);
      if (previous) previous.alias = alias;
      else slots.push({alias,material,slot});
    },
  });
  function textureEdit(next, source) {
    if (!next || Object.keys(next).length !== leases.size) return;
    const changed = [];
    for (const [alias, lease] of leases) {
      const description = Object.hasOwn(next,alias) && next[alias];
      if (!description || description.path !== lease.description.path) return;
      if (description.hash === lease.description.hash) continue;
      const uses = slots.filter(s => s.alias === alias);
      if (raw.has(alias) || !uses.length || uses.some(s => s.material[s.slot] !== lease.api.texture(alias))) return;
      changed.push({alias,description,uses,old:lease});
    }
    if (!changed.length) return;
    function close() { for (const row of changed) row.fresh?.scope.controller.abort(); }
    try { for (const row of changed) row.fresh = acquire(row.alias,row.description,source); }
    catch (e) { close(); throw e; }
    function apply(key) {
      for (const row of changed) for (const {material,slot} of row.uses) row[key].api.bindTexture(row.alias,material,slot);
    }
    return {install:() => apply('fresh'), restore:() => apply('old'), close,
      commit() {
        apply('fresh');
        for (const row of changed) { leases.set(row.alias,row.fresh); row.old.scope.controller.abort(); }
      },
    };
  }
  return {api, textureEdit};
}
