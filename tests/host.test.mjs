/**
 * Host-side smoke test: loads index.js against mocked DSH packages and a
 * minimal cordis context, then exercises the completion guard.
 * Run with: `node --test tests/host.test.mjs`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

// --- fake DSH installation so createRequire resolves our stubs --------------
const root = mkdtempSync(join(tmpdir(), 'gi-host-'))
process.env.DSH_GOAL_ITERATION_HOME = join(root, 'goal-home')
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fake-dsh' }))
const scope = join(root, 'node_modules', '@deepseek-ai')
mkdirSync(join(scope, 'schemastery'), { recursive: true })
mkdirSync(join(scope, 'dsh-llm'), { recursive: true })
mkdirSync(join(scope, 'cosmokit'), { recursive: true })

writeFileSync(join(scope, 'schemastery', 'package.json'), JSON.stringify({
  name: '@deepseek-ai/schemastery', main: 'index.js',
}))
// Every schema call is the same chainable no-op: the loader validates config,
// this test only needs the module-level schema construction to not throw.
writeFileSync(join(scope, 'schemastery', 'index.js'), `
const any = new Proxy(function () {}, {
  get(_t, key) { return key === 'default' ? (v) => any : any },
  apply() { return any },
})
const z = { object: () => any, boolean: () => any, string: () => any, number: () => any }
module.exports = z
module.exports.default = z
`)

writeFileSync(join(scope, 'dsh-llm', 'package.json'), JSON.stringify({
  name: '@deepseek-ai/dsh-llm', main: 'index.js',
}))
writeFileSync(join(scope, 'dsh-llm', 'index.js'), `
module.exports = {
  createUserMessage: (input) => ({ id: 'm1', ...input }),
  createAssistantMessage: (input) => ({ id: 'm2', ...input }),
  createToolResultMessage: (input) => ({ id: 'm3', ...input }),
}
`)

writeFileSync(join(scope, 'cosmokit', 'package.json'), JSON.stringify({
  name: '@deepseek-ai/cosmokit', main: 'index.js',
}))
// A volatile field parses into a reference holding `get()`; that is all the
// plugin reads, so the stub recognises the same shape.
writeFileSync(join(scope, 'cosmokit', 'index.js'), `
module.exports = {
  isVolatile: (value) => value !== null && typeof value === 'object' && typeof value.get === 'function',
}
`)

process.env.DSH_INSTALL_DIR = root
const mod = await import(pathToFileURL(join(process.cwd(), 'index.js')).href)

test('plugin exposes the expected loader surface', () => {
  assert.equal(mod.name, 'goal-iteration')
  for (const service of ['agents', 'goals', 'llm', 'tools', 'systemPrompt']) {
    assert.ok(mod.inject.includes(service), `missing inject: ${service}`)
  }
  assert.equal(typeof mod.apply, 'function')
  assert.ok(mod.Config !== undefined)
})

test('askUserMax defaults to 3 in both the loader schema and resolveConfig', async () => {
  const host = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  const line = host.match(/^\s*askUserMax: z\.number\(\).*$/m)?.[0] ?? ''
  assert.match(line, /\.default\(3\)/, 'the loader schema default is 3')
  const { resolveConfig } = await import(pathToFileURL(join(process.cwd(), 'logic.js')).href)
  assert.equal(resolveConfig({}).askUserMax, 3, 'the runtime fallback matches the loader default')
  assert.equal(resolveConfig({ askUserMax: 1 }).askUserMax, 1, 'an explicit budget is not replaced by the default')
})

/** A context whose services record what the plugin registers on them. */
function harness() {
  const seen = { sections: [], guards: [], listeners: new Map() }
  const goals = new Map()
  const ctx = {
    logger: { warn() {} },
    inject(_names, cb) { cb({ effect(fn) { fn(); return () => {} } }) },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    // A section registered here is a *global* one: every conversation would
    // carry it. The plugin must never use this.
    systemPrompt: { section(section) { seen.sections.push(section); return () => {} } },
    tools: { guard(guard) { seen.guards.push(guard); return () => {} } },
    on(type, fn) { seen.listeners.set(type, fn); return () => {} },
    agents: { get() { return undefined }, list: () => seen.agents },
    goals: { get(agent) { if (!goals.has(agent)) throw new Error('not a live agent'); return goals.get(agent) } },
  }
  seen.goals = goals
  seen.agents = []
  /** A live agent with its own context, as `agent/created` would hand over. */
  seen.agent = () => {
    const agent = { ctx: { systemPrompt: { section(section) { (agent.sections ??= []).push(section); return () => { agent.disposed = true } } } } }
    seen.agents.push(agent)
    return agent
  }
  return { ctx, seen }
}

