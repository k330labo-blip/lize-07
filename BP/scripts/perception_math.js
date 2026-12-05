// Pure geometry for the stage-1 observation boundary. No world provider here.
export const PERCEPTION_MAX_DISTANCE = 64;
export const PERCEPTION_FOV = 120;
export const cellKey = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
export const neighbours = p => [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].map(([x,y,z])=>({x:p.x+x,y:p.y+y,z:p.z+z}));
export const isAir = id => ['minecraft:air','minecraft:cave_air','minecraft:void_air'].includes(id);
export function validPose(p) {
  return !!p && ['x','y','z'].every(k=>Number.isFinite(p.actualEye?.[k])) && Number.isFinite(p.actualYaw) && Number.isFinite(p.actualPitch) && Number.isFinite(p.appliedTick);
}
export function poseKey(p) { return JSON.stringify([p.actualEye?.x,p.actualEye?.y,p.actualEye?.z,p.actualYaw,p.actualPitch]); }
// SUPPLY-02 (v0.5.369, work-v368-analysis/ANALYSIS §5-A2): exploration-direction
// requests build their rays from the direction set (absolute pitches), never
// from the bot's actual pitch, so a pitch-only pose change cannot change the
// sample geometry. For those requests the pose identity excludes pitch:
// otherwise the look sweep's pitch steps (±30°) reset every in-flight sample
// (rayIndex back to 0) and partial continuation never accumulates.
export function poseKeyNoPitch(p) { return JSON.stringify([p.actualEye?.x,p.actualEye?.y,p.actualEye?.z,p.actualYaw]); }
export function inView(p, target) {
  if (!validPose(p)) return false;
  const e=p.actualEye, dx=target.x-e.x,dy=target.y-e.y,dz=target.z-e.z;
  if (Math.hypot(dx,dy,dz)>PERCEPTION_MAX_DISTANCE+1e-9) return false;
  if (Math.hypot(dx,dz)<1e-9) return true;
  const bearing=Math.atan2(-dx,dz)*180/Math.PI;
  return Math.abs(((bearing-p.actualYaw+540)%360)-180)<=PERCEPTION_FOV/2+1e-9;
}
export function direction(yaw,pitch=0) {
  const y=yaw*Math.PI/180,p=pitch*Math.PI/180;
  return {x:-Math.sin(y)*Math.cos(p),y:-Math.sin(p),z:Math.cos(y)*Math.cos(p)};
}
// At an edge/corner visit ALL touching cells. Partial and unknown stop the ray.
export function rayCells(eye, dir, distance=24) {
  const n=Math.hypot(dir.x,dir.y,dir.z);
  if (!n || !Number.isFinite(n)) return [];
  const d={x:dir.x/n,y:dir.y/n,z:dir.z/n},axes=['x','y','z'];
  const c=Object.fromEntries(axes.map(k=>[k,Math.floor(eye[k])])),step={},next={},delta={};
  for(const k of axes){step[k]=Math.sign(d[k]);delta[k]=d[k]?Math.abs(1/d[k]):Infinity;next[k]=d[k]?((c[k]+(d[k]>0?1:0)-eye[k])/d[k]):Infinity;}
  const out=[{...c}],seen=new Set([cellKey(c)]);
  for(let i=0;i<512;i++) {
    const t=Math.min(...axes.map(k=>next[k]));
    if(t>Math.min(PERCEPTION_MAX_DISTANCE,distance)+1e-9 || !Number.isFinite(t))break;
    const tied=axes.filter(k=>Math.abs(next[k]-t)<1e-9);
    for(let bits=1;bits<(1<<tied.length);bits++){
      const p={...c};tied.forEach((k,j)=>{if(bits&(1<<j))p[k]+=step[k];});
      const key=cellKey(p);if(!seen.has(key)){seen.add(key);out.push(p);}
    }
    for(const k of tied){c[k]+=step[k];next[k]+=delta[k];}
  }
  return out;
}
export function downstreamState(result) { return result?.status==='complete' ? 'OBSERVED' : 'UNKNOWN'; }
