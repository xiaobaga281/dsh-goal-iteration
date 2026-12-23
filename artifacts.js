/**
 * Artifact state for the goal verifier.
 *
 * The verifier used to read only the audited turn's transcript. A goal that
 * accumulates files needs the opposite question answered: what is on disk
 * *now*, and is that still what the round claimed? This module owns that
 * question — turn-to-file extraction, bounded reads, hashes, freshness, the
 * pass gate — and nothing here talks to a model.
 *
 * Everything is deliberately read-only. A path outside the session workspace,
 * a secret, a binary, or an oversized file is reported, never silently read.
 *
 * @module dsh-goal-iteration/artifacts
 */

import { createHash } from 'node:crypto'
import { redactModelText } from './evidence-privacy.js'
import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { inflateRawSync } from 'node:zlib'

/** Tools that produce or change a file, when the profile does not override them. */
const DEFAULT_WRITE_TOOLS = ['write', 'edit', 'apply_patch', 'create_file', 'multi_edit', 'str_replace_editor']
/** Tools that read a file back, when the profile does not override them. */
const DEFAULT_READ_TOOLS = ['read', 'view', 'cat', 'open', 'read_file', 'read_many_files', 'read_multiple_files']
/** Shell-like tools: a command that names the path counts as a read-back. */
const DEFAULT_SHELL_TOOLS = ['bash', 'shell', 'exec', 'run_command', 'run', 'pwsh', 'powershell', 'cmd']
/** Tools that explicitly present a file as a deliverable. */
const DEFAULT_PRESENT_TOOLS = ['present', 'present_files', 'show_artifact', 'deliver']

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif'])
const HTML_EXT = new Set(['.html', '.htm'])
const DOCX_EXT = new Set(['.docx'])
const PPTX_EXT = new Set(['.pptx'])
const XLSX_EXT = new Set(['.xlsx'])
const DOCUMENT_EXT = new Set([...DOCX_EXT, ...PPTX_EXT, ...XLSX_EXT])
const OFFICE_RENDER_EXT = new Set(['.pdf', '.docx', '.doc', '.odt', '.pptx', '.ppt', '.odp', '.xlsx', '.xls', '.ods'])
const OFFICE_SPREADSHEET_EXT = new Set(['.xlsx', '.xls', '.ods'])
const BINARY_EXT = new Set([
  ...IMAGE_EXT,
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar', '.exe', '.dll', '.so', '.dylib', '.bin',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.avi', '.webm', '.wav', '.flac',
  '.xls', '.doc', '.ppt', '.ods', '.odt', '.odp', '.sqlite', '.db', '.class', '.jar', '.node',
])
const SECRET_NAME = /(^\.env(?:rc)?(?:\.|$)|(^|\.)env$|(^|\.)(?:netrc|pgpass|git-credentials|npmrc)$|(^|[._-])(?:secrets?|credentials?|passw(?:or)?ds?|api[._-]?key|tokens?)([._-]|$)|(^|[._-])service[-_]account([._-]|$)|(^|[._-])(?:id_rsa|id_ecdsa|id_ed25519)([._-]|$)|\.(?:pem|key|p12|pfx|keystore|jks|p8|kdbx|ppk|gpg|asc|crt|cer|der)$)/i
/** Directory names that hold credentials by convention; any path segment counts. */
const SECRET_SEGMENT = new Set(['.aws', '.ssh', '.gnupg', '.docker'])
/**
 * Dependency and cache directories the scanner never walks. Publish/build
 * outputs (`dist`, `build`, `coverage`) are deliberately **not** here: a page
 * published to `dist/` is the deliverable, and silently dropping it let a goal
 * finish with zero evidence. Framework caches that are not deliverables
 * (`.next`, `.nuxt`) stay ignored, or a `ls`/`find` over a Next tree would
 * flood the manifest with thousands of build chunks.
 */
const IGNORED_SEGMENT = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.cache', '.next', '.nuxt'])

/** Lowercase extension, including the dot. */
function extensionOf(path) {
  return extname(String(path ?? '')).toLowerCase()
}

/**
 * The key two paths are the same file under. Windows and macOS normally fold
 * case; Linux does not. Folding everywhere would merge `A.txt` and `a.txt` on
 * a case-sensitive volume, losing one of two real writes from the manifest.
 */
const CASE_INSENSITIVE_PATHS = process.platform === 'win32' || process.platform === 'darwin'

function pathKey(path) {
  const normalized = resolve(String(path ?? ''))
  return CASE_INSENSITIVE_PATHS ? normalized.toLowerCase() : normalized
}

/**
 * A command that actually reads a file's bytes (or runs a real verification).
 * `echo a.txt` names a path but proves nothing; `test -f` proves only existence.
 */
function isReadCommand(command) {
  const text = String(command ?? '').toLowerCase()
  if (isVerificationCommand(text)) return true
  const at = '(?:^|&&|\\|\\||;|\\n)'
  const readers = new RegExp(`${at}\\s*(?:cat|type|get-content|gc|head|tail|less|more|grep|rg|findstr|select-string|wc|diff|cmp|md5sum|sha1sum|sha256sum|certutil|xxd|od|git\\s+(?:diff|show))\\b`)
  return readers.test(text)
}

function isWriteCommand(command) {
  const text = String(command ?? '').toLowerCase()
  const at = '(?:^|&&|\\|\\||\\||;|\\n)'
  const writers = new RegExp(`${at}\\s*(?:set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|tee|touch|mkdir|md|ni|sc|ac|cp|mv|ren)\\b`)
  return writers.test(text)
}

function isDeleteCommand(command) {
  const text = String(command ?? '').toLowerCase()
  const at = '(?:^|&&|\\|\\||;|\\n)'
  const deleters = new RegExp(`${at}\\s*(?:rm|del|erase|remove-item|ri|unlink|mv|move-item|rename-item|ren)\\b`)
  return deleters.test(text)
}

/**
 * `str_replace_editor` is a multi-command tool in DSH: `view` is a pure read,
 * while `create`, `str_replace`, `insert`, and `undo_edit` mutate the file.
 */
function isStrReplaceView(name, args) {
  if (name !== 'str_replace_editor') return false
  const cmd = String(parseArgs(args).command ?? '').trim().toLowerCase()
  return cmd === 'view'
}

/**
 * Normalized tool calls inside one turn, covering both native `tool/call`
 * events and PTC inner calls (`tool/ptc-dispatch-start`).
 */
function turnCalls(events, turn) {
  const start = turnStart(events, turn)
  const end = turnEnd(events, turn)
  if (start < 0) return []
  const out = []
  for (const event of events) {
    if (event.seq <= start) continue
    if (end >= 0 && event.seq > end) break
    if (event.type === 'tool/call') {
      out.push({
        seq: event.seq,
        name: String(event.data?.name ?? '').toLowerCase(),
        arguments: event.data?.arguments,
        callId: event.data?.callId,
      })
    } else if (event.type === 'tool/ptc-dispatch-start') {
      out.push({
        seq: event.seq,
        name: String(event.data?.name ?? '').toLowerCase(),
        arguments: event.data?.arguments,
        callId: event.data?.subCallId ?? event.data?.callId,
      })
    }
  }
  return out
}

/** Normalized tool results keyed by call id for native and PTC calls. */
function turnResults(events, turn) {
  const start = turnStart(events, turn)
  const end = turnEnd(events, turn)
  const results = new Map()
  if (start < 0) return results
  // The durable `tool/result` message carries no tool name; resolve it from
  // the call that produced it so callers can tell a read from a shell result.
  const names = new Map()
  for (const call of turnCalls(events, turn)) {
    if (typeof call.callId === 'string' && call.callId !== '') names.set(call.callId, call.name)
  }
  for (const event of events) {
    if (event.seq <= start) continue
    if (end >= 0 && event.seq > end) break
    if (event.type === 'tool/result') {
      const message = event.data?.message
      const id = message?.toolCallId ?? message?.callId ?? event.data?.callId
      if (typeof id === 'string') {
        const name = typeof message?.name === 'string' && message.name !== '' ? message.name : names.get(id)
        results.set(id, name === undefined ? message : { ...message, name })
      }
    } else if (event.type === 'tool/ptc-dispatch' || event.type === 'tool/ptc-dispatch-end') {
      // DSH records a settled PTC sub-call as `tool/ptc-dispatch` (the same
      // event that carries its result); older builds and a few logs used
      // `tool/ptc-dispatch-end`. Accept both so neither version drops the
      // output of a script/PTC write.
      const id = event.data?.subCallId ?? event.data?.callId
      if (typeof id === 'string') {
        results.set(id, {
          name: event.data?.name,
          isError: event.data?.isError === true,
          exitCode: event.data?.exitCode,
          content: Array.isArray(event.data?.content)
            ? event.data.content
            : (typeof event.data?.output === 'string' ? [{ type: 'text', text: event.data.output }] : []),
        })
      }
    }
  }
  return results
}

/** Identify supported raster image bytes by magic signature (aligned with DSH `read_image`). */
export function sniffImageMediaType(data) {
  if (!(data instanceof Uint8Array) || data.byteLength < 12) return undefined
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) {
    return 'image/png'
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const head6 = Buffer.from(data.subarray(0, 6)).toString('ascii')
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif'
  const head4 = Buffer.from(data.subarray(0, 4)).toString('ascii')
  const webp = Buffer.from(data.subarray(8, 12)).toString('ascii')
  if (head4 === 'RIFF' && webp === 'WEBP') return 'image/webp'
  return undefined
}

/**
 * A command that actually runs a check. `echo test` is not a verification: a
 * bare word match would let a round print the word and call it a test run.
 */
export function isVerificationCommand(command) {
  const text = String(command ?? '').toLowerCase()
  const at = '(?:^|&&|\\|\\||;|\\n)'
  const runners = [
    new RegExp(`${at}\\s*(?:npm|pnpm|yarn)\\s+(?:run\\s+)?(?:test|build|lint|typecheck|check|verify|render|screenshot)\\b`),
    new RegExp(`${at}\\s*(?:(?:npx|pnpm|yarn)\\s+)?(?:tsc|vitest|jest|pytest|playwright|vite\\s+build|webpack|make|gradle|mvn)\\b`),
    new RegExp(`${at}\\s*node\\s+--test\\b`),
    new RegExp(`${at}\\s*cargo\\s+test\\b`),
    new RegExp(`${at}\\s*go\\s+test\\b`),
    new RegExp(`${at}\\s*python(?:3)?\\s+-m\\s+(?:pytest|unittest)\\b`),
  ]
  return runners.some(pattern => pattern.test(text))
}

/** Return the DSH `officeKit` extension name (without dot) when a file can be rendered to PNG pages. */
export function officeRenderExtension(path) {
  const ext = extensionOf(path)
  return OFFICE_RENDER_EXT.has(ext) ? ext.slice(1) : undefined
}

/** Whether a renderable Office file belongs to the spreadsheet family (`sheet`/`range` instead of `pages`). */
export function isSpreadsheetOffice(path) {
  return OFFICE_SPREADSHEET_EXT.has(extensionOf(path))
}

/** Artifact category used by the manifest and the UI-free diagnostics. */
function classifyArtifact(path) {
  const ext = extensionOf(path)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (HTML_EXT.has(ext)) return 'html'
  if (DOCUMENT_EXT.has(ext)) return 'document'
  if (BINARY_EXT.has(ext)) return 'binary'
  return 'text'
}

/**
 * Whether a path names a secret that must never be read into a model. Both the
 * file name (`.env`, `credentials.json`, `server.crt`, `id_ecdsa`) and any
 * credential-convention directory segment (`.aws`, `.ssh`, `.gnupg`, `.docker`)
 * count: `~/.aws/config` is not a deliverable either.
 */
export function isSecretPath(path) {
  const parts = String(path ?? '').split(/[\\/]+/).filter(part => part !== '')
  if (parts.length === 0) return false
  if (parts.some(part => SECRET_SEGMENT.has(part.toLowerCase()))) return true
  return SECRET_NAME.test(parts[parts.length - 1])
}

/** Check both the selected spelling and its resolved existing target just before reading. */
export function isProtectedArtifact(path) {
  if (isSecretPath(path)) return true
  try { return isSecretPath(realpathSync(path)) } catch { return false }
}

/** Whether a path lives in a directory the scanner never walks. */
export function isIgnoredPath(path, root) {
  const value = root === undefined ? String(path ?? '') : relative(resolve(root), resolve(path))
  const parts = value.split(/[\\/]+/)
  return parts.some(part => IGNORED_SEGMENT.has(part.toLowerCase()))
}

/**
 * Resolve a path through symlinks/junctions/Windows 8.3 short names even when
 * the leaf does not exist yet (or is a dangling symlink), walking upward to
 * the nearest existing ancestor before rejoining the non-existent suffix.
 */
function resolveRealish(target) {
  const resolved = resolve(target)
  try {
    if (existsSync(resolved)) return realpathSync(resolved)
  } catch { /* fall through to ancestor resolution */ }
  // Reject dangling symlinks cleanly by resolving their parent + checking lstat.
  try {
    const lst = lstatSync(resolved)
    if (lst.isSymbolicLink()) return realpathSync(resolved) // throws ENOENT for dangling link
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT') return ''
  }
  const suffix = []
  let cur = resolved
  while (true) {
    const parent = dirname(cur)
    if (parent === cur) return resolved
    suffix.unshift(basename(cur))
    cur = parent
    try {
      if (existsSync(cur)) {
        const realAncestor = realpathSync(cur)
        return resolve(realAncestor, ...suffix)
      }
    } catch { /* keep walking up */ }
  }
}

/** Whether a path is inside `root`; case-insensitive on Windows. */
export function withinRoot(root, path) {
  const resolvedRoot = resolve(root)
  const resolvedPath = resolveRealish(path)
  if (resolvedPath === '') return false
  // Dangling symlinks inside `root` whose target cannot be resolved are refused.
  try {
    const lst = lstatSync(resolve(path))
    if (lst.isSymbolicLink() && !existsSync(resolve(path))) return false
  } catch { /* non-existent path is fine */ }
  const realRoot = resolveRealish(resolvedRoot) || resolvedRoot
  const rel = relative(realRoot, resolvedPath)
  if (rel === '') return true
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  const normalized = rel.split(sep).join('/')
  return normalized !== '..' && !normalized.startsWith('../')
}

