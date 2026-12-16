/**
 * Pure layer for CANONICAL additive strength auras; no card IDs, no text inference.
 * The source of a continuing ability must have effective text and occupy an active zone.
 * Stage-specific buffs, copies, explicit timestamp layers, immunity and full validation
 * belong to the caller. Never admit unsupported continuous shapes as invisible rules.
 */
export type AuraIssue = {path:string;reason:string};
type D = Record<string,unknown>;
type Rel = "self"|"opponent"|"any";
type Compare = "<"|"<="|"="|"=="|">="|">"|"!=";
type Ref = "self"|"wielder";
type Q = {
  cardType?: string|string[]; race?:string|string[]; subrace?:string|string[];
  nameEquals?:string;nameContains?:string;controller?:Rel;zones?:string[];
  isOther?:boolean;isSelf?:boolean;attachedToSelf?:boolean;attachedTo?:{isSelf?:boolean}|"self";
  hasWeaponEquipped?:boolean;hasKeyword?:string;
  cost?:{op:Compare;value:number};
  and?:Q[];or?:Q[];not?:Q;
};
type Amount = number|{type:"count";query:Q}|{type:"math";op:"*";left:{type:"count";query:Q};right:number};
type Condition = {type:"and"|"or";conditions:Condition[]}|
  {type:"not";condition:Condition}|{type:"cardInZone";card:{type:Ref};zones:string[]}|
  {type:"cardMatches";card:{type:Ref};query:Q}|{type:"countCards";query:Q;op:Compare;value:number}|
  {type:"allControlledAlliesMatch";filter:Q};
type Effect = {target:{mode:"all";query:Q}|{mode:"ref";ref:{type:Ref}}|{mode:"choose";query:Q};op?:"add"|"set"|"multiply";value:Amount};
export type CompiledStrengthAura = {
  id:string;activeZones:readonly string[]; effects:readonly Effect[];condition?:Condition;
};
export type AuraCard = {
  instanceId:string;name:string;cardType:string;race:string|null;subraces:readonly string[];
  controller:string;zone:string;printedStrength:number|null;
  printedCost?:number|null;attachedTo?:string|null;silenced?:boolean;
  hasWeaponEquipped?:boolean;keywords?:readonly string[];
  auras?:readonly CompiledStrengthAura[];
};
export type AuraContribution={sourceId:string;abilityId:string;amount:number};

