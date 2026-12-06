import {parse} from 'acorn';
import {startDevServer} from './runtime/dev-server.mjs';
import {validateListeners} from './runtime/listener-host.mjs';

await startDevServer({
  gameDir:new URL('./',import.meta.url),parse,validateListeners,migration:true,
  renderModule:'render-scene.mjs',
  port:Number(process.env.PORT??4391),
  // The pinned WebGPU build imports only ./three.core.js. Never serve a package directory.
  staticFiles:{
    '/three/three.webgpu.js':'node_modules/three/build/three.webgpu.js',
    '/three/three.core.js':'node_modules/three/build/three.core.js',
  },
});