/** Resolve the workspace a session writes to. The session header is the same
 * cwd the tools see; `process.cwd()` is only a last resort (desktop app starts
 * in the profile directory, which is not the conversation workspace). */
export function resolveSessionWorkspace(events, session, fallback = process.cwd()) {
  let latest = ''
  for (const event of events) {
    if (event.type !== 'working-directory/change') continue
    const cwd = event.data?.cwd ?? event.cwd
    if (typeof cwd === 'string' && cwd.trim() !== '') latest = cwd
  }
  if (latest !== '') return resolve(latest)
  for (const event of events) {
    if (typeof event.cwd === 'string' && event.cwd.trim() !== '') return resolve(event.cwd)
  }
  const header = session?.header?.cwd ?? session?.cwd
  if (typeof header === 'string' && header.trim() !== '') return resolve(header)
  for (const event of events) {
    if (event.type !== 'session') continue
    const cwd = event.cwd ?? event.data?.cwd
    if (typeof cwd === 'string' && cwd.trim() !== '') return resolve(cwd)
  }
  return resolve(fallback)
}

/** Resolve one model-supplied path against the workspace root. */
function resolveArtifactPath(root, raw) {
  const value = String(raw ?? '').trim().replace(/^["'`]|["'`]$/g, '')
  if (value === '') return ''
  return isAbsolute(value) ? resolve(value) : resolve(root, value)
}

function parseArgs(raw) {
  if (raw !== null && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

const PATH_FIELDS = ['path', 'file_path', 'filePath', 'target', 'filename', 'file']
const COMMAND_FIELDS = ['command', 'cmd', 'script', 'shell']

/** A command string carried by a shell-like tool call. */
function commandOf(args) {
  const value = parseArgs(args)
  for (const field of COMMAND_FIELDS) {
    if (typeof value[field] === 'string' && value[field].trim() !== '') return value[field]
  }
  return ''
}

/** Paths a tool call names, including patch headers and path arrays. */
function pathsOfCall(name, args, { excludeDeletes = false } = {}) {
  const value = parseArgs(args)
  const out = []
  for (const field of PATH_FIELDS) {
    const candidate = value[field]
    if (typeof candidate === 'string' && candidate.trim() !== '') out.push(candidate.trim())
  }
  for (const field of ['paths', 'files', 'edits', 'operations']) {
    if (!Array.isArray(value[field])) continue
    for (const item of value[field]) {
      if (typeof item === 'string') out.push(item)
      else if (item !== null && typeof item === 'object') {
        for (const key of PATH_FIELDS) {
          if (typeof item[key] === 'string' && item[key].trim() !== '') out.push(item[key].trim())
        }
      }
    }
  }
  // apply_patch carries its targets in the patch body, not in a path field.
  // An ordinary `write` may also carry a `content` string; scanning that for
  // patch headers would invent files the tool never touched.
  const patchParts = name === 'apply_patch'
    ? [value.patch, value.input, value.diff, value.content]
    : [value.patch, value.diff]
  const patch = patchParts.filter(item => typeof item === 'string').join('\n')
  if (excludeDeletes) {
    const lines = patch.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const addMatch = /^\*\*\* Add File:\s*(.+)$/.exec(lines[i])
      if (addMatch) { out.push(addMatch[1].trim()); continue }
      const updMatch = /^\*\*\* Update File:\s*(.+)$/.exec(lines[i])
      if (updMatch) {
        const nextLine = lines[i + 1] ?? ''
        const moveMatch = /^\*\*\* Move to:\s*(.+)$/.exec(nextLine)
        if (moveMatch) {
          // Moving `old` -> `new` writes `new` and deletes `old`.
          out.push(moveMatch[1].trim())
          i += 1
        } else {
          out.push(updMatch[1].trim())
        }
        continue
      }
      const movMatch = /^\*\*\* Move to:\s*(.+)$/.exec(lines[i])
      if (movMatch) out.push(movMatch[1].trim())
    }
  } else {
    for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)) {
      out.push(match[1].trim())
    }
    for (const match of patch.matchAll(/^\*\*\* Move to:\s*(.+)$/gm)) {
      out.push(match[1].trim())
    }
  }
  return [...new Set(out.filter(Boolean))]
}

/**
 * Files one turn wrote, in call order. Only `tool/call` events are read: a
 * model's prose "I created X" is exactly the claim this feature exists to
 * distrust.
 */
export function collectWrites(events, turn, root, opts = {}) {
  const writeTools = new Set((opts.writeTools ?? DEFAULT_WRITE_TOOLS).map(item => item.toLowerCase()))
  const calls = turnCalls(events, turn)
  if (calls.length === 0) return []
  const results = turnResults(events, turn)
  const out = []
  for (const call of calls) {
    if (!writeTools.has(call.name)) continue
    if (isStrReplaceView(call.name, call.arguments)) continue
    if (isFailedToolResult(results.get(call.callId))) continue
    for (const raw of pathsOfCall(call.name, call.arguments, { excludeDeletes: true })) {
      const path = resolveArtifactPath(root, raw)
      if (path === '') continue
      // Untrackable by design: a secret, a cache/build directory, or a path
      // outside the workspace. Keeping them out of `writes` also keeps the
      // gate from demanding a manifest entry that the scanner will never make.
      if (isSecretPath(path) || isIgnoredPath(path, root) || !withinRoot(root, path)) continue
      out.push({ path, tool: call.name, seq: call.seq })
    }
  }
  return dedupeByPath(out)
}

/**
 * Paths intentionally deleted or moved away by an explicit tool call in this
 * turn (`apply_patch` Delete/Move, or shell `rm`/`mv`/`Remove-Item`).
 */
function collectDeletes(events, turn, root, opts = {}) {
  const shellTools = new Set((opts.shellTools ?? DEFAULT_SHELL_TOOLS).map(item => item.toLowerCase()))
  const calls = turnCalls(events, turn)
  if (calls.length === 0) return new Set()
  const results = turnResults(events, turn)
  const deleted = new Set()
  for (const call of calls) {
    const message = results.get(call.callId)
    if (isFailedToolResult(message)) continue
    if (call.name === 'apply_patch') {
      const value = parseArgs(call.arguments)
      const patch = [value.patch, value.input, value.diff, value.content]
        .filter(item => typeof item === 'string').join('\n')
      for (const match of patch.matchAll(/^\*\*\* Delete File:\s*(.+)$/gm)) {
        const path = resolveArtifactPath(root, match[1].trim())
        if (path !== '') deleted.add(pathKey(path))
      }
      // `*** Update File: old` followed by `*** Move to: new` deletes `old`.
      let lastUpdated = ''
      for (const line of patch.split('\n')) {
        const upd = /^\*\*\* Update File:\s*(.+)$/.exec(line)
        if (upd) { lastUpdated = upd[1].trim(); continue }
        const mov = /^\*\*\* Move to:\s*(.+)$/.exec(line)
        if (mov && lastUpdated !== '') {
          const oldPath = resolveArtifactPath(root, lastUpdated)
          const newPath = resolveArtifactPath(root, mov[1].trim())
          if (oldPath !== '' && pathKey(oldPath) !== pathKey(newPath)) deleted.add(pathKey(oldPath))
          lastUpdated = ''
        }
      }
    } else if (shellTools.has(call.name) && message !== undefined && message !== null
      && shellResultStatus(message).ok === true) {
      // A failed `rm`/`mv` did not delete anything; counting its named paths
      // as deleted would turn a live deliverable into a false `missing` row.
      const command = commandOf(call.arguments)
      let cwd = root
      for (const segment of splitShellSegments(command)) {
        const nextCwd = advanceSegmentCwd(segment, cwd)
        if (nextCwd !== undefined) { cwd = nextCwd; continue }
        if (!isDeleteCommand(segment)) continue
        const tokens = tokenizeShellSegment(segment)
        const verb = (tokens[0] ?? '').toLowerCase()
        // For `mv`/`Move-Item`/`Rename-Item`, only the source path(s) are removed,
        // never the destination path (last positional argument).
        const isMove = verb === 'mv' || verb === 'move-item' || verb === 'rename-item' || verb === 'ren'
        const rawTargets = isMove
          ? tokens.slice(1).filter(tok => !tok.startsWith('-')).slice(0, -1)
          : pathsInCommand(segment)
        for (const raw of rawTargets) {
          const path = resolveArtifactPath(cwd, raw)
          if (path !== '') deleted.add(pathKey(path))
        }
      }
    }
  }
  return deleted
}

function dedupeByPath(items) {
  const indexByKey = new Map()
  const out = []
  for (const item of items) {
    const key = pathKey(item.path)
    const index = indexByKey.get(key)
    if (index === undefined) {
      indexByKey.set(key, out.length)
      out.push(item)
    } else {
      // Keep the latest write of a path: a test that ran between two writes
      // certifies only the first one.
      out[index] = item
    }
  }
  return out
}

function turnStart(events, turn) {
  let start = -1
  for (const event of events) {
    if (event.type === 'turn/start' && Number(event.data?.turn) === Number(turn)) start = event.seq
  }
  return start
}

function turnEnd(events, turn) {
  let end = -1
  for (const event of events) {
    if (event.type === 'turn/end' && Number(event.data?.turn) === Number(turn)) end = event.seq
  }
  return end
}

/** File-ish tokens inside a shell command, including quoted paths. */
function pathsInCommand(command, { output = false } = {}) {
  const raw = String(command ?? '')
  // Curly braces delimit prose/structured output, but a complete {name} followed by
  // a separator can be part of a real directory (e.g. Windows packaged-app temp).
  // Mask just those braces for tokenization and take the original text by offset.
  const tokens = output ? raw.replace(/\{[\p{L}\p{N}_.-]{1,128}\}(?=[\\/])/gu, s => s.replace(/[{}]/g,'_')) : raw
  const out = []
  const occupied = []
  const overlaps = (start, end) => occupied.some(([a, b]) => start < b && end > a)
  // Quoted arguments first: a workspace path may contain spaces, and the
  // unquoted patterns below stop at the first space.
  for (const match of raw.matchAll(/["']([^"']+)["']/g)) {
    out.push(match[1])
    occupied.push([match.index, match.index + match[0].length])
  }
  const patterns = [
    /(?<!\w)[A-Za-z]:[\\/][^\s"'`<>|，。；、）】()（）\[\]{}「」『』“”‘’：？！]+/g,
    /(?<![\w:/\\])\/(?:[^\s"'`<>|，。；、）】()（）\[\]{}「」『』“”‘’：？！]+\/)*[^\s"'`<>|，。；、）】()（）\[\]{}「」『』“”‘’：？！]+/g,
    /(?<![\p{L}\p{N}:/\\])\.{0,2}[\p{L}\p{N}_.-]+[\\/][^\s"'`<>|，。；、）】()（）\[\]{}「」『』“”‘’：？！]+/gu,
    /(?<![\w:/\\])\.{1,2}[\\/][^\s"'`<>|，。；、）】()（）\[\]{}「」『』“”‘’：？！]+/g,
    // A bare relative filename has no separator, so the patterns above miss
    // `Set-Content -Path b1.txt` or `Saved: 榴见-产品手册.pptx`. Only extensions
    // we can recognize as files are taken; a flag or a value like `budget-one`
    // never matches. Unicode letters allow Chinese/CJK filenames.
    /(?<![\p{L}\p{N}:/\\.-])[\p{L}\p{N}_.-]+\.(?:txt|md|markdown|json|jsonl|csv|tsv|html?|css|js|mjs|cjs|ts|tsx|jsx|py|ps1|sh|ya?ml|toml|ini|log|xml|sql|docx|xlsx|pptx|doc|xls|ppt|odt|ods|odp|pdf|png|jpe?g|webp|gif|svg)(?=$|[\s"'`;,)\]。，；：、）】」』”’])/giu,
  ]
  for (const pattern of patterns) {
    for (const match of tokens.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      if (overlaps(start, end)) continue
      occupied.push([start, end])
      out.push(raw.slice(start,end).replace(/[.,;:]+$/, ''))
    }
  }
  return [...new Set(out)]
}

function isFailedToolResult(message) {
  if (message === undefined || message === null) return false
  if (message.isError === true) return true
  return typeof message.exitCode === 'number' && message.exitCode !== 0
}

/**
 * Exit status rendered into a shell result by the Host. DSH's bash/pwsh tools
 * report a non-zero exit as `[exit code: N]` in the result text with
 * `isError: false` and do not persist `exitCode`; timeouts, signals, sandbox
 * denials and promoted background jobs carry their own trailing markers. Only
 * the result text may be trusted for those: a write tool's file content is not
 * a command outcome.
 */
export function shellResultStatus(message) {
  if (message === undefined || message === null) return { ok: false, exitCode: undefined, marker: 'no-result' }
  if (message.isError === true) {
    return { ok: false, exitCode: typeof message.exitCode === 'number' ? message.exitCode : undefined, marker: 'error' }
  }
  if (typeof message.exitCode === 'number') {
    return { ok: message.exitCode === 0, exitCode: message.exitCode, marker: message.exitCode === 0 ? '' : 'exit' }
  }
  const text = textOfMessage(message).replace(/\r\n/g, '\n').trimEnd()
  const tail = text.slice(-400)
  const exit = /\[exit code: (\d+)\]\s*$/.exec(tail)
  if (exit !== null) {
    const code = Number(exit[1])
    return { ok: code === 0, exitCode: code, marker: code === 0 ? '' : 'exit' }
  }
  const signal = /\[killed by signal: [^\]\n]+\]\s*$/.exec(tail)
  if (signal !== null) return { ok: false, exitCode: undefined, marker: 'signal' }
  if (/\[timed out after [^\]\n]+\]\s*$/.test(tail)) return { ok: false, exitCode: undefined, marker: 'timeout' }
  if (/\[stopped: [^\]\n]+\]\s*$/.test(tail)) return { ok: false, exitCode: undefined, marker: 'stopped' }
  if (/\[still running after [^\]\n]+\]\s*$/.test(tail)) return { ok: false, exitCode: undefined, marker: 'running' }
  if (/\[sandbox: (?:file access denied|the sandbox runner itself failed)[^\]\n]*\]\s*$/m.test(tail)) {
    return { ok: false, exitCode: undefined, marker: 'sandbox' }
  }
  return { ok: true, exitCode: 0, marker: '' }
}

function isSucceededShellResult(message) {
  if (message === undefined || message === null) return false
  return shellResultStatus(message).ok
}

/** Split a shell command on `&&`, `||`, `;`, or newlines while respecting quotes. */
function splitShellSegments(command) {
  const text = String(command ?? '')
  const segments = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote !== '') {
      cur += ch
      // Single quotes never interpret `\` as an escape in POSIX or PowerShell
      // (crucial for Windows trailing backslashes like `'D:\work\'`).
      if (ch === quote) {
        if (quote === "'") {
          quote = ''
        } else {
          let slashes = 0
          for (let k = i - 1; k >= 0 && text[k] === '\\'; k -= 1) slashes += 1
          if (slashes % 2 === 0) quote = ''
        }
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '\n' || ch === ';') {
      if (cur.trim() !== '') segments.push(cur.trim())
      cur = ''
      continue
    }
    if ((ch === '&' && text[i + 1] === '&') || (ch === '|' && text[i + 1] === '|')) {
      if (cur.trim() !== '') segments.push(cur.trim())
      cur = ''
      i += 1
      continue
    }
    cur += ch
  }
  if (cur.trim() !== '') segments.push(cur.trim())
  return segments
}

/** Tokenize one shell segment into unquoted words. */
function tokenizeShellSegment(segment) {
  const tokens = []
  let cur = ''
  let quote = ''
  let hasToken = false
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    if (quote !== '') {
      if (ch === quote) quote = ''
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur)
        cur = ''
        hasToken = false
      }
      continue
    }
    cur += ch
    hasToken = true
  }
  if (hasToken) tokens.push(cur)
  return tokens
}