const obj=(x: unknown): x is D => !!x&&typeof x==="object"&&!Array.isArray(x);
const word=(x: unknown): x is string => typeof x==="string"&&x.trim().length>0;
const integer=(x:unknown):x is number=>Number.isSafeInteger(x);
const fold=(s:string)=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase();
const normalizeZone=(s:string)=>{
  const k=fold(s).replace(/[ _-]/g,"");
  return ({defenseline:"defense",attackline:"attack",supportline:"support",goldpaid:"paidgold",exile:"banish"} as Record<string,string>)[k]??k;
};
const field = new Set(["field","attack","defense","support","goldreserve","paidgold"]);
const knownZones = new Set([...field,"hand","deck","graveyard","banish","pending","stack"]);
const CZ=new Set(["<","<=","=","==",">=",">","!="]);
const own=(o:object,k:string)=>Object.hasOwn(o,k);
const allKeys=(o:D,allowed:readonly string[],path:string,d:AuraIssue[])=>{
  for(const k of Object.keys(o)) if(!allowed.includes(k))d.push({path:path+"/"+k,reason:"Campo no implementado."});
};
function checkZones(z:unknown,p:string,d:AuraIssue[],activity=false){
  if(!Array.isArray(z)||!z.length||!z.every(a=>word(a)&&(activity?field:knownZones).has(normalizeZone(a))))
    d.push({path:p,reason:"Zona no implementada o lista vacía."});
}
function checkRef(r:unknown,p:string,d:AuraIssue[]){
  if(!obj(r)){d.push({path:p,reason:"Referencia inválida."});return;}
  allKeys(r,["type"],p,d);
  if(r.type!=="self"&&r.type!=="wielder")d.push({path:p+"/type",reason:"Solo se resuelve la fuente o el portador."});
}
function checkQuery(q:unknown,p:string,d:AuraIssue[],depth=0){
  if(!obj(q)||depth>8){d.push({path:p,reason:"Consulta inválida o demasiado profunda."});return;}
  allKeys(q,["cardType","race","subrace","nameEquals","nameContains","controller","zones","isOther","isSelf","attachedToSelf","attachedTo","hasWeaponEquipped","hasKeyword","cost","and","or","not"],p,d);
  for(const k of ["cardType","race","subrace"]){
    if(own(q,k)&&!(word(q[k])||(Array.isArray(q[k])&&q[k].length>0&&q[k].every(word))))
      d.push({path:p+"/"+k,reason:"Filtro de clasificación inválido."});
  }
  for(const k of ["nameEquals","nameContains","hasKeyword"])if(own(q,k)&&!word(q[k]))d.push({path:p+"/"+k,reason:"Filtro de nombre inválido."});
  for(const k of ["isOther","isSelf","attachedToSelf","hasWeaponEquipped"])if(own(q,k)&&typeof q[k]!=="boolean")d.push({path:p+"/"+k,reason:"Filtro de identidad inválido."});
  if(own(q,"controller")&&!["self","opponent","any"].includes(String(q.controller)))d.push({path:p+"/controller",reason:"Relación de control no implementada."});
  if(own(q,"zones"))checkZones(q.zones,p+"/zones",d);
  if(own(q,"cost")){
    if(!obj(q.cost)){d.push({path:p+"/cost",reason:"Filtro de coste impreso inválido."});}
    else {
      allKeys(q.cost,["op","value"],p+"/cost",d);
      if(!CZ.has(String(q.cost.op))||!integer(q.cost.value)||q.cost.value<0)d.push({path:p+"/cost",reason:"Comparador de coste impreso inválido."});
    }
  }
  for(const k of ["and","or"])if(own(q,k)){
    const v=q[k];
    if(!Array.isArray(v)||!v.length||v.length>16)d.push({path:p+"/"+k,reason:"Lista de predicados inválida."});
    else v.forEach((x,i)=>checkQuery(x,p+"/"+k+"/"+i,d,depth+1));
  }
  if(own(q,"not"))checkQuery(q.not,p+"/not",d,depth+1);
}
function checkCondition(v:unknown,p:string,d:AuraIssue[],depth=0){
  if(!obj(v)||depth>8){d.push({path:p,reason:"Condición inválida o demasiado profunda."});return;}
  switch(v.type){
    case "and":case "or":
      allKeys(v,["type","conditions"],p,d);
      if(!Array.isArray(v.conditions)||!v.conditions.length||v.conditions.length>16)d.push({path:p+"/conditions",reason:"Lista de condiciones inválida."});
      else v.conditions.forEach((x,i)=>checkCondition(x,p+"/conditions/"+i,d,depth+1));
      return;
    case "not": allKeys(v,["type","condition"],p,d);checkCondition(v.condition,p+"/condition",d,depth+1);return;
    case "cardInZone":
      allKeys(v,["type","card","zones"],p,d);checkRef(v.card,p+"/card",d);checkZones(v.zones,p+"/zones",d);return;
    case "cardMatches":
      allKeys(v,["type","card","query"],p,d);checkRef(v.card,p+"/card",d);checkQuery(v.query,p+"/query",d);return;
    case "countCards":
      allKeys(v,["type","query","op","value"],p,d);checkQuery(v.query,p+"/query",d);
      if(!CZ.has(String(v.op))||!integer(v.value)||v.value<0)d.push({path:p,reason:"Comparador de cantidad inválido."});return;
    case "allControlledAlliesMatch":
      allKeys(v,["type","filter"],p,d);checkQuery(v.filter,p+"/filter",d);return;
    default:d.push({path:p+"/type",reason:"Condición continua todavía no implementada."});
  }
}
function checkAmount(v:unknown,p:string,d:AuraIssue[],permitMath=true){
  if(integer(v))return;
  if(!obj(v)){d.push({path:p,reason:"Magnitud no implementada."});return;}
  if(v.type==="count"){
    allKeys(v,["type","query"],p,d);checkQuery(v.query,p+"/query",d);return;
  }
  if(permitMath&&v.type==="math"&&v.op==="*"&&obj(v.left)&&v.left.type==="count"&&integer(v.right)){
    allKeys(v,["type","op","left","right"],p,d);checkAmount(v.left,p+"/left",d,false);return;
  }
  d.push({path:p,reason:"Solo se admiten constantes, conteos y conteos por factor entero."});
}
export function strengthAuraIssues(raw:unknown):AuraIssue[]{
  const d:AuraIssue[]=[];
  if(!obj(raw)){return [{path:"",reason:"Habilidad inválida."}];}
  allKeys(raw,["id","kind","activeZones","effects","condition"],"",d);
  if(!word(raw.id))d.push({path:"/id",reason:"ID ausente."});
  if(raw.kind!=="continuous")d.push({path:"/kind",reason:"No es una habilidad continua."});
  checkZones(raw.activeZones,"/activeZones",d,true);
  if(own(raw,"condition"))checkCondition(raw.condition,"/condition",d);
  if(!Array.isArray(raw.effects)||!raw.effects.length||raw.effects.length>32){d.push({path:"/effects",reason:"Lista de efectos inválida."});return d;}
  raw.effects.forEach((e,i)=>{
    const p="/effects/"+i;
    if(!obj(e)){d.push({path:p,reason:"Efecto inválido."});return;}
    allKeys(e,["type","target","stat","op","value","duration"],p,d);
    if(e.type!=="modifyStat"||!["strength","cost"].includes(String(e.stat))||!["add","set","multiply"].includes(String(e.op))||!["whileSourceInPlay","endOfTurn"].includes(String(e.duration)))
      d.push({path:p,reason:"Solo se admite modificar fuerza aditiva mientras la fuente sigue activa."});
    if(!obj(e.target)){d.push({path:p+"/target",reason:"Selector ausente."});}
    else if(e.target.mode==="all"||e.target.mode==="choose"){
      allKeys(e.target,["mode","query","chooser","min","max","optional"],p+"/target",d);checkQuery(e.target.query,p+"/target/query",d);
    }else if(e.target.mode==="ref"){
      allKeys(e.target,["mode","ref"],p+"/target",d);checkRef(e.target.ref,p+"/target/ref",d);
    }else d.push({path:p+"/target/mode",reason:"Un aura no abre una elección de objetivo por reevaluación."});
    checkAmount(e.value,p+"/value",d);
  });
  return d;
}
export class AuraCapabilityError extends Error {
  issues:readonly AuraIssue[];
  constructor(issues:readonly AuraIssue[]){
    super("AURA_UNSUPPORTED: "+issues.map(x=>x.path+" "+x.reason).join(" | "));
    this.issues=issues;
  }
}
export function compileStrengthAura(raw:unknown):CompiledStrengthAura{
  const issues=strengthAuraIssues(raw);if(issues.length)throw new AuraCapabilityError(issues);
  return structuredClone(raw) as CompiledStrengthAura;
}
function hasZone(c:AuraCard,z:string):boolean{
 const q=normalizeZone(z), current=normalizeZone(c.zone);
 return q==="field"?field.has(current):q===current;
}
const cmp=(op:Compare,a:number,b:number):boolean=>op==="<"?a<b:op==="<="?a<=b:op===">"?a>b:op===">="?a>=b:op==="!="?a!==b:a===b;
const inLabels=(x:string|null,y:string|string[])=>x!==null&&(Array.isArray(y)?y:[y]).some(a=>fold(a)===fold(x));
function matches(c:AuraCard,q:Q,s:AuraCard):boolean{
  if(q.zones&&!q.zones.some(z=>hasZone(c,z)))return false;
  if(q.cardType&&!inLabels(c.cardType,q.cardType))return false;
  if(q.race&&!inLabels(c.race,q.race))return false;
  if(q.subrace&&!c.subraces.some(r=>inLabels(r,q.subrace!)))return false;
  if(q.nameEquals&&fold(c.name)!==fold(q.nameEquals))return false;
  if(q.nameContains&&!fold(c.name).includes(fold(q.nameContains)))return false;
  if(q.controller==="self"&&c.controller!==s.controller)return false;
  if(q.controller==="opponent"&&c.controller===s.controller)return false;
  if(q.isOther===true&&c.instanceId===s.instanceId||q.isSelf===true&&c.instanceId!==s.instanceId)return false;
  if(q.attachedToSelf!==undefined&&(c.attachedTo===s.instanceId)!==q.attachedToSelf)return false;
  if(q.attachedTo!==undefined){
   const wantSelf=q.attachedTo==="self"||(obj(q.attachedTo)&&q.attachedTo.isSelf===true);
   if(wantSelf&&c.attachedTo!==s.instanceId)return false;
  }
  if(q.hasWeaponEquipped!==undefined&&Boolean(c.hasWeaponEquipped)!==q.hasWeaponEquipped)return false;
  if(q.hasKeyword!==undefined&&!c.keywords?.includes(q.hasKeyword))return false;
  if(q.cost){
    if(!integer(c.printedCost))throw Error("AURA_STATE_INCOMPLETE: printedCost de "+c.instanceId);
    if(!cmp(q.cost.op,c.printedCost,q.cost.value))return false;
  }
  if(q.and&&!q.and.every(x=>matches(c,x,s))||q.or&&!q.or.some(x=>matches(c,x,s))||q.not&&matches(c,q.not,s))return false;
  return true;
}
function count(cards:readonly AuraCard[],q:Q,s:AuraCard):number{
  // Existing implicitly scoped counts (e.g. Belial, Lord Elfo) count cards in play.
  // A query with explicitly named zones is authoritative. An attachment relation is also in-play.
  const hasScope=(x:Q):boolean=>Boolean(x.zones || x.and?.some(hasScope) || x.or?.some(hasScope));
  return cards.filter(c=>(hasScope(q)||hasZone(c,"field"))&&matches(c,q,s)).length;
}
function ref(s:AuraCard,r:Ref,by:Map<string,AuraCard>):AuraCard|undefined{
  return r==="self"?s:s.attachedTo?by.get(s.attachedTo):undefined;
}
function met(v:Condition,s:AuraCard,cards:readonly AuraCard[],by:Map<string,AuraCard>):boolean{
  switch(v.type){
    case "and":return v.conditions.every(c=>met(c,s,cards,by));
    case "or":return v.conditions.some(c=>met(c,s,cards,by));
    case "not":return !met(v.condition,s,cards,by);
    case "cardInZone":{const c=ref(s,v.card.type,by);return !!c&&v.zones.some(z=>hasZone(c,z));}
    case "cardMatches":{const c=ref(s,v.card.type,by);return !!c&&matches(c,v.query,s);}
    case "countCards":return cmp(v.op,count(cards,v.query,s),v.value);
    case "allControlledAlliesMatch":return cards.filter(c=>c.controller===s.controller&&fold(c.cardType)==="aliado"&&hasZone(c,"field")).every(c=>matches(c,v.filter,s));
  }
}
function amount(v:Amount,cards:readonly AuraCard[],s:AuraCard):number{
 if(typeof v==="number")return v;
 if(v.type==="count")return count(cards,v.query,s);
 return count(cards,v.left.query,s)*v.right;
}
/**
 * Apply supported auras only. Caller supplies one distinct record per physical instance
 * and current controller, exact zone and effective silenced status. An additive total
 * is clamped to zero once (optional timestamp modifiers may be applied separately).
 */
