import {parse} from 'acorn';
import {startDevServer} from './runtime/dev-server.mjs';
import {validateListeners} from './runtime/listener-host.mjs';

await startDevServer({
  gameDir:new URL('./',import.meta.url),parse,validateListeners,migration:true,
  renderModule:'render-scene.mjs',
  port:Number(process.env.PORT??4391),
  // Serve the pinned Three build and the three addon modules used for GLB loading.
  staticFiles:{
    '/three/addons/loaders/GLTFLoader.js':'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
    '/three/addons/utils/BufferGeometryUtils.js':'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
    '/three/addons/utils/SkeletonUtils.js':'node_modules/three/examples/jsm/utils/SkeletonUtils.js',
    '/three/three.webgpu.js':'node_modules/three/build/three.webgpu.js',
    '/three/three.core.js':'node_modules/three/build/three.core.js',
  },
});