test('apply arms the authority section per agent and nothing globally', () => {
  const { ctx, seen } = harness()
  const agent = seen.agent()
  seen.goals.set(agent, { id: 'g1', phase: 'active', activation: 'armed' })

  mod.apply(ctx, {})

  // The rules only exist where a goal is running: no global section at all.
  assert.equal(seen.sections.length, 0)
  assert.equal(agent.sections.length, 1)
  const section = agent.sections[0]
  assert.equal(section.name, 'goal-iteration:authority')
  assert.equal(section.order, 550)
  assert.equal(typeof section.text, 'function')
  // Resolved when the prompt is assembled, from that agent's own goal.
  assert.ok(section.text().includes('complete'))
  // The text and the guard share one predicate: an active goal is locked even
  // when the host left it disarmed (aborted / capped / restarted round).
  seen.goals.set(agent, { id: 'g1', phase: 'active', activation: 'disarmed' })
  assert.ok(section.text().includes('complete'))
  seen.goals.set(agent, { id: 'g1', phase: 'paused', activation: 'disarmed' })
  assert.equal(section.text(), '')
  seen.goals.delete(agent)
  assert.equal(section.text(), '')
  assert.equal(seen.guards.length, 1)
  assert.ok(seen.listeners.has('session/event'))
  assert.ok(seen.listeners.has('agent/created'))
  assert.ok(seen.listeners.has('agent/disposed'))
})

test('an agent created later is armed; a disposed one is disarmed', () => {
  const { ctx, seen } = harness()
  const early = seen.agent()
  seen.goals.set(early, { id: 'g1', phase: 'active', activation: 'armed' })
  mod.apply(ctx, {})
  assert.equal(early.sections.length, 1)

  const late = seen.agent()
  seen.goals.set(late, { id: 'g2', phase: 'active', activation: 'armed' })
  seen.listeners.get('agent/created')({ agent: late })
  assert.equal(late.sections.length, 1)
  assert.ok(late.sections[0].text().includes('complete'))

  // Arming twice must not stack a second section with the same name.
  seen.listeners.get('agent/created')({ agent: late })
  assert.equal(late.sections.length, 1)

  seen.listeners.get('agent/disposed')({ agent: late })
  assert.equal(late.disposed, true)
  // Re-arming after disposal (a fresh agent object, same slot) is allowed.
  seen.listeners.get('agent/created')({ agent: late })
  assert.equal(late.sections.length, 2)
})

test('an agent without a prompt service is skipped, not a load failure', () => {
  const { ctx, seen } = harness()
  const bare = {}
  seen.agents.push(bare)
  mod.apply(ctx, {})
  seen.listeners.get('agent/created')({ agent: bare })
  assert.equal(seen.sections.length, 0)
})

