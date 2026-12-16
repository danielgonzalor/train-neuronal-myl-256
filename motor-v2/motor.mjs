import {readFileSync,readdirSync} from "node:fs";
import {Game,loadCatalog} from "../r4/src/engine.ts";
export {loadCatalog};
const PVP_CERT_DIR=new URL("../.data/myl-unlock/pvp-certification/",import.meta.url);
export function loadPvpWhitelist(){
 const ids=new Set();
 for(const file of readdirSync(PVP_CERT_DIR).filter(f=>/^pvp-certified-batch-\d+\.json$/.test(f)).sort()){
  const data=JSON.parse(readFileSync(new URL(file,PVP_CERT_DIR),"utf8"));
  for(const id of data.ids??[])ids.add(id);
 }
 return ids;
}
const players=new Set(["p1","p2"]);
const known=new Set(["hand","deck","graveyard","banish","pending","attack","defense","support","goldReserve","paidGold"]);
const visible=(z,owner,viewer)=>known.has(z)&&z!=="deck"&&(z!=="hand"||owner===viewer);
const player=x=>players.has(x)?x:undefined;
const str=x=>typeof x==="string"?x:undefined;
const num=x=>typeof x==="number"&&Number.isFinite(x)?x:undefined;
const assertViewer=x=>{if(!players.has(x))throw Error("Jugador inválido.");};

