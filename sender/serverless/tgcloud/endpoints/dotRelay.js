import { db, api, fetch } from 'sdk';
import { createRelay } from '../lib/dotRelay.js';

// Private authenticated management only. No Mini App or caller routing inputs.
export default createRelay({ db, api, fetch });
