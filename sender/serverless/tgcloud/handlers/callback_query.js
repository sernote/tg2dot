import {db,api} from 'sdk';
import {createApprovalHandler} from '../lib/approvals.js';

export default createApprovalHandler({db,api});
