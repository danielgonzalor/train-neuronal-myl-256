// Framework-neutral subscription store. Treat each frame as immutable in React.
export function createArenaStore(initial){
 let latest=initial;
 const listeners=new Set();
 return Object.freeze({
  getSnapshot:()=>latest,
  subscribe:(listener)=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  publish:(incoming)=>{
   if(!incoming||incoming.contract!=="myl.match.v2"||incoming.viewer!==latest.viewer||incoming.revision<=latest.revision)return false;
   if(incoming.revision!==latest.revision+1)return false; // fetch an authorized full resync, do not replay missing events
   latest=incoming;
   for(const l of [...listeners])l();
   return true;
  }
 });
}
