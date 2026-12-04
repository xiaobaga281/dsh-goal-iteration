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
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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
const BINARY_EXT = new Set([
  ...IMAGE_EXT,
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar', '.exe', '.dll', '.so', '.dylib', '.bin',
  '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.mp4', '.mov', '.avi', '.webm', '.wav', '.flac',
  '.xlsx', '.xls', '.doc', '.pptx', '.ppt', '.sqlite', '.db', '.class', '.jar', '.node',
])
const SECRET_NAME = /(^\.env(\.|$)|(^|\.)env$|(^|[._-])(secret|credential|tokens?|passw(?:or)?d|api[._-]?key)([._-]|$)|id_rsa|id_ed25519|\.pem$|\.key$|\.p12$|\.pfx$|\.keystore$|\.npmrc$|\.git-credentials$)/i
const IGNORED_SEGMENT = new Set(['node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'coverage', '.next', '.nuxt', '.cache', '__pycache__'])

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

/**
 * A command that names its output path in the command itself. Shell writes are
 * opaque when the script hides the path, but the common PowerShell writers do
 * name it; those files are observation candidates even when stdout says only
 * "written". They still need a read-back before they can support a verdict.
 */
function isWriteCommand(command) {
  const text = String(command ?? '').toLowerCase()
  const at = '(?:^|&&|\\|\\||;|\\n)'
  const writers = new RegExp(`${at}\\s*(?:set-content|add-content|out-file|new-item|copy-item|move-item|rename-item|tee|touch|mkdir|md|ni|sc|ac|cp|mv|ren)\\b`)
  return writers.test(text)
}

/** A command that intentionally deletes or renames a file. */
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
  for (const event of events) {
    if (event.seq <= start) continue
    if (end >= 0 && event.seq > end) break
    if (event.type === 'tool/result') {
      const id = event.data?.message?.toolCallId ?? event.data?.message?.callId ?? event.data?.callId
      if (typeof id === 'string') results.set(id, event.data?.message)
    } else if (event.type === 'tool/ptc-dispatch-end') {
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
  const at = '(?:^|&&|\\|\\||;)'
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

/** Artifact category used by the manifest and the UI-free diagnostics. */
function classifyArtifact(path) {
  const ext = extensionOf(path)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (HTML_EXT.has(ext)) return 'html'
  if (DOCX_EXT.has(ext)) return 'document'
  if (BINARY_EXT.has(ext)) return 'binary'
  return 'text'
}

/** Whether a path names a secret that must never be read into a model. */
export function isSecretPath(path) {
  return SECRET_NAME.test(basename(String(path ?? '')))
}

/** Whether a path lives in a directory the scanner never walks. */
export function isIgnoredPath(path, root) {
  const value = root === undefined ? String(path ?? '') : relative(resolve(root), resolve(path))
  const parts = value.split(/[\\/]+/)
  return parts.some(part => IGNORED_SEGMENT.has(part.toLowerCase()))
}

/** Whether a path is inside `root`; case-insensitive on Windows. */
export function withinRoot(root, path) {
  const resolvedRoot = resolve(root)
  let resolvedPath = resolve(path)
  // An existing symlink is resolved so a link cannot escape the workspace.
  try {
    if (existsSync(resolvedPath)) resolvedPath = realpathSync(resolvedPath)
  } catch { /* keep the lexical path */ }
  let realRoot = resolvedRoot
  try { realRoot = realpathSync(resolvedRoot) } catch { /* root may not exist yet */ }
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
function pathsOfCall(name, args) {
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
  // A ordinary `write` may also carry a `content` string; scanning that for
  // patch headers would invent files the tool never touched.
  const patchParts = name === 'apply_patch'
    ? [value.patch, value.input, value.diff, value.content]
    : [value.patch, value.diff]
  const patch = patchParts.filter(item => typeof item === 'string').join('\n')
  for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm)) {
    out.push(match[1].trim())
  }
  for (const match of patch.matchAll(/^\*\*\* Move to:\s*(.+)$/gm)) {
    out.push(match[1].trim())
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
  const out = []
  for (const call of calls) {
    if (!writeTools.has(call.name)) continue
    if (isStrReplaceView(call.name, call.arguments)) continue
    for (const raw of pathsOfCall(call.name, call.arguments)) {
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
export function collectDeletes(events, turn, root, opts = {}) {
  const shellTools = new Set((opts.shellTools ?? DEFAULT_SHELL_TOOLS).map(item => item.toLowerCase()))
  const calls = turnCalls(events, turn)
  if (calls.length === 0) return new Set()
  const results = turnResults(events, turn)
  const deleted = new Set()
  for (const call of calls) {
    const message = results.get(call.callId)
    if (message !== undefined && message.isError === true) continue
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
    } else if (shellTools.has(call.name) && message !== undefined && message !== null) {
      const command = commandOf(call.arguments)
      if (!isDeleteCommand(command)) continue
      for (const raw of pathsInCommand(command)) {
        const path = resolveArtifactPath(root, raw)
        if (path !== '') deleted.add(pathKey(path))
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
function pathsInCommand(command) {
  const raw = String(command ?? '')
  const out = []
  // Quoted arguments first: a workspace path may contain spaces, and the
  // unquoted patterns below stop at the first space.
  for (const match of raw.matchAll(/["']([^"']+)["']/g)) out.push(match[1])
  const patterns = [
    /(?<!\w)[A-Za-z]:[\\/][^\s"'`<>|，。；、）】()（）]+/g,
    /(?<![\w:/])\/(?:[^\s"'`<>|，。；、）】()（）]+\/)*[^\s"'`<>|，。；、）】()（）]+/g,
    /(?<![\w:/])\.{0,2}[A-Za-z0-9_.-]+[\\/][^\s"'`<>|，。；、）】()（）]+/g,
    /(?<![\w:/])\.{1,2}[\\/][^\s"'`<>|，。；、）】()（）]+/g,
    // A bare relative filename has no separator, so the patterns above miss
    // `Set-Content -Path b1.txt`. Only extensions we can recognize as files
    // are taken; a flag or a value like `budget-one` never matches.
    /(?<![\w:/.-])[A-Za-z0-9_.-]+\.(?:txt|md|markdown|json|jsonl|csv|tsv|html?|css|js|mjs|cjs|ts|tsx|jsx|py|ps1|sh|ya?ml|toml|ini|log|xml|sql|docx|xlsx|pptx|pdf|png|jpe?g|webp|gif|svg)(?=$|[\s"'`;,)\]])/gi,
  ]
  for (const pattern of patterns) {
    for (const match of raw.matchAll(pattern)) out.push(match[0].replace(/[.,;:]+$/, ''))
  }
  return [...new Set(out)]
}

/**
 * Read-backs of one turn: explicit read-tool calls, and shell commands that
 * actually read or verify a path. A write is not its own read-back, and a
 * command that merely prints a filename does not prove the file was read.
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
    if (message !== undefined && message.isError === true) continue
    if (readTools.has(call.name) || isStrReplaceView(call.name, call.arguments)) {
      for (const raw of pathsOfCall(call.name, call.arguments)) {
        const path = resolveArtifactPath(root, raw)
        if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'read' })
      }
    } else if (shellTools.has(call.name)) {
      // A command with no result did not finish; it cannot certify a file.
      if (message === undefined || message === null) continue
      const command = commandOf(call.arguments)
      if (!isReadCommand(command)) continue
      const named = [...pathsOfCall(call.name, call.arguments), ...pathsInCommand(command)]
      for (const raw of named) {
        const path = resolveArtifactPath(root, raw)
        if (path !== '') out.push({ path, tool: call.name, seq: call.seq, kind: 'command', command })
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
    if (isSecretPath(path) || isIgnoredPath(path, root) || !withinRoot(root, path)) return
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
    if (message === undefined || message === null) continue
    if (message.isError === true) continue
    const raw = []
    if (presentTools.has(call.name)) raw.push(...pathsOfCall(call.name, call.arguments))
    if (shellTools.has(call.name)) {
      raw.push(...pathsOfCall(call.name, call.arguments))
      raw.push(...pathsInCommand(textOfMessage(message)))
      // A writer that prints only "written" still named its target in the
      // command. Treat that path as observed, not as a write: the pass gate
      // must still see a read-back before it can certify the file.
      const command = commandOf(call.arguments)
      if (isWriteCommand(command)) raw.push(...pathsInCommand(command))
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
    const exitCode = typeof message.exitCode === 'number' ? message.exitCode : undefined
    const ok = message.isError !== true && (exitCode === undefined || exitCode === 0)
    const rawOutput = textOfMessage(message)
    const trimmed = rawOutput.trim()
    const outputTail = trimmed === ''
      ? ''
      : (trimmed.length > 320 ? `…${trimmed.slice(-320)}` : trimmed).replace(/\r\n/g, '\n')
    out.push({
      command: command.slice(0, 500),
      ok,
      exitCode,
      outputHash: shortHash(rawOutput),
      ...(outputTail !== '' ? { outputTail } : {}),
      round: opts.round ?? turn,
      seq: call.seq,
    })
  }
  return out.slice(-8)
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

/** Stat one file: hash and byte size. */
export function snapshotFile(path) {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return undefined
    // A stat we cannot hash (permission, transient I/O) is not "unchanged"; it
    // is unreadable, and the caller must say so rather than invent a fresh file.
    return { hash: hashFile(path), size: stat.size }
  } catch {
    return undefined
  }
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
    const read = readSync(fd, buffer, 0, bytes, 0)
    let text = buffer.subarray(0, read).toString('utf8')
    const truncated = stat.size > read || text.length > maxChars
    if (text.length > maxChars) text = text.slice(0, maxChars)
    return { text, truncated, size: stat.size }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* already closed */ }
    }
  }
}

/**
 * Extract `word/document.xml` from a DOCX and flatten it to readable text.
 * DOCX is a ZIP, not an opaque binary for the verifier: a story or report must
 * be readable without shelling out to Python, or the artifact gate would reject
 * every Word deliverable as "unreadable".
 */
function readDocxText(path, maxChars = 4000) {
  let buffer
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return undefined
    buffer = readFileSync(path)
  } catch {
    return undefined
  }
  try {
    let eocd = -1
    const floor = Math.max(0, buffer.length - 22 - 65535)
    for (let i = buffer.length - 22; i >= floor; i -= 1) {
      if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    }
    if (eocd < 0) return undefined
    const entries = buffer.readUInt16LE(eocd + 10)
    let cursor = buffer.readUInt32LE(eocd + 16)
    let target
    for (let index = 0; index < entries; index += 1) {
      if (buffer.readUInt32LE(cursor) !== 0x02014b50) return undefined
      const method = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const nameLength = buffer.readUInt16LE(cursor + 28)
      const extraLength = buffer.readUInt16LE(cursor + 30)
      const commentLength = buffer.readUInt16LE(cursor + 32)
      const localOffset = buffer.readUInt32LE(cursor + 42)
      const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')
      if (name === 'word/document.xml') {
        target = { method, compressedSize, localOffset }
        break
      }
      cursor += 46 + nameLength + extraLength + commentLength
    }
    if (target === undefined || target.compressedSize === 0xffffffff) return undefined
    const local = target.localOffset
    if (buffer.readUInt32LE(local) !== 0x04034b50) return undefined
    const nameLength = buffer.readUInt16LE(local + 26)
    const extraLength = buffer.readUInt16LE(local + 28)
    const dataStart = local + 30 + nameLength + extraLength
    const raw = buffer.subarray(dataStart, dataStart + target.compressedSize)
    const xml = target.method === 0
      ? raw.toString('utf8')
      : inflateRawSync(raw).toString('utf8')
    const text = xml
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    const truncated = text.length > maxChars
    return { text: truncated ? text.slice(0, maxChars) : text, truncated, size: buffer.length }
  } catch {
    return undefined
  }
}

/** Read a text/HTML/DOCX artifact through one bounded text view. */
export function readArtifactText(path, maxChars = 4000) {
  return DOCX_EXT.has(extensionOf(path)) ? readDocxText(path, maxChars) : readText(path, maxChars)
}

/**
 * Targeted slice reader for `read_artifact`: supports line-range (`lineStart` /
 * `lineEnd`), case-insensitive `query` search (with ±2 context lines), or
 * classic `offset` / `limit` slicing. Bounded to prevent reading giant files.
 */
export function readArtifactSlice(path, { offset = 0, limit = 4000, lineStart, lineEnd, query } = {}) {
  const hasQuery = typeof query === 'string' && query.trim() !== ''
  const hasLines = Number.isFinite(Number(lineStart)) && Number(lineStart) >= 1
  if (hasQuery || hasLines) {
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
        return { text: `（未找到包含「${query.trim()}」的行；文件共 ${lines.length} 行）`, truncated: full.truncated, mode: 'query' }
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
        text: joined.length > limit ? joined.slice(0, limit) : joined,
        truncated: full.truncated || joined.length > limit,
        mode: 'query',
      }
    }
    const startIdx = Math.max(0, Math.floor(Number(lineStart)) - 1)
    const endIdx = Number.isFinite(Number(lineEnd)) && Number(lineEnd) >= Number(lineStart)
      ? Math.min(lines.length, Math.floor(Number(lineEnd)))
      : Math.min(lines.length, startIdx + 120)
    if (startIdx >= lines.length) return { text: '', truncated: false, mode: 'lines', eof: true, totalLines: lines.length }
    const joined = lines.slice(startIdx, endIdx).map((line, i) => `${startIdx + i + 1}: ${line}`).join('\n')
    return {
      text: joined.length > limit ? joined.slice(0, limit) : joined,
      truncated: full.truncated || endIdx < lines.length || joined.length > limit,
      mode: 'lines',
      totalLines: lines.length,
    }
  }
  const text = readArtifactText(path, offset + limit)
  if (text === undefined) return undefined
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
  const checks = collectChecks(events, turn, { ...opts, round: round ?? turn })
  // A successful test/build/render command verifies the files the round
  // touched even when the command never names each one. It must run *after*
  // that write: a test that ran before the edit says nothing about the edit.
  const successfulChecks = checks.filter(item => item.ok === true && isVerificationCommand(item.command))
  const context = [anchor, focus, ...(Array.isArray(carried) ? carried : [])].filter(Boolean).join('\n').toLowerCase()
  const namesPath = (text, path) => text !== ''
    && (text.includes(path.toLowerCase()) || text.includes(basename(path).toLowerCase()))
  const forceRefresh = opts.forceRefresh === true

  const paths = new Set([...prior.keys(), ...written, ...observedByPath.keys()])
  const manifest = []
  for (const key of paths) {
    const old = prior.get(key)
    const path = old?.path
      ?? writes.find(item => pathKey(item.path) === key)?.path
      ?? observedByPath.get(key)?.path
    if (typeof path !== 'string' || path === '') continue
    if (isSecretPath(path) || isIgnoredPath(path, root)) continue
    if (!withinRoot(root, path)) continue
    const write = writes.find(item => pathKey(item.path) === key)
    const seen = observedByPath.get(key)
    const stat = snapshotFile(path)
    // An intentionally deleted temporary/renamed file (via explicit delete/move
    // tool call) that was never presented and is not named by the anchor/ledger
    // should not permanently lock the goal in `ARTIFACT_MISSING`.
    if (stat === undefined && deletedByTool.has(key) && old?.presented !== true && !namesPath(context, path)) {
      continue
    }
    const kind = classifyArtifact(path)
    // Once tracked, an artifact stays relevant: it is part of the accumulated
    // result, and a file going stale after its round is exactly the regression
    // this audit exists to catch. Current focus only adds new relevance.
    const relevant = old?.relevant === true || written.has(key) || wsChanged.has(key) || seen?.presented === true || namesPath(context, path)
    // The last (and penultimate) round refreshes every relevant text/HTML/DOCX
    // artifact, not just the change set: a file nothing touched this round is
    // exactly the one a stale audit would otherwise trust on old evidence.
    const forcedRead = forceRefresh && relevant && (kind === 'text' || kind === 'html' || kind === 'document')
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
    else status = 'fresh'
    manifest.push({
      id: old?.id ?? `a${manifest.length + 1}`,
      path,
      kind,
      round: (write?.seq !== undefined || wsChanged.has(key)) ? (round ?? turn) : (old?.round ?? round ?? turn),
      hash: stat?.hash,
      size: stat?.size,
      checkKind: readThis ? 'read' : ((write !== undefined || wsChanged.has(key)) ? (commandVerified ? 'command' : 'write') : (old?.checkKind ?? 'none')),
      readback: readThis || commandVerified || (write === undefined && !wsChanged.has(key) && old?.readback === true),
      presented: old?.presented === true || seen?.presented === true,
      status,
      relevant,
    })
  }

  manifest.sort((a, b) => (a.relevant === b.relevant ? a.path.localeCompare(b.path) : a.relevant ? -1 : 1))
  return { manifest: capManifest(manifest, opts.maxArtifacts ?? 24, written), writes, checks }
}

function capManifest(manifest, max, priorityPaths) {
  if (manifest.length <= max) return manifest
  const priority = (item) => priorityPaths?.has(pathKey(item.path)) === true
  const keep = manifest.filter(priority).slice(0, max)
  for (const item of manifest) {
    if (keep.length >= max) break
    if (!keep.includes(item) && item.relevant) keep.push(item)
  }
  for (const item of manifest) {
    if (keep.length >= max) break
    if (!keep.includes(item)) keep.push(item)
  }
  return keep.map((item, index) => ({ ...item, id: `a${index + 1}` }))
}

/** One compact line plus, for fresh relevant text/HTML/DOCX, a bounded excerpt. */
export function artifactSection(manifest, { maxChars = 8000, maxArtifacts = 24 } = {}) {
  // Relevant files lead: the section may have to drop rows, and a row the gate
  // will demand a reference to must not be the one that got dropped.
  const list = (Array.isArray(manifest) ? manifest : [])
    .slice()
    .sort((a, b) => (b.relevant === true ? 1 : 0) - (a.relevant === true ? 1 : 0))
    .slice(0, maxArtifacts)
  if (list.length === 0) return ''
  const lines = ['【产物现状】（当前磁盘上的状态，不是上一轮的口头结论；stale/missing/unreadable/unchecked 不能算完成）']
  let used = 0
  for (const item of list) {
    const head = `- ${item.id} ${item.kind} [${item.status}] ${item.path}`
    const meta = `(hash ${String(item.hash ?? 'none')}${item.size !== undefined ? `, ${item.size}B` : ''}, 第 ${item.round} 轮${item.readback ? ', 已回读' : ', 未回读'})`
    const line = `${head} ${meta}`
    if (used + line.length > maxChars) break
    lines.push(line)
    used += line.length + 1
    if (item.relevant && item.status === 'fresh' && (item.kind === 'text' || item.kind === 'html' || item.kind === 'document') && used < maxChars) {
      const excerpt = readArtifactText(item.path, Math.min(1200, Math.max(200, maxChars - used - 200)))
      if (excerpt !== undefined && excerpt.text.trim() !== '') {
        const body = excerpt.truncated ? `${excerpt.text}\n…[截断]` : excerpt.text
        const block = `  ${body.split('\n').slice(0, 24).join('\n  ')}`
        if (used + block.length <= maxChars) {
          lines.push(block)
          used += block.length + 1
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
export function gateVerdict(verdict, { manifest, writes, verifierReads, visionCapable = false }) {
  if (verdict.passed !== true) return verdict
  const problems = []
  const list = Array.isArray(manifest) ? manifest : []
  const byPath = new Map(list.map(item => [pathKey(item.path), item]))
  const readIds = verifierReads instanceof Set
    ? verifierReads
    : new Set(Array.isArray(verifierReads) ? verifierReads : [])
  // One re-hash per path, shared by the relevance sweep and the reference check.
  const liveCache = new Map()
  const liveOf = (path) => {
    const key = String(path)
    if (!liveCache.has(key)) liveCache.set(key, snapshotFile(path))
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
  const isVisual = item => item !== undefined && (item.kind === 'image' || item.kind === 'binary')
  const isVisionVerifiedImage = item => item !== undefined && item.kind === 'image' && visionCapable === true && readIds.has(item.id)
  for (const write of Array.isArray(writes) ? writes : []) {
    const item = byPath.get(pathKey(write.path))
    if (item === undefined) {
      add('WRITE_NOT_TRACKED', `写入 ${basename(write.path)} 没有被纳入产物清单，无法核验`, { artifactPath: write.path })
    } else if (item.readback !== true && !readIds.has(item.id)) {
      add('WRITE_NO_READBACK', `写入 ${basename(write.path)} 后没有回读或验证结果`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    }
  }
  for (const item of list.filter(entry => entry.relevant)) {
    // The scan happened before the model answered. Re-hash at the gate so a
    // file changed in that window cannot be signed off on the older bytes.
    const live = liveOf(item.path)
    if (live === undefined || item.status === 'missing') {
      add('ARTIFACT_MISSING', `${basename(item.path)} 已不存在（missing）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    } else if (live.hash === undefined || (item.status === 'unreadable' && !isVisionVerifiedImage(item))) {
      if (item.kind === 'image' && visionCapable === true && live.hash !== undefined) {
        // Vision-capable route can inspect this image directly via read_artifact.
        add('VERIFIER_NOT_READ', `图片产物 ${item.id}（${basename(item.path)}）尚未由视觉验证器读取`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
      } else if (isVisual(item)) {
        add('ARTIFACT_UNREADABLE_VISUAL', `${basename(item.path)} 是图片/二进制，当前没有视觉核验通道（unreadable）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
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
    } else if (item.readback !== true && !readIds.has(item.id)) {
      add('ARTIFACT_NO_READBACK', `${basename(item.path)} 还没有回读或验证结果`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
    }
  }
  const refs = Array.isArray(verdict.artifactRefs) ? verdict.artifactRefs : []
  const relevant = list.filter(entry => entry.relevant)
  if (verifierReads !== undefined) {
    for (const item of relevant) {
      if (item.status === 'missing') continue
      if ((item.kind === 'text' || item.kind === 'html' || item.kind === 'document') && !readIds.has(item.id)) {
        add('VERIFIER_NOT_READ', `产物 ${item.id}（${basename(item.path)}）尚未由验证器读取正文`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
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
      } else {
        const live = liveOf(item.path)
        if (live === undefined || live.hash === undefined) {
          if (isVisual(item)) {
            add('REF_UNREADABLE_VISUAL', `${item.id} 是图片/二进制，当前没有视觉核验通道`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
          } else {
            add('REF_UNREADABLE', `${item.id} 无法核验（unreadable）`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
          }
        } else if (!hashMatches(ref.hash, live.hash) || (item.hash !== undefined && item.hash !== live.hash)) {
          add('REF_HASH_MISMATCH', `${item.id} 的哈希与当前文件不一致`, { artifactId: item.id, artifactPath: item.path, kind: item.kind })
        } else if (item.status !== 'fresh' && !readIds.has(item.id)) {
          if (item.kind === 'image' && visionCapable === true) {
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

/** Directory that owns per-session manifests. */
function artifactHome() {
  return process.env.DSH_GOAL_ITERATION_HOME || join(homedir(), '.dsh')
}

function manifestPath(sessionId) {
  const safe = String(sessionId ?? 'session').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)
  return join(artifactHome(), 'goal-iteration-artifacts', `${safe}.json`)
}

/** Load a manifest; an unreadable file is an empty history, never a crash. */
export function loadManifest(sessionId, goalId = '') {
  try {
    const raw = readFileSync(manifestPath(sessionId), 'utf8')
    const value = JSON.parse(raw)
    // A sidecar outlives one goal. Without this check, a new goal in the same
    // session inherits the previous goal's relevant files and is asked to cite
    // them; a missing/old goal id is not evidence for the current goal.
    if (typeof goalId === 'string' && goalId !== '' && value?.goalId !== goalId) return []
    return Array.isArray(value?.artifacts) ? value.artifacts : []
  } catch {
    return []
  }
}

/** Atomically save a manifest, capped so the sidecar stays a file a person can open. */
export function saveManifest(sessionId, artifacts, goalId = '') {
  let temp = ''
  try {
    const dir = join(artifactHome(), 'goal-iteration-artifacts')
    mkdirSync(dir, { recursive: true })
    const target = manifestPath(sessionId)
    temp = `${target}.${process.pid}.tmp`
    const trimmed = (Array.isArray(artifacts) ? artifacts : []).slice(0, 64)
    writeFileSync(temp, JSON.stringify({ version: 1, goalId: String(goalId ?? ''), artifacts: trimmed }, null, 2))
    renameSync(temp, target)
    temp = ''
  } catch {
    // The audit must not fail because the sidecar is unwritable, and a failed
    // write must not leave a `.tmp` next to the real manifest.
    if (temp !== '') {
      try { unlinkSync(temp) } catch { /* nothing left to clean */ }
    }
  }
}
