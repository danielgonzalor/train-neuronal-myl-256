import {createHash} from 'node:crypto';
import type {Definition} from './engine.ts';

// Three exact canonical reprints inherit only the ordinary two-card
// activation contract. The Arturo response interaction remains scoped to #17.
const ids=new Set([17,7344,7370,7388]);
const digest='cdb6528f1608bddc374ffcf682827d97aa5cf0d872a348bbee43f8fc06cbeb7e';
export const reviewedKilgharrah=(c:Definition)=>ids.has(c.id)&&
 createHash('sha256').update(JSON.stringify([c.identity,c.printed,c.rules])).digest('hex')===digest;
