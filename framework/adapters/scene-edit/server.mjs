// Trusted allowlist entries. Resolve against the installed adapter, not a request path.
export {createEditBroker} from './broker.mjs';
export const sceneEditFiles = Object.freeze(Object.fromEntries([
  ['/editor','panel.html'],
  ...['client.mjs','model.mjs','uuid.mjs','panel.mjs'].map(name => ['/adapters/scene-edit/'+name,name]),
].map(([path,file]) => [path,new URL(file,import.meta.url).href])));
