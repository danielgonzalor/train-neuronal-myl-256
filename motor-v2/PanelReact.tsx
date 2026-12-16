import { useSyncExternalStore } from "react";

// Ejemplo de consumo, no presupone la estructura del proyecto React anfitrión.
// El transporte del anfitrión autentica al jugador y devuelve sólo su frame.
type TurnAction = {type:string;card?:string;target?:string;ability?:string;value?:string};
type Frame = {revision:number;viewer:"p1"|"p2";profile:string;legal:TurnAction[];
 state:{phase:string;counts:Record<"p1"|"p2",{deck:number;hand:number}>};events:{id:string;type:string}[]};
type Store = { getSnapshot:()=>Frame; subscribe:(listener:()=>void)=>()=>void };
export function PanelReact({store, send}:{store:Store;send:(input:{expectedRevision:number;action:TurnAction})=>void}){
 const frame=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
 return <section aria-label="Acciones del motor">
   <p>{frame.phase} · Revisión {frame.revision} · {frame.profile}</p>
   {frame.legal.map(a=><button key={JSON.stringify(a)} type="button"
     onClick={()=>send({expectedRevision:frame.revision,action:a})}>
     {[a.type,a.card,a.target,a.value].filter(Boolean).join(" · ")}
   </button>)}
   <ul aria-label="Últimos eventos confirmados">{frame.events.map(e=><li key={e.id}>{e.type}</li>)}</ul>
 </section>;
}