function beforeMap(state){return new Map(state.cards.map(c=>[c.id,{...c}]));}
function publicEvents(raw,before,viewer,revision){
 const scope=new Map(before), visibleId=(id)=>{
  const c=scope.get(id);return c&&visible(c.zone,c.owner,viewer)?id:undefined;
 };
 const events=[];
 const add=(type,payload={})=>events.push({id:`${revision}:${events.length+1}`,type,...payload});
 for(const e of raw){
  if(e.type==="ZONE_CHANGED"){
   const c=scope.get(e.card);
   if(!c)continue; // a new-instance path requires explicit projection before adding it.
   const a=visible(e.from,c.owner,viewer), b=visible(e.to,c.owner,viewer);
   scope.set(e.card,{...c,zone:e.to,controller:player(e.controllerAfter)??c.controller});
   if(a||b)add(e.type,{card:e.card,from:e.from,to:e.to,reason:str(e.reason),owner:c.owner,
      ...(c&&b?{defId:c.defId}:{}),controllerAfter:player(e.controllerAfter)});
   else add("HIDDEN_ZONE_CHANGE",{owner:c.owner,from:e.from,to:e.to});
   continue;
  }
  const id=visibleId(e.card);
  switch(e.type){
   case "CARD_PLAYED":case "ATTACK_DECLARED":case "PLAY_COUNTERED":case "SILENCE_EXPIRED":
    if(id)add(e.type,{card:id,actor:player(e.actor)});break;
   case "WEAPON_EQUIPPED":case "BLOCK_DECLARED":{
    const target=visibleId(e.target);if(id&&target)add(e.type,{card:id,target});break;}
   case "ABILITY_TRIGGERED":case "ABILITY_ACTIVATED":case "ACTIVATION_CANCELLED":
    if(id)add(e.type,{card:id,ability:str(e.id),timing:str(e.event),actor:player(e.actor)});break;
   case "DECK_SEARCH_REVEALED": {
    const c=scope.get(e.card), source=visibleId(e.source);
    // Reveal the printed card selected by this effect; never disclose a hidden instance ID.
    if(source&&c?.zone==="deck"&&c.owner===e.actor)add(e.type,{defId:c.defId,actor:player(e.actor),source});
    break;
   }
   case "GRAVEYARD_CARD_REVEALED": {
    const c=scope.get(e.card);
    if(c?.zone==="graveyard")add(e.type,{card:c.id,defId:c.defId,owner:c.owner});
    break;
   }
   case "MOVE_PREVENTED":
    if(id)add(e.type,{card:id,reason:str(e.reason),from:str(e.from),to:str(e.to),preventionSource:visibleId(e.preventionSource)});break;
   case "STRENGTH_MODIFIED":
    if(id)add(e.type,{card:id,amount:num(e.amount),until:str(e.until)});break;
   case "KEYWORD_GRANTED":
    if(id)add(e.type,{card:id,keyword:str(e.keyword),until:str(e.until)});break;
   case "ABILITY_SILENCED":
    if(id)add(e.type,{card:id,until:str(e.until)});break;
   case "COST_PAID":case "COST_UNPAYABLE":{
    const source=visibleId(e.source);if(source)add(e.type,{source,ability:str(e.ability)});break;}
   case "DECISION_OPENED":case "DECISION_RESOLVED":
    add(e.type,{actor:player(e.actor),...(e.actor===viewer?{kind:str(e.kind)}:{})});break; // Do not echo choices; read authorized pending state.
   case "VIRTUAL_GOLD_GENERATED":case "VIRTUAL_GOLD_EXPIRED":
    add(e.type,{player:player(e.player),amount:num(e.amount),source:visibleId(e.source),expiresAt:str(e.expiresAt),boundary:str(e.boundary)});break;
   case "DECK_SHUFFLED":case "OPENING_GOLD_WINDOW_CLOSED":
    add(e.type,{player:player(e.player)});break;
   case "DAMAGE_ASSIGNED":
    add(e.type,{player:player(e.player),amount:num(e.amount)});break;
   case "PHASE_STARTED":case "PHASE_SKIPPED":case "PRIORITY_PASSED":
    add(e.type,{phase:str(e.phase),actor:player(e.actor),turn:player(e.turn)});break;
   case "GAME_ENDED":
    add(e.type,{winner:player(e.winner),reason:str(e.reason)});break;
   case "LAB_RESPONSE_USED":
    add(e.type);break; // IDs and experimental internals stay in the laboratory.
   default:break; // An unrecognized event is never sent through raw.
  }
 }
 return events.map(e=>Object.fromEntries(Object.entries(e).filter(([,v])=>v!==undefined)));
}
const keys=["type","card","value","ability","target"];
const validActions=new Set(["ADVANCE","PASS_WAR","PLAY","ACTIVATE","ATTACK","BLOCK","CHOOSE","LAB_DRAW","LAB_FINISH_HAND"]);
const same=(a,b)=>keys.every(k=>a[k]===b[k]);
function validAction(a){return a&&validActions.has(a.type)&&Object.keys(a).every(k=>keys.includes(k)&&typeof a[k]==="string"&&a[k].length<=512);}

