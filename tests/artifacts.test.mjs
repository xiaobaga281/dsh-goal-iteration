/**
 * Artifact audit: extraction, current-state reconciliation, the Host pass
 * gate, and bounded reads. Pure Node — no DSH mock needed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  artifactSection,
  collectChecks,
  collectObserved,
  collectReadbacks,
  collectWrites,
  executedScriptsInCommand,
  gateVerdict,
  isIgnoredPath,
  isSecretPath,
  isSpreadsheetOffice,
  isVerificationCommand,
  loadManifest,
  officeRenderExtension,
  readArtifactSlice,
  readArtifactText,
  readText,
  resolveSessionWorkspace,
  saveManifest,
  scanArtifacts,
  shortHash,
  snapshotFile,
  sniffImageMediaType,
  withinRoot,
} from '../artifacts.js'
import { buildVerifierInput, normalizeVerdict, resolveConfig } from '../logic.js'

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'gi-artifacts-'))
  return { root, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('session workspace uses the session header, not the host process cwd', () => {
  const header = join(tmpdir(), 'gi-session-header')
  const fallback = join(tmpdir(), 'gi-profile-fallback')
  assert.equal(
    resolveSessionWorkspace([], { header: { cwd: header } }, fallback),
    header,
  )
  assert.equal(resolveSessionWorkspace([{ cwd: header }], {}, fallback), header)
  assert.equal(
    resolveSessionWorkspace([
      { type: 'working-directory/change', data: { cwd: join(header, 'next') } },
    ], { header: { cwd: header } }, fallback),
    join(header, 'next'),
  )
})

function makeDocx(path, body) {
  const name = Buffer.from('word/document.xml')
  const data = Buffer.from(`<w:document><w:body>${body}</w:body></w:document>`)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(0, 8)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0, 8)
  central.writeUInt16LE(0, 10)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(name.length, 28)
  const centralOffset = local.length + name.length + data.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(46 + name.length, 12)
  eocd.writeUInt32LE(centralOffset, 16)
  writeFileSync(path, Buffer.concat([local, name, data, central, name, eocd]))
}

test('a presented DOCX is tracked and its text is readable by the verifier', () => {
  const { root, done } = workspace()
  try {
    const docx = join(root, '示例故事.docx')
    makeDocx(docx, '<w:p><w:r><w:t>示例故事</w:t></w:r></w:p><w:p><w:r><w:t>一个修灯人的故事</w:t></w:r></w:p>')
    const text = readArtifactText(docx, 100)
    assert.ok(text !== undefined)
    assert.match(text.text, /示例故事/)
    assert.match(text.text, /一个修灯人的故事/)

    const events = eventsOf([
      { name: 'present', args: { files: [{ path: '示例故事.docx' }] }, id: 'p1' },
      { name: 'read', args: { path: '示例故事.docx' }, id: 'r1' },
    ], [
      { id: 'p1', text: 'Presented 示例故事.docx' },
      { id: 'r1', text: 'read' },
    ])
    const scan = scanArtifacts({ events, turn: 3, root, previous: [], round: 1 })
    const item = scan.manifest.find(entry => entry.path === docx)
    assert.ok(item !== undefined, 'presented DOCX must enter the manifest')
    assert.equal(item.kind, 'document')
    assert.equal(item.relevant, true)
    assert.equal(item.readback, true)
    assert.equal(item.status, 'fresh')

    const verdict = { passed: true, reason: 'presented', artifactRefs: [{ id: item.id, hash: item.hash }] }
    const unread = gateVerdict(verdict, { manifest: scan.manifest, writes: scan.writes, verifierReads: new Set() })
    assert.equal(unread.passed, false)
    assert.match(unread.reason, /尚未由验证器读取正文/)
    const read = gateVerdict(verdict, { manifest: scan.manifest, writes: scan.writes, verifierReads: new Set([item.id]) })
    assert.equal(read.passed, true)
  } finally { done() }
})

test('a successful shell result that names an output is observed without a write tool', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'out.txt')
    writeFileSync(file, 'built')
    const events = eventsOf([
      { name: 'pwsh', args: { command: 'python build.py' }, id: 's1' },
    ], [
      { id: 's1', text: `saved ${file}\n` },
    ])
    const observed = collectObserved(events, 3, root)
    assert.deepEqual(observed.map(item => item.path), [file])
    const scan = scanArtifacts({ events, turn: 3, root, previous: [], round: 1 })
    assert.ok(scan.manifest.some(item => item.path === file))
  } finally { done() }
})

test('a silent shell writer is observed from the path named in its command', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'silent.txt')
    writeFileSync(file, 'written by shell')
    const events = eventsOf([
      { name: 'pwsh', args: { command: "Set-Content -Path silent.txt -Value 'written by shell'" }, id: 's2' },
    ], [
      { id: 's2', text: 'written\n', exitCode: 0 },
    ])
    const observed = collectObserved(events, 3, root)
    assert.deepEqual(observed.map(item => item.path), [file])
    const scan = scanArtifacts({ events, turn: 3, root, previous: [], round: 1 })
    const entry = scan.manifest.find(item => item.path === file)
    assert.ok(entry, 'silent shell output must enter the manifest')
    assert.equal(entry.status, 'unchecked')
  } finally { done() }
})

function eventsOf(calls, results = []) {  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 3 } },
    { seq: 2, type: 'session', data: { cwd: '/workspace' } },
  ]
  let seq = 3
  for (const call of calls) {
    events.push({
      seq: seq++,
      type: 'tool/call',
      data: { name: call.name, arguments: JSON.stringify(call.args ?? {}), callId: call.id ?? `c${seq}` },
    })
  }
  for (const result of results) {
    events.push({
      seq: seq++,
      type: 'tool/result',
      data: {
        message: {
          name: result.name ?? 'bash',
          toolCallId: result.id,
          isError: result.isError === true,
          exitCode: result.exitCode,
          content: [{ type: 'text', text: result.text ?? '' }],
        },
      },
    })
  }
  events.push({ seq: 30, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  return events
}

test('collectWrites reads path fields and apply_patch headers, never read tools', () => {
  const { root, done } = workspace()
  try {
    const events = eventsOf([
      { name: 'write', args: { file_path: 'a.txt' } },
      { name: 'edit', args: { path: join(root, 'b.txt') } },
      { name: 'apply_patch', args: { patch: '*** Update File: sub/c.txt\n@@\n-a\n+b' } },
      { name: 'write', args: { file_path: 'plain.txt', content: '*** Update File: fake.txt' } },
      { name: 'multi_edit', args: { edits: [{ file_path: 'd.txt' }] } },
      { name: 'read', args: { path: 'a.txt' } },
      { name: 'bash', args: { command: 'echo hi' } },
    ])
    const writes = collectWrites(events, 3, root)
    assert.deepEqual(writes.map(item => item.path), [
      join(root, 'a.txt'),
      join(root, 'b.txt'),
      join(root, 'sub', 'c.txt'),
      join(root, 'plain.txt'),
      join(root, 'd.txt'),
    ])
  } finally { done() }
})

test('a write without a read-back cannot pass; a read-back plus artifactRef can', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'hello')
    const writeOnly = eventsOf([{ name: 'write', args: { file_path: 'a.txt' } }])
    const scan = scanArtifacts({ events: writeOnly, turn: 3, root, previous: [], round: 1 })
    assert.equal(scan.manifest[0].status, 'fresh')
    assert.equal(scan.manifest[0].readback, false)
    const refused = gateVerdict({ passed: true, reason: 'done', artifactRefs: [] }, {
      manifest: scan.manifest, writes: scan.writes, round: 1,
    })
    assert.equal(refused.passed, false)
    assert.match(refused.reason, /没有回读/)

    const withRead = eventsOf([
      { name: 'write', args: { file_path: 'a.txt' } },
      { name: 'read', args: { path: 'a.txt' } },
    ])
    const scanned = scanArtifacts({ events: withRead, turn: 3, root, previous: scan.manifest, round: 2 })
    assert.equal(scanned.manifest[0].readback, true)
    const passed = gateVerdict({
      passed: true,
      reason: 'done',
      artifactRefs: [{ id: scanned.manifest[0].id, hash: scanned.manifest[0].hash }],
    }, { manifest: scanned.manifest, writes: scanned.writes, round: 2 })
    assert.equal(passed.passed, true)

    const failed = scanArtifacts({
      events: eventsOf(
        [{ name: 'write', args: { file_path: 'a.txt' } }, { name: 'read', args: { file_path: 'a.txt' }, id: 'r1' }],
        [{ id: 'r1', isError: true, text: 'permission denied' }],
      ),
      turn: 3, root, previous: [], round: 3,
    })
    assert.equal(failed.manifest[0].readback, false)
  } finally { done() }
})

test('a file changed outside the audited round becomes stale and blocks the pass', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'index.html')
    writeFileSync(file, '<h1>one</h1>')
    const first = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'index.html' } }]),
      turn: 3, root, previous: [], round: 1,
    })
    writeFileSync(file, '<h1>two</h1>')
    const second = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'style.css' } }]),
      turn: 3, root, previous: first.manifest, round: 2,
    })
    const html = second.manifest.find(item => item.path === file)
    assert.equal(html.status, 'stale')
    assert.equal(html.readback, false)
    const reread = scanArtifacts({
      events: eventsOf([{ name: 'read', args: { file_path: 'index.html' } }]),
      turn: 3, root, previous: second.manifest, round: 3,
    })
    const fresh = reread.manifest.find(item => item.path === file)
    assert.equal(fresh.status, 'fresh')
    assert.equal(fresh.readback, true)
    const verdict = gateVerdict({
      passed: true,
      reason: 'unchanged',
      artifactRefs: [{ id: html.id, hash: html.hash }],
    }, { manifest: second.manifest, writes: second.writes, round: 2 })
    assert.equal(verdict.passed, false)
    assert.match(verdict.reason, /stale/)
  } finally { done() }
})

test('an old entry without a hash stays unchecked until the round reads it', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'a')
    const previous = [{
      id: 'old', path: join(root, 'a.txt'), kind: 'text', round: 1, relevant: true, readback: false,
    }]
    const unchecked = scanArtifacts({ events: eventsOf([]), turn: 3, root, previous, round: 2 })
    assert.equal(unchecked.manifest[0].status, 'unchecked')
    const read = scanArtifacts({
      events: eventsOf([{ name: 'read', args: { file_path: 'a.txt' } }]),
      turn: 3, root, previous, round: 2,
    })
    assert.equal(read.manifest[0].status, 'fresh')
    assert.equal(read.manifest[0].readback, true)
  } finally { done() }
})

test('a middle-byte change in a large file still becomes stale', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'large.txt')
    writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 97))
    const first = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'large.txt' } }]),
      turn: 3, root, previous: [], round: 1,
    })
    const bytes = Buffer.alloc(3 * 1024 * 1024, 97)
    bytes[1.5 * 1024 * 1024] = 98
    writeFileSync(file, bytes)
    const second = scanArtifacts({ events: eventsOf([]), turn: 3, root, previous: first.manifest, round: 2 })
    assert.equal(second.manifest[0].status, 'stale')
  } finally { done() }
})

test('the final round refreshes an old relevant artifact even with no new writes', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'a')
    const first = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'a.txt' } }]),
      turn: 3, root, previous: [], round: 1, anchor: '完成 a.txt',
    })
    assert.equal(first.manifest[0].readback, false)
    const final = scanArtifacts({
      events: eventsOf([]), turn: 3, root, previous: first.manifest, round: 8, anchor: '完成 a.txt',
      opts: { forceRefresh: true },
    })
    assert.equal(final.manifest[0].readback, true)
  } finally { done() }
})

test('a successful test/build command counts as read-back without naming the file', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.js'), 'export const a = 1')
    const scan = scanArtifacts({
      events: eventsOf(
        [{ name: 'write', args: { file_path: 'a.js' } }, { name: 'bash', args: { command: 'npm test' }, id: 'c1' }],
        [{ id: 'c1', text: 'pass', exitCode: 0 }],
      ),
      turn: 3, root, previous: [], round: 1,
    })
    assert.equal(scan.manifest[0].readback, true)
    assert.equal(scan.manifest[0].checkKind, 'command')
    const verdict = gateVerdict({
      passed: true, reason: 'tests pass', artifactRefs: [{ id: scan.manifest[0].id, hash: scan.manifest[0].hash }],
    }, { manifest: scan.manifest, writes: scan.writes, round: 1 })
    assert.equal(verdict.passed, true)
    writeFileSync(join(root, 'a.js'), 'export const a = 2')
    const lateChange = gateVerdict({
      passed: true, reason: 'tests pass', artifactRefs: [{ id: scan.manifest[0].id, hash: scan.manifest[0].hash }],
    }, { manifest: scan.manifest, writes: scan.writes, round: 1 })
    assert.equal(lateChange.passed, false)
    assert.match(lateChange.reason, /stale/)

    writeFileSync(join(root, 'late.js'), 'late')
    const before = scanArtifacts({
      events: eventsOf(
        [{ name: 'bash', args: { command: 'npm test' }, id: 't0' }, { name: 'write', args: { file_path: 'late.js' }, id: 'w0' }],
        [{ id: 't0', text: 'pass', exitCode: 0 }],
      ),
      turn: 3, root, previous: [], round: 2,
    })
    const late = before.manifest.find(item => item.path === join(root, 'late.js'))
    assert.equal(late.readback, false)

    writeFileSync(join(root, 'twice.js'), 'one')
    const twice = scanArtifacts({
      events: eventsOf(
        [{ name: 'write', args: { file_path: 'twice.js' }, id: 'w1' },
          { name: 'bash', args: { command: 'npm test' }, id: 't1' },
          { name: 'write', args: { file_path: 'twice.js' }, id: 'w2' }],
        [{ id: 't1', text: 'pass', exitCode: 0 }],
      ),
      turn: 3, root, previous: [], round: 2,
    })
    const rewritten = twice.manifest.find(item => item.path === join(root, 'twice.js'))
    assert.equal(rewritten.readback, false)

    writeFileSync(join(root, 'pre.js'), 'one')
    const pre = scanArtifacts({
      events: eventsOf(
        [{ name: 'read', args: { file_path: 'pre.js' }, id: 'r1' },
          { name: 'write', args: { file_path: 'pre.js' }, id: 'w3' }],
        [{ id: 'r1', text: 'one' }],
      ),
      turn: 3, root, previous: [], round: 2,
    })
    const preRead = pre.manifest.find(item => item.path === join(root, 'pre.js'))
    assert.equal(preRead.readback, false)
  } finally { done() }
})

test('a later rewrite without a fresh read-back loses the earlier read-back', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'a.txt')
    writeFileSync(file, 'one')
    const first = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'a.txt' } },
        { name: 'read', args: { path: 'a.txt' } },
      ]),
      turn: 3, root, previous: [], round: 1,
    })
    assert.equal(first.manifest[0].readback, true)
    writeFileSync(file, 'two')
    const second = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'a.txt' } }]),
      turn: 3, root, previous: first.manifest, round: 2,
    })
    assert.equal(second.manifest[0].readback, false)
    const verdict = gateVerdict({
      passed: true, reason: 'done', artifactRefs: [{ id: second.manifest[0].id, hash: second.manifest[0].hash }],
    }, { manifest: second.manifest, writes: second.writes, round: 2 })
    assert.equal(verdict.passed, false)
    assert.match(verdict.reason, /没有回读/)
  } finally { done() }
})

test('a deleted artifact is missing, and a missing ref cannot pass', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'a.txt')
    writeFileSync(file, 'a')
    const first = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'a.txt' } }]),
      turn: 3, root, previous: [], round: 1,
    })
    rmSync(file)
    const second = scanArtifacts({ events: eventsOf([]), turn: 3, root, previous: first.manifest, round: 2 })
    assert.equal(second.manifest[0].status, 'missing')
    const verdict = gateVerdict({
      passed: true, reason: 'still there', artifactRefs: [{ id: first.manifest[0].id, hash: first.manifest[0].hash }],
    }, { manifest: second.manifest, writes: [], round: 2 })
    assert.equal(verdict.passed, false)
    assert.match(verdict.reason, /missing/)
  } finally { done() }
})

test('images and binaries are unreadable, secrets and ignored directories are never tracked', () => {
  const { root, done } = workspace()
  try {
    mkdirSync(join(root, 'node_modules'), { recursive: true })
    writeFileSync(join(root, 'shot.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(join(root, '.env'), 'TOKEN=secret')
    writeFileSync(join(root, 'node_modules', 'x.js'), 'x')
    const scan = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'shot.png' } },
        { name: 'write', args: { file_path: '.env' } },
        { name: 'write', args: { file_path: 'node_modules/x.js' } },
      ]),
      turn: 3, root, previous: [], round: 1,
    })
    assert.deepEqual(scan.manifest.map(item => [item.path, item.status]), [[join(root, 'shot.png'), 'unreadable']])
    assert.equal(isSecretPath('.env'), true)
    assert.equal(isSecretPath('token.json'), true)
    assert.equal(isSecretPath('tokenizer.js'), false)
    assert.equal(isSecretPath('api-key.txt'), true)
    assert.equal(isSecretPath('keyboard.js'), false)
    assert.equal(isSecretPath('key.ts'), false)
    assert.equal(isIgnoredPath('node_modules/x.js'), true)
    const buildRoot = join(root, 'build', 'proj')
    mkdirSync(buildRoot, { recursive: true })
    assert.equal(isIgnoredPath(join(buildRoot, 'a.js'), buildRoot), false)
    assert.equal(isIgnoredPath(join(buildRoot, 'node_modules', 'x.js'), buildRoot), true)
  } finally { done() }
})

test('a path outside the workspace is refused by both scanner and reader', () => {
  const { root, done } = workspace()
  try {
    assert.equal(withinRoot(root, join(root, '..', 'escape.txt')), false)
    const outside = mkdtempSync(join(tmpdir(), 'gi-outside-'))
    try {
      writeFileSync(join(outside, 'x.txt'), 'x')
      const scan = scanArtifacts({
        events: eventsOf([{ name: 'write', args: { file_path: join(outside, 'x.txt') } }]),
        turn: 3, root, previous: [], round: 1,
      })
      assert.equal(scan.manifest.length, 0)
    } finally { rmSync(outside, { recursive: true, force: true }) }
  } finally { done() }
})

test('shell read commands are recorded as read-backs and checks with an output hash', () => {
  const { root, done } = workspace()
  try {
    const events = eventsOf(
      [{ name: 'bash', args: { command: 'node build.mjs && cat dist/out.js' }, id: 'call-1' }],
      [{ id: 'call-1', text: 'ok', exitCode: 0 }],
    )
    const reads = collectReadbacks(events, 3, root)
    assert.ok(reads.some(item => item.path.replace(/\\/g, '/').endsWith('dist/out.js')))
    const quoted = collectReadbacks(eventsOf(
      [{ name: 'pwsh', args: { command: 'Get-Content "dist/report file.md"' }, id: 'q1' }],
      [{ id: 'q1', text: 'ok' }],
    ), 3, root)
    assert.ok(quoted.some(item => item.path.replace(/\\/g, '/').endsWith('dist/report file.md')))
    const dotted = collectReadbacks(eventsOf(
      [{ name: 'pwsh', args: { command: 'Get-Content .\\dist\\out.js' }, id: 'q2' }],
      [{ id: 'q2', text: 'ok' }],
    ), 3, root)
    assert.ok(dotted.some(item => item.path.replace(/\\/g, '/').endsWith('dist/out.js')))
    const checks = collectChecks(events, 3)
    assert.equal(checks.length, 1)
    assert.equal(checks[0].exitCode, 0)
    assert.equal(checks[0].outputHash, shortHash('ok'))
    const pwsh = collectChecks(eventsOf(
      [{ name: 'pwsh', args: { command: 'npm test' }, id: 'p1' }],
      [{ id: 'p1', text: 'ok' }],
    ), 3)
    assert.equal(pwsh.length, 1)
    assert.equal(pwsh[0].ok, true)
  } finally { done() }
})

test('a bare name printed by echo is not a read-back', () => {
  const { root, done } = workspace()
  try {
    const events = eventsOf(
      [{ name: 'pwsh', args: { command: 'echo report.txt' }, id: 'e1' }],
      [{ id: 'e1', text: 'report.txt' }],
    )
    assert.deepEqual(collectReadbacks(events, 3, root), [])
  } finally { done() }
})

test('only a real runner counts as a verification command', () => {
  for (const command of ['npm test', 'npm run build', 'npx tsc --noEmit', 'node --test tests/a.mjs', 'cd app && pnpm vitest run']) {
    assert.equal(isVerificationCommand(command), true, command)
  }
  for (const command of ['echo test', 'node build.mjs', 'cat test', 'npm run dev']) {
    assert.equal(isVerificationCommand(command), false, command)
  }
})

test('a shell call with no result or a non-zero exit is not a successful check', () => {
  const { done } = workspace()
  try {
    assert.deepEqual(collectChecks(eventsOf([{ name: 'bash', args: { command: 'npm test' }, id: 'missing' }]), 3), [])
    const failed = collectChecks(eventsOf(
      [{ name: 'bash', args: { command: 'npm test' }, id: 'c1' }],
      [{ id: 'c1', text: '1 failing', exitCode: 1 }],
    ), 3)
    assert.equal(failed.length, 1)
    assert.equal(failed[0].ok, false)
  } finally { done() }
})

test('a write with only a missing or failed command cannot pass', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.js'), 'x')
    for (const results of [[], [{ id: 'c1', text: 'boom', exitCode: 1 }]]) {
      const scan = scanArtifacts({
        events: eventsOf(
          [{ name: 'write', args: { file_path: 'a.js' } }, { name: 'bash', args: { command: 'npm test' }, id: 'c1' }],
          results,
        ),
        turn: 3, root, previous: [], round: 1,
      })
      assert.equal(scan.manifest[0].readback, false)
      const verdict = gateVerdict({
        passed: true, reason: 'done', artifactRefs: [{ id: scan.manifest[0].id, hash: scan.manifest[0].hash }],
      }, { manifest: scan.manifest, writes: scan.writes, round: 1 })
      assert.equal(verdict.passed, false)
    }
  } finally { done() }
})

test('artifactRefs accepts the eight-character hash shown to the model, but not an unrelated file', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'a')
    writeFileSync(join(root, 'b.txt'), 'b')
    const old = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'b.txt' } },
        { name: 'read', args: { path: 'b.txt' } },
      ]),
      turn: 3, root, round: 1,
    })
    const scan = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'a.txt' } },
        { name: 'read', args: { path: 'a.txt' } },
      ]),
      turn: 3, root, previous: old.manifest, round: 2, anchor: '完成 a.txt',
    })
    const a = scan.manifest.find(item => item.path.endsWith('a.txt'))
    const b = scan.manifest.find(item => item.path.endsWith('b.txt'))
    const prefixed = gateVerdict({
      passed: true, reason: 'done', artifactRefs: [{ id: a.id, hash: a.hash.slice(0, 8) }],
    }, { manifest: scan.manifest, writes: scan.writes, round: 2 })
    assert.equal(prefixed.passed, true)
    // A tracked file is relevant by default; make this one explicitly unrelated
    // to prove a signature on the wrong page does not satisfy the gate.
    const unrelated = scan.manifest.map(item => (item.path.endsWith('b.txt') ? { ...item, relevant: false } : item))
    const wrong = gateVerdict({
      passed: true, reason: 'done', artifactRefs: [{ id: b.id, hash: b.hash }],
    }, { manifest: unrelated, writes: scan.writes, round: 2 })
    assert.equal(wrong.passed, false)
    assert.match(wrong.reason, /没有引用任何与本目标相关的产物/)
  } finally { done() }
})

test('a tracked artifact stays relevant across rounds, so a late deletion still blocks', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'a')
    writeFileSync(join(root, 'b.txt'), 'b')
    const first = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'b.txt' } }]),
      turn: 3, root, round: 1, anchor: '完成 a.txt', focus: '先做 b.txt',
    })
    assert.equal(first.manifest[0].relevant, true)
    const second = scanArtifacts({
      events: eventsOf([]), turn: 3, root, previous: first.manifest, round: 2,
      anchor: '完成 a.txt', focus: '继续 a.txt',
    })
    assert.equal(second.manifest[0].relevant, true)

    const locked = scanArtifacts({
      events: eventsOf([{ name: 'write', args: { file_path: 'a.txt' } }]),
      turn: 3, root, round: 1, anchor: '完成 a.txt',
    })
    const later = scanArtifacts({
      events: eventsOf([]), turn: 3, root, previous: locked.manifest, round: 2,
      anchor: '完成 a.txt', focus: '别的事',
    })
    assert.equal(later.manifest[0].relevant, true)
  } finally { done() }
})

test('readText is bounded and reports truncation', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'big.txt'), 'abcdefghij')
    const read = readText(join(root, 'big.txt'), 4)
    assert.equal(read.text, 'abcd')
    assert.equal(read.truncated, true)
  } finally { done() }
})

test('the artifact section shows state, hash and a bounded excerpt', () => {
  const { root, done } = workspace()
  try {
    writeFileSync(join(root, 'a.txt'), 'hello world')
    writeFileSync(join(root, 'page.html'), '<h1>hi</h1>')
    const scan = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'a.txt' } },
        { name: 'write', args: { file_path: 'page.html' } },
        { name: 'read', args: { path: 'a.txt' } },
      ]),
      turn: 3, root, previous: [], round: 1, anchor: '完成 a.txt',
    })
    const text = artifactSection(scan.manifest, { maxChars: 2000 })
    assert.match(text, /产物现状/)
    assert.match(text, /\[fresh\]/)
    assert.match(text, /hello world/)
    assert.match(text, /hi/)
    assert.ok(text.includes(scan.manifest[0].hash))
    const filler = Array.from({ length: 30 }, (_, index) => ({
      id: `f${index}`, kind: 'text', status: 'missing', path: `f${index}.txt`, round: 1, relevant: false,
    }))
    const target = { id: 'zz', kind: 'text', status: 'missing', path: 'z.txt', round: 1, relevant: true }
    const led = artifactSection([...filler, target], { maxArtifacts: 2, maxChars: 2000 })
    assert.match(led, /zz/)
  } finally { done() }
})

test('manifests round-trip through the sidecar and are capped', () => {
  const { root, done } = workspace()
  const previousHome = process.env.DSH_GOAL_ITERATION_HOME
  try {
    process.env.DSH_GOAL_ITERATION_HOME = root
    const items = Array.from({ length: 80 }, (_, index) => ({ id: `a${index}`, path: join(root, `${index}.txt`) }))
    saveManifest('session/one', items, 'goal-a')
    const loaded = loadManifest('session/one', 'goal-a')
    assert.equal(loaded.length, 64)
    assert.equal(loaded[0].id, 'a0')
    assert.deepEqual(loadManifest('session/one', 'goal-b'), [])
    assert.equal(loadManifest('session/one').length, 64)
    assert.deepEqual(loadManifest('never-written'), [])
  } finally {
    if (previousHome === undefined) delete process.env.DSH_GOAL_ITERATION_HOME
    else process.env.DSH_GOAL_ITERATION_HOME = previousHome
    done()
  }
})

test('the verifier input carries artifact state and only the checks the round ran', () => {
  const text = buildVerifierInput({
    anchor: '做一个页面', carried: [], selfReport: '', focus: '', acceptance: [],
    todos: [], removed: [], history: [], round: 1, maxRounds: 8, evidence: 'ok',
    artifacts: '【产物现状】a1 text [fresh] a.html',
    checks: [{ command: 'npm test', exitCode: 0, ok: true, outputHash: 'abcd' }],
  })
  assert.match(text, /产物现状/)
  assert.match(text, /npm test/)
  assert.match(text, /output abcd/)
})

test('normalizeVerdict keeps only well-formed artifact refs, and config exposes the knobs', () => {
  const verdict = normalizeVerdict({
    passed: true,
    artifactRefs: [{ id: 'a1', hash: 'h1' }, { id: '' }, { hash: 'h2' }, null],
  })
  assert.deepEqual(verdict.artifactRefs, [{ id: 'a1', hash: 'h1' }])
  const cfg = resolveConfig({})
  assert.equal(cfg.artifactCheck, true)
  assert.equal(cfg.artifactTools, true)
  assert.ok(cfg.maxArtifacts >= 1)
  assert.ok(cfg.writeTools.includes('write'))
})

test('a closure read proves an unchecked old entry, hash and freshness included', () => {
  const w = workspace()
  try {
    const path = join(w.root, 'old.txt')
    writeFileSync(path, 'current bytes')
    const hash = shortHash(readFileSync(path))
    const verdict = {
      passed: true,
      reason: '收口时读过',
      artifactRefs: [{ id: 'a1', hash }],
    }
    const gated = gateVerdict(verdict, {
      manifest: [{
        id: 'a1', path, kind: 'text', status: 'unchecked', hash: undefined,
        readback: false, relevant: true,
      }],
      writes: [],
      verifierReads: new Set(['a1']),
    })
    assert.equal(gated.passed, true)
    assert.equal(gated.gate.ok, true)
  } finally {
    w.done()
  }
})

test('a visual artifact is a human review even when artifactRefs is missing', () => {
  const w = workspace()
  try {
    const path = join(w.root, 'poster.png')
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const gated = gateVerdict({ passed: true, reason: 'looks done' }, {
      manifest: [{
        id: 'a1', path, kind: 'image', status: 'unreadable',
        hash: shortHash(readFileSync(path)), readback: true, relevant: true,
      }],
      writes: [],
      verifierReads: new Set(),
    })
    assert.equal(gated.passed, false)
    assert.equal(gated.gate.failureClass, 'UNREADABLE_VISUAL')
    assert.equal(gated.gate.review, true)
    assert.equal(gated.gate.repairable, false)
  } finally {
    w.done()
  }
})

test('str_replace_editor view is a read-back, never a write', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'app.ts')
    writeFileSync(file, 'export const v = 1')
    const events = eventsOf([
      { name: 'str_replace_editor', args: { command: 'str_replace', path: 'app.ts' }, id: 'e1' },
      { name: 'str_replace_editor', args: { command: 'view', path: 'app.ts' }, id: 'v1' },
    ], [
      { id: 'e1', text: 'ok' },
      { id: 'v1', text: '1: export const v = 1' },
    ])
    const writes = collectWrites(events, 3, root)
    const reads = collectReadbacks(events, 3, root)
    assert.equal(writes.length, 1)
    assert.equal(reads.length, 1)
    assert.ok(reads[0].seq > writes[0].seq)
    const scan = scanArtifacts({ events, turn: 3, root, previous: [], round: 1 })
    assert.equal(scan.manifest[0].readback, true)
    assert.equal(scan.manifest[0].status, 'fresh')
  } finally { done() }
})

test('intentionally deleting a scratch file removes it instead of permanently locking the gate', () => {
  const { root, done } = workspace()
  try {
    const scratch = join(root, 'tmp_helper.py')
    const deliverable = join(root, 'final.md')
    writeFileSync(scratch, 'print(1)')
    writeFileSync(deliverable, '# Final')
    const first = scanArtifacts({
      events: eventsOf([
        { name: 'write', args: { file_path: 'tmp_helper.py' } },
        { name: 'write', args: { file_path: 'final.md' } },
        { name: 'read', args: { file_path: 'final.md' } },
      ]),
      turn: 3, root, previous: [], round: 1, anchor: '交付 final.md',
    })
    assert.equal(first.manifest.length, 2)
    rmSync(scratch)
    const second = scanArtifacts({
      events: eventsOf(
        [{ name: 'pwsh', args: { command: 'Remove-Item tmp_helper.py' }, id: 'rm1' }],
        [{ id: 'rm1', text: '', exitCode: 0 }],
      ),
      turn: 3, root, previous: first.manifest, round: 2, anchor: '交付 final.md',
    })
    assert.deepEqual(second.manifest.map(item => item.path), [deliverable])
    // Deleting the anchor deliverable itself STILL stays missing and blocks.
    rmSync(deliverable)
    const third = scanArtifacts({
      events: eventsOf(
        [{ name: 'pwsh', args: { command: 'Remove-Item final.md' }, id: 'rm2' }],
        [{ id: 'rm2', text: '', exitCode: 0 }],
      ),
      turn: 3, root, previous: second.manifest, round: 3, anchor: '交付 final.md',
    })
    assert.equal(third.manifest[0].status, 'missing')
  } finally { done() }
})

test('workspaceChangedFiles tracks silent script writes, and readArtifactSlice supports line ranges and query', () => {
  const { root, done } = workspace()
  try {
    const file = join(root, 'generated.txt')
    writeFileSync(file, 'line one\nline two\nTARGET_TOKEN here\nline four\nline five')
    const scan = scanArtifacts({
      events: eventsOf([]),
      turn: 3, root, previous: [], round: 1,
      workspaceChangedFiles: [{ path: 'generated.txt', added: 5, deleted: 0 }],
    })
    assert.equal(scan.manifest.length, 1)
    assert.equal(scan.manifest[0].path, file)
    assert.equal(scan.manifest[0].relevant, true)

    const byLines = readArtifactSlice(file, { lineStart: 2, lineEnd: 4 })
    assert.match(byLines.text, /2: line two/)
    assert.match(byLines.text, /4: line four/)
    const byQuery = readArtifactSlice(file, { query: 'target_token' })
    assert.match(byQuery.text, /3: TARGET_TOKEN here/)
  } finally { done() }
})

test('visionCapable verifier allows an image artifact once visually read, and requires reading first', () => {
  const { root, done } = workspace()
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
    const file = join(root, 'chart.png')
    writeFileSync(file, png)
    assert.equal(sniffImageMediaType(png), 'image/png')
    const hash = snapshotFile(file).hash
    const manifest = [{ id: 'a1', path: file, kind: 'image', status: 'unreadable', hash, readback: false, relevant: true }]
    const unread = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash }] },
      { manifest, writes: [], verifierReads: new Set(), visionCapable: true },
    )
    assert.equal(unread.passed, false)
    assert.equal(unread.gate.repairable, true)
    assert.equal(unread.gate.problems[0].code, 'VERIFIER_NOT_READ')

    const verified = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash }] },
      { manifest, writes: [], verifierReads: new Set(['a1']), visionCapable: true },
    )
    assert.equal(verified.passed, true)
  } finally { done() }
})

/** Build a minimal stored (method 0) ZIP archive from `[name, utf8Content]` pairs. */
function makeZip(file, entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [entryName, content] of entries) {
    const name = Buffer.from(entryName, 'utf8')
    const data = Buffer.from(content, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  writeFileSync(file, Buffer.concat([...locals, ...centrals, eocd]))
}

test('PPTX and XLSX OOXML archives are classified as document and extracted without external tools', () => {
  const { root, done } = workspace()
  try {
    const pptx = join(root, '榴见-猫山王产品手册.pptx')
    // Deliberately order slide2 before slide1 in presentation.xml to verify slide order follows presentation.xml.
    makeZip(pptx, [
      ['ppt/presentation.xml', '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'],
      ['ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>'],
      ['ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>第二页正文：核心参数 &amp; 价格</a:t></a:r></a:p></p:sld>'],
      ['ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>封面：榴见猫山王</a:t></a:r></a:p></p:sld>'],
      ['ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Id="rId9" Target="../notesSlides/notesSlide1.xml"/></Relationships>'],
      ['ppt/notesSlides/notesSlide1.xml', '<p:notes><a:p><a:r><a:t>演讲备注：重点介绍产地</a:t></a:r></a:p></p:notes>'],
    ])
    const pptText = readArtifactText(pptx, 4000)
    assert.ok(pptText !== undefined)
    assert.equal(pptText.pageCount, 2)
    assert.match(pptText.text, /共 2 页（13\.333 x 7\.500 in，16:9）/)
    assert.ok(pptText.text.indexOf('封面：榴见猫山王') < pptText.text.indexOf('第二页正文：核心参数 & 价格'))
    assert.match(pptText.text, /\[备注\] 演讲备注：重点介绍产地/)
    assert.equal(officeRenderExtension(pptx), 'pptx')
    assert.equal(isSpreadsheetOffice(pptx), false)

    const xlsx = join(root, '销量报表.xlsx')
    makeZip(xlsx, [
      ['xl/workbook.xml', '<workbook><sheets><sheet name="季度汇总" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
      ['xl/sharedStrings.xml', '<sst><si><t>品名</t></si><si><t>猫山王</t></si></sst>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>销量</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>880</v></c></row></sheetData></worksheet>'],
    ])
    const xlsxText = readArtifactText(xlsx, 4000)
    assert.ok(xlsxText !== undefined)
    assert.match(xlsxText.text, /共 1 个工作表：季度汇总/)
    assert.match(xlsxText.text, /A1:品名 \| B1:销量/)
    assert.match(xlsxText.text, /A2:猫山王 \| B2:880/)
    assert.equal(officeRenderExtension(xlsx), 'xlsx')
    assert.equal(isSpreadsheetOffice(xlsx), true)

    // Corrupt OOXML returns undefined cleanly instead of crashing.
    const corrupt = join(root, 'broken.pptx')
    writeFileSync(corrupt, 'not-a-zip')
    assert.equal(readArtifactText(corrupt, 1000), undefined)
  } finally { done() }
})

test('executing a newly written verification script counts as read-back for that script alone, and CJK shell outputs are observed', () => {
  const { root, done } = workspace()
  try {
    const script = join(root, 'verify_ppt.py')
    const data = join(root, 'notes.txt')
    const pptx = join(root, '榴见-猫山王产品手册.pptx')
    writeFileSync(script, 'print("slides: 8")\n')
    writeFileSync(data, 'raw notes\n')
    writeFileSync(pptx, 'stub')

    assert.deepEqual(executedScriptsInCommand('python verify_ppt.py notes.txt'), ['verify_ppt.py'])
    assert.deepEqual(executedScriptsInCommand('python3 -u "scripts/check.py" --strict'), ['scripts/check.py'])
    assert.deepEqual(executedScriptsInCommand('python -c "print(\'verify_ppt.py\')"'), [])
    assert.deepEqual(executedScriptsInCommand('node -e "console.log(\'a.js\')"'), [])
    assert.deepEqual(executedScriptsInCommand('pwsh -NoProfile -File ./verify.ps1'), ['./verify.ps1'])

    const events = eventsOf(
      [
        { name: 'write', args: { path: 'verify_ppt.py' }, id: 'w1' },
        { name: 'write', args: { path: 'notes.txt' }, id: 'w2' },
        { name: 'bash', args: { command: 'python verify_ppt.py notes.txt' }, id: 'b1' },
      ],
      [
        { id: 'b1', text: 'Saved：榴见-猫山王产品手册.pptx\nslides: 8', exitCode: 0 },
      ],
    )
    const scan = scanArtifacts({ events, turn: 3, root, previous: [], round: 1 })
    const scriptItem = scan.manifest.find(item => item.path === script)
    const dataItem = scan.manifest.find(item => item.path === data)
    const pptItem = scan.manifest.find(item => item.path === pptx)
    assert.equal(scriptItem?.readback, true, 'running verify_ppt.py with exit 0 certifies verify_ppt.py itself')
    assert.equal(dataItem?.readback, false, 'arguments passed to python script must not be falsely certified as read-back')
    assert.ok(pptItem !== undefined, 'bare CJK filename printed in shell stdout is observed')

    // A non-zero exit code (even with isError: false) must NOT count as read-back.
    const failedEvents = eventsOf(
      [
        { name: 'write', args: { path: 'verify_ppt.py' }, id: 'w1' },
        { name: 'bash', args: { command: 'python verify_ppt.py' }, id: 'b1' },
      ],
      [
        { id: 'b1', text: 'AssertionError', isError: false, exitCode: 1 },
      ],
    )
    const failedScan = scanArtifacts({ events: failedEvents, turn: 3, root, previous: [], round: 1 })
    assert.equal(failedScan.manifest.find(item => item.path === script)?.readback, false)
  } finally { done() }
})

test('gateVerdict handles PDF and PPTX officeRenderCapable diagnostics and visual-read gating', () => {
  const { root, done } = workspace()
  try {
    const pdf = join(root, '手册.pdf')
    writeFileSync(pdf, '%PDF-1.7\n')
    const pdfHash = snapshotFile(pdf).hash
    const pdfManifest = [{ id: 'a1', path: pdf, kind: 'binary', status: 'unreadable', hash: pdfHash, readback: false, relevant: true }]

    const noVision = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash: pdfHash }] },
      { manifest: pdfManifest, writes: [], verifierReads: new Set(), visionCapable: false, officeRenderCapable: false },
    )
    assert.equal(noVision.passed, false)
    assert.equal(noVision.gate.failureClass, 'UNREADABLE_VISUAL')
    assert.match(noVision.reason, /当前验证器模型不支持图像输入/)

    const noKit = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash: pdfHash }] },
      { manifest: pdfManifest, writes: [], verifierReads: new Set(), visionCapable: true, officeRenderCapable: false },
    )
    assert.equal(noKit.passed, false)
    assert.equal(noKit.gate.failureClass, 'UNREADABLE_VISUAL')
    assert.match(noKit.reason, /未提供 Office\/PDF 渲染服务/)

    const unreadPdf = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash: pdfHash }] },
      { manifest: pdfManifest, writes: [], verifierReads: new Set(), visionCapable: true, officeRenderCapable: true },
    )
    assert.equal(unreadPdf.passed, false)
    assert.equal(unreadPdf.gate.repairable, true)
    assert.deepEqual(unreadPdf.gate.problems.map(p => p.code), ['VERIFIER_NOT_READ'])

    const readPdf = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash: pdfHash }] },
      { manifest: pdfManifest, writes: [], verifierReads: new Set(['a1']), visionCapable: true, officeRenderCapable: true },
    )
    assert.equal(readPdf.passed, true)

    // PPTX with officeRenderCapable requires visual render unless rendering failed on the host.
    const pptx = join(root, '手册.pptx')
    makeZip(pptx, [['ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Hello</a:t></a:r></a:p></p:sld>']])
    const pptHash = snapshotFile(pptx).hash
    const pptManifest = [{ id: 'a2', path: pptx, kind: 'document', status: 'fresh', hash: pptHash, readback: true, relevant: true }]
    const textOnlyPpt = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a2', hash: pptHash }] },
      { manifest: pptManifest, writes: [], verifierReads: new Set(['a2']), visionCapable: true, officeRenderCapable: true, verifierVisualReads: new Set() },
    )
    assert.equal(textOnlyPpt.passed, false)
    assert.equal(textOnlyPpt.gate.repairable, true)
    assert.match(textOnlyPpt.reason, /尚未由视觉验证器渲染查看幻灯片排版/)

    const renderedPpt = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a2', hash: pptHash }] },
      { manifest: pptManifest, writes: [], verifierReads: new Set(['a2']), visionCapable: true, officeRenderCapable: true, verifierVisualReads: new Set(['a2']) },
    )
    assert.equal(renderedPpt.passed, true)
  } finally { done() }
})

