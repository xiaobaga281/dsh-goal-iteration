/**
 * The round projection: the fold over the session log that the Host runs once
 * and the browser row reads. Also the two corrections the Host makes to a goal
 * it does not own — the round budget at creation, and a parked objective at
 * resume — because both are decided from the same events.
 * Run with: `node --test tests/projection.test.mjs`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  MARK,
  PARK,
  composeObjective,
  composeVerdict,
  parseObjective,
  parseVerdict,
  quoteAnchor,
  unparkObjective,
  emptyRounds,
  foldRounds,
  roundsView,
  cachedRoundsView,
  newestRound,
  roundOfTurn,
  roundsStateSchema,
  roundsViewSchema,
} from '../logic.js'

// Tests must not append to the real decision trail in the user's ~/.dsh.
process.env.DSH_GOAL_ITERATION_DIAG = '0'
process.env.DSH_GOAL_ITERATION_HOME = mkdtempSync(join(tmpdir(), 'gi-projection-home-'))

// --- fake DSH installation so createRequire resolves our stubs --------------
const root = mkdtempSync(join(tmpdir(), 'gi-projection-'))
writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fake-dsh' }))
const scope = join(root, 'node_modules', '@deepseek-ai')
for (const [name, body] of [
  ['schemastery', `
const any = new Proxy(function () {}, {
  get(_t, key) { return key === 'default' ? (v) => any : any },
  apply() { return any },
})
const z = { object: () => any, boolean: () => any, string: () => any, number: () => any }
module.exports = z
module.exports.default = z
`],
  ['dsh-llm', 'module.exports = { createUserMessage: (input) => ({ id: "m1", ...input }) }\n'],
  ['cosmokit', `
module.exports = {
  isVolatile: (value) => value !== null && typeof value === 'object' && typeof value.get === 'function',
}
`],
]) {
  mkdirSync(join(scope, name), { recursive: true })
  writeFileSync(join(scope, name, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, main: 'index.js' }))
  writeFileSync(join(scope, name, 'index.js'), body)
}
process.env.DSH_INSTALL_DIR = root
const mod = await import(pathToFileURL(join(process.cwd(), 'index.js')).href)

const ANCHOR = '把 dashboard 的 12 个指标全部接上真实数据源'
/** A clause of the anchor a well-behaved verifier quotes back. */
const HIT = '12 个指标全部接上真实数据源'
const GOAL = 'goal-1'
const outcome = (turn, kind = 'failed', revision = 3) => ({ kind, audit: { goalId: GOAL, turn, revision } })

/** One goal as the Host hands it to a `goal/changed` listener. */
const goalOf = (patch = {}) => ({
  id: GOAL,
  revision: 3,
  objective: ANCHOR,
  phase: 'active',
  activation: 'armed',
  maxGoalRounds: 8,
  roundsStarted: 0,
  ...patch,
})

/** A goal round opening message, the way the driver writes it. */
const goalMessage = (round, revision, turn, objective) => ({
  seq: 10 + turn,
  type: 'user/message',
  data: { turn, source: { kind: 'goal', goalId: GOAL, round, revision }, content: [{ type: 'text', text: objective }] },
})

/** A goal mutation, the way the goal service writes it. */
const goalChange = (operation, objective, patch = {}) => ({
  seq: 40,
  type: 'goal/change',
  data: { kind: 'goal/change', operation, goal: goalOf({ objective, ...patch }) },
})

const ended = (turn, kind = 'completed') => ({ seq: 50, type: 'turn/end', data: { turn, reason: { kind } } })

/** Fold a list of events, the way the Host casts a projection. */
const foldAll = (events) => events.reduce((state, event) => foldRounds(state, event), emptyRounds())

// ---- the fold -------------------------------------------------------------

test('a round is folded from the message that opens it, and closed by its turn', () => {
  const state = foldAll([
    { seq: 1, type: 'goal/change', data: { kind: 'goal/change', operation: 'create', goal: goalOf({ revision: 1 }) } },
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
  ])
  assert.equal(state.goalId, GOAL)
  assert.equal(state.roundsStarted, 1)
  assert.equal(state.turn, 1)
  assert.deepEqual(state.rounds.map((round) => [round.round, round.turn, round.ended]), [[1, 1, 'completed']])
  // The plugin writes the budget into a fresh goal before round one starts, so
  // revision 2 is exactly what round one runs on. That edit is no re-aim: the
  // round folds into the same record it would have made without it.
  const synced = foldAll([
    { seq: 1, type: 'goal/change', data: { kind: 'goal/change', operation: 'create', goal: goalOf({ revision: 1 }) } },
    { seq: 1.5, type: 'goal/change', data: { kind: 'goal/change', operation: 'edit', goal: goalOf({ revision: 2 }) } },
    goalMessage(1, 2, 1, ANCHOR),
  ])
  assert.deepEqual(synced.rounds, [{ goalId: GOAL, round: 1, turn: 1, ended: '', objective: ANCHOR, verdict: undefined }])
  // Round two is folded from its own message, after round one.
  const later = foldAll([goalMessage(1, 1, 1, ANCHOR), goalMessage(2, 1, 2, ANCHOR)])
  assert.deepEqual(later.rounds.map((round) => [round.round, round.turn]), [[1, 1], [2, 2]])
  // A turn that ends with no round open changes nothing — not even its identity.
  const untouched = emptyRounds()
  assert.equal(foldRounds(untouched, ended(9)), untouched)
  assert.deepEqual(roundsView(untouched), { goalId: '', roundsStarted: 0, rounds: [] })
  assert.equal(newestRound(state).round, 1)
  assert.equal(roundOfTurn(state, 1).ended, 'completed')
  assert.equal(roundOfTurn(state, 7), undefined)
})

test('a create_goal turn that never iterates folds a round 0 for the human turn', () => {
  const passed = composeObjective({
    anchor: ANCHOR,
    verdict: { kind: 'passed', anchorHits: [HIT], reason: '读回通过', route: 'p/b' },
  }, 2000)
  const state = foldAll([
    goalChange('create', ANCHOR),
    ended(1),
  ])
  assert.deepEqual(state.rounds.map((round) => [round.round, round.turn, round.ended]), [[0, 1, 'completed']])
  assert.equal(state.initial, false)
  assert.equal(newestRound(state), undefined)
  assert.equal(roundOfTurn(state, 1).round, 0)

  const done = foldRounds(state, goalChange('complete', passed))
  const view = roundsView(done)
  assert.deepEqual(view.rounds.map((round) => [round.round, round.turn, round.ended]), [[0, 1, 'completed']])
  assert.equal(view.rounds[0].verdict.kind, 'passed')
  assert.equal(view.rounds[0].landed, true)

  const back = roundsStateSchema.parse(JSON.parse(JSON.stringify(done)))
  assert.equal(back.initial, false)
  assert.deepEqual(roundsView(back), view)
})

