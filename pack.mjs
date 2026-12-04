import fs from 'node:fs';
const sources=['01-wall','02-wrap','03-budget','04-new-closure'].map(n=>fs.readFileSync('games/'+n+'.js','utf8'));
const payload=`const WASM=${JSON.stringify(fs.readFileSync('build/game.wasm').toString('base64'))};const SOURCES=${JSON.stringify(sources).replaceAll('<','\\u003c')};`;
const html=fs.readFileSync('web/template.html','utf8').replace('/*__PAYLOAD__*/',()=>payload).replace('/*__APP__*/',()=>fs.readFileSync('web/app.js','utf8'));
fs.writeFileSync('demo.html',html+'\n<!-- QuickJS-ng v0.15.1\n'+fs.readFileSync('vendor/quickjs/LICENSE','utf8')+'\nLiveEdit adapted from Deno v8x commit 3a8c46267dc59aef3b5e6c0c9fb37a227b5c0270. -->\n');console.log('Offline demo:',Buffer.byteLength(html),'bytes');
