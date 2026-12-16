import {createHash} from "node:crypto";
import type {Definition} from "./engine.ts";
// Snapshot review by printing and ability. Editing a tree or printed rule invalidates approval.
const signatures=new Map<string,string>([
 ["24:herrero_generate_gold","f688547324d43738342b0a27084542b5044a0c341ce84854d81550603d7cea94"],
 [
  "96:card_96_ab_1",
  "e0eeec14f099f94b67c3d310b1bc7fc795c9a90aaf2ba2405f5862cac89897b0"
 ],
 [
  "1117:card_1117_ab_0",
  "88d71fce1d557c78fe51bc814e454a66aed53b671c90057267c903de9f12960b"
 ],
 [
  "360:card_360_ab_0",
  "1b9b5840e39fd5d7d47f35f8f1ddd61c6996e476773aeeaa60998832f5ee25f2"
 ],
 [
  "622:selene_generate_gold",
  "87206d177877ad6cfe80da67413769bbe99edce2ec6eee85568d9526b3ecbbb3"
 ],
 [
  "790:jano2_generate_gold",
  "73a541ec56a0d3388bf1b9ea3a841e5555d08e88c80c9bb6e4ba5c7e4a5d1245"
 ],
 [
  "1493:card_1493_ab_0",
  "ac0da1f15d06379cb210ba5b7775c00288f3f82f287f18965a8a1e83eb5b7227"
 ],
 [
  "7163:card_7163_ab_0",
  "f718b42222bb2b60fd76be56a5ab90472bfcc5b6b4341904710422007613f168"
 ],
 [
  "7246:card_7246_ab_0",
  "d29ad1be7b2700c22b7076a4b186eeccbe21023a3c65817f7cd89ce3d8dbff97"
 ],
 [
  "7247:card_7247_ab_0",
  "1556a60354fb7dce2dff0ea34099c578cd838b80c434c9e6cb240059b715f684"
 ],
 [
  "814:twosret_generate_totem_gold",
  "3212f14a58d98ca017602afd42b1084f7074a0cfa500f9d40200733b159fa90f"
 ]
]);
const stable=(v:any):any=>v&&typeof v==="object"?Array.isArray(v)?v.map(stable):Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export const reviewedVirtualGold=(c:Definition,id:string)=>signatures.get(c.id+":"+id)===createHash("sha256").update(JSON.stringify(stable([c.id,c.identity,c.printed,c.rules]))).digest("hex");
