import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSidecarStore } from '../sidecar.js'

const failure = code => Object.assign(new Error(code), { code })

for (const fault of ['open', 'partial-write', 'flush', 'close', 'EBUSY', 'EPERM', 'EACCES']) {
  test(`failed JSON commit retains the last complete snapshot: ${fault}`, t => {
    const root = fs.mkdtempSync(join(tmpdir(), 'gi-storage-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const home = () => root
    const clean = createSidecarStore({ home })
    const args = ['contracts', 'g']
    assert.equal(clean.writeSidecar(...args, { revision: 1 }, 's'), true)
    const target = clean.sidecarPath(...args, 's')
    const original = fs.readFileSync(target)
    const io = { ...fs }
    if (fault === 'open') io.openSync = () => { throw failure('EACCES') }
    if (fault === 'partial-write') io.writeFileSync = (fd) => {
      fs.writeFileSync(fd, '{"re'); throw failure('ENOSPC')
    }
    if (fault === 'flush') io.fsyncSync = () => { throw failure('EIO') }
    if (fault === 'close') io.closeSync = fd => { fs.closeSync(fd); throw failure('EIO') }
    if (['EBUSY', 'EPERM', 'EACCES'].includes(fault)) io.renameSync = () => { throw failure(fault) }
    const store = createSidecarStore({ home, io })
    assert.equal(store.writeSidecar(...args, { revision: 2 }, 's'), false)
    assert.deepEqual(fs.readFileSync(target), original)
    assert.deepEqual(fs.readdirSync(join(root, 'contracts')), ['s__g.json'])
    assert.equal(clean.readSidecar(...args, 's').revision, 1)
    assert.equal(clean.writeSidecar(...args, { revision: 2 }, 's'), true)
    assert.equal(clean.readSidecar(...args, 's').revision, 2)
  })
}
test('legacy fallback is for missing scoped files, not corruption, read errors or a mismatched stamp', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'gi-storage-legacy-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = () => root
  const store = createSidecarStore({ home })
  assert.equal(store.writeSidecar('contracts', 'g', { old: true }), true)
  assert.deepEqual(store.readSidecar('contracts', 'g', 's'), { old: true })
  const path = store.sidecarPath('contracts', 'g', 's')
  fs.writeFileSync(path, '{')
  assert.equal(store.readSidecar('contracts', 'g', 's'), undefined)
  fs.writeFileSync(path, JSON.stringify({ sessionId: 'other', decision: true }))
  assert.equal(store.readSidecar('contracts', 'g', 's'), undefined)
  const io = { ...fs, readFileSync: (p, ...args) => {
    if (p === path) throw failure('EACCES')
    return fs.readFileSync(p, ...args)
  } }
  assert.equal(createSidecarStore({ home, io }).readSidecar('contracts', 'g', 's'), undefined)
})
