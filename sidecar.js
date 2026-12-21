/**
 * Per-goal JSON sidecars (anchors, contracts, rounds, artifacts metadata).
 *
 * Files live under `DSH_GOAL_ITERATION_HOME` (default `~/.dsh`), scoped by
 * session and goal id. Reads fall back to a pre-scoping file only when it was
 * not stamped with a different session; writes are atomic (temp + rename, with
 * an in-place fallback for Windows EPERM/EBUSY). No DSH imports — unit-testable.
 * @module dsh-goal-iteration/sidecar
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const WINDOWS_RESERVED_SIDECAR = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** One safe path segment for a goal/session id. */
export function sidecarName(id, fallback = 'goal') {
  let safe = String(id ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80)
  if (safe === '' || WINDOWS_RESERVED_SIDECAR.test(safe)) safe = `${fallback}_${safe || 'default'}`
  return safe
}

/** Create a scoped JSON sidecar store. */
export function createSidecarStore({ home = () => process.env.DSH_GOAL_ITERATION_HOME || join(homedir(), '.dsh') } = {}) {
  const sidecarPath = (kind, goalId, sessionId = '') => {
    const g = sidecarName(goalId, 'goal')
    const s = typeof sessionId === 'string' && sessionId.trim() !== '' ? sidecarName(sessionId, 'session') : ''
    return join(home(), kind, s !== '' ? `${s}__${g}.json` : `${g}.json`)
  }
  const readSidecarFile = (path) => {
    try {
      const raw = readFileSync(path, 'utf8')
      const value = JSON.parse(raw)
      return value !== null && typeof value === 'object' ? value : undefined
    } catch {
      return undefined
    }
  }
  const readSidecar = (kind, goalId, sessionId = '') => {
    const scoped = readSidecarFile(sidecarPath(kind, goalId, sessionId))
    if (scoped !== undefined) return scoped
    if (typeof sessionId === 'string' && sessionId.trim() !== '') {
      // Read-only fallback for pre-2.32.2 unscoped files (which carry no
      // `sessionId`). Never accept a file stamped with a different sessionId.
      const legacy = readSidecarFile(sidecarPath(kind, goalId, ''))
      if (legacy !== undefined && (legacy.sessionId === undefined || String(legacy.sessionId) === String(sessionId))) {
        return legacy
      }
    }
    return undefined
  }
  let sidecarTempNonce = 0
  const writeSidecar = (kind, goalId, value, sessionId = '') => {
    let temp = ''
    try {
      const dir = join(home(), kind)
      mkdirSync(dir, { recursive: true })
      const target = sidecarPath(kind, goalId, sessionId)
      const tagged = typeof sessionId === 'string' && sessionId.trim() !== ''
        ? { ...value, sessionId }
        : value
      const payload = JSON.stringify(tagged, null, 2)
      sidecarTempNonce = (sidecarTempNonce + 1) % 1000000
      temp = `${target}.${process.pid}.${sidecarTempNonce}.tmp`
      writeFileSync(temp, payload, 'utf8')
      try {
        renameSync(temp, target)
      } catch (renameErr) {
        if (renameErr?.code === 'EPERM' || renameErr?.code === 'EACCES' || renameErr?.code === 'EBUSY') {
          writeFileSync(target, payload, 'utf8')
          try { unlinkSync(temp) } catch { /* ignore */ }
        } else {
          throw renameErr
        }
      }
      temp = ''
      return true
    } catch {
      if (temp !== '') {
        try { unlinkSync(temp) } catch { /* nothing left to clean */ }
      }
      return false
    }
  }
  return { sidecarPath, readSidecar, writeSidecar }
}
