/**
 * Optional, grounded partial measurements of local JSON CONTENT, never receipts
 * for external effects. This module is pure and may be shared with the client.
 */
const scalar = v => v === null || typeof v === 'boolean' ||
  (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) ||
  (typeof v === 'string' && v.length <= 128 && !/[\x00-\x1f]/.test(v))
const sensitive = /(?:password|passwd|api[-_ ]?key|private[-_ ]?key|secret|credential|authorization|access[-_ ]?token|refresh[-_ ]?token|bearer)/i
const skipKey = new Set(['__proto__','constructor','prototype'])
export function pointerParts(path) {
  if (typeof path !== 'string' || path.length>200 || !path.startsWith('/')) return undefined
  const parts=path.slice(1).split('/')
  if (parts.length>12 || parts.some(p=>!p || /~(?![01])/.test(p))) return undefined
  const decoded=parts.map(p=>p.replace(/~1/g,'/').replace(/~0/g,'~'))
  return decoded.some(p=>p.length>80 || /^\d+$/.test(p) || p==='-' || skipKey.has(p) ||
    sensitive.test(p) || /[\x00-\x1f*?#]/.test(p)) ? undefined : decoded
}
const scalarExpr=String.raw`("(?:[^"\\\x00-\x1f]|\\.)*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)`
const same = (a,b) => a===b

// Read exact, adjacent user-written bindings. Scattered words, prose guesses,
// model-authored counters, indexes, and non-scalar values are not evidence.
function bindings(s) {
  const out=new Map(), spans=[]
  function add(path,value) {
    if(!pointerParts(path) || !scalar(value) || (typeof value==='string' && sensitive.test(value))) return false
    if(out.has(path) && !same(out.get(path),value)) return false
    out.set(path,value); return out.size<=32
  }
  const pair = new RegExp(String.raw`(?:^|[\s\x60(,;:，。；：、（])(/[^\s\x60,;:=，。；：、（）()]+)\s*(?:===|==|=)\s*` + scalarExpr + String.raw`(?=$|[\s\x60,;，。；、）)]|\.(?![\w.]))`,'gu')
  for(const m of s.matchAll(pair)) {
    let val;try {val=JSON.parse(m[2])}catch{return undefined}
    if(!add(m[1],val))return undefined
    spans.push([m.index+m[0].indexOf(m[1]),m.index+m[0].length])
  }
  // RFC 6902 test objects are another explicit path/value binding. Other
  // Patch operations and general JSON examples are not used as test predicates.
  for(const m of s.matchAll(/\{(?:[^{}"\\]|\\.|"(?:[^"\\]|\\.)*")*\}/g)) {
    if(!/"op"\s*:\s*"test"/.test(m[0]))continue
    let op; try {op=JSON.parse(m[0])}catch{return undefined}
    if(Object.keys(op).length!==3 || op.op!=='test' || !Object.hasOwn(op,'value') || !add(op.path,op.value))return undefined
    spans.push([m.index,m.index+m[0].length])
  }
  let skeleton=s
  for(const [a,b] of spans.sort((x,y)=>y[0]-x[0]))skeleton=skeleton.slice(0,a)+'@'+skeleton.slice(b)
  return {values:out,skeleton}
}
/** Return all or nothing. The fallback is ordinary artifact verification. */
export function groundedJsonTests(policy,quote,anchor) {
  if(policy?.kind!=='artifact' || typeof policy.artifact!=='string' || !/\.json$/i.test(policy.artifact) ||
     !policy.artifact.trim() || policy.artifact.length>512 || !Array.isArray(policy.jsonTests) ||
     !policy.jsonTests.length || policy.jsonTests.length>32 || typeof anchor!=='string' || anchor.length>65536 ||
     typeof quote!=='string' || !quote || quote.length>8192 || !anchor.includes(quote)) return undefined
  const name=policy.artifact.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  const target=new RegExp('(^|[^A-Za-z0-9_./\\\\-])'+name+'(?=$|[^A-Za-z0-9_./\\\\-])','gu')
  if(!target.test(quote) || /\.json\b/i.test(anchor.replace(target,'$1')) ||
     /只读|唯读|僅供讀取|read[- ]only|(?:不要|禁止|不得|勿).{0,12}(?:改|写|寫|更新)|do not (?:write|modify|change)/iu.test(quote))return undefined
  const start=anchor.indexOf(quote), prefix=anchor.slice(0,start)
  if((prefix.trim() && !/[.!?。\n；;！？]\s*$/u.test(prefix)) ||
     /禁止|不要|旧值|舊值|(?:旧|舊)\s*\S+\.json|原(?:来|來)(?:的|是)|此前|之前|示例|举例|例如|反例|不(?:应|應|得|可)|(?:example|previous|old value|do not|must not)\b/iu.test(anchor))return undefined
  const bundle=bindings(quote), frozen=bundle?.values, all=bindings(anchor)?.values
  if(!frozen)return undefined
  // Only a positive, single-target assertion list; do not reinterpret arbitrary
  // surrounding prose (history, alternatives, negation or worked examples).
  const skeleton=bundle.skeleton.replace(target,'$1#').trim()
  if(!/^(?:请|請|please\s+)?\s*(?:交付|更新|生成|设置|設定|验收|驗收|校验|核对|檢查|检查|验证|提交|deliver|update|validate|verify|check|create)\s*[\x60"“]?#(?:[\x60"”])?[\s,，:：;；]*(?:(?:要求|应满足|應滿足|目标值|验收条件|必须满足|must match|must satisfy|where|with|requirements?)\s*[:：]?)?[\s\x60,，:：;；\[]*@(?:[\s\x60,，;；、\[\]\n]*(?:(?:且|并且|and)\s*)?@)*[\s\x60\].。;；,!！]*$/iu.test(skeleton))return undefined
  // Conservative with ambiguous multi-artifact/multi-clause anchors. Do not
  // shrink a denominator just because a model returned a shortened quote.
  if(!frozen || !all || frozen.size!==all.size || frozen.size!==policy.jsonTests.length) return undefined
  const seen=new Set()
  for(const t of policy.jsonTests) {
    if(!t || typeof t!=='object' || Object.keys(t).length!==2 || !Object.hasOwn(t,'value') ||
       seen.has(t.path) || !frozen.has(t.path) || !all.has(t.path) ||
       !same(frozen.get(t.path),t.value) || !same(all.get(t.path),t.value))return undefined
    seen.add(t.path)
  }
  return [...frozen].map(([path,value])=>({path,value}))
}