test('OOXML parsers tolerate self-closing empty tags like <a:p/>, <a:t/>, <row/> and <t/> without tag bleed', () => {
  const { root, done } = workspace()
  try {
    const pptx = join(root, 'selfclose.pptx')
    makeZip(pptx, [
      ['ppt/slides/slide1.xml', '<p:sld><a:p/><a:p><a:r><a:t/><a:t>干净文本</a:t></a:r></a:p></p:sld>'],
    ])
    const pt = readArtifactText(pptx, 1000)
    assert.ok(pt !== undefined)
    assert.ok(pt.text.includes('干净文本'))
    assert.ok(!pt.text.includes('<a:t>'), 'self-closing <a:t/> must not bleed XML tags into extracted text')

    const xlsx = join(root, 'selfclose.xlsx')
    makeZip(xlsx, [
      ['xl/sharedStrings.xml', '<sst><si/><si><t/><t>真实单元格</t></si></sst>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="inlineStr"><is><t/><t>内联值</t></is></c><c r="C2" t="s"><v>0</v></c></row></sheetData></worksheet>'],
    ])
    const xt = readArtifactText(xlsx, 1000)
    assert.ok(xt !== undefined)
    assert.ok(xt.text.includes('A2:真实单元格'))
    assert.ok(xt.text.includes('B2:内联值'))
    assert.ok(!xt.text.includes('C2:'), 'self-closing <si/> at index 0 resolves to empty without shifting index 1')
    assert.ok(!xt.text.includes('<t>'), 'self-closing <t/> must not bleed XML tags into extracted cells')
  } finally { done() }
})

