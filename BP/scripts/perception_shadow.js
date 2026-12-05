import {createObservationAdapter,createAcquisitionBudget} from './observation_adapter.js';
import {poseKeyNoPitch,cellKey,inView,isAir} from './perception_math.js';
// Stage 1 never returns a decision to the planner. All hooks return legacy values.
// Stage 3: spaceFor() is the first planner-facing read — the session cave
// strategy consumes the observed space (and nothing else) for its decisions.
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
// v0.5.360: wall-time credit bounds work across environments; unit caps remain.
export const SHADOW_TIME_TARGET_MS_PER_TICK=1;
export const SHADOW_TIME_ACCRUAL_MS_PER_TICK=1;
export const SHADOW_TIME_CREDIT_CAP_MS=8;
export const SHADOW_TIME_SLICE_MS=4;
// SUPPLY-02 (v0.5.369, work-v368-analysis/ANALYSIS §5-A1): a priority request
// (cave discovery / cave session) is guaranteed a minimum wall-time slice of
// its own, measured from when its processing starts — even when the shared
// credit is exhausted (slice 0). v368 measurement: 79% of cost windows had
// timeSliceMs=0 and discovery samples ended work-budget partial with zero
// cells walked, so the vertical rays in the direction floor never fired.
// The guarantee is bounded (one slice per priority entry per tick) and the
// adapt level still rises if the pump's average cost grows.
export const SHADOW_PRIORITY_SLICE_MS=SHADOW_TIME_SLICE_MS;
export const SHADOW_ADAPT_LEVELS=[
  {heartbeat:40,maxRequests:2,frontierVisits:256,workLimit:4096,directions:[[-45,-35],[-45,0],[-45,35],[0,-35],[0,0],[0,35],[45,-35],[45,0],[45,35]]},
  {heartbeat:80,maxRequests:1,frontierVisits:128,workLimit:2048,directions:[[0,0],[-45,0],[45,0],[0,-35],[0,35]]},
  {heartbeat:160,maxRequests:1,frontierVisits:64,workLimit:1024,directions:[[0,0],[-45,0],[45,0]]},
  {heartbeat:320,maxRequests:1,frontierVisits:32,workLimit:512,directions:[[0,0]]},
];
export const SHADOW_ADAPT_UP_MS_PER_TICK=1;
export const SHADOW_ADAPT_DOWN_MS_PER_TICK=0.35;
export const SHADOW_ADAPT_DOWN_WINDOWS=3;
// CAVE-DISCOVERY-01 (v0.5.366): a request may carry a direction floor
// (minDirections, same [yawOffset,pitch] shape as the level sets). When the
// current adapt level offers fewer directions than the floor, the floor set
// is used for that request instead, so discovery keeps a minimum ray
// cross-section even at level 3 (forward ray only). Sampling still obeys the
// shared work budget, the reserve gate and the wall-time credit: the floor
// widens each sample, it does not add samples or ticks.
export function shadowEffectiveDirections(level,minDirections){
  const lvl=SHADOW_ADAPT_LEVELS[Math.max(0,Math.min(SHADOW_ADAPT_LEVELS.length-1,level|0))]||SHADOW_ADAPT_LEVELS[0];
  return (Array.isArray(minDirections)&&minDirections.length>lvl.directions.length)?minDirections:lvl.directions;
}
export function createPerceptionShadow({emit=()=>{},clock=()=>Date.now(),enabled=true}={}){
  const budget=createAcquisitionBudget(),states=new Map(),legacyCosts=new Map();
  let on=!!enabled,costAcc={providerReads:0,ddaSteps:0,cellWrites:0,frontierVisits:0,workUnits:0,ms:0},costWindowStart=null;
  let level=0,calmWindows=0,timeCreditMs=SHADOW_TIME_CREDIT_CAP_MS,lastPumpTick=null;
  function state(bot,r,tick){
    let s=states.get(bot.id);
    if(!s){s={bot,r,epoch:0,task:null,leg:null,dimension:null,queue:new Map(),adapter:createObservationAdapter({budget,emit,clock,onRecord:(request,rec)=>{const session=s.r.gather?.active;if(session&&session.accepts(request.gatherIdentity)){session.expose(rec.kind||'cell',`${rec.cell.x},${rec.cell.y},${rec.cell.z}`,request.gatherIdentity);if(session.requests.has(request.requestId)||session.requests.size<session.seenLimit)session.requests.set(request.requestId,{requestId:request.requestId,status:request.status,epoch:session.epoch});}}}),rr:0,frontier:{scan:null,scanVersion:-1,counts:null,exhausted:false,coverageLost:false,signature:null}};states.set(bot.id,s);}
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
  function materialChange(q,p,tick,heartbeat){
    const last=q.sampledPose;
    if(!last||!q.lastResult)return true;
    if(q.lastResult.status==='partial')return true;
    if(q.request.revision!==q.sampledRevision)return true;
    if(tick-q.lastSampleTick>=heartbeat)return true;
    const e=p.actualEye;
    if(Math.floor(e.x)!==last.cellX||Math.floor(e.y)!==last.cellY||Math.floor(e.z)!==last.cellZ)return true;
    // SUPPLY-02 (v0.5.369, ANALYSIS §5-A2): pitch is NOT a material change for
    // shadow requests. Their rays are built from the direction set (absolute
    // pitches off the current yaw); the bot's actual pitch never enters the
    // geometry, and the FOV gate is yaw-only. Counting pitch here made every
    // look-sweep pitch step (±30°) look like a fresh pose, resetting partial
    // samples before their later rays (the vertical ones) could walk.
    if(angleDelta(p.actualYaw,last.yaw)>=SHADOW_POSE_ANGLE_DEG)return true;
    return false;
  }
  function enqueue(bot,r,producer,{point=null,legacyAccepted=false,legacyFrontier=null,legacyYawProvided=true,revision=null,minDirections=null,distance=null,priority=false}={},tick=0){
    if(!on)return null;
    const s=state(bot,r,tick);revision=revision??s.revision??0;const localKey=`${producer}:view`;
    let q=s.queue.get(localKey);
    if(q){q.legacyAccepted=legacyAccepted;q.legacyFrontier=legacyFrontier;q.point=point;q.legacyYawProvided=legacyYawProvided;if(minDirections)q.minDirections=minDirections;if(priority)q.priority=true;q.request.revision=revision;q.decisionPose=pose(bot,q.request.requestId,tick);
      // SUPPLY-02 (v0.5.369): a shorter discovery distance applies to the
      // already-queued request too — set it and force a pose re-application
      // so the rays are rebuilt at the new reach.
      if(distance!=null&&q.request.distance!==distance){q.request.distance=distance;const reqObj=s.adapter.requests.get(q.request.requestId);if(reqObj){reqObj.distance=distance;reqObj.needsPose=true;}}
      return q.request.requestId;}
    const gs=s.r.gather?.active;const request=s.adapter.request({...s.context,gatherIdentity:gs?{orderId:gs.orderId,epoch:gs.epoch,dimension:gs.dimension}:null,localKey,producer,revision,target:{kind:'exploration-direction',basis:'current-eye'},distance:distance??24},tick);
    if(!request){emit('perception:shadow_diff',{...s.context,producer,legacyAccepted,newState:'UNKNOWN',reason:'queue-full'});return null;}
    q={request,decisionPose:pose(bot,request.requestId,tick),legacyAccepted,legacyFrontier,legacyYawProvided,point,lastResult:null,poseKey:null,addedTick:tick,sampledPose:null,sampledRevision:null,lastSampleTick:-Infinity,diffSig:null,dirLevel:null,dirSig:null,minDirections:minDirections||null,priority:!!priority};s.queue.set(localKey,q);return request.requestId;
  }
  function processEntry(s,bot,key,q,tick){
    let req=q.request,p=pose(bot,req.requestId,tick);
    // SUPPLY-02 (v0.5.369): shadow requests are exploration-direction, whose
    // pose identity excludes pitch (see materialChange) — a pitch-only move
    // must not look like a new pose here either, or applyPose would rebuild
    // the rays and reset the walk.
    let changed=q.poseKey!==poseKeyNoPitch(p)||req.poseRevision!==req.revision;
    if(tick-req.createdTick>=100 && !changed && req.status!=='complete'){
      const recovered=s.adapter.recover(req.requestId,tick);if(recovered){q.request=req=recovered;p=pose(bot,req.requestId,tick);q.lastResult=null;q.sampledPose=null;changed=true;}
    }
    const effDirs=shadowEffectiveDirections(level,q.minDirections);
    const dirSig=effDirs===SHADOW_ADAPT_LEVELS[level].directions?`L${level}`:'F';
    if(changed||q.dirSig!==dirSig){
      req.directions=effDirs.map(([offset,pitch])=>({yaw:p.actualYaw+offset,pitch}));
      if(q.dirSig!==dirSig){const reqObj=s.adapter.requests.get(req.requestId);if(reqObj)reqObj.pose=null;}
      q.dirSig=dirSig;
    }
    q.dirLevel=level;
    q.poseKey=poseKeyNoPitch(p);
    let result=null;
    const applied=s.adapter.applyPose(req.requestId,p,s.context);
    if(applied)budget.consume(SHADOW_APPLY_POSE_UNITS); // price the ray rebuild into the tick budget
    if(!applied){
      result=s.adapter.sample(req.requestId,{context:s.context,actualPose:p,tick,decisionId:tick,provider:()=>null});
      if(result&&result!==q.lastResult){emit('perception:shadow_diff',{...s.context,requestId:req.requestId,producer:req.producer,legacyAccepted:q.legacyAccepted,newState:'UNKNOWN',reason:'yaw-or-pose-unknown'});q.lastResult=result;}
    }else{
      q.poseKey=poseKeyNoPitch(p);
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
  function advanceFrontier(s,tick,hasTime){
    const space=s.adapter.space,version=space.stats().version,f=s.frontier;
    if(f.scan&&f.scan.version!==version)f.scan=null;
    if(!f.scan){
      if(f.scanVersion===version)return;
      const pending=[...s.queue.values()].flatMap(v=>[...(v.lastResult?.unprocessed||[]).map(u=>u.anchor).filter(Boolean),...(v.lastResult?.rangeBoundaries||[])]);
      f.scan=space.createFrontierScan(s.dimension,{pending});f.scanVersion=version;
    }
    let remaining=Math.min(budget.unitsLeft(),SHADOW_ADAPT_LEVELS[level].frontierVisits),step=null;
    // Always make one chunk of progress; later chunks obey the wall-time slice.
    while(remaining>0&&(!step||hasTime())){
      step=f.scan.step(Math.min(32,remaining));budget.chargeFrontier(step.used);
      remaining-=step.used;
      if(step.done)break;
      if(step.used===0)return;
    }
    if(!step)return;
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
    // Stage 3: the cave strategy reads the accumulated observed space directly.
    // This returns the working set only (cells carry OBSERVED/UNKNOWN state);
    // it never triggers new reads, so it adds no per-tick acquisition cost.
    spaceFor(bot,r,tick){if(!on)return null;const s=state(bot,r,tick);return s.adapter?.space||null;},
    // SUPPLY-01 (v0.5.368): first-person records. The bot's own current cells
    // and the cells its digging just exposed are facts the bot has firsthand
    // (it is standing in them / it dug them), so they are written straight
    // into the observed space WITHOUT going through the request queue or
    // the acquisition budget. v367 measurement: cave-session requests mostly
    // ended UNKNOWN / work-budget / observations=0 and even the bot's own
    // cell never entered the space, so the cave classifier never received
    // any input at all. The write set is tiny and caller-bounded (body
    // cells + one dug cell and its neighbours), priced as plain space puts;
    // it never reads the world itself — callers pass the typeIds they
    // firsthandedly know. Returns the number of cells confirmed.
    recordFirstPerson(bot,r,cells,tick){
      if(!on||!Array.isArray(cells)||!cells.length)return 0;
      const s=state(bot,r,tick),space=s.adapter?.space;if(!space)return 0;
      const air=[],surfaces=[];
      for(const c of cells){
        if(!c||!Number.isFinite(c.x)||!Number.isFinite(c.y)||!Number.isFinite(c.z)||typeof c.typeId!=='string')continue;
        const cell={x:Math.floor(c.x),y:Math.floor(c.y),z:Math.floor(c.z)};
        if(isAir(c.typeId))air.push(cell);else surfaces.push({cell,typeId:c.typeId});
      }
      if(!air.length&&!surfaces.length)return 0;
      const l=bot.location,eye={x:l.x,y:l.y+1.6,z:l.z};
      const write=space.recordRay({air,surfaces,dimension:s.dimension,revision:s.revision??0,sampleTick:tick,at:clock(),source:'first-person',eye,protect:false,owner:'first-person',maxWrites:air.length+surfaces.length});
      return write.confirmed||0;
    },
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
      if(lastPumpTick!==null)timeCreditMs=Math.min(SHADOW_TIME_CREDIT_CAP_MS,timeCreditMs+Math.max(0,tick-lastPumpTick)*SHADOW_TIME_ACCRUAL_MS_PER_TICK);
      lastPumpTick=tick;
      const slice=Math.min(SHADOW_TIME_SLICE_MS,Math.max(0,timeCreditMs));
      const hasTime=()=>clock()-pumpStart<slice;
      budget.setWorkLimit(SHADOW_ADAPT_LEVELS[level].workLimit);
      budget.begin(tick);
      budget.setTimeGate(hasTime);
      try{
        const live=new Set(entries.map(e=>e.bot.id));
        for(const id of states.keys())if(!live.has(id))states.delete(id);
        const offset=entries.length?tick%entries.length:0;
        for(const {bot,r} of [...entries.slice(offset),...entries.slice(0,offset)]){
          const s=state(bot,r,tick);
          const items=[...s.queue.entries()];
          const hasPriority=items.some(([,q])=>q.priority);
          // SUPPLY-02 (v0.5.369, ANALYSIS §5-A1): with the shared slice
          // exhausted, ordinary work still waits for a fresh tick — but a bot
          // with a queued priority request (cave discovery / cave session) is
          // still visited, so the priority entries below get their chance.
          if(slice<=0&&!hasPriority)continue;
          // Material-change gate + per-tick quota: shadow work is spread over
          // ticks instead of being repaid in full on every pose change.
          // SUPPLY-02: priority entries are ordered first (their partials
          // first of all) and the quota counts entries actually processed,
          // so a non-material entry no longer eats the tick's only slot.
          const start=items.length?s.rr%items.length:0;
          const rotated=[...items.slice(start),...items.slice(0,start)];
          const byPartial=list=>[...list.filter(([,q])=>q.lastResult?.status==='partial'),...list.filter(([,q])=>q.lastResult?.status!=='partial')];
          const ordered=[...byPartial(rotated.filter(([,q])=>q.priority)),...byPartial(rotated.filter(([,q])=>!q.priority))];
          let processed=0;
          for(const [key,q] of ordered){
            if(processed>=SHADOW_ADAPT_LEVELS[level].maxRequests)break;
            if(slice<=0&&!q.priority)continue;
            const p=pose(bot,q.request.requestId,tick);
            if(q.dirLevel===level&&!materialChange(q,p,tick,SHADOW_ADAPT_LEVELS[level].heartbeat))continue;
            // Reserve gate: new acquisitions wait for a fresh tick instead of
            // stacking a full re-walk onto an already-spent tick budget.
            // Priority entries are exempt (the shared unit cap still bounds
            // them): the reserve is part of what starved discovery in v368.
            if(!q.priority&&q.lastResult?.status!=='partial'&&budget.unitsLeft()<SHADOW_TICK_RESERVE_UNITS)continue;
            if(q.priority){
              // Guaranteed minimum slice for this entry, measured from the
              // moment its processing starts (not from the pump start, which
              // other bots / frontier work may already have consumed).
              const pStart=clock();
              budget.setTimeGate(()=>clock()-pStart<SHADOW_PRIORITY_SLICE_MS);
              try{processEntry(s,bot,key,q,tick);}finally{budget.setTimeGate(hasTime);}
            }else processEntry(s,bot,key,q,tick);
            processed++;
          }
          s.rr+=Math.max(1,processed);
          // SUPPLY-02: while a priority sample is unfinished (partial), the
          // frontier scan — the pump's other large consumer — yields to it.
          const priorityPending=items.some(([,q])=>q.priority&&q.lastResult?.status==='partial');
          if(!priorityPending)advanceFrontier(s,tick,hasTime);
        }
      }finally{
        budget.setTimeGate(null);
        const elapsed=Math.max(0,clock()-pumpStart);
        timeCreditMs-=elapsed;
        const st=budget.stats();
        costAcc.providerReads+=st.providerReads;costAcc.ddaSteps+=st.ddaSteps;costAcc.cellWrites+=st.cellWrites;costAcc.frontierVisits+=st.frontierVisits;costAcc.workUnits+=st.workUnits;costAcc.ms+=elapsed;
        if(costWindowStart===null)costWindowStart=tick;
        if(tick-costWindowStart>=19){
          const average=costAcc.ms/20;
          if(average>SHADOW_ADAPT_UP_MS_PER_TICK){level=Math.min(SHADOW_ADAPT_LEVELS.length-1,level+1);calmWindows=0;}
          else if(average<SHADOW_ADAPT_DOWN_MS_PER_TICK){
            calmWindows++;
            if(calmWindows>=SHADOW_ADAPT_DOWN_WINDOWS){level=Math.max(0,level-1);calmWindows=0;}
          }else calmWindows=0;
          for(const c of legacyCosts.values())emit('perception:producer_cost',{...c,sampleTick:tick});legacyCosts.clear();
          emit('perception:producer_cost',{botId:'all',producer:'perception-shadow',scope:'shadow',level,timeCreditMs:Math.round(timeCreditMs),timeSliceMs:slice,providerReads:costAcc.providerReads,ddaSteps:costAcc.ddaSteps,rays:0,ms:Math.round(costAcc.ms),cellWrites:costAcc.cellWrites,frontierVisits:costAcc.frontierVisits,workUnits:costAcc.workUnits,sampleTick:tick});
          costAcc={providerReads:0,ddaSteps:0,cellWrites:0,frontierVisits:0,workUnits:0,ms:0};costWindowStart=tick;
        }
      }
    }
  };
}
