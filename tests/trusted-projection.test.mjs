import test from 'node:test'
import assert from 'node:assert/strict'
import { composeObjective, emptyRounds, foldRounds, parseObjective, roundsStateSchema, roundsView } from '../logic.js'

const goalId = 'goal-fixture'
const change = (operation, revision, objective, id = goalId) => ({
  type: 'goal/change', data: { kind: 'goal/change', version: 1, operation,
    goal: { id, revision, objective, phase: operation === 'complete' ? 'complete' : 'active' } },
})
const start = turn => ({ type: 'turn/start', data: { turn } })
const round = (turn, n) => ({ type: 'user/message', data: { turn, source: { kind: 'goal', goalId, round: n, revision: n } } })
const end = turn => ({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
const base = [change('create', 1, 'Prepare a report'), start(1), round(1, 1), end(1)]
const fold = (events, initial = emptyRounds()) => events.reduce(foldRounds, initial)
const draft = (turn, revision, reason, id = goalId, kind = 'failed') => composeObjective({
  anchor: 'Prepare a report', focus: 'Review the report',
  verdict: { kind, reason, route: 'fixture/model', audit: { goalId: id, turn, revision } },
}, 2000)

test('manual edit during audit cannot create a failure or consume its place', () => {
  const manual = fold([...base, change('edit', 2, 'Human correction')])
  assert.equal(roundsView(manual).rounds[0].landed, false)
  assert.equal(roundsView(manual).rounds[0].verdict, undefined)
  const objective = draft(1, 3, 'Actual reviewer decision')
  const restored = roundsStateSchema.parse(JSON.parse(JSON.stringify(manual)))
  const after = roundsView(fold([change('edit', 3, objective)], restored)).rounds[0]
  assert.equal(after.landed, true)
  assert.deepEqual(after.verdict, { kind: 'failed', anchorHits: [], reason: 'Actual reviewer decision', route: 'fixture/model' })
  assert.equal(parseObjective(objective).verdict.audit.revision, 3)
  assert.ok(!after.verdict.reason.includes('[审计轮次]'))
})

test('audit receipt binds exact goal, turn, resulting revision, and is never rebound by a close', () => {
  for (const [turn, rev, id] of [[9, 2, goalId], [1, 9, goalId], [1, 2, 'other']]) {
    const s = fold([...base, change('edit', 2, draft(turn, rev, 'mismatch', id))])
    assert.equal(roundsView(s).rounds[0].verdict, undefined)
  }
  const ok = draft(2, 3, 'checked second turn', goalId, 'passed')
  const events = [...base, change('edit', 2, 'changed by person'), start(2), round(2, 2), end(2),
    change('edit', 3, ok), change('complete', 4, ok)]
  const rows = roundsView(fold(events)).rounds
  assert.deepEqual(rows.map(r => r.verdict?.kind), [undefined, 'passed'])
  assert.deepEqual(rows.map(r => r.landed), [false, true])
  const replayCopy = fold([...base, change('edit', 2, draft(1, 2, 'first')), start(2), round(2, 2), end(2),
    change('edit', 3, draft(1, 2, 'first').replace('Review the report', 'New human focus'))])
  assert.deepEqual(roundsView(replayCopy).rounds.map(r => r.verdict?.reason), ['first', undefined])
})

test('unattributed edits cannot inherit or invent a verdict, including a damaged receipt', () => {
  const old = composeObjective({ anchor: 'Prepare a report', focus: 'one', verdict: { kind: 'failed', reason: 'old review' } }, 2000)
  const raw = draft(1, 2, 'bad').replace(/\[审计轮次\] [^\n]+/, '[审计轮次] invalid')
  const prior = fold([...base, change('edit', 2, old), start(2), round(2, 2), end(2),
    change('edit', 3, old.replace('one', 'two'))])
  assert.deepEqual(roundsView(prior).rounds.map(r => r.verdict?.reason), ['old review', undefined])
  assert.equal(roundsView(fold([...base, change('edit', 2, raw)])).rounds[0].verdict, undefined)
  assert.equal(roundsView(fold([...base, change('complete', 2, 'no verifier output')])).rounds[0].verdict, undefined)
})

test('corrupt current checkpoints are rejected as one key; valid legacy fields are optional', () => {
  const live = fold(base)
  const persisted = JSON.parse(JSON.stringify(live))
  const legacy = { ...persisted }; delete legacy.initial; delete legacy.previous
  assert.deepEqual(roundsView(roundsStateSchema.parse(legacy)), roundsView(live))
  const corrupt = [null, {}, { ...persisted, rounds: null }, { ...persisted, turn: '1' },
    { ...persisted, rounds: [{...persisted.rounds[0], goalId:'another-goal'}] },
    { ...persisted, rounds: [null] }, { ...persisted, previous: [null] }]
  for (const bad of corrupt) assert.throws(() => roundsStateSchema.parse(bad), /checkpoint/)
})