test('a /goal command keeps round 1 and never invents round 0', () => {
  const state = foldAll([
    goalChange('create', ANCHOR),
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
  ])
  assert.deepEqual(state.rounds.map((round) => [round.round, round.turn, round.ended]), [[1, 1, 'completed']])
  assert.equal(state.initial, false)
})

test('a create_goal that iterates keeps round 0 without changing goal-round numbering', () => {
  const B = composeObjective({ anchor: ANCHOR, focus: '下一步', verdict: outcome(1) }, 2000)
  const C = composeObjective({ anchor: ANCHOR, carried: ['x'], focus: '收口', verdict: outcome(2) }, 2000)
  let state = foldAll([goalChange('create', ANCHOR), ended(1)])
  state = foldRounds(state, goalChange('edit', B))
  assert.equal(state.rounds.find((round) => round.round === 0).verdict.kind, 'failed')
  state = foldRounds(state, goalMessage(1, 1, 2, B))
  state = foldRounds(state, ended(2))
  state = foldRounds(state, goalChange('edit', C))
  assert.equal(state.rounds.find((round) => round.round === 1).verdict.kind, 'failed')
  state = foldRounds(state, goalMessage(2, 2, 3, C))
  state = foldRounds(state, ended(3))
  state = foldRounds(state, goalChange('edit', composeObjective({ anchor: ANCHOR, verdict: outcome(3, 'passed') }, 2000)))
  state = foldRounds(state, goalChange('complete', state.objective, { revision: 4 }))
  const view = roundsView(state)
  assert.deepEqual(view.rounds.map((round) => [round.round, round.turn]), [[0, 1], [1, 2], [2, 3]])
  assert.equal(view.rounds[0].verdict.kind, 'failed')
  assert.equal(view.rounds[2].verdict.kind, 'passed')
})

test('landed belongs to the round whose own audit rewrote the objective', () => {
  const next = composeObjective({ anchor: ANCHOR, focus: '接上剩下 9 个指标', verdict: outcome(1) }, 2000)
  const state = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
  ])
  // The audit of round 1 rewrites the objective: round 1 landed, and the fold
  // pairs the verdict with the round that was waiting for one.
  const audited = foldRounds(state, goalChange('edit', next))
  const rows = roundsView(audited)
  assert.equal(rows.rounds[0].landed, true)
  assert.deepEqual(rows.rounds[0].verdict, { kind: 'failed', anchorHits: [], reason: '', route: '' })
  // A pause, a resume and a close leave the objective alone, so none of them
  // can be read as a verdict.
  const paused = foldRounds(foldRounds(audited, goalChange('pause', next)), goalChange('resume', next))
  assert.equal(roundsView(paused).rounds[0].landed, true)
  assert.equal(paused.rounds[0].verdict.kind, 'failed')
  // A close without a recorded verifier result is not a verifier pass.
  const passed = foldRounds(foldRounds(state, goalChange('complete', ANCHOR)), goalChange('complete', ANCHOR))
  assert.equal(roundsView(passed).rounds[0].verdict, undefined)
  const passedObjective = composeObjective({
    anchor: ANCHOR,
    focus: '先接上 3 个核心指标',
    verdict: { kind: 'passed', anchorHits: [HIT], reason: '已逐个读取产物并核对通过', route: 'deepseek/flash' },
  }, 2000)
  const passedWithReason = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
    goalChange('edit', passedObjective),
    goalChange('complete', passedObjective),
  ])
  assert.deepEqual(roundsView(passedWithReason).rounds[0].verdict, {
    kind: 'passed',
    anchorHits: [HIT],
    reason: '已逐个读取产物并核对通过',
    route: 'deepseek/flash',
  })
  // An edit that changes nothing is not a verdict either.
  assert.equal(roundsView(foldRounds(state, goalChange('edit', ANCHOR))).rounds[0].verdict, undefined)
  // The view never carries the objective itself: only numbers and what was said.
  assert.deepEqual(Object.keys(rows.rounds[0]).sort(), ['ended', 'landed', 'round', 'turn', 'verdict'])
})

test('a stopped round never inherits the landing of the round after it', () => {
  // The sequence from the real session this was written against: r2 is stopped
  // by hand, r3 opens on the same objective, r3's audit rewrites it.
  const B = composeObjective({ anchor: ANCHOR, focus: 'v2', verdict: outcome(1) }, 2000)
  const C = composeObjective({ anchor: ANCHOR, carried: ['x'], focus: 'v3', verdict: outcome(3) }, 2000)
  let state = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
    goalChange('edit', B),
    goalMessage(2, 2, 2, B),
    ended(2, 'aborted'),
  ])
  // The park that follows a stopped round carries the ledger, not a verdict.
  state = foldRounds(state, goalChange('edit', composeObjective({ anchor: ANCHOR, carried: ['x'], focus: PARK.stopped + '上面这些就是要接着做的）' }, 2000)))
  state = foldRounds(state, goalChange('pause', state.objective))
  state = foldRounds(state, goalChange('resume', state.objective))
  state = foldRounds(state, goalMessage(3, 3, 3, B))
  state = foldRounds(state, ended(3))
  state = foldRounds(state, goalChange('edit', C))
  const rows = roundsView(state)
  assert.deepEqual(rows.rounds.map((round) => [round.round, round.ended, round.landed]), [
    [1, 'completed', true],
    [2, 'aborted', false],
    [3, 'completed', true],
  ])
  // Round 2 was never audited, so the raise in round 3 cannot be attributed to it.
  assert.equal(rows.rounds[1].verdict, undefined)
  assert.equal(rows.rounds[2].verdict.kind, 'failed')
})

test('a landing survives a later objective that cycles back to the same words', () => {
  const B = composeObjective({ anchor: ANCHOR, focus: '先接上核心指标', verdict: outcome(1) }, 2000)
  // Round 1 lands on B; round 2 opens on B and a human writes the original
  // anchor back. A view that only compares each round with the *latest*
  // objective would now say round 1 never landed, because its text happens to
  // equal the new latest objective.
  const state = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
    goalChange('edit', B),
    goalMessage(2, 2, 2, B),
    ended(2),
    goalChange('edit', ANCHOR),
  ])
  const rows = roundsView(state)
  assert.deepEqual(rows.rounds.map((round) => round.landed), [true, false])
  // The stored fact must also survive the checkpoint schema.
  const back = roundsStateSchema.parse(JSON.parse(JSON.stringify(state)))
  assert.deepEqual(roundsView(back).rounds.map((round) => round.landed), [true, false])
})

