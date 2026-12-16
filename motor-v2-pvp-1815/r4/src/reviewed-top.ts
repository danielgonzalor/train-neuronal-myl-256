import {createHash} from 'node:crypto';
import type {Definition} from './engine.ts';

// Full canonical bindings, individually smoke tested. Hemera additionally contrasted
// with official Shogun 4 APB4_26.png. Other bindings use their current canonical
// clauses plus DAR PB 2021 §§4.6.1–4.6.4, §6.13 and §6.21; no inferred errata.
const snapshots=new Map<number,string>([[1063,"a31dfe5853b3c10458ddc8145ffca293fc38b205dd01de47959d74865e588e59"],[1345,"5ba5f0b51b40ba9fc78472740f6ed98aaa8c10384cc12914170a3c8ab0b055df"],[1508,"0a1836023a6f00c1e852c09a4e3f07ea4f836ae377dcbd360756bdff21c745d5"],[1601,"14d0aebb3d44b9b374f39d2272697ac9d1684b43141407e362544ddb01dfe66b"],[7044,"3290e0e1d3589276faa89005fcade1c538b7d77d63f06a34c9f04fae0a7b4a03"],[1610,"1f9c3a77401cc6146434e4506c262d8ec43bbc597c50ee4c29a0d547e2989c25"],[1660,"a9bae8ea25fd0cd6b8f512df748c00404eb3d5376805c187eb6a0eb2d0502d40"]]);
export const topSnapshot=(c:Definition)=>createHash('sha256').update(JSON.stringify([c.id,c.identity,c.printed,c.rules])).digest('hex');
export const reviewedTop=(c:Definition)=>snapshots.has(c.id)&&snapshots.get(c.id)===topSnapshot(c);

export function topCount(count:unknown):number {
 if(!Number.isSafeInteger(count)||Number(count)<1||Number(count)>4)throw Error('Unsupported private top count');
 return Number(count);
}
