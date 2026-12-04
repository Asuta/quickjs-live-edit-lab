import fs from 'node:fs';
import { catalog } from './catalog.mjs';
const get = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const q = (o) => JSON.stringify(o).replaceAll('<', '\\u003c');
const data = `const modules=${q(catalog())},agent=${q(get('agent-plan.js'))},wasm=${q(fs.readFileSync(new URL('../build/studio.wasm', import.meta.url)).toString('base64'))};`;
let page = get('page.html');
for (const [token, value] of Object.entries({
  DATA: data,
  ENGINE: get('client.js'),
  RESOURCES: get('resources.js'),
  HOST: get('host.js'),
}))
  page = page.replace(`/*__${token}__*/`, () => value);
fs.writeFileSync(
  new URL('../live-studio.html', import.meta.url),
  page +
    '\n<!-- QuickJS-ng v0.15.1; binding experiment based on denoland/v8x live edit.\n' +
    get('../vendor/quickjs/LICENSE') +
    '-->\n',
);
