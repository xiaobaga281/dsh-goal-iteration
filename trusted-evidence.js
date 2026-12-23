/** Read-only, criterion-scoped receipts. They establish observation, never semantic success. */
import { openSync, closeSync, readSync, fstatSync, statSync, constants } from 'node:fs'
import { createHash } from 'node:crypto'
import { groundedJsonTests, pointerParts } from './progress-policy.js'
import { relative, resolve } from 'node:path'
import { snapshotFile, withinRoot, isProtectedArtifact } from './artifacts.js'
export { redactModelText } from './evidence-privacy.js'

const unique = xs => [...new Set(xs)]
const fields = ['sessionId', 'goalId', 'revision', 'contractRevision', 'anchorHash']
export const receiptScope = s => Object.fromEntries([...fields,'routeKey','accessKey'].filter(k => s?.[k] !== undefined).map(k => [k,s[k]]))
const scopeEqual = (a, b) => !!a && !!b && fields.every(k => a[k] === b[k])
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && relative(resolve(a), resolve(b)) === ''
const list = v => Array.isArray(v) ? v : []

/** Only union readings of the same file version and audit scope. A new hash starts over. */
export function mergeEvidenceReceipts(...sources) {
  const out = new Map()
  for (const source of sources) {
    if (!source) continue
    for (const entry of source instanceof Map ? source.values() : list(source)) {
      if (!entry || typeof entry.id !== 'string' || !entry.hash) continue
      const old = out.get(entry.id)
      if (!old || old.hash !== entry.hash || !samePath(old.path, entry.path) || !scopeEqual(old.scope, entry.scope) || old.scope?.routeKey !== entry.scope?.routeKey || old.scope?.accessKey !== entry.scope?.accessKey) {
        out.set(entry.id, {...entry, pages: [...list(entry.pages)], sheets: [...list(entry.sheets)]})
      } else {
        out.set(entry.id, {...old, ...entry, bodyRead: !!(old.bodyRead || entry.bodyRead), visual: !!(old.visual || entry.visual),
          pages: unique([...old.pages, ...list(entry.pages)]), totalPages: entry.totalPages || old.totalPages,
          sheets: unique([...old.sheets, ...list(entry.sheets)])})
      }
    }
  }
  return out
}

/**
 * Rebind only a file observation across a known plugin-authored edit. Unlike acceptance,
 * this says which bytes/pages were observed, not that a past verdict remains correct.
 * The caller provides the actual route identity and must establish intent continuity.
 */
export function rebaseReadReceipts(observations,{manifest=[],scope,previousScope,unchangedIntent=false}={}) {
  const out=new Map()
  if (!unchangedIntent || !scope?.sessionId || !scope.goalId || !scope.anchorHash || !scope.root || !previousScope?.root ||
      !scope.routeKey || scope.routeKey!==previousScope.routeKey || scope.accessKey!==previousScope.accessKey || !samePath(scope.root,previousScope.root) ||
      ['sessionId','goalId','contractRevision','anchorHash'].some(k=>scope[k]!==previousScope[k])) return out
  const files=new Map(manifest.map(i=>[i.id,i]))
  for (const obs of mergeEvidenceReceipts(observations).values()) {
    const item=files.get(obs.id)
    if (!item?.relevant || !['fresh','unchecked','unreadable'].includes(item.status) ||
        !scopeEqual(obs.scope,previousScope) || obs.scope?.accessKey!==previousScope.accessKey || (obs.scope?.routeKey!==undefined && obs.scope.routeKey!==previousScope.routeKey) || !samePath(obs.path,item.path) || !withinRoot(scope.root,item.path) ||
        isProtectedArtifact(item.path) || obs.hash!==item.hash || (!obs.bodyRead && !obs.visual)) continue
    // Do not pass test results, human signatures, model conclusions, or arbitrary metadata through.
    out.set(item.id,{id:item.id,path:item.path,hash:item.hash,scope:receiptScope(scope),
      bodyRead:!!obs.bodyRead,visual:!!obs.visual,pages:list(obs.pages).slice(0,10000),totalPages:obs.totalPages,
      sheets:list(obs.sheets).slice(0,1000),observedRevision:obs.observedRevision??previousScope.revision})
  }
  return out
}
const plain = p => String(p ?? '').replace(/\\/g, '/')
function resolveItem(artifact, manifest, root) {
  const input = plain(artifact)
  if (!input) return undefined
  const all = list(manifest).filter(item => item?.relevant && typeof item.path === 'string')
  const exact = all.filter(i => i.id === input || plain(i.path) === input ||
    (root && plain(relative(root, i.path)) === input))
  if (exact.length === 1) return exact[0]
  const matches = all.filter(i => plain(i.path).split('/').at(-1) === input)
  return matches.length === 1 ? matches[0] : undefined
}
export function visualRequirementsFor(contract, manifest, root) {
  return list(contract?.requirements).filter(r => r?.critical !== false && r?.evidencePolicy?.kind === 'visual').map(r => {
    const {artifact, pages, sheet, range} = r.evidencePolicy
    const item = resolveItem(artifact, manifest, root)
    return {criterionId:r.id, artifact, artifactId:item?.id, pages, sheet, range}
  })
}

