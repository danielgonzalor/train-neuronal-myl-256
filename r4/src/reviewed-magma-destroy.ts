import {createHash} from 'node:crypto';
import type {Definition} from './engine.ts';

// Exact reviewed impressions only. Equal current rules/text are required;
// each catalog print still carries its own pinned digest.
const snapshots=new Map<number,string>([
 [15,'43e041a1a5d047ae7a75773ac196d12cc62b7c290f4a9ddd981f81c89e668427'],
 [7028,'f91970e74722fc4e21ffde30ed8813fb94724c955751df850c0cf6ba4615d27f'],
 [7029,'f5f5dab0321d32463349043628cf6074591ced4ff40321f6ce3458c80909895f'],
 [7087,'8cd634653e846b03a1dbaa2b412331d14877ca2a0ad72708b7550a9ef366efef'],
 [7121,'07f032bdae3553841124526dbd1dddd70b123fc11add0c26280b9d8b4e18cb7a'],
 [7122,'d06d6c708cdd188343a68b7f46a201e86c7832aad1f4d4ee308f4a2796651e01'],
 [7123,'5a2669a708dd896067a6f26b688d60570b4d9460a0b4f417ec34e38f7b6d01a3'],
 [7276,'c95b1d65ecaba5c5ae34ec73e13b7af4d1e1752f801358b107a1ac3ce8131c04'],
 [7453,'42a618d33742036b21d61b9024afe1d2f699f5c6c0904e0ec7a71b34c5681694'],
]);
export const magmaDestroySnapshot=(c:Definition)=>createHash('sha256').update(JSON.stringify([c.id,c.identity,c.printed,c.rules])).digest('hex');
export const reviewedMagmaDestroy=(c:Definition)=>snapshots.get(c.id)===magmaDestroySnapshot(c);