test('the guard reserves completion and pause, and tolerates odd targets', () => {
  const seen = { guards: [] }
  const ctx = {
    logger: { warn() {} },
    inject(_n, cb) { cb({ effect(fn) { fn(); return () => {} } }) },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    systemPrompt: { section() { return () => {} } },
    tools: { guard(g) { seen.guards.push(g); return () => {} } },
    on() { return () => {} },
    agents: { get() { return undefined } },
    goals: { get() { throw new Error('not a live agent') } },
  }
  mod.apply(ctx, {})
  const guard = seen.guards[0]

  // Unrelated tools are never touched.
  assert.equal(guard({ name: 'bash' }), undefined)
  // A goal lookup that throws (non-live agent) must not break tool dispatch.
  assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'complete' } }), undefined)

  ctx.goals.get = () => ({ id: 'g1', phase: 'active', activation: 'armed' })
  const denied = guard({ name: 'update_goal', agent: {}, arguments: { action: 'complete' } })
  assert.equal(typeof denied?.reason, 'string')
  assert.equal(denied.info.code, 'GOAL_COMPLETION_RESERVED')
  assert.ok(guard({ name: 'update_goal', agent: {}, arguments: { action: 'pause' } }) !== undefined)
  // Blocking is honest reporting; it stays allowed.
  assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'blocked' } }), undefined)
  // The completion lock is `phase === 'active'`, not `activation === 'armed'`:
  // a host that aborted, capped or restarted a round leaves the goal active but
  // disarmed, and that is exactly the state a model could close un-audited.
  for (const activation of ['disarmed', 'armed', undefined]) {
    ctx.goals.get = () => ({ id: 'g1', phase: 'active', activation })
    assert.ok(
      guard({ name: 'update_goal', agent: {}, arguments: { action: 'complete' } }) !== undefined,
      `complete must be reserved while the goal is active (activation=${activation})`,
    )
    assert.ok(
      guard({ name: 'update_goal', agent: {}, arguments: { action: 'pause' } }) !== undefined,
      `pause must be reserved while the goal is active (activation=${activation})`,
    )
    // An ordinary anchor edit inside the round is not a lifecycle decision.
    assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'edit', objective: 'x' } }), undefined)
  }
  // A goal the person parked (or that already finished) is theirs again.
  for (const phase of ['paused', 'blocked', 'complete']) {
    ctx.goals.get = () => ({ id: 'g1', phase, activation: 'disarmed' })
    assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'complete' } }), undefined)
    assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'pause' } }), undefined)
  }
})

test('enabled: false turns off the completion guard, the authority text and the goal hooks', () => {
  const seen = { guards: [], listeners: new Map(), sections: [] }
  const ctx = {
    logger: { warn() {} },
    inject(_n, cb) { cb({ effect(fn) { fn(); return () => {} } }) },
    effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    systemPrompt: { section() { return () => {} } },
    tools: { guard(g) { seen.guards.push(g); return () => {} } },
    on(type, fn) { seen.listeners.set(type, fn); return () => {} },
    agents: { get() { return undefined } },
    goals: { get() { return { id: 'g1', phase: 'active', activation: 'armed' } }, edit() { throw new Error('goal must not be edited while disabled') } },
  }
  mod.apply(ctx, { enabled: false })
  const guard = seen.guards[0]
  assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'complete' } }), undefined)
  assert.equal(guard({ name: 'update_goal', agent: {}, arguments: { action: 'pause' } }), undefined)
  // The turn-end and goal-change hooks must not audit or rewrite the goal.
  seen.listeners.get('goal/changed')({ agent: { session: { id: 's1' } }, change: { operation: 'create', goal: { id: 'g1', revision: 1, objective: 'x' } } })
  seen.listeners.get('session/event')({ id: 's1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  // The per-agent authority section is empty while disabled.
  const agent = { ctx: { systemPrompt: { section(section) { seen.sections.push(section); return () => {} } } } }
  seen.listeners.get('agent/created')({ agent })
  assert.equal(seen.sections[0].text(), '')
})