const cell = str => {
  const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(String(str ?? ''))
  if (!m) return undefined
  const col = [...m[1].toUpperCase()].reduce((n,c) => n*26 + c.charCodeAt(0)-64,0)
  return col <= 16384 && +m[2] <= 1048576 ? [col, +m[2]] : undefined
}
const rect = s => {
  const parts = String(s ?? '').split(':')
  if (parts.length > 2) return undefined
  const a = cell(parts[0]), b = cell(parts[1] ?? parts[0])
  return a && b && a[0] <= b[0] && a[1] <= b[1] ? [...a,...b] : undefined
}
function coversRange(have, need) {
  if (!need) return !have // Whole sheet means a verified whole sheet, not any partial range.
  const n=rect(need);if(!n)return false
  if (!have) return true
  const h=rect(have)
  return !!h && h[0] <= n[0] && h[1] <= n[1] && h[2] >= n[2] && h[3] >= n[3]
}
// Rectangles from one authorized receipt version only. Cover disjoint row bands,
// not the entire spreadsheet cell-by-cell; a hole anywhere keeps the gate open.
function sheetCovers(entries, sheet, need) {
  const ranges=[]
  for(const key of list(entries)) {
    if(typeof key!=='string')continue
    const bits=key.split('\u0000')
    if(bits.length!==2 || bits[0]!==sheet)continue
    if(coversRange(bits[1],need))return true
    const box=rect(bits[1]);if(box)ranges.push(box)
  }
  const n=rect(need);if(!n || (n[0]===n[2] && n[1]===n[3]) || ranges.length<2 || ranges.length>1000)return false
  const boxes=ranges.map(([l,t,r,b])=>[Math.max(l,n[0]),Math.max(t,n[1]),Math.min(r,n[2]),Math.min(b,n[3])])
    .filter(([l,t,r,b])=>l<=r&&t<=b).sort((a,b)=>a[0]-b[0])
  const rows=new Set([n[1]])
  for(const b of boxes){rows.add(b[1]);if(b[3]<n[3])rows.add(b[3]+1)}
  for(const y of rows){
    let x=n[0]
    for(const [l,t,r,b] of boxes){if(t>y||y>b||r<x)continue;if(l>x)break;x=r+1;if(x>n[2])break}
    if(x<=n[2])return false
  }
  return true
}
export function visualReceiptCovers(r, req) {
  if (!r?.visual) return false
  if (req.sheet) return sheetCovers(r.sheets,req.sheet,req.range)
  const seen = new Set(list(r.pages))
  if (req.pages === 'all') {
    const n = Number(r.totalPages)
    return Number.isSafeInteger(n) && n > 0 && n <= seen.size &&
      [...seen].filter(i=>Number.isInteger(i) && i >= 1 && i <= n).length === n
  }
  return !Array.isArray(req.pages) || (req.pages.length > 0 && req.pages.every(p => seen.has(p)))
}
function approved(approvals,item,criterionId,scope,req) {
  return list(approvals).some(a => {
    if (a?.id !== item.id || !item.hash || a.hash !== item.hash || !scopeEqual(a,scope)) return false
    if (criterionId && !list(a.criterionIds).includes(criterionId)) return false
    if (!req) return true
    if (req.sheet) return a.sheet === req.sheet && coversRange(a.range,req.range)
    if (req.pages === 'all') return a.pages === 'all'
    return !req.pages || a.pages === 'all' || (Array.isArray(a.pages) && req.pages.every(p=>a.pages.includes(p)))
  })
}

