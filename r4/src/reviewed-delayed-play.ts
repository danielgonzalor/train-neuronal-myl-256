import {createHash} from 'node:crypto';
import type {Definition} from './engine.ts';

// Official FAQ 2023 errata for the Espada Sagrada printing: the found Ally
// pays its cost and is banished in the Final Phase. No other print is covered.
const snapshot='bef008d7a41be2e222384aa7ae8e5c78624d49ef40e6c82d0c9704ea93bd16b7';
export const reviewedCruzTemplaria=(c:Definition)=>c.id===25&&
 createHash('sha256').update(JSON.stringify([c.id,c.identity,c.printed,c.rules])).digest('hex')===snapshot;