test('scanArtifacts allocates unique monotonic IDs after deletion, preserves stale status, and drops deleted writes', () => {
  const { root, done } = workspace()
  try {
    const f1 = join(root, 'a-temp.txt')
    const f2 = join(root, 'b-keep.txt')
    const f3 = join(root, 'c-new.txt')
    writeFileSync(f1, 'tmp')
    writeFileSync(f2, 'keep-v1')
    const round1 = scanArtifacts({
      events: [
        { seq: 1, type: 'turn/start', data: { turn: 1 } },
        { seq: 2, type: 'tool/call', data: { name: 'write', callId: 'w1', arguments: JSON.stringify({ path: 'a-temp.txt' }) } },
        { seq: 3, type: 'tool/call', data: { name: 'write', callId: 'w2', arguments: JSON.stringify({ path: 'b-keep.txt' }) } },
        { seq: 4, type: 'tool/call', data: { name: 'read', callId: 'r1', arguments: JSON.stringify({ path: 'b-keep.txt' }) } },
        { seq: 5, type: 'turn/end', data: { turn: 1 } },
      ],
      turn: 1, root, previous: [], anchor: '', carried: [], focus: '', round: 1,
    })
    assert.deepEqual(round1.manifest.map(i => i.id).sort(), ['a1', 'a2'])
    const keepId = round1.manifest.find(i => i.path === f2).id

    // Round 2: delete a-temp.txt via apply_patch, modify b-keep.txt externally (stale), write c-new.txt + failed write d-fail.txt
    rmSync(f1)
    writeFileSync(f2, 'keep-v2-external')
    writeFileSync(f3, 'new-content')
    const round2 = scanArtifacts({
      events: [
        { seq: 10, type: 'turn/start', data: { turn: 2 } },
        { seq: 11, type: 'tool/call', data: { name: 'apply_patch', callId: 'p1', arguments: JSON.stringify({ patch: '*** Delete File: a-temp.txt\n' }) } },
        { seq: 12, type: 'tool/call', data: { name: 'write', callId: 'w3', arguments: JSON.stringify({ path: 'c-new.txt' }) } },
        { seq: 13, type: 'tool/call', data: { name: 'write', callId: 'w4', arguments: JSON.stringify({ path: 'd-fail.txt' }) } },
        { seq: 14, type: 'tool/result', data: { callId: 'w4', message: { toolCallId: 'w4', isError: true, content: [{ type: 'text', text: 'permission denied' }] } } },
        { seq: 15, type: 'turn/end', data: { turn: 2 } },
      ],
      turn: 2, root, previous: round1.manifest, anchor: '', carried: [], focus: '', round: 2,
    })
    const ids = round2.manifest.map(i => i.id)
    assert.equal(new Set(ids).size, ids.length, 'manifest IDs must never collide after deletion')
    assert.equal(round2.manifest.find(i => i.path === f2).id, keepId)
    assert.equal(round2.manifest.find(i => i.path === f2).status, 'stale')
    assert.equal(round2.manifest.find(i => i.path === f2).readback, false)
    assert.equal(round2.writes.some(w => w.path.endsWith('a-temp.txt')), false, 'apply_patch delete is never a write')
    assert.equal(round2.writes.some(w => w.path.endsWith('d-fail.txt')), false, 'failed write call is ignored')

    // Round 3: untouched stale file MUST stay stale (never laundered to fresh!)
    const round3 = scanArtifacts({
      events: [
        { seq: 20, type: 'turn/start', data: { turn: 3 } },
        { seq: 21, type: 'turn/end', data: { turn: 3 } },
      ],
      turn: 3, root, previous: round2.manifest, anchor: '', carried: [], focus: '', round: 3,
    })
    assert.equal(round3.manifest.find(i => i.path === f2).status, 'stale', 'stale status must persist across untouched rounds')
    assert.equal(round3.manifest.find(i => i.path === f2).readback, false)
  } finally { done() }
})