test('the configuration page binds exactly the hot-editable fields, and nothing that does not exist', () => {
  // A volatile field can change while the plugin stays mounted, which is the
  // only kind the Plugins page may edit; a page that bound a non-volatile field
  // would remount the plugin on every save, and one that bound a missing key
  // would write into nothing.
  const host = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  const schema = host.slice(host.indexOf('export const Config = z.object({'), host.indexOf('})', host.indexOf('export const Config = z.object({')))
  const keys = [...schema.matchAll(/^\s+([A-Za-z]+): (z\.[a-z]+\(\).*)$/gm)]
  const all = keys.map((match) => match[1])
  const volatile = keys.filter((match) => match[2].includes('.volatile()')).map((match) => match[1]).sort()
  assert.ok(all.length >= 8, `schema keys found: ${all.join(', ')}`)
  assert.ok(all.includes('diagMaxBytes') && !volatile.includes('diagMaxBytes'))

  const client = readFileSync(join(process.cwd(), 'client.js'), 'utf8')
  const bound = [...new Set([...client.matchAll(/path: \['([A-Za-z]+)'\]/g)].map((match) => match[1]))].sort()
  assert.deepEqual(bound, volatile)
  for (const key of bound) assert.ok(all.includes(key), `page binds a field the schema does not have: ${key}`)
})

test('loads the host packages from the CLI entry when DSH_INSTALL_DIR is absent', async () => {
  const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  mkdirSync(dirname(cli), { recursive: true })
  writeFileSync(cli, '')
  const previousArgv = process.argv[1]
  const previousInstall = process.env.DSH_INSTALL_DIR
  try {
    process.argv[1] = cli
    delete process.env.DSH_INSTALL_DIR
    const fresh = await import(`${pathToFileURL(join(process.cwd(), 'index.js')).href}?host-anchor-no-env`)
    assert.equal(fresh.name, 'goal-iteration')
    assert.equal(typeof fresh.apply, 'function')
    assert.ok(fresh.Config !== undefined)
  } finally {
    process.argv[1] = previousArgv
    if (previousInstall === undefined) delete process.env.DSH_INSTALL_DIR
    else process.env.DSH_INSTALL_DIR = previousInstall
  }
})

test('every parking exit goes through the single parkGoal helper', () => {
  // Once upon a time six exits each composed the objective, edited the goal
  // and paused it in their own slightly different way. The invariant now: the
  // actual pause lives in exactly one function, and every direct stop calls it.
  const host = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  const pauses = host.match(/ctx\.goals\.pause\(/g) ?? []
  assert.equal(pauses.length, 1, 'ctx.goals.pause must be called from one place only')
  const helperAt = host.indexOf('function parkGoal(agent, goal, spec = {})')
  const pauseAt = host.indexOf('ctx.goals.pause(')
  assert.ok(helperAt >= 0 && pauseAt > helperAt, 'the single pause lives inside parkGoal')
  // Direct stops: broken round, over-budget anchor, applyVerdict stop branch,
  // verifier failure. (Question-shaped stops go through applyVerdict, which
  // ends in its stop branch.)
  const calls = host.match(/parkGoal\(agent,/g) ?? []
  assert.ok(calls.length >= 4, `expected >= 4 parkGoal call sites, found ${calls.length}`)
  assert.equal(host.includes('editGoal(agent, current, parkPatch(current, objective))'), false,
    'no leftover direct edit+pause path in the stop branch')
})

test('contract and criterion question parks share one forced-stop verdict helper', () => {
  const host = readFileSync(join(process.cwd(), 'index.js'), 'utf8')
  const helperAt = host.indexOf('function questionParkVerdict({')
  assert.ok(helperAt >= 0, 'the shared questionParkVerdict helper exists')
  assert.equal((host.match(/= questionParkVerdict\(\{/g) ?? []).length, 2, 'both question parks call the helper')
  const contractAt = host.indexOf('function parkContractAmbiguity(')
  const disputeAt = host.indexOf('function parkCriterionDispute(')
  const servicesAt = host.indexOf('let defaultModel', disputeAt)
  assert.ok(contractAt > helperAt && disputeAt > contractAt && servicesAt > disputeAt, 'helper and both parks are locatable')
  for (const [label, start, end] of [
    ['parkContractAmbiguity', contractAt, disputeAt],
    ['parkCriterionDispute', disputeAt, servicesAt],
  ]) {
    const body = host.slice(start, end)
    assert.ok(body.includes('= questionParkVerdict({'), `${label} builds its forced-stop verdict through the shared helper`)
    assert.equal(body.includes('forcePark: true'), false, `${label} no longer hand-builds the repeated verdict`)
  }
})
