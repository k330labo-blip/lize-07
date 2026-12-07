// Stage 2: a session owns the order, observations and progress. No Minecraft API.
// Stage 3: the strategy rotation gains the cave strategy at the head
// (cave -> relocate -> branchmine, INTEGRATED_DESIGN §2.5). GATHER_VERSION 2;
// v1 snapshots are migrated on restore (old 0=branchmine -> 2, old 1=relocate -> 1).
export const GATHER_VERSION = 2;
export const STRATEGIES = ['cave', 'relocate', 'branchmine'];
export const ZERO_ATTEMPTS = 3; // Design value; calibration belongs to stage 5.
export const REPORT_ATTEMPTS = 6; // Design value, not a deadline.
export function ownsGatherLeg(leg, requiredLevel) {
  return !!leg && !leg.sustain && leg.type === 'gather' && requiredLevel >= 2;
}
const encode = (_key,value) => value instanceof Set ? {$gatherSet:[...value]} : value instanceof Map ? {$gatherMap:[...value]} : value;
const decode = (_key,value) => value?.$gatherSet ? new Set(value.$gatherSet) : value?.$gatherMap ? new Map(value.$gatherMap) : value;
const copy = value => JSON.parse(JSON.stringify(value,encode));
export class GatherSession {
  constructor({orderId, taskId, legId, epoch=1, dimension, item, need, emit=()=>{}, seenLimit=256}) {
    if (![orderId,taskId,legId,dimension,item].every(v=>typeof v==='string'&&v)) throw Error('incomplete gather identity');
    Object.assign(this,{orderId,taskId,legId,epoch,dimension,item,need,emit,seenLimit});
    this.status='active'; this.strategy=0; this.zeros=[0,0,0]; this.attempts=0; this.sinceYield=0;
    this.ledger={have:null,highWater:null,yield:0,collected:0,exposure:0,advance:0};
    this.seen=new Set(); this.best=new Map(); this.attempt=null; this.closed=new Set(); this.episodeOpen=false;
    this.candidates=new Map(); this.requests=new Map(); this.failures=[]; this.cleanup=new Map();
    this.oreState=null;this.attachments={};this.memory=null;this.savedOrder=null;this.handoffSerial=0;this.terminal=null; this.transitions=new Map(); this.suspension=null; this.lastTick=null; this.lastObservation='UNKNOWN';
    this.ev('strategy',{from:null,to:0,reason:'start'});
  }
  ev(key,fields={}) { this.emit('gather:'+key,{orderId:this.orderId,strategy:this.strategy,attempt:this.attempts,...fields}); }
  accepts(identity) { return !this.terminal && identity?.orderId===this.orderId && identity.epoch===this.epoch && identity.dimension===this.dimension; }
  sampleInventory(have) {
    if(this.status!=='active'||!Number.isFinite(have)||have<0)return false;
    const high=this.ledger.highWater;this.ledger.have=have;
    if(high===null){this.ledger.highWater=have;return false;}
    if(have<=high)return false;
    this.ledger.highWater=have;this.ledger.yield+=have-high;this.sinceYield=0;this.ev('progress',{kind:'yield',delta:have-high});return true;
  }
  collected(amount) { if(Number.isFinite(amount)&&amount>0)this.ledger.collected+=amount; } // Diagnostic only; pickup is not progress.
  first(key) { if(this.seen.has(key)||this.seen.size>=this.seenLimit)return false;this.seen.add(key);return true; }
  // v0.5.385: 散策のタイル被覆・経由点到着は別枠 (古い順に捨てる・非保存)。共有の seen を使うと数十本の経由点で枠が埋まり、
  // 以後の候補・到着が進捗に数えられなくなる。重複排除は呼び出し側 (被覆集合・経由点番号) も持つ。
  firstSurvey(key) { const set=this.surveySeen||(this.surveySeen=new Set());if(set.has(key))return false;set.add(key);if(set.size>this.seenLimit)set.delete(set.values().next().value);return true; }
  expose(kind,id,identity) {
    if(this.status!=='active'||identity&&!this.accepts(identity)||!(kind==='tile'?this.firstSurvey(`${this.dimension}|${kind}|${id}`):this.first(`${this.dimension}|${kind}|${id}`)))return false;
    this.ledger.exposure++;this.ev('progress',{kind:'exposure',delta:1,source:kind});return true;
  }
  approach(id,distance) {
    if(this.status!=='active'||!Number.isFinite(distance)||distance<0)return false;
    const old=this.best.get(id);
    if(old===undefined){if(this.best.size<this.seenLimit)this.best.set(id,distance);return false;}
    if(distance>=old)return false;this.best.set(id,distance);this.ledger.advance+=old-distance;this.ev('progress',{kind:'advance',delta:old-distance});return true;
  }
  arrive(kind,id) {
    if(this.status!=='active'||!(kind==='survey'?this.firstSurvey(`${this.dimension}|arrival:${kind}|${id}`):this.first(`${this.dimension}|arrival:${kind}|${id}`)))return false;
    this.ledger.advance++;this.ev('progress',{kind:'advance',delta:1,source:kind});return true;
  }
  beginAttempt(token,kind) {
    if(this.status!=='active'||this.attempt||this.closed.has(token))return false;
    this.attempt={token,kind,start:{...this.ledger}};return true;
  }
  closeAttempt(token,{known=true,observation='observed'}={}) {
    if(this.status!=='active'||!known||!this.attempt||this.attempt.token!==token||this.closed.has(token))return false;
    const start=this.attempt.start;this.closed.add(token);if(this.closed.size>256)this.closed.delete(this.closed.values().next().value);
    this.attempt=null;this.attempts++;this.sinceYield=this.ledger.yield>start.yield?0:this.sinceYield+1;this.lastObservation=observation;
    const zero=this.ledger.yield===start.yield&&this.ledger.exposure===start.exposure&&this.ledger.advance===start.advance;
    // EPISODE-HOLD-01 (v0.5.372, F3): while a cave episode is open on strategy 0,
    // the episode owns the completion judgement (caveCompletion: frontier spent +
    // ores taken), so the generic zero-attempt rotation must not retire the
    // strategy mid-episode. In the s371-c run, goal #2 stood for ~3s before
    // zeros[0] hit 3 (two of them piled up during the descent, before the
    // episode even opened) and strategy_changed tore the episode down with its
    // work never created. The main side mirrors r.cave into episodeOpen every
    // tick (tickGatherSupervisor); the streak is preserved, not reset, so
    // accounting resumes where it left off once the episode closes.
    const episodeHeld=this.strategy===0&&this.episodeOpen===true;
    this.zeros[this.strategy]=zero?(episodeHeld?this.zeros[this.strategy]:this.zeros[this.strategy]+1):0;
    if(this.sinceYield>REPORT_ATTEMPTS&&(this.sinceYield-1)%REPORT_ATTEMPTS===0)this.report('interim');
    if(this.zeros[this.strategy]>=ZERO_ATTEMPTS){
      this.ev('stalled',{zeros:[...this.zeros],ledger:{...this.ledger}});
      if(this.strategy<STRATEGIES.length-1){const from=this.strategy;this.strategy++;this.ev('strategy',{from,to:this.strategy,reason:'zero_attempts',ledger:{...this.ledger}});}
      else {this.status='suspended';this.suspension={reason:'all_strategies_stalled',resumeCondition:'owner_instruction',automatic:false,snapshot:{...this.ledger}};this.report('all_strategies_stalled');}
    }
    return true;
  }
  // CAVE-DISCOVERY-01 (v0.5.366): cave discovery was actually evaluated, so a
  // zero streak the digging machinery piled onto strategy 0 does not stand:
  // the cave budget is spent by the cave strategy's own execution (episodes,
  // cave attempts), not by branchmine attempts that closed while discovery
  // had not run with any material (s364-b M3: zeros hit 3 during the descent
  // and strategy 0 rotated away ~68s after the bot reached the cavity).
  // Returns the wiped streak (0 = nothing to wipe / not applicable).
  noteDiscoveryEvaluated() {
    if(this.status!=='active'||this.strategy!==0||this.zeros[0]<=0)return 0;
    const wiped=this.zeros[0];this.zeros[0]=0;
    this.ev('discovery',{zerosReset:wiped});
    return wiped;
  }
  // A strategy that is *used up* (e.g. the cave is exhausted) advances without
  // counting as a stall: the zero streak belongs to no-progress, not to completion.
  exhaustStrategy(reason='exhausted') {
    if(this.status!=='active')return false;
    if(this.strategy>=STRATEGIES.length-1)return false;
    const from=this.strategy;this.strategy++;this.attempt=null;
    this.ev('strategy',{from,to:this.strategy,reason,ledger:{...this.ledger}});
    return true;
  }
  report(reason) { this.ev('report',{reason,tried:this.zeros.map((zero,strategy)=>({strategy,zero})),lastObservation:this.lastObservation,cause:reason==='interim'?'no_recent_yield':'no_observed_progress',yield:this.ledger.yield,remaining:this.ledger.have===null?null:Math.max(0,this.need-this.ledger.have)}); }
  registerCleanup(name,fn,scope='execution') { this.cleanup.set(name,{fn,scope}); }
  snapshot() {
    return {v:GATHER_VERSION,...Object.fromEntries(['orderId','taskId','legId','epoch','dimension','item','need','seenLimit','status','strategy','zeros','attempts','sinceYield','ledger','attempt','terminal','suspension','lastObservation','memory','savedOrder','handoffSerial','oreState','attachments'].map(k=>[k,copy(this[k])])),seen:[...this.seen],best:[...this.best],closed:[...this.closed],candidates:copy([...this.candidates]),requests:copy([...this.requests]),failures:this.failures.slice(-32),transitions:[...this.transitions].map(([k,v])=>[k,{record:v.record,done:[...v.done]}])};
  }
  static restore(raw,emit=()=>{}) {
    if(raw?.v===1){
      // v1 -> v2: strategy 0 was branchmine (now 2), 1 was relocate (now 1);
      // zeros [branch, relocate] -> [cave=0, relocate, branch].
      raw={...raw,v:GATHER_VERSION,strategy:raw.strategy===0?2:1,zeros:[0,raw.zeros?.[1]||0,raw.zeros?.[0]||0]};
    }
    if(raw?.v!==GATHER_VERSION||!['active','suspended','ended'].includes(raw.status)||raw.status==='suspended'&&(!raw.suspension?.reason||!raw.suspension?.resumeCondition||!raw.suspension?.snapshot))return null;
    if(!Array.isArray(raw.zeros)||raw.zeros.length!==STRATEGIES.length||!Number.isInteger(raw.strategy)||raw.strategy<0||raw.strategy>=STRATEGIES.length)return null;
    try {const s=new GatherSession({...raw,emit:()=>{}});raw=JSON.parse(JSON.stringify(raw),decode);Object.assign(s,raw,{emit,cleanup:new Map(),seen:new Set(raw.seen),best:new Map(raw.best),closed:new Set(raw.closed),candidates:new Map(raw.candidates),requests:new Map(raw.requests),transitions:new Map((raw.transitions||[]).map(([k,v])=>[k,{record:v.record,done:new Set(v.done)}])),lastTick:null});return s;}catch{return null;}
  }
}
// Commit the transition before *any* cleanup. Failed cleanup is retryable by ID.
export function endGatherOrder(s,{route,terminalId,reason=route,resumeCondition='owner_instruction',save}) {
  if(!['complete','cancel','stalled','suspend','replace'].includes(route)||!terminalId||!reason||!resumeCondition||typeof save!=='function')throw Error('invalid gather exit');
  const key=s.orderId+':'+terminalId;
  let committed=s.transitions.get(key);
  if(!committed){
    if(s.terminal)return true;
    const terminal=route==='complete'||route==='cancel';
    const record={orderId:s.orderId,terminalId,route,reason,status:terminal?'ended':route==='replace'?'active':'suspended',suspension:terminal||route==='replace'?null:{reason,resumeCondition,automatic:route==='suspend'&&resumeCondition!=='owner_instruction',snapshot:{...s.ledger}}};
    try{if(save(record)!==true)return false;}catch{return false;}
    committed={record,done:new Set()};s.transitions.set(key,committed);s.status=record.status;s.suspension=record.suspension;if(terminal)s.terminal=record;
    s.ev('handoff',{route,reason,terminalId});
  }
  for(const [name,c] of s.cleanup){
    if(committed.done.has(name)||committed.record.status!=='ended'&&c.scope!=='execution')continue;
    try{if(c.fn(committed.record)===false)return false;committed.done.add(name);}catch{return false;}
  }
  return true;
}
export class GatherSupervisor {
  constructor({gapTicks=40}={}){this.gapTicks=gapTicks;}
  tick(s,{tick,have=null}={}) {
    if(!s||s.status!=='active')return;
    if(s.lastTick!==null&&tick-s.lastTick>this.gapTicks)s.ev('owner_gap',{from:s.lastTick,to:tick});
    s.lastTick=tick;s.sampleInventory(have);
  }
  resume(s,{worldKnown,inventoryKnown,explicit=false}={}) {
    if(s.status!=='suspended'||!worldKnown||!inventoryKnown||!s.suspension?.automatic&&!explicit)return false;
    s.status='active';s.suspension=null;s.lastTick=null;s.ev('handoff',{route:'resume'});return true;
  }
}