/**
 * Extract script files directly executed by a shell command (e.g.
 * `python verify_ppt.py`, `node check.mjs`, `pwsh -File verify.ps1`).
 * Only returns the executed script itself — never data/output arguments — so
 * running a newly written helper script counts as verifying that script without
 * falsely certifying files merely passed on its command line.
 */
export function executedScriptsInCommand(command, root = undefined) {
  const out = []
  let cwd = root
  for (const segment of splitShellSegments(command)) {
    const tokens = tokenizeShellSegment(segment)
    if (tokens.length === 0) continue
    let idx = 0
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1
    if (idx < tokens.length && tokens[idx].toLowerCase() === 'env') {
      idx += 1
      while (idx < tokens.length && (/^-/.test(tokens[idx]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))) idx += 1
    }
    if (idx >= tokens.length) continue
    const firstLower = tokens[idx].toLowerCase()
    if ((firstLower === 'cd' || firstLower === 'set-location' || firstLower === 'sl' || firstLower === 'pushd') && idx + 1 < tokens.length) {
      let dirIdx = idx + 1
      if (tokens[dirIdx]?.toLowerCase() === '/d' || tokens[dirIdx]?.toLowerCase() === '-path') dirIdx += 1
      if (dirIdx < tokens.length && cwd !== undefined) {
        cwd = resolveArtifactPath(cwd, tokens[dirIdx]) || cwd
      }
      continue
    }
    if ((firstLower === 'uv' || firstLower === 'poetry' || firstLower === 'pipenv') && tokens[idx + 1]?.toLowerCase() === 'run') {
      idx += 2
      while (idx < tokens.length && tokens[idx].startsWith('-')) idx += 1
    } else if (firstLower === 'npx') {
      idx += 1
      while (idx < tokens.length && tokens[idx].startsWith('-')) idx += 1
    }
    if (idx >= tokens.length) continue
    const cmdRaw = tokens[idx]
    const cmdBase = basename(cmdRaw).toLowerCase().replace(/\.exe$/, '')
    const record = (scriptToken) => {
      if (typeof scriptToken !== 'string' || scriptToken.trim() === '') return
      out.push(cwd !== undefined ? resolveArtifactPath(cwd, scriptToken) : scriptToken)
    }
    if (cmdBase === 'python' || cmdBase === 'python3' || cmdBase === 'py') {
      let inlineOrModule = false
      for (let i = idx + 1; i < tokens.length; i += 1) {
        const tok = tokens[i]
        const lower = tok.toLowerCase()
        if (lower === '-c' || lower === '-m' || lower.startsWith('-c') || lower.startsWith('-m')) {
          inlineOrModule = true
          break
        }
        if (lower === '-w' || lower === '-x' || lower === '--check-hash-based-pycs') {
          i += 1
          continue
        }
        if (tok.startsWith('-')) continue
        if (/\.pyw?$/i.test(tok)) record(tok)
        break
      }
      if (inlineOrModule) continue
    } else if (cmdBase === 'node' || cmdBase === 'bun' || cmdBase === 'tsx' || cmdBase === 'ts-node') {
      let i = idx + 1
      if (cmdBase === 'bun' && tokens[i]?.toLowerCase() === 'run') i += 1
      let inline = false
      for (; i < tokens.length; i += 1) {
        const tok = tokens[i]
        const lower = tok.toLowerCase()
        if (lower === '-e' || lower === '--eval' || lower === '-p' || lower === '--print') {
          inline = true
          break
        }
        if (lower === '-r' || lower === '--require' || lower === '--import' || lower === '--loader' || lower === '--conditions') {
          i += 1
          continue
        }
        if (tok.startsWith('-')) continue
        if (/\.(?:js|mjs|cjs|ts|mts|cts)$/i.test(tok)) record(tok)
        break
      }
      if (inline) continue
    } else if (cmdBase === 'deno' && tokens[idx + 1]?.toLowerCase() === 'run') {
      for (let i = idx + 2; i < tokens.length; i += 1) {
        const tok = tokens[i]
        if (tok.startsWith('-')) continue
        if (/\.(?:js|mjs|cjs|ts|mts|cts)$/i.test(tok)) record(tok)
        break
      }
    } else if (cmdBase === 'pwsh' || cmdBase === 'powershell') {
      let inline = false
      for (let i = idx + 1; i < tokens.length; i += 1) {
        const tok = tokens[i]
        const lower = tok.toLowerCase()
        if (lower === '-c' || lower === '-command' || lower === '-encodedcommand' || lower === '-ec') {
          inline = true
          break
        }
        if (lower === '-f' || lower === '-file') {
          const next = tokens[i + 1]
          if (next !== undefined && /\.ps1$/i.test(next)) record(next)
          break
        }
        if (lower === '-executionpolicy' || lower === '-ep' || lower === '-workingdirectory') {
          i += 1
          continue
        }
        if (tok.startsWith('-')) continue
        if (/\.ps1$/i.test(tok)) record(tok)
        break
      }
      if (inline) continue
    } else if (cmdBase === 'bash' || cmdBase === 'sh' || cmdBase === 'zsh') {
      let inline = false
      for (let i = idx + 1; i < tokens.length; i += 1) {
        const tok = tokens[i]
        const lower = tok.toLowerCase()
        if (lower === '-c' || /^-[a-z]*c[a-z]*$/.test(lower)) {
          inline = true
          break
        }
        if (tok.startsWith('-')) continue
        if (/\.(?:sh|bash)$/i.test(tok)) record(tok)
        break
      }
      if (inline) continue
    } else if (/\.(?:py|sh|bash|ps1)$/i.test(cmdRaw) && (cmdRaw.includes('/') || cmdRaw.includes('\\'))) {
      record(cmdRaw)
    }
  }
  return [...new Set(out.filter(Boolean))]
}

/** If `segment` is a `cd`/`Set-Location`/`pushd` command, return the resolved new cwd. */
function advanceSegmentCwd(segment, cwd) {
  const tokens = tokenizeShellSegment(segment)
  if (tokens.length < 2) return undefined
  const firstLower = tokens[0].toLowerCase()
  if (firstLower !== 'cd' && firstLower !== 'set-location' && firstLower !== 'sl' && firstLower !== 'pushd') return undefined
  let dirIdx = 1
  if (tokens[dirIdx]?.toLowerCase() === '/d' || tokens[dirIdx]?.toLowerCase() === '-path') dirIdx += 1
  if (dirIdx >= tokens.length || cwd === undefined) return cwd
  return resolveArtifactPath(cwd, tokens[dirIdx]) || cwd
}

/**
 * Read-backs of one turn: explicit read-tool calls, shell commands that
 * actually read or verify a path, and successful executions of a script file
 * itself (e.g. `python verify_ppt.py`). A write is not its own read-back, and
 * a command that merely prints a filename does not prove the file was read.
 */
export function collectReadbacks(events, turn, root, opts = {}) {
  const readTools = new Set((opts.readTools ?? DEFAULT_READ_TOOLS).map(item => item.toLowerCase()))
  const shellTools = new Set((opts.shellTools ?? DEFAULT_SHELL_TOOLS).map(item => item.toLowerCase()))
  const calls = turnCalls(events, turn)
  if (calls.length === 0) return []
  const out = []
  const results = turnResults(events, turn)
  for (const call of calls) {
    const message = results.get(call.callId)
    if (isFailedToolResult(message)) continue
    if (readTools.has(call.name) || isStrReplaceView(call.name, call.arguments)) {
      for (const raw of pathsOfCall(call.name, call.arguments)) {
        const path = resolveArtifactPath(root, raw)
        if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'read' })
      }
    } else if (shellTools.has(call.name)) {
      // A command with no result did not finish; a non-zero exit failed.
      if (!isSucceededShellResult(message)) continue
      const command = commandOf(call.arguments)
      let cwd = root
      let anyReadSegment = false
      for (const segment of splitShellSegments(command)) {
        const nextCwd = advanceSegmentCwd(segment, cwd)
        if (nextCwd !== undefined) { cwd = nextCwd; continue }
        if (!isReadCommand(segment)) continue
        anyReadSegment = true
        for (const raw of pathsInCommand(segment)) {
          const path = resolveArtifactPath(cwd, raw)
          if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'command', command })
        }
      }
      if (anyReadSegment) {
        for (const raw of pathsOfCall(call.name, call.arguments)) {
          const path = resolveArtifactPath(root, raw)
          if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'command', command })
        }
      }
      for (const scriptPath of executedScriptsInCommand(command, root)) {
        const path = resolveArtifactPath(root, scriptPath)
        if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'exec', command })
      }
    }
  }
  return out
}

/** Files a turn surfaced without a write tool: an explicit `present` call, a
 * durable `deliverables/presented` event, or a successful shell result that
 * names an output file. Python/docx builders are the normal case here — the
 * write happens inside the script, not in a tool call the scanner can see. */
export function collectObserved(events, turn, root, opts = {}) {
  const shellTools = new Set((opts.shellTools ?? DEFAULT_SHELL_TOOLS).map(item => item.toLowerCase()))
  const presentTools = new Set((opts.presentTools ?? DEFAULT_PRESENT_TOOLS).map(item => item.toLowerCase()))
  const start = turnStart(events, turn)
  const end = turnEnd(events, turn)
  if (start < 0) return []
  const calls = turnCalls(events, turn)
  const results = turnResults(events, turn)
  const seen = new Map()
  const record = (rawPath, seq, presented) => {
    const path = resolveArtifactPath(root, rawPath)
    if (path === '') return
    if (!withinRoot(root,path) || isProtectedArtifact(path) || isIgnoredPath(path,root)) return
    try {
      if (!statSync(path).isFile()) return
    } catch { return }
    const key = pathKey(path)
    const previous = seen.get(key)
    seen.set(key, {
      path,
      seq,
      presented: previous?.presented === true || presented,
    })
  }
  for (const call of calls) {
    if (!shellTools.has(call.name) && !presentTools.has(call.name)) continue
    const message = results.get(call.callId)
    if (!isSucceededShellResult(message)) continue
    const raw = []
    if (presentTools.has(call.name)) raw.push(...pathsOfCall(call.name, call.arguments))
    if (shellTools.has(call.name)) {
      raw.push(...pathsOfCall(call.name, call.arguments))
      raw.push(...pathsInCommand(textOfMessage(message), {output:true}))
      // A writer that prints only "written" still named its target in the
      // command. Treat that path as observed, not as a write: the pass gate
      // must still see a read-back before it can certify the file.
      const command = commandOf(call.arguments)
      let cwd = root
      for (const segment of splitShellSegments(command)) {
        const nextCwd = advanceSegmentCwd(segment, cwd)
        if (nextCwd !== undefined) { cwd = nextCwd; continue }
        if (isWriteCommand(segment)) {
          for (const item of pathsInCommand(segment)) {
            record(resolveArtifactPath(cwd, item), call.seq, false)
          }
        }
      }
    }
    for (const item of raw) record(item, call.seq, presentTools.has(call.name))
  }
  // Native `dsh-tool-present` also writes `deliverables/presented` with
  // already-resolved file paths.
  for (const event of events) {
    if (event.seq <= start) continue
    if (end >= 0 && event.seq > end) break
    if (event.type !== 'deliverables/presented') continue
    for (const file of Array.isArray(event.data?.files) ? event.data.files : []) {
      if (typeof file?.path === 'string') record(file.path, event.seq, true)
    }
  }
  return [...seen.values()]
}

/**
 * Runtime checks the round actually ran: shell command, exit signal, output
 * hash, bounded output tail, and round. Only evidence the round itself
 * produced is kept; the verifier can never invent a command here.
 */
