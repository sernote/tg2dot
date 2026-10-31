// Explicit deterministic copy: Receiver has no production sibling dependency.
import { readFileSync, writeFileSync } from 'node:fs';
const source = readFileSync(new URL('../serverless/tgcloud/lib/ux-contract.js', import.meta.url));
writeFileSync(new URL('../../receiver/worker/lib/ux-contract.mjs', import.meta.url), source);