test('readArtifactSlice handles 0-byte files cleanly, and gateVerdict distinguishes REF_MISSING and humanConfirmedIds', () => {
  const { root, done } = workspace()
  try {
    const empty = join(root, 'empty.txt')
    writeFileSync(empty, '')
    const slice = readArtifactSlice(empty, { offset: 0, limit: 4000 })
    assert.ok(slice !== undefined)
    assert.equal(slice.empty, true)
    assert.equal(slice.eof, false)
    assert.match(slice.text, /空文件/)

    const deletedImg = join(root, 'gone.png')
    const missingGate = gateVerdict(
      { passed: true, reason: 'ok', artifactRefs: [{ id: 'a1', hash: '12345678' }] },
      { manifest: [{ id: 'a1', path: deletedImg, kind: 'image', status: 'missing', hash: '12345678', readback: false, relevant: true }], writes: [] },
    )
    assert.equal(missingGate.passed, false)
    assert.ok(missingGate.gate.problems.some(p => p.code === 'REF_MISSING'))
    assert.equal(missingGate.gate.failureClass, 'EVIDENCE_GAP', 'deleted image is EVIDENCE_GAP, not UNREADABLE_VISUAL')

    const liveImg = join(root, 'poster.png')
    writeFileSync(liveImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))
    const imgHash = snapshotFile(liveImg).hash
    const confirmedGate = gateVerdict(
      { passed: true, reason: '人工已确认', artifactRefs: [{ id: 'a1', hash: imgHash }] },
      {
        manifest: [{ id: 'a1', path: liveImg, kind: 'image', status: 'unreadable', hash: imgHash, readback: false, relevant: true }],
        writes: [{ path: liveImg, seq: 1 }],
        visionCapable: false,
        humanConfirmedIds: new Set(['a1']),
      },
    )
    assert.equal(confirmedGate.passed, true, 'human-confirmed unchanged visual artifact clears gateVerdict')
  } finally { done() }
})

