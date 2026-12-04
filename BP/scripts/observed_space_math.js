import {cellKey,neighbours,isAir} from './perception_math.js';
export const SPACE_MAX_CELLS=4096, SPACE_MAX_BYTES=1024*1024;
// Working set only: no persistent keys and no parallel world-memory store.
export function createObservedSpace({maxCells=SPACE_MAX_CELLS,maxBytes=SPACE_MAX_BYTES}={}) {
  const cells=new Map(),protectedKeys=new Map();let bytes=0;const evictedDimensions=new Set();
  const key=(dim,p)=>`${dim}:${cellKey(p)}`;
  const size=r=>JSON.stringify(r).length*2;
  function put(r){
    const k=key(r.dimension,r.cell),old=cells.get(k),cost=size(r);
    if(cost>maxBytes)return false;
    while(cells.size+(old?0:1)>maxCells || bytes-(old?size(old):0)+cost>maxBytes){
      const victim=[...cells.keys()].find(v=>v!==k&&!protectedKeys.has(v));
      if(!victim)return false;
      evictedDimensions.add(cells.get(victim).dimension);bytes-=size(cells.get(victim));cells.delete(victim);
    }
    if(old)bytes-=size(old);cells.set(k,r);bytes+=cost;return true;
  }
  function protect(d,p,owner='external'){const k=key(d,p),owners=protectedKeys.get(k)||new Set();owners.add(owner);protectedKeys.set(k,owners);}
  function release(d,p,owner='external'){const k=key(d,p),owners=protectedKeys.get(k);if(owners){owners.delete(owner);if(!owners.size)protectedKeys.delete(k);}}
  return {
    put, cells, protect,release,
    read(d,p){return cells.get(key(d,p))||{state:'UNKNOWN',reason:'unobserved-or-evicted',observedAt:null,lastConfirmedAt:null,source:null,dimension:d,revision:null,cell:p};},
    stats(){return {cells:cells.size,bytes,maxCells,maxBytes};},
    recordRay({air=[],surfaces=[],dimension,revision,sampleTick,at=0,source,eye,protect:keep=false,owner='external'}){
      let added=0,airAdded=0,surfaceAdded=0,confirmed=0,partial=false;const unprocessed=[];
      for(const item of [...air.map(cell=>({cell,typeId:'minecraft:air',kind:'air'})),...surfaces.map(s=>({...s,kind:'surface'}))]){
        const old=cells.get(key(dimension,item.cell));
        const rec={...item,observedAt:old?.observedAt??at,lastConfirmedAt:at,sampleTick,source,state:'OBSERVED',dimension,revision,eye:{...eye}};
        if(put(rec)){confirmed++;if(!old){added++;if(item.kind==='air')airAdded++;else surfaceAdded++;}if(keep)protect(dimension,item.cell,owner);}else {partial=true;unprocessed.push(item);}
      }
      return {added,airAdded,surfaceAdded,confirmed,partial,unprocessed};
    },
    frontier(dimension,{pending=[],blocked=new Map(),visited=new Set()}={}){
      const pendingKeys=new Set(pending.map(cellKey)),out=[];
      for(const r of cells.values()){
        if(r.dimension!==dimension||r.state!=='OBSERVED'||!isAir(r.typeId))continue;
        const unknown=neighbours(r.cell).filter(p=>cells.get(key(dimension,p))?.state!=='OBSERVED');
        if(!unknown.length&&!pendingKeys.has(cellKey(r.cell)))continue;
        const k=cellKey(r.cell),reason=blocked.get(k);
        out.push({...r,state:reason?'blocked':pendingKeys.has(k)||visited.has(k)?'acquisition-incomplete':'unvisited',reason:reason|| (pendingKeys.has(k)?'acquisition-limit':visited.has(k)?'needs-reobservation':null),unknownNeighbours:unknown});
      }
      for(const p of pending)if(!out.some(r=>cellKey(r.cell)===cellKey(p)))out.push({cell:p,dimension,state:'acquisition-incomplete',reason:'unprocessed-ray',observedAt:null,lastConfirmedAt:null,source:'pending',revision:null});
      return {frontiers:out,exhausted:out.length===0&&!evictedDimensions.has(dimension)&&[...cells.values()].some(r=>r.dimension===dimension&&isAir(r.typeId)),coverageLost:evictedDimensions.has(dimension),scope:'observed-working-set'};
    }
  };
}