export function collectChecks(events, turn, opts = {}) {
  const shellTools = new Set((opts.shellTools ?? DEFAULT_SHELL_TOOLS).map(item => item.toLowerCase()))
  const calls = turnCalls(events, turn)
  if (calls.length === 0) return []
  const results = turnResults(events, turn)
  const out = []
  for (const call of calls) {
    if (!shellTools.has(call.name)) continue
    const command = commandOf(call.arguments)
    if (command.trim() === '') continue
    const message = results.get(call.callId)
    // A call with no result did not run (or its result is outside this turn);
    // treating it as "ok" would let a write borrow a command it never finished.
    if (message === undefined || message === null) continue
    // DSH reports a non-zero exit as `[exit code: N]` in the text with
    // `isError: false` and no durable `exitCode`; use the shared shell status
    // so a failed test/build never reads as a successful check.
    const status = shellResultStatus(message)
    const exitCode = status.exitCode
    const ok = status.ok
    const rawOutput = textOfMessage(message)
    const trimmed = rawOutput.trim()
    const outputTail = trimmed === ''
      ? ''
      : (trimmed.length > 320 ? `…${trimmed.slice(-320)}` : trimmed).replace(/\r\n/g, '\n')
    out.push({
      command: redactModelText(command).slice(0, 500),
      ok,
      exitCode,
      ...(status.marker === '' ? {} : { marker: status.marker }),
      outputHash: shortHash(rawOutput),
      ...(outputTail !== '' ? { outputTail: redactModelText(outputTail) } : {}),
      round: opts.round ?? turn,
      seq: call.seq,
    })
  }
  return opts.uncapped === true ? out : out.slice(-8)
}

function textOfMessage(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  return blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n')
}

/** Stable short hash used for content and command output. */
export function shortHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex').slice(0, 16)
}

/** Hash a file without loading it whole into memory. */
function hashFile(path) {
  let fd
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(256 * 1024)
    let position = 0
    if (stat.size > 0) fd = openSync(path, 'r')
    while (position < stat.size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - position), position)
      if (read <= 0) break
      hash.update(buffer.subarray(0, read))
      position += read
    }
    // A short read (the file was truncated under us, or the OS returned less
    // than asked) must not be labelled as the hash of the whole file: the gate
    // would then compare a partial digest with a later full one and call a
    // real change "stale" — or worse, accept a different file as unchanged.
    if (position !== stat.size) return undefined
    // Content is the identity; size alone adds nothing once every byte is hashed.
    return hash.digest('hex').slice(0, 16)
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* already closed */ }
    }
  }
}

/**
 * Stat one file: hash, byte size, and modification time.
 *
 * `previous` is the manifest entry from the last round. When size and mtime are
 * unchanged the old hash is reused: re-reading every tracked artifact once per
 * round blocked the host's main thread for hundreds of milliseconds on a
 * 20 MiB-deliverable goal, and the per-round hash of an untouched file cannot
 * change without changing one of those two. The trade-off is deliberate and
 * narrow: a rewrite that preserves both size and mtime within the filesystem's
 * mtime resolution is reported as unchanged here — the pass gate never takes
 * this shortcut, it always re-hashes (`liveOf`).
 */
export function snapshotFile(path, previous = undefined) {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    const mtimeMs = Math.round(stat.mtimeMs)
    const priorMtime = Number(previous?.mtimeMs)
    const reusable = previous !== undefined && previous !== null
      && typeof previous.hash === 'string' && previous.hash !== ''
      && Number.isFinite(priorMtime)
      && Math.abs(priorMtime - mtimeMs) < 2
      && Number(previous.size) === stat.size
    if (reusable) return { hash: previous.hash, size: stat.size, mtimeMs, reused: true }
    // A stat we cannot hash (permission, transient I/O) is not "unchanged"; it
    // is unreadable, and the caller must say so rather than invent a fresh file.
    return { hash: hashFile(path), size: stat.size, mtimeMs, reused: false }
  } catch {
    return undefined
  }
}

/** Slice a string to `maxChars` without splitting a UTF-16 surrogate pair. */
function safeSlice(text, maxChars) {
  if (text.length <= maxChars) return text
  let end = Math.max(0, maxChars)
  if (end > 0) {
    const code = text.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return text.slice(0, end)
}

/** Bounded text read; returns `{ text, truncated }` or undefined. */
export function readText(path, maxChars = 4000) {
  let fd
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    // UTF-8 never needs more than 4 bytes per character; read a bounded slice
    // instead of a whole file that may be hundreds of megabytes.
    const bytes = Math.min(stat.size, Math.max(1, maxChars) * 4)
    fd = openSync(path, 'r')
    const buffer = Buffer.allocUnsafe(bytes)
    let total = 0
    while (total < bytes) {
      const n = readSync(fd, buffer, total, bytes - total, total)
      if (n <= 0) break
      total += n
    }
    let text = buffer.subarray(0, total).toString('utf8')
    const truncated = stat.size > total || text.length > maxChars
    if (text.length > maxChars) text = safeSlice(text, maxChars)
    return { text, truncated, size: stat.size }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* already closed */ }
    }
  }
}

/** Decode XML character entities in a single pass (prevents double-unescaping `&#38;lt;`). */
function decodeXmlEntities(text) {
  const NAMED = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
  return String(text ?? '').replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g, (match, hex, dec, named) => {
    if (named !== undefined) return NAMED[named] ?? match
    const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10)
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
  })
}

/**
 * Bounded, zero-dependency ZIP reader for OOXML documents (`.docx`/`.pptx`/`.xlsx`).
 * Uses Central Directory sizes so data-descriptor archives (Python `zipfile`,
 * `python-pptx`, `openpyxl`) decode reliably, and caps per-entry & total
 * decompressed bytes against zip bombs.
 */
function readZipEntries(path, predicate, {
  maxFileBytes = 64 * 1024 * 1024,
  maxEntries = 4096,
  maxEntryBytes = 4 * 1024 * 1024,
  maxTotalBytes = 12 * 1024 * 1024,
} = {}) {
  let buffer
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > maxFileBytes || stat.size < 22) return undefined
    buffer = readFileSync(path)
  } catch {
    return undefined
  }
  try {
    let eocd = -1
    const floor = Math.max(0, buffer.length - 22 - 65535)
    for (let i = buffer.length - 22; i >= floor; i -= 1) {
      if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) {
        eocd = i
        break
      }
    }
    if (eocd < 0) return undefined
    const entries = buffer.readUInt16LE(eocd + 10)
    const cdOffset = buffer.readUInt32LE(eocd + 16)
    if (entries === 0xffff || cdOffset === 0xffffffff || cdOffset >= buffer.length) return undefined
    let cursor = cdOffset
    let totalBytes = 0
    const out = new Map()
    const skipped = new Set()
    const limit = Math.min(entries, maxEntries)
    for (let index = 0; index < limit; index += 1) {
      if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) return undefined
      const method = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const uncompressedSize = buffer.readUInt32LE(cursor + 24)
      const nameLength = buffer.readUInt16LE(cursor + 28)
      const extraLength = buffer.readUInt16LE(cursor + 30)
      const commentLength = buffer.readUInt16LE(cursor + 32)
      const localOffset = buffer.readUInt32LE(cursor + 42)
      const nameEnd = cursor + 46 + nameLength
      if (nameEnd > buffer.length) return undefined
      const rawName = buffer.subarray(cursor + 46, nameEnd).toString('utf8').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
      cursor = nameEnd + extraLength + commentLength
      if (!predicate(rawName)) continue
      if (compressedSize === 0xffffffff || localOffset === 0xffffffff) { skipped.add(rawName.toLowerCase()); continue }
      const remainingTotal = maxTotalBytes - totalBytes
      const budget = Math.min(maxEntryBytes, remainingTotal)
      if (budget <= 0 || uncompressedSize > budget) { skipped.add(rawName.toLowerCase()); continue }
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) { skipped.add(rawName.toLowerCase()); continue }
      const localNameLen = buffer.readUInt16LE(localOffset + 26)
      const localExtraLen = buffer.readUInt16LE(localOffset + 28)
      const dataStart = localOffset + 30 + localNameLen + localExtraLen
      const dataEnd = dataStart + compressedSize
      if (dataEnd > buffer.length) { skipped.add(rawName.toLowerCase()); continue }
      const raw = buffer.subarray(dataStart, dataEnd)
      let decoded
      try {
        if (method === 0) {
          if (raw.length > budget) { skipped.add(rawName.toLowerCase()); continue }
          decoded = raw
        } else if (method === 8) {
          decoded = inflateRawSync(raw, { maxOutputLength: budget })
        } else {
          skipped.add(rawName.toLowerCase())
          continue
        }
      } catch {
        skipped.add(rawName.toLowerCase())
        continue
      }
      totalBytes += decoded.length
      if (totalBytes > maxTotalBytes) break
      out.set(rawName, decoded.toString('utf8'))
    }
    return { entries: out, skipped, size: buffer.length }
  } catch {
    return undefined
  }
}

/** Case-insensitive lookup helper over ZIP entries. */
function getZipEntry(entries, target) {
  if (entries.has(target)) return entries.get(target)
  const lower = target.toLowerCase()
  for (const [k, v] of entries) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

/** Parse `<Relationship Id="..." Target="..."/>` pairs from an OOXML `.rels` file. */
function parseXmlRels(xml) {
  const map = new Map()
  for (const match of String(xml ?? '').matchAll(/<Relationship\b([^>]+)\/?\s*>/g)) {
    const attrs = match[1]
    const id = /\bId=(?:"([^"]+)"|'([^']+)')/.exec(attrs)
    const target = /\bTarget=(?:"([^"]+)"|'([^']+)')/.exec(attrs)
    const idVal = id?.[1] ?? id?.[2]
    const targetVal = target?.[1] ?? target?.[2]
    if (idVal && targetVal) map.set(idVal, targetVal)
  }
  return map
}

/** Resolve an OOXML relationship target relative to a base folder (e.g. `ppt/`). */
function resolveOoxmlTarget(baseDir, target) {
  const clean = String(target ?? '').replace(/\\/g, '/')
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '')
  const parts = `${baseDir}${clean}`.split('/')
  const stack = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  return stack.join('/')
}

