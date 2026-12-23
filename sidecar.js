/** Session/goal JSON state. A failed save must leave the previous snapshot intact. */
import * as fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

const WINDOWS_RESERVED_SIDECAR = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** One safe path segment for a goal/session id. */
export function sidecarName(id, fallback = 'goal') {
  let safe = String(id ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80)
  if (safe === '' || WINDOWS_RESERVED_SIDECAR.test(safe)) safe = `${fallback}_${safe || 'default'}`
  return safe
}

/** Storage failure returns false; callers must not treat an unsaved contract as frozen. */
export function createSidecarStore({
  home = () => process.env.DSH_GOAL_ITERATION_HOME || join(homedir(), '.dsh'),
  io = fs,
} = {}) {
  const sidecarPath = (kind, goalId, sessionId = '') => {
    const g = sidecarName(goalId, 'goal')
    const s = typeof sessionId === 'string' && sessionId.trim() !== '' ? sidecarName(sessionId, 'session') : ''
    return join(home(), kind, s !== '' ? `${s}__${g}.json` : `${g}.json`)
  }
  // Only a genuinely absent scoped file can fall back to a pre-scoping file.
  // A corrupt/unreadable/current record must not resurrect older acceptance state.
  const missing = Symbol('missing')
  const readSidecarFile = (path) => {
    try {
      const value = JSON.parse(io.readFileSync(path, 'utf8'))
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
    } catch (error) {
      return error?.code === 'ENOENT' ? missing : undefined
    }
  }
  const readSidecar = (kind, goalId, sessionId = '') => {
    const bounded = typeof sessionId === 'string' && sessionId.trim() !== ''
    const matches = (value) => value !== missing && value !== undefined
      && (!bounded || value.sessionId === undefined || String(value.sessionId) === sessionId)
    const scoped = readSidecarFile(sidecarPath(kind, goalId, sessionId))
    if (scoped !== missing) return matches(scoped) ? scoped : undefined
    if (!bounded) return undefined
    const legacy = readSidecarFile(sidecarPath(kind, goalId))
    return matches(legacy) ? legacy : undefined
  }
  const writeSidecar = (kind, goalId, value, sessionId = '') => {
    let fd, temp, owned = false
    try {
      const target = sidecarPath(kind, goalId, sessionId)
      const tagged = typeof sessionId === 'string' && sessionId.trim() !== '' ? { ...value, sessionId } : value
      const payload = JSON.stringify(tagged, null, 2)
      io.mkdirSync(join(home(), kind), { recursive: true })
      temp = `${target}.${randomUUID()}.tmp`
      fd = io.openSync(temp, 'wx', 0o600)
      owned = true
      io.writeFileSync(fd, payload, 'utf8')
      io.fsyncSync(fd)
      const closing = fd
      fd = undefined
      io.closeSync(closing)
      // Same-directory rename only. In particular a Windows sharing violation
      // is a failed save, not permission to truncate the live JSON in place.
      io.renameSync(temp, target)
      owned = false
      return true
    } catch {
      return false
    } finally {
      if (fd !== undefined) { try { io.closeSync(fd) } catch { /* best effort */ } }
      if (owned) { try { io.unlinkSync(temp) } catch { /* never touch the target */ } }
    }
  }
  return { sidecarPath, readSidecar, writeSidecar }
}
