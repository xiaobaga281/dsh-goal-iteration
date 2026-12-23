/** Finite current observations, not a second acceptance gate. No shell/model calls. */
import { relative, resolve } from 'node:path'
import { withinRoot, isProtectedArtifact } from './artifacts.js'
import { currentJsonCoverage, visualReceiptCovers } from './trusted-evidence.js'
import { groundedJsonTests } from './progress-policy.js'

const arr=v=>Array.isArray(v)?v:[]
const domain=['sessionId','goalId','anchorHash','contractRevision','root','routeKey','accessKey']
const audit=['sessionId','goalId','revision','contractRevision','anchorHash','routeKey','accessKey']
const samePath=(a,b)=>typeof a==='string' && typeof b==='string' && relative(resolve(a),resolve(b))===''
const canon=p=>p.replace(/\\/g,'/')
const CELL=/^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i
const cell=s=>{const m=CELL.exec(s);if(!m)return;const col=[...m[1].toUpperCase()].reduce((a,c)=>a*26+c.charCodeAt(0)-64,0),row=+m[2];if(col<=16384 && row<=1048576)return [col,row]}
function column(i){let s='';for(;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s}
function visualUnits(p,r) {
  if(!r.visual || typeof r.visual!=='boolean')return
  if(p.sheet) {
    if(typeof p.sheet!=='string' || p.sheet.length>100 || p.sheet.includes('\0') || p.pages!==undefined)return
    if(!p.range) return {required:['sheet'],observed:visualReceiptCovers(r,{sheet:p.sheet})?['sheet']:[]}
    const bounds=p.range.split(':');if(bounds.length>2)return
    const a=cell(bounds[0]),b=cell(bounds[1]??bounds[0])
    if(!a||!b||b[0]<a[0]||b[1]<a[1]||(b[0]-a[0]+1)*(b[1]-a[1]+1)>256 || !arr(r.sheets).length || r.sheets.length>256)return
    const required=[],observed=[]
    for(let y=a[1];y<=b[1];y++)for(let x=a[0];x<=b[0];x++){
      const addr=column(x)+y,key='cell:'+addr;required.push(key)
      if(visualReceiptCovers(r,{sheet:p.sheet,range:addr}))observed.push(key)
    }
    return {required,observed}
  }
  const all=p.pages==='all', n=r.totalPages
  if(all && (!Number.isSafeInteger(n)||n<1||n>256))return
  const pages=all?Array.from({length:n},(_,i)=>i+1):p.pages
  if(!Array.isArray(pages)||!pages.length||pages.length>256||pages.some(i=>!Number.isSafeInteger(i)||i<1) ||
     new Set(pages).size!==pages.length || arr(r.pages).length>10000)return
  const seen=new Set(arr(r.pages)), sorted=[...pages].sort((a,b)=>a-b)
  return {required:sorted.map(i=>'page:'+i),observed:sorted.filter(i=>seen.has(i)).map(i=>'page:'+i)}
}
export function observeProgress({contract,anchor,scope={},manifest=[],receipts,proof}={}) {
  const identity=Object.fromEntries(domain.filter(k=>scope[k]!==undefined).map(k=>[k,scope[k]]))
  const units=[],unknown=[], current={identity,units,unknown}
  const requirements=arr(contract?.requirements).filter(r=>r?.critical!==false)
  const stamp=proof?.receipt?.scope
  const sameStamp=s=>s && audit.every(k=>s[k]===scope[k])
  if(!scope.sessionId || !scope.goalId || !scope.anchorHash || !scope.routeKey || !scope.root || !scope.revision ||
     contract?.goalId!==scope.goalId || contract?.anchorHash!==scope.anchorHash || contract?.revision!==scope.contractRevision ||
     !sameStamp(stamp) || !samePath(stamp?.root,scope.root)) {
    unknown.push(...requirements.map(r=>r.id));return current
  }
  const obs=receipts instanceof Map?receipts:new Map(), cache=new Map()
  const deps=new Map(arr(proof.dependencies).map(x=>[x.id,x]))
  const revoked=new Set(arr(proof.changed))
  for(const p of arr(proof.problems))if(p.artifactId && /^(?:EVIDENCE_SCOPE_UNAVAILABLE|EVIDENCE_VERSION_CHANGED|EVIDENCE_DEPENDENCY_CHANGED)$/.test(p.code))revoked.add(p.artifactId)
  let count=0
  for(const req of requirements){
    const p=req.evidencePolicy
    const json=p?.kind==='artifact' && groundedJsonTests(p,req.quote,anchor)
    if((!json && p?.kind!=='visual') || typeof p?.artifact!=='string' || p.artifact.length>512 || !p.artifact) {unknown.push(req.id);continue}
    const target=canon(p.artifact)
    // Use an unambiguous named path, not a:NN (reassigned on other scopes)
    // or an ambiguous basename, for cross-round business object comparison.
    const candidates=arr(manifest).filter(f=>f?.relevant===true && typeof f.path==='string' &&
      (canon(f.path)===target || canon(relative(scope.root,f.path))===target))
    const f=candidates.length===1?candidates[0]:undefined, d=deps.get(f?.id), r=obs.get(f?.id)
    if(!f || !d || !r || revoked.has(f.id) || !['fresh','unchecked','unreadable'].includes(f.status) ||
       !f.hash || f.hash!==d.hash||f.hash!==r.hash||!samePath(f.path,d.path)||!samePath(f.path,r.path)||
       !sameStamp(r.scope)|| !withinRoot(scope.root,f.path)||isProtectedArtifact(f.path)) {unknown.push(req.id);continue}
    let data
    if(json && r.bodyRead===true && /\.json$/i.test(f.path)) {
      const cached=proof.jsonCoverage?.get?.(req.id)
      if(cached?.id===f.id && cached.version===f.hash && cached.required.length===json.length && cached.required.every((k,i)=>k==='json:'+json[i].path)) {
        const {required,observed,semantics,rechecked}=cached;data={required,observed,semantics,rechecked}
      } else data=currentJsonCoverage(json,f,scope,r,cache)
    } else if(!json && p.kind==='visual'){
      const v=visualUnits(p,r);if(v)data={...v,semantics:'observed'}
    }
    if(!data || data.invalidJson || count+data.required.length>1024) {unknown.push(req.id);continue}
    count+=data.required.length
    units.push({criterionId:req.id,objectKey:JSON.stringify([p.kind,target,p.sheet||'']),version:f.hash,...data})
  }
  return current
}