/** Characters that may legally follow an OOXML tag name inside `<tag ...>`. */
function isTagNameEnd(code) {
  return Number.isNaN(code) || code === 0x3e || code === 0x2f || code === 0x3c
    || code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

/**
 * Count `<name ...>` openers (self-closing tags excluded) and `</name>` closers
 * in one linear pass. A mismatch means malformed XML, and every caller uses the
 * answer to *not* run a lazy `<tag>[\s\S]*?</tag>` regex: with an opener that
 * never closes, that regex rescans the rest of the document at every start
 * position, so 20k unclosed `<w:del>` tags cost seconds today and minutes on a
 * file at the 4 MiB entry cap.
 */
function tagBalance(text, name) {
  const value = String(text ?? '')
  const openToken = `<${name}`
  const closeToken = `</${name}>`
  let opens = 0
  let closes = 0
  // Both `indexOf` searches advance monotonically; searching for the closer
  // from `cursor` on every iteration would rescan the tail once per opener and
  // turn this "linear" pre-check into the quadratic scan it exists to avoid.
  let open = value.indexOf(openToken, 0)
  let close = value.indexOf(closeToken, 0)
  while (open >= 0 || close >= 0) {
    if (open >= 0 && (close < 0 || open < close)) {
      const afterName = value.charCodeAt(open + openToken.length)
      if (isTagNameEnd(afterName)) {
        const gt = value.indexOf('>', open + openToken.length)
        if (gt < 0) break
        // `<name/>` carries no content, so it never needs a closing tag.
        if (value.charCodeAt(gt - 1) !== 0x2f) opens += 1
        open = value.indexOf(openToken, gt + 1)
      } else {
        open = value.indexOf(openToken, open + openToken.length)
      }
    } else {
      closes += 1
      close = value.indexOf(closeToken, close + closeToken.length)
    }
  }
  return { opens, closes }
}

/** Whether every `<name ...>` opener has a matching `</name>` closer. */
function tagsBalanced(text, name) {
  const { opens, closes } = tagBalance(text, name)
  return opens === 0 || opens === closes
}

/** Remove every balanced `<name ...>…</name>` block in one linear pass. */
function stripPairedBlocks(text, name) {
  const value = String(text ?? '')
  const openToken = `<${name}`
  const closeToken = `</${name}>`
  const out = []
  let cursor = 0
  while (cursor < value.length) {
    const open = value.indexOf(openToken, cursor)
    if (open < 0) { out.push(value.slice(cursor)); break }
    const afterName = value.charCodeAt(open + openToken.length)
    if (!isTagNameEnd(afterName)) {
      out.push(value.slice(cursor, open + openToken.length))
      cursor = open + openToken.length
      continue
    }
    const gt = value.indexOf('>', open + openToken.length)
    if (gt < 0) { out.push(value.slice(cursor)); break }
    out.push(value.slice(cursor, open))
    if (value.charCodeAt(gt - 1) === 0x2f) {
      // Self-closing: the old lazy regex left these alone, and the generic
      // `<[^>]+>` sweep still removes them.
      out.push(value.slice(open, gt + 1))
      cursor = gt + 1
      continue
    }
    const close = value.indexOf(closeToken, gt + 1)
    if (close < 0) { out.push(value.slice(open)); break }
    cursor = close + closeToken.length
  }
  return out.join('')
}

/** Strip balanced blocks only; malformed XML is returned untouched. */
function stripBalancedBlocks(text, name) {
  return tagsBalanced(text, name) ? stripPairedBlocks(text, name) : text
}

/**
 * Extract `word/document.xml` from a DOCX and flatten it to readable text.
 * DOCX is a ZIP, not an opaque binary for the verifier: a story or report must
 * be readable without shelling out to Python, or the artifact gate would reject
 * every Word deliverable as "unreadable".
 */
function readDocxText(path, maxChars = 4000) {
  const zip = readZipEntries(path, name => name.toLowerCase() === 'word/document.xml')
  const xml = zip === undefined ? undefined : getZipEntry(zip.entries, 'word/document.xml')
  if (xml === undefined) return undefined
  // Exclude tracked deletions (`<w:del>`/`<w:delText>`), field codes (`<w:instrText>`),
  // and drawing coordinate metadata (`<wp:posOffset>` inside `<w:drawing>`).
  // Each block is removed by a linear scanner, and only when its opener/closer
  // counts match; a malformed document degrades to "leave it in" instead of
  // feeding a lazy `[\s\S]*?` regex a document it can go quadratic on.
  const cleaned = ['w:del', 'w:delText', 'w:instrText', 'w:drawing']
    .reduce((text, name) => stripBalancedBlocks(text, name), xml)
    .replace(/<w:tab\b[^>]*\/?>(?:<\/w:tab>)?/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/?>(?:<\/w:(?:br|cr)>)?/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
  const text = decodeXmlEntities(cleaned)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const truncated = text.length > maxChars
  return { text: truncated ? safeSlice(text, maxChars) : text, truncated, size: zip.size }
}

/** Extract paragraphs from a DrawingML slide or notes XML (`<a:p>` -> `<a:t>` / `<a:br>` / `<a:tab>`). */
function extractDrawingMlText(xml) {
  const value = String(xml ?? '')
  // Same quadratic trap as the DOCX path: `<a:p>…</a:p>` and `<a:t>…</a:t>`
  // are lazy matches, so a document missing a closer must not reach them.
  if (!tagsBalanced(value, 'a:p') || !tagsBalanced(value, 'a:t')) {
    return decodeXmlEntities(value.replace(/<[^>]+>/g, '\n'))
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
  const lines = []
  for (const para of value.matchAll(/<a:p(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:p>/g)) {
    let buf = ''
    for (const token of para[1].matchAll(/<a:t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:t>|(<a:br\b[^>]*\/?>(?:<\/a:br>)?)|(<a:tab\b[^>]*\/?>(?:<\/a:tab>)?)/g)) {
      if (token[1] !== undefined) buf += decodeXmlEntities(token[1])
      else if (token[2] !== undefined) buf += '\n'
      else if (token[3] !== undefined) buf += '\t'
    }
    const cleaned = buf.replace(/[ \t]+\n/g, '\n').trim()
    if (cleaned !== '') lines.push(cleaned)
  }
  return lines.join('\n')
}

/**
 * Extract slide dimensions, slide count, per-slide text, and speaker notes from
 * a PPTX archive without external dependencies.
 */
function readPptxText(path, maxChars = 4000) {
  const zip = readZipEntries(
    path,
    name => name === 'ppt/presentation.xml'
      || name === 'ppt/_rels/presentation.xml.rels'
      || /^ppt\/slides\/slide\d+\.xml$/.test(name)
      || /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name)
      || /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name),
  )
  if (zip === undefined) return undefined
  const presXml = zip.entries.get('ppt/presentation.xml') ?? ''
  const presRels = parseXmlRels(zip.entries.get('ppt/_rels/presentation.xml.rels') ?? '')
  // Slide order from presentation.xml `<p:sldIdLst>`, falling back to slideN.xml numbering.
  const orderedSlides = []
  const seenSlides = new Set()
  for (const match of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"[^>]*\/?>/g)) {
    const target = presRels.get(match[1])
    if (target === undefined) continue
    const full = resolveOoxmlTarget('ppt/', target)
    if (zip.entries.has(full) && !seenSlides.has(full)) {
      seenSlides.add(full)
      orderedSlides.push(full)
    }
  }
  const fallbackSlides = [...zip.entries.keys()]
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name) && !seenSlides.has(name))
    .sort((a, b) => Number(a.match(/slide(\d+)\.xml$/)?.[1] ?? 0) - Number(b.match(/slide(\d+)\.xml$/)?.[1] ?? 0))
  orderedSlides.push(...fallbackSlides)
  if (orderedSlides.length === 0) return undefined

  let sizeLabel = ''
  const sldSz = /<p:sldSz\b([^>]+)\/?>/.exec(presXml)?.[1]
  if (sldSz !== undefined) {
    const cx = Number(/\bcx="(\d+)"/.exec(sldSz)?.[1])
    const cy = Number(/\bcy="(\d+)"/.exec(sldSz)?.[1])
    if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
      const w = (cx / 914400).toFixed(3)
      const h = (cy / 914400).toFixed(3)
      const ratio = cx / cy
      const aspect = Math.abs(ratio - 16 / 9) < 0.03 ? '，16:9'
        : (Math.abs(ratio - 4 / 3) < 0.03 ? '，4:3' : '')
      sizeLabel = `（${w} x ${h} in${aspect}）`
    }
  }

  const sections = [`【PPTX 概览】共 ${orderedSlides.length} 页${sizeLabel}`]
  for (let i = 0; i < orderedSlides.length; i += 1) {
    const slidePath = orderedSlides[i]
    const slideXml = zip.entries.get(slidePath) ?? ''
    const slideText = extractDrawingMlText(slideXml)
    let notesText = ''
    const relsPath = slidePath.replace(/^ppt\/slides\/(slide\d+\.xml)$/, 'ppt/slides/_rels/$1.rels')
    const slideRels = parseXmlRels(zip.entries.get(relsPath) ?? '')
    for (const target of slideRels.values()) {
      if (!target.includes('notesSlide')) continue
      const notesFull = resolveOoxmlTarget('ppt/slides/', target)
      const notesXml = zip.entries.get(notesFull)
      if (notesXml !== undefined) {
        notesText = extractDrawingMlText(notesXml)
        break
      }
    }
    const body = slideText !== '' ? slideText : '（本页未提取到正文文本，可能为纯图片/图形页）'
    sections.push(`--- Slide ${i + 1} ---\n${body}${notesText !== '' ? `\n[备注] ${notesText}` : ''}`)
  }
  const text = sections.join('\n\n')
  const truncated = text.length > maxChars
  return {
    text: truncated ? text.slice(0, maxChars) : text,
    truncated,
    size: zip.size,
    pageCount: orderedSlides.length,
  }
}

/** Extract sheet names and bounded tabular cell values from an XLSX archive. */
function readXlsxText(path, maxChars = 4000) {
  const zip = readZipEntries(
    path,
    name => {
      const lower = name.toLowerCase()
      return lower === 'xl/workbook.xml'
        || lower === 'xl/_rels/workbook.xml.rels'
        || lower === 'xl/sharedstrings.xml'
        || /^xl\/worksheets\/[^/]+\.xml$/.test(lower)
    },
  )
  if (zip === undefined) return undefined
  const wbXml = getZipEntry(zip.entries, 'xl/workbook.xml') ?? ''
  const wbRels = parseXmlRels(getZipEntry(zip.entries, 'xl/_rels/workbook.xml.rels') ?? '')
  const sharedStrings = []
  const ssXml = getZipEntry(zip.entries, 'xl/sharedStrings.xml')
  const sharedStringsSkipped = ssXml === undefined && zip.skipped?.has('xl/sharedstrings.xml') === true
  if (ssXml !== undefined && tagsBalanced(ssXml, 'si')) {
    // Match both self-closing `<si/>` (preserving 0-based index alignment) and
    // `<si>...</si>`, stripping CJK phonetic `<rPh>` runs before extracting `<t>`.
    for (const si of ssXml.matchAll(/<si\b[^>]*\/>|<si(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/si>/g)) {
      if (si[1] === undefined) { sharedStrings.push(''); continue }
      const body = stripBalancedBlocks(si[1], 'rPh')
      if (!tagsBalanced(body, 't')) { sharedStrings.push(''); continue }
      let val = ''
      for (const t of body.matchAll(/<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/g)) {
        val += decodeXmlEntities(t[1])
      }
      sharedStrings.push(val)
    }
  }
  const sheets = []
  const seen = new Set()
  for (const match of wbXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
    const attrs = match[1]
    const name = decodeXmlEntities(/\bname=(?:"([^"]+)"|'([^']+)')/.exec(attrs)?.[1] ?? /\bname='([^']+)'/.exec(attrs)?.[1] ?? '')
    const rId = /\br:id=(?:"([^"]+)"|'([^']+)')/.exec(attrs)?.[1] ?? /\br:id='([^']+)'/.exec(attrs)?.[1]
    const target = rId ? wbRels.get(rId) : undefined
    if (!target) continue
    const full = resolveOoxmlTarget('xl/', target)
    const key = full.toLowerCase()
    if (getZipEntry(zip.entries, full) !== undefined && !seen.has(key)) {
      seen.add(key)
      sheets.push({ name: name || basename(full), path: full })
    }
  }
  const fallbackSheets = [...zip.entries.keys()]
    .filter(name => /^xl\/worksheets\/[^/]+\.xml$/i.test(name) && !seen.has(name.toLowerCase()))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/i)?.[1] ?? 0) - Number(b.match(/(\d+)\.xml$/i)?.[1] ?? 0))
  for (const full of fallbackSheets) {
    sheets.push({ name: basename(full, '.xml'), path: full })
  }
  if (sheets.length === 0) return undefined

  const lines = [`【XLSX 概览】共 ${sheets.length} 个工作表：${sheets.map(s => s.name).join('、')}`]
  if (sharedStringsSkipped) lines.push('（注意：sharedStrings.xml 超出单条目上限，部分共享字符串单元格无法展开）')
  let used = lines.join('\n').length
  let hitCap = false
  for (const sheet of sheets) {
    const header = `\n--- Sheet: ${sheet.name} ---`
    lines.push(header)
    used += header.length + 1
    const xml = getZipEntry(zip.entries, sheet.path) ?? ''
    let rowCount = 0
    // Unbalanced row/cell tags would turn the lazy matchers below quadratic;
    // report the worksheet as unparseable instead of freezing the host.
    const rowsParsable = tagsBalanced(xml, 'row')
    if (!rowsParsable) {
      lines.push('（工作表 XML 行标签未闭合，已跳过行解析）')
      used += 24
    }
    for (const rowMatch of rowsParsable ? xml.matchAll(/<row(?:\s([^>]*))?(?<!\/)>([\s\S]*?)<\/row>/g) : []) {
      const rowNum = /\br="(\d+)"/.exec(rowMatch[1] ?? '')?.[1] ?? String(rowCount + 1)
      const cells = []
      const cellMatches = tagsBalanced(rowMatch[2], 'c')
        ? [...rowMatch[2].matchAll(/<c(?:\s([^>]*))?(?<!\/)>([\s\S]*?)<\/c>/g)]
        : []
      for (const cellMatch of cellMatches) {
        const attrs = cellMatch[1] ?? ''
        const inner = cellMatch[2]
        const ref = /\br="([^"]+)"/.exec(attrs)?.[1] ?? ''
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''
        let value = ''
        if (type === 's') {
          const idx = Number(/<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(inner)?.[1])
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : ''
        } else if (type === 'inlineStr') {
          const inlineBody = stripBalancedBlocks(inner, 'rPh')
          if (!tagsBalanced(inlineBody, 't')) continue
          for (const t of inlineBody.matchAll(/<t(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/t>/g)) value += decodeXmlEntities(t[1])
        } else if (type === 'b') {
          const raw = /<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(inner)?.[1]
          value = raw === '1' ? 'TRUE' : (raw === '0' ? 'FALSE' : '')
        } else {
          const raw = /<v(?:\s[^>]*)?>([^<]*)<\/v>/.exec(inner)?.[1]
          if (raw !== undefined) value = decodeXmlEntities(raw)
          else {
            const formula = /<f[^>]*>([^<]*)<\/f>/.exec(inner)?.[1]
            if (formula !== undefined) value = `=${decodeXmlEntities(formula)}`
          }
        }
        const trimmed = value.replace(/\r?\n/g, ' ').trim()
        if (trimmed !== '') cells.push(ref !== '' ? `${ref}:${trimmed}` : trimmed)
      }
      if (cells.length === 0) continue
      rowCount += 1
      const line = `R${rowNum}: ${cells.join(' | ')}`
      lines.push(line)
      used += line.length + 1
      if (used > maxChars + 512) {
        hitCap = true
        break
      }
    }
    if (rowCount === 0) lines.push(sharedStringsSkipped ? '（共享字符串表过大，无法展开单元格）' : '（空工作表）')
    if (hitCap) break
  }
  const text = lines.join('\n')
  const truncated = hitCap || text.length > maxChars
  return {
    text: text.length > maxChars ? safeSlice(text, maxChars) : text,
    truncated,
    size: zip.size,
    pageCount: sheets.length,
  }
}

/** Read a text/HTML/DOCX/PPTX/XLSX artifact through one bounded text view. */
export function readArtifactText(path, maxChars = 4000) {
  const ext = extensionOf(path)
  if (DOCX_EXT.has(ext)) return readDocxText(path, maxChars)
  if (PPTX_EXT.has(ext)) return readPptxText(path, maxChars)
  if (XLSX_EXT.has(ext)) return readXlsxText(path, maxChars)
  return readText(path, maxChars)
}

/**
 * Bounded physical-line window reader. Scans the file in fixed-size chunks
 * instead of loading the whole thing, so line addressing works past the old
 * 200 000-character ceiling. `totalLines` is exact when the scan reached EOF
 * within `maxBytes`, and an explicit lower bound (`totalLinesExact: false`)
 * otherwise — the previous implementation reported the line count of a
 * truncated text as if it were the file's real total.
 */
function readLineWindow(path, { startLine = 1, lineCount = 120, maxBytes = 8 * 1024 * 1024 } = {}) {
  let fd
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    const start = Math.max(1, Math.floor(Number(startLine)))
    const limit = Math.max(1, Math.floor(Number(lineCount)))
    const decoder = new StringDecoder('utf8')
    fd = openSync(path, 'r')
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let position = 0
    let completed = 0
    let carry = ''
    const lines = []
    let hitCap = false
    while (position < stat.size) {
      const budget = maxBytes - position
      if (budget <= 0) { hitCap = true; break }
      const want = Math.min(chunk.length, stat.size - position, budget)
      const read = readSync(fd, chunk, 0, want, position)
      if (read <= 0) break
      position += read
      const parts = (carry + decoder.write(chunk.subarray(0, read))).split('\n')
      carry = parts.pop() ?? ''
      for (const part of parts) {
        completed += 1
        if (completed >= start && lines.length < limit) {
          lines.push(part.endsWith('\r') ? part.slice(0, -1) : part)
        }
      }
    }
    carry += decoder.end()
    if (carry !== '') {
      completed += 1
      if (completed >= start && lines.length < limit) {
        lines.push(carry.endsWith('\r') ? carry.slice(0, -1) : carry)
      }
    }
    return { lines, startLine: start, totalLines: completed, totalLinesExact: !hitCap, hitCap }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* already closed */ }
    }
  }
}

