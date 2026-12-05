import {parse} from 'acorn';
import {startDevServer} from './runtime/dev-server.mjs';
import {validateListeners} from './runtime/listener-host.mjs';

await startDevServer({
  gameDir:new URL('./',import.meta.url),parse,validateListeners,migration:true,
  port:Number(process.env.PORT??4391),
});
