import {createHash} from 'node:crypto';
import type {Definition} from './engine.ts';

// Each complete print is reviewed separately; a shared phase parameter does
// not imply that its resolution effect or selector is equivalent.
const snapshots=new Map<number,string>([
 [1636,'71888ea8684b516be35ee93ae4fc7c9a37a21c3699ffc7fc9a5c85c682b3ee13'],
 [2355,'818815dc98ecf94615b84ab9017bff873fa3fbf588c1a4719b1405d04cb5fbc6'],
]);
export const playWindowSnapshot=(c:Definition)=>createHash('sha256').update(JSON.stringify([c.id,c.identity,c.printed,c.rules])).digest('hex');
export const reviewedPlayPhase=(c:Definition)=>snapshots.get(c.id)===playWindowSnapshot(c);
