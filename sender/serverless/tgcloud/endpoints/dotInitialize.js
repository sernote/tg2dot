import { db, api } from 'sdk';
import { createInitializer } from '../lib/schema-init.js';
export default createInitializer({ db, api });
