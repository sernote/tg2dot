import { db, api, fetch } from 'sdk';
import { createIngressHandler } from '../lib/dotIngress.js';
import { createRelay } from '../lib/dotRelay.js';

// Persist the owner update before attempting bounded authenticated delivery.
// Commands can only claim fresh pending work, never recovery or reconciliation.
export default createIngressHandler({
  db, api,
  relay: createRelay({ db, api, fetch }),
  drainPending: createRelay({ db, api, fetch, pendingOnly: true }),
});