test('a parked objective reads back as a stop, and as the error it was', () => {
  const stalled = composeObjective({ anchor: ANCHOR, carried: ['x'], focus: 'v9', notice: `${PARK.stalled}账本已连续 3 轮无变化）`, verdict: outcome(1, 'stopped') }, 2000)
  let state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR), ended(1), goalChange('edit', stalled)])
  assert.deepEqual(roundsView(state).rounds[0].verdict, { kind: 'stopped', anchorHits: [], reason: '', route: '' })
  const broken = composeObjective({ anchor: ANCHOR, focus: PARK.error, notice: `${PARK.verifier}，目标发生错误）`, verdict: outcome(1, 'broken') }, 2000)
  state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR), ended(1), goalChange('edit', broken)])
  assert.deepEqual(roundsView(state).rounds[0].verdict, { kind: 'broken', anchorHits: [], reason: '', route: '' })
  const contractBad = composeObjective({
    anchor: ANCHOR,
    focus: PARK.error,
    notice: `${PARK.contractInvalid}要求 r5 的 quote 不在锚点里；恢复后会重新生成合同）`,
    verdict: { kind: 'contract', anchorHits: [], reason: '合同未通过校验：要求 r5 的 quote 不在锚点里', route: '' },
  }, 2000)
  state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR), ended(1), goalChange('edit', contractBad)])
  assert.equal(roundsView(state).rounds[0].verdict.kind, 'contract', 'a rejected contract projects as its own verdict, not a verifier fault')
  // The anchor clauses, the route and the reason travel in the objective's own
  // verdict segment.
  const withReason = composeObjective({
    anchor: ANCHOR,
    focus: 'v2',
    verdict: { kind: 'failed', anchorHits: [HIT], reason: '证据只有自述，没有产物路径', route: 'deepseek/deepseek-chat' },
  }, 2000)
  state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR), ended(1), goalChange('edit', withReason)])
  assert.deepEqual(roundsView(state).rounds[0].verdict, {
    kind: 'failed',
    anchorHits: [HIT],
    reason: '证据只有自述，没有产物路径',
    route: 'deepseek/deepseek-chat',
  })
})

test('a cleared goal leaves no rows, and a new goal starts its own', () => {
  const state = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
    { seq: 60, type: 'goal/change', data: { kind: 'goal/change', operation: 'clear', cleared: { id: GOAL, revision: 4 } } },
  ])
  assert.deepEqual(state.rounds, [])
  assert.equal(state.goalId, '')
  assert.equal(state.objective, '')
  assert.equal(state.roundsStarted, 0)
  // Only the goal that is live has rows: an old goal's rounds are not carried
  // into the next goal's numbering.
  const replaced = foldAll([
    goalChange('create', ANCHOR),
    goalMessage(1, 1, 1, ANCHOR),
    ended(1),
    goalChange('create', '另一个目标', { id: 'goal-2', revision: 1 }),
  ])
  assert.equal(replaced.goalId, 'goal-2')
  assert.deepEqual(replaced.rounds, [])
  const view = roundsView(replaced)
  // The live goal starts its own numbering; the goal it replaced keeps its rows
  // under `previous` so the history line is not blanked by a second goal.
  assert.equal(view.goalId, 'goal-2')
  assert.equal(view.roundsStarted, 0)
  assert.deepEqual(view.rounds, [])
  assert.equal(view.previous.length, 1)
  assert.equal(view.previous[0].goalId, GOAL)
  assert.equal(view.previous[0].roundsStarted, 1)
  assert.deepEqual(view.previous[0].rounds.map((round) => [round.round, round.turn]), [[1, 1]])
})

test('an event that says nothing about a round returns the very state it was given', () => {
  const state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR)])
  // The Host's projection cache decides "nothing moved" on object identity, so
  // an unrelated event has to hand the same object back.
  for (const event of [
    { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hi' }] } } },
    { seq: 2, type: 'tool/call', data: { name: 'read' } },
    { seq: 3, type: 'todo/write', data: { todos: [] } },
    { seq: 4, type: 'goal/change', data: { operation: 'edit' } },
    { seq: 5, type: 'turn/end', data: { turn: 99 } },
    { seq: 6, type: 'goal/change', data: { kind: 'goal/change', operation: 'edit', goal: { id: GOAL, objective: ANCHOR } } },
  ]) {
    assert.equal(foldRounds(state, event), state, `${event.type} must not copy the state`)
  }
  assert.equal(foldRounds(state, undefined), state)
  // A session without a goal has no round to time: a turn starting there is not
  // a change, and must not make the Host push a view to the browser.
  const blank = emptyRounds()
  assert.equal(foldRounds(blank, { seq: 7, type: 'turn/start', data: { turn: 42 } }), blank)
  // A turn that ended without a reason says nothing about how its round went.
  assert.equal(foldRounds(state, { seq: 8, type: 'turn/end', data: { turn: 1 } }), state)
  // Once a goal exists, the turn is timed again.
  assert.equal(foldRounds(state, { seq: 9, type: 'turn/start', data: { turn: 2 } }).turn, 2)
})

