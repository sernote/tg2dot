import { db, api, fetch } from 'sdk';
import { createIngressHandler } from '../lib/dotIngress.js';
import { createRelay } from '../lib/dotRelay.js';

// Persist the owner update before attempting bounded authenticated delivery.
// Crypto is resolved on invocation, and no automatic Telegram reply is sent.
export default createIngressHandler({ db, api, relay: createRelay({ db, api, fetch }) });
