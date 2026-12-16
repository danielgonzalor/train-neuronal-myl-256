import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {createMatchV2,executeFixtureV2,loadCatalog} from "./motor.mjs";
import {createArenaStore} from "./store.mjs";
const at=p=>new URL("../r4/"+p,import.meta.url), read=p=>JSON.parse(readFileSync(at(p),"utf8"));
const cat=loadCatalog(read("data/cartas.canonicas.v2.json"));
const fixtures=readdirSync(at("fixtures")).filter(x=>x.endsWith(".json"));
for(const name of fixtures)test("V2 replay: "+name,()=>{
 const fixture=read("fixtures/"+name);
 for(const v of ["p1","p2"]){
  const a=executeFixtureV2(cat,fixture,v);const b=executeFixtureV2(cat,fixture,v);
  assert.deepEqual(a,b);assert.equal(a.frames.length,fixture.actions.length+1);
  a.frames.forEach((frame,i)=>{
   assert.equal(frame.revision,i);
   assert.ok(!frame.state.cards.some(c=>c.zone==="deck"||c.zone==="hand"&&c.owner!==v));
   const ids=new Set(frame.events.map(e=>e.id));assert.equal(ids.size,frame.events.length);
  });
 }
});
test("Anulación no equivale a entrada; no filtra el robo privado anterior",()=>{
 const f=read("fixtures/esna_zagreus.json");
 const t=executeFixtureV2(cat,f,"p2");
 const events=t.frames.flatMap(g=>g.events);
 assert.ok(events.some(e=>e.type==="PLAY_COUNTERED"&&e.card==="nival"));
 assert.ok(!events.some(e=>e.type==="ZONE_CHANGED"&&e.card==="nival"&&e.to==="defense"));
 assert.ok(events.some(e=>e.type==="HIDDEN_ZONE_CHANGE"&&e.to==="hand"));
 assert.ok(!JSON.stringify(t).includes("p1-mazo-"));
});
test("Rechaza acción ilegal y repetida sin cambiar revisión",()=>{
 const m=createMatchV2(cat,{laboratory:{mode:"laboratory",cards:[54]},instances:[{id:"secret",defId:54,owner:"p1",controller:"p1",zone:"hand"}]});
 const fail=m.dispatch("p2",{expectedRevision:0,action:{type:"PLAY",card:"secret"}});
 assert.equal(fail.reason,"ILLEGAL_ACTION");assert.equal(fail.frame.revision,0);
 assert.ok(!JSON.stringify(fail).includes("secret"));
 assert.equal(m.dispatch("p1",{expectedRevision:0,action:{type:"ADVANCE"}}).ok,true);
 assert.equal(m.dispatch("p1",{expectedRevision:0,action:{type:"ADVANCE"}}).reason,"STALE_REVISION");
 assert.equal(m.view("p1").revision,1);
});
test("Carga completa conserva la puerta estricta y el diagnóstico",()=>{
 assert.throws(()=>createMatchV2(cat,{instances:[]}),e=>new Set(e.issues?.map(i=>i.cardId)).size>800&&
  [1601,7044].every(id=>e.issues.some(i=>i.cardId===id&&i.code==="TOP_LOOK_TEXT_REVIEW_REQUIRED"))&&
  [15,7028,7029,7087,7121,7122,7123,7276,7453,360,7163,7246,7247].every(id=>e.issues.some(i=>i.cardId===id&&i.code==="LAB_ONLY_NOT_PVP_REVIEWED")));
});
test("Tienda de React: no multiplica notificaciones y requiere recuperar saltos",()=>{
 const initial={contract:"myl.match.v2",viewer:"p1",revision:0};
 const store=createArenaStore(initial);let count=0;
 const unsubscribe=store.subscribe(()=>count++);
 assert.equal(store.publish({...initial,revision:1}),true);
 assert.equal(store.publish({...initial,revision:1}),false);
 assert.equal(store.publish({...initial,revision:3}),false);
 assert.equal(store.publish({...initial,viewer:"p2",revision:2}),false);
 unsubscribe();assert.equal(store.publish({...initial,revision:2}),true);
 assert.equal(count,1);
});

test("Adapter visual: cartas ocultas no se animan y un frame no se reproduce dos veces",async()=>{
 const {createVisualAdapter}=await import("./arena-adapter.mjs");
 const a=createVisualAdapter({initialViewer:"p1"});
 const events=[{type:"HIDDEN_ZONE_CHANGE",to:"hand"},{type:"ZONE_CHANGED",card:"public",to:"graveyard",owner:"p2"}];
 const frame={contract:"myl.match.v2",viewer:"p1",revision:1,events};
 const origins=new Map([["public",{x:1,y:2}]]);
 assert.equal(a.project(frame,{origins}).at(0).to,"grave");assert.deepEqual(a.project(frame,{origins}),[]);
});

test("Hand stress is isolated and its replay discards to four",()=>{
 const f=read("fixtures/mano_extensa.json");
 const frame=executeFixtureV2(cat,f,"p1").frames.at(-1);
 assert.equal(frame.state.counts.p1.hand,4);assert.equal(frame.state.turn,"p2");
 const normal=createMatchV2(cat,{laboratory:{mode:"laboratory",cards:f.cards},instances:f.instances,turn:f.turn,phase:f.phase});
 assert.equal(normal.dispatch("p1",{expectedRevision:0,action:{type:"LAB_DRAW"}}).reason,"ILLEGAL_ACTION");
 assert.equal(normal.dispatch("p1",{expectedRevision:0,action:{type:"LAB_FINISH_HAND"}}).reason,"ILLEGAL_ACTION");
});