/**
 * Targeted slice reader for `read_artifact`: supports line-range (`lineStart` /
 * `lineEnd`), case-insensitive `query` search (with ±2 context lines), or
 * classic `offset` / `limit` slicing. Bounded to prevent reading giant files.
 */
export function readArtifactSlice(path, { offset = 0, limit = 4000, lineStart, lineEnd, query } = {}) {
  const hasQuery = typeof query === 'string' && query.trim() !== ''
  const hasLines = lineStart !== undefined && lineStart !== null && lineStart !== '' && Number.isFinite(Number(lineStart)) && Number(lineStart) >= 1
  if (hasQuery || hasLines) {
    // Plain text is addressed directly on disk (chunked, so line 100 000 of a
    // 120 000-line file is reachable); OOXML documents only exist as extracted
    // text, so they keep the bounded extraction path.
    if (hasLines && !DOCUMENT_EXT.has(extensionOf(path))) {
      const start = Math.max(1, Math.floor(Number(lineStart)))
      const hasEnd = lineEnd !== undefined && lineEnd !== null && lineEnd !== '' && Number.isFinite(Number(lineEnd)) && Number(lineEnd) >= Number(lineStart)
      const end = hasEnd ? Math.max(start, Math.floor(Number(lineEnd))) : start + 119
      const window = readLineWindow(path, { startLine: start, lineCount: end - start + 1 })
      if (window === undefined) return undefined
      if (window.lines.length === 0) {
        if (window.hitCap) {
          return {
            text: `（第 ${start} 行超出单次行扫描上限（8 MB），请改用 offset/limit 定位）`,
            truncated: true,
            noContent: true,
            mode: 'lines',
            eof: false,
            totalLines: window.totalLines,
            totalLinesExact: false,
          }
        }
        return {
          text: '',
          truncated: false,
          mode: 'lines',
          eof: true,
          totalLines: window.totalLines,
          totalLinesExact: window.totalLinesExact,
        }
      }
      const joined = window.lines.map((line, index) => `${window.startLine + index}: ${line}`).join('\n')
      const reachedEnd = window.totalLinesExact && (window.startLine + window.lines.length - 1) >= window.totalLines
      return {
        text: joined.length > limit ? safeSlice(joined, limit) : joined,
        truncated: !reachedEnd || joined.length > limit,
        mode: 'lines',
        totalLines: window.totalLines,
        totalLinesExact: window.totalLinesExact,
      }
    }
    const full = readArtifactText(path, 200000)
    if (full === undefined) return undefined
    const lines = full.text.split('\n')
    if (hasQuery) {
      const needle = query.trim().toLowerCase()
      const matched = new Set()
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].toLowerCase().includes(needle)) {
          for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j += 1) matched.add(j)
        }
      }
      if (matched.size === 0) {
        return {
          text: `（未找到包含「${query.trim()}」的行；${full.truncated ? '已扫描部分共' : '文件共'} ${lines.length} 行）`,
          truncated: full.truncated,
          noContent: true,
          mode: 'query',
          totalLines: lines.length,
          totalLinesExact: !full.truncated,
        }
      }
      const ordered = [...matched].sort((a, b) => a - b)
      const out = []
      let prev = -2
      for (const idx of ordered) {
        if (idx > prev + 1 && prev >= 0) out.push('…')
        out.push(`${idx + 1}: ${lines[idx]}`)
        prev = idx
      }
      const joined = out.join('\n')
      return {
        text: joined.length > limit ? safeSlice(joined, limit) : joined,
        truncated: full.truncated || joined.length > limit,
        mode: 'query',
      }
    }
    const startIdx = Math.max(0, Math.floor(Number(lineStart)) - 1)
    const hasEnd = lineEnd !== undefined && lineEnd !== null && lineEnd !== '' && Number.isFinite(Number(lineEnd)) && Number(lineEnd) >= Number(lineStart)
    const endIdx = hasEnd
      ? Math.min(lines.length, Math.floor(Number(lineEnd)))
      : Math.min(lines.length, startIdx + 120)
    if (startIdx >= lines.length) {
      return { text: '', truncated: false, mode: 'lines', eof: true, totalLines: lines.length, totalLinesExact: !full.truncated }
    }
    const joined = lines.slice(startIdx, endIdx).map((line, i) => `${startIdx + i + 1}: ${line}`).join('\n')
    return {
      text: joined.length > limit ? safeSlice(joined, limit) : joined,
      truncated: full.truncated || endIdx < lines.length || joined.length > limit,
      mode: 'lines',
      totalLines: lines.length,
      totalLinesExact: !full.truncated,
    }
  }
  const text = readArtifactText(path, offset + limit)
  if (text === undefined) return undefined
  if (text.text === '' && offset === 0) {
    return { text: '（空文件，0 字符）', truncated: false, mode: 'offset', empty: true, eof: false }
  }
  const raw = text.text.slice(offset, offset + limit)
  if (raw === '') return { text: '', truncated: false, mode: 'offset', eof: true }
  return {
    text: raw,
    truncated: offset > 0 || text.truncated || offset + limit < text.text.length,
    mode: 'offset',
  }
}

/**
 * Build the manifest for this round and reconcile it with the previous one.
 *
 * `fresh` means the file's current bytes were observed in this round (written
 * or read back) and its hash is recorded. A file that changed outside the
 * audited turn — or was deleted — becomes `stale`/`missing`, which is the whole
 * point: the ledger is not the file.
 */
export function scanArtifacts({ events, turn, root, previous, anchor, carried, focus, round, workspaceChangedFiles, opts = {} }) {
  const writes = collectWrites(events, turn, root, opts)
  const readbacks = collectReadbacks(events, turn, root, opts)
  const observed = collectObserved(events, turn, root, opts)
  const deletedByTool = collectDeletes(events, turn, root, opts)
  const written = new Set(writes.map(item => pathKey(item.path)))
  const observedByPath = new Map(observed.map(item => [pathKey(item.path), item]))
  // Host-native `dsh-workspace-changes` catches script/redirection/PTC writes
  // that regex scanning of shell commands cannot see. Merge any existing
  // changed files inside the workspace so they are tracked as relevant.
  const wsChanged = new Set()
  for (const file of Array.isArray(workspaceChangedFiles) ? workspaceChangedFiles : []) {
    const raw = typeof file === 'string' ? file : file?.path
    const path = resolveArtifactPath(root, raw)
    if (path === '' || isSecretPath(path) || isIgnoredPath(path, root) || !withinRoot(root, path)) continue
    try {
      if (!statSync(path).isFile()) continue
    } catch { continue }
    const key = pathKey(path)
    wsChanged.add(key)
    if (!observedByPath.has(key)) observedByPath.set(key, { path, seq: turnEnd(events, turn), presented: false, workspaceChanged: true })
  }
  const readSeq = new Map()
  for (const item of readbacks) {
    const key = pathKey(item.path)
    readSeq.set(key, Math.max(readSeq.get(key) ?? -1, item.seq ?? -1))
  }
  const prior = new Map((Array.isArray(previous) ? previous : []).map(item => [pathKey(item.path), item]))
  // Compute successful verification checks over ALL shell commands of this turn
  // before capping the displayed `checks` list to the last 8.
  const allChecks = collectChecks(events, turn, { ...opts, round: round ?? turn, uncapped: true })
  const checks = allChecks.slice(-8)
  // A successful test/build/render command verifies the files the round
  // touched even when the command never names each one. It must run *after*
  // that write: a test that ran before the edit says nothing about the edit.
  const successfulChecks = allChecks.filter(item => item.ok === true && isVerificationCommand(item.command))
  const context = [anchor, focus, ...(Array.isArray(carried) ? carried : [])].filter(Boolean).join('\n').toLowerCase()
  const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const namesPath = (text, path) => {
    if (text === '') return false
    const fullLower = path.toLowerCase()
    if (text.includes(fullLower)) return true
    const base = basename(path).toLowerCase()
    if (base === '') return false
    // Require token/path boundaries around the basename so `t.md` doesn't match `report.md`.
    const pattern = new RegExp(`(?:^|[\\s"'` + '`' + `/\\\\（(【\\[「『“‘，。；：、])${escapeRegex(base)}(?=$|[\\s"'` + '`' + `）)】\\]」』”’，。；：、!?,])`, 'i')
    return pattern.test(text)
  }
  const forceRefresh = opts.forceRefresh === true

  // Allocate monotonically increasing unique `aN` IDs so deleting an earlier
  // artifact never collides with a retained higher ID (e.g. duplicate `a2`).
  // Only count prior entries that belong to this workspace root (entries from
  // a different cwd are ignored below and must not shift IDs in a new workspace).
  const usedIds = new Set()
  let maxIdNum = 0
  for (const item of prior.values()) {
    if (typeof item?.path !== 'string' || item.path === '') continue
    // A path already in the manifest is never re-filtered by the ignore list:
    // entries recorded before a build directory became ignored would otherwise
    // vanish from the audit (and from their own history) silently.
    if (!item.relevant && (isProtectedArtifact(item.path) || !withinRoot(root,item.path))) continue
    if (typeof item?.id === 'string' && item.id !== '') {
      usedIds.add(item.id)
      const match = /^a(\d+)$/.exec(item.id)
      if (match) maxIdNum = Math.max(maxIdNum, Number(match[1]))
    }
  }
  const assignedIds = new Set()
  const allocateId = (preferred) => {
    if (typeof preferred === 'string' && preferred !== '' && !assignedIds.has(preferred)) {
      assignedIds.add(preferred)
      usedIds.add(preferred)
      return preferred
    }
    let nextId
    do {
      maxIdNum += 1
      nextId = `a${maxIdNum}`
    } while (usedIds.has(nextId) || assignedIds.has(nextId))
    usedIds.add(nextId)
    assignedIds.add(nextId)
    return nextId
  }

  const paths = new Set([...prior.keys(), ...written, ...observedByPath.keys()])
  const manifest = []
  const omittedDeletedKeys = new Set()
  for (const key of paths) {
    const old = prior.get(key)
    const path = old?.path
      ?? writes.find(item => pathKey(item.path) === key)?.path
      ?? observedByPath.get(key)?.path
    if (typeof path !== 'string' || path === '') continue
    if (isProtectedArtifact(path)) {
      if(old?.relevant) manifest.push({...old,id:allocateId(old.id),status:'protected',readback:false})
      continue
    }
    if (!withinRoot(root,path)) {
      // Keep the obligation without dereferencing the file outside today's workspace.
      if (old?.relevant) manifest.push({...old,id:allocateId(old.id),status:'outside-workspace',readback:false})
      continue
    }
    // Ignored directories still never start tracking a new file (`node_modules`
    // stays invisible), but a manifest entry that already exists is kept.
    if (old === undefined && isIgnoredPath(path, root)) continue
    if (!withinRoot(root, path)) continue
    const write = writes.find(item => pathKey(item.path) === key)
    const seen = observedByPath.get(key)
    // `previous` lets an untouched file reuse its recorded hash (size+mtime
    // fingerprint) instead of re-reading every tracked byte each round.
    const stat = snapshotFile(path, old)
    // An intentionally deleted temporary/renamed file (via explicit delete/move
    // tool call) may only be forgotten when it was created in *this* round: a
    // relevant artifact from an earlier round that is deleted on purpose must
    // stay visible as `missing` so the gate refuses until a person confirms.
    const createdThisRound = old === undefined
      || (Number.isFinite(Number(round)) && Number(old?.round) === Number(round))
    if (stat === undefined && deletedByTool.has(key) && createdThisRound
      && old?.presented !== true && !namesPath(context, path)) {
      omittedDeletedKeys.add(key)
      continue
    }
    const kind = classifyArtifact(path)
    // Once tracked, an artifact stays relevant: it is part of the accumulated
    // result, and a file going stale after its round is exactly the regression
    // this audit exists to catch. Current focus only adds new relevance.
    const relevant = old?.relevant === true || written.has(key) || wsChanged.has(key) || seen?.presented === true || namesPath(context, path)
    // The last (and penultimate) round refreshes untouched prior relevant
    // text/HTML/OOXML artifacts (never brand-new unread writes from this round).
    const forcedRead = forceRefresh && write === undefined && !wsChanged.has(key)
      && old !== undefined && stat?.hash !== undefined && old.hash === stat.hash
      && relevant && (kind === 'text' || kind === 'html' || kind === 'document')
      && readArtifactText(path, 1) !== undefined
    // A read *before* the write says nothing about the bytes the write left.
    // Without a write, any read this round is a valid read-back.
    const readThis = forcedRead
      || (write === undefined ? readSeq.has(key) : (readSeq.get(key) ?? -1) > write.seq)
    const commandVerified = (write !== undefined || wsChanged.has(key))
      && successfulChecks.some(item => write === undefined || item.seq > write.seq)
    let status
    if (stat === undefined) status = 'missing'
    else if (stat.hash === undefined) status = 'unreadable'
    else if (kind === 'image' || kind === 'binary') status = 'unreadable'
    else if (written.has(key) || wsChanged.has(key)) status = 'fresh'
    else if (old === undefined || old.hash === undefined) status = readThis ? 'fresh' : 'unchecked'
    else if (readThis) status = 'fresh'
    else if (old.hash !== stat.hash) status = 'stale'
    else if (old.status === 'stale' || old.status === 'unchecked') status = old.status
    else status = 'fresh'
    const readback = (status === 'stale' || status === 'missing' || status === 'unchecked')
      ? false
      : (readThis || commandVerified || (write === undefined && !wsChanged.has(key) && old?.readback === true))
    manifest.push({
      id: allocateId(old?.id),
      path,
      kind,
      round: (write?.seq !== undefined || wsChanged.has(key)) ? (round ?? turn) : (old?.round ?? round ?? turn),
      hash: stat?.hash,
      size: stat?.size,
      mtimeMs: stat?.mtimeMs,
      checkKind: readThis ? 'read' : ((write !== undefined || wsChanged.has(key)) ? (commandVerified ? 'command' : 'write') : (old?.checkKind ?? 'none')),
      readback,
      presented: old?.presented === true || seen?.presented === true,
      status,
      relevant,
      ...(old?.archived === true && relevant !== true ? { archived: true } : {}),
    })
  }

  manifest.sort((a, b) => (a.relevant === b.relevant ? a.path.localeCompare(b.path) : a.relevant ? -1 : 1))
  const effectiveWrites = writes.filter(item => !omittedDeletedKeys.has(pathKey(item.path)))
  const capped = capManifest(manifest, opts.maxArtifacts ?? 24, written)
  return { manifest: capped.manifest, writes: effectiveWrites, checks, archivedCount: capped.archivedCount }
}

