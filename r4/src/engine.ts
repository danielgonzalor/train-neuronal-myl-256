import {compileStrengthAura,strengthAuraIssues,effectiveStrength} from "./aura.ts";
import {reviewedVirtualGold} from "./reviewed-gold.ts";
import {reviewedKeywordRules} from "./reviewed-keywords.ts";
import {reviewedTop,topCount} from "./reviewed-top.ts";
import {reviewedKilgharrah} from "./reviewed-kilgharrah.ts";
import {reviewedCruzTemplaria} from "./reviewed-delayed-play.ts";
import {reviewedPlayPhase} from "./reviewed-play-window.ts";
import {reviewedMagmaDestroy} from "./reviewed-magma-destroy.ts";
type J=any;
export type Player="p1"|"p2";
const opponent=(p:Player):Player=>p==="p1"?"p2":"p1";
const field=new Set(["defense","attack","support","goldReserve","paidGold"]);
const arcasVirtualGoldIds=new Set([360,7163,7246,7247]);
const zoneSet=new Set([...field,"hand","deck","graveyard","banish","pending","field"]);
const A=(x:J):any[]=>Array.isArray(x)?x:[];
const O=(x:J)=>!!x&&typeof x==="object"&&!Array.isArray(x);
const N=(x:string)=>x.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const has=(o:object,k:string)=>Object.hasOwn(o,k);
const num=(n:J)=>Number.isSafeInteger(n)&&n>=0;
const GRANTABLE=new Set(["indestructible","cannotBeBanished","unblockable","cannotAttack","cannotBlock","cannotBeShuffled","canAttackOnEnterPlay"]);
const INTRINSIC_KEYWORDS=new Set([...GRANTABLE,"cannotBeCountered","cannotBeAnnulled","cannotEquipWeapons","canAttackThisTurn","canAttackOnEnterPlay","haste"]);
const TEMP_ENDS=new Set(["startOfFinalPhase","endOfTurn"]);
const sampledStrength=(x:J)=>x?.type==="modifyStat"&&x.stat==="strength"&&x.target?.mode==="ref"&&x.target.ref?.type==="self"&&
 TEMP_ENDS.has(x.duration)&&(x.op==="multiply"&&x.value===2||x.op==="add"&&x.value?.type==="count"&&
  Object.keys(x.value).length===2&&O(x.value.query)&&A(x.value.query.zones).length>0&&
  Object.keys(x.value.query).every(k=>["zones","cardType","nameContains","race","controller","isOther"].includes(k)));
// Only a hand size is public. Never accept a filter on private hand contents.
const countMill=(e:J)=>{
 const q=e?.count?.query;
 return e?.type==="mill"&&e.count?.type==="count"&&Object.keys(e.count).length===2&&O(q)&&
  ["self","opponent","any"].includes(q.controller)&&A(q.zones).length===1&&
  (q.zones[0]==="hand"&&Object.keys(q).length===2||
   q.zones[0]==="field"&&["Aliado","Totem"].includes(q.cardType)&&
   Object.keys(q).every(k=>["controller","zones","cardType","cost"].includes(k)));
};
const sourceMill=(e:J)=>e?.type==="mill"&&e.count?.type==="cardStat"&&e.count.stat==="strength"&&
 e.count.card?.type==="self"&&Object.keys(e.count).length===3&&Object.keys(e.count.card).length===1;
const permanentStrength=(e:J)=>e?.type==="modifyStat"&&e.stat==="strength"&&e.op==="add"&&Number.isSafeInteger(e.value)&&
 e.duration==="permanent"&&["choose","all"].includes(e.target?.mode)&&e.target?.query?.cardType==="Aliado";
const fieldRestriction=(e:J)=>{
 const r=e?.restriction;
 if(e?.type!=="applyPlayerRestriction"||e.duration!=="whileSourceInPlay"||!O(r))return false;
 if(r.type==="cannotPlayCardType")return e.player==="allPlayers"&&Object.keys(r).length===2&&
  r.filter?.cardType==="Talisman"&&Object.keys(r.filter).length===1;
 return Object.keys(r).length===1&&(r.type==="cannotDeclareAttack"&&["opponent","allPlayers"].includes(e.player)||
  e.player==="allPlayers"&&["cannotDeclareBlock","cannotDeclareOtherAttackers"].includes(r.type));
};
const newLabOperation=(e:J):boolean=>O(e)&&(fieldRestriction(e)||sampledStrength(e)||sourceMill(e)||countMill(e)||permanentStrength(e)||
 e.type==="grantKeyword"&&e.keyword?.type==="canAttackOnEnterPlay"||
 e.type==="annulAbility"&&["endOfTurn","permanent"].includes(e.duration)||A(e.steps).some(newLabOperation)||
 A(e.options).some(o=>newLabOperation(o?.effect))||newLabOperation(e.then)||newLabOperation(e.else));
const nodes=(a:Ability)=>[...A(a.effects),...(a.effect?[a.effect]:[])];
const contains=(x:J,type:string):boolean=>!!x&&typeof x==="object"&&(x.type===type||Object.values(x).some(z=>contains(z,type)));
const hasCountBinding=(x:J):boolean=>!!x&&typeof x==="object"&&(has(x,"bindCountAs")||x.count?.type==="ref"||Object.values(x).some(hasCountBinding));
const hasMultiSelector=(x:J):boolean=>!!x&&typeof x==="object"&&(x.mode==="choose"&&Number.isSafeInteger(x.min)&&x.min>=1&&Number.isSafeInteger(x.max)&&x.max===3||Object.values(x).some(hasMultiSelector));
const containsGrant=(x:J)=>contains(x,"grantKeyword");
const isContinuousGrant=(x:J)=>x?.type==="grantKeyword"&&x.duration==="whileSourceInPlay";

export type Definition={id:number;identity:J;printed:J;rules:J};
export type Ability=J;
export type Issue={cardId:number;abilityId:string|null; path:string;code:string;detail:string;whatToDo:string};
export type Catalog={schemaVersion:string;cards:Definition[];source:J;rulesContract:J};
export function abilities(c:Definition):Ability[]{
  return [...A(c.rules.abilities).map(a=>({
    id:a.id,kind:a.kind,...a.program.timing,...a.program.decision,...a.program.guards,...a.program.costs,...a.program.effectTree,
    ...a.program.extensions,...(a.runtimeOverride?.effect?{effect:a.runtimeOverride.effect}:{}),...(a.runtimeOverride?.effects?{effects:a.runtimeOverride.effects}:{}),...(a.runtimeOverride?.replacementFilter?{eventFilter:a.runtimeOverride.replacementFilter}:{}),
    ...(a.runtimeOverride?.goldProfile?{goldProfile:a.runtimeOverride.goldProfile}:{}),
    ...(a.runtimeOverride?.onlyOwnTurn===false?{onlyOwnTurn:false}:{}),
    ...(a.runtimeOverride?.event?{event:a.runtimeOverride.event}:{}),
    ...(a.runtimeOverride?.playStage?{playStage:a.runtimeOverride.playStage}:{}),
    ...(a.runtimeOverride?.selectEffectTargetBeforeCost===true?{selectEffectTargetBeforeCost:true}:{}),
    ...(reviewedCruzTemplaria(c)&&a.id==="card_25_ab_0"?{effect:{...a.program.effectTree.effect,payCost:true}}:{}),
    ...(a.kind==="triggered"&&c.id!==1063&&reviewedTop(c)?{optional:true}:{}),
    ...(c.id===1063&&reviewedTop(c)?{condition:{type:"and",conditions:[a.program.guards.condition,{type:"eventReasonIn",reasons:["destroy"]}]}}:{}),
    ...(reviewedTop(c)&&[1345,1508,1610].includes(c.id)?{effect:c.id===1508?{...a.program.effectTree.effect,player:"opponent"}:{...a.program.effectTree.effect,options:a.program.effectTree.effect.options.map((o:J,n:number)=>({...o,effect:{...o.effect,player:n===1?"opponent":"self"}}))}}:{}),
    canonicalDecision:a.decisionMode,canonicalWindows:a.timing.windows,
  })),...A(c.rules.additionalAbilities).map(a=>({canonicalDecision:a.optional===false?"explicit_mandatory":"not_applicable",...a}))];
}
// Reviewed dependency for Kilgharrah's FAQ scenario, not a general #42 unlock.
const arturoVsKilgharrah=(c:Definition)=>{
 if(c.id!==42||c.identity.cardType!=="Talisman"||c.printed.cost!==1||c.identity.name!=="Desafiar a Arturo")return false;
 const aa=abilities(c);
 const shape={type:"sequence",steps:[
  {type:"annulPendingAction",target:"triggeringAbility",bindSuccessAs:"annulSuccess"},
  {type:"if",condition:{type:"contextFlag",flag:"annulSuccess",expected:true},
   then:{type:"move",target:{mode:"choose",chooser:"self",query:{controller:"self",zones:["graveyard"]},min:0,max:1,optional:true},to:"deck",position:"shuffle"}},
 ]};
 return aa.length===2&&aa.every(a=>a.kind==="resolution"&&JSON.stringify(a.effect)===JSON.stringify(shape)&&!A(a.costs).length&&!A(a.effects).length)
  &&JSON.stringify(c.rules.playRules)===JSON.stringify({uniqueInPlay:true,responseToEvents:[
   {event:"onAbilityActivated",filter:{controller:"opponent"}},{event:"onCardPlayed",filter:{cardType:"Aliado",controller:"opponent"}}
  ]});
};
const auraProgram=({canonicalDecision: _d,canonicalWindows: _w,...raw}:Ability)=>raw;
// DAR PB §§4.2.3, 4.5.3. The migrated route repeats the printed price in
// extraCosts. Only accept an exact base price and self-banish pair. A different
// price, guard or effect needs its own route, not a second payment by default.
function cemeterySpellRoute(c:Definition,aa=abilities(c)){
 const rules=c.rules.playRules, routes=A(rules.playableFrom);
 if(c.identity.cardType!=="Talisman"||Object.keys(rules).length!==1||routes.length!==1||
    routes[0]?.zone!=="graveyard"||Object.keys(routes[0]).length!==2||aa.length!==2)return false;
 const costs=A(routes[0].extraCosts);
 if(costs.length!==2||!costs.some(k=>k?.type==="payGold"&&num(k.amount)&&k.amount===c.printed.cost&&Object.keys(k).length===2)||
    !costs.some(k=>k?.type==="banishCard"&&Object.keys(k).length===2&&k.target?.mode==="ref"&&
     Object.keys(k.target).length===2&&k.target.ref?.type==="self"&&Object.keys(k.target.ref).length===1))return false;
 const first=aa[0].effect;
 if(!aa.every(a=>a.kind==="resolution"&&Object.keys(a).every(k=>["id","kind","canonicalDecision","canonicalWindows","effect"].includes(k))&&
    a.canonicalDecision==="not_declared_at_root"&&!A(a.canonicalWindows).length&&JSON.stringify(a.effect)===JSON.stringify(first)))return false;
 if(first?.type==="move")return first.target?.mode==="choose"&&first.target.min===1&&first.target.max===1&&
   first.target.chooser==="self"&&A(first.target.query?.zones).length>0&&A(first.target.query.zones).every(z=>["field","defense","attack","support"].includes(z));
 const [buff,grant]=A(first?.steps);
 return first?.type==="sequence"&&first.steps.length===2&&buff?.type==="modifyStat"&&buff.target?.mode==="choose"&&
   buff.target.min===1&&buff.target.max===1&&grant?.type==="grantKeyword"&&grant.target?.mode==="ref"&&
   grant.target.ref?.type==="context"&&grant.target.ref.key==="lastTarget";
}
const capeProfile=(c:Definition)=>c.identity.name==="Capa de Invisibilidad"
  && A(c.rules.playRules.responseToEvents).length===3
  && abilities(c).length===3
  && abilities(c).every(a=>a.kind==="resolution"&&JSON.stringify(a.effect)===JSON.stringify(abilities(c)[0].effect));

export function loadCatalog(input:unknown):Catalog{
  const c=input as Catalog;
  if(!O(c)||c.schemaVersion!=="2.0.0"||!Array.isArray(c.cards)||!O(c.source)||!O(c.rulesContract))throw Error("Formato del catálogo canónico no válido.");
  if(c.source.cardCount!==c.cards.length)throw Error("El catálogo no coincide con su manifiesto.");
  const ids=new Set();
  for(const card of c.cards){
    if(!O(card)||!Number.isSafeInteger(card.id)||ids.has(card.id)||!O(card.identity)||typeof card.identity.name!=="string"||
        !Array.isArray(card.identity.subraces)||!O(card.printed)||!O(card.rules)||!Array.isArray(card.rules.abilities)||
        !Array.isArray(card.rules.blockingCodes)||!O(card.rules.playRules)||!Array.isArray(card.rules.keywords))
      throw Error("Ficha canónica inválida o ID repetido: "+String(card?.id));
    ids.add(card.id);
  }
  return c;
}

const SYNTH_GOLD:Definition={id:-1,identity:{name:"Oro básico de laboratorio",cardType:"Oro",race:null,subraces:[]},
  printed:{cost:0,goldGenerated:1},rules:{abilities:[],keywords:[],playRules:{},blockingCodes:[],abilityState:"none"}};

type Inspect=(code:string,p:string,detail:string,what?:string)=>void;
function exact(x:J,keys:string[],where:string,issue:Inspect){
 if(!O(x)){issue("INVALID_NODE",where,"Se esperaba un objeto.");return false;}
 for(const k of Object.keys(x))if(!keys.includes(k))issue("UNSUPPORTED_FIELD",where+"/"+k,"Campo mecánico no implementado.");
 return true;
}
function query(q:J,p:string,i:Inspect){
 if(!exact(q,["cardType","notCardType","controller","zones","race","races","subrace","subraces","nameEquals","nameContains","notName","notKeyword","cost","strength","isOther","hasMarker","or","playedThisTurn","isHighestStrength","hasKeyword","hasWeaponEquipped","hasAttackedThisTurn"],p,i))return;
 if(Array.isArray(q.or))q.or.forEach((sub:J,n:number)=>query(sub,p+"/or/"+n,i));
 if(q.cardType!==undefined&&!(typeof q.cardType==="string"||Array.isArray(q.cardType)&&q.cardType.length>0&&q.cardType.every((z:J)=>typeof z==="string")))
  i("UNSUPPORTED_VALUE",p+"/cardType","El tipo debe ser un nombre o una lista de nombres.");
 if(q.isOther!==undefined&&typeof q.isOther!=="boolean")i("UNSUPPORTED_VALUE",p+"/isOther","Se esperaba booleano.");
 if(q.controller!==undefined&&!["self","opponent","any"].includes(q.controller))i("UNSUPPORTED_VALUE",p+"/controller","Controlador no implementado.");
 if(q.zones!==undefined&&(!Array.isArray(q.zones)||q.zones.some((z:J)=>!zoneSet.has(z))))i("UNSUPPORTED_ZONE",p+"/zones","Zona no implementada.");
 for(const k of ["cost","strength"])if(q[k]!==undefined){if(exact(q[k],["op","value"],p+"/"+k,i)&&(!["<=",">=","<",">","==","="].includes(q[k].op)||typeof q[k].value!=="number"))i("UNSUPPORTED_COMPARISON",p+"/"+k,"Comparación no implementada.");}
}
const publicTwoCardShuffle=(e:J)=>e?.type==="move"&&e.revealBeforeShuffle===true&&e.to==="deck"&&e.position==="shuffle"&&e.isDestroy!==true&&
 e.target?.mode==="choose"&&e.target.chooser==="self"&&e.target.min===2&&e.target.max===2&&!e.target.optional&&
 e.target.query?.controller==="self"&&A(e.target.query.zones).length===1&&e.target.query.zones[0]==="graveyard";
const milanoLockedPair=(c:Definition,a:Ability)=>c.id===21&&a.id==="card_21_ab_0"&&a.kind==="activated"&&
 a.selectEffectTargetBeforeCost===true&&publicTwoCardShuffle(a.effect)&&a.effect.shortfall==="allAvailable"&&A(a.costs).length===1&&
 a.costs[0].type==="banishCard"&&a.costs[0]?.target?.mode==="ref"&&a.costs[0]?.target?.ref?.type==="self";
const reviewedBlockerFilter=(_c:Definition,k:J)=>k?.type==="unblockableBy"&&Object.keys(k).length===2&&
 O(k.filter)&&Object.keys(k.filter).length===1&&O(k.filter.strength)&&Object.keys(k.filter.strength).length===2&&
 ["<=","<",">=",">","=="].includes(k.filter.strength.op)&&num(k.filter.strength.value);
export const canBeInitialGold=(c:Definition)=>c.identity.cardType==="Oro"&&c.rules?.playRules?.isBaseGold!==false;
function selector(t:J,p:string,i:Inspect, publicPair=false){
 if(!exact(t,["mode","query","ref","min","max","chooser","optional"],p,i))return;
 if(t.mode==="ref"){
  if(!O(t.ref)||!["self","triggeringCard","wielder","context"].includes(t.ref.type))i("UNSUPPORTED_REFERENCE",p+"/ref","Referencia no implementada.");
 }else if(t.mode==="all"||t.mode==="choose"){
  query(t.query,p+"/query",i);
  if(t.mode==="choose"&&!publicPair){
   const okBound=(v:J)=>Number.isSafeInteger(v)||(O(v)&&v.type==="ref"&&typeof v.key==="string");
   const okChooser=t.chooser===undefined||["self","opponent"].includes(t.chooser);
   if(!okChooser||!okBound(t.min)||!okBound(t.max))i("UNSUPPORTED_SELECTION",p,"Selector de elección con límites o selector no soportado.");
  }
 }else i("UNSUPPORTED_SELECTION",p,"Modo de selector no implementado.");
}
function cond(x:J,p:string,i:Inspect){
 if(!O(x)){i("INVALID_CONDITION",p,"Condición inválida.");return;}
 const fields:Record<string,string[]>={and:["conditions"],or:["conditions"],not:["condition"],cardInZone:["card","zones"],cardMatches:["card","query"],
  countCards:["query","op","value"],isPlayerTurn:["player"],allControlledAlliesMatch:["filter"],eventDestinationIn:["zones"],eventReasonIn:["reasons"],
  isSourceController:["expected"],playerHasRestriction:["restrictionType"],
  currentPhase:["phase","phases"],hasAvailableGold:["amount","op","value"],hasSameRaceAllies:["minCount"],gameFlag:["flag","value"],
  playerCombatCount:["player","op","value"],playerHasMarker:["player","marker","op","value"],compareZoneCount:["left","op","right"],
  contextFlag:["flag","value"],alliesDestroyedThisTurn:["player","op","value"],playedCardThisTurn:["player","query"],
  isOnlyAttacker:["card"],turnNumber:["op","value"],causedByOpponent:[]};
 const f=fields[x.type];if(!f){i("UNSUPPORTED_CONDITION",p,"Condición no implementada: "+x.type);return;}
 exact(x,["type",...f],p,i);
 if(x.type==="eventReasonIn"&&(!Array.isArray(x.reasons)||!x.reasons.length||x.reasons.some((r:J)=>r!=="destroy")))i("UNSUPPORTED_EVENT_REASON",p,"Solo la causa de destrucción está revisada.");
 if(x.conditions){if(!Array.isArray(x.conditions))i("INVALID_CONDITION",p,"conditions debe ser arreglo.");else x.conditions.forEach((y:J,n:number)=>cond(y,p+"/conditions/"+n,i));}
 if(x.condition)cond(x.condition,p+"/condition",i);
 if(x.query)query(x.query,p+"/query",i);
 if(x.filter)query(x.filter,p+"/filter",i);
 if(x.card&&!["self","triggeringCard","wielder","context"].includes(x.card.type))i("UNSUPPORTED_REFERENCE",p+"/card","Referencia no implementada.");
 if(x.zones&&(!Array.isArray(x.zones)||x.zones.some((z:J)=>!zoneSet.has(z))))i("UNSUPPORTED_ZONE",p,"Zona no implementada.");
 if(x.type==="playerHasRestriction"&&!["skipPhase","cannotShuffleFromGraveyard"].includes(x.restrictionType))i("UNSUPPORTED_RESTRICTION",p,"Restricción no implementada.");
 if(x.type==="isPlayerTurn"&&!["self","opponent"].includes(x.player))i("UNSUPPORTED_VALUE",p,"Jugador no implementado.");
 if(x.type==="countCards"&&(!["<=",">=","<",">","==","="].includes(x.op)||!num(x.value)))i("UNSUPPORTED_COMPARISON",p,"Conteo no implementado.");
 if(x.type==="hasSameRaceAllies"&&(!num(x.minCount)||x.minCount<1))i("UNSUPPORTED_COMPARISON",p,"Cantidad de Aliados de una raza no válida.");
}
// Exact payment, not an effect with a shortfall branch. Review authorizes it per printing.
const exactCemeteryPairCost=(c:J)=>c?.type==="moveCards"&&c.to==="deck"&&c.shuffle===true&&
 c.target?.mode==="choose"&&c.target.chooser==="self"&&c.target.min===2&&c.target.max===2&&!c.target.optional&&
 c.target.query?.controller==="self"&&A(c.target.query.zones).join(",")==="graveyard"&&Object.keys(c.target.query).length===2;
