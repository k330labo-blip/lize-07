import {createObservationAdapter,createAcquisitionBudget} from './observation_adapter.js';
import {poseKey,cellKey,inView} from './perception_math.js';
// Stage 1 never returns a decision to the planner. All hooks return legacy values.
// v0.5.359 cost discipline (358 hung BDS: full re-walk + full frontier scan
// per queued request per tick while the bot moved):
// - one shared work budget prices reads + DDA steps + writes + frontier visits
// - a queued request is re-sampled only on a material pose change
//   (eye cell / >=10 degrees / revision), on partial continuation, or on a
//   40-tick heartbeat; at most 2 requests per bot per tick (round-robin)
// - the frontier is a resumable scan advanced under the same budget, cached
//   by working-set version; frontier_changed / shadow_diff are de-duplicated
// - producer_cost is aggregated and emitted every 20 ticks
// - setEnabled(false) is the emergency kill switch: no reads, no emits.
export const SHADOW_RESAMPLE_HEARTBEAT_TICKS=40;
export const SHADOW_MAX_REQUESTS_PER_BOT_TICK=2;
export const SHADOW_POSE_ANGLE_DEG=10;
export const SHADOW_FRONTIER_VISITS_PER_TICK=256;
export const SHADOW_APPLY_POSE_UNITS=64;
export const SHADOW_TICK_RESERVE_UNITS=512;
export function createPerceptionShadow({emit=()=>{},clock=()=>Date.now(),enabled=true}={}){
  const budget=createAcquisitionBudget(),states=new Map(),legacyCosts=new Map();
  let on=!!enabled,costAcc={providerReads:0,ddaSteps:0,cellWrites:0,frontierVisits:0,workUnits:0,ms:0},costWindowStart=0;
  function state(bot,r,tick){
    let s=states.get(bot.id);
    if(!s){s={bot,r,epoch:0,task:null,leg:null,dimension:null,queue:new Map(),adapter:createObservationAdapter({budget,emit,clock}),rr:0,frontier:{scan:null,scanVersion:-1,counts:null,exhausted:false,coverageLost:false,signature:null}};states.set(bot.id,s);}
    const task=r.mission||r.longtask||null,leg=r.mineLeg||null;
    if(s.task!==task||s.leg!==leg||s.dimension!==bot.dimension.id){
      s.epoch++;s.task=task;s.leg=leg;s.dimension=bot.dimension.id;
      s.context={taskId:`${bot.id}:task:${s.epoch}`,legId:`${bot.id}:leg:${s.epoch}`,epoch:s.epoch,dimension:s.dimension};
      s.adapter.invalidate(s.context,tick);for(const id of [...s.adapter.requests.keys()])s.adapter.retire(id);s.queue.clear();
      s.frontier={scan:null,scanVersion:-1,counts:null,exhausted:false,coverageLost:false,signature:null};
    }
    s.bot=bot;s.r=r;return s;
  }
  function pose(bot,id,tick){let rot=null;try{rot=bot.getRotation();}catch{}
    const l=bot.location;return {requestId:id,actualEye:{x:l.x,y:l.y+1.6,z:l.z},actualYaw:rot?.y,actualPitch:rot?.x,appliedTick:tick};
  }
  const angleDelta=(a,b)=>{if(!Number.isFinite(a)||!Number.isFinite(b))return Infinity;return Math.abs(((a-b+540)%360)-180);};
  function materialChange(q,p,tick){
    const last=q.sampledPose;
    if(!last||!q.lastResult)return true;
    if(q.lastResult.status==='partial')return true;
    if(q.request.revision!==q.sampledRevision)return true;
    if(tick-q.lastSampleTick>=SHADOW_RESAMPLE_HEARTBEAT_TICKS)return true;
    const e=p.actualEye;
    if(Math.floor(e.x)!==last.cellX||Math.floor(e.y)!==last.cellY||Math.floor(e.z)!==last.cellZ)return true;
    if(angleDelta(p.actualYaw,last.yaw)>=SHADOW_POSE_ANGLE_DEG||angleDelta(p.actualPitch,last.pitch)>=SHADOW_POSE_ANGLE_DEG)return true;
    return false;
  }
  function enqueue(bot,r,producer,{point=null,legacyAccepted=false,legacyFrontier=null,legacyYawProvided=true,revision=null}={},tick=0){
    if(!on)return null;
    const s=state(bot,r,tick);revision=revision??s.revision??0;const localKey=`${producer}:view`;
    let q=s.queue.get(localKey);
    if(q){q.legacyAccepted=legacyAccepted;q.legacyFrontier=legacyFrontier;q.point=point;q.legacyYawProvided=legacyYawProvided;q.request.revision=revision;q.decisionPose=pose(bot,q.request.requestId,tick);return q.request.requestId;}
    const request=s.adapter.request({...s.context,localKey,producer,revision,target:{kind:'exploration-direction',basis:'current-eye'},distance:24},tick);
    if(!request){emit('perception:shadow_diff',{...s.context,producer,legacyAccepted,newState:'UNKNOWN',reason:'queue-full'});return null;}
    q={request,decisionPose:pose(bot,request.requestId,tick),legacyAccepted,legacyFrontier,legacyYawProvided,point,lastResult:null,poseKey:null,addedTick:tick,sampledPose:null,sampledRevision:null,lastSampleTick:-Infinity,diffSig:null};s.queue.set(localKey,q);return request.requestId;
  }
  function processEntry(s,bot,key,q,tick){
    let req=q.request,p=pose(bot,req.requestId,tick);
    let changed=q.poseKey!==poseKey(p)||req.poseRevision!==req.revision;
    if(tick-req.createdTick>=100 && !changed && req.status!=='complete'){
      const recovered=s.adapter.recover(req.requestId,tick);if(recovered){q.request=req=recovered;p=pose(bot,req.requestId,tick);q.lastResult=null;q.sampledPose=null;changed=true;}
    }
    if(changed){req.directions=[-45,0,45].flatMap(offset=>[-35,0,35].map(pitch=>({yaw:p.actualYaw+offset,pitch})));}
    q.poseKey=poseKey(p);
    let result=null;
    const applied=s.adapter.applyPose(req.requestId,p,s.context);
    if(applied)budget.consume(SHADOW_APPLY_POSE_UNITS); // price the ray rebuild into the tick budget
    if(!applied){
      result=s.adapter.sample(req.requestId,{context:s.context,actualPose:p,tick,decisionId:tick,provider:()=>null});
      if(result&&result!==q.lastResult){emit('perception:shadow_diff',{...s.context,requestId:req.requestId,producer:req.producer,legacyAccepted:q.legacyAccepted,newState:'UNKNOWN',reason:'yaw-or-pose-unknown'});q.lastResult=result;}
    }else{
      q.poseKey=poseKey(p);
      result=s.adapter.sample(req.requestId,{context:s.context,actualPose:p,tick,decisionId:tick,provider:(x,y,z)=>bot.dimension.getBlock({x,y,z})?.typeId??null});
      if(result&&s.adapter.acceptResult(result,s.context)&&result!==q.lastResult){
        q.lastResult=result;
        const seen=q.point?result.observations.some(o=>cellKey(o.cell)===cellKey(q.point)):result.status==='complete';
        const decisionVisible=!q.point||inView(q.decisionPose,{x:Math.floor(q.point.x)+.5,y:Math.floor(q.point.y)+.5,z:Math.floor(q.point.z)+.5});
        const newState=q.point&&seen&&decisionVisible?'OBSERVED':'UNKNOWN';
        const counts=s.frontier.counts,total=counts?counts.unvisited+counts.blocked+counts['acquisition-incomplete']:null;
        q.lastDiffBase={...s.context,requestId:req.requestId,producer:req.producer,legacyAccepted:q.legacyAccepted,legacyYawProvided:q.legacyYawProvided,newState,comparison:q.point?'candidate':q.legacyFrontier!==null?'frontier':'coverage',different:q.point?q.legacyAccepted!==(newState==='OBSERVED'):null,legacyFrontier:q.legacyFrontier,status:result.status,reason:!decisionVisible?'decision-fov-or-pose':result.reason,legacyDecisionTick:q.decisionPose.appliedTick};
        const sig=[result.status,newState,q.lastDiffBase.different,q.lastDiffBase.reason,total].join('|');
        if(sig!==q.diffSig){q.diffSig=sig;q.diffFrontierTotal=total;
          emit('perception:shadow_diff',{...q.lastDiffBase,newFrontier:total,frontierCounts:counts,sampleTick:tick});
        }
      }
    }
    if(result){q.lastSampleTick=tick;q.sampledRevision=req.revision;const e=p.actualEye;q.sampledPose={cellX:Math.floor(e.x),cellY:Math.floor(e.y),cellZ:Math.floor(e.z),yaw:p.actualYaw,pitch:p.actualPitch};}
    // Completed queue entries are retained until pose/revision changes; bound the working queue.
    if(s.queue.size>32&&req.status==='complete'){s.adapter.retire(req.requestId);s.queue.delete(key);}
  }
  function advanceFrontier(s,tick){
    const space=s.adapter.space,version=space.stats().version,f=s.frontier;
    if(f.scan&&f.scan.version!==version)f.scan=null;
    if(!f.scan){
      if(f.scanVersion===version)return;
      const pending=[...s.queue.values()].flatMap(v=>[...(v.lastResult?.unprocessed||[]).map(u=>u.anchor).filter(Boolean),...(v.lastResult?.rangeBoundaries||[])]);
      f.scan=space.createFrontierScan(s.dimension,{pending});f.scanVersion=version;
    }
    const allowance=Math.min(budget.unitsLeft(),SHADOW_FRONTIER_VISITS_PER_TICK);
    if(allowance<=0)return;
    const step=f.scan.step(allowance);budget.chargeFrontier(step.used);
    if(step.done){
      const res=step.result;f.scan=null;
      const counts={unvisited:0,blocked:0,'acquisition-incomplete':0};for(const fr of res.frontiers)counts[fr.state]++;
      f.counts=counts;f.exhausted=res.exhausted;f.coverageLost=res.coverageLost;
      const sig=[counts.unvisited,counts.blocked,counts['acquisition-incomplete'],res.exhausted,res.coverageLost].join('|');
      if(sig!==f.signature){f.signature=sig;emit('perception:frontier_changed',{...s.context,counts,exhausted:res.exhausted,coverageLost:res.coverageLost});
        // Refresh diffs that were emitted before this scan completed, so a
        // diff never carries a stale frontier total for the current version.
        const total=counts.unvisited+counts.blocked+counts['acquisition-incomplete'];
        for(const q of s.queue.values()){
          if(!q.lastDiffBase||q.diffFrontierTotal===total)continue;
          q.diffFrontierTotal=total;q.diffSig=[q.lastDiffBase.status,q.lastDiffBase.newState,q.lastDiffBase.different,q.lastDiffBase.reason,total].join('|');
          emit('perception:shadow_diff',{...q.lastDiffBase,newFrontier:total,frontierCounts:counts,sampleTick:tick});
        }
      }
    }
  }
  return {
    enqueue,budget,states,
    setEnabled(v){on=!!v;},
    isEnabled(){return on;},
    terrainChanged(bot,r,tick){if(!on)return;const s=state(bot,r,tick);s.revision=(s.revision||0)+1;for(const q of s.queue.values())q.request.revision=s.revision;},
    // Existing provider calls remain synchronous and unbudgeted: no safety delay.
    // These counters are explicitly legacy scope, separate from the shadow work budget.
    measure(bot,producer,kind,fn){
      if(!on)return fn();
      const start=clock(),k=`${bot.id}:${producer}`,c=legacyCosts.get(k)||{botId:bot.id,producer,scope:'legacy',providerReads:0,ddaSteps:null,rays:0,ms:0};
      c.providerReads++;if(kind==='ray')c.rays++;
      try{return fn();}finally{c.ms+=Math.max(0,clock()-start);legacyCosts.set(k,c);}
    },
    pump(entries,tick){
      if(!on)return;
      const pumpStart=clock();
      budget.begin(tick);
      const live=new Set(entries.map(e=>e.bot.id));
      for(const id of states.keys())if(!live.has(id))states.delete(id);
      const offset=entries.length?tick%entries.length:0;
      for(const {bot,r} of [...entries.slice(offset),...entries.slice(0,offset)]){
        const s=state(bot,r,tick);
        // Material-change gate + per-tick quota: shadow work is spread over
        // ticks instead of being repaid in full on every pose change.
        const items=[...s.queue.entries()];
        const start=items.length?s.rr%items.length:0;
        const rotated=[...items.slice(start),...items.slice(0,start)];
        const chosen=[...rotated.filter(([,q])=>q.lastResult?.status==='partial'),...rotated.filter(([,q])=>q.lastResult?.status!=='partial')].slice(0,SHADOW_MAX_REQUESTS_PER_BOT_TICK);
        s.rr+=Math.max(1,chosen.length);
        for(const [key,q] of chosen){
          const p=pose(bot,q.request.requestId,tick);
          if(!materialChange(q,p,tick))continue;
          // Reserve gate: new acquisitions wait for a fresh tick instead of
          // stacking a full re-walk onto an already-spent tick budget.
          if(q.lastResult?.status!=='partial'&&budget.unitsLeft()<SHADOW_TICK_RESERVE_UNITS)continue;
          processEntry(s,bot,key,q,tick);
        }
        advanceFrontier(s,tick);
      }
      const st=budget.stats();
      costAcc.providerReads+=st.providerReads;costAcc.ddaSteps+=st.ddaSteps;costAcc.cellWrites+=st.cellWrites;costAcc.frontierVisits+=st.frontierVisits;costAcc.workUnits+=st.workUnits;costAcc.ms+=Math.max(0,clock()-pumpStart);
      if(!costWindowStart)costWindowStart=tick;
      if(tick-costWindowStart>=19){
        for(const c of legacyCosts.values())emit('perception:producer_cost',{...c,sampleTick:tick});legacyCosts.clear();
        emit('perception:producer_cost',{botId:'all',producer:'perception-shadow',scope:'shadow',providerReads:costAcc.providerReads,ddaSteps:costAcc.ddaSteps,rays:0,ms:Math.round(costAcc.ms),cellWrites:costAcc.cellWrites,frontierVisits:costAcc.frontierVisits,workUnits:costAcc.workUnits,sampleTick:tick});
        costAcc={providerReads:0,ddaSteps:0,cellWrites:0,frontierVisits:0,workUnits:0,ms:0};costWindowStart=tick;
      }
    }
  };
}
