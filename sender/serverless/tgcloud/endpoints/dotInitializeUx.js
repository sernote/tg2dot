import { db, api } from 'sdk';
import { initializeUx } from '../lib/ux-schema.js';
export default async function dotInitializeUx(input, ctx) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 0) return { ok: false, code: 'invalid_ux_initialization_arguments', automatic_retry_allowed: false };
  return initializeUx({ db, api }, ctx);
}
