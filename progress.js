/**
 * Advises the next already-authorized round. Stored bits describe past observations,
 * never receipts, a verdict, nor a reason to change the contract or settle debt.
 */
import { createHash } from 'node:crypto'

const MAX_OBJECTS = 24, MAX_UNITS = 2048
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32)
const tag = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
const str = (v,max=4096) => typeof v === 'string' && v.length > 0 && v.length <= max
const seq = n => Number.isSafeInteger(n) && n >= 0

/** Accept only bounded digests/bitmaps, never free text from an old sidecar. */
export function normalizeProgressState(s) {
  if (!s || s.v !== 1 || !tag(s.scope) || !seq(s.round)
      || !Array.isArray(s.objects) || !s.objects.length || s.objects.length > MAX_OBJECTS) return
  let count=0
  const objects=[], keys=new Set()
  for(const o of s.objects) {
    if(!o || !tag(o.key) || keys.has(o.key) || !tag(o.version) || !seq(o.size) || !o.size
        || (count+=o.size)>MAX_UNITS || ![o.mask,o.ever].every(s=>typeof s==='string' && s.length===2*Math.ceil(o.size/8) && /^[a-f0-9]+$/.test(s))) return
    const tail=o.size%8
    if(tail && parseInt(o.ever.slice(-2),16) >= 2**tail) return
    const current=Buffer.from(o.mask,'hex'), any=Buffer.from(o.ever,'hex')
    if(current.some((b,i)=>(b & ~any[i])!==0)) return
    keys.add(o.key); objects.push({key:o.key,version:o.version,size:o.size,mask:o.mask,ever:o.ever})
  }
  return {v:1,scope:s.scope,round:s.round,objects}
}

const UNOBSERVED='0'.repeat(32)
/** Only for a natural continuation of the same goal/intent when the CURRENT
 * observation is unavailable. Retain spent credit, not last-version evidence. */
export function invalidateProgressState(prior,round) {
  const state=normalizeProgressState(prior)
  if(!state || !seq(round) || round<=state.round) return
  return {...state,round,objects:state.objects.map(o=>({...o,version:UNOBSERVED,mask:'00'.repeat(Math.ceil(o.size/8))}))}
}

const bit = (bytes,i) => (bytes[i>>3] >> (i%8)) & 1
const set = (bytes,i) => { bytes[i>>3] |= 1 << (i%8) }
const unknown = () => ({signal:'unknown',decision:'legacy'})

/**
 * current comes only from observeProgress on the Host; never pass model fields
 * or turn-level tool activity as a snapshot. A focus can have both finite and
 * unmeasurable requirements: coverage does not speak for the latter.
 */
