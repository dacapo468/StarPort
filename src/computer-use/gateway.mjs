import sharp from 'sharp';
import {computerCapability} from './capabilities.mjs';
import {createComputerGateway as createAgentGateway} from './agent-gateway.mjs';

export {computerTools} from './agent-gateway.mjs';

// StarPort callers can supply a per-turn descriptor or use the registered provider.
export function createComputerGateway(options){
  // Installed workshop packages resolve shared dependencies from this entry.
  return createAgentGateway({...options,sharp,resolveCapability:computerCapability});
}
