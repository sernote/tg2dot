import { db, api, BotApiError } from 'sdk';
import { createRuntime } from '../lib/dotBridge.js';

// Fixed management /run entry. Not a Mini App endpoint: initData is rejected.
// Source bundle is supplied by the private Sender adapter, not tool callers.
export const runtimeModuleLoadCapabilities = Object.freeze({
  crypto: typeof globalThis.crypto === 'object',
  subtle: typeof globalThis.crypto?.subtle === 'object',
});

// Resolve invocation-scoped native globals when the handler runs, not at import.
export function createRuntimeEntry(deps) {
  return async function(input, ctx) {
    return createRuntime(deps)(input, ctx);
  };
}

// Reviewed fixed 10.3 wire fixture compatibility, ANDed with persisted UX readiness
// inside createRuntime. This is not an API method-existence probe or activation.
export default createRuntimeEntry({ db, api, BotApiError, richSupported: true });