const MAX=1048576
// Read exactly this registered byte version, off model and without writing any file.
// A bounded handle read plus a current authorized path check rejects replacements.
function jsonBytes(path,root,hash) {
  let fd;try {
    if(!withinRoot(root,path)||isProtectedArtifact(path))return
    fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0))
    const a=fstatSync(fd);if(!a.isFile()||a.size>MAX)return
    const current=statSync(path)
    if(a.dev!==current.dev || a.ino!==current.ino || !withinRoot(root,path)||isProtectedArtifact(path))return
    const b=Buffer.allocUnsafe(a.size);let pos=0
    while(pos<a.size){const n=readSync(fd,b,pos,b.length-pos,pos);if(!n)return;pos+=n}
    const z=fstatSync(fd), now=statSync(path)
    if(z.size!==a.size || z.mtimeMs!==a.mtimeMs || z.ctimeMs!==a.ctimeMs || now.ino!==a.ino || now.dev!==a.dev ||
       !withinRoot(root,path)||isProtectedArtifact(path)||createHash('sha256').update(b).digest('hex').slice(0,16)!==hash)return
    try {return {value:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b))}}
    catch{return {invalidJson:true}} // complete authorized bytes were read, not a permission or size error
  } catch {return} finally {if(fd!==undefined)try{closeSync(fd)}catch{}}
}
function matches(value,t) {
  for(const k of pointerParts(t.path)) {
    if(!value || typeof value!=='object' || Array.isArray(value) || !Object.hasOwn(value,k))return false
    value=value[k]
  }
  return value===t.value
}
// This function accepts host-selected receipts for one exact named JSON artifact.
export function currentJsonCoverage(tests,item,scope,obs,cache=new Map()) {
  if(!tests || !item?.relevant || !scope?.root || !obs?.bodyRead || obs.hash!==item.hash ||
     !samePath(obs.path,item.path) || !scopeEqual(obs.scope,scope) || obs.scope?.routeKey!==scope.routeKey || obs.scope?.accessKey!==scope.accessKey ||
     !/\.json$/i.test(item.path) || !withinRoot(scope.root,item.path)||isProtectedArtifact(item.path))return
  const key=JSON.stringify([item.path,item.hash]);if(!cache.has(key) && cache.size<4)cache.set(key,jsonBytes(item.path,scope.root,item.hash))
  const doc=cache.get(key);if(!doc)return
  if(doc.invalidJson)return {invalidJson:true}
  return {required:tests.map(t=>'json:'+t.path),observed:tests.filter(t=>matches(doc.value,t)).map(t=>'json:'+t.path),semantics:'content-match',rechecked:true}
}

