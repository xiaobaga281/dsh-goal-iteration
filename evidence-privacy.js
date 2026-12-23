/** Preserve the field context when a JSON pointer selects a scalar or subtree. */
export function protectedEvidenceKey(key) {
  if(typeof key!=='string')return false
  const name=key.replace(/([a-z])([A-Z])/g,'$1_$2')
  return /(?:^|[^a-z0-9])(?:authorization|proxy[-_ ]?authorization|api[-_ ]?keys?|access[-_ ]?keys?|access[-_ ]?tokens?|refresh[-_ ]?tokens?|private[-_ ]?keys?|client[-_ ]?secrets?|secrets?|tokens?|passwords?|passwd|credentials?)(?:$|[^a-z0-9])/i.test(name)
}

/** One outbound text boundary; never changes on-disk artifacts or the original anchor. */
export function redactModelText(value) {
  if (typeof value !== 'string' || !value) return value ?? ''
  return value
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[已省略私钥块]')
    .replace(/((?:authorization|proxy-authorization)\s*["']?\s*[:=]\s*["']?\s*(?:bearer|basic|token)\s+)(?:\[已省略\]|[^\s"',;}\]]+)/gi, '$1[已省略]')
    .replace(/((?:api[_-]?key|secret|token|password|passwd|access[_-]?key|private[_-]?key|client[_-]?secret)[\w.-]*\s*["']?\s*[:=]\s*)(\[已省略\]|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s"',;}\]]+)/gi,
      (_,prefix,raw) => prefix + (raw[0] === '"' ? '"[已省略]"' : raw[0] === "'" ? "'[已省略]'" : '[已省略]'))
    .replace(/\bsk-[A-Za-z0-9_-]{8,}|\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{8,}|\bAKIA[0-9A-Z]{12,}|\bxox[baprs]-[A-Za-z0-9-]{8,}/g, '[已省略]')
}