test('the view is one object until the fold moves, and passes through its schema', () => {
  const state = foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR)])
  assert.equal(cachedRoundsView(state), cachedRoundsView(state))
  const moved = foldRounds(state, ended(1))
  assert.notEqual(cachedRoundsView(moved), cachedRoundsView(state))
  // `wire.viewSchema` runs on every snapshot read and must never throw, and a
  // value it already produced must come back untouched.
  const view = cachedRoundsView(moved)
  assert.equal(roundsViewSchema.parse(view), view)
  assert.deepEqual(roundsViewSchema.parse(null), { goalId: '', roundsStarted: 0, rounds: [] })
  assert.deepEqual(roundsViewSchema.parse({ goalId: 1, rounds: 'x' }), { goalId: '', roundsStarted: 0, rounds: [] })
  // rc.4 catches a rejected key and refolds its log instead of keeping a bad cursor.
  assert.throws(() => roundsStateSchema.parse(null), /checkpoint/)
  assert.throws(() => roundsStateSchema.parse({ rounds: [{ round: 'x' }] }), /checkpoint/)
  const restored = roundsStateSchema.parse({ ...moved, junk: true })
  assert.equal(restored.rounds.length, 1)
  assert.equal(restored.rounds[0].ended, 'completed')
  assert.equal('junk' in restored, false)
  // A checkpoint row written before 2.24 carries a verdict with no anchor
  // clauses; restoring must add them, or the view built from it fails its own
  // shape check and every row disappears.
  const audited = foldRounds(foldAll([goalChange('create', ANCHOR), goalMessage(1, 1, 1, ANCHOR), ended(1)]),
    goalChange('edit', composeObjective({ anchor: ANCHOR, focus: 'v2', verdict: { kind: 'failed', anchorHits: [HIT], reason: 'r', route: 'a/b' } }, 2000)))
  const old = JSON.parse(JSON.stringify(audited))
  delete old.rounds[0].verdict.anchorHits
  const back = roundsStateSchema.parse(old)
  assert.deepEqual(back.rounds[0].verdict.anchorHits, [])
  const built = roundsView(back)
  assert.equal(roundsViewSchema.parse(built), built)
  assert.deepEqual(roundsView(audited).rounds[0].verdict.anchorHits, [HIT])
  // A persisted list that is not a list of strings is read as none.
  const odd = JSON.parse(JSON.stringify(audited))
  odd.rounds[0].verdict.anchorHits = [HIT, 3, null]
  assert.deepEqual(roundsStateSchema.parse(odd).rounds[0].verdict.anchorHits, [HIT])
  const noList = JSON.parse(JSON.stringify(audited))
  noList.rounds[0].verdict.anchorHits = HIT
  assert.deepEqual(roundsStateSchema.parse(noList).rounds[0].verdict.anchorHits, [])
  // A view a client built before 2.24 (no anchorHits on the verdict) is still
  // a view: the client reads the missing field as "none".
  const earlier = JSON.parse(JSON.stringify(roundsView(audited)))
  delete earlier.rounds[0].verdict.anchorHits
  assert.equal(roundsViewSchema.parse(earlier), earlier)
  const bad = JSON.parse(JSON.stringify(roundsView(audited)))
  bad.rounds[0].verdict.anchorHits = [HIT, 3]
  assert.deepEqual(roundsViewSchema.parse(bad), { goalId: '', roundsStarted: 0, rounds: [] })
})