export function createMatchV2(catalog,setup){
 const isPvp=setup?.profile==="pvp"||setup?.pvp===true;
 let resolvedSetup=structuredClone(setup);
 if(isPvp){
  const whitelist=loadPvpWhitelist();
  const usedIds=[...new Set((resolvedSetup.instances??[]).map(c=>c.defId).filter(id=>typeof id==="number"&&id>=0))];
  const blocked=usedIds.filter(id=>!whitelist.has(id));
  if(blocked.length){
   const err=new Error(`PVP_UNVERIFIED_CARD: cartas fuera del lote certificado PvP: ${blocked.join(", ")}`);
   err.code="PVP_UNVERIFIED_CARD";
   err.blockedIds=blocked;
   throw err;
  }
  resolvedSetup.laboratory={mode:"laboratory",cards:usedIds};
 }
 const g=new Game(catalog,resolvedSetup);
 const laboratory=!isPvp&&!!setup.laboratory;
 let revision=0;
 const last={p1:[],p2:[]};
 function view(viewer){
  assertViewer(viewer);
  const s=g.publicState(viewer);
  // Explicit envelope: do not extend it by serializing Game or Game.events.
  const state={turn:s.turn,phase:s.phase,step:s.step,turnSeq:s.turnSeq,winner:s.winner,priority:s.warPriority,waitingOn:s.waitingOn,...(setup.laboratory?.stepwiseResponseFlow===true?{labProtections:s.labProtections}:{}),...(setup.laboratory?.handStress===true?{labHandStress:true}:{}),...(setup.laboratory?.stepwiseMassDestruction?{labCheckpoint:g.state.pending?.kind??null}:{}),
    cards:s.cards.filter(c=>visible(c.zone,c.owner,viewer)).map(c=>{
      const field=["attack","defense","support"].includes(c.zone), def=g.def.get(c.defId);
      return {...c,name:def?.identity.name,kind:def?.identity.cardType,
         ...(typeof def?.presentation?.imageUrl==="string"?{imageUrl:def.presentation.imageUrl}:{}),
         ...(field&&def?.identity.cardType==="Aliado"?{strength:g.strength(c.id)}:{})};
    }),
    counts:{p1:{deck:s.castleSize.p1,hand:viewer==="p1"?s.cards.filter(c=>c.owner==="p1"&&c.zone==="hand").length:s.hidden.opponentHand},
            p2:{deck:s.castleSize.p2,hand:viewer==="p2"?s.cards.filter(c=>c.owner==="p2"&&c.zone==="hand").length:s.hidden.opponentHand}},
    pending:s.pending?{id:s.pending.id,actor:s.pending.actor,kind:s.pending.kind,...(s.pending.viewedHand?{viewedHand:s.pending.viewedHand}:{}),...(s.pending.viewedDeck?{viewedDeck:s.pending.viewedDeck}:{}),options:s.pending.options.map(x=>({value:x.value,label:x.label}))}:null};
  return structuredClone({contract:"myl.match.v2",revision,profile:isPvp?"pvp":laboratory?"laboratory":"strict",viewer,state,legal:g.getLegalActions(viewer),events:last[viewer]});
 }
 function dispatch(actor,request){
  assertViewer(actor);
  const action=request?.action;
  if(request?.expectedRevision!==revision)return {ok:false,reason:"STALE_REVISION",frame:view(actor)};
  if(!validAction(action)||!g.getLegalActions(actor).some(a=>same(a,action)))return {ok:false,reason:"ILLEGAL_ACTION",frame:view(actor)};
  const before=beforeMap(g.state),start=g.events.length;
  g.dispatch(actor,action);
  revision++;
  for(const p of players)last[p]=publicEvents(g.events.slice(start),before,p,revision);
  return {ok:true,frame:view(actor)};
 }
 // The server/host supplies the authorized actor and the viewer; browsers do not pick either in an online match.
 return Object.freeze({view,dispatch});
}

export function executeFixtureV2(catalog,fixture,observer){
 assertViewer(observer);
 if(!Array.isArray(fixture.cards)||!Array.isArray(fixture.instances)||!Array.isArray(fixture.actions)||fixture.actions.length>300)throw Error("Fixture inválido.");
 const m=createMatchV2(catalog,{laboratory:{mode:"laboratory",cards:fixture.cards,postEntryCapeDemo:fixture.postEntryCapeDemo,weaponEquipmentDemo:fixture.weaponEquipmentDemo===true,stepwiseMassDestruction:fixture.stepwiseMassDestruction,stepwiseResponseFlow:fixture.stepwiseResponseFlow===true,handStress:fixture.handStress===true},
  instances:fixture.instances,turn:fixture.turn,phase:fixture.phase,seed:fixture.seed});
 const frames=[m.view(observer)];
 for(const {player,action} of fixture.actions){
   const result=m.dispatch(player,{expectedRevision:m.view(player).revision,action});
   if(!result.ok)throw Error("Jugada no reproducible: "+result.reason+" en paso "+frames.length);
   frames.push(m.view(observer));
 }
 return {scenarioId:fixture.id,profile:"laboratory",viewer:observer,frames};
}
