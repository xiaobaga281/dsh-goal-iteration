/** Cross-check the real host goal fold against the installed plugin's projection.
 * Plain node: set DSH_INSTALL_DIR to an unpacked host package root.
 * Packaged desktop: use the desktop executable solely as Node (ELECTRON_RUN_AS_NODE=1).
 * Verified host releases: 0.3.0-rc.4 and 0.4.0-alpha.1. --require-host makes an
 * unavailable or unverified host a nonzero CI result.
 * No model, live DSH profile or running application is used.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { emptyRounds, foldRounds, roundsView } from '../logic.js'

const VERIFIED_HOST_VERSIONS = new Set(['0.3.0-rc.4', '0.4.0-alpha.1'])

function main() {
  const bases = [
    process.env.DSH_INSTALL_DIR && join(resolve(process.env.DSH_INSTALL_DIR), 'package.json'),
    process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'),
    import.meta.url,
  ].filter(Boolean)
  let host, version
  for (const base of bases) {
    const req = createRequire(base)
    try { version = req('@deepseek-ai/dsh-goal/package.json').version }
    catch (error) { if (error?.code === 'MODULE_NOT_FOUND') continue; throw error }
    if (!VERIFIED_HOST_VERSIONS.has(version)) continue
    host = req('@deepseek-ai/dsh-goal')
    break
  }
  if (!host) {
    console.log(`SKIP: official @deepseek-ai/dsh-goal@0.3.0-rc.4 or 0.4.0-alpha.1 missing (found: ${version ?? 'none'}); no host compatibility claim.`)
    if (process.argv.includes('--require-host')) process.exitCode = 1
    return
  }
  const events = readFileSync(new URL('../tests/fixtures/host-admission.jsonl', import.meta.url), 'utf8')
    .trim().split(/\r?\n/).map(line => JSON.parse(line))
  const phases = [], rounds = []
  let projection = emptyRounds()
  for (let n = 0; n < events.length; n++) {
    const e = events[n], current = host.foldGoal(events.slice(0, n + 1))
    projection = foldRounds(projection, e)
    const view = roundsView(projection)
    assert.equal(view.goalId, current.goal?.id, `goal identity at seq ${e.seq}`)
    assert.equal(view.roundsStarted, current.roundsStarted, `admitted rounds at seq ${e.seq}`)
    if (e.type === 'goal/change') phases.push(current.goal.phase)
    if (e.type === 'user/message') rounds.push(current.roundsStarted)
  }
  assert.deepEqual(phases, ['active', 'active', 'paused', 'active', 'complete'])
  assert.deepEqual(rounds, [1, 2])
  // Control: a new round cannot start with a pre-pause revision.
  const bad = structuredClone(events)
  bad.find(e => e.data.source?.round === 2).data.source.revision = 1
  assert.throws(() => host.foldGoal(bad), /not the next admitted round/)
  console.log(`PASS: official goal fold ${version}; ${events.length} event prefixes agree with plugin; paused -> resumed -> completed; stale revision rejected.`)
}
main()