test('the sanitised transcript folds to the four rounds the screen showed', () => {
  const events = readFileSync(join(process.cwd(), 'tests/fixtures/stream-park-resume.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((line) => JSON.parse(line)).map((row) => row.event ?? row)
  const rows = roundsView(foldAll(events))
  assert.deepEqual(rows.rounds.map((round) => [round.round, round.turn, round.ended, round.landed]), [
    [1, 1, 'completed', true],
    [2, 2, 'aborted', false],
    [3, 3, 'completed', true],
    [4, 4, 'aborted', false],
  ])
  // Legacy focus handoffs prove those rounds continued, not what a verifier decided.
  assert.deepEqual(rows.rounds.map((round) => round.verdict?.kind ?? '—'), ['—', '—', '—', '—'])
})

// ---- the two corrections to a goal the plugin does not own -----------------

/** A contract answer for the separate first model call in 2.29.0. */
function contractReply(input = '') {
  const anchor = input.split('\n')[1]?.trim() || ANCHOR
  return JSON.stringify({
    version: 1,
    goalReading: anchor,
    doneDefinition: `按锚点完成：${anchor}`,
    requirements: [{
      id: 'c1',
      quote: anchor,
      statement: anchor,
      evidenceNeeded: '可核对的产物、命令输出或本轮证据',
      critical: true,
    }],
    ambiguities: [],
  })
}

function withContractCriteria(text) {
  if (typeof text !== 'string' || !text.trim().startsWith('{')) return text
  let value
  try { value = JSON.parse(text) } catch { return text }
  if (value === null || typeof value !== 'object' || value.contractGap !== undefined) return text
  if (!Array.isArray(value.criteria)) {
    value.criteria = [{ id: 'c1', statement: '锚点要求已经核对', status: value.passed === true ? 'met' : 'unmet', critical: true }]
  }
  return JSON.stringify(value)
}

/** A fake Host: one agent, one goal, one verifier answer. */
function harness({ goal = goalOf(), events = [], projection, reply, config = {}, legacyProjection = false } = {}) {
  // Every fixture reuses goal-1 and one temp home, so a contract or a round
  // state left behind by an earlier test would decide this one's verdict.
  for (const kind of ['goal-iteration-contracts', 'goal-iteration-anchors', 'goal-iteration-rounds']) {
    rmSync(join(process.env.DSH_GOAL_ITERATION_HOME, kind), { recursive: true, force: true })
  }
  const calls = []
  const listeners = {}
  const state = { goal, inputs: [] }
  const answerStream = async function* (request) {
    state.inputs.push(request?.messages?.[0]?.content?.[0]?.text ?? '')
    const text = reply ?? `{"passed":true,"reason":"ok","anchorHits":["${HIT}"],"left":[],"nextFocus":"","acceptance":[],"missing":[]}`
    yield { type: 'text-delta', text: withContractCriteria(text) }
  }
  const guardedStream = async function* (request) {
    const input = request?.messages?.[0]?.content?.[0]?.text ?? ''
    if (String(input).includes('请只输出合同 JSON')) {
      yield { type: 'text-delta', text: contractReply(input) }
      return
    }
    yield* answerStream(request)
  }
  const session = { id: 's1', snapshotEvents: () => state.events ?? events }
  const agent = { session, status: 'idle' }
  let definition
  let disposedHandles = 0
  let calledRegistration = 0
  const effectDisposers = []
  const ctx = {
    logger: { warn: () => {} },
    inject(_names, cb) { cb({ agentDefaultModel: undefined, effect() {} }) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') effectDisposers.push(dispose); return () => { if (typeof dispose === 'function') dispose() } },
    on(type, fn) { (listeners[type] ??= []).push(fn); return () => {} },
    systemPrompt: { section() { return () => {} } },
    tools: { guard() { return () => {} } },
    sessions: { flush: async () => {} },
    agents: { get: (id) => (id === 's1' ? agent : undefined), list: () => [] },
    goals: {
      get: () => state.goal,
      edit(_agent, ref, request) {
        calls.push(['edit', request])
        state.goal = { ...state.goal, revision: ref.revision + 1, ...request }
      },
      disarm() { calls.push(['disarm']) },
      resume() { calls.push(['resume']) },
      pause() { calls.push(['pause']); state.goal = { ...state.goal, phase: 'paused' } },
      complete() { calls.push(['complete']); state.goal = { ...state.goal, phase: 'complete' } },
      block() { calls.push(['block']) },
    },
    llm: {
      async prepareCall() {
        return { config: {}, stream: guardedStream }
      },
      stream: guardedStream,
    },
  }
  if (projection !== undefined) {
    ctx.sessionProjections = {
      register(def) {
        definition = def
        const handle = legacyProjection
          ? { stateOf: () => projection }
          : { stateOf: () => projection, dispose: () => { disposedHandles += 1 } }
        const callable = () => { calledRegistration += 1 }
        return Object.assign(callable, { then: (ok) => { ok(handle); return Promise.resolve() } })
      },
    }
  }
  mod.apply(ctx, { provider: 'fake', model: 'fake', ...config })
  return { calls, listeners, state, session, definition: () => definition, disposeEffects: () => { for (const dispose of effectDisposers) dispose() }, disposedHandles: () => disposedHandles, calledRegistration: () => calledRegistration }
}

/** Emit one event at the plugin, then let the async tail run. */
async function emitAll(h, type, payload) {
  for (const fn of h.listeners[type] ?? []) {
    if (type === 'session/event') fn(h.session, payload)
    else fn(payload)
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
}

test('a resumed goal is normalized to the focus it still had, and the anchor survives', async () => {
  const parked = composeObjective({
    anchor: ANCHOR,
    carried: ['把 churn 的口径定下来', '补上导出按钮'],
    focus: PARK.error,
    acceptance: ['12 个指标都有真实数据'],
    notice: `${PARK.verifier}，目标发生错误；恢复后重审这一轮）`,
    verdict: { kind: 'broken', reason: '路由不可达', route: 'dead/x' },
  }, 2000)
  const h = harness({ goal: goalOf({ objective: parked }) })
  await emitAll(h, 'goal/changed', { agent: { session: h.session }, change: { operation: 'resume', goal: { ...h.state.goal, revision: 4 } } })
  const edit = h.calls.find(([name]) => name === 'edit')
  assert.ok(edit, 'the resume is rewritten before the next round can run on the notice')
  const written = edit[1].objective
  // The notice is gone, the anchor and the ledger are not, and the ledger is
  // now the focus — closing it is exactly the work that remains.
  assert.ok(!written.includes(PARK.verifier), written)
  assert.ok(written.includes(ANCHOR))
  assert.ok(written.includes('把 churn 的口径定下来'))
  assert.ok(written.includes('补上导出按钮'))
  assert.ok(written.includes('12 个指标都有真实数据'))
  assert.ok(written.includes('逐条销账'), written)
  // The verdict of the round that already showed it is not carried forward.
  assert.ok(!written.includes(MARK.verdict), written)
  assert.equal(parseObjective(written).focus.startsWith('逐条销账'), true)
})

test('a stall keeps its real focus, and a goal the person re-aimed is left alone', async () => {
  const stalled = composeObjective({
    anchor: ANCHOR,
    carried: ['a'],
    focus: '接上剩下的指标',
    notice: `${PARK.stalled}账本已连续 3 轮无变化，需人决定方向）`,
  }, 2000)
  const stalledRun = harness({ goal: goalOf({ objective: stalled }) })
  await emitAll(stalledRun, 'goal/changed', { agent: { session: stalledRun.session }, change: { operation: 'resume', goal: stalledRun.state.goal } })
  const written = stalledRun.calls.find(([name]) => name === 'edit')[1].objective
  assert.equal(parseObjective(written).focus, '接上剩下的指标')
  assert.ok(!written.includes(PARK.stalled))

  // Their own words: no marker, so nothing to correct.
  const byHand = harness({ goal: goalOf({ objective: '把首页改成深色，别动其它页面' }) })
  await emitAll(byHand, 'goal/changed', { agent: { session: byHand.session }, change: { operation: 'resume', goal: byHand.state.goal } })
  assert.deepEqual(byHand.calls.filter(([name]) => name === 'edit'), [])
  // An edit is not a resume: a verdict's own write-back is never re-written.
  const editing = harness({ goal: goalOf({ objective: parkedText() }) })
  await emitAll(editing, 'goal/changed', { agent: { session: editing.session }, change: { operation: 'edit', goal: editing.state.goal } })
  assert.deepEqual(editing.calls.filter(([name]) => name === 'edit'), [])
})

/** A parked objective, for the "an edit is not a resume" case above. */
function parkedText() {
  return composeObjective({ anchor: ANCHOR, focus: PARK.error, notice: `${PARK.verifier}，目标发生错误）` }, 2000)
}

test('a new goal carries the configured round budget, so Round: n/M and the objective agree', async () => {
  const h = harness({ goal: goalOf({ maxGoalRounds: 256, revision: 1 }) })
  await emitAll(h, 'goal/changed', { agent: { session: h.session }, change: { operation: 'create', goal: h.state.goal } })
  assert.deepEqual(h.calls.filter(([name]) => name === 'edit'), [['edit', { maxGoalRounds: 8 }]])
  // Already the configured budget: nothing to write, nothing to bump.
  const same = harness({ goal: goalOf({ maxGoalRounds: 8, revision: 1 }) })
  await emitAll(same, 'goal/changed', { agent: { session: same.session }, change: { operation: 'create', goal: same.state.goal } })
  assert.deepEqual(same.calls.filter(([name]) => name === 'edit'), [])
  // An explicit ceiling smaller than the configured default is the caller's
  // contract, not a stale host default; it must survive creation.
  const explicit = harness({ goal: goalOf({ maxGoalRounds: 4, revision: 1 }) })
  await emitAll(explicit, 'goal/changed', { agent: { session: explicit.session }, change: { operation: 'create', goal: explicit.state.goal } })
  assert.deepEqual(explicit.calls.filter(([name]) => name === 'edit'), [])
  // A clear says nothing about a budget.
  const cleared = harness({ goal: { ...goalOf(), phase: 'complete' } })
  await emitAll(cleared, 'goal/changed', { agent: { session: cleared.session }, change: { operation: 'clear', cleared: { id: GOAL, revision: 9 } } })
  assert.deepEqual(cleared.calls.filter(([name]) => name === 'edit'), [])
})

/** A projection that says `turn` closed `round` cleanly, nothing else known. */
function projectionOf(round, turn, objective) {
  return {
    goalId: GOAL,
    objective,
    roundsStarted: round,
    turn,
    rounds: [{ goalId: GOAL, round, turn, ended: 'completed', objective, verdict: undefined }],
  }
}

const FAILING = '{"passed":false,"reason":"还有指标没接","anchorHits":["12 个指标全部接上真实数据源"],"left":["补上导出按钮"],"nextFocus":"接上导出按钮","acceptance":[],"missing":[]}'
const NO_FOCUS = '{"passed":false,"reason":"没有值得再做的","anchorHits":["12 个指标全部接上真实数据源"],"left":[],"nextFocus":"","acceptance":[],"missing":[]}'
const parkedBudget = () => composeObjective({
  anchor: ANCHOR,
  carried: ['补上导出按钮'],
  focus: '接上导出按钮',
  notice: `${PARK.budget}已用满 8 轮，停在这里等人接手）`,
}, 2000)

test('a goal parked at its ceiling keeps one round of room, so play is never refused', async () => {
  // The Host refuses `resume` while roundsStarted >= maxGoalRounds — live and
  // again in replay — and has no control to raise the ceiling. A goal parked
  // at 8 of 8 without room could never be played again.
  const objective = composeObjective({ anchor: ANCHOR, focus: '先接上 3 个核心指标' }, 2000)
  const spent = harness({
    goal: goalOf({ objective, revision: 2, roundsStarted: 8, maxGoalRounds: 8 }),
    events: [],
    projection: projectionOf(8, 1, objective),
    reply: FAILING,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await emitAll(spent, 'session/event', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.deepEqual(spent.calls.map(([name]) => name), ['disarm', 'edit', 'pause'])
  const patch = spent.calls[1][1]
  assert.equal(patch.maxGoalRounds, 9)
  assert.ok(patch.objective.includes(PARK.budget), patch.objective)
  // The room itself is not a budget: the next audit still judges against the
  // goal's ceiling, so a play without a raise runs round 9 of 9 and parks again.
  assert.equal(spent.state.goal.maxGoalRounds, 9)
  // Parked before the ceiling — nothing left worth doing — no room is added.
  const early = harness({
    goal: goalOf({ objective, revision: 2, roundsStarted: 3 }),
    events: [],
    projection: projectionOf(3, 1, objective),
    reply: NO_FOCUS,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await emitAll(early, 'session/event', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(early.calls[1][1].maxGoalRounds, undefined)
  assert.equal(Object.keys(early.calls[1][1]).join(), 'objective')
})

test('a budget raised while parked is written on resume, in the same edit as the normalization', async () => {
  const parked = parkedBudget()
  // Ceiling 9 is the room the park left; 12 is what the person raised it to.
  const raised = harness({ goal: goalOf({ objective: parked, maxGoalRounds: 9, roundsStarted: 8, revision: 4 }), config: { maxRounds: 12 } })
  await emitAll(raised, 'goal/changed', { agent: { session: raised.session }, change: { operation: 'resume', goal: raised.state.goal } })
  const edits = raised.calls.filter(([name]) => name === 'edit')
  assert.equal(edits.length, 1, 'one correction, one revision')
  assert.equal(edits[0][1].maxGoalRounds, 12)
  assert.equal(parseObjective(edits[0][1].objective).focus, '接上导出按钮')
  assert.ok(!edits[0][1].objective.includes(PARK.budget))
  // Nothing raised: the room stays, so play is admitted and runs one more round.
  const asIs = harness({ goal: goalOf({ objective: parked, maxGoalRounds: 9, roundsStarted: 8, revision: 4 }) })
  await emitAll(asIs, 'goal/changed', { agent: { session: asIs.session }, change: { operation: 'resume', goal: asIs.state.goal } })
  const edit = asIs.calls.find(([name]) => name === 'edit')
  assert.equal(edit[1].maxGoalRounds, undefined)
  assert.equal(parseObjective(edit[1].objective).focus, '接上导出按钮')
  // Lowered below the spend: the ceiling cannot follow without refusing the
  // resume, so nothing is written for it. Their own words need no normalising.
  const lowered = harness({ goal: goalOf({ objective: '随手写的目标', maxGoalRounds: 9, roundsStarted: 8, revision: 4 }), config: { maxRounds: 6 } })
  await emitAll(lowered, 'goal/changed', { agent: { session: lowered.session }, change: { operation: 'resume', goal: lowered.state.goal } })
  assert.deepEqual(lowered.calls.filter(([name]) => name === 'edit'), [])
})

test('a budget raised while the goal runs takes effect at the next audit, before the verifier is told', async () => {
  const objective = composeObjective({ anchor: ANCHOR, focus: '先接上 3 个核心指标' }, 2000)
  // A goal still carrying the host default follows the budget the person
  // raised; an explicit smaller ceiling is handled by the create test above.
  const h = harness({
    goal: goalOf({ objective, revision: 2, roundsStarted: 8, maxGoalRounds: 256 }),
    events: [],
    projection: projectionOf(8, 9, objective),
    config: { maxRounds: 10 },
    reply: FAILING,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  await emitAll(h, 'session/event', { type: 'turn/end', data: { turn: 9, reason: { kind: 'completed' } } })
  const edits = h.calls.filter(([name]) => name === 'edit')
  assert.deepEqual(edits[0], ['edit', { maxGoalRounds: 10 }], 'the ceiling follows the budget before anything else is written')
  assert.ok(h.state.inputs[0].includes('第 8 / 10 轮'), h.state.inputs[0])
  // The round iterates instead of parking, and its own budget note is the new one.
  assert.equal(h.calls.some(([name]) => name === 'pause'), false)
  assert.ok(edits[1][1].objective.includes('第 9 / 10 轮'), edits[1][1].objective)
  assert.equal(h.state.goal.maxGoalRounds, 10)
})

test('the round projection is registered with the Host, and a broken one does not stop the plugin', () => {
  const h = harness({ projection: emptyRounds() })
  const definition = h.definition()
  assert.equal(definition.key, 'goal-iteration')
  assert.equal(definition.stateVersion, 2)
  assert.equal(definition.wire.summary, false, 'a session row must not pay for the conversation row')
  assert.equal(typeof definition.apply, 'function')
  assert.equal(typeof definition.wire.view, 'function')
  assert.deepEqual(definition.init(), emptyRounds())
  assert.equal(definition.stateSchema, roundsStateSchema)
  // A Host without the service still loads: the row falls back to the log.
  assert.doesNotThrow(() => harness({}))
})

test('an audit reads the round it is judging from the projection', async () => {
  const objective = composeObjective({ anchor: ANCHOR, focus: '先接上 3 个核心指标' }, 2000)
  const projection = {
    goalId: GOAL,
    objective,
    roundsStarted: 1,
    turn: 9,
    rounds: [{ goalId: GOAL, round: 1, turn: 9, ended: 'completed', objective, verdict: undefined }],
  }
  // No session log at all: only the fold knows turn 9 was a goal round.
  const h = harness({ goal: goalOf({ objective, revision: 2 }), events: [], projection })
  // `register` hands its handle back in a microtask, exactly as the Host does;
  // an audit that fires before that answers from the log instead.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await emitAll(h, 'session/event', { type: 'turn/end', data: { turn: 9, reason: { kind: 'completed' } } })
  assert.equal(h.state.inputs.length, 1, 'the round was audited')
  assert.ok(h.state.inputs[0].includes('先接上 3 个核心指标'))
  // The round exists, but a bare model assertion has no evidence: audit it
  // against the right turn and return a focused evidence request, never a pass.
  assert.equal(h.calls.some(([name]) => name === 'complete'), false)
  const written = parseObjective(h.calls.find(([name]) => name === 'edit')[1].objective)
  assert.equal(written.verdict.kind, 'failed')
  assert.deepEqual(written.verdict.audit, { goalId: GOAL, turn: 9, revision: 3 })
  assert.match(written.focus, /证据/)
  // Without the projection the same turn is not a goal round at all, and the
  // plugin says nothing rather than auditing a turn it cannot place.
  const blind = harness({ goal: goalOf({ objective, revision: 2 }), events: [] })
  await emitAll(blind, 'session/event', { type: 'turn/end', data: { turn: 9, reason: { kind: 'completed' } } })
  assert.deepEqual(blind.state.inputs, [])
})

test('a written verdict is read back as the same verdict', () => {
  const cases = [
    { kind: 'passed', anchorHits: [], reason: '锚点三项都有产物', route: 'p/m' },
    { kind: 'failed', anchorHits: [], reason: '', route: '' },
    { kind: 'stopped', anchorHits: [HIT, '真实数据源'], reason: '需要人决定方向', route: 'x/y' },
    { kind: 'broken', anchorHits: [], reason: '路由不可达: ECONNRESET', route: '' },
  ]
  for (const verdict of cases) {
    assert.deepEqual(parseObjective(composeObjective({ anchor: ANCHOR, focus: 'f', verdict }, 2000)).verdict, verdict)
  }
  // A verdict is four lines at most, anchor clauses between the kind and the
  // reason, and the cap still holds with all four present.
  const four = composeVerdict({ kind: 'failed', anchorHits: [HIT], reason: '证据只有自述', route: 'a/b' })
  assert.deepEqual(four.split('\n'), ['未通过', `对应锚点：${HIT}`, '证据只有自述', '[路由] a/b'])
  const long = composeVerdict({ kind: 'failed', anchorHits: [HIT], reason: '证'.repeat(600), route: 'a/b' })
  assert.ok(long.length <= 480, long.length)
  assert.ok(long.length > 200, 'default verdict budget preserves concrete diagnostic feedback')
  assert.ok(long.endsWith('[路由] a/b'), 'the route survives the shortening')
  assert.ok(long.includes(`对应锚点：${HIT}`), 'and so do the anchor clauses')
  assert.equal(parseVerdict(long).reason.endsWith('…'), true, 'the reason is what gives way')
  const tight = composeVerdict({ kind: 'failed', anchorHits: [HIT], reason: '证'.repeat(400), route: 'a/b' }, 200)
  assert.ok(tight.length <= 200, tight.length)
  // Many clauses are joined on one line and the line is capped.
  const many = composeVerdict({ kind: 'failed', anchorHits: ['把 dashboard'.repeat(12), HIT], reason: 'r', route: '' })
  assert.ok(many.split('\n')[1].length <= 80 + 6, many.split('\n')[1])
  assert.ok(many.split('\n')[1].endsWith('…'))
  // Empty and repeated quotes are not written.
  assert.equal(composeVerdict({ kind: 'failed', anchorHits: ['', '  ', 3], reason: 'r', route: '' }).includes('对应锚点'), false)
  // A section that is not a verdict is not guessed at.
  assert.equal(parseObjective(`${MARK.anchor} a\n${MARK.verdict}\n随便写的`).verdict, undefined)
})

test('an anchor quote counts only when it is the anchor\'s own words', () => {
  const anchor = '把 dashboard 的 12 个指标全部接上真实数据源，并 写出处注释'
  // Whitespace differences on either side do not make it a paraphrase.
  assert.deepEqual(quoteAnchor(['12 个指标全部接上真实数据源'], anchor), ['12 个指标全部接上真实数据源'])
  assert.deepEqual(quoteAnchor(['12 个指标全部接上 真实数据源'], anchor), ['12 个指标全部接上 真实数据源'])
  // A quote stitched together from two lines is not verbatim: the anchor reads
  // as two clauses there, and matching across the break was how `100` or a
  // whole sentence of unrelated text used to count as a clause.
  const split = '把 dashboard 的 12 个指标全部接上\n真实数据源，并 写出处注释'
  assert.deepEqual(quoteAnchor(['12 个指标全部接上真实数据源'], split), [])
  // Anything else is dropped, silently: a number that is not there, a claim
  // about a clause nobody wrote, a non-string, an empty string, a repeat.
  assert.deepEqual(
    quoteAnchor(['11 个指标', '接上真实数据源', 7, '', '  ', '真实数据源', '真实数据源'], anchor),
    ['接上真实数据源', '真实数据源'],
  )
  // A short quote that happens to be inside a longer one is still a quote.
  assert.deepEqual(quoteAnchor(['数据源'], anchor), ['数据源'])
  // No anchor, no quotes; no hits, no quotes.
  assert.deepEqual(quoteAnchor(['真实数据源'], ''), [])
  assert.deepEqual(quoteAnchor(['真实数据源'], undefined), [])
  assert.deepEqual(quoteAnchor('真实数据源', anchor), [])
  assert.deepEqual(quoteAnchor(undefined, anchor), [])
})

test('a resume keeps a five-part objective five-part', () => {
  const objective = composeObjective({
    anchor: ANCHOR,
    carried: ['a', 'b'],
    focus: PARK.error,
    acceptance: ['ok'],
    notice: `${PARK.verifier}，目标发生错误）`,
    verdict: { kind: 'broken', reason: 'x', route: 'y/z' },
  }, 2000)
  const unparks = unparkObjective(objective, 2000)
  assert.equal(unparks.changed, true)
  assert.equal(unparks.kind, 'error')
  const parsed = parseObjective(unparks.text)
  assert.equal(parsed.anchor, ANCHOR)
  assert.deepEqual(parsed.carried, ['a', 'b'])
  assert.deepEqual(parsed.acceptance, ['ok'])
  assert.equal(parsed.verdict, undefined)
  // A live objective is returned untouched: nothing to normalize.
  assert.deepEqual(unparkObjective('随手写的目标', 2000), { changed: false, kind: '', text: '随手写的目标' })
})

test('contract-question and evidence-gap parks are recognized as stopped and cleanly unparked on resume', () => {
  for (const [notice, focus] of [
    [`${PARK.contract}导出格式未定；确认后按播放继续）`, '先确认：导出格式未定'],
    [`${PARK.dispute}r1：缺少口径；确认后按播放继续）`, '先确认 r1：缺少口径'],
    [`${PARK.evidence}待人工确认：图片未核验；不再开新轮，补证据或确认后按播放继续）`, '目标已达成；先补证据或人工确认，不重新铺开工作。'],
  ]) {
    const obj = composeObjective({
      anchor: ANCHOR,
      carried: ['补齐图表'],
      focus,
      notice,
      verdict: { kind: 'stopped', reason: '需人工确认', route: 'p/m' },
    }, 2000)
    const unparks = unparkObjective(obj, 2000)
    assert.equal(unparks.changed, true)
    assert.equal(unparks.kind, 'stopped')
    assert.equal(parseObjective(unparks.text).focus, '逐条销账：补齐图表')

    // Projection fold must record `stopped`, never downgrade it to `failed`.
    let state = emptyRounds()
    state = foldRounds(state, { type: 'goal/change', data: { kind: 'goal/change', operation: 'create', goal: { id: 'g1', objective: ANCHOR } } })
    state = foldRounds(state, { type: 'turn/start', data: { turn: 1 } })
    state = foldRounds(state, { type: 'user/message', data: { turn: 1, source: { kind: 'goal', goalId: 'g1', round: 1 } } })
    state = foldRounds(state, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    state = foldRounds(state, { type: 'goal/change', data: { kind: 'goal/change', operation: 'edit', goal: { id: 'g1', objective: obj } } })
    assert.equal(state.rounds[0].verdict?.kind, 'stopped')
  }
})

test('real timeline: create_goal round 0 lands and stays in the view after goal round 1 opens', () => {
  const gid = 'goal-73fa1d5c-bbdc-4747-8120-093b380a8194'
  const original = '对 dsh-native-uia 进行下一轮通用能力提升并完成验证'
  const settled = composeObjective({ anchor: original, brief: '【用户确认】contract-1：全部现有场景类型',
    verdict: { kind: 'failed', audit: { goalId: gid, turn: 82, revision: 3 } } }, 2000)
  let state = emptyRounds()
  // The human turn (82) is already running when create_goal creates the goal.
  state = foldRounds(state, { type: 'goal/change', data: { kind: 'goal/change', operation: 'create', goal: { id: gid, objective: original }, roundsStarted: 0 } })
  assert.equal(state.initial, true)
  // The human turn ends: it becomes round 0 and the audit begins.
  state = foldRounds(state, { type: 'turn/end', data: { turn: 82, reason: { kind: 'completed' } } })
  assert.deepEqual(roundsView(state).rounds.map(round => ({ round: round.round, turn: round.turn, ended: round.ended, landed: round.landed })), [{ round: 0, turn: 82, ended: 'completed', landed: false }])
  // The audit settles the contract questions, rewrites the objective and resumes.
  state = foldRounds(state, { type: 'goal/change', data: { kind: 'goal/change', operation: 'edit', goal: { id: gid, revision: 3, objective: settled }, roundsStarted: 0 } })
  state = foldRounds(state, { type: 'goal/change', data: { kind: 'goal/change', operation: 'resume', goal: { id: gid, objective: settled }, roundsStarted: 0 } })
  const landedView = roundsView(state)
  assert.equal(landedView.rounds[0].landed, true)
  assert.equal(landedView.rounds[0].verdict?.kind, 'failed')
  assert.equal(roundOfTurn(landedView, 82)?.round, 0)
  // The next turn starts as goal round 1: round 0 must remain in the view so
  // the row above that new round's header can still be drawn.
  state = foldRounds(state, { type: 'turn/start', data: { turn: 83 } })
  state = foldRounds(state, { type: 'user/message', data: { turn: 83, source: { kind: 'goal', goalId: gid, round: 1, revision: 4 } } })
  const runningView = roundsView(state)
  assert.equal(runningView.roundsStarted, 1)
  assert.deepEqual(roundsView(state).rounds.map(round => ({
    round: round.round,
    turn: round.turn,
    ended: round.ended,
    landed: round.landed,
    ...(round.verdict === undefined ? {} : { verdictKind: round.verdict.kind }),
  })), [
    { round: 0, turn: 82, ended: 'completed', landed: true, verdictKind: 'failed' },
    { round: 1, turn: 83, ended: '', landed: false },
  ])
  assert.equal(roundOfTurn(runningView, 82)?.landed, true)
  assert.equal(roundOfTurn(runningView, 83)?.round, 1)
  // An event with nothing for the fold keeps the very same state object.
  const unchanged = foldRounds(state, { type: 'turn/end', data: { turn: 82, reason: { kind: 'completed' } } })
  assert.equal(unchanged, state)
})

test('the session projection registration is released through handle.dispose()', async () => {
  const objective = composeObjective({ anchor: ANCHOR, focus: '先接上 3 个核心指标' }, 2000)
  const projection = { goalId: GOAL, objective, roundsStarted: 1, turn: 9, rounds: [] }
  const h = harness({ goal: goalOf({ objective, revision: 2 }), events: [], projection })
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.disposeEffects()
  assert.equal(h.disposedHandles(), 1, 'handle.dispose() is the release path')
  assert.equal(h.calledRegistration(), 0, 'the deprecated callable registration must not be called')
})

test('a legacy callable-only projection registration is still released on unload', async () => {
  const objective = composeObjective({ anchor: ANCHOR, focus: '先接上 3 个核心指标' }, 2000)
  const projection = { goalId: GOAL, objective, roundsStarted: 1, turn: 9, rounds: [] }
  const h = harness({ goal: goalOf({ objective, revision: 2 }), events: [], projection, legacyProjection: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  h.disposeEffects()
  assert.equal(h.disposedHandles(), 0, 'the legacy handle has no dispose method')
  assert.equal(h.calledRegistration(), 1, 'the callable effect disposer releases the old registration')
})