function cost(x:J,p:string,i:Inspect, cemeteryPair=false, selfGold=false){
 if(!O(x)){i("INVALID_COST",p,"Coste inválido.");return;}
 const fields:Record<string,string[]>={payGold:["amount"],payVariableGold:["min","max","bindAs"],revealCards:["target","count"],millDeck:["count","to"],banishCard:["target"],destroyCard:["target"],
  moveCards:["target","to","shuffle"],discardCards:["count","random"],choice:["options"]};
 const f=x.type==="paySelfGold"&&selfGold?[]:fields[x.type];if(!f){i("UNSUPPORTED_COST",p,"Coste no implementado: "+x.type);return;}
 exact(x,["type",...f],p,i);
 if(x.target)selector(x.target,p+"/target",i,cemeteryPair&&exactCemeteryPairCost(x));
 if(x.type==="payGold"&&!num(x.amount)||["millDeck","discardCards"].includes(x.type)&&!num(x.count))i("INVALID_COST",p,"Cantidad inválida.");
 if(x.type==="millDeck"&&x.to!==undefined&&x.to!=="graveyard"||x.type==="moveCards"&&!zoneSet.has(x.to))i("UNSUPPORTED_ZONE",p,"Destino de coste no implementado.");
 if(x.type==="discardCards"&&(x.random===true||x.count!==1))i("UNSUPPORTED_SELECTION",p,"Solo se admite descartar una carta elegida.");
 if(x.type==="choice"){if(!Array.isArray(x.options)||!x.options.length)i("INVALID_COST",p,"Opciones ausentes.");else for(let n=0;n<x.options.length;n++){
  const v=x.options[n]; exact(v,["id","costs"],p+"/options/"+n,i);
  if(!Array.isArray(v?.costs)||!v.costs.length)i("INVALID_COST",p+"/options/"+n,"Rama de coste vacía."); else v.costs.forEach((z:J,k:number)=>cost(z,p+"/options/"+n+"/costs/"+k,i));
 }}
}
// Dedicated replacement and paid-play paths validate their own nested nodes.
const unresolvedEffects=new Set(["transformCard","preventCombatDamage","reduceCombatDamageToZero","delayedTrigger","preventEvent","swapStat","redirectEffect"]);
function effect(x:J,p:string,i:Inspect, continuous=false, reviewedHandLook=false, reviewedPaidPlay=false,entryGold=false){
 if(!O(x)){i("INVALID_EFFECT",p,"Efecto inválido.");return;}
 const fields:Record<string,string[]>={lookTopDeck:["player","count","fromPosition","revealToAll","distribution"],generateGold:["amount","temporary","restriction","expiresAt"],grantKeyword:["target","keyword","duration"],noop:[],draw:["player","count"],move:["target","to","position","isDestroy","revealBeforeShuffle","shortfall","bindCountAs"],
  search:["query","destination","min","max","optional","shuffle"],choice:["options","optional","chooser"],sequence:["steps"],weaponPlayDiscount:["amount","query"],searchDeckTop:["query"],searchDeckEquip:["query"],searchWeaponToHand:["query"],revealHand:["player","then"],if:["condition","then","else"],gainLinkedControl:["target","binding","destination"],
  restoreLinkedControl:["binding","destination"],annulAbility:["target","includeCopies","duration"],annulPendingAction:["target"],
  applyPlayerRestriction:["player","restriction","duration"],playCard:["target","destination","payCost","modifications"],discard:["player","count","random"],modifyStat:["target","stat","op","value","duration"],mill:["player","count","to"],
  addMarker:["target","marker","count","duration"],addPlayerMarker:["player","marker","count","duration"],attachCard:["target","host","to"],cancelCombatAction:["target"],
  clashTopDeck:["then","onWin","onLose","onTie"],clearStatModifiers:["target","stat"],copyAbility:["target","duration"],copyCard:["target","to","controller","duration"],
  damageToBanish:["player","duration"],drawFromBottom:["player","count"],drawUntilHandSize:["player","size","count"],forceBlock:["target","attacker"],
  forcePayAllGold:["player"],gainControl:["target","destination","duration"],grantToNextPlayed:["player","query","effect","duration"],
  mirrorCombatDamage:["player","duration"],modifyMillDamage:["player","op","value","duration"],
  nameValue:["domain","bindAs","then","excludeCardType"],transformCard:["target","changes","duration"],selectCards:["target","bindAs","then"],
  preventCombatDamage:["target","duration"],payCostOrFail:["player","cost","onFail"],reduceCombatDamageToZero:[],
  revealCards:["target","then"],delayedTrigger:["when","condition","effect","expires"],preventEvent:["event","target","duration"],
  swapStat:["target","statA","statB","duration"],redirectEffect:["target","newTarget"]};
 if(unresolvedEffects.has(x.type))i("UNSUPPORTED_EFFECT",p,"Sin ejecutor de efecto directo: "+x.type);
 const f=fields[x.type];if(!f){i("UNSUPPORTED_EFFECT",p,"Operación no implementada: "+x.type,"Implementar un ejecutor de esta forma, después probar desde acciones legales.");return;}
 exact(x,["type",...f],p,i);
 if(x.type==="search"){
  query(x.query,p+"/query",i);
  if(continuous||x.query?.controller!=="self"||x.query?.zones?.length!==1||x.query.zones[0]!=="deck"||x.destination!=="hand"||x.min!==0||x.max!==1||x.optional!==true||x.shuffle!==true)
   i("UNSUPPORTED_SELECTION",p,"Solo buscar hasta una carta del Castillo propio a mano y barajar.");
 }
 if(x.type==="nameValue"){
  const child=x.then;
  const ref=child?.type==="if"?child.condition?.query?.nameEquals:child?.type==="revealHand"?child.then?.target?.query?.nameEquals:null;
  if(continuous||x.domain!=="cardName"||typeof x.bindAs!=="string"||!x.bindAs||ref?.ref!==x.bindAs||
     (x.excludeCardType!==undefined&&x.excludeCardType!=="Oro"))
   i("UNSUPPORTED_NAMING",p,"Dominio o referencia sin contrato para nombrar.");
  else effect(child,p+"/then",i);
 }
 if(x.type==="lookTopDeck"){
  if(continuous||!Number.isSafeInteger(x.count)||x.count<1||x.count>4||x.fromPosition!=="top"||x.revealToAll===true||x.revealToAll!==undefined&&x.revealToAll!==false)
   i("UNSUPPORTED_TOP_LOOK",p,"Solo mirar privadamente hasta cuatro cartas superiores.");
  if(x.player!==undefined&&!["self","opponent"].includes(x.player))i("UNSUPPORTED_TOP_PLAYER",p,"Jugador del Castillo no implementado.");
  if(x.distribution!==undefined&&(!exact(x.distribution,["mode","putAt","pickCount","restTo","pickedTo","shuffleRest","filter"],p+"/distribution",i)||x.distribution.mode!=="reorder"||x.distribution.putAt!=="top"))
   i("UNSUPPORTED_TOP_DISTRIBUTION",p,"Solo reordenar explícitamente arriba; mirar por defecto no mueve cartas.");
  if(x.distribution?.filter)query(x.distribution.filter,p+"/distribution/filter",i);
 }
 if(x.target!==undefined&&x.type!=="annulPendingAction")selector(x.target,p+"/target",i,publicTwoCardShuffle(x));
 if(x.type==="weaponPlayDiscount"){
  query(x.query,p+"/query",i);
  const q=x.query;
  if(!continuous||x.amount!==1||!O(q)||Object.keys(q).length!==4||q.cardType!=="Aliado"||
   q.race!=="Caballero"||q.controller!=="self"||A(q.zones).join(",")!=="attack,defense")
   i("UNSUPPORTED_COST_AURA",p,"Solo se admite el descuento confirmado sobre portadores Caballero propios.");
 }
 if(x.type==="revealHand"){
  const z=x.then,q=z?.target?.query;
  const t=z?.target;
  const handMove=z?.type==="move"&&O(q)&&q.controller==="opponent"&&A(q.zones).join(",")==="hand"&&
   Object.keys(q).every(k=>["controller","zones","cardType","nameEquals"].includes(k)&& (k!=="nameEquals"||typeof q.nameEquals==="string"||typeof q.nameEquals?.ref==="string"))&&
   Object.keys(z).every(k=>["type","target","to","position"].includes(k));
  const one=t?.mode==="choose"&&t.chooser==="self"&&t.min===1&&t.max===1&&!t.optional;
  const shuffle=handMove&&one&&z.to==="deck"&&z.position==="shuffle"&&q.cardType==="Aliado";
  const discard=handMove&&(one||t.mode==="all")&&z.to==="graveyard"&&z.position===undefined;
  if(continuous||x.player!=="opponent"||(z!==undefined&&!shuffle&&!discard))
   i("UNSUPPORTED_HAND_LOOK",p,"Vista de mano o destino sin contrato.");
  if(z!==undefined)effect(z,p+"/then",i);
 }
 if(x.type==="selectCards"&&x.then!==undefined)effect(x.then,p+"/then",i,continuous,reviewedHandLook,reviewedPaidPlay);
 if(x.type==="revealCards"&&x.then!==undefined)effect(x.then,p+"/then",i,continuous,reviewedHandLook,reviewedPaidPlay);
 if(x.type==="clashTopDeck")for(const key of ["onWin","onLose","onTie","then"]){
  if(x[key]!==undefined)effect(x[key],p+"/"+key,i,continuous,reviewedHandLook,reviewedPaidPlay);
 }
 if(x.type==="payCostOrFail"){
  if(x.cost!==undefined)cost(x.cost,p+"/cost",i);
  if(x.onFail!==undefined)effect(x.onFail,p+"/onFail",i,continuous,reviewedHandLook,reviewedPaidPlay);
 }
 if(x.type==="grantToNextPlayed"&&x.effect!==undefined)effect(x.effect,p+"/effect",i,continuous,reviewedHandLook,reviewedPaidPlay);
 if(x.type==="searchDeckEquip"){
  query(x.query,p+"/query",i);
  const q=x.query;
  if(continuous||!O(q)||q.zones?.length!==1||q.zones?.[0]!=="deck"||q.controller!=="self"||
     q.cardType!=="Arma"||q.cost?.op!=="<="||q.cost?.value!==2||Object.keys(q).length!==4)
   i("UNSUPPORTED_SEARCH",p,"Solo se admite el perfil revisado de búsqueda de Arma de coste hasta dos.");
 }
 if(x.type==="searchDeckTop"){
  query(x.query,p+"/query",i);
  const q=x.query;
  if(continuous||!O(q)||q.zones?.length!==1||q.zones?.[0]!=="deck"||q.controller!=="self"||
     q.cardType!=="Aliado"||q.race!=="Caballero"||Object.keys(q).length!==4)
   i("UNSUPPORTED_SEARCH",p,"Solo se admite buscar un Caballero propio y ponerlo arriba tras barajar.");
 }
 if(x.shortfall!==undefined&&(!publicTwoCardShuffle(x)||x.shortfall!=="allAvailable"))
  i("UNSUPPORTED_SHORTFALL",p+"/shortfall","Solo se admite barajar las disponibles en una selección revisada de dos del Cementerio.");
 if(x.revealBeforeShuffle!==undefined&&!publicTwoCardShuffle(x))i("UNSUPPORTED_REVEAL",p+"/revealBeforeShuffle","Solo dos objetivos propios del Cementerio, elegidos y mostrados antes de barajar.");
 if(["move","playCard","gainLinkedControl","restoreLinkedControl","annulAbility","annulPendingAction","modifyStat"].includes(x.type)
 &&x.type!=="restoreLinkedControl"&&x.target===undefined)i("INVALID_EFFECT",p+"/target","Falta objetivo.");
 if(x.type==="generateGold"){
  if(continuous||!num(x.amount)||x.amount<1||x.temporary!==true||!TEMP_ENDS.has(x.expiresAt))
   i("UNSUPPORTED_GOLD_GENERATION",p,"Se requiere cantidad fija positiva, generación temporal, vencimiento confirmado y una resolución no continua.");
  if(x.restriction!==undefined){
   if(exact(x.restriction,["usage","cardQuery"],p+"/restriction",i)){
    if(!["play","activate","both"].includes(x.restriction.usage))i("UNSUPPORTED_GOLD_USAGE",p+"/restriction/usage","Falta el tipo de uso del recurso.");
    if(exact(x.restriction.cardQuery,["cardType","race","races","cost"],p+"/restriction/cardQuery",i))
     query(x.restriction.cardQuery,p+"/restriction/cardQuery",i);
   }
  }
 }
 if(x.type==="grantKeyword"){
  if(x.target===undefined)i("INVALID_EFFECT",p+"/target","Falta objetivo.");
  if(!exact(x.keyword,["type"],p+"/keyword",i)||!GRANTABLE.has(x.keyword?.type))
   i("UNSUPPORTED_KEYWORD_GRANT",p+"/keyword","No se ejecuta sin semántica implementada para esta palabra clave.");
  if(continuous){
   if(!isContinuousGrant(x)||!(x.target?.mode==="all"||x.target?.mode==="ref"&&x.target.ref?.type==="self")||x.target?.query?.notKeyword!==undefined)
    i("UNSUPPORTED_GRANT_SCOPE",p,"Un aura de palabra clave necesita un conjunto dinámico sin dependencia recursiva de otras palabras clave.");
  }else if(!TEMP_ENDS.has(x.duration))i("UNSUPPORTED_DURATION",p+"/duration","Caducidad de palabra clave no implementada.");
 }
 if(x.type==="move"&&(!zoneSet.has(x.to)||x.to==="field"||x.position!==undefined&&!["top","bottom","shuffle"].includes(x.position)))i("UNSUPPORTED_DESTINATION",p,"Destino/posición no implementados.");
 if(x.type==="move"&&x.bindCountAs!==undefined&&(!/^[A-Za-z][A-Za-z0-9]*$/.test(x.bindCountAs)||x.isDestroy===true))
  i("UNSUPPORTED_COUNT_BINDING",p+"/bindCountAs","Solo se puede vincular el conteo de movimientos ordinarios con un nombre simple.");
 if(["gainLinkedControl","restoreLinkedControl"].includes(x.type)&&(!x.binding||x.destination!=="defense"))i("UNSUPPORTED_BINDING",p,"Solo vínculo explícito y Defensa.");
 if(x.type==="annulPendingAction"&&x.target!=="triggeringCard")i("UNSUPPORTED_REFERENCE",p,"Solo puede anularse la jugada vinculada.");
 if(x.type==="annulAbility"&&(!["startOfFinalPhase","endOfTurn","permanent"].includes(x.duration)||continuous||
    x.includeCopies!==undefined&&typeof x.includeCopies!=="boolean"))i("UNSUPPORTED_DURATION",p,"Duración de silencio no implementada.");
 if(x.type==="applyPlayerRestriction"&&!(continuous&&fieldRestriction(x))&&(x.player!=="allPlayers"||!["cannotShuffleFromGraveyard","skipPhase"].includes(x.restriction?.type)||Object.keys(x.restriction??{}).length!==1||x.duration!=="whileSourceInPlay"))i("UNSUPPORTED_RESTRICTION",p,"Restricción no implementada.");
 if(x.type==="playCard"){
  if(!["defense","goldReserve","support"].includes(x.destination)||x.payCost!==false&&!reviewedPaidPlay)
   i("UNSUPPORTED_PLAY",p,"Solo colocación confirmada o el enlace pagado revisado de Cruz Templaria.");
  if(x.modifications!==undefined&&(!reviewedPaidPlay||!validDelayedBanish(x.modifications)))i("UNSUPPORTED_PLAY_MODIFICATION",p+"/modifications","Modificación temporal de jugada no revisada.");
 }
 if(x.type==="draw"&&(!["self","opponent"].includes(x.player)||!(num(x.count)||O(x.count)&&x.count.type==="ref"&&typeof x.count.key==="string"&&/^[A-Za-z][A-Za-z0-9]*$/.test(x.count.key))))i("UNSUPPORTED_DRAW",p,"Robo con cantidad fija o referencia de conteo no implementado.");
 if(x.type==="modifyStat"){
  if(!continuous&&(sampledStrength(x)||permanentStrength(x))){
   if(x.value?.type==="count")query(x.value.query,p+"/value/query",i);
  }else if(!(x.stat==="strength"&&["add","set"].includes(x.op)&&Number.isSafeInteger(x.value)&&(x.op!=="set"||x.value>=0)&&TEMP_ENDS.has(x.duration)))
   i("UNSUPPORTED_MODIFIER",p,"Modificador sin contrato para su valor, operación, alcance o duración.");
 }
 if(countMill(x))query(x.count.query,p+"/count/query",i);
 if(x.type==="mill"&&(!["self","opponent","allPlayers"].includes(x.player)||!(num(x.count)&&x.count>0||sourceMill(x)||countMill(x))||x.to!==undefined&&!["graveyard","banish"].includes(x.to)))i("UNSUPPORTED_MILL",p,"Bote requiere cantidad positiva, conteo por zona o fuerza de la fuente, jugador y destino.");
 if(x.type==="discard"&&(!["self","opponent"].includes(x.player)||!Number.isSafeInteger(x.count)||x.count<1||x.random!==undefined&&typeof x.random!=="boolean"))i("UNSUPPORTED_DISCARD",p,"Descarte no implementado.");
 if(x.type==="if"){cond(x.condition,p+"/condition",i); effect(x.then,p+"/then",i);if(x.else!==undefined)effect(x.else,p+"/else",i);}
 if(x.type==="sequence"){if(!Array.isArray(x.steps))i("INVALID_EFFECT",p,"steps no es arreglo.");else x.steps.forEach((z:J,n:number)=>effect(z,p+"/steps/"+n,i,false,false,false,entryGold));}
 if(x.type==="choice"){if(x.chooser!=="self"||!Array.isArray(x.options)||!x.options.length)i("UNSUPPORTED_CHOICE",p,"Elección no implementada.");else x.options.forEach((z:J,n:number)=>{
  exact(z,["id","effect","condition","costs"],p+"/options/"+n,i); if(z?.condition)cond(z.condition,p+"/options/"+n+"/condition",i);
  const physical=entryGold&&z?.costs?.[0]?.type==="paySelfGold"&&(
   z.costs.length===1&&z.effect?.type==="draw"||
   z.costs.length===2&&z.costs[1]?.type==="payGold"&&z.costs[1].amount===1&&z.effect?.type==="sequence"&&
   A(z.effect.steps).map(step=>step.type).join(",")==="draw,discard");
  if(z?.costs)A(z.costs).forEach((cs:J,k:number)=>cost(cs,p+"/options/"+n+"/costs/"+k,i,false,physical));
  effect(z?.effect,p+"/options/"+n+"/effect",i);
 });}
}
function validateCountBindings(node:J,path:string,issue:Inspect,available=new Set<string>()):Set<string>{
 if(!O(node))return available;
 if(node.type==="sequence"){
  for(const [index,step]of A(node.steps).entries())validateCountBindings(step,path+"/steps/"+index,issue,available);
  return available;
 }
 if(node.type==="move"){
  if(node.bindCountAs!==undefined&&typeof node.bindCountAs==="string"&&/^[A-Za-z][A-Za-z0-9]*$/.test(node.bindCountAs)&&node.isDestroy!==true)
   available.add(node.bindCountAs);
  return available;
 }
 if(node.type==="draw"&&O(node.count)&&node.count.type==="ref"){
  exact(node.count,["type","key"],path+"/count",issue);
  if(typeof node.count.key!=="string"||!available.has(node.count.key))issue("UNBOUND_COUNT_REFERENCE",path+"/count","La referencia debe seguir a una operación que vincule ese conteo.");
  return available;
 }
 if(node.type==="if"){
  const left=validateCountBindings(node.then,path+"/then",issue,new Set(available));
  const right=node.else===undefined?new Set(available):validateCountBindings(node.else,path+"/else",issue,new Set(available));
  for(const key of [...left])if(!right.has(key))left.delete(key);
  available.clear();for(const key of left)available.add(key);
  return available;
 }
 if(node.type==="choice"){
  const branches=A(node.options).map((option,index)=>validateCountBindings(option?.effect,path+"/options/"+index+"/effect",issue,new Set(available)));
  if(node.optional===true)branches.push(new Set(available));
  const common=branches.length?branches[0]:new Set(available);
  for(const key of [...common])if(branches.some(branch=>!branch.has(key)))common.delete(key);
  available.clear();for(const key of common)available.add(key);
  return available;
 }
 return available;
}
const validDelayedBanish=(m:J)=>JSON.stringify(m)==JSON.stringify({delayedEffect:{type:"delayedTrigger",when:"onPhaseStart",condition:{type:"currentPhase",phases:["Final"]},effect:{type:"move",target:{mode:"ref",ref:{type:"self"}},to:"banish"},expires:"endOfTurn"}});
const reviewedCruzPlay=(c:Definition,a:Ability)=>reviewedCruzTemplaria(c)&&a.id==="card_25_ab_0"&&a.kind==="activated"&&
 a.effect?.type==="playCard"&&a.effect.destination==="defense"&&a.effect.payCost===true&&validDelayedBanish(a.effect.modifications)&&
 JSON.stringify(a.effect.target)===JSON.stringify({mode:"choose",chooser:"self",query:{cardType:"Aliado",zones:["deck"],controller:"self"},min:0,max:1,optional:true})&&
 A(a.costs).length===1&&a.costs[0].type==="banishCard"&&a.costs[0].target?.mode==="ref"&&a.costs[0].target.ref?.type==="self"&&
 a.onlyOwnTurn===true&&A(a.allowedPhases).join(",")==="Vigilia"&&A(a.activeZones).join(",")==="goldReserve,paidGold";