test('OOXML strips DOCX deleted runs, preserves PPTX line breaks, strips XLSX phonetic ruby, and checks multiline commands', () => {
  const { root, done } = workspace()
  try {
    const docx = join(root, 'tracked.docx')
    makeZip(docx, [
      ['word/document.xml', '<w:document><w:body><w:p><w:r><w:t>保留文字</w:t></w:r><w:del><w:r><w:delText>已删文字</w:delText></w:r></w:del></w:p></w:body></w:document>'],
    ])
    const dt = readArtifactText(docx, 1000)
    assert.ok(dt.text.includes('保留文字'))
    assert.ok(!dt.text.includes('已删文字'), 'DOCX <w:del> tracked deletions must be excluded')

    const pptx = join(root, 'breaks.pptx')
    makeZip(pptx, [
      ['ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>第一行</a:t></a:r><a:br/><a:r><a:t>第二行</a:t></a:r></a:p></p:sld>'],
    ])
    const pt = readArtifactText(pptx, 1000)
    assert.ok(pt.text.includes('第一行\n第二行'), 'PPTX <a:br/> must produce a newline')

    const xlsx = join(root, 'ruby.xlsx')
    makeZip(xlsx, [
      ['xl/sharedStrings.xml', '<sst><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>'],
      ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v xml:space="preserve">0</v></c></row></sheetData></worksheet>'],
    ])
    const xt = readArtifactText(xlsx, 1000)
    assert.ok(xt.text.includes('A1:東京'))
    assert.ok(!xt.text.includes('トウキョウ'), 'XLSX <rPh> phonetic ruby text must be stripped')

    assert.equal(isVerificationCommand('cd sub\nnpm test'), true, 'multiline command containing verification runner is detected')
    assert.equal(withinRoot(root, join(root, 'nonexistent', 'child.txt')), true)
    assert.equal(withinRoot(root, join(root, '..', 'outside-new.txt')), false)
  } finally { done() }
})