/**
 * Apply `maxArtifacts` to a manifest without ever dropping a *relevant* entry.
 *
 * The cap used to delete rows from the end, which silently removed the 25th
 * deliverable of a 30-page site and then passed a gate that only audits entries
 * it can see. Now every relevant entry is kept (the goal is responsible for
 * them, so the gate must be able to demand them); only non-relevant rows are
 * trimmed to the budget. Trimmed rows are kept as `archived: true` rows —
 * path/hash intact — so the next round can still report them stale instead of
 * losing the file from history entirely. `max` therefore bounds the *visible*
 * list, not the manifest length.
 */
function capManifest(manifest, max, priorityPaths) {
  if (manifest.length <= max) return { manifest, archivedCount: 0 }
  const limit = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.max(1, Math.floor(Number(max))) : 24
  const priority = (item) => priorityPaths?.has(pathKey(item.path)) === true
  const relevant = manifest.filter(item => item.relevant === true)
  const rest = manifest.filter(item => item.relevant !== true)
  const budget = Math.max(0, limit - relevant.length)
  const ordered = [...rest.filter(priority), ...rest.filter(item => !priority(item))]
  const kept = [...relevant, ...ordered.slice(0, budget)]
  const trimmed = ordered.slice(budget)
  // Keep the archive bounded too: one cap-sized batch is enough history for the
  // next round's stale check, and the sidecar stays a file a person can open.
  const archived = trimmed.slice(0, limit).map(item => ({ ...item, archived: true }))
  // Preserve an entry's existing `aN` id instead of re-numbering by position:
  // an artifactRef the round already used must keep pointing at the same row
  // even when a new write or a trimmed row shifts the list.
  const used = new Set()
  let nextId = 0
  const all = [...kept, ...archived].map(item => {
    const current = typeof item.id === 'string' && /^a\d+$/.test(item.id) && !used.has(item.id)
      ? item.id
      : undefined
    if (current !== undefined) {
      used.add(current)
      return item
    }
    let assigned
    do {
      nextId += 1
      assigned = `a${nextId}`
    } while (used.has(assigned))
    used.add(assigned)
    return { ...item, id: assigned }
  })
  return { manifest: all, archivedCount: archived.length }
}

/** One compact line plus, for fresh relevant text/HTML/OOXML docs, a bounded excerpt. */
export function artifactSection(manifest, {
  maxChars = 8000,
  maxArtifacts = 24,
  visionCapable = false,
  officeRenderCapable = false,
  includeExcerpts = true,
} = {}) {
  // Relevant files lead: the section may have to drop rows, and a row the gate
  // will demand a reference to must not be the one that got dropped.
  const sorted = (Array.isArray(manifest) ? manifest : [])
    .filter(item => item?.archived !== true || item.relevant === true)
    .slice()
    .sort((a, b) => (b.relevant === true ? 1 : 0) - (a.relevant === true ? 1 : 0))
  // Never drop a relevant row to honour the display cap: the pass gate will
  // still demand a read/reference for it, and a verifier that cannot see the
  // row cannot satisfy that demand. Only non-relevant rows are bounded.
  const relevantRows = sorted.filter(item => item.relevant === true)
  const otherBudget = Math.max(0, maxArtifacts - relevantRows.length)
  const list = [...relevantRows, ...sorted.filter(item => item.relevant !== true).slice(0, otherBudget)]
  if (list.length === 0) return ''
  const headerHint = officeRenderCapable
    ? '当前磁盘上的状态，不是上一轮的口头结论；支持 read_artifact 读取文本/文档及视觉查验图片与 PDF/Office 页面'
    : (visionCapable
      ? '当前磁盘上的状态，不是上一轮的口头结论；支持 read_artifact 读取文本/文档及视觉查验图片'
      : '当前磁盘上的状态，不是上一轮的口头结论；stale/missing/unreadable/unchecked 不能算完成')
  const headerLine = `【产物现状】（${headerHint}）`
  // Two-pass layout: reserve 1-line metadata headers for all artifacts first so
  // greedy excerpts on early items never evict later relevant artifact entries.
  const rows = []
  let metaTotal = headerLine.length + 1
  for (const item of list) {
    const officeExt = officeRenderExtension(item.path)
    let hint = ''
    if (item.kind === 'image' && visionCapable) {
      hint = ', 可用 read_artifact 视觉查验'
    } else if (item.kind === 'binary' && officeExt !== undefined && officeRenderCapable) {
      hint = ', 可用 read_artifact 视觉渲染查验'
    } else if (item.kind === 'document' && officeExt !== undefined) {
      hint = officeRenderCapable
        ? ', 支持 read_artifact 视觉渲染与文本提取'
        : (PPTX_EXT.has(extensionOf(item.path)) ? ', 仅文本提取（无视觉排版通道）' : '')
    }
    const head = `- ${item.id} ${item.kind} [${item.status}] ${item.path}`
    const meta = `(hash ${String(item.hash ?? 'none')}${item.size !== undefined ? `, ${item.size}B` : ''}, 第 ${item.round} 轮${item.readback ? ', 已回读' : ', 未回读'}${hint})`
    const line = `${head} ${meta}`
    if (metaTotal + line.length + 1 > maxChars) {
      if (item.relevant !== true) break
      // A relevant row is mandatory evidence even when its full metadata line
      // no longer fits: fall back to the compact form instead of dropping it.
      const compact = `${head} (hash ${String(item.hash ?? 'none')})`
      rows.push({ item, line: compact })
      metaTotal += compact.length + 1
      continue
    }
    rows.push({ item, line })
    metaTotal += line.length + 1
  }
  const lines = [headerLine]
  let remaining = Math.max(0, maxChars - metaTotal)
  const excerptEligible = rows.filter(({ item }) => item.relevant && item.status === 'fresh' && (item.kind === 'text' || item.kind === 'html' || item.kind === 'document'))
  let eligibleLeft = excerptEligible.length
  for (const { item, line } of rows) {
    lines.push(line)
    if (includeExcerpts && item.relevant && item.status === 'fresh' && (item.kind === 'text' || item.kind === 'html' || item.kind === 'document') && remaining > 80) {
      const share = Math.min(1200, Math.max(200, Math.floor(remaining / Math.max(1, eligibleLeft))))
      eligibleLeft -= 1
      // Second secret check right before the bytes are read: the manifest was
      // filtered when it was built, but a sidecar can be old, hand-edited, or
      // written by a version whose detector was narrower. A hit reports the row
      // and never reads the file.
      if (isProtectedArtifact(item.path)) continue
      const excerpt = readArtifactText(item.path, Math.min(share, remaining - 40))
      if (excerpt !== undefined && excerpt.text.trim() !== '') {
        const body = redactModelText(excerpt.truncated ? `${excerpt.text}\n…[截断]` : excerpt.text)
        const block = `  ${body.split('\n').slice(0, 24).join('\n  ')}`
        if (block.length + 1 <= remaining) {
          lines.push(block)
          remaining -= block.length + 1
        }
      }
    }
  }
  return lines.join('\n')
}

/**
 * The Host-side pass gate. A model cannot talk its way past this: a write with
 * no read-back, a changed file, a deleted file, or a missing `artifactRefs`
 * entry turns `passed` into `false` before the goal is completed.
 */