// First verified real-weapon dependency for the Gaheris FAQ scenarios. The
// laboratory must opt in; neither the strict loader nor regular rooms change.
const equipmentProfile=(c:Definition)=>c.identity.cardType==="Arma"&&((([19,7458].includes(c.id))&&c.identity.name==="Espada Larga")||(c.id===18&&c.identity.name==="Bec de Corbin"));
export function compileCatalog(catalog:Catalog, selection?:{mode:"laboratory";cards:number[]; postEntryCapeDemo?:boolean; weaponEquipmentDemo?:boolean}){
 const issues:Issue[]=[];const defs=new Map<number,Definition>();
 const ids=selection?new Set(selection.cards):null;
 if(selection&&(!ids?.size||selection.mode!=="laboratory"))throw Error("El laboratorio exige IDs explícitos.");
 const check=(card:Definition,id:string|null):Inspect=>(code,path,detail,whatToDo="Implementar o precisar la regla antes de cargar esta carta.")=>
   {issues.push({cardId:card.id,abilityId:id,path,code,detail,whatToDo});};
 for(const c of catalog.cards){
  if(ids&&!ids.has(c.id))continue;
  defs.set(c.id,c);
  const root=check(c,null);
  const cape=!!selection?.postEntryCapeDemo&&capeProfile(c);
  const arturoDependency=ids?.has(17)&&arturoVsKilgharrah(c);
  for(const x of c.rules.blockingCodes)if(!(cape&&x==="CAPA_TIMING_REVIEW"))
    root(x,"/rules/blockingCodes","Discrepancia del catálogo pendiente.");
  if(c.rules.abilityState==="unmapped_text")root("UNMAPPED_TEXT","/rules","Texto sin reglas ejecutables.");
  const reviewedWindow=!!ids?.has(c.id)&&reviewedPlayPhase(c);
  exact(c.rules.playRules,["uniqueInPlay","isBaseGold","responseToEvents","playCondition","allowedPhases","afterResolutionTo","playableFrom","onlyPlayableFromHand","equipTarget"],"/rules/playRules",root);
  if(c.rules.playRules.playCondition?.type==="hasSameRaceAllies"){
   cond(c.rules.playRules.playCondition,"/rules/playRules/playCondition",root);
   if(!selection)root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/playRules/playCondition","La condición de raza requiere revisión PvP.");
  }
  if(reviewedWindow&&(!Array.isArray(c.rules.playRules.allowedPhases)||c.rules.playRules.allowedPhases.join(",")!=="Vigilia"))root("UNSUPPORTED_PLAY_WINDOW","/rules/playRules/allowedPhases","Solo se admiten impresiones exactas con ventana Vigilia revisada.");
  if(c.id===36)root("UNVERIFIED_SEARCH_OPTIONALITY","/rules/playRules/allowedPhases","La búsqueda impresa de #36 es imperativa, pero su selector migrado es opcional; requiere resolver la regla antes de habilitarla.");
  if(reviewedMagmaDestroy(c)&&!ids?.has(c.id))root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/abilities","Dragón de Magma está habilitado en Lab tras revisar el enlace exacto; su perfil PvP sigue pendiente de certificación completa.");
  if(arcasVirtualGoldIds.has(c.id)&&c.rules.abilities.some(a=>reviewedVirtualGold(c,a.id))&&!ids?.has(c.id))root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/abilities","Arcas del Imperio está habilitada en Lab tras revisar su Oro virtual; el perfil PvP sigue pendiente de certificación completa.");
  if(!selection&&c.rules.abilities.some(a=>hasCountBinding(a.program?.effectTree?.effect??a.effect??a.effects)))root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/abilities","bindCountAs está implementado para Lab; el perfil PvP de esta impresión requiere certificación independiente.");
  if(!selection&&c.rules.abilities.some(a=>hasMultiSelector(a.program?.effectTree?.effect??a.effect??a.effects)))root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/abilities","La selección múltiple está implementada para Lab; el perfil PvP de esta impresión requiere certificación independiente.");
  if(!["Aliado","Oro","Totem","Talisman","Arma"].includes(c.identity.cardType)&&!(selection?.weaponEquipmentDemo===true&&equipmentProfile(c)))root("UNSUPPORTED_CARD_TYPE","/identity/cardType","Tipo o equipamiento no implementado.");
  for(const k of c.rules.keywords)if(!reviewedBlockerFilter(c,k)&&(!INTRINSIC_KEYWORDS.has(k.type)||Object.keys(k).length!==1))root("UNSUPPORTED_KEYWORD","/rules/keywords","Palabra clave no implementada: "+k.type);
  const aa=abilities(c);
  if(!selection&&aa.some(a=>nodes(a).some(e=>contains(e,"nameValue"))||a.event==="onDealCombatDamageToDeck"||nodes(a).some(e=>contains(e,"revealHand")&&e.then?.position!=="shuffle"||contains(e,"discard")&&(e.player!=="self"||e.count!==1||e.random))))
   root("LAB_ONLY_NOT_PVP_REVIEWED","/rules/abilities","Interacción pendiente de revisión PvP.");
  if(arturoDependency)continue; // This exact program is handled only by the reviewed FAQ response below.
   // Generic keyword rules (cannotAttack, cannotBlock, grantKeyword) enabled.
   if(c.identity.cardType==="Talisman"&&!aa.some(a=>a.kind==="resolution"))root("MISSING_RESOLUTION","/rules/abilities","Talismán sin resolución.");
  if(!cape&&aa.filter(a=>a.kind==="resolution").length>1&&!(selection&&cemeterySpellRoute(c,aa)))root("MULTIPLE_RESOLUTIONS","/rules/abilities","Falta la selección de resolución.");
  for(const a of aa){
   const i=check(c,a.id);const p="/rules/abilities/"+a.id;
   if(nodes(a).some(x=>contains(x,"lookTopDeck"))&&(!selection||!reviewedTop(c)))
    i("TOP_LOOK_TEXT_REVIEW_REQUIRED",p,"Mirar/reordenar solo en laboratorio con impresión completa revisada.");
   if(nodes(a).some(x=>x?.shortfall==="allAvailable")&&!(c.id===13&&a.kind==="triggered"&&a.event==="onEnterPlay"&&a.optional===true)&&!milanoLockedPair(c,a))
    i("SHUFFLE_SHORTFALL_REVIEW_REQUIRED",p,"El caso de cantidad insuficiente debe revisarse por impresión.");
   const reviewedHandLook=c.id===10&&a.kind==="activated"&&a.effect?.type==="revealHand"&&A(a.costs).length===1&&
    a.costs[0]?.type==="destroyCard"&&a.costs[0]?.target?.mode==="ref"&&a.costs[0]?.target?.ref?.type==="self";
   if(nodes(a).some(x=>contains(x,"weaponPlayDiscount"))&&!(selection?.weaponEquipmentDemo===true&&c.id===5&&
     a.kind==="continuous"&&A(a.activeZones).join(",")==="field"&&nodes(a).length===1&&nodes(a)[0].type==="weaponPlayDiscount"&&!a.condition))
    i("WEAPON_COST_REVIEW_REQUIRED",p,"El descuento a Armas solo se habilita en el laboratorio revisado.");
   if(nodes(a).some(x=>contains(x,"searchWeaponToHand"))&&!(c.id===18&&a.id==="card_18_ab_0"&&a.kind==="triggered"&&a.event==="onEnterPlay"&&a.effect?.optional===true&&a.effect?.type==="choice"&&A(a.effect.options).length===2&&a.effect.options.every((o:J,n:number)=>o.effect?.type==="searchWeaponToHand"&&o.effect.query?.cardType==="Arma"&&o.effect.query.controller==="self"&&A(o.effect.query.zones).join(",")===(n===0?"deck":"graveyard"))))
    i("WEAPON_SEARCH_REVIEW_REQUIRED",p,"La búsqueda de Arma en dos zonas solo se admite en la impresión revisada.");
   if(nodes(a).some(x=>contains(x,"searchDeckEquip"))&&!(selection?.weaponEquipmentDemo===true&&c.id===8&&
     a.kind==="triggered"&&a.event==="onEnterPlay"&&a.optional===true&&a.effect?.type==="searchDeckEquip"&&!A(a.costs).length&&!A(a.effects).length))
    i("WEAPON_SEARCH_REVIEW_REQUIRED",p,"La interacción de equipamiento y prioridad se habilita solo en el laboratorio revisado.");
   if(a.kind==="continuous"&&nodes(a).some(isContinuousGrant)){
    if(!Array.isArray(a.activeZones)||!a.activeZones.length)i("UNSUPPORTED_GRANT_SCOPE",p+"/activeZones","El aura necesita una zona fuente explícita.");
    const safeGuard=(v:J):boolean=>!v||(
     ["and","or"].includes(v.type)?Array.isArray(v.conditions)&&v.conditions.every(safeGuard):
     v.type==="not"?safeGuard(v.condition):
     v.type==="cardInZone"||v.type==="isPlayerTurn"||v.type==="isSourceController"||
     (["countCards","cardMatches"].includes(v.type)&&v.query?.notKeyword===undefined));
    if(!safeGuard(a.condition))i("UNSUPPORTED_GRANT_SCOPE",p+"/condition","La condición del aura puede tener dependencias no implementadas.");
   }
   const aura= a.kind==="continuous"&&A(a.effects).length>0&&A(a.effects).every(x=>x.type==="modifyStat");
   if(aura){for(const x of strengthAuraIssues(auraProgram(a)))i("UNSUPPORTED_AURA",p+x.path,x.reason);continue;}
   if(nodes(a).some(z=>contains(z,"generateGold"))&&!(a.goldProfile==="reviewed_virtual_gold"&&reviewedVirtualGold(c,a.id)))
    i("VIRTUAL_GOLD_TEXT_REVIEW_REQUIRED",p,"La ventana, el destinatario o la duración de esta impresión no tienen revisión aprobada.");
   exact(a,["id","kind","activeZones","event","eventFilter","playStage","goldProfile","selectEffectTargetBeforeCost","allowedPhases","onlyOwnTurn","condition","limit","effect","effects","costs","optional","canonicalDecision","canonicalWindows","opponentCanCounter","evidence","replacesEvent","replacementEffect"],p,i);
   if(a.kind==="replacement"){
    if(a.replacesEvent!=="onDestroyed"||a.optional!==true||a.replacementEffect?.type!=="preventEvent"||a.replacementEffect?.target!=="triggeringEvent")
     i("UNSUPPORTED_REPLACEMENT",p,"Solo se admite prevenir destrucción mediante decisión opcional.");
    else {
     exact(a.replacementEffect,["type","target"],p+"/replacementEffect",i);
     const filter=a.eventFilter?.cardQuery;
     if(!O(filter)||filter.controller!=="self")
      i("REPLACEMENT_SCOPE_NOT_CONFIRMED",p+"/eventFilter","La prevención de laboratorio requiere objetivos del propio controlador.");
     else query(Object.fromEntries(Object.entries(filter).filter(([k])=>k!=="isOther")),p+"/eventFilter/cardQuery",i);
     if(filter?.isOther!==undefined&&typeof filter.isOther!=="boolean")i("UNSUPPORTED_VALUE",p+"/eventFilter/cardQuery/isOther","isOther requiere booleano.");
     if(!Array.isArray(a.costs)||!a.costs.length||!Array.isArray(a.activeZones)||!a.activeZones.length)
      i("INCOMPLETE_REPLACEMENT",p,"Previsión de coste y zona incompleta.");
     else a.costs.forEach((z:J,n:number)=>cost(z,p+"/costs/"+n,i));
     if(a.condition)cond(a.condition,p+"/condition",i);
    }
    continue;
   }
   if(!["activated","triggered","resolution","continuous"].includes(a.kind))i("UNSUPPORTED_ABILITY_KIND",p,"Tipo de habilidad sin ejecutor.");
   if(a.kind==="triggered"&&!["onEnterPlay","onLeavePlay","onCardPlayed","onPhaseStart","onDeclareAttack","onDeclareBlock","onDealCombatDamageToDeck","onCardEnteredPlay","onBeingBlocked","onDamageAssignment","onCardLeftPlay","onBeforeLeavePlay","onBeforeTargeted","onMoveToAttack","onDiscardSelf","onAbilityActivated","onBeforeDestroyed","onDestroyedByCombat","onCardDiscarded","onGoldPaid","onMoved","onCardsMilled"].includes(a.event))i("UNSUPPORTED_EVENT",p,"Evento no implementado: "+a.event);
   if(a.kind==="triggered"&&a.event==="onCardPlayed"&&a.effect?.type!=="annulPendingAction"&&!(
    c.id===2259&&N(c.printed.rulesText??"")==="cuando juegues un aliado puedes robar una carta"&&a.playStage==="played_trigger"&&a.eventFilter?.triggeringPlayer==="self"&&a.eventFilter?.cardQuery?.cardType==="Aliado"
    &&a.effect?.type==="draw"&&a.effect.player==="self"&&a.effect.count===1&&a.canonicalDecision==="optional_supported_by_card_text"&&!A(a.costs).length))
    i("UNSUPPORTED_RESPONSE",p,"Solo se admite el disparo al jugar de Esna revisado y anulaciones vinculadas.");
   if(a.selectEffectTargetBeforeCost&&!milanoLockedPair(c,a)&&!(c.id===2439&&a.kind==="activated"&&a.effect?.type==="move"&&a.effect.to==="deck"
    &&a.effect.position==="shuffle"&&a.effect.target?.mode==="choose"&&A(a.costs).length===1&&a.costs[0]?.type==="banishCard"))
    i("UNSUPPORTED_LOCKED_TARGET_ORDER",p,"Solo se admite el patrón de objetivo previo al coste revisado para Aqueloo.");

   if(a.kind==="triggered"&&a.event==="onPhaseStart"&&a.eventFilter?.phase!=="Agrupacion"){
    const guards=a.condition?.type==="and"?A(a.condition.conditions):[a.condition];
    const final=a.eventFilter?.phase==="Final"||(!a.eventFilter&&guards.some(g=>g?.type==="currentPhase"&&A(g.phases).join(",")==="Final"));
    const marker=guards.find(g=>g?.type==="cardMatches"&&g.card?.type==="self")?.query?.hasMarker;
    const linked=marker&&aa.some(t=>t.kind==="triggered"&&["onDeclareAttack","onDeclareBlock"].includes(t.event)&&
     t.effect?.type==="addMarker"&&t.effect.marker===marker&&t.effect.duration==="endOfTurn"&&t.effect.target?.ref?.type==="self");
    const phaseDraw=final&&a.eventFilter?.phase==="Final"&&a.effect?.type==="draw"&&a.effect.player==="self"&&
     guards.some(g=>g?.type==="isPlayerTurn"&&g.player==="self")&&!A(a.costs).length;
    if(!phaseDraw&&(!final||!linked||a.effect?.type!=="move"||!a.effect.isDestroy))
     i("UNSUPPORTED_PHASE_TRIGGER",p,"Falta contrato de fase, condición y efecto.");
    else if(!selection)i("LAB_ONLY_NOT_PVP_REVIEWED",p,"Disparo de Final pendiente de revisión PvP.");
   }
   if(a.kind==="activated"&&(!A(a.allowedPhases).length||A(a.allowedPhases).some(x=>!["Vigilia","GuerraDeTalismanes","Final","Ataque","Bloqueo"].includes(x))))i("UNSUPPORTED_ACTIVATION_WINDOW",p,"Ventana activada no implementada.");
   if(a.kind==="activated"&&A(a.canonicalWindows).some(w=>w.stepId!==null&&!(
    w.ruleEvidence?.length===2&&(w.phaseId==="VIGIL"&&w.stepId==="MAIN"||w.phaseId==="TALISMAN_WAR"&&w.stepId==="ACTION_PRIORITY")
    &&["acting_player","controller","either"].includes(w.turnScope))))
    i("UNSUPPORTED_PHASE_BOUNDARY",p,"Paso de activación sin respaldo o sin ejecutor.");

   if(a.activeZones&&A(a.activeZones).some(z=>!zoneSet.has(z)))i("UNSUPPORTED_ZONE",p,"Zona de activación no implementada.");
   if(a.condition)cond(a.condition,p+"/condition",i);
   if(a.eventFilter){
    if(exact(a.eventFilter,["cardQuery","triggeringPlayer","phase"],p+"/eventFilter",i)&&a.eventFilter.cardQuery)query(a.eventFilter.cardQuery,p+"/eventFilter/cardQuery",i);
    const enteredSelf=selection&&a.event==="onCardEnteredPlay"&&a.eventFilter.triggeringPlayer==="self"&&!A(a.costs).length;
    if(a.eventFilter.triggeringPlayer!==undefined&&a.eventFilter.triggeringPlayer!=="opponent"&&!enteredSelf&&!(c.id===2259&&a.playStage==="played_trigger"&&a.eventFilter.triggeringPlayer==="self"))
     i("UNSUPPORTED_PLAYER_FILTER",p+"/eventFilter","Filtro del jugador del evento no implementado.");
   }
   const cemeteryPair=!!selection&&reviewedKilgharrah(c)&&a.id==="kilgharrah_draw"&&a.kind==="activated"&&A(a.costs).length===1&&
    a.effect?.type==="draw"&&a.effect.player==="self"&&a.effect.count===2;
   const reviewedPaidPlay=!!selection&&reviewedCruzPlay(c,a);
   const entryGold=!!selection&&c.identity.cardType==="Oro"&&a.kind==="triggered"&&a.event==="onEnterPlay"&&A(a.activeZones).join(",")==="goldReserve";
   const selfGold=!!selection&&c.identity.cardType==="Oro"&&a.kind==="activated"&&
    A(a.activeZones).join(",")==="goldReserve"&&a.costs?.[0]?.type==="paySelfGold"&&
    (a.costs.length===1||a.costs.length===2&&(a.costs[1].type==="payGold"&&a.costs[1].amount===1||
     a.costs[1].type==="banishCard"&&a.costs[1].target?.query?.controller==="self"&&A(a.costs[1].target.query.zones).join(",")==="graveyard"))&&
    (a.effect?.type==="generateGold"?reviewedVirtualGold(c,a.id):["sequence","draw","mill","move","modifyStat","grantKeyword"].includes(a.effect?.type));

   for(const [n,x] of A(a.costs).entries())cost(x,p+"/costs/"+n,i,cemeteryPair,selfGold);
   if(!selection&&a.kind==="triggered"&&a.event==="onEnterPlay"&&A(a.costs).length&&a.canonicalDecision==="optional_supported_by_card_text"
      &&(a.effect?.type==="search"||a.effect?.type==="draw"||a.effect?.isDestroy===true))
    i("LAB_ONLY_NOT_PVP_REVIEWED",p,"Pago opcional de entrada pendiente de pruebas PvP.");
   if(a.kind==="triggered"&&A(a.costs).length&&a.optional!==true&&a.optional!==false&&!String(a.canonicalDecision).startsWith("optional"))i("UNVERIFIED_COST_DECISION",p,"La decisión de pagar un disparo no está explícita.");
   if(a.opponentCanCounter){exact(a.opponentCanCounter,["cost"],p+"/opponentCanCounter",i);cost(a.opponentCanCounter.cost,p+"/opponentCanCounter/cost",i);if(a.opponentCanCounter.cost?.type!=="payGold")i("UNSUPPORTED_COUNTER_COST",p,"Solo anulación por pago de Oro.");}
   if(a.limit){exact(a.limit,["maxPerTurn","scope"],p+"/limit",i);if(!(a.limit.scope==="perInstance"||a.limit.scope==="perName"&&a.kind==="activated"&&selfGold)||!num(a.limit.maxPerTurn))i("UNSUPPORTED_LIMIT",p+"/limit","Límite de activación sin contrato.");}
   if(!a.effect&&!A(a.effects).length)i("MISSING_EFFECT",p,"No hay efecto ejecutable.");
   if(a.effect){effect(a.effect,p+"/effect",i,a.kind==="continuous",reviewedHandLook,reviewedPaidPlay,entryGold);validateCountBindings(a.effect,p+"/effect",i);}
   for(const [n,x] of A(a.effects).entries()){effect(x,p+"/effects/"+n,i,a.kind==="continuous",false,reviewedPaidPlay);validateCountBindings(x,p+"/effects/"+n,i);}
   if(a.kind==="continuous"&&![...A(a.effects),...(a.effect?[a.effect]:[])].every(x=>x.type==="applyPlayerRestriction"||x.type==="weaponPlayDiscount"||isContinuousGrant(x)))
     i("UNSUPPORTED_CONTINUOUS",p,"La continua no tiene evaluador.");
  }
 }
 if(ids)for(const id of ids)if(!defs.has(id))issues.push({cardId:id,abilityId:null,path:"/cards",code:"UNKNOWN_CARD",detail:"ID fuera del catálogo",whatToDo:"Usar ID válido."});
 return {defs,issues,selection};
}