export function assessFocusProgress({scopeKey,focusIds,prior,current,legacyStalled=false,
  round,budgetRemaining}={}) {
  const ident=current?.identity
  if(!seq(round) || !ident || (scopeKey!==undefined && !str(scopeKey)) || !seq(ident.contractRevision) || ident.contractRevision<1 ||
      !Array.isArray(focusIds) || !focusIds.length || focusIds.length>MAX_OBJECTS ||
      !focusIds.every(id=>str(id,256)) || !Array.isArray(current.units) || current.units.length>MAX_OBJECTS ||
      !['sessionId','goalId','anchorHash','root','routeKey'].every(k=>str(ident[k]))) return unknown()
  const ids=[...new Set(focusIds)].sort(), idSet=new Set(ids)
  const scope=digest([ident.sessionId,ident.goalId,ident.anchorHash,ident.contractRevision,ident.root,ident.routeKey,scopeKey??'',ids])
  const saved=normalizeProgressState(prior)
  const base=saved?.scope===scope && saved.round<round?saved:undefined
  const before=new Map((base?.objects??[]).map(o=>[o.key,o]))
  const objects=[], keys=new Set(), knownIds=new Set(), pending=[]
  let count=0, gained=0, lost=0, comparable=false, reset=false
  for(const u of current.units) {
    if(!u || !idSet.has(u.criterionId)) continue
    const content=u.semantics==='content-match'
    if((content && u.rechecked!==true) || (!content && u.semantics!=='observed') ||
        !str(u.objectKey) || !str(u.version) || !Array.isArray(u.required) || !u.required.length ||
        (count+=u.required.length)>MAX_UNITS || !Array.isArray(u.observed) || u.observed.length>u.required.length ||
        !u.required.every(k=>str(k,512))) return unknown()
    const required=[...u.required].sort(), expected=new Set(required), seen=new Set(u.observed)
    if(expected.size!==required.length || seen.size!==u.observed.length || !u.observed.every(k=>expected.has(k))) return unknown()
    const key=digest([u.criterionId,u.objectKey,u.semantics,required]), version=digest(u.version)
    if(keys.has(key)) return unknown()
    keys.add(key); knownIds.add(u.criterionId)
    const prev=before.get(key), matching=prev?.size===required.length && prev.version!==UNOBSERVED && (prev.version===version || content)
    if(matching) comparable=true
    else if(base) reset=true
    const old=matching?Buffer.from(prev.mask,'hex'):undefined
    const mask=Buffer.alloc(Math.ceil(required.length/8))
    // ever only tracks already-credited units. An old bit is never current
    // evidence, but can't buy a second extension even if the file was rewritten.
    const ever=prev?Buffer.from(prev.ever,'hex'):Buffer.alloc(mask.length)
    const missing=[]
    let extra=0
    for(let i=0;i<required.length;i++) {
      const have=seen.has(required[i]), was=!!old && !!bit(old,i)
      // Visual coverage is historical only within the same version. JSON state
      // is rechecked in full on the current bytes; a lost match must be removed.
      if(have || (was && !content)) set(mask,i)
      if(!bit(mask,i)) missing.push(required[i])
      if(have) { if(matching && !bit(ever,i)) extra++; set(ever,i) }
      if(matching && content && was && !have) lost++
    }
    gained+=extra
    objects.push({key,version,size:required.length,mask:mask.toString('hex'),ever:ever.toString('hex')})
    if(missing.length) pending.push({id:u.criterionId,content,missing,extra,order:u.required})
  }
  if(!objects.length) return base ? {...unknown(),state:invalidateProgressState(base,round)} : unknown()
  // A multi-item snapshot can temporarily lose just one file. Drop its current
  // evidence, keep its spent bits within this exact scope so rereads are not new.
  for(const o of before.values()) if(!keys.has(o.key)) {
    if(objects.length>=MAX_OBJECTS || (count+=o.size)>MAX_UNITS)
      return {...unknown(),state:invalidateProgressState(base,round)}
    if(o.version!==UNOBSERVED) reset=true
    objects.push({...o,version:UNOBSERVED,mask:'00'.repeat(Math.ceil(o.size/8))})
  }
  const state={v:1,scope,round,objects}
  const result={...unknown(),state}
  if(!base || !comparable || reset || lost) return result
  const first=pending.find(o=>o.extra>0) ?? pending[0]
  const advancing=gained>0
  result.signal=advancing?'advanced':'unchanged'
  // If evidence coverage is exhausted but content remains inadequate, go back
  // to the actual verdict/focus; rereading everything cannot fix a deliverable.
  if(!first || !(budgetRemaining>0) || (advancing && first.extra===0)) return result
  const pageNums=first.missing.map(k=>/^page:([1-9]\d{0,7})$/.exec(k)?.[1]).filter(Boolean).map(Number).sort((a,b)=>a-b)
  const id=/^[\w.-]{1,64}$/.test(first.id)?first.id+'：':''
  const safePointer = k => {
    const path=k.replace(/^(?:json|pointer):/,'')
    return /^\/(?:[\w.-]+\/){0,9}[\w.-]+$/.test(path) && path.length<=80
      && !/secret|password|token|credential|api[-_]?key|auth/i.test(path) ? path : ''
  }
  const fieldHint=first.content ? first.missing.slice(0,6).map(k=>safePointer(k)||'合同分项 '+(first.order.indexOf(k)+1)).join('、') : ''
  const hint=first.content
    ? id+'按原合同修正本版交付物的未符字段：'+fieldHint+(first.missing.length>6?'等':'')+'；不重复已核对的字段。'
    : id+(pageNums.length?'继续核验当前版本第 '+pageNums.slice(0,6).join('、')+' 页'+(pageNums.length>6?'等':'')+'的原定范围。':'继续核验当前版本尚未覆盖的合同范围。')
  if(advancing) return {...result,decision:'continue',focusHint:hint,
    reason:first.content?'本版交付物已有更多合同内字段符合要求，尚未通过整项验收。':'本版实际核验范围有所扩大，不代表内容已合格。'}
  if(!legacyStalled) return result
  if(ids.some(id=>!knownIds.has(id) || current.unknown?.includes?.(id))) return result
  return {...result,decision:'park',focusHint:hint,reason:'合同内可核验的缺口没有缩小；保留待办和接手点，不重复同一步。'}
}
