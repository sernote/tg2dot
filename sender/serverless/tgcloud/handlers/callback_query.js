import { db, api, fetch } from 'sdk';
import { createCallbackHandler } from '../lib/ux-questions.js';
import { createRelay } from '../lib/dotRelay.js';

// Trusted Telegram update entry only, never a management/Mini App endpoint.
export default createCallbackHandler({ db, api, relay: createRelay({ db, api, fetch }) });
