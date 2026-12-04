import {createObservationAdapter,createAcquisitionBudget} from './observation_adapter.js';
import {poseKey,cellKey,inView} from './perception_math.js';
// Stage 1 never returns a decision to the planner. All hooks return legacy values.
export function createPerceptionShadow({emit=()=>{},clock=()=>Date.now()}={}){
  const budget=createAcquisitionBudget(),states=new Map(),legacyCosts=new Map();
  function state(bot,r,tick){
    let s=states.get(bot.id);
    if(!s){s={bot,r,epoch:0,task:null,leg:null,dimension:null,queue:new Map(),adapter:createObservationAdapter({budget,emit,clock})};states.set(bot.id,s);}
    const task=r.mission||r.longtask||null,leg=r.mineLeg||null;
    if(s.task!==task||s.leg!==leg||s.dimension!==bot.dimension.id){
      s.epoch++;s.task=task;s.leg=leg;s.dimension=bot.dimension.id;
      s.context={taskId:`${bot.id}:task:${s.epoch}`,legId:`${bot.id}:leg:${s.epoch}`,epoch:s.epoch,dimension:s.dimension};
      s.adapter.invalidate(s.context,tick);for(const id of [...s.adapter.requests.keys()])s.adapter.retire(id);s.queue.clear();
    }
    s.bot=bot;s.r=r;return s;
  }
  function pose(bot,id,tick){let rot=null;try{rot=bot.getRotation();}catch{}
    const l=bot.location;return {requestId:id,actualEye:{x:l.x,y:l.y+1.6,z:l.z},actualYaw:rot?.y,actualPitch:rot?.x,appliedTick:tick};
  }
  function enqueue(bot,r,producer,{point=null,legacyAccepted=false,legacyFrontier=null,legacyYawProvided=true,revision=null}={},tick=0){
    const s=state(bot,r,tick);revision=revision??s.revision??0;const localKey=`${producer}:view`;
    let q=s.queue.get(localKey);
    if(q){q.legacyAccepted=legacyAccepted;q.legacyFrontier=legacyFrontier;q.point=point;q.legacyYawProvided=legacyYawProvided;q.request.revision=revision;q.decisionPose=pose(bot,q.request.requestId,tick);return q.request.requestId;}
    const request=s.adapter.request({...s.context,localKey,producer,revision,target:{kind:'exploration-direction',basis:'current-eye'},distance:24},tick);
    if(!request){emit('perception:shadow_diff',{...s.context,producer,legacyAccepted,newState:'UNKNOWN',reason:'queue-full'});return null;}
    q={request,decisionPose:pose(bot,request.requestId,tick),legacyAccepted,legacyFrontier,legacyYawProvided,point,lastResult:null,poseKey:null,addedTick:tick};s.queue.set(localKey,q);return request.requestId;
  }
  return {
    enqueue,budget,states,
    terrainChanged(bot,r,tick){const s=state(bot,r,tick);s.revision=(s.revision||0)+1;for(const q of s.queue.values())q.request.revision=s.revision;},
    // Existing provider calls remain synchronous and unbudgeted: no safety delay.
    // These counters are explicitly legacy scope, separate from the 256 shadow cap.
    measure(bot,producer,kind,fn){
      const start=clock(),k=`${bot.id}:${producer}`,c=legacyCosts.get(k)||{botId:bot.id,producer,scope:'legacy',providerReads:0,ddaSteps:null,rays:0,ms:0};
      c.providerReads++;if(kind==='ray')c.rays++;
      try{return fn();}finally{c.ms+=Math.max(0,clock()-start);legacyCosts.set(k,c);}
    },
    pump(entries,tick){
      budget.begin(tick);
      const live=new Set(entries.map(e=>e.bot.id));
      for(const id of states.keys())if(!live.has(id))states.delete(id);
      const offset=entries.length?tick%entries.length:0;
      for(const {bot,r} of [...entries.slice(offset),...entries.slice(0,offset)]){
        const s=state(bot,r,tick);
        // No scan is queued by hazards; these are observations at the existing decision boundary.
        for(const [key,q] of s.queue){
          let req=q.request,p=pose(bot,req.requestId,tick);
          let changed=q.poseKey!==poseKey(p)||req.poseRevision!==req.revision;
          if(tick-req.createdTick>=100 && !changed && req.status!=='complete'){
            const recovered=s.adapter.recover(req.requestId,tick);if(recovered){q.request=req=recovered;p=pose(bot,req.requestId,tick);q.lastResult=null;changed=true;}
          }
          if(q.lastResult&&!changed&&q.lastResult.status!=='partial')continue;
          if(changed){req.directions=[-45,0,45].flatMap(offset=>[-35,0,35].map(pitch=>({yaw:p.actualYaw+offset,pitch})));}
          q.poseKey=poseKey(p);
          if(!s.adapter.applyPose(req.requestId,p,s.context)){
            const result=s.adapter.sample(req.requestId,{context:s.context,actualPose:p,tick,decisionId:tick,provider:()=>null});
            if(result&&result!==q.lastResult){emit('perception:shadow_diff',{...s.context,requestId:req.requestId,producer:req.producer,legacyAccepted:q.legacyAccepted,newState:'UNKNOWN',reason:'yaw-or-pose-unknown'});q.lastResult=result;}
            continue;
          }
          q.poseKey=poseKey(p);
          const result=s.adapter.sample(req.requestId,{context:s.context,actualPose:p,tick,decisionId:tick,provider:(x,y,z)=>bot.dimension.getBlock({x,y,z})?.typeId??null});
          if(!result||!s.adapter.acceptResult(result,s.context))continue;
          if(result!==q.lastResult){
            q.lastResult=result;
            const seen=q.point?result.observations.some(o=>cellKey(o.cell)===cellKey(q.point)):result.status==='complete';
            const decisionVisible=!q.point||inView(q.decisionPose,{x:Math.floor(q.point.x)+.5,y:Math.floor(q.point.y)+.5,z:Math.floor(q.point.z)+.5});
            const newState=q.point&&seen&&decisionVisible?'OBSERVED':'UNKNOWN';
            const pending=[...s.queue.values()].flatMap(v=>[...(v.lastResult?.unprocessed||[]).map(u=>u.anchor).filter(Boolean),...(v.lastResult?.rangeBoundaries||[])]);
            const frontier=s.adapter.space.frontier(s.dimension,{pending});
            const counts={unvisited:0,blocked:0,'acquisition-incomplete':0};for(const f of frontier.frontiers)counts[f.state]++;
            emit('perception:frontier_changed',{...s.context,requestId:req.requestId,producer:req.producer,counts,exhausted:frontier.exhausted});
            emit('perception:shadow_diff',{...s.context,requestId:req.requestId,producer:req.producer,legacyAccepted:q.legacyAccepted,legacyYawProvided:q.legacyYawProvided,newState,comparison:q.point?'candidate':q.legacyFrontier!==null?'frontier':'coverage',different:q.point?q.legacyAccepted!==(newState==='OBSERVED'):null,legacyFrontier:q.legacyFrontier,newFrontier:frontier.frontiers.length,frontierCounts:counts,status:result.status,reason:!decisionVisible?'decision-fov-or-pose':result.reason,legacyDecisionTick:q.decisionPose.appliedTick,sampleTick:tick});
          }
          // Completed queue entries are retained until pose/revision changes; bound the working queue.
          if(s.queue.size>32&&req.status==='complete'){s.adapter.retire(req.requestId);s.queue.delete(key);}
        }
      }
      for(const c of legacyCosts.values())emit('perception:producer_cost',{...c,sampleTick:tick});legacyCosts.clear();
    }
  };
}
