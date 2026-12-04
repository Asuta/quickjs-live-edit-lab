import fs from 'node:fs';
const take=n=>fs.readFileSync(new URL(n,import.meta.url),'utf8'),q=s=>JSON.stringify(s).replaceAll('<','\\u003c');
const payload=`const v1=${q(take('v1.js'))},v2=${q(take('v2.js'))},migration=${q(take('agent-migration.js'))},wasm=${q(fs.readFileSync(new URL('../build/bindings.wasm',import.meta.url)).toString('base64'))};`;
fs.writeFileSync(new URL('../closure-migration.html',import.meta.url),take('page.html').replace('/*__CONTENT__*/',()=>payload).replace('/*__CLIENT__*/',()=>take('client.js'))+'\n<!-- QuickJS-ng v0.15.1. LiveEdit prototype adapted from denoland/v8x.\n'+take('../vendor/quickjs/LICENSE')+'-->\n');
