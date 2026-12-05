import {occlusionClass} from './observability.js';
import {cellKey,validPose,poseKey,poseKeyNoPitch,inView,rayCells,direction,isAir,downstreamState} from './perception_math.js';
import {createObservedSpace} from './observed_space_math.js';
export const NON_EMERGENCY_READS_PER_TICK=256;
export const OBSERVATION_TIMEOUT_TICKS=100;
export const MAX_PENDING_REQUESTS=64;
// v0.5.359: the 358 budget counted provider reads only, while DDA walks,
// working-set writes and frontier scans were unbounded (BDS watchdog hang).
// One shared work budget now prices every kind of shadow work per tick.
export const SHADOW_WORK_UNITS_PER_TICK=4096;
export const TIME_GATE_EVAL_SPENDS=32;
export const WORK_UNIT={read:8,dda:1,write:2,frontier:1};
const BUDGET=Symbol('budget');
const identity=(a,b)=>['taskId','legId','epoch','dimension'].every(k=>a?.[k]===b?.[k]);
// Share ONE budget across adapters/bots. Legacy safety never calls this scheduler.
export function createAcquisitionBudget(limit=NON_EMERGENCY_READS_PER_TICK,workLimit=SHADOW_WORK_UNITS_PER_TICK){
  let timeGate=null,gateVerdict=null,gateSpends=0;
  let tick=-1,reads=0,units=0,ddaSteps=0,cellWrites=0,frontierVisits=0;const cache=new Map();
  return {
    begin(t){if(t>tick){tick=t;reads=0;units=0;ddaSteps=0;cellWrites=0;frontierVisits=0;gateVerdict=null;gateSpends=0;cache.clear();}},
    // Spend work units; false means the tick budget is exhausted (go partial).
    setTimeGate(fn){timeGate=fn;gateVerdict=null;gateSpends=0;},
    setWorkLimit(n){workLimit=n;},
    trySpend(n=1){
      if(timeGate){
        if(gateVerdict===false)return false;
        if(gateVerdict===null||gateSpends>=TIME_GATE_EVAL_SPENDS){
          gateVerdict=!!timeGate();gateSpends=0;
          if(!gateVerdict)return false;
        }else gateSpends++;
      }
      if(units+n>workLimit)return false;units+=n;return true;
    },
    consume(n=1){units+=n;},
    unitsLeft(){return Math.max(0,workLimit-units);},
    chargeDda(cost){if(!this.trySpend(WORK_UNIT.dda))return false;ddaSteps++;cost.ddaSteps++;return true;},
    chargeWrites(n){cellWrites+=n;this.consume(n*WORK_UNIT.write);},
    chargeFrontier(n){frontierVisits+=n;this.consume(n*WORK_UNIT.frontier);},
    read(t,scope,p,provider,cost){
      this.begin(t);if(t!==tick)return BUDGET;
      const k=`${scope}:${cellKey(p)}`;
      if(cache.has(k))return cache.get(k);
      if(reads>=limit||!this.trySpend(WORK_UNIT.read))return BUDGET;
      reads++;cost.providerReads++;let value=null;
      try{value=provider(p.x,p.y,p.z)??null;}catch{}
      cache.set(k,value);return value;
    },
    stats(){return {tick,providerReads:reads,limit,workUnits:units,workLimit,ddaSteps,cellWrites,frontierVisits};}
  };
}
export function createObservationAdapter({budget=createAcquisitionBudget(),space=createObservedSpace(),emit=()=>{},clock=()=>Date.now(),onRecord=()=>{}}={}){
  const requests=new Map(),generated=new WeakSet();let serial=0;
  // SUPPLY-02 (v0.5.369): exploration-direction rays are built from the
  // direction set, not the bot's actual pitch — pose identity for those
  // requests ignores pitch so look-sweep pitch steps cannot reset a sample.
  const pKey=(r,p)=>r?.target?.kind==='exploration-direction'?poseKeyNoPitch(p):poseKey(p);
  function result(r,status,tick,cost,reason){
    const pending=r.rays?.slice(r.rayIndex).map((ray,i)=>({ray:r.rayIndex+i,nextCell:ray.cells[i===0?r.cellIndex:0]||null,anchor:ray.lastAir||r.pose?.actualEye}))||[{reason:'pose-not-applied'}];
    const out={requestId:r.requestId,taskId:r.taskId,legId:r.legId,epoch:r.epoch,dimension:r.dimension,producer:r.producer,poseTick:r.pose?.appliedTick??null,sampleTick:tick,revision:r.revision,status,state:downstreamState({status}),reason:reason||null,observations:r.observations.slice(),unprocessed:pending,cost};
    r.last=out;r.status=status;
    out.unprocessed.push(...(r.skipped||[]),...(r.unstored||[]).map(item=>({nextCell:item.cell,anchor:item.cell,reason:item.reason||'working-set-full'})));
    out.rangeBoundaries=(r.rays||[]).filter(ray=>ray.rangeBoundary&&ray.lastAir).map(ray=>ray.lastAir);
    Object.freeze(out.observations);Object.freeze(out.unprocessed);Object.freeze(out.cost);Object.freeze(out);generated.add(out);
    emit('perception:request_result',{...out,observations:out.observations.length});return out;
  }
  function release(r){for(const c of r.observations)space.release(r.dimension,c.cell,r.requestId);}
  return {
    space,budget,requests,
    request(input,tick){
      if(!input || !['taskId','legId','epoch','dimension'].every(k=>input[k]!==undefined) || !input.target)throw Error('incomplete ObserveRequest');
      if(!['known-position','exploration-direction'].includes(input.target.kind))throw Error('unsupported observation target');
      if(input.target.kind==='known-position'&&(!['observed','remembered','taught','exposed'].includes(input.target.basis)||!['x','y','z'].every(k=>Number.isFinite(input.target.point?.[k]))))throw Error('known position requires grounded evidence');
      const localKey=input.localKey??JSON.stringify([input.producer,input.target,input.directions,input.distance]);
      const existing=[...requests.values()].find(r=>identity(r,input)&&r.localKey===localKey&&r.status!=='complete'&&r.status!=='cancelled');
      // An unresolved local request remains the same request, including UNKNOWN.
      if(existing)return existing;
      if(requests.size>=MAX_PENDING_REQUESTS){const done=[...requests.values()].find(r=>r.status==='complete'||r.status==='cancelled');if(done){release(done);requests.delete(done.requestId);}else return null;}
      const r={...input,localKey,acquisitionKind:input.acquisitionKind||(input.target.kind==='known-position'?'known-position-los':'space-ray'),pose:null,rays:null,last:null,requestId:input.requestId||`observe-${input.taskId}-${input.epoch}-${++serial}`,createdTick:tick,revision:input.revision??0,status:'unknown',observations:[],rayIndex:0,cellIndex:0};
      if(requests.has(r.requestId))throw Error('duplicate requestId');
      requests.set(r.requestId,r);emit('perception:request',{requestId:r.requestId,taskId:r.taskId,legId:r.legId,epoch:r.epoch,dimension:r.dimension,producer:r.producer,acquisitionKind:r.acquisitionKind});return r;
    },
    applyPose(id,pose,context){
      const r=requests.get(id);
      if(!r||r.status==='cancelled'||!identity(r,context)||!validPose(pose)||pose.requestId!==id)return false;
      if(r.pose && !r.needsPose && pKey(r,r.pose)===pKey(r,pose)&&r.poseRevision===r.revision){
        // SUPPLY-02 (v0.5.369): pitch-only refresh for exploration-direction.
        // An in-progress (partial) sample keeps its rayIndex/cellIndex and
        // just advances the stored pose to the newest actual pose — eye/yaw
        // are identical here (pKey equality) and exploration rays are built
        // from the direction set (inView is yaw-only), so the built rays
        // stay valid and the walk resumes instead of restarting.
        // A COMPLETED sample whose pitch actually changed falls through to
        // the full rebuild below: the shared read cache keys on the FULL
        // pose (pitch included, v0.5.358 contract), so the new pitch must
        // re-walk under its own cache scope instead of replaying the result.
        if(r.status!=='complete'||poseKey(r.pose)===poseKey(pose)){r.pose={...pose,actualEye:{...pose.actualEye}};return true;}
      }
      release(r);r.needsPose=false;r.pose={...pose,actualEye:{...pose.actualEye}};r.poseRevision=r.revision;r.rayIndex=0;r.cellIndex=0;r.observations=[];r.last=null;r.status='unknown';r.skipped=[];r.unstored=[];
      let rays;
      if(r.target.kind==='known-position'){
        const p=r.target.point,e=pose.actualEye;
        rays=[{dir:{x:p.x-e.x,y:p.y-e.y,z:p.z-e.z},distance:Math.hypot(p.x-e.x,p.y-e.y,p.z-e.z),point:p}];
      }else{
        // SUPPLY-02 (v0.5.369, ANALYSIS §5-B1): rotate the starting ray on each
        // fresh pose application. A partial walk always resumes at rayIndex,
        // but a NEW sample no longer has to start from ray 0: across poses the
        // first-walked ray cycles through the whole set, so vertical rays
        // leave records even when most samples end partial.
        const dirs=r.directions||[{yaw:pose.actualYaw,pitch:pose.actualPitch}];
        const rot=dirs.length>1?(r.poseSerial=(r.poseSerial||0)+1)%dirs.length:0;
        const ordered=rot?[...dirs.slice(rot),...dirs.slice(0,rot)]:dirs;
        rays=ordered.map(d=>({dir:direction(d.yaw,d.pitch),distance:Math.min(64,r.distance??24)}));
      }
      r.rays=rays.map(ray=>{
        const endpoint=ray.point||{x:pose.actualEye.x+ray.dir.x*ray.distance,y:pose.actualEye.y+ray.dir.y*ray.distance,z:pose.actualEye.z+ray.dir.z*ray.distance};
        return {...ray,allowed:inView(pose,endpoint),cells:rayCells(pose.actualEye,ray.dir,ray.distance),lastAir:null};
      });
      emit('perception:pose_applied',{taskId:r.taskId,legId:r.legId,epoch:r.epoch,dimension:r.dimension,...r.pose});return true;
    },
    sample(id,{context,actualPose,tick,decisionId,provider}){
      const r=requests.get(id),cost={providerReads:0,ddaSteps:0,rays:0,ms:0};
      if(!r||!identity(r,context))return null;
      const start=clock();
      if(r.status==='cancelled')return r.last;
      if(r.needsPose||!r.pose||!validPose(actualPose)||actualPose.requestId!==id||actualPose.appliedTick!==tick||pKey(r,actualPose)!==pKey(r,r.pose)||tick<r.pose.appliedTick){r.needsPose=true;return result(r,'unknown',tick,cost,'actual-pose-mismatch');}
      if(r.last && (r.status==='complete'||r.status==='unknown') && r.last.reason!=='actual-pose-mismatch')return r.last;
      const air=(r.unstored||[]).filter(v=>v.kind==='air').map(v=>v.cell),surfaces=(r.unstored||[]).filter(v=>v.kind!=='air');let status='complete',reason=null;
      // SUPPLY-02 (v0.5.369, ANALYSIS §5-C1): keep the walk order as a sequence
      // (each ray's air cells immediately followed by the surface that ray
      // reached). recordRay writes in sequence order, so when the write cap
      // cuts a sample short, the boundary evidence (walls / ceiling / ore
      // faces) survives alongside its air instead of being dropped wholesale
      // behind ALL air cells. Unstored leftovers keep their original order.
      const sequence=(r.unstored||[]).map(v=>({cell:v.cell,typeId:v.typeId,kind:v.kind}));
      while(r.rayIndex<r.rays.length){
        const ray=r.rays[r.rayIndex];
        if(!ray.allowed){r.skipped.push({ray:r.rayIndex,anchor:r.pose.actualEye,reason:'fov-or-distance'});r.rayIndex++;r.cellIndex=0;continue;}
        if(r.cellIndex===0)cost.rays++;
        let ended=false;
        while(r.cellIndex<ray.cells.length){
          const c=ray.cells[r.cellIndex];
          if(!budget.chargeDda(cost)){status='partial';reason='work-budget';break;}
          const value=budget.read(tick,`${r.dimension}:${decisionId}:${poseKey(r.pose)}:${r.revision}`,c,provider,cost);
          if(value===BUDGET){status='partial';reason='read-budget';break;}
          r.cellIndex++;
          if(value===null){status='unknown';reason='provider-unknown';break;}
          if(isAir(value)){air.push(c);sequence.push({cell:c,kind:'air'});ray.lastAir=c;}
          // Only the actually reached first surface is evidence, including partial.
          else {surfaces.push({cell:c,typeId:value});sequence.push({cell:c,typeId:value,kind:'surface'});if(occlusionClass(value)!=='transparent'){ended=true;if(ray.point&&cellKey(c)!==cellKey(ray.point)){status='unknown';reason='occluded';}break;}}
        }
        if(status!=='complete')break;
        ray.rangeBoundary=!ended&&!ray.point;
        r.rayIndex++;r.cellIndex=0;
      }
      const maxWrites=Math.floor(budget.unitsLeft()/WORK_UNIT.write);
      const write=space.recordRay({air,surfaces,sequence,dimension:r.dimension,revision:r.revision,sampleTick:tick,at:clock(),source:r.producer,eye:r.pose.actualEye,protect:true,owner:r.requestId,maxWrites});budget.chargeWrites(write.confirmed);r.unstored=write.unprocessed;
      for(const item of [...air.map(cell=>({cell})),...surfaces]){const rec=space.read(r.dimension,item.cell);if(rec.state==='OBSERVED'){r.observations.push(rec);onRecord(r,rec);}}
      for(const c of r.observations)space.protect(r.dimension,c.cell,r.requestId);
      if(!r.observations.length&&status==='complete'){status='unknown';reason='no-acquisition';}
      if(r.skipped.length&&status==='complete'){status='unknown';reason='fov-or-distance';}
      if(write.partial){status='partial';reason=write.unprocessed.some(u=>u.reason==='work-budget')?'work-budget':'working-set-full';}
      if(write.airAdded)emit('perception:space_added',{requestId:id,count:write.airAdded,dimension:r.dimension,revision:r.revision});
      if(write.surfaceAdded)emit('perception:surface_added',{requestId:id,count:write.surfaceAdded,dimension:r.dimension,revision:r.revision});
      for(const s of surfaces)if(/_ore$|ancient_debris$/.test(s.typeId))emit('perception:resource_observed',{requestId:id,...s,dimension:r.dimension,revision:r.revision});
      cost.ms=Math.max(0,clock()-start);
      const out=result(r,status,tick,cost,reason);
      if(status==='complete')release(r);
      return out;
    },
    acceptResult(out,context){const r=requests.get(out?.requestId);return !!r&&generated.has(out)&&r.last===out&&identity(r,context)&&out.revision===r.revision&&out.poseTick===r.pose?.appliedTick;},
    cancel(id,tick,reason='cancelled'){
      const r=requests.get(id);if(!r)return null;release(r);
      return result(r,'cancelled',tick,{providerReads:0,ddaSteps:0,rays:0,ms:0},reason);
    },
    recover(id,tick){
      const r=requests.get(id);if(!r||r.status==='complete'||r.status==='cancelled'||tick-r.createdTick<OBSERVATION_TIMEOUT_TICKS)return null;
      this.cancel(id,tick,'observation-timeout');requests.delete(id);
      // Recovery owns only observation state. No gather/order callback is accepted.
      return this.request({...r,requestId:undefined},tick);
    },
    invalidate(context,tick){for(const r of requests.values())if(!identity(r,context)&&r.status!=='cancelled')this.cancel(r.requestId,tick,'context-changed');},
    retire(id){const r=requests.get(id);if(r){release(r);requests.delete(id);}}
  };
}
