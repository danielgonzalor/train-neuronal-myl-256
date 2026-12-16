/** Maps only the public V2 frame to events understood by arena/director.mjs.
 * Pass a per-frame frozen map of previously visible anchors and clones (optional).
 * Use one adapter per viewer/match; a snapshot resync creates a fresh one.
 */
export function createVisualAdapter({initialRevision=0,initialViewer,onGap}={}){
 let last=initialRevision, viewer=initialViewer;
 const seat=p=>p==="p1"?1:p==="p2"?2:undefined;
 const zones=new Map([["graveyard","grave"],["banish","banish"]]);
 return {
  project(frame,{origins=new Map(),ghosts=new Map()}={}){
   if(frame?.contract!=="myl.match.v2"||!["p1","p2"].includes(frame.viewer))return [];
   if(viewer&&viewer!==frame.viewer)return [];
   viewer=frame.viewer;
   if(frame.revision<=last)return [];
   if(frame.revision!==last+1){onGap?.(last,frame.revision);return [];}
   last=frame.revision;
   const commands=[];
   for(const e of frame.events){
    switch(e.type){
     case "BLOCK_DECLARED":commands.push({type:e.type,card:e.card,target:e.target});break;
     case "PLAY_COUNTERED":commands.push({type:e.type,card:e.card});break;
     case "MOVE_PREVENTED":commands.push({type:e.type,card:e.card});break;
     case "ZONE_CHANGED":{
      const to=zones.get(e.to),fromPoint=origins.get(e.card),publicPlayer=seat(e.owner);
      if(to&&fromPoint&&publicPlayer)commands.push({type:e.type,to,fromPoint,publicPlayer,publicMove:true,ghost:ghosts.get(e.card)});
      break;
     }
    }
   }
   return commands;
  },
 };
}