export type Instance={id:string;defId:number;owner:Player;controller:Player;zone:string;attachedTo?:string;silenced?:boolean;silencedUntilFinal?:boolean;ready?:boolean};
export type Action={type:string;card?:string;ability?:string;value?:string;target?:string};
type FrozenLinks=Record<string,{id:string;controller:Player}>;
type Trigger={ability:Ability;source:string;controller:Player;eventCard?:string;eventDest?:string;eventReason?:string;before?:Instance[];links?:FrozenLinks;sourceStrength?:number};
type Context={labStepwise?:boolean;forcedWeaponHost?:string;costUsage?:"play"|"activate";effectTarget?:string;actor:Player;source:string;eventCard?:string;eventDest?:string;eventReason?:string;before?:Instance[];ability?:string;links?:FrozenLinks;countBindings?:Record<string,number>;bindings?:Record<string,any>;vars?:Record<string,any>};
const resolvedCount=(value:J,context:Context):number=>typeof value==="number"?value:
 O(value)&&value.type==="ref"&&typeof value.key==="string"?context.countBindings?.[value.key]??0:0;
type ViewedDeck={owner:Player;cards:{position:number;defId:number;name:string;kind:string}[]};
type Pending={id:string; key:string; actor:Player; viewedDeck?:ViewedDeck; viewedHand?:{owner:Player;cards:{name:string;kind:string}[]}; options:{value:string; label:string; run:()=>void}[]};
type Task=()=>void;
type Event={type:string;[key:string]:unknown};
type VirtualGold={id:string;source:string;player:Player;amount:number;expiresAt:string;restriction?:{usage:string;cardQuery:J}};

