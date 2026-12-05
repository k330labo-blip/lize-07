import {cellKey,neighbours,isAir} from './perception_math.js';
export const SPACE_MAX_CELLS=4096, SPACE_MAX_BYTES=1024*1024;
// Working set only: no persistent keys and no parallel world-memory store.
export function createObservedSpace({maxCells=SPACE_MAX_CELLS,maxBytes=SPACE_MAX_BYTES}={}) {
  const cells=new Map(),protectedKeys=new Map();let bytes=0,version=0;const evictedDimensions=new Set();
  const key=(dim,p)=>`${dim}:${cellKey(p)}`;
  const sizeCache=new WeakMap();
  const size=r=>{let s=sizeCache.get(r);if(s===undefined){s=JSON.stringify(r).length*2;sizeCache.set(r,s);}return s;};
  // Rotating eviction cursor: amortised O(1) victim search across puts
  // (the pre-359 code rebuilt [...cells.keys()] for every inserted cell).
  let evictIter=null;
  function nextVictim(exceptKey){
    for(let round=0;round<2;round++){
      if(!evictIter)evictIter=cells.keys();
      for(let v=evictIter.next();!v.done;v=evictIter.next()){
        if(v.value!==exceptKey&&!protectedKeys.has(v.value))return v.value;
      }
      evictIter=null;
    }
    return null;
  }
  function put(r){
    const k=key(r.dimension,r.cell),old=cells.get(k),cost=size(r),oldSize=old?size(old):0;
    if(cost>maxBytes)return false;
    while(cells.size+(old?0:1)>maxCells || bytes-oldSize+cost>maxBytes){
      const victim=nextVictim(k);
      if(!victim)return false;
      evictedDimensions.add(cells.get(victim).dimension);bytes-=size(cells.get(victim));cells.delete(victim);version++;
    }
    if(old)bytes-=oldSize;cells.set(k,r);bytes+=cost;version++;return true;
  }
  function protect(d,p,owner='external'){const k=key(d,p),owners=protectedKeys.get(k)||new Set();owners.add(owner);protectedKeys.set(k,owners);}
  function release(d,p,owner='external'){const k=key(d,p),owners=protectedKeys.get(k);if(owners){owners.delete(owner);if(!owners.size)protectedKeys.delete(k);}}
  // Resumable frontier scan: snapshot the key set once, then visit cells in
  // bounded steps so one tick never pays for the whole working set at once.
  // frontier() below is this scan run to completion (identical semantics).
  function createFrontierScan(dimension,{pending=[],blocked=new Map(),visited=new Set()}={}){
    const pendingKeys=new Set(pending.map(cellKey)),entries=[...cells.entries()];
    let index=0;const out=[];let anyAir=false;
    function finish(){
      for(const p of pending)if(!out.some(r=>cellKey(r.cell)===cellKey(p)))out.push({cell:p,dimension,state:'acquisition-incomplete',reason:'unprocessed-ray',observedAt:null,lastConfirmedAt:null,source:'pending',revision:null});
      return {frontiers:out,exhausted:out.length===0&&!evictedDimensions.has(dimension)&&anyAir,coverageLost:evictedDimensions.has(dimension),scope:'observed-working-set'};
    }
    return {
      dimension,version,
      step(maxVisits=Infinity){
        let used=0;
        while(index<entries.length&&used<maxVisits){
          const r=entries[index][1];index++;used++;
          if(r.dimension===dimension&&isAir(r.typeId))anyAir=true;
          if(r.dimension!==dimension||r.state!=='OBSERVED'||!isAir(r.typeId))continue;
          // Inline neighbour probing: no per-cell object allocation unless
          // the cell actually borders the unobserved (profiled hot spot).
          const x=Math.floor(r.cell.x),y=Math.floor(r.cell.y),z=Math.floor(r.cell.z);let unknownCount=0;
          const probe=(nx,ny,nz)=>{if(cells.get(`${dimension}:${nx},${ny},${nz}`)?.state!=='OBSERVED')unknownCount++;};
          probe(x+1,y,z);probe(x-1,y,z);probe(x,y+1,z);probe(x,y-1,z);probe(x,y,z+1);probe(x,y,z-1);
          if(!unknownCount&&!pendingKeys.has(cellKey(r.cell)))continue;
          const unknown=neighbours(r.cell).filter(p=>cells.get(key(dimension,p))?.state!=='OBSERVED');
          const k=cellKey(r.cell),reason=blocked.get(k);
          out.push({...r,state:reason?'blocked':pendingKeys.has(k)||visited.has(k)?'acquisition-incomplete':'unvisited',reason:reason|| (pendingKeys.has(k)?'acquisition-limit':visited.has(k)?'needs-reobservation':null),unknownNeighbours:unknown});
        }
        if(index>=entries.length)return {done:true,used,result:finish()};
        return {done:false,used,result:null};
      }
    };
  }
  return {
    put, cells, protect,release,createFrontierScan,
    read(d,p){return cells.get(key(d,p))||{state:'UNKNOWN',reason:'unobserved-or-evicted',observedAt:null,lastConfirmedAt:null,source:null,dimension:d,revision:null,cell:p};},
    stats(){return {cells:cells.size,bytes,maxCells,maxBytes,version};},
    recordRay({air=[],surfaces=[],sequence=null,dimension,revision,sampleTick,at=0,source,eye,protect:keep=false,owner='external',maxWrites=Infinity}){
      let added=0,airAdded=0,surfaceAdded=0,confirmed=0,partial=false;const unprocessed=[];
      // SUPPLY-02 (v0.5.369, ANALYSIS §5-C1): when the caller supplies a
      // sequence (walk order: each ray's air cells followed by the surface
      // that ray reached), write in exactly that order. The legacy flat form
      // wrote ALL air before ANY surface, so a write cap cut surfaces first —
      // the boundary evidence (ceiling for C1, rock for C6, ore faces for
      // attribution) was exactly what got dropped. Without a sequence the
      // legacy air-then-surfaces order is kept (first-person writes are
      // caller-bounded and never capped, so order is immaterial there).
      const items=Array.isArray(sequence)
        ? sequence.map(it=>it&&it.kind==='air'?{cell:it.cell,typeId:'minecraft:air',kind:'air'}:(it&&typeof it.typeId==='string'?{cell:it.cell,typeId:it.typeId,kind:'surface'}:null)).filter(it=>it&&it.cell&&Number.isFinite(it.cell.x)&&Number.isFinite(it.cell.y)&&Number.isFinite(it.cell.z))
        : [...air.map(cell=>({cell,typeId:'minecraft:air',kind:'air'})),...surfaces.map(s=>({...s,kind:'surface'}))];
      for(const item of items){
        if(confirmed>=maxWrites){partial=true;unprocessed.push({...item,reason:'work-budget'});continue;}
        const old=cells.get(key(dimension,item.cell));
        const rec={...item,observedAt:old?.observedAt??at,lastConfirmedAt:at,sampleTick,source,state:'OBSERVED',dimension,revision,eye:{...eye}};
        if(put(rec)){confirmed++;if(!old){added++;if(item.kind==='air')airAdded++;else surfaceAdded++;}if(keep)protect(dimension,item.cell,owner);}else {partial=true;unprocessed.push(item);}
      }
      return {added,airAdded,surfaceAdded,confirmed,partial,unprocessed};
    },
    frontier(dimension,options={}){
      return createFrontierScan(dimension,options).step(Infinity).result;
    }
  };
}
