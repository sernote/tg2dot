import {db,api} from 'sdk';
import {createUxControl} from '../lib/ux-control.js';
export default async function dotUxControl(input,ctx){return createUxControl({db,api})(input,ctx);}