export function effectiveStrength(state:readonly AuraCard[],targetId:string,contributions?:AuraContribution[]):number{
 const by=new Map(state.map(c=>[c.instanceId,c]));
 if(by.size!==state.length)throw Error("AURA_STATE_INVALID: instancias repetidas");
 const target=by.get(targetId);
 if(!target)throw Error("AURA_TARGET_ABSENT: "+targetId);
 if(!integer(target.printedStrength))throw Error("AURA_STATE_INCOMPLETE: printedStrength de "+targetId);
 let value=target.printedStrength;
 if(!hasZone(target,"field"))return Math.max(0,value);
 for(const source of state){
  if(source.silenced||!hasZone(source,"field"))continue;
  for(const ability of source.auras??[]){
   if(!ability.activeZones.some(z=>hasZone(source,z))||ability.condition&&!met(ability.condition,source,state,by))continue;
   for(const effect of ability.effects){
    const t=effect.target;
    if(t.mode==="choose")continue;
    if(t.mode==="ref"?ref(source,t.ref.type,by)?.instanceId!==targetId:!matches(target,t.query,source))continue;
    const raw=amount(effect.value,state,source);
    const delta=effect.op==="set"?raw-value:effect.op==="multiply"?value*(raw-1):raw;
    value+=delta;
    if(!integer(value))throw Error("AURA_STRENGTH_OVERFLOW: "+targetId);
    if(delta)contributions?.push({sourceId:source.instanceId,abilityId:ability.id,amount:delta});
   }
  }
 }
 return Math.max(0,value);
}
