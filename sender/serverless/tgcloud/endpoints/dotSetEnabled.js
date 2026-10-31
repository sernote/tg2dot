import { db, api } from 'sdk';
import { createSetEnabled } from '../lib/schema-init.js';
export default createSetEnabled({ db, api });