/** Re-check relevant/referenced files only, never the workspace tree. Run synchronously just before CAS. */
export function verifyEvidenceCommit({manifest=[], contract, verdict, receipts, anchor, scope={}, approvedGaps=[],
  visualRequirements, priorReceipt, capabilities={}} = {}) {
  const problems=[], changed=[], dependencies=[]
  const add = (code, message, repair, artifactId, criterionId) => problems.push({code,message,repair,artifactId,criterionId})
  const claims=[], jsonCoverage=new Map(), jsonCache=new Map()
  const result = () => ({ok:!problems.length,problems,changed,dependencies,jsonCoverage,receipt:{scope:{...receiptScope(scope),root:scope.root},dependencies:[...dependencies],claims}})
  if (priorReceipt && (!scopeEqual(priorReceipt.scope,scope) || !samePath(priorReceipt.scope?.root,scope.root))) {
    add('EVIDENCE_SCOPE_CHANGED','目标或合同版本已变化，旧签收不再有效','restart-audit')
    return result()
  }
  const requiredIds = new Set(list(verdict?.artifactRefs).map(i=>i.id))
  const entries = list(manifest).filter(i=>i && (i.relevant || requiredIds.has(i.id)))
  const byId = new Map(entries.map(i=>[i.id,i]))
  for (const prev of list(priorReceipt?.dependencies)) {
    const item = byId.get(prev.id)
    if (!item || prev.hash !== item.hash || !samePath(prev.path,item.path)) {
      changed.push(prev.id)
      add('EVIDENCE_DEPENDENCY_CHANGED','先前签收的产物清单或版本已变','restart-audit',prev.id)
    }
  }
  for (const id of requiredIds) if (!byId.has(id)) add('REF_UNKNOWN','引用的产物不在本目标的清单内','same-round-read',id)
  const read = mergeEvidenceReceipts(receipts)
  const legal = new Set()
  for (const item of entries) {
    if (!scope.root || item.status === 'outside-workspace' || !withinRoot(scope.root,item.path) || isProtectedArtifact(item.path)) {
      add('EVIDENCE_SCOPE_UNAVAILABLE','登记产物不在当前允许核验的工作区；返回原目录或确认新的任务范围','executor-evidence',item.id)
      continue
    }
    const current = snapshotFile(item.path)
    if (!current || !current.hash || !item.hash || current.hash !== item.hash) {
      changed.push(item.id)
      add('EVIDENCE_VERSION_CHANGED','产物缺失、不可读或已更改，不能签署旧版本','executor-evidence',item.id)
      continue
    }
    dependencies.push({id:item.id,path:item.path,hash:current.hash})
    const proof=read.get(item.id)
    if (proof?.hash === current.hash && samePath(proof.path,item.path) && scopeEqual(proof.scope,scope) &&
        proof.scope.routeKey===scope.routeKey && proof.scope.accessKey===scope.accessKey) legal.add(item.id)
  }
  const capabilitiesUsed={...(scope.capabilities||{}),...capabilities}
  const verifiedIds = new Set((scope.availableReceipts instanceof Set ? [...scope.availableReceipts] : list(scope.availableReceipts)).filter(s=>typeof s === 'string'))
  const refsFor = id => {
    const c=list(verdict?.criteria).find(x=>x?.id === id)
    const prose=Array.isArray(c?.evidence)?c.evidence.join(' '):String(c?.evidence??'')
    return unique([...list(c?.evidenceRefs).filter(x=>typeof x==='string'),...(prose.match(/\b(?:artifact:[\w.-]+:[a-f\d]+|check:[\w.-]+(?::[\w.-]+)?|(?:host|response|human):[\w.-]+)/gi) || [])])
      .map(x => {
        if(!/^check:[^:]+$/.test(x)) return x
        const matches=[...verifiedIds].filter(k => /^check:[^:]+:[^:]+$/.test(k) && k.endsWith(':'+x.slice(6)))
        return matches.length === 1 ? matches[0] : matches.length>1 ? '' : x
      }).filter(Boolean)
  }
  const reqs=visualRequirements ?? visualRequirementsFor(contract,manifest,scope.root)
  for (const req of reqs) {
    const item=byId.get(req.artifactId) ?? resolveItem(req.artifact,manifest,scope.root)
    if (!item) {add('VISUAL_TARGET_NOT_REGISTERED','视觉验收目标尚未登记或名称不唯一；请提交确切产物','executor-evidence',req.artifactId,req.criterionId);continue}
    if (approved(approvedGaps,item,req.criterionId,scope,req)) {claims.push({criterionId:req.criterionId,method:'human-visual',id:item.id,hash:item.hash,pages:req.pages,sheet:req.sheet,range:req.range});continue}
    if (!legal.has(item.id) || !visualReceiptCovers(read.get(item.id),req)) {
      const human = capabilitiesUsed.visionCapable === false || (item.kind !== 'image' && capabilitiesUsed.officeRenderCapable === false) || capabilitiesUsed.renderFailedIds?.has?.(item.id)
      add('VISUAL_COVERAGE_MISSING','尚未按合同核验指定文件版本、页码或工作表范围',human?'human-review':'same-round-read',item.id,req.criterionId)
    } else {const v=read.get(item.id); claims.push({criterionId:req.criterionId,method:'visual',id:item.id,hash:item.hash,pages:v.pages,totalPages:v.totalPages,sheets:v.sheets})}
  }
  for(const r of list(contract?.requirements)) {
    if (r?.critical === false) continue
    const kind=r?.evidencePolicy?.kind ?? 'adaptive'
    const refs=refsFor(r.id)
    // Unknown/legacy requirements still need a real scoped observation, not an empty receipt.
    if (kind === 'adaptive') {
      const eligible = new Map()
      for(const i of entries) if(legal.has(i.id) && (read.get(i.id).bodyRead || read.get(i.id).visual)) eligible.set('artifact:'+i.id+':'+i.hash,{criterionId:r.id,method:'artifact',id:i.id,hash:i.hash})
      for(const i of entries) if(approved(approvedGaps,i,r.id,scope)) eligible.set('artifact:'+i.id+':'+i.hash,{criterionId:r.id,method:'human-artifact',id:i.id,hash:i.hash})
      const responseConfirmed = scope.directResponseCriterionIds instanceof Set
        ? scope.directResponseCriterionIds.has(r.id) : list(scope.directResponseCriterionIds).includes(r.id)
      const hasResponse = [...verifiedIds].some(k=>k.startsWith('response:'))
      const externalEvidence = entries.length>0 || [...verifiedIds].some(k=>k.startsWith('check:') || k.startsWith('host:'))
      for(const id of verifiedIds) {
        const method=id.split(':')[0]
        if(!['response','host','check','human'].includes(method) || (method==='response' && (!responseConfirmed || externalEvidence)) || (method==='human' && id!=='human:'+r.id)) continue
        if(method==='check' && /^check:[^:]+$/.test(id) && [...verifiedIds].some(k=>/^check:[^:]+:[^:]+$/.test(k) && k.endsWith(':'+id.slice(6)))) continue
        eligible.set(id,{criterionId:r.id,method,receiptId:id})
      }
      const match=refs.find(x=>eligible.has(x))
      // Auto-bind only one unambiguous source for one critical criterion; never
      // borrow another criterion's evidence or an executor's unsupported self-report.
      const single=list(contract?.requirements).filter(x=>x?.critical!==false).length===1 && !refs.length && eligible.size===1
      const claim=match?eligible.get(match):single?[...eligible.values()][0]:undefined
      if(claim) claims.push(claim)
      else if (!eligible.size && hasResponse && !externalEvidence && !responseConfirmed) add('CRITERION_MODE_CLARIFICATION','只有执行者消息，没有操作结果。请确认本条交付物是否就是这份回答；外部工作仍需真实结果','human-review',undefined,r.id)
      else add('CRITERION_RECEIPT_MISSING','本关键项尚未绑定具体证据；按性质引用已登记文件、真实结果、交付正文或官方确认',eligible.size || entries.length ? 'same-round-read':'executor-evidence',undefined,r.id)
      continue
    }
    if (['check','host','human','response'].includes(kind)) {
      const witness=refs.find(x=>x.startsWith(kind+':') && verifiedIds.has(x) && (kind!=='human' || x==='human:'+r.id))
      if (witness) claims.push({criterionId:r.id,method:kind,receiptId:witness})
      else add('CRITERION_'+kind.toUpperCase()+'_MISSING','本条要求缺少可归属于当前审计的 '+kind+' 凭据',kind==='human'?'human-review':([...verifiedIds].some(x=>x.startsWith(kind+':')) ? 'same-round-read':'executor-evidence'),undefined,r.id)
      continue
    }
    if (kind === 'visual') continue
    if (kind !== 'artifact') {add('UNKNOWN_EVIDENCE_POLICY','无法识别本条的取证方式，请澄清验收渠道','human-review',undefined,r.id);continue}
    const named=r.evidencePolicy.artifact
    const targets=named ? [resolveItem(named,manifest,scope.root)].filter(Boolean) : entries
    if (!targets.length) {add('ARTIFACT_TARGET_NOT_REGISTERED','尚无本项可核验的已登记文件','executor-evidence',undefined,r.id);continue}
    const bound=targets.find(i=>approved(approvedGaps,i,r.id,scope) || (legal.has(i.id) && (read.get(i.id).bodyRead || read.get(i.id).visual) && (refs.includes('artifact:'+i.id+':'+i.hash) || !!named)))
    if(bound && legal.has(bound.id)) {
      const tests=groundedJsonTests(r.evidencePolicy,r.quote,anchor)
      if(tests){
        const v=currentJsonCoverage(tests,bound,scope,read.get(bound.id),jsonCache)
        if(v?.invalidJson){
          add('JSON_ARTIFACT_INVALID','已核对当前交付文件，但内容不是有效的 UTF-8 JSON。请先修复文件语法，再核对指定字段。','executor-evidence',bound.id,r.id)
          continue
        }
        if(v) {
          jsonCoverage.set(r.id,{id:bound.id,version:bound.hash,...v})
          const have=new Set(v.observed), pending=v.required.filter(k=>!have.has(k))
          if(pending.length){
            add('JSON_FIELD_MISMATCH','交付 JSON 未满足用户明确指定的字段：'+pending.slice(0,4).map(k=>k.slice(5)).join('、'),'executor-evidence',bound.id,r.id)
            problems.at(-1).pending=pending;continue
          }
        }
      }
    }
    if (bound) claims.push({criterionId:r.id,method:approved(approvedGaps,bound,r.id,scope)?'human-artifact':'artifact',id:bound.id,hash:bound.hash})
    else add('ARTIFACT_RECEIPT_MISSING','请读取并在本条引用确切产物版本；其他条目的读取不能代替','same-round-read',targets.length===1?targets[0].id:undefined,r.id)
  }
  return result()
}