export function gateVerdict(verdict, {
  manifest,
  writes,
  verifierReads,
  visionCapable = false,
  officeRenderCapable = false,
  verifierVisualReads = undefined,
  renderFailedIds = undefined,
  humanConfirmedIds = undefined,
}) {
  if (verdict.passed !== true) return verdict
  const problems = []
  const list = Array.isArray(manifest) ? manifest : []
  const byPath = new Map(list.map(item => [pathKey(item.path), item]))
  const readIds = verifierReads instanceof Set
    ? verifierReads
    : new Set(Array.isArray(verifierReads) ? verifierReads : [])
  const visualReadIds = verifierVisualReads instanceof Set
    ? verifierVisualReads
    : (Array.isArray(verifierVisualReads) ? new Set(verifierVisualReads) : undefined)
  const failedRenderSet = renderFailedIds instanceof Set
    ? renderFailedIds
    : new Set(Array.isArray(renderFailedIds) ? renderFailedIds : [])
  const confirmedVisualSet = humanConfirmedIds instanceof Set
    ? humanConfirmedIds
    : new Set(Array.isArray(humanConfirmedIds) ? humanConfirmedIds : [])
  // One re-hash per path, shared by the relevance sweep and the reference check.
  const liveCache = new Map()
  const liveOf = (path) => {
    const key = String(path)
    if (!liveCache.has(key)) liveCache.set(key, isProtectedArtifact(path) ? undefined : snapshotFile(path))
    return liveCache.get(key)
  }
  /**
   * Every gate refusal carries a class, not just prose. The caller can then
   * tell "the goal is not done" (never this gate's business) from "the goal is
   * done but this snapshot cannot prove it yet" (one closure, no new round).
   */
  const add = (code, message, extra = {}) => {
    problems.push({ code, message, ...extra })
  }
  // Only a raster image is "visual". A binary that no renderer can turn into a
  // page (a `.zip`, a `.jar`) is not something a human can look at either, so it
  // must be an ARTIFACT_UNREADABLE evidence gap instead of joining the visual
  // review channel — otherwise "there is no way to check this" reads as "a
  // person can sign it off".
  const isVisual = item => item !== undefined && item.kind === 'image'
  const isRenderableBinary = item => item !== undefined && item.kind === 'binary' && officeRenderExtension(item.path) !== undefined
  // The visual review channel is images plus binaries a host can render to
  // pages (PDF/Office). A plain binary has no page to look at, so it does not
  // belong here and falls through to ARTIFACT_UNREADABLE.
  const isVisualChannel = item => isVisual(item) || isRenderableBinary(item)
  const isVisionVerifiedVisual = item => item !== undefined && (
    (item.kind === 'image' && visionCapable === true && readIds.has(item.id))
    || (isRenderableBinary(item) && officeRenderCapable === true && readIds.has(item.id))
  )
  // A renderable Office/PDF binary stays eligible: a person can view rendered
  // pages, so an explicit confirmation still means something for it.
  const isHumanConfirmedVisual = item => item !== undefined
    && (isVisual(item) || isRenderableBinary(item))
    && confirmedVisualSet.has(item.id)
  const visualGapMessage = (item) => {
    const name = basename(item.path)
    if (item.kind === 'image') {
      if (visionCapable && failedRenderSet.has(item.id)) {
        return `${name} 是图片，但格式或大小不受当前视觉通道支持（unreadable）`
      }
      return `${name} 是图片，但当前验证器模型不支持图像输入（unreadable）`
    }
    const officeExt = officeRenderExtension(item.path)
    if (officeExt !== undefined) {
      if (!visionCapable) {
        return `${name} 是可渲染文档（.${officeExt}），但当前验证器模型不支持图像输入（unreadable）`
      }
      if (!officeRenderCapable) {
        return `${name} 是可渲染文档（.${officeExt}），但当前宿主未提供 Office/PDF 渲染服务（unreadable）`
      }
      return `${name} 渲染失败，当前无法完成视觉核验（unreadable）`
    }
    return `${name} 是二进制文件，当前没有可核验通道（unreadable）`
  }
  for (const write of Array.isArray(writes) ? writes : []) {
    const item = byPath.get(pathKey(write.path))
    if (item === undefined) {
      add('WRITE_NOT_TRACKED', `写入 ${basename(write.path)} 没有被纳入产物清单，无法核验`, { artifactPath: write.path })
    } else if (item.readback !== true && !readIds.has(item.id) && !isHumanConfirmedVisual(item)) {
      add('WRITE_NO_READBACK', `写入 ${basename(write.path)} 后没有回读或验证结果`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    }
  }
  for (const item of list.filter(entry => entry.relevant)) {
    // The scan happened before the model answered. Re-hash at the gate so a
    // file changed in that window cannot be signed off on the older bytes.
    if (item.status === 'outside-workspace' || item.status === 'protected') {
      add('EVIDENCE_SCOPE_UNAVAILABLE', '登记产物位于另一工作目录，未读取；返回原目录或明确调整范围', {artifactId:item.id,kind:item.kind,repair:'executor-evidence'})
      continue
    }
    const live = liveOf(item.path)
    if (live === undefined || item.status === 'missing') {
      add('ARTIFACT_MISSING', `${basename(item.path)} 已不存在（missing）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    } else if (live.hash === undefined || (item.status === 'unreadable' && !isVisionVerifiedVisual(item) && !isHumanConfirmedVisual(item))) {
      if (item.kind === 'image' && visionCapable === true && live.hash !== undefined && !failedRenderSet.has(item.id)) {
        // Vision-capable route can inspect this image directly via read_artifact.
        add('VERIFIER_NOT_READ', `图片产物 ${item.id}（${basename(item.path)}）尚未由视觉验证器读取`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      } else if (isRenderableBinary(item) && officeRenderCapable === true && live.hash !== undefined && !failedRenderSet.has(item.id)) {
        // Vision + officeKit route can render PDF / legacy Office pages directly.
        add('VERIFIER_NOT_READ', `文档产物 ${item.id}（${basename(item.path)}）尚未由视觉验证器渲染查验`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      } else if (isVisualChannel(item)) {
        add('ARTIFACT_UNREADABLE_VISUAL', visualGapMessage(item), { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      } else {
        add('ARTIFACT_UNREADABLE', `${basename(item.path)} 无法核验（unreadable）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      }
    } else if (item.status === 'stale' || (item.hash !== undefined && item.hash !== live.hash)) {
      add('ARTIFACT_STALE', `${basename(item.path)} 的内容已变化（stale），必须重新回读`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    } else if (item.status === 'unchecked') {
      // An old entry with no hash is proved by the verifier reading it now:
      // `readIds` is the Host's record that the current bytes were opened.
      if (!readIds.has(item.id)) {
        add('ARTIFACT_UNCHECKED', `${basename(item.path)} 尚未回读（unchecked）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      }
    } else if (item.readback !== true && !readIds.has(item.id) && !isHumanConfirmedVisual(item)) {
      add('ARTIFACT_NO_READBACK', `${basename(item.path)} 还没有回读或验证结果`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    }
  }
  const refs = Array.isArray(verdict.artifactRefs) ? verdict.artifactRefs : []
  const relevant = list.filter(entry => entry.relevant)
  if (verifierReads !== undefined) {
    for (const item of relevant) {
      if (item.status === 'missing') continue
      if (item.kind === 'text' || item.kind === 'html' || item.kind === 'document') {
        if (!readIds.has(item.id)) {
          add('VERIFIER_NOT_READ', `产物 ${item.id}（${basename(item.path)}）尚未由验证器读取正文`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
        } else if (officeRenderCapable === true
          && PPTX_EXT.has(extensionOf(item.path))
          && visualReadIds !== undefined
          && !visualReadIds.has(item.id)
          && !failedRenderSet.has(item.id)) {
          add('VERIFIER_NOT_READ', `演示文稿 ${item.id}（${basename(item.path)}）尚未由视觉验证器渲染查看幻灯片排版`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
        }
      }
    }
  }
  if (relevant.length > 0) {
    if (refs.length === 0) add('REFS_MISSING', '判决没有 artifactRefs，未能标注本轮核验过的产物')
    let citedRelevant = false
    for (const ref of refs) {
      const item = list.find(entry => entry.id === ref.id)
      if (item === undefined) {
        add('REF_UNKNOWN', `artifactRefs 引用了不存在的产物 ${ref.id}`, { artifactId: ref.id })
      } else if (item.status === 'outside-workspace' || item.status === 'protected') {
        add('REF_OUTSIDE_SCOPE','所引用的版本不在当前可核验范围',{artifactId:item.id,repair:'executor-evidence'})
      } else {
        const live = liveOf(item.path)
        if (live === undefined) {
          add('REF_MISSING', `${item.id} 已不存在（missing）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
        } else if (live.hash === undefined) {
          if (isVisualChannel(item)) {
            add('REF_UNREADABLE_VISUAL', visualGapMessage(item), { artifactId: item.id, artifactPath: item.path, kind: item.kind })
          } else {
            add('REF_UNREADABLE', `${item.id} 无法核验（unreadable）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
          }
        } else if (!hashMatches(ref.hash, live.hash) || (item.hash !== undefined && item.hash !== live.hash)) {
          add('REF_HASH_MISMATCH', `${item.id} 的哈希与当前文件不一致`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
        } else if (item.status !== 'fresh' && !readIds.has(item.id) && !isHumanConfirmedVisual(item)) {
          if (item.status === 'unchecked'
            || (item.kind === 'image' && visionCapable === true && !failedRenderSet.has(item.id))
            || (isRenderableBinary(item) && officeRenderCapable === true && !failedRenderSet.has(item.id))) {
            // `unchecked` and vision-readable artifacts are already tracked as
            // repairable gaps (`ARTIFACT_UNCHECKED` / `VERIFIER_NOT_READ`);
            // citing their live hash must not downgrade `repairable` to false.
            if (item.relevant) citedRelevant = true
          } else {
            add('REF_NOT_FRESH', `${item.id} 当前状态是 ${item.status}，不能据此通过`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
          }
        } else if (item.relevant) citedRelevant = true
      }
    }
    // A ref to an unrelated file is a signature on the wrong page. At least one
    // cited artifact has to be one of the files this goal is actually about.
    if (refs.length > 0 && !citedRelevant) add('REF_NOT_RELEVANT', 'artifactRefs 没有引用任何与本目标相关的产物')
  }
  if (problems.length === 0) {
    return {
      ...verdict,
      gate: {
        ok: true,
        failureClass: 'NONE',
        blocking: false,
        repairable: false,
        allowPass: true,
        outcomeMet: true,
        problems: [],
        affectedArtifacts: [],
      },
    }
  }
  const detail = problems.map(item => item.message).slice(0, 6).join('；')
  const reason = String(verdict.reason ?? '')
  // A picture the Host cannot see is a human question even when the same
  // verdict also forgot its artifactRefs: one unreadable visual is enough to
  // stop the pass, and no amount of re-reading text can answer it.
  const hasVisual = problems.some(item => item.code === 'ARTIFACT_UNREADABLE_VISUAL' || item.code === 'REF_UNREADABLE_VISUAL')
  // A write that was never registered cannot be repaired by reading it; every
  // other write problem is a proof gap that one closure read can close.
  const processOnly = problems.every(item => item.code === 'WRITE_NOT_TRACKED')
  const failureClass = hasVisual
    ? 'UNREADABLE_VISUAL'
    : (processOnly ? 'PROCESS_GAP' : 'EVIDENCE_GAP')
  const repairable = !hasVisual && !processOnly && problems.every(item => (
    item.code === 'VERIFIER_NOT_READ'
    || item.code === 'REFS_MISSING'
    || item.code === 'REF_UNKNOWN'
    || item.code === 'REF_NOT_RELEVANT'
    || item.code === 'ARTIFACT_UNCHECKED'
    || item.code === 'ARTIFACT_NO_READBACK'
    || item.code === 'WRITE_NO_READBACK'
  ))
  const affectedArtifacts = [...new Set(problems.map(item => item.artifactId).filter(Boolean))]
  return {
    ...verdict,
    passed: false,
    gate: {
      ok: false,
      failureClass,
      blocking: true,
      repairable,
      allowPass: false,
      outcomeMet: true,
      review: hasVisual,
      problems,
      affectedArtifacts,
    },
    reason: `${reason}${reason === '' ? '' : ' '}（产物检查：${detail}）`.trim(),
  }
}

/** Exact 16-char hash, or at least eight hex digits of it as shown to a model. */
function hashMatches(reference, current) {
  const value = String(reference ?? '').trim().toLowerCase()
  const actual = String(current ?? '').toLowerCase()
  return value.length >= 8 && actual.startsWith(value)
}

/**
 * Find named deliverables already on disk without a workspace crawl. A model-created contract
 * cannot authorize a file by itself: its exact path must also be present in the user's anchor.
 * Does not mark content as read. Unknown/ambiguous names use the executor's normal present step.
 */
export function registerContractArtifacts({contract,manifest=[],root,anchor=''}) {
  const used=new Set(manifest.map(x=>x.id)); let next=1
  const norm=s=>String(s??'').replace(/\\/g,'/')
  const text=norm(anchor)
  for (const r of (contract?.requirements ?? [])) {
    const raw=r?.evidencePolicy?.artifact
    if (typeof raw!=='string' || !raw.trim() || raw.length>1200 || /[?*\n\r\0]/.test(raw) || /^a\d+$/.test(raw)) continue
    const name=norm(raw.trim())
    let matched=false
    for(let at=text.indexOf(name);at!==-1;at=text.indexOf(name,at+Math.max(1,name.length))) {
      const before=text[at-1]||'', after=text[at+name.length]||''
      if(!/[\w./\\:-]/.test(before) && !/[\w/\\-]/.test(after)) {matched=true;break}
    }
    if(!matched) continue
    const path=resolve(root,raw.trim())
    if(!withinRoot(root,path) || isProtectedArtifact(path) || isIgnoredPath(path,root)) continue
    const old=manifest.find(i=>pathKey(i.path)===pathKey(path))
    if(old){old.relevant=true;continue}
    const s=snapshotFile(path)
    if(!s?.hash) continue
    while(used.has('a'+next)) next++
    const id='a'+next++; used.add(id)
    const kind=classifyArtifact(path)
    manifest.push({id,path,kind,relevant:true,status:kind==='image'||kind==='binary'?'unreadable':'unchecked',
      hash:s.hash,size:s.size,mtimeMs:s.mtimeMs,readback:false,checkKind:'contract-target'})
  }
  return manifest
}

/** Directory that owns per-session manifests. */
function artifactHome() {
  return process.env.DSH_GOAL_ITERATION_HOME || join(homedir(), '.dsh')
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
let tempNonce = 0

function manifestPath(sessionId) {
  let safe = String(sessionId ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80)
  if (safe === '' || WINDOWS_RESERVED_NAME.test(safe)) safe = `session_${safe || 'default'}`
  return join(artifactHome(), 'goal-iteration-artifacts', `${safe}.json`)
}

/**
 * Load a manifest, falling back to the `.bak` copy `saveManifest` rotates in
 * before each write. A torn or hand-broken main file used to read as "empty
 * history": the next scan then saw `previous = []`, rebuilt a one-round
 * manifest, and permanently overwrote everything the file had recorded.
 */
export function loadManifest(sessionId, goalId = '') {
  const target = manifestPath(sessionId)
  for (const candidate of [target, `${target}.bak`]) {
    let value
    try {
      value = JSON.parse(readFileSync(candidate, 'utf8'))
    } catch {
      // Missing or unparseable: the next candidate may be the last good copy.
      continue
    }
    // A sidecar outlives one goal. Without this check, a new goal in the same
    // session inherits the previous goal's relevant files and is asked to cite
    // them; a missing/old goal id is not evidence for the current goal. A
    // parseable file for another goal is not corruption, so it stops the
    // fallback here instead of borrowing the backup's entries.
    if (typeof goalId === 'string' && goalId !== '' && value?.goalId !== goalId) return []
    return Array.isArray(value?.artifacts) ? value.artifacts : []
  }
  return []
}

/**
 * Keep the previous manifest beside the new one. Renaming is atomic and moves
 * the old bytes, so a successful save pays no copy; a transient Windows
 * EPERM/EACCES/EBUSY falls back to a plain copy.
 */
function rotateManifestBackup(target) {
  if (!existsSync(target)) return
  // Never replace a good backup with a corrupt current file: a failed load
  // falls back to `.bak`, and the very next save would otherwise rotate that
  // corrupt main over the only recoverable copy.
  try {
    JSON.parse(readFileSync(target, 'utf8'))
  } catch {
    return
  }
  const backup = `${target}.bak`
  try {
    renameSync(target, backup)
    return
  } catch { /* fall through to the copy path */ }
  try {
    writeFileSync(backup, readFileSync(target))
  } catch { /* no backup this round: the main write below still runs */ }
}

/**
 * Rows a sidecar keeps when it has to shrink, so the file stays one a person
 * can open. Bound is on *non-relevant* rows only: an artifact the gate may
 * demand next round must survive the round trip, or a 70-page site would
 * silently forget pages 65+ and the next scan's `previous` would be short.
 */
const SIDECAR_MAX_ARTIFACTS = 64

/** Split a manifest into "must keep" (relevant) and "budget" (the rest). */
function sidecarSlice(artifacts) {
  const list = Array.isArray(artifacts) ? artifacts : []
  if (list.length <= SIDECAR_MAX_ARTIFACTS) return { stored: list, trimmed: 0 }
  const relevant = list.filter(item => item?.relevant === true)
  const others = list.filter(item => item?.relevant !== true)
  const budget = Math.max(0, SIDECAR_MAX_ARTIFACTS - relevant.length)
  const stored = [...relevant, ...others.slice(0, budget)]
  return { stored, trimmed: list.length - stored.length }
}

/** Atomically save a manifest, capped so the sidecar stays a file a person can open. */
export function saveManifest(sessionId, artifacts, goalId = '') {
  let temp = ''
  try {
    const dir = join(artifactHome(), 'goal-iteration-artifacts')
    mkdirSync(dir, { recursive: true })
    const target = manifestPath(sessionId)
    const { stored, trimmed } = sidecarSlice(artifacts)
    const payload = JSON.stringify({
      version: 1,
      goalId: String(goalId ?? ''),
      artifacts: stored,
      // Explicit counts: a reader can tell "this sidecar was trimmed" from
      // "there were only this many artifacts", and how many rows are archived.
      relevantArtifacts: stored.filter(item => item?.relevant === true).length,
      archivedArtifacts: stored.filter(item => item?.archived === true).length,
      trimmedArtifacts: trimmed,
    }, null, 2)
    tempNonce = (tempNonce + 1) % 1000000
    temp = `${target}.${process.pid}.${tempNonce}.tmp`
    writeFileSync(temp, payload, 'utf8')
    // The new bytes are already safe on disk; only then may the previous file be
    // moved aside. A crash between the two leaves the `.bak` recoverable.
    rotateManifestBackup(target)
    try {
      renameSync(temp, target)
    } catch (renameErr) {
      // On Windows, AV/indexer or concurrent readers can trigger transient
      // EPERM/EACCES/EBUSY on atomic rename over an existing file.
      if (renameErr?.code === 'EPERM' || renameErr?.code === 'EACCES' || renameErr?.code === 'EBUSY') {
        writeFileSync(target, payload, 'utf8')
        try { unlinkSync(temp) } catch { /* ignore */ }
      } else {
        throw renameErr
      }
    }
    temp = ''
  } catch {
    // The audit must not fail because the sidecar is unwritable, and a failed
    // write must not leave a `.tmp` next to the real manifest.
    if (temp !== '') {
      try { unlinkSync(temp) } catch { /* nothing left to clean */ }
    }
  }
}
