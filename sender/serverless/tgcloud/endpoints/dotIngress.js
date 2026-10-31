import { db, api } from 'sdk';
import { createIngressManagement } from '../lib/dotIngress.js';

// Authenticated private management /run only. Mini App ctx is always rejected.
export default createIngressManagement({ db, api });