export class Game {
 readonly def:Map<number,Definition>;
 readonly cards:Map<string,Instance>;
 readonly events:Event[]=[];
 readonly #labCape:boolean;
 readonly #labStepwise:boolean;
 readonly #labResponseFlow:boolean;
 readonly #labProtections=new Map<string,"pending"|"confirmed">();
 readonly #labHandTest:boolean;
 #turn:Player; #phase:string; #turnSeq=1; #rng:number;
 #vigilGoldOpen=true; #virtualGold:VirtualGold[]=[]; #lastPool=0;
 #enteredThisTurn=new Set<string>();
 #turnMarkers=new Map<string,Set<string>>();
 #cardMarkers=new Map<string,Record<string,number>>();
 #playerMarkers:Record<Player,Record<string,number>>={p1:{},p2:{}};
 #damageToBanish:Array<{player:string;duration?:string}>=[];
 #forcedBlocks:Array<{target:string;attacker?:string}>=[];
 #nextPlayedGrants:Array<{player:string;query?:J;effect?:J;duration?:string}>=[];
 #mirrorCombatDamage:Array<{player:string;duration?:string}>=[];
 #millDamageMods:Array<{player:string;op?:string;value?:number;duration?:string}>=[];
 #copiedAbilities:Array<{source:string;target:string;duration?:string}>=[];
 readonly #chooseRealGold:boolean;
 #pending:Pending|null=null; #jobs:Task[]=[]; #id=0; #used=new Map<string,number>(); #goldPlayed=new Set<Player>(); #delayedBanish=new Map<string,number>();
 #links=new Map<string,{id:string;controller:Player}>(); #buffs:{target:string;stat:"strength"|"cost";op:"add"|"set";amount:number;expiry:string;source?:string}[]=[]; #currentPlay:string|null=null; #cancelled=new Set<string>();
 #keywordGrants:{target:string;keyword:string;expiry:string}[]=[];
 #attackers:string[]=[]; #blocks=new Map<string,string>();
 #winner:Player|null=null; #warPriority:Player|null=null; #warPasses=0;
 readonly #namingCatalog:Definition[];
 constructor(catalog:Catalog, cfg:{laboratory?:{mode:"laboratory";cards:number[];postEntryCapeDemo?:boolean;weaponEquipmentDemo?:boolean;stepwiseMassDestruction?:boolean;stepwiseResponseFlow?:boolean;handStress?:boolean};instances:Instance[];turn?:Player;seed?:number;phase?:string;chooseRealGold?:boolean}){
  this.#namingCatalog=catalog.cards;
  this.#chooseRealGold=cfg.chooseRealGold===true;
  this.#labStepwise=cfg.laboratory?.stepwiseMassDestruction===true;
  this.#labResponseFlow=this.#labStepwise&&cfg.laboratory?.stepwiseResponseFlow===true;
  this.#labHandTest=cfg.laboratory?.handStress===true;
  const plan=compileCatalog(catalog,cfg.laboratory);
  if(plan.issues.length)throw Object.assign(Error("Carga estricta bloqueada: "+plan.issues.length+" incidencias."),{issues:plan.issues});
  this.def=plan.defs;
  if(cfg.laboratory)this.def.set(-1,SYNTH_GOLD);
  this.#labCape=!!cfg.laboratory?.postEntryCapeDemo;
  this.cards=new Map();
  for(const x of cfg.instances){
   if(this.cards.has(x.id)||!this.def.has(x.defId)||!zoneSet.has(x.zone)||["field","pending"].includes(x.zone)||
      !["p1","p2"].includes(x.owner)||!["p1","p2"].includes(x.controller))throw Error("Instancia inicial inválida: "+x.id);
   this.cards.set(x.id,{ready:field.has(x.zone),...x});
  }
  for(const c of this.cards.values()){
   if(c.attachedTo!==undefined){
    const host=this.cards.get(c.attachedTo);
    if(!equipmentProfile(this.d(c))||c.zone!=="support"||!host||!this.isWeaponHost(host,c.id))
     throw Error("Portador inicial no válido: "+c.id);
   }else if(equipmentProfile(this.d(c))&&field.has(c.zone))throw Error("Arma en juego sin portador: "+c.id);
  }
  for(const c of this.cards.values())if(field.has(c.zone)&&this.isUniqueConflict(c))
   throw Error("Estado inicial infringe Carta Única bajo el mismo controlador: "+c.id);
  this.#rng=(cfg.seed??1)>>>0;this.#turn=cfg.turn??"p1";this.#phase=cfg.phase??"VIGIL";if(this.#phase==="TALISMAN_WAR")this.#warPriority=opponent(this.#turn);
 }
 get state(){return {labProtections:Object.fromEntries(this.#labProtections),turn:this.#turn,phase:this.#phase,step:this.#phase==="VIGIL"?(this.#vigilGoldOpen?"OPENING_GOLD":"MAIN"):this.#phase==="TALISMAN_WAR"?"ACTION_PRIORITY":null,turnSeq:this.#turnSeq,winner:this.#winner,castleSize:{p1:this.inZone("deck","p1").length,p2:this.inZone("deck","p2").length},warPriority:this.#warPriority,
  virtualGold:this.#virtualGold.map(p=>({...p,restriction:p.restriction&&structuredClone(p.restriction)})),
  pending:this.#pending?{id:this.#pending.id,actor:this.#pending.actor,kind:this.#pending.key,viewedHand:this.#pending.viewedHand,viewedDeck:this.#pending.viewedDeck,options:this.#pending.options.map(({value,label})=>({value,label}))}:null,cards:[...this.cards.values()].map(x=>({...x}))};}
 publicState(p:Player){const s=this.state;return {...s,waitingOn:s.pending?.actor??null,pending:s.pending?.actor===p?s.pending:null,
  cards:s.cards.filter(c=>c.zone!=="deck"&&!(c.zone==="hand"&&c.owner!==p)),
  hidden:{ownDeck:this.inZone("deck",p).length,opponentDeck:this.inZone("deck",opponent(p)).length,opponentHand:this.inZone("hand",opponent(p)).length}};}
 private d(i:Instance){return this.def.get(i.defId)!;}
 private z(x:Instance,z:string){return z==="field"?field.has(x.zone):x.zone===z;}
 private inZone(z:string,p?:Player){return [...this.cards.values()].filter(c=>this.z(c,z)&&(!p||c.controller===p));}
 private defa(c:Instance){return abilities(this.d(c));}
 private weaponsOn(host:string){return [...this.cards.values()].filter(w=>w.attachedTo===host&&w.zone==="support");}
 private isWeaponHost(host:Instance,except?:string){
  return (host.zone==="attack"||host.zone==="defense")&&this.d(host).identity.cardType==="Aliado"&&
   !this.keyword(host,"cannotEquipWeapons")&&!this.weaponsOn(host.id).some(w=>w.id!==except);
 }
 private weaponHosts(){return [...this.cards.values()].filter(c=>this.isWeaponHost(c));}
 private equipWeapon(weapon:Instance,hostId:string,actor:Player){
  const host=this.cards.get(hostId);
  if(weapon.zone!=="pending"||!equipmentProfile(this.d(weapon)))throw Error("Jugada de Arma no preparada");
  if(!host||!this.isWeaponHost(host)){this.move(weapon,"graveyard","weapon_host_invalid",[]);return;}
  const t:Trigger[]=[];
  weapon.attachedTo=host.id;
  this.move(weapon,"support","entered_play",t,undefined,actor);
  this.events.push({type:"WEAPON_EQUIPPED",card:weapon.id,target:host.id,actor});
  this.schedule(t);
 }
 private keyword(c:Instance,k:string){
  if(this.silent(c))return false;
  if(A(this.d(c).rules.keywords).some(x=>x.type===k))return true;
  if(!GRANTABLE.has(k)||!field.has(c.zone))return false;
  if(this.#keywordGrants.some(g=>g.target===c.id&&g.keyword===k))return true;
  return [...this.cards.values()].some(s=>!this.silent(s)&&this.defa(s).some(a=>{
   if(a.kind!=="continuous"||!A(a.activeZones).some(z=>this.z(s,z)))return false;
   const x={actor:s.controller,source:s.id};
   return nodes(a).some(e=>isContinuousGrant(e)&&e.keyword.type===k)&&this.condition(a.condition,x)&&
    nodes(a).some(e=>isContinuousGrant(e)&&e.keyword.type===k&&this.candidates(e.target,x).some(v=>v.id===c.id));
  }));
 }
 private silent(c:Instance){return !!(c.silenced||c.silencedUntilFinal);}
 private rand(){this.#rng=(1664525*this.#rng+1013904223)>>>0;return this.#rng/2**32;}
 private shuffle(p:Player,except?:string){const a=this.inZone("deck",p).filter(c=>c.id!==except);for(let i=a.length-1;i>0;i--){const j=Math.floor(this.rand()*(i+1));[a[i],a[j]]=[a[j],a[i]];}for(const x of a){this.cards.delete(x.id);this.cards.set(x.id,x);}this.events.push({type:"DECK_SHUFFLED",player:p});}
 strength(id:string){
  const view=[...this.cards.values()].map(x=>({instanceId:x.id,name:this.d(x).identity.name,cardType:this.d(x).identity.cardType,
    race:this.d(x).identity.race,subraces:this.d(x).identity.subraces,controller:x.controller,zone:x.zone,printedCost:this.d(x).printed.cost,
    printedStrength:this.d(x).printed.strength,attachedTo:x.attachedTo,silenced:this.silent(x),auras:this.silent(x)?[]:this.defa(x).filter(a=>a.kind==="continuous"&&A(a.effects).length&&A(a.effects).every(y=>y.type==="modifyStat")).map(a=>compileStrengthAura(auraProgram(a)))}));
  let val=effectiveStrength(view,id);
  for(const x of this.#buffs)if(x.target===id&&(x.stat??"strength")==="strength")val=x.op==="set"?x.amount:val+x.amount;
  return Math.max(0,val);
 }
 private cmp(v:number,o:J){
  if(o.op==="<=")return v<=o.value;if(o.op===">=")return v>=o.value;if(o.op==="<")return v<o.value;if(o.op===">")return v>o.value;return v===o.value;
 }
 private match(c:Instance,q:J,actor:Player,source?:string){
  const d=this.d(c), ti=d.identity;
  if(q.hasMarker&&!this.#turnMarkers.get(c.id)?.has(q.hasMarker)&&!(this.#cardMarkers.get(c.id)?.[q.hasMarker]>0))return false;
  if(q.playedThisTurn!==undefined&&this.#enteredThisTurn.has(c.id)!==q.playedThisTurn)return false;
  return (!q.isOther||c.id!==source)&&(!q.controller||q.controller==="any"||c.controller===(q.controller==="self"?actor:opponent(actor)))
   &&(!q.zones||q.zones.some((z:string)=>this.z(c,z)))
   &&(!q.cardType||(Array.isArray(q.cardType)?q.cardType.includes(ti.cardType):ti.cardType===q.cardType))&&(!q.notCardType||ti.cardType!==q.notCardType)
   &&(!q.race||ti.race===q.race)&&(!q.races||A(q.races).includes(ti.race))
   &&(!q.subrace||ti.subraces.includes(String(q.subrace).toUpperCase()))&&(!q.subraces||A(q.subraces).some(s=>ti.subraces.includes(String(s).toUpperCase())))
   &&(!q.nameEquals||N(ti.name)===N(q.nameEquals))&&(!q.nameContains||N(ti.name).includes(N(q.nameContains)))
   &&(!q.notName||!A(q.notName).some(s=>N(ti.name)===N(s)))&&(!q.notKeyword||!this.keyword(c,q.notKeyword))
   &&(!q.cost||this.cmp(d.printed.cost??0,q.cost))&&(!q.strength||this.cmp(this.strength(c.id),q.strength));
 }
 private ref(t:J,x:Context):string|undefined{
  if(t?.type==="context"&&["lastTarget","annulledCard"].includes(t.key))return x.vars?.[t.key];
  return t?.type==="self"?x.source:t?.type==="triggeringCard"?x.eventCard:undefined;
 }
 private candidates(s:J,x:Context){return s.mode==="ref"?[this.ref(s.ref,x)].flatMap(id=>id&&this.cards.has(id)?[this.cards.get(id)!]:[]):
   [...this.cards.values()].filter(c=>this.match(c,s.query??{},x.actor,x.source));}
 private condition(c:J,x:Context):boolean{
  if(!c)return true;
  switch(c.type){
   case "and":return A(c.conditions).every(y=>this.condition(y,x));
   case "or":return A(c.conditions).some(y=>this.condition(y,x));
   case "not":return !this.condition(c.condition,x);
   case "currentPhase":return A(c.phases??[c.phase]).some(name=>({Final:"FINAL",Agrupacion:"GROUPING",Vigilia:"VIGIL",GuerraDeTalismanes:"TALISMAN_WAR"} as Record<string,string>)[name]===this.#phase);
   case "isPlayerTurn":return this.#turn===(c.player==="self"?x.actor:opponent(x.actor));
   case "isSourceController":return (this.cards.get(x.source)?.controller===x.actor)===c.expected;
   case "cardInZone":{const has=this.cards.get(this.ref(c.card,x)!);return !!has&&A(c.zones).some(z=>this.z(has,z));}
   case "cardMatches":{const has=this.cards.get(this.ref(c.card,x)!);return !!has&&this.match(has,c.query,x.actor);}
   case "countCards":return this.cmp([...this.cards.values()].filter(y=>this.match(y,c.query,x.actor,x.source)).length,c);
   case "hasSameRaceAllies":{
    const races=new Map<string,number>();
    for(const ally of this.inZone("field",x.actor)){
     const {cardType,race}=this.d(ally).identity;
     if(cardType!=="Aliado"||!race)continue;
     const count=(races.get(race)??0)+1;
     if(count>=c.minCount)return true;
     races.set(race,count);
    }
    return false;
   }
   case "hasAvailableGold":{
    const available=this.inZone("goldReserve",x.actor).filter(g=>!this.blocked(g,"paidGold","payGold")).length+
      this.spendableVirtual({...x,costUsage:x.costUsage??"activate"}).reduce((sum,pool)=>sum+pool.amount,0);
    const threshold={op:c.op??">=",value:c.value??c.amount};
    return this.cmp(available,threshold);
   }
   case "playerHasRestriction":return this.hasRestriction(c.restrictionType);
   case "eventDestinationIn":return A(c.zones).includes(x.eventDest);
   case "eventReasonIn":return A(c.reasons).includes(x.eventReason);
   case "allControlledAlliesMatch":{const src=(x.before??[...this.cards.values()]).filter(y=>y.controller===x.actor&&field.has(y.zone)&&this.d(y).identity.cardType==="Aliado");return src.length>0&&src.every(y=>this.match(y,c.filter,x.actor));}
   default:throw Error("Predicado sin ejecutor: "+c.type);
  }
 }
 private hasRestriction(type:string,actor?:Player){
  return [...this.cards.values()].some(c=>field.has(c.zone)&&!this.silent(c)&&this.defa(c).some(a=>a.kind==="continuous"&&A(a.activeZones).some(z=>this.z(c,z))&&
   this.condition(a.condition,{actor:c.controller,source:c.id})&&[...A(a.effects),a.effect].some(e=>e?.type==="applyPlayerRestriction"&&e.restriction?.type===type&&
    (e.player==="allPlayers"||e.player==="opponent"&&actor===opponent(c.controller)))));
 }
 private blocked(c:Instance,to:string,reason:string){
  return reason==="destroy"&&this.keyword(c,"indestructible")||
   to==="banish"&&field.has(c.zone)&&this.keyword(c,"cannotBeBanished")||
   field.has(c.zone)&&to==="deck"&&reason==="shuffle"&&this.keyword(c,"cannotBeShuffled")||
   c.zone==="graveyard"&&to==="deck"&&reason==="shuffle"&&this.hasRestriction("cannotShuffleFromGraveyard");
 }
 private triggers(c:Instance,event:string,extra:Partial<Trigger>={}):Trigger[]{
  if(this.silent(c))return [];
  return this.defa(c).flatMap(a=>a.kind==="triggered"&&a.event===event&&
   (!a.activeZones||A(a.activeZones).some(z=>this.z(c,z)))?[{ability:a,source:c.id,controller:c.controller,...extra}]:[]);
 }
 private move(c:Instance,to:string,reason:string,bucket:Trigger[],before?:Instance[],controller?:Player,destructionBatchCleared=false){
  if(!destructionBatchCleared&&this.blocked(c,to,reason)){this.events.push({type:"MOVE_PREVENTED",card:c.id,reason,from:c.zone,to});return false;}
  const from=c.zone, old=c.controller;
  const departing=field.has(from)&&!field.has(to);
  const weapons=departing?this.weaponsOn(c.id):[];
  const snapshot=weapons.length&&!before?[...this.cards.values()].map(x=>({...x})):before;
  if(departing){
   const prefix=c.id+":";
   const frozen:FrozenLinks=Object.create(null);
   for(const [k,v] of this.#links)if(k.startsWith(prefix)){frozen[k.slice(prefix.length)]={...v};this.#links.delete(k);}
   // Capture the binding only for triggers that actually fire. Re-entry can't reuse a stale link.
   const exits=this.triggers(c,"onLeavePlay",{eventCard:c.id,eventDest:to,eventReason:reason,before:snapshot??[...this.cards.values()].map(x=>({...x})),links:frozen});
   for(const t of exits)if(sourceMill(t.ability.effect))t.sourceStrength=this.strength(c.id);
   bucket.push(...exits);
  }
  c.zone=to;
  c.controller=field.has(to)?controller??old:c.owner;
  if(departing){this.#turnMarkers.delete(c.id);this.#cardMarkers.delete(c.id);this.#enteredThisTurn.delete(c.id);}
  if(!field.has(to)){delete c.attachedTo;this.#buffs=this.#buffs.filter(x=>x.target!==c.id&&!(x.source===c.id&&x.expiry==="whileSourceInPlay"));this.#keywordGrants=this.#keywordGrants.filter(x=>x.target!==c.id);c.ready=false;c.silenced=false;c.silencedUntilFinal=false;}
  if(!field.has(from)&&field.has(to)){this.#enteredThisTurn.add(c.id);c.ready=this.keyword(c,"haste")||this.keyword(c,"canAttackThisTurn")||this.keyword(c,"canAttackOnEnterPlay");bucket.push(...this.triggers(c,"onEnterPlay",{eventCard:c.id,eventDest:to}));}
  if(!field.has(from)&&field.has(to))for(const watcher of this.cards.values()){
   if(watcher===c||!field.has(watcher.zone))continue;
   for(const t of this.triggers(watcher,"onCardEnteredPlay",{eventCard:c.id,eventDest:to})){
    if(A(t.ability.costs).length)continue;
    const f=t.ability.eventFilter??{};
    if(f.triggeringPlayer&&(f.triggeringPlayer==="self")!==(watcher.controller===c.controller))continue;
    if(!f.cardQuery||this.match(c,f.cardQuery,watcher.controller,watcher.id))bucket.push(t);
   }
  }
  this.events.push({type:"ZONE_CHANGED",card:c.id,from,to,reason,controllerBefore:old,controllerAfter:c.controller});
  // DAR §4.2.2: the carried weapon follows the departing host, not its controller.
  const shuffledOwners=new Set<Player>();
  for(const w of weapons){
   if(this.move(w,to,reason,bucket,snapshot,undefined,true)&&to==="deck"&&reason==="shuffle"&&w.owner!==c.owner)shuffledOwners.add(w.owner);
  }
  for(const p of shuffledOwners)this.shuffle(p);
  return true;
 }
 private schedule(t:Trigger[]){this.#jobs.unshift(...t.map(z=>()=>this.trigger(z)));}
 // DAR PB §4.6.7: active first, then alternate controllers; within the
 // same priority each controller chooses their next applicable exit trigger.
 private scheduleSimultaneousExits(t:Trigger[]){
  if(t.length<2||!t.every(x=>x.ability.event==="onLeavePlay")){this.schedule(t);return;}
  const valid=t.filter(x=>this.condition(x.ability.condition,{actor:x.controller,source:x.source,
   eventCard:x.eventCard,eventDest:x.eventDest,eventReason:x.eventReason,before:x.before,ability:x.ability.id,links:x.links}));
  const next=(left:Trigger[],priority:Player)=>{
   if(!left.length)return;
   const pool=left.filter(z=>z.controller===priority);
   const eligible=pool.length?pool:left;
   const run=(z:Trigger)=>{
    this.#jobs.unshift(()=>next(left.filter(i=>i!==z),opponent(z.controller)));
    this.schedule([z]);
   };
   if(eligible.length===1){run(eligible[0]);return;}
   this.choose(eligible[0].controller,"simultaneous_exit_order",eligible.map((z,n)=>({
    value:"trigger:"+n,label:this.d(this.cards.get(z.source)!).identity.name+" · "+z.ability.id,run:()=>run(z)
   })));
  };
  next(valid,this.#turn);
 }
 private drain(){
  for(let steps=0;!this.#pending&&!this.#winner&&this.#jobs.length;steps++){
   if(steps>500)throw Error("Se excedió el límite de resolución del turno.");
   this.#jobs.shift()!();
  }
 }
 private choose(actor:Player,key:string,options:{value:string;label:string;run:()=>void}[],viewedHand?:Pending["viewedHand"],viewedDeck?:ViewedDeck){
  if(!options.length)return;
  this.#pending={id:"d"+(++this.#id),key,actor,options,viewedHand,viewedDeck};
  this.events.push({type:"DECISION_OPENED",actor,kind:key,count:options.length});
 }
 private selections(s:J,x:Context,fn:(ids:Instance[])=>void,opt=false,cs=this.candidates(s,x)){
  if(s.mode!=="choose"){fn(cs);return;}
  if(!cs.length){fn([]);return;}
  const chooser=s.chooser==="opponent"?opponent(x.actor):x.actor;
  const min=s.min??1,max=s.max??1;
  if(max<=1){
   this.choose(chooser,"target",[
    ...cs.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>fn([c])})),
    ...(opt||min===0||s.optional?[{value:"pass",label:"Pasar",run:()=>fn([])}]:[])
   ]);
   return;
  }
  const selected:Instance[]=[];
  const next=()=>{
   const remaining=cs.filter(c=>!selected.some(v=>v.id===c.id));
   if(!remaining.length&&selected.length<min){fn(selected);return;}
   const options=remaining.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{selected.push(c);if(selected.length>=max)fn(selected);else next();}}));
   if(selected.length>=min)options.push({value:"done",label:"Terminar selección",run:()=>fn(selected)});
   this.choose(chooser,"target",options);
  };
  next();
 }
 private limitKey(c:Instance,a:Ability,p:Player){
  return a.limit?.scope==="perName"?JSON.stringify(["name",p,N(this.d(c).identity.name)]):c.id+":"+a.id;
 }
 private spendableVirtual(x:Context){
  return this.#virtualGold.filter(g=>{
   if(g.player!==x.actor||g.amount<=0)return false;
   if(!g.restriction)return true;
   const card=this.cards.get(x.source);
   return !!x.costUsage&&(g.restriction.usage==="both"||g.restriction.usage===x.costUsage)&&!!card&&this.match(card,g.restriction.cardQuery,x.actor);
  });
 }
 private expireVirtualGold(boundary:string){
  this.#virtualGold=this.#virtualGold.filter(g=>{
   if(g.expiresAt!==boundary)return true;
   if(g.amount>0)this.events.push({type:"VIRTUAL_GOLD_EXPIRED",player:g.player,pool:g.id,amount:g.amount,boundary});
   return false;
  });
 }
 private canPay(costs:J[],x:Context):boolean{
  if(costs.length===1&&costs[0].type==="choice")return A(costs[0].options).some(z=>this.canPay(A(z.costs),x));
  const used=new Set<string>(); let gold=0,mill=0;
  for(const cost of costs){
   if(cost.type==="paySelfGold"){
    const source=this.cards.get(x.source);
    if(!source||source.controller!==x.actor||source.zone!=="goldReserve"||this.d(source).identity.cardType!=="Oro"||
     used.has(source.id)||this.blocked(source,"paidGold","payGold"))return false;
    used.add(source.id);
   }
   else if(cost.type==="payGold")gold+=cost.amount;
   else if(cost.type==="payVariableGold")gold+=(cost.min??0);
   else if(cost.type==="revealCards"){
    const n=cost.count??1;
    const eligible=cost.target?this.candidates(cost.target,x).filter(c=>!used.has(c.id)):this.inZone("hand",x.actor).filter(c=>c.id!==x.source&&!used.has(c.id));
    if(eligible.length<n)return false;
   }
   else if(cost.type==="millDeck")mill+=cost.count;
   else if(cost.type==="discardCards"){if(!this.inZone("hand",x.actor).some(z=>z.id!==x.source))return false;}
   else if(cost.target){const to=cost.type==="banishCard"?"banish":cost.type==="destroyCard"?"graveyard":cost.to;
    const reason=cost.type==="destroyCard"?"destroy":cost.shuffle?"shuffle":"cost";
    const pair=exactCemeteryPairCost(cost);
    const eligible=this.candidates(cost.target,x).filter(c=>c.id!==x.effectTarget&&!used.has(c.id)&&(!pair||c.owner===x.actor)&&!this.blocked(c,to,reason));
    if(eligible.length<(pair?2:1))return false;if(cost.target.mode==="ref")used.add(eligible[0].id);
   }
  }
  const physical=costs.some(c=>c.type==="paySelfGold");
  const available=this.inZone("goldReserve",x.actor).filter(c=>!used.has(c.id)&&!this.blocked(c,"paidGold","payGold")).length;
  const virtual=physical?0:this.spendableVirtual(x).reduce((n,p)=>n+p.amount,0);
  return available+virtual>=gold&&this.inZone("deck",x.actor).length>=mill;
 }
 private pay(costs:J[],x:Context,done:()=>void){
  if(!costs.length){done();return;}
  if(!this.canPay(costs,x)){this.events.push({type:"COST_UNPAYABLE",source:x.source,ability:x.ability});return;}
  if(costs.length===1&&costs[0].type==="choice"){
   this.choose(x.actor,"cost_option",A(costs[0].options).filter(z=>this.canPay(A(z.costs),x)).map(z=>({value:z.id,label:z.id,run:()=>this.pay(A(z.costs),x,done)})));return;
  }
  type Move={id:string;to:string;reason:string;shuffle?:boolean;reveal?:boolean};
  const scheduled:Move[]=[];const virtualSpend=new Map<string,number>();
  const add=(c:Instance,to:string,reason:string,shuffle=false)=>scheduled.push({id:c.id,to,reason,shuffle});
  const used=(c:Instance)=>scheduled.some(z=>z.id===c.id);
  const build=(index:number)=>{
   if(index===costs.length){
    // The move plan is fully checked before the first mutation.
    if(scheduled.some(z=>this.blocked(this.cards.get(z.id)!,z.to,z.reason))||new Set(scheduled.map(z=>z.id)).size!==scheduled.length){this.events.push({type:"COST_UNPAYABLE",source:x.source,ability:x.ability});return;}
    const virtualPayments=[...virtualSpend.entries()].flatMap(([id,amount])=>{
     const pool=this.spendableVirtual(x).find(g=>g.id===id);
     return pool&&pool.amount>=amount?[{pool,amount}]:[];
    });
    if(virtualPayments.length!==virtualSpend.size){this.events.push({type:"COST_UNPAYABLE",source:x.source,ability:x.ability});return;}
    const t:Trigger[]=[];const xs=new Set<Player>();
    for(const z of scheduled)if(z.reveal)this.events.push({type:"GRAVEYARD_CARD_REVEALED",card:z.id});
    for(const z of scheduled){const c=this.cards.get(z.id)!;this.move(c,z.to,z.reason,t);if(z.shuffle)xs.add(c.owner);}
    for(const p of xs)this.shuffle(p);
    for(const {pool,amount} of virtualPayments)pool.amount-=amount;
    this.#virtualGold=this.#virtualGold.filter(z=>z.amount>0);
    this.events.push({type:"COST_PAID",source:x.source,ability:x.ability,moves:scheduled.map(z=>({...z})),
     ...(virtualPayments.length?{virtualGold:virtualPayments.map(({pool,amount})=>({pool:pool.id,source:pool.source,amount}))}:{})});
    done();this.schedule(t);return;
   }
   const c=costs[index];
   if(c.type==="paySelfGold"){add(this.cards.get(x.source)!,"paidGold","payGold");build(index+1);return;}
   if(c.type==="payGold"){const reserved=new Set(costs.slice(index+1).flatMap(v=>v.target?.mode==="ref"?[this.ref(v.target.ref,x)]:[]));
    const real=this.inZone("goldReserve",x.actor).filter(z=>!used(z)&&!reserved.has(z.id)&&!this.blocked(z,"paidGold","payGold"));
    const pools=costs.some(z=>z.type==="paySelfGold")?[]:this.spendableVirtual(x).filter(z=>z.amount>(virtualSpend.get(z.id)??0));
    const count=(pool:VirtualGold)=>pool.amount-(virtualSpend.get(pool.id)??0);
    const fill=(i:number,lack:number)=>{
     if(i===pools.length||lack===0){
      if(real.length<lack){this.events.push({type:"COST_UNPAYABLE",source:x.source});return;}
      const pickReal=(left:number)=>{
       const remaining=real.filter(g=>!used(g));
       if(left===0){build(index+1);return;}
       if(!this.#chooseRealGold||costs.length!==1||remaining.length===left){
        remaining.slice(0,left).forEach(g=>add(g,"paidGold","payGold"));build(index+1);return;
       }
       this.choose(x.actor,"real_gold_payment",remaining.map(g=>({value:g.id,label:this.d(g).identity.name,run:()=>{add(g,"paidGold","payGold");pickReal(left-1);}})));
      };
      pickReal(lack);return;
     }
     const pool=pools[i],min=Math.max(0,lack-real.length-pools.slice(i+1).reduce((n,g)=>n+count(g),0));
     const max=Math.min(lack,count(pool));
     if(max<min){this.events.push({type:"COST_UNPAYABLE",source:x.source});return;}
     const take=(n:number)=>{
      if(n>0)virtualSpend.set(pool.id,(virtualSpend.get(pool.id)??0)+n);
      fill(i+1,lack-n);
     };
     if(min===max){take(min);return;}
     this.choose(x.actor,"virtual_gold_payment",Array.from({length:max-min+1},(_,j)=>({
      value:pool.id+":"+(j+min),label:(j+min)+" Oro virtual",run:()=>take(j+min)
     })));
    };
    fill(0,c.amount);return;}
   if(c.type==="payVariableGold"){
    const avail=this.inZone("goldReserve",x.actor).filter(z=>!used(z)&&!this.blocked(z,"paidGold","payGold")).length+this.spendableVirtual(x).filter(z=>z.amount>(virtualSpend.get(z.id)??0)).reduce((n,g)=>n+g.amount-(virtualSpend.get(g.id)??0),0);
    const min=Math.max(0,c.min??0),max=Math.min(avail,c.max??avail);
    if(max<min){this.events.push({type:"COST_UNPAYABLE",source:x.source});return;}
    const payAmt=(amt:number)=>{
     if(c.bindAs)x.bindings={...(x.bindings??{}),[c.bindAs]:amt};
     if(amt===0){build(index+1);return;}
     const real=this.inZone("goldReserve",x.actor).filter(z=>!used(z)&&!this.blocked(z,"paidGold","payGold"));
     real.slice(0,amt).forEach(g=>add(g,"paidGold","payGold"));
     build(index+1);
    };
    if(min===max){payAmt(min);return;}
    this.choose(x.actor,"variable_gold_payment",Array.from({length:max-min+1},(_,j)=>({value:String(min+j),label:(min+j)+" Oro",run:()=>payAmt(min+j)})));return;
   }
   if(c.type==="revealCards"){
    const n=c.count??1;
    const opts=c.target?this.candidates(c.target,x).filter(z=>!used(z)):this.inZone("hand",x.actor).filter(z=>z.id!==x.source&&!used(z));
    if(opts.length<n){this.events.push({type:"COST_UNPAYABLE",source:x.source});return;}
    const picked=opts.slice(0,n);
    this.events.push({type:"CARDS_REVEALED",cards:picked.map(z=>z.id),player:x.actor});
    build(index+1);return;
   }
   if(c.type==="millDeck"){const deck=this.inZone("deck",x.actor).filter(z=>!used(z)).slice(0,c.count);
    if(deck.length!==c.count){this.events.push({type:"COST_UNPAYABLE",source:x.source});return;}
    deck.forEach(z=>add(z,"graveyard","mill"));build(index+1);return;}
   if(c.type==="discardCards"){
    const opts=this.inZone("hand",x.actor).filter(z=>z.id!==x.source&&!used(z));
    this.choose(x.actor,"discard_cost",opts.map(z=>({value:z.id,label:this.d(z).identity.name,run:()=>{add(z,"graveyard","discard");build(index+1);}})));return;
   }
   const to=c.type==="banishCard"?"banish":c.type==="destroyCard"?"graveyard":c.to, reason=c.type==="destroyCard"?"destroy":c.shuffle?"shuffle":"cost";
   const eligible=this.candidates(c.target,x).filter(z=>z.id!==x.effectTarget&&!used(z)&&!this.blocked(z,to,reason));
   if(exactCemeteryPairCost(c)){
    const own=eligible.filter(z=>z.owner===x.actor);
    if(own.length<2){this.events.push({type:"COST_UNPAYABLE",source:x.source,ability:x.ability});return;}
    const options=(choices:Instance[],run:(z:Instance)=>void)=>choices.map(z=>({value:z.id,label:this.d(z).identity.name,run:()=>run(z)}));
    this.choose(x.actor,"cemetery_cost_first",options(own,first=>{
     this.choose(x.actor,"cemetery_cost_second",options(own.filter(z=>z.id!==first.id),second=>{
      for(const z of [first,second])scheduled.push({id:z.id,to,reason,shuffle:true,reveal:true});
      build(index+1);
     }));
    }));return;
   }
   const take=(z:Instance)=>{add(z,to,reason,!!c.shuffle);build(index+1);};
   if(c.target.mode==="ref"){if(eligible[0])take(eligible[0]);else this.events.push({type:"COST_UNPAYABLE",source:x.source});}
   else this.choose(x.actor,"cost_target",eligible.map(z=>({value:z.id,label:this.d(z).identity.name,run:()=>take(z)})));
  };
  build(0);
 }
 private runEffects(a:Ability,x:Context){this.#jobs.unshift(...[...A(a.effects),...(a.effect?[a.effect]:[])].map(e=>()=>this.effect(e,x)));}
 private announceTrigger(t:Trigger){this.events.push({type:"ABILITY_TRIGGERED",event:t.ability.event,id:t.ability.id,card:t.source});}
 private trigger(t:Trigger, announced=false, forcedWeaponHost?:string){
  const a=t.ability;const x={actor:t.controller,source:t.source,eventCard:t.eventCard,eventDest:t.eventDest,eventReason:t.eventReason,before:t.before,ability:a.id,links:t.links,forcedWeaponHost,vars:{sourceStrength:t.sourceStrength}};
  const src=this.cards.get(t.source);
  const lk=src&&a.limit?.maxPerTurn!==undefined?this.limitKey(src,a,t.controller):null;
  if(lk&&(this.#used.get(lk)??0)>=a.limit.maxPerTurn)return;
  if(!this.condition(a.condition,x)||publicTwoCardShuffle(a.effect)&&a.effect.shortfall==="allAvailable"&&!this.effectAvailable(a.effect,x))return;
  if(!announced)this.announceTrigger(t);
  const run=()=>{if(lk)this.#used.set(lk,(this.#used.get(lk)??0)+1);this.pay(A(a.costs),x,()=>this.runEffects(a,x));};
  if(a.optional===true||String(a.canonicalDecision).startsWith("optional")){
   if(this.canPay(A(a.costs),x)&&(!A(a.costs).length||!a.effect?.isDestroy||this.effectAvailable(a.effect,x)))this.choose(x.actor,"optional_trigger",[{value:"accept",label:"Aceptar",run},{value:"pass",label:"Pasar",run:()=>{}}]);
  }else run();
 }
 private effectAvailable(e:J,x:Context){
  if(e?.type==="sequence")return A(e.steps).every(step=>this.effectAvailable(step,x));
  if(e?.type==="and")return A(e.effects).every(effect=>this.effectAvailable(effect,x));
  if(e?.type==="if")return this.condition(e.condition,x)?this.effectAvailable(e.then,x):!e.else||this.effectAvailable(e.else,x);
  // With an empty hand, no part of the look effect is possible. This check
  // never inspects types in the hidden hand before the cost is paid.
  if(["modifyStat","annulAbility","grantKeyword"].includes(e?.type)&&e.target?.mode==="choose"&&e.target.min>0&&!e.target.optional)
   return this.candidates(e.target,x).length>=e.target.min;
  if(e?.type==="revealHand")return this.inZone("hand",opponent(x.actor)).length>0;
  if(e?.type==="playCard"&&e.payCost===true&&e.modifications?.delayedEffect?.effect?.to==="banish")
   return this.candidates(e.target,x).some(c=>c.owner===x.actor&&this.canPay(this.goldCost(c),{actor:x.actor,source:c.id,costUsage:"play"}));
  if(e?.type==="move"&&e.isDestroy===true&&e.target?.mode==="choose"){
   const eligible=this.candidates(e.target,x).filter(c=>!this.blocked(c,e.to??"graveyard","destroy"));
   const min=e.target.optional===true||e.target.min===0?e.target.min??0:Math.max(1,e.target.min??1);
   return eligible.length>=min;
  }
  if(e?.type==="move"&&e.target?.mode==="choose"&&!(e.to==="deck"&&e.position==="shuffle")){
   const eligible=this.candidates(e.target,x).filter(c=>!this.blocked(c,e.to??"graveyard",e.isDestroy===true?"destroy":"effect"));
   const min=e.target.optional===true||e.target.min===0?e.target.min??0:Math.max(1,e.target.min??1);
   return eligible.length>=min;
  }
  if(e?.type==="move"&&e.to==="deck"&&e.position==="shuffle"&&e.target?.mode==="choose"){
   const cs=this.candidates(e.target,x);return cs.filter(c=>!this.blocked(c,"deck","shuffle")).length>=(e.shortfall==="allAvailable"?1:Math.max(1,e.target.min??1));
  }
  return true;
 }
 private effect(e:J,x:Context){
  const source=this.cards.get(x.source);
  switch(e.type){
   case "lookTopDeck": {
    const owner=e.player==="opponent"?opponent(x.actor):x.actor;
    const deck=this.inZone("deck",owner),top=deck.slice(0,topCount(e.count));
    if(!top.length)return;
    const viewed:ViewedDeck={owner,cards:top.map((c,position)=>({position,defId:c.defId,name:this.d(c).identity.name,kind:this.d(c).identity.cardType}))};
    if(!e.distribution){this.choose(x.actor,"look_top",[{value:"continue",label:"Cerrar",run:()=>{}}],undefined,viewed);return;}
    const order:Instance[]=[];
    const next=()=>{
     if(order.length===top.length){
      // Commit the explicit permutation only after every top position is chosen.
      // The untouched suffix and all zones retain their original order and identity.
      for(const c of deck)this.cards.delete(c.id);
      for(const c of [...order,...deck.slice(top.length)])this.cards.set(c.id,c);
      return;
     }
     this.choose(x.actor,"reorder_top",top.flatMap((c,n)=>order.includes(c)?[]:[{value:"top:"+n,label:this.d(c).identity.name,run:()=>{order.push(c);next();}}]),undefined,viewed);
    };
    next();return;
   }
   case "noop":return;
   case "sequence":this.#jobs.unshift(...A(e.steps).map(z=>()=>this.effect(z,x)));return;
   case "if":{const node=this.condition(e.condition,x)?e.then:e.else;if(node)this.#jobs.unshift(()=>this.effect(node,x));return;}
   case "choice":{
    const z=A(e.options).filter(v=>this.condition(v.condition,x)&&(!v.costs||this.canPay(A(v.costs),x))&&this.effectAvailable(v.effect,x));
    this.choose(x.actor,"effect_option",[...z.map(o=>({value:o.id,label:o.id,run:()=>{
      if(A(o.costs).length)this.pay(A(o.costs),x,()=>this.#jobs.unshift(()=>this.effect(o.effect,x)));
      else this.#jobs.unshift(()=>this.effect(o.effect,x));
     }})),
      ...(e.optional&&!z.some(o=>o.effect?.type==="noop")?[{value:"pass",label:"Pasar",run:()=>{}}]:[])]);return;
   }
   case "revealHand": {
    const owner=opponent(x.actor), hand=this.inZone("hand",owner);
    const viewed={owner,cards:hand.map(c=>({name:this.d(c).identity.name,kind:this.d(c).identity.cardType}))};
    const step=e.then;
    const opts=step?this.candidates(step.target,x):[];
    const resolve=(cards:Instance[])=>{
     const triggers:Trigger[]=[];
     if(step?.to==="graveyard"){
      for(const c of cards)this.move(c,"graveyard","discard",triggers);
     }else if(cards.length&&this.move(cards[0],"deck","shuffle",triggers))this.shuffle(owner);
     this.schedule(triggers);
    };
    this.choose(x.actor,"view_opponent_hand",step?.target.mode==="choose"&&opts.length?
     opts.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>resolve([c])})):
     [{value:"continue",label:"Cerrar la mano",run:()=>resolve(opts)}],viewed);
    return;
   }
   case "searchDeckEquip": {
    const hosts=()=>this.weaponHosts().filter(h=>!x.forcedWeaponHost||h.id===x.forcedWeaponHost);
    const cards=this.candidates({mode:"choose",query:e.query},x).filter(c=>equipmentProfile(this.d(c)));
    if(!cards.length||!hosts().length){this.shuffle(x.actor);return;}
    this.choose(x.actor,"search_deck",[
     ...cards.map(w=>({value:w.id,label:this.d(w).identity.name,run:()=>{
      this.choose(x.actor,"weapon_host",hosts().map(h=>({value:h.id,label:this.d(h).identity.name,run:()=>{
       const previous=this.#currentPlay;
       this.move(w,"pending","weapon_play_from_search",[]);
       this.shuffle(x.actor);
       this.#currentPlay=w.id;
       this.events.push({type:"CARD_PLAYED",card:w.id,actor:x.actor});
       this.#jobs.unshift(()=>{this.resolvePlay(w,x.actor,h.id);this.#currentPlay=previous;});
       this.playedCardWindow(w,x.actor);
      }})));
     }})),
     {value:"fail",label:"No encontrar una carta",run:()=>this.shuffle(x.actor)},
    ]);
    return;
   }
   case "searchWeaponToHand": {
    const fromDeck=e.query.zones[0]==="deck";
    const fail=()=>{if(fromDeck)this.shuffle(x.actor);};
    const cards=this.candidates({mode:"choose",query:e.query},x).filter(c=>c.owner===x.actor);
    if(!cards.length){fail();return;}
    this.choose(x.actor,fromDeck?"search_deck":"search_graveyard",[
     ...cards.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
      // Cemetery selections are already public; private search publishes only the printed result.
      if(fromDeck)this.events.push({type:"DECK_SEARCH_REVEALED",card:c.id,actor:x.actor,source:x.source});
      this.move(c,"hand","weapon_search_to_hand",[]);
      if(fromDeck)this.shuffle(x.actor);
     }})),
     {value:"fail",label:"No encontrar un Arma",run:fail},
    ]);
    return;
   }
   case "searchDeckTop": {
    // DAR §6, Buscar: el dueño elige en privado; solo se muestra el resultado filtrado.
    // Una vez iniciada, se baraja aun si falla; se reserva la carta antes de barajar el resto.
    const candidates=this.candidates({mode:"choose",query:e.query},x);
    const place=(c:Instance)=>{
     this.events.push({type:"DECK_SEARCH_REVEALED",card:c.id,actor:x.actor,source:x.source});
     this.shuffle(x.actor,c.id);
     const rest=[...this.cards.entries()];this.cards.clear();this.cards.set(c.id,c);
     for(const [id,y] of rest)if(id!==c.id)this.cards.set(id,y);
    };
    if(!candidates.length){this.shuffle(x.actor);return;}
    this.choose(x.actor,"search_deck",[
     ...candidates.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>place(c)})),
     {value:"fail",label:"No encontrar una carta",run:()=>this.shuffle(x.actor)},
    ]);
    return;
   }
   case "search": {
    const q=e.zones?{...(e.query??{}),zones:e.zones}:e.query;
    const fromDeck=(q?.zones??[]).includes("deck");
    const shouldShuffle=e.shuffle??fromDeck;
    const dest=e.destination??"hand";
    const min=e.min??(e.optional?0:1),max=e.max??1;
    const optional=e.optional===true||min===0;
    const candidates=this.candidates({mode:"choose",query:q},x);
    const finish=(chosen:Instance[])=>{
     if(!chosen.length){if(shouldShuffle)this.shuffle(x.actor);return;}
     if(fromDeck)for(const c of chosen)this.events.push({type:"DECK_SEARCH_REVEALED",card:c.id,actor:x.actor,source:x.source});
     if(dest==="deck"){
      if(shouldShuffle)this.shuffle(x.actor,chosen[0].id);
      const chosenIds=new Set(chosen.map(c=>c.id));
      const rest=[...this.cards.entries()].filter(([id])=>!chosenIds.has(id));
      this.cards.clear();
      for(const c of chosen)this.cards.set(c.id,c);
      for(const [id,y] of rest)this.cards.set(id,y);
     }else{
      const targetZone=dest==="play"?"defense":dest;
      for(const c of chosen)this.move(c,targetZone,"search_result",[]);
      if(shouldShuffle)this.shuffle(x.actor);
     }
    };
    if(!candidates.length){finish([]);return;}
    const selected:Instance[]=[];
    const next=()=>{
     const remaining=candidates.filter(c=>!selected.some(v=>v.id===c.id));
     if(!remaining.length){finish(selected);return;}
     const opts=remaining.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
      selected.push(c);
      if(selected.length>=max)finish(selected);else next();
     }}));
     if(selected.length>=min&&selected.length>0)opts.push({value:"done",label:"Terminar búsqueda",run:()=>finish(selected)});
     if(optional&&selected.length===0)opts.push({value:"fail",label:"No encontrar una carta",run:()=>finish([])});
     this.choose(x.actor,fromDeck?"search_deck":"search_zone",opts);
    };
    next();
    return;
   }
   case "generateGold":{
    const g:VirtualGold={id:"vg"+(++this.#lastPool),source:x.source,player:x.actor,amount:e.amount,expiresAt:e.expiresAt,
     ...(e.restriction?{restriction:structuredClone(e.restriction)}:{})};
    this.#virtualGold.push(g);
    this.events.push({type:"VIRTUAL_GOLD_GENERATED",pool:g.id,source:g.source,player:g.player,amount:g.amount,expiresAt:g.expiresAt});
    return;
   }
   case "draw":{
    const player=e.player==="opponent"?opponent(x.actor):x.actor;
    for(let n=0;n<resolvedCount(e.count,x);n++){const card=this.inZone("deck",player)[0];
     if(!card){this.#winner=opponent(player);this.events.push({type:"GAME_ENDED",winner:this.#winner,reason:"empty_draw"});return;}
     this.move(card,"hand","draw",[]);}
    return;}
   case "drawFromBottom":{
    const player=e.player==="opponent"?opponent(x.actor):x.actor;
    for(let n=0;n<resolvedCount(e.count,x);n++){const deck=this.inZone("deck",player);const card=deck[deck.length-1];
     if(!card){this.#winner=opponent(player);this.events.push({type:"GAME_ENDED",winner:this.#winner,reason:"empty_draw"});return;}
     this.move(card,"hand","draw",[]);}
    return;}
   case "drawUntilHandSize":{
    const player=e.player==="opponent"?opponent(x.actor):x.actor;
    const targetSize=e.size??e.count??0;
    const needed=Math.max(0,targetSize-this.inZone("hand",player).length);
    for(let n=0;n<needed;n++){const card=this.inZone("deck",player)[0];
     if(!card){this.#winner=opponent(player);this.events.push({type:"GAME_ENDED",winner:this.#winner,reason:"empty_draw"});return;}
     this.move(card,"hand","draw",[]);}
    return;}
   case "addMarker":return this.selections(e.target,x,cs=>{
    const marker=e.marker??"generic",count=e.count??1;
    for(const c of cs){
     if(e.duration==="endOfTurn"){
      const flags=this.#turnMarkers.get(c.id)??new Set<string>();
      flags.add(marker);this.#turnMarkers.set(c.id,flags);
     }else{
      const m=this.#cardMarkers.get(c.id)??Object.create(null);
      m[marker]=(m[marker]??0)+count;this.#cardMarkers.set(c.id,m);
     }
     this.events.push({type:"MARKER_ADDED",target:c.id,marker,count});}
   });
   case "addPlayerMarker":{
    const player=e.player==="opponent"?opponent(x.actor):x.actor;
    const marker=e.marker??"generic",count=e.count??1;
    this.#playerMarkers[player][marker]=(this.#playerMarkers[player][marker]??0)+count;
    this.events.push({type:"PLAYER_MARKER_ADDED",player,marker,count});
    return;}
   case "attachCard":return this.selections(e.target,x,cs=>{
    const hosts=e.host?this.candidates(e.host,x):[];const host=hosts[0];
    for(const c of cs){if(e.to&&c.zone!==e.to)this.move(c,e.to,"attach",[]);if(host)c.attachedTo=host.id;
     this.events.push({type:"CARD_ATTACHED",card:c.id,host:host?.id});}
   });
   case "cancelCombatAction":{
    const ids=e.target?new Set(this.candidates(e.target,x).map(c=>c.id)):new Set<string>();
    this.#attackers=this.#attackers.filter(id=>!ids.has(id));
    for(const [blocker,attacker] of this.#blocks.entries())if(ids.has(blocker)||ids.has(attacker))this.#blocks.delete(blocker);
    this.events.push({type:"COMBAT_ACTION_CANCELLED",source:x.source});
    return;}
   case "clashTopDeck":{
    const selfTop=this.inZone("deck",x.actor)[0],oppTop=this.inZone("deck",opponent(x.actor))[0];
    const sc=selfTop?(this.d(selfTop).printed.cost??0):-1,oc=oppTop?(this.d(oppTop).printed.cost??0):-1;
    const winner=sc>oc?"self":oc>sc?"opponent":"tie";
    this.events.push({type:"CLASH_TOP_DECK",selfCard:selfTop?.id,opponentCard:oppTop?.id,winner});
    if(winner==="self"&&e.onWin)this.effect(e.onWin,x);
    else if(winner==="opponent"&&e.onLose)this.effect(e.onLose,x);
    else if(winner==="tie"&&e.onTie)this.effect(e.onTie,x);
    else if(e.then)this.effect(e.then,x);
    return;}
   case "clearStatModifiers":return this.selections(e.target,x,cs=>{
    const ids=new Set(cs.map(c=>c.id));
    this.#buffs=this.#buffs.filter(m=>!ids.has(m.target)||(e.stat&&m.stat!==e.stat));
    this.events.push({type:"STAT_MODIFIERS_CLEARED",targets:[...ids]});
   });
   case "copyAbility":return this.selections(e.target,x,cs=>{
    for(const c of cs){this.#copiedAbilities.push({source:x.source,target:c.id,duration:e.duration});
     this.events.push({type:"ABILITY_COPIED",source:x.source,target:c.id,duration:e.duration});}
   });
   case "copyCard":return this.selections(e.target,x,cs=>{
    for(const c of cs)this.events.push({type:"CARD_COPIED",source:x.source,target:c.id,to:e.to});
   });
   case "damageToBanish":{
    this.#damageToBanish.push({player:e.player??"opponent",duration:e.duration});
    this.events.push({type:"DAMAGE_TO_BANISH_SET",player:e.player??"opponent",duration:e.duration});
    return;}
   case "forceBlock":return this.selections(e.target,x,cs=>{
    const attacker=e.attacker?this.candidates(e.attacker,x)[0]?.id:undefined;
    for(const c of cs)this.#forcedBlocks.push({target:c.id,attacker});
    this.events.push({type:"FORCE_BLOCK_SET",targets:cs.map(c=>c.id),attacker});
   });
   case "forcePayAllGold":{
    const player=e.player==="self"?x.actor:opponent(x.actor);
    const golds=this.inZone("goldReserve",player);
    const t:Trigger[]=[];
    for(const g of golds)this.move(g,"paidGold","payGold",t);
    this.#virtualGold=this.#virtualGold.filter(v=>v.player!==player);
    this.schedule(t);
    this.events.push({type:"ALL_GOLD_FORCED_PAID",player});
    return;}
   case "gainControl":return this.selections(e.target,x,cs=>{
    for(const c of cs){c.controller=x.actor;if(e.destination&&c.zone!==e.destination)this.move(c,e.destination,"gainControl",[]);
     this.events.push({type:"CONTROL_GAINED",card:c.id,controller:x.actor,duration:e.duration});}
   });
   case "grantToNextPlayed":{
    this.#nextPlayedGrants.push({player:e.player??"self",query:e.query,effect:e.effect,duration:e.duration});
    this.events.push({type:"GRANT_TO_NEXT_PLAYED",player:e.player??"self"});
    return;}
   case "mirrorCombatDamage":{
    this.#mirrorCombatDamage.push({player:e.player??"self",duration:e.duration});
    this.events.push({type:"MIRROR_COMBAT_DAMAGE_SET",player:e.player??"self",duration:e.duration});
    return;}
   case "modifyMillDamage":{
    this.#millDamageMods.push({player:e.player??"self",op:e.op,value:e.value,duration:e.duration});
    this.events.push({type:"MILL_DAMAGE_MODIFIED",player:e.player??"self",op:e.op,value:e.value,duration:e.duration});
    return;}
   case "discard":{
    const targetPlayer=e.player==="opponent"?opponent(x.actor):x.actor;
    const count=Math.max(0,e.count??1);
    const cs=this.inZone("hand",targetPlayer);
    if(!cs.length||count===0)return;
    const finish=(chosen:Instance[])=>{
     const t:Trigger[]=[];
     for(const c of chosen)this.move(c,"graveyard","discard",t);
     this.schedule(t);
    };
    if(e.random===true){
     const pool=[...cs],picked:Instance[]=[];
     while(picked.length<count&&pool.length){
      const idx=Math.floor(this.rand()*pool.length);
      picked.push(pool.splice(idx,1)[0]);
     }
     finish(picked);
     return;
    }
    if(count===1){
     this.choose(targetPlayer,"discard_effect",cs.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>finish([c])})));
     return;
    }
    const targetCount=Math.min(count,cs.length);
    const selected:Instance[]=[];
    const next=()=>{
     const remaining=cs.filter(c=>!selected.some(v=>v.id===c.id));
     if(!remaining.length||selected.length>=targetCount){finish(selected);return;}
     this.choose(targetPlayer,"discard_effect",remaining.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
      selected.push(c);
      if(selected.length>=targetCount)finish(selected);else next();
     }})));
    };
    next();
    return;}
   case "grantKeyword":return this.selections(e.target,x,cs=>{
    for(const c of cs)if(field.has(c.zone)){
     this.#keywordGrants.push({target:c.id,keyword:e.keyword.type,expiry:e.duration});
     if(e.keyword.type==="canAttackOnEnterPlay")c.ready=true;
     this.events.push({type:"KEYWORD_GRANTED",card:c.id,keyword:e.keyword.type,until:e.duration,source:x.source});
    }
   });
   case "modifyStat":return this.selections(e.target,x,cs=>{
    x.vars={...x.vars,lastTarget:cs.length===1?cs[0].id:undefined};
    const stat=(e.stat??"strength") as "strength"|"cost";
    const sampled=sampledStrength(e);
    const op=(sampled?"add":e.op??"add") as "add"|"set";
    for(const c of cs)if(field.has(c.zone)||(stat==="cost"&&c.zone==="hand")){
     // DAR PB pp.9 and 37: double current strength once, not the printed
     // value or a live multiplier applied again to subsequent modifiers.
     const amount=!sampled?e.value:e.op==="multiply"?this.strength(c.id):
      [...this.cards.values()].filter(v=>this.match(v,e.value.query,x.actor,x.source)).length;
     const expiry=sampled?"startOfFinalPhase":e.duration??"endOfTurn";
     this.#buffs.push({target:c.id,stat,op,amount,expiry,source:x.source});
     this.events.push({type:stat==="cost"?"COST_MODIFIED":"STRENGTH_MODIFIED",card:c.id,stat,op,amount,until:expiry});
    }
   });
   case "selectCards":return this.selections(e.target,x,cs=>{
    if(e.bindAs)x.vars={...(x.vars??{}),[e.bindAs]:cs.map(c=>c.id)};
    if(e.then)this.effect(e.then,x);
   });
   case "revealCards":return this.selections(e.target,x,cs=>{
    for(const c of cs)this.events.push({type:"CARD_REVEALED",card:c.id,actor:x.actor});
    if(e.then)this.effect(e.then,x);
   });
   case "nameValue":{
    const names=new Set<string>();
    for(const c of this.#namingCatalog)if(c.identity.cardType!==e.excludeCardType)names.add(c.identity.name);
    this.choose(x.actor,"name_card",[...names].sort().map(name=>({
     value:"name:"+name,label:name,run:()=>{
      const child=structuredClone(e.then);
      const query=child.type==="if"?child.condition.query:child.then.target.query;
      query.nameEquals=name;
      this.effect(child,x);
     }
    })));
    return;
   }
   case "payCostOrFail":{
    const who=e.player==="opponent"?opponent(x.actor):x.actor;
    if(this.canPay([e.cost],{...x,actor:who})){this.pay([e.cost],{...x,actor:who},()=>{});}
    else if(e.onFail){this.effect(e.onFail,x);}
    return;
   }
   case "transformCard":
   case "preventCombatDamage":
   case "reduceCombatDamageToZero":
   case "delayedTrigger":
   case "preventEvent":
   case "swapStat":
   case "redirectEffect":
    throw Error("Uncompiled effect: "+e.type);
   case "mill":{
    const players:Player[]=e.player==="allPlayers"?["p1","p2"]:e.player==="self"?[x.actor]:[opponent(x.actor)];
    const destination=e.to??"graveyard",count=countMill(e)?[...this.cards.values()].filter(v=>this.match(v,e.count.query,x.actor,x.source)).length:
     sourceMill(e)?x.vars?.sourceStrength??this.strength(x.source):e.count;
    for(const p of players)for(const c of this.inZone("deck",p).slice(0,count))this.move(c,destination,destination==="banish"?"mill_banish":"mill",[]);
    return;
   }
   case "move":{
    const execute=(cs:Instance[])=>{
    if(publicTwoCardShuffle(e)) for(const c of cs)this.events.push({type:"GRAVEYARD_CARD_REVEALED",card:c.id});

    if(e.isDestroy){this.destroyBatch(cs,e.to,x);return;}
    const t:Trigger[]=[];const before=[...this.cards.values()].map(z=>({...z}));const deckOwners=new Set<Player>();let movedCount=0;
    for(const c of cs)if(this.move(c,e.to,e.position==="shuffle"?"shuffle":"effect",t,before)){
     movedCount++;
     if(e.to==="deck"){
     if(e.position==="shuffle")deckOwners.add(c.owner);
     if(e.position==="top"){const a=[...this.cards.values()];this.cards.clear();this.cards.set(c.id,c);for(const y of a)if(y.id!==c.id)this.cards.set(y.id,y);}
     if(e.position==="bottom"){this.cards.delete(c.id);this.cards.set(c.id,c);}
     }
    }
    if(typeof e.bindCountAs==="string"){
     x.countBindings??={};x.countBindings[e.bindCountAs]=movedCount;
    }
    for(const p of deckOwners)this.shuffle(p);this.schedule(t);
    };
    if(!publicTwoCardShuffle(e)){
     if(e.isDestroy===true&&e.target?.mode==="choose"){
      const eligible=this.candidates(e.target,x).filter(c=>!this.blocked(c,e.to??"graveyard","destroy"));
      return this.selections(e.target,x,execute,false,eligible);
     }
     return this.selections(e.target,x,execute);
    }
    const candidates=this.candidates(e.target,x).filter(c=>!this.blocked(c,"deck","shuffle"));
    const option=(c:Instance,run:()=>void)=>({value:c.id,label:this.d(c).identity.name,run});
    if(candidates.length<2){
     if(candidates.length===1&&e.shortfall==="allAvailable")
      this.choose(x.actor,"target",[option(candidates[0],()=>execute(candidates))]);
     return;
    }
    this.choose(x.actor,"target",candidates.map(first=>option(first,()=>{
     this.choose(x.actor,"target",candidates.filter(second=>second.id!==first.id).map(second=>option(second,()=>execute([first,second]))));
    })));
    return;
   }
   case "playCard":{
    if(e.payCost===true&&validDelayedBanish(e.modifications)){
     const cards=this.candidates(e.target,x).filter(c=>c.owner===x.actor&&!this.blocked(c,"pending","play")&&
      this.canPay(this.goldCost(c),{actor:x.actor,source:c.id,costUsage:"play"}));
     const fail=()=>this.shuffle(x.actor);
     if(!cards.length){fail();return;}
     this.choose(x.actor,"search_deck",[
      ...cards.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
       this.events.push({type:"DECK_SEARCH_REVEALED",card:c.id,actor:x.actor,source:x.source});
       this.shuffle(x.actor,c.id);this.#delayedBanish.set(c.id,this.#turnSeq);this.play(c,x.actor);
      }})),
      {value:"fail",label:"No encontrar un Aliado",run:fail},
     ]);return;
    }
    return this.selections(e.target,x,cs=>{const t:Trigger[]=[];for(const c of cs)this.move(c,e.destination,"put_in_play_without_cost",t);this.schedule(t);});
   }
   case "gainLinkedControl":return this.selections(e.target,x,cs=>{
    const c=cs[0];if(!c||!source||!field.has(source.zone)||!field.has(c.zone))return;
    this.#links.set(source.id+":"+e.binding,{id:c.id,controller:c.controller});
    this.move(c,e.destination,"gain_control",[],undefined,x.actor);c.ready=false;
   });
   case "restoreLinkedControl":{
    const link=x.links?.[e.binding]; if(x.links)delete x.links[e.binding];
    const c=link&&this.cards.get(link.id);if(c&&field.has(c.zone))this.move(c,e.destination,"restore_linked_control",[],undefined,link.controller);return;
   }
   case "annulAbility":{
    return this.selections(e.target,x,cs=>{
     const selected=cs.length===1?cs[0].id:undefined;
     x.vars={...x.vars,lastTarget:selected,annulledCard:selected};
     for(const c of this.cards.values())if(field.has(c.zone)&&cs.some(named=>c.id===named.id||e.includeCopies&&N(this.d(c).identity.name)===N(this.d(named).identity.name))){
      if(e.duration==="permanent")c.silenced=true;
      else c.silencedUntilFinal=true;
      this.events.push({type:"ABILITY_SILENCED",card:c.id,until:e.duration==="permanent"?"permanent":"start_of_final"});
     }
    });}
   case "annulPendingAction":{
    const target=x.eventCard && this.cards.get(x.eventCard);
    if(target?.zone==="pending"&&target.id===this.#currentPlay&&!this.keyword(target,"cannotBeCountered")){
     this.#cancelled.add(target.id);this.events.push({type:"PLAY_COUNTERED",card:target.id,by:x.source});
    }return;}
   default:throw Error("Efecto sin ejecutor: "+e.type);
  }
 }
 private destroyBatch(affected:Instance[],to:string,x:Context,after?:Task){
  const start=affected.map(c=>({id:c.id,zone:c.zone}));
  const prevented=new Set<string>();
  const positional=()=>[...this.cards.values()].map(z=>({...z}));
  const finish=()=>{
    const before=positional(), triggers:Trigger[]=[];
    // Decide all destruction outcomes against the same state. Removing an aura's
    // source earlier in map iteration must not change the rest of this batch.
    const batch=start.flatMap(v=>{
     const inst=this.cards.get(v.id);
     if(!inst||inst.zone!==v.zone||prevented.has(inst.id))return [];
     if(this.blocked(inst,to,"destroy")){
      this.events.push({type:"MOVE_PREVENTED",card:inst.id,reason:"destroy",from:inst.zone,to});
      return [];
     }
     return [inst];
    });
    const initialZones=new Map(start.map(v=>[v.id,v.zone]));
    for(const inst of batch)if(initialZones.get(inst.id)===inst.zone)this.move(inst,to,"destroy",triggers,before,undefined,true);
    if(after)this.#jobs.unshift(after);
   this.scheduleSimultaneousExits(triggers);
  };
  const candidatesFor=(victim:Instance)=>[...this.cards.values()].flatMap(c=>{
    if(this.silent(c)||!field.has(c.zone))return [];
    return this.defa(c).flatMap(a=>{
     if(a.kind!=="replacement"||a.replacesEvent!=="onDestroyed"||!A(a.activeZones).some(z=>this.z(c,z)))return [];
     const filter=a.eventFilter?.cardQuery??{};
     if(filter.isOther&&c.id===victim.id||!this.match(victim,filter,c.controller))return [];
     const cx:Context={actor:c.controller,source:c.id,eventCard:victim.id,eventDest:to,ability:a.id,before:positional()};
     return this.condition(a.condition,cx)&&this.canPay(A(a.costs),cx)?[{c,a,cx}]:[];
    });
   });
   if(x.labStepwise&&this.#labResponseFlow){
    const settle=()=>{this.#labProtections.clear();finish();};
    const allOptions=()=>start.flatMap(({id,zone})=>{
      const v=this.cards.get(id);
      if(!v||v.zone!==zone||!field.has(v.zone)||prevented.has(id)||this.blocked(v,to,"destroy"))return [];
      return candidatesFor(v).filter(o=>o.c.controller===v.controller).map(o=>({...o,v}));
    });
    const offer=(defender:Player,continued=false)=>{
      const opts=allOptions().filter(o=>o.v.controller===defender);
      if(!opts.length&&!continued){settle();return;}
      const keys=new Map(opts.map(o=>[o.c.id+":"+o.a.id,o]));
      this.choose(defender,continued?"lab_prevention_followup":"lab_prevention_source",[
       {value:"pass",label:continued?"Pasar y resolver el efecto":"No activar y resolver",run:settle},
       ...[...keys].map(([key,o])=>({value:key,label:"Usar "+this.d(o.c).identity.name,run:()=>{
        this.choose(defender,"lab_prevention_target",opts.filter(t=>t.c.id===o.c.id&&t.a.id===o.a.id).map(t=>({
         value:t.v.id,label:this.d(t.v).identity.name+" ("+t.v.id+")",run:()=>{
          this.events.push({type:"ABILITY_ACTIVATED",card:t.c.id,id:t.a.id,actor:defender});
          this.pay(A(t.a.costs),t.cx,()=>{
           this.#labProtections.set(t.v.id,"pending");
           this.choose(opponent(defender),"lab_prevention_checkpoint",[{value:"pass",label:"Continuar sin cancelar",run:()=>{
            prevented.add(t.v.id);
            this.#labProtections.set(t.v.id,"confirmed");
            this.events.push({type:"MOVE_PREVENTED",card:t.v.id,reason:"destroy",preventionSource:t.c.id,ability:t.a.id,cause:x.source});
            offer(defender,true);
           }}]);
          });
         }
        })));
       }}))
      ]);
    };
    const first=allOptions()[0];
    if(first)offer(first.v.controller);else settle();
    return;
   }
   if(x.labStepwise){
    const targets=affected.filter(v=>field.has(v.zone)&&!this.blocked(v,to,"destroy"));
    const options=targets.flatMap(v=>candidatesFor(v).filter(o=>o.c.controller===v.controller).map(o=>({...o,v})));
    const complete=()=>this.choose(x.actor,"lab_finish_destruction",[{value:"resolve",label:"Resolver la destrucción",run:finish}]);
    if(!options.length){complete();return;}
    // Curated lab seed: one defending controller and one prevention.
    const defender=options[0].v.controller;
    const sources=new Map(options.filter(o=>o.v.controller===defender).map(o=>[o.c.id+":"+o.a.id,o]));
    this.choose(defender,"lab_prevention_source",[
      {value:"pass",label:"No prevenir",run:complete},
      ...[...sources].map(([key,o])=>({value:key,label:"Usar "+this.d(o.c).identity.name,run:()=>{
        this.choose(defender,"lab_prevention_target",options.filter(t=>t.c.id===o.c.id&&t.a.id===o.a.id&&t.v.controller===defender).map(t=>({
          value:t.v.id,label:this.d(t.v).identity.name+" ("+t.v.id+")",run:()=>{
            this.events.push({type:"ABILITY_ACTIVATED",card:t.c.id,id:t.a.id,actor:defender});
            this.pay(A(t.a.costs),t.cx,()=>{
              this.choose(opponent(defender),"lab_prevention_checkpoint",[{value:"pass",label:"Continuar sin cancelar",run:()=>{
                prevented.add(t.v.id);
                this.events.push({type:"MOVE_PREVENTED",card:t.v.id,reason:"destroy",preventionSource:t.c.id,ability:t.a.id,cause:x.source});
                complete();
              }}]);
            });
          }
        })));
      }}))
    ]);return;
   }
   const step=(idx:number)=>{
   if(idx===start.length){finish();return;}
   const victim=this.cards.get(start[idx].id);
   if(!victim||victim.zone!==start[idx].zone||!field.has(victim.zone)||this.blocked(victim,to,"destroy")){step(idx+1);return;}
   const candidates=candidatesFor(victim);
   if(!candidates.length){step(idx+1);return;}
   // Only the defending controller is allowed to choose in this implemented prevention family.
   this.choose(victim.controller,"destruction_prevention",[
    {value:"pass",label:"No prevenir",run:()=>step(idx+1)},
    ...candidates.map(({c,a,cx})=>({value:c.id+":"+a.id,label:this.d(c).identity.name,run:()=>this.pay(A(a.costs),cx,()=>{
     prevented.add(victim.id);
     this.events.push({type:"MOVE_PREVENTED",card:victim.id,reason:"destroy",preventionSource:c.id,ability:a.id,cause:x.source});
     step(idx+1);
    })}))
   ]);
  };
  step(0);
 }
 private playCosts(c:Instance,host?:Instance):J[]{
  const d=this.d(c);
  if(c.zone!=="graveyard"||!d.rules.playRules.playableFrom)return this.goldCost(c,host);
  if(!cemeterySpellRoute(d))throw Error("Ruta de Cementerio sin contrato de pago.");
  const route=d.rules.playRules.playableFrom[0];
  const price=route.extraCosts.find((cost:J)=>cost.type==="payGold");
  // This route encodes the same base price once. Its self-banish is a
  // destination, not a second move before the spell is even pending.
  return this.goldCost(c,host,price.amount);
 }
 private goldCost(c:Instance,host?:Instance,basePrice=this.d(c).printed.cost??0):J[]{
  const card=this.d(c);
  if(card.identity.cardType==="Oro")return [];
  let reduction=0;
  if(equipmentProfile(card)&&host)for(const source of this.cards.values()){
   if(source.controller!==c.controller||this.silent(source)||!field.has(source.zone))continue;
   for(const a of this.defa(source)){
    if(a.kind!=="continuous"||!A(a.activeZones).some(z=>this.z(source,z)))continue;
    for(const e of nodes(a))if(e.type==="weaponPlayDiscount"&&this.match(host,e.query,source.controller,source.id))reduction+=e.amount;
   }
  }
  let cost=Math.max(0,basePrice-reduction);
  for(const x of this.#buffs)if(x.target===c.id&&x.stat==="cost")cost=x.op==="set"?x.amount:cost+x.amount;
  return [{type:"payGold",amount:Math.max(0,cost)}];
 }
 private affordableWeaponHosts(c:Instance,p:Player){
  return this.weaponHosts().filter(host=>this.canPay(this.goldCost(c,host),{actor:p,source:c.id,costUsage:"play"}));
 }
 private isUniqueConflict(c:Instance){return this.d(c).rules.playRules.uniqueInPlay&&[...this.cards.values()].some(x=>x.id!==c.id&&field.has(x.zone)&&x.controller===c.controller&&N(this.d(x).identity.name)===N(this.d(c).identity.name));}
 private activeWindow(c:Instance,a:Ability,p:Player){
  if(!A(a.activeZones).some(z=>this.z(c,z))||this.silent(c))return false;
  if(this.#phase==="VIGIL"&&p!==this.#turn)return false;
  const phase=this.#phase==="VIGIL"?"Vigilia":this.#phase==="TALISMAN_WAR"?"GuerraDeTalismanes":this.#phase==="FINAL"?"Final":this.#phase==="DECLARE_ATTACK"?"Ataque":this.#phase==="DECLARE_BLOCK"?"Bloqueo":null;
  if(!A(a.allowedPhases).includes(phase))return false;
  if(a.canonicalWindows?.some((w:J)=>w.sourceLabel===phase&&w.turnScope==="acting_player")&&this.#turn!==p)return false;
  if(a.onlyOwnTurn===true&&this.#turn!==p)return false;
  if(c.controller!==p&&!this.allowsOtherController(a.condition))return false;
  const x:Context={actor:p,source:c.id,costUsage:"activate"};
  // A source leaving play to pay the activation cannot be the only
  // remaining mandatory target in play (DAR PB pp.24–25, FAQ Sep 2023 p.10).
  const target=a.effect?.target;
  if(target?.mode==="choose"&&target.min>0&&!target.optional&&A(target.query?.zones).every(z=>field.has(z)||z==="field")&&
   A(a.costs).some(cost=>["banishCard","destroyCard"].includes(cost.type)&&cost.target?.mode==="ref"&&cost.target.ref?.type==="self")&&
   this.candidates(target,x).filter(v=>v.id!==c.id).length<target.min)return false;
  const canPay=a.selectEffectTargetBeforeCost?this.lockableTargets(a,x).length>0:this.canPay(A(a.costs),x);
  return this.condition(a.condition,x)&&this.effectAvailable(a.effect,x)&&canPay&&
    (a.limit?.maxPerTurn===undefined||(this.#used.get(this.limitKey(c,a,p))??0)<a.limit.maxPerTurn);
 }
 private lockableTargets(a:Ability,x:Context){
  return this.candidates(a.effect.target,x).filter(c=>!this.blocked(c,"deck","shuffle")&&this.canPay(A(a.costs),{...x,effectTarget:c.id}));
 }
 private allowsOtherController(x:J):boolean{return !!x&&(x.type==="isSourceController"&&x.expected===false||A(x.conditions).some(y=>this.allowsOtherController(y)));}
 getLegalActions(p:Player):Action[]{
  if(this.#winner)return [];
  if(this.#pending)return this.#pending.actor===p?this.#pending.options.map(o=>({type:"CHOOSE",value:o.value})): [];
  if(this.#jobs.length)return [];
  if(this.#phase==="VIGIL"||this.#phase==="TALISMAN_WAR"){
   const out:Action[]=[];
   const war=this.#phase==="TALISMAN_WAR";
   if(war&&p!==this.#warPriority)return out;
   if(!war&&this.#labHandTest){
    if(this.inZone("deck",p).length)out.push({type:"LAB_DRAW"});
    if(p===this.#turn)out.push({type:"LAB_FINISH_HAND"});
   }
   if((war&&p===this.#warPriority)||(!war&&p===this.#turn)){
    out.push({type:war?"PASS_WAR":"ADVANCE"});
    const cemetery=this.inZone("graveyard",p).filter(c=>c.owner===p&&this.d(c).rules.playRules.playableFrom&&cemeterySpellRoute(this.d(c)));
    for(const c of [...this.inZone("hand",p),...cemetery])if((!war||this.d(c).identity.cardType==="Talisman")&&
      (this.d(c).identity.cardType!=="Talisman"||!this.hasRestriction("cannotPlayCardType",p))&&
      (this.d(c).rules.playRules.playCondition?.type!=="hasSameRaceAllies"||this.condition(this.d(c).rules.playRules.playCondition,{actor:p,source:c.id}))&&
      (!A(this.d(c).rules.playRules.allowedPhases).length||A(this.d(c).rules.playRules.allowedPhases).includes(war?"GuerraDeTalismanes":"Vigilia"))&&
      !this.d(c).rules.playRules.responseToEvents&&!this.isUniqueConflict(c)&&
      !(this.d(c).identity.cardType==="Oro"&&(!this.#vigilGoldOpen||this.#goldPlayed.has(p)))&&
      (equipmentProfile(this.d(c))?this.affordableWeaponHosts(c,p).length>0:
      this.canPay(this.playCosts(c),{actor:p,source:c.id,costUsage:"play"})&&
      this.defa(c).filter(a=>a.kind==="resolution").every(a=>this.effectAvailable(a.effect,{actor:p,source:c.id,ability:a.id,costUsage:"play"}))))out.push({type:"PLAY",card:c.id});
   }
   for(const c of this.cards.values())for(const a of this.defa(c))if(a.kind==="activated"&&this.activeWindow(c,a,p))out.push({type:"ACTIVATE",card:c.id,ability:a.id});
   return out;
  }
  if(this.#phase==="DECLARE_ATTACK"&&p===this.#turn){
   if(this.hasRestriction("cannotDeclareAttack",p)||this.#attackers.length&&this.hasRestriction("cannotDeclareOtherAttackers",p))return [{type:"ADVANCE"}];
   return [{type:"ADVANCE"},...this.inZone("defense",p).filter(c=>this.d(c).identity.cardType==="Aliado"&&c.ready&&!this.keyword(c,"cannotAttack")&&!this.#attackers.includes(c.id)).map(c=>({type:"ATTACK",card:c.id}))];
  }
  if(this.#phase==="DECLARE_BLOCK"&&p===opponent(this.#turn)){
   if(this.hasRestriction("cannotDeclareBlock",p))return [{type:"ADVANCE"}];
   const out:Action[]=[{type:"ADVANCE"}];
   for(const a of this.#attackers){const x=this.cards.get(a)!;if(this.#blocks.has(a)||this.keyword(x,"unblockable"))continue;
    const restriction=!this.silent(x)&&A(this.d(x).rules.keywords).find(k=>reviewedBlockerFilter(this.d(x),k));
    for(const b of this.inZone("defense",p))if(this.d(b).identity.cardType==="Aliado"&&b.ready&&!this.keyword(b,"cannotBlock")&&
     (!restriction||!this.match(b,restriction.filter,x.controller))&&![...this.#blocks.values()].includes(b.id))out.push({type:"BLOCK",card:b.id,target:a});
   }return out;
  }
  return p===this.#turn?[{type:"ADVANCE"}]:[];
 }
 dispatch(p:Player,a:Action){
  if(!this.getLegalActions(p).some(x=>x.type===a.type&&x.card===a.card&&x.ability===a.ability&&x.value===a.value&&x.target===a.target))
   throw Error("Acción no ofrecida por el motor.");
  if(this.#phase==="VIGIL"&&p===this.#turn&&["PLAY","ACTIVATE","ADVANCE"].includes(a.type)){
   if(this.#vigilGoldOpen){this.#vigilGoldOpen=false;this.events.push({type:"OPENING_GOLD_WINDOW_CLOSED",player:p});}
  }
  if(this.#phase==="TALISMAN_WAR"&&(a.type==="PLAY"||a.type==="ACTIVATE")) {
   this.#warPasses=0;this.#warPriority=opponent(p);
  }
  if(a.type==="LAB_DRAW"){
   this.move(this.inZone("deck",p)[0]!,"hand","lab_draw",[]);
  }else if(a.type==="LAB_FINISH_HAND"){
   this.#phase="FINAL";this.events.push({type:"PHASE_STARTED",phase:"FINAL",turn:this.#turn});this.startFinal();this.advance();
  }else if(a.type==="PASS_WAR"){
   this.events.push({type:"PRIORITY_PASSED",actor:p,phase:this.#phase});
   this.#warPasses++;this.#warPriority=opponent(p);
   if(this.#warPasses===2){this.#warPriority=null;this.advance();}
  }else if(a.type==="CHOOSE"){
   const pending=this.#pending!;const o=pending.options.find(x=>x.value===a.value)!;this.#pending=null;
   this.events.push({type:"DECISION_RESOLVED",actor:p,kind:pending.key,value:o.value});o.run();
  }else if(a.type==="PLAY")this.play(this.cards.get(a.card!)!,p);
  else if(a.type==="ACTIVATE"){
   const c=this.cards.get(a.card!)!, ab=this.defa(c).find(z=>z.id===a.ability)!;
   const k=this.limitKey(c,ab,p), x:Context={actor:p,source:c.id,ability:ab.id,costUsage:"activate"};
   const run=(chosen?:Instance, chosenPair?:Instance[])=>{
    const paidContext={...x,effectTarget:chosen?.id};
    this.pay(A(ab.costs),paidContext,()=>{
     this.#used.set(k,(this.#used.get(k)??0)+1);
     this.events.push({type:"ABILITY_ACTIVATED",actor:p,card:c.id,id:ab.id});
     if(chosenPair){
      this.#jobs.unshift(()=>{
       const allowed=new Set(this.candidates(ab.effect.target,x).filter(z=>z.owner===p&&!this.blocked(z,"deck","shuffle")).map(z=>z.id));
       const targets=chosenPair.filter(z=>allowed.has(z.id));
       for(const z of targets)this.events.push({type:"GRAVEYARD_CARD_REVEALED",card:z.id});
       const t:Trigger[]=[];
       if(targets.filter(z=>this.move(z,"deck","shuffle",t)).length)this.shuffle(p);
       this.schedule(t);
      });
      return;
     }
     if(!chosen){
      const resolve=()=>this.runEffects(ab,x);
      if(this.d(c).id===17&&ab.id==="kilgharrah_draw")this.kilgharrahResponse(c,p,resolve);
      else resolve();
      return;
     }
     // Only Aqueloo's validated one-target shuffle is supported by this profile.
     this.#jobs.unshift(()=>{
      if(!this.candidates(ab.effect.target,x).some(z=>z.id===chosen.id))return;
      const t:Trigger[]=[];
      if(this.move(chosen,"deck","shuffle",t))this.shuffle(chosen.owner);
      this.schedule(t);
     });
    });
   };
   if(milanoLockedPair(this.d(c),ab)){
    const candidates=this.lockableTargets(ab,x).filter(z=>z.owner===p);
    const options=(remaining:Instance[],next:(z:Instance)=>void)=>remaining.map(z=>({value:z.id,label:this.d(z).identity.name,run:()=>next(z)}));
    this.choose(p,"effect_target_before_cost",options(candidates,first=>{
     const rest=candidates.filter(z=>z.id!==first.id);
     if(!rest.length){run(undefined,[first]);return;}
     this.choose(p,"effect_target_before_cost",options(rest,second=>run(undefined,[first,second])));
    }));
   }else if(ab.selectEffectTargetBeforeCost)this.choose(p,"effect_target_before_cost",this.lockableTargets(ab,x)
    .map(t=>({value:t.id,label:this.d(t).identity.name,run:()=>run(t)})));
   else run();
  }else if(a.type==="ATTACK"){
   const c=this.cards.get(a.card!)!;this.#attackers.push(c.id);this.move(c,"attack","declare_attack",[]);c.ready=false;
   this.events.push({type:"ATTACK_DECLARED",card:c.id});this.schedule([...this.triggers(c,"onDeclareAttack",{eventCard:c.id}),...this.triggers(c,"onMoveToAttack",{eventCard:c.id})]);
  }else if(a.type==="BLOCK"){this.#blocks.set(a.target!,a.card!);this.events.push({type:"BLOCK_DECLARED",card:a.card,target:a.target});const atk=this.cards.get(a.target!);this.schedule([...this.triggers(this.cards.get(a.card!)!,"onDeclareBlock",{eventCard:a.card}),...(atk?this.triggers(atk,"onBeingBlocked",{eventCard:a.card}):[])]);}
  else this.advance();
  this.drain();
  return this.state;
 }
 private kilgharrahResponse(dragon:Instance,controller:Player,resolve:Task){
  const rival=opponent(controller);
  const available=this.inZone("hand",rival).filter(c=>arturoVsKilgharrah(this.d(c))&&
   this.canPay(this.goldCost(c),{actor:rival,source:c.id,costUsage:"play"}));
  if(!available.length){resolve();return;}
  this.choose(rival,"kilgharrah_ability_response",[
   {value:"pass",label:"Pasar",run:resolve},
   ...available.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
    this.pay(this.goldCost(c),{actor:rival,source:c.id,costUsage:"play"},()=>{
     this.move(c,"pending","play_response",[]);this.#currentPlay=c.id;
     this.events.push({type:"CARD_PLAYED",card:c.id,actor:rival});
     this.#jobs.unshift(()=>{
      if(this.#cancelled.delete(c.id)){
       this.move(c,"graveyard","countered",[]);this.#currentPlay=null;resolve();return;
      }
      this.events.push({type:"ACTIVATION_CANCELLED",card:dragon.id,id:"kilgharrah_draw",actor:rival});
      const finish=()=>{this.move(c,"graveyard","spell_resolved",[]);this.#currentPlay=null;};
      const x:Context={actor:rival,source:c.id};
      const shuffle=this.defa(c)[0].effect.steps[1].then;
      const choices=this.candidates(shuffle.target,x).filter(z=>z.owner===rival&&!this.blocked(z,"deck","shuffle"));
      if(!choices.length){finish();return;}
      this.choose(rival,"arturo_optional_shuffle",[
       {value:"pass",label:"Pasar",run:finish},
       ...choices.map(z=>({value:z.id,label:this.d(z).identity.name,run:()=>{
        this.events.push({type:"GRAVEYARD_CARD_REVEALED",card:z.id});
        const t:Trigger[]=[];
        if(this.move(z,"deck","shuffle",t))this.shuffle(z.owner);
        finish();this.schedule(t);
       }})),
      ]);
     });
     this.playedCardWindow(c,rival);
    });
   }})),
  ]);
 }
 private play(c:Instance,p:Player,weaponHost?:string){
  const d=this.d(c);const x:Context={actor:p,source:c.id,eventCard:c.id,costUsage:"play"};
  const fromCemetery=c.zone==="graveyard"&&cemeterySpellRoute(d);
  if(equipmentProfile(d)&&!weaponHost){
   this.choose(p,"weapon_host",this.affordableWeaponHosts(c,p).map(h=>({value:h.id,label:this.d(h).identity.name,run:()=>this.play(c,p,h.id)})));
   return;
  }
  this.pay(this.playCosts(c,weaponHost?this.cards.get(weaponHost):undefined),x,()=>{
   if(d.identity.cardType==="Oro"){
    this.#goldPlayed.add(p);const t:Trigger[]=[];this.move(c,"goldReserve","play_gold",t);this.schedule(t);return;
   }
   this.move(c,"pending","play",[]);this.#currentPlay=c.id;
   this.events.push({type:"CARD_PLAYED",card:c.id,actor:p});
   this.#jobs.unshift(()=>this.resolvePlay(c,p,weaponHost,fromCemetery));
   this.playedCardWindow(c,p);
  });
 }
 // §4.5.3 steps 4 and 5: events for playing the card are earlier
 // than annulment, which in turn is earlier than entrance.
 private playedCardWindow(c:Instance,p:Player){
  const all=[...this.cards.values()].flatMap(v=>this.triggers(v,"onCardPlayed",{eventCard:c.id})).filter(z=>{
   const f=z.ability.eventFilter??{};
   return (!f.triggeringPlayer||(f.triggeringPlayer==="self")===(z.controller===p))&&(!f.cardQuery||this.match(c,f.cardQuery,z.controller,z.source));
  });
  const counters=all.filter(z=>z.ability.effect?.type==="annulPendingAction");
  this.#jobs.unshift(()=>{
   if(this.keyword(c,"cannotBeCountered")||this.keyword(c,"cannotBeAnnulled"))return;
   const valid=counters.filter(z=>z.controller===opponent(p)&&this.condition(z.ability.condition,{actor:z.controller,source:z.source,eventCard:c.id})
    &&this.canPay(A(z.ability.costs),{actor:z.controller,source:z.source,eventCard:c.id}));
   if(valid.length===1){this.schedule(valid);return;}
   if(valid.length>1)this.choose(opponent(p),"choose_annulment",[
    {value:"pass",label:"Pasar",run:()=>{}},
    ...valid.map(z=>({value:z.source+":"+z.ability.id,label:this.d(this.cards.get(z.source)!).identity.name,
     run:()=>{const x={actor:z.controller,source:z.source,eventCard:c.id,ability:z.ability.id};
      this.events.push({type:"ABILITY_TRIGGERED",event:z.ability.event,id:z.ability.id,card:z.source});
      this.pay(A(z.ability.costs),x,()=>this.runEffects(z.ability,x));}}))
   ]);
  });
  this.schedule(all.filter(z=>z.ability.playStage==="played_trigger"));
 }
 private resolvePlay(c:Instance,p:Player,weaponHost?:string,fromCemetery=false){
  const ab=this.defa(c).filter(x=>x.kind==="resolution")[fromCemetery?1:0], x={actor:p,source:c.id,eventCard:c.id,ability:ab?.id};
  if(this.#cancelled.delete(c.id)){
   this.move(c,"graveyard","countered",[]);this.#currentPlay=null;return;
  }
  const counter=ab?.opponentCanCounter?.cost;
  const labStepwise=this.#labStepwise&&!!counter&&this.d(c).identity.cardType==="Talisman";
  const settle=()=>{
   const banish=fromCemetery||this.d(c).rules.playRules.afterResolutionTo==="banish";
   if(ab&&this.d(c).identity.cardType==="Talisman"&&(labStepwise||banish||cemeterySpellRoute(this.d(c)))){
    this.#jobs.unshift(()=>{this.move(c,banish?"banish":"graveyard","spell_resolved",[]);this.#currentPlay=null;});
    this.runEffects(ab,{...x,labStepwise});return;
   }
   this.#currentPlay=null;
   if(this.d(c).identity.cardType==="Talisman"){this.move(c,"graveyard","spell_resolved",[]);if(ab)this.runEffects(ab,x);}
   else if(weaponHost)this.equipWeapon(c,weaponHost,p);
   else{
    const t:Trigger[]=[];
    this.move(c,this.d(c).identity.cardType==="Aliado"?"defense":"support","entered_play",t);
    const gaheris=this.d(c).id===8?t.find(trigger=>trigger.ability.effect?.type==="searchDeckEquip"):undefined;
    if(this.#labCape&&gaheris){
     this.announceTrigger(gaheris);
     const otherOwn=this.weaponHosts().some(host=>host.id!==c.id&&host.controller===p);
     this.capeWindow(c,p,{
      first:otherOwn?"cape":"entry",
      resume:whenCapeFirst=>this.trigger(gaheris,true,whenCapeFirst===false&&!otherOwn?c.id:undefined),
     });
    }else{
     if(this.#labCape)this.#jobs.unshift(()=>this.capeWindow(c,p));
     this.schedule(t);
    }
   }
  };
  const canCounter=!!counter&&!this.keyword(c,"cannotBeCountered")&&this.canPay([counter],{actor:opponent(p),source:c.id});
  if(labStepwise&&!canCounter){this.choose(opponent(p),"counter_offer",[{value:"pass",label:"Pasar sin anular",run:settle}]);return;}
  if(counter&&canCounter){
   const o=opponent(p);
   this.choose(o,"counter_offer",[{value:"pass",label:"Pasar",run:settle},{value:"pay",label:"Pagar para anular",run:()=>{
    this.pay([counter],{actor:o,source:c.id},()=>{
     this.#currentPlay=null;this.move(c,"graveyard","countered_paid",[]);this.events.push({type:"PLAY_COUNTERED",card:c.id,by:o});
    });
   }}]);return;
  }
  settle();
 }
 private capeWindow(entered:Instance,playing:Player, conflict?:{first:"cape"|"entry";resume:(afterCape?:boolean)=>void}){
  // Explicit lab window: this exercises the observed rule that removal after entry
  // doesn't prevent already-captured triggers. It does not implement all FAQ precedence.
  if(!field.has(entered.zone)){conflict?.resume();return;}
  const p=opponent(playing);
  const opts=this.inZone("hand",p).filter(c=>!this.hasRestriction("cannotPlayCardType",p)&&capeProfile(this.d(c))&&A(this.d(c).rules.playRules.responseToEvents)
    .some(q=>q.filter.cardType===this.d(entered).identity.cardType)&&this.canPay(this.goldCost(c),{actor:p,source:c.id,costUsage:"play"}));
  if(!opts.length){conflict?.resume();return;}
  this.choose(p,"after_entry_lab_response",[
   {value:"pass",label:"Pasar",run:()=>conflict?.resume()},
   ...opts.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>this.pay(this.goldCost(c),{actor:p,source:c.id,costUsage:"play"},()=>{
    const a=this.defa(c)[0];const x={actor:p,source:c.id,eventCard:entered.id,ability:a.id};
    this.events.push({type:"LAB_RESPONSE_USED",card:c.id,triggeringCard:entered.id,profile:conflict?"gaheris_armament_priority":"post_entry_after_entry_triggers_only"});
    this.move(c,"pending","play_response",[]);this.#currentPlay=c.id;
    this.events.push({type:"CARD_PLAYED",card:c.id,actor:p});
    const finish=()=>{
      this.#currentPlay=null;
      if(this.#cancelled.delete(c.id)){this.move(c,"graveyard","countered",[]);return;}
      this.move(c,"graveyard","spell_resolved",[]);this.runEffects(a,x);
    };
    this.#jobs.unshift(()=>{
     if(!conflict){finish();return;}
     if(this.#cancelled.has(c.id)){finish();conflict.resume();return;}
     if(conflict.first==="cape"){this.#jobs.unshift(()=>conflict.resume(true));finish();}
     else{this.#jobs.unshift(finish);conflict.resume(false);}
    });
    this.playedCardWindow(c,p);
   })}))
  ]);
 }
 private advance(){
  const set=(s:string)=>{this.#phase=s;if(s==="VIGIL")this.#vigilGoldOpen=true;this.events.push({type:"PHASE_STARTED",phase:s,turn:this.#turn});};
  switch(this.#phase){
   case "VIGIL":this.#attackers=[];this.#blocks.clear();set("DECLARE_ATTACK");return;
   case "DECLARE_ATTACK":{const next=this.#attackers.length?"DECLARE_BLOCK":"FINAL";set(next);if(next==="FINAL")this.startFinal();return;}
   case "DECLARE_BLOCK":this.#warPriority=opponent(this.#turn);this.#warPasses=0;set("TALISMAN_WAR");return;
   case "TALISMAN_WAR":{
    set("DAMAGE_ASSIGNMENT");
    const destroy:Instance[]=[],dealt:Trigger[]=[];let damage=0;
    for(const id of this.#attackers){
     const a=this.cards.get(id)!;if(a.zone!=="attack")continue;
     const beforeDamage=damage;
     const block=this.#blocks.get(id), b=block?this.cards.get(block):undefined;
     if(b?.zone==="defense"){const aa=this.strength(a.id),bb=this.strength(b.id);if(aa>=bb)destroy.push(b);if(bb>=aa)destroy.push(a);damage+=Math.max(0,aa-bb);}
     else damage+=this.strength(a.id);
     if(damage>beforeDamage)dealt.push(...this.triggers(a,"onDealCombatDamageToDeck",{eventCard:a.id}));
    }
    this.damage(opponent(this.#turn),damage);
    if(this.#winner)return;
    this.destroyBatch([...new Set(destroy)].filter(c=>field.has(c.zone)),"graveyard",{actor:this.#turn,source:"COMBAT"},
      ()=>{
       this.#jobs.unshift(()=>{for(const c of this.inZone("attack",this.#turn))this.move(c,"defense","end_combat",[]);set("FINAL");this.startFinal();});
       this.schedule(dealt);
      });
    return;}
   case "FINAL":{
    set("DRAW");
    const draw=this.inZone("deck",this.#turn)[0];
    if(!draw&&this.#labHandTest){this.trimHand();return;}
    if(!draw){this.#winner=opponent(this.#turn);this.events.push({type:"GAME_ENDED",winner:this.#winner,reason:"empty_draw"});return;}
    this.move(draw,"hand","final_draw",[]);
    this.trimHand();
    return;}
   case "DRAW":{
    this.#enteredThisTurn.clear();this.#turnMarkers.clear();
    this.expireVirtualGold("endOfTurn");
    this.#buffs=this.#buffs.filter(x=>x.expiry!=="endOfTurn");this.#keywordGrants=this.#keywordGrants.filter(x=>x.expiry!=="endOfTurn");this.#turn=opponent(this.#turn);++this.#turnSeq;this.#used.clear();this.#goldPlayed.clear();
    if(this.hasRestriction("skipPhase")){
     for(const c of this.inZone("defense",this.#turn))c.ready=false;
     this.events.push({type:"PHASE_SKIPPED",phase:"GROUPING",turn:this.#turn});
     set("VIGIL");return;
    }
    set("GROUPING");
    for(const c of this.inZone("paidGold",this.#turn))this.move(c,"goldReserve","group_gold",[]);
    for(const c of this.inZone("defense",this.#turn))c.ready=true;
    const t=this.phaseTriggers("Agrupacion");
    this.#jobs.unshift(()=>set("VIGIL"));this.schedule(t);return;}
   default:throw Error("Fase sin transición: "+this.#phase);
  }
 }
 private phaseTriggers(phase:string){
  return [...this.cards.values()].flatMap(c=>this.triggers(c,"onPhaseStart")).filter(q=>!q.ability.eventFilter?.phase||q.ability.eventFilter.phase===phase);
 }
 private trimHand(){
  const hand=this.inZone("hand",this.#turn);
  if(hand.length<=(this.#labHandTest?4:8)){this.advance();return;}
  this.choose(this.#turn,"hand_limit_discard",hand.map(c=>({value:c.id,label:this.d(c).identity.name,run:()=>{
   this.move(c,"graveyard","hand_limit_discard",[]);this.trimHand();
  }})));
 }
 private startFinal(){
  this.expireVirtualGold("startOfFinalPhase");
  // DAR Primer Bloque §5.4 p.37 treats both duration wordings as the same boundary.
  this.#buffs=this.#buffs.filter(x=>!["startOfFinalPhase","endOfTurn"].includes(x.expiry));
  this.#keywordGrants=this.#keywordGrants.filter(x=>!TEMP_ENDS.has(x.expiry));
  for(const c of this.cards.values())if(c.silencedUntilFinal){c.silencedUntilFinal=false;this.events.push({type:"SILENCE_EXPIRED",card:c.id});}
  const triggers:Trigger[]=this.phaseTriggers("Final");
  for(const [id,turnSeq] of this.#delayedBanish){
   if(turnSeq!==this.#turnSeq)continue;
   const c=this.cards.get(id);if(c&&field.has(c.zone))this.move(c,"banish","effect",triggers);
   this.#delayedBanish.delete(id);
  }
  this.schedule(triggers);
 }
 private damage(p:Player,amount:number){
  for(let i=0;i<amount;i++){const c=this.inZone("deck",p)[0];if(c)this.move(c,"graveyard","combat_damage",[]);}
  this.events.push({type:"DAMAGE_ASSIGNED",player:p,amount});
  if(amount>0&&!this.inZone("deck",p).length){this.#winner=opponent(p);this.events.push({type:"GAME_ENDED",winner:this.#winner,reason:"castle_depleted_by_combat"});}
 }
}
