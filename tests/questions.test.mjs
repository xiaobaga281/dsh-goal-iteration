/**
 * Pure helpers behind the verifier's question box, and the per-round sidecar
 * store. Pure Node — no DSH mock needed.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ASK_TOOL_SCHEMA,
  answersAccept,
  answersAreSkipped,
  answersSummary,
  askOutcomePhrase,
  createAskSession,
  normalizeAskAnswers,
  normalizeAskQuestions,
  questionFromDispute,
  questionFromEvidenceGap,
  questionFromVerdict,
  questionsFromAmbiguities,
} from '../questions.js'
import { createSidecarStore, sidecarName } from '../sidecar.js'

test('the ask tool keeps the official ask_user_question shape', () => {
  assert.equal(ASK_TOOL_SCHEMA.name, 'ask_user_question')
  assert.deepEqual(Object.keys(ASK_TOOL_SCHEMA.parameters.properties), ['questions'])
  const item = ASK_TOOL_SCHEMA.parameters.properties.questions.items
  assert.deepEqual(item.required, ['id', 'question'])
  assert.equal(item.additionalProperties, false)
})

test('question batches are bounded and validated', () => {
  assert.equal(normalizeAskQuestions({ questions: [] }).error !== undefined, true)
  assert.equal(normalizeAskQuestions({ questions: new Array(4).fill({ id: 'q', question: 'x' }) }).error !== undefined, true)
  assert.equal(normalizeAskQuestions({ questions: [{ id: 'a', question: 'x' }, { id: 'a', question: 'y' }] }).error, '问题 id 重复：a')
  assert.equal(normalizeAskQuestions({ questions: [{ id: ' ', question: 'x' }] }).error !== undefined, true)
  const built = normalizeAskQuestions({ questions: [{
    id: ' q1 ',
    question: '选哪个？',
    header: '选方案',
    multi_select: true,
    options: [{ label: 'A', description: '甲' }, { label: '' }, 'junk'],
  }] })
  assert.equal(built.error, undefined)
  assert.deepEqual(built.questions, [{
    id: 'q1', question: '选哪个？', header: '选方案',
    options: [{ label: 'A', description: '甲' }], multiSelect: true,
  }])
  // A normalized batch (already multiSelect) survives a second normalization,
  // which is what the Host-initiated ask path does.
  assert.equal(normalizeAskQuestions({ questions: built.questions }).questions[0].multiSelect, true)
})

test('answers are trimmed to the model-facing fields and skips are recognisable', () => {
  const answers = normalizeAskAnswers({ answers: [
    { id: 'q1', selected: ['A', 3], custom: '补充' },
    { id: '', selected: ['x'] },
    { id: 'q2', selected: [] },
    'junk',
  ] })
  assert.deepEqual(answers, [{ id: 'q1', selected: ['A'], custom: '补充' }, { id: 'q2', selected: [] }])
  assert.equal(normalizeAskAnswers({}), undefined)
  assert.deepEqual(normalizeAskAnswers({ answers: [
    { id: 'q1', selected: [' A ', '  '], custom: '  补充  ' },
    { id: 'q2', selected: ['  '], custom: '   ' },
  ] }), [{ id: 'q1', selected: ['A'], custom: '补充' }, { id: 'q2', selected: [] }])
  assert.equal(answersAreSkipped([{ id: 'q', selected: [] }]), true)
  assert.equal(answersAreSkipped([{ id: 'q', selected: [], custom: '' }]), true)
  assert.equal(answersAreSkipped([{ id: 'q', selected: ['A'] }]), false)
  assert.equal(answersAreSkipped([{ id: 'q', selected: [], custom: '说明' }]), false)
  assert.equal(answersAreSkipped([]), false)
  assert.equal(answersSummary([{ id: 'q1', selected: ['A'], custom: '补充' }, { id: 'q2', selected: [] }]), 'q1：A、补充')
})

test('only an explicit acceptance waives a proof gap', () => {
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: ['接受当前产物'] }]), true)
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: '确认没问题' }]), true)
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [] }]), false, 'a skip is not an acceptance')
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: '不接受，重做' }]), false)
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: '可以，但图片还要改' }]), false, 'an approval with a change request is not an acceptance')
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: '请补充第三页' }]), false)
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: 'ok but fix the chart' }]), false)
  assert.equal(answersAccept([{ id: 'evidence-gap', selected: [], custom: 'Yes, however the second page is missing' }]), false)
  for (const custom of ['不能接受','Not OK','I do not accept the result','等我确认后再说','请确认一下','可以让我先看看吗？','我只接受第一张','OK to proceed?']) {
    assert.equal(answersAccept([{id:'evidence-gap', custom}]), false, custom)
  }
  assert.equal(answersAccept([{id:'other-gap', custom:'确认没问题'}]), false, 'a different card cannot waive this gap')
  assert.equal(answersAccept([{id:'evidence-gap', selected:['接受当前产物，完成目标'], custom:'等我再看一眼'}]), false)
})

test('ask outcomes become one readable phrase', () => {
  const base = { timeoutMs: 180000 }
  assert.equal(askOutcomePhrase(null), '')
  assert.match(askOutcomePhrase({ status: 'answered', answers: [{ id: 'q', selected: ['A'] }] }), /你的回答：q：A/)
  assert.match(askOutcomePhrase({ status: 'skipped' }, base), /跳过了全部问题/)
  assert.match(askOutcomePhrase({ status: 'timeout' }, base), /180 秒内没有收到回答/)
  assert.match(askOutcomePhrase({ status: 'cap' }, base), /次数已用尽/)
  assert.match(askOutcomePhrase({ status: 'unavailable', reason: '没有服务' }, base), /当前无法向你提问（没有服务）/)
  assert.match(askOutcomePhrase({ status: 'failed', reason: 'boom' }, base), /向你提问失败（boom）/)
  assert.equal(askOutcomePhrase({ status: 'never-heard-of' }), '')
})

test('a doubt that was only written into a verdict is recognised', () => {
  assert.equal(questionFromVerdict({ passed: true, reason: '这个方案可以吗？' }), '', 'a pass carries no doubt')
  assert.equal(questionFromVerdict({ reason: '第二条验收未成立：文件里没有数据源。' }), '', 'ordinary failure prose is not a question')
  assert.match(questionFromVerdict({ reason: '两种读法都合理，请确认指标口径。' }), /请确认指标口径/)
  assert.match(questionFromVerdict({ reason: '指标口径是按 A 还是 B？' }), /按 A 还是 B？/)
  assert.match(questionFromVerdict({ reason: '无法继续。', missing: ['是否需要改代码？'] }), /是否需要改代码/)
  // Only the doubt is asked back, not the failure prose around it.
  assert.equal(questionFromVerdict({ reason: '验收未成立。口径按 A 还是 B？' }), '口径按 A 还是 B？')
})

test('an explicit verdict question wins and the prose fallback does not chase rhetorical questions', () => {
  // The verifier's own question field is preferred, trimmed and bounded.
  assert.equal(questionFromVerdict({
    reason: '指标口径是按 A 还是 B？',
    question: '  请确认指标口径：按 A 还是 B？  ',
  }), '请确认指标口径：按 A 还是 B？')
  assert.equal(questionFromVerdict({ reason: '文件没有写入。', question: '要按旧规范验收这份产物吗？' }), '要按旧规范验收这份产物吗？')
  assert.equal(questionFromVerdict({ reason: '失败', question: 42, missing: ['是否需要改代码？'] }), '是否需要改代码？', 'a non-string question falls back to prose')
  assert.equal(questionFromVerdict({ passed: true, question: '还要继续吗？' }), '', 'a pass carries no doubt')
  assert.equal(questionFromVerdict({ question: '问'.repeat(1200) }).length, 1000)

  // A question mark alone is not enough: rhetorical failure prose stays out.
  assert.equal(questionFromVerdict({ reason: '文件里没有数据源，这能算完成吗？' }), '')
  assert.equal(questionFromVerdict({ reason: '为什么还是没做？' }), '')
  assert.equal(questionFromVerdict({ reason: '无法确认是否需要改代码。' }), '')
  assert.equal(questionFromVerdict({ reason: '还是没做。' }), '')
  assert.equal(questionFromVerdict({ reason: '失败', missing: ['这也算完成吗？'] }), '')
  // A concrete choice or a direct request still counts without a question mark.
  assert.equal(questionFromVerdict({ reason: '文件没写。请确认采用哪一种口径。' }), '请确认采用哪一种口径。')
  assert.equal(questionFromVerdict({ reason: '格式未定，按 JSON 还是 CSV？' }), '格式未定，按 JSON 还是 CSV？')
})

test('contract ambiguities, disputes and evidence gaps become questions', () => {
  const contract = {
    requirements: [{ id: 'r3', statement: '输出用中文', critical: true }],
    ambiguities: [
      { text: '口径', blocking: true, question: '口径按 A 还是 B？' },
      { text: '非阻塞', blocking: false, question: '可以忽略吗？' },
      { text: '只有文本', blocking: true },
    ],
  }
  assert.deepEqual(questionsFromAmbiguities(contract, 'c'), [
    { id: 'c-1', header: '确认目标', question: '口径按 A 还是 B？' },
    { id: 'c-2', header: '确认目标', question: '只有文本' },
  ])
  const dispute = questionFromDispute({ id: 'r3', why: '锚点没给判据' }, contract)
  assert.match(dispute, /要求 r3「输出用中文」/)
  assert.match(dispute, /锚点没给判据/)
  assert.match(dispute, /按什么标准算通过/)
  const gap = questionFromEvidenceGap({ problems: [{ message: 'a1 尚未回读' }, { message: '' }] }, '目标已达成 · 证据待补')
  assert.match(gap, /目标已达成 · 证据待补/)
  assert.match(gap, /a1 尚未回读/)
  assert.match(questionFromEvidenceGap({}, ''), /目标已达成，但 Host 无法自动核验以下证据：产物证据不足/)
})

test('contract ambiguity options map to ask-tool options, cleaned and bounded', () => {
  const contract = {
    ambiguities: [
      { text: '格式', blocking: true, question: '选 JSON 还是 CSV？', options: [
        { label: ' JSON ', description: ' 便于程序读取 ' },
        { label: 'CSV' },
        { label: '' },
        'junk',
      ] },
      { text: '没有选项', blocking: true, question: '要保留附录吗？' },
      { text: '非阻塞', blocking: false, question: '可以忽略吗？', options: [{ label: 'A' }, { label: 'B' }] },
    ],
  }
  const questions = questionsFromAmbiguities(contract, 'c')
  assert.deepEqual(questions, [
    {
      id: 'c-1', header: '确认目标', question: '选 JSON 还是 CSV？',
      options: [{ label: 'JSON', description: '便于程序读取' }, { label: 'CSV' }],
    },
    { id: 'c-2', header: '确认目标', question: '要保留附录吗？' },
  ])
  // The mapped options survive the official ask-tool validator unchanged.
  const built = normalizeAskQuestions({ questions })
  assert.equal(built.error, undefined)
  assert.deepEqual(built.questions[0].options, [{ label: 'JSON', description: '便于程序读取' }, { label: 'CSV' }])
  assert.equal(built.questions[1].options, undefined)
  const capped = questionsFromAmbiguities({ ambiguities: [{
    blocking: true, question: '选哪个？', options: Array.from({ length: 6 }, (_, i) => ({ label: `o${i}` })),
  }] })
  assert.equal(capped[0].options.length, 4, 'at most four options reach the ask tool')
})

test('one ask session shares the budget between the model tool and Host questions', async () => {
  const calls = []
  const traced = []
  let reply = { answers: [{ id: 'q1', selected: ['按 A'] }] }
  const session = createAskSession({
    ask: async (request) => { calls.push(request); if (reply instanceof Error) throw reply; return reply },
    agent: { id: 'agent' },
    askMax: 2,
    askTimeoutMs: 10000,
    round: 3,
    trace: (record) => traced.push(record),
  })
  assert.equal(session.available, true)
  assert.equal(session.remaining(), 2)
  assert.equal('lastOutcome' in session, false, 'the unused lastOutcome accessor is gone')

  // The model's own tool call and a Host doubt draw on the same counter.
  const tool = await session.runToolCall({ name: 'ask_user_question', arguments: JSON.stringify({ questions: [{ id: 'q1', question: '口径？' }] }) }, undefined)
  assert.equal(tool.isError, undefined)
  assert.deepEqual(JSON.parse(tool.text).answers, [{ id: 'q1', selected: ['按 A'] }])
  assert.equal(calls[0].timeoutMs, 10000, 'the Host owns the deadline')
  assert.equal(calls[0].agent.id, 'agent')
  const doubt = await session.askForDoubt({ id: 'host', question: '继续吗？' })
  assert.equal(doubt.status, 'answered')
  assert.equal(session.remaining(), 0)
  assert.equal(session.asked(), 2)

  reply = { answers: [{ id: 'q1', selected: [] }] }
  const capped = await session.askForDoubt({ id: 'host2', question: '再问一次？' })
  assert.equal(capped.status, 'cap', 'a Host question is refused by the same cap, not answered for free')
  assert.equal(calls.length, 2)
  assert.equal(askOutcomePhrase(capped, { timeoutMs: 10000 }), '本轮向用户提问的次数已用尽，未能再向你提问')

  const bad = await session.runToolCall({ arguments: '{not json' }, undefined)
  assert.equal(bad.isError, true)
  const invalid = await session.runToolCall({ arguments: JSON.stringify({ questions: [] }) }, undefined)
  assert.equal(invalid.isError, true)
  assert.ok(traced.some(item => item.step === 'ask-user'))
})

test('ask session reports skip, timeout and failure without throwing', async () => {
  const make = (ask) => createAskSession({
    ask, agent: {}, askMax: 5, askTimeoutMs: 10000, round: 1,
  })
  const skipped = await make(async () => ({ answers: [{ id: 'q', selected: [] }] })).askForDoubt({ id: 'q', question: '?' })
  assert.equal(skipped.status, 'skipped')

  const timedOut = new Error('too late')
  timedOut.code = 'ASK_TIMED_OUT'
  const timeout = await make(async () => { throw timedOut }).askForDoubt({ id: 'q', question: '?' })
  assert.equal(timeout.status, 'timeout')

  const failed = await make(async () => { throw new Error('provider down') }).askForDoubt({ id: 'q', question: '?' })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.reason, 'provider down')

  const empty = await make(async () => ({})).askForDoubt({ id: 'q', question: '?' })
  assert.equal(empty.status, 'failed')

  // An empty answer batch or whitespace-only answers are a skip, not an
  // "answered" turn that leaves the caller with no usable answer.
  const emptyBatch = await make(async () => ({ answers: [] })).askForDoubt({ id: 'q', question: '?' })
  assert.equal(emptyBatch.status, 'skipped')
  const blank = await make(async () => ({ answers: [{ id: 'q', selected: ['  '], custom: '   ' }] }))
    .askForDoubt({ id: 'q', question: '?' })
  assert.equal(blank.status, 'skipped')

  // Without a usable question box nothing is offered and nothing is thrown.
  const none = createAskSession({ ask: undefined, agent: {}, askMax: 2 })
  assert.equal(none.available, false)
  assert.equal((await none.askForDoubt({ id: 'q', question: '?' })).status, 'unavailable')
  const subagent = createAskSession({ ask: async () => ({}), agent: {}, askMax: 2, isSubagent: true })
  assert.equal(subagent.available, false)
})

test('an older Host that ignores timeoutMs still yields a timeout, not a thrown error', async () => {
  // The backstop aborts the request from this side. That must read as "the person
  // did not answer" — the caller parks and says so — never as a broken verifier.
  const session = createAskSession({
    ask: (request) => new Promise((resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }),
    agent: {},
    askMax: 2,
    askTimeoutMs: 1000,
  })
  const outcome = await session.askForDoubt({ id: 'q', question: '?' })
  assert.equal(outcome.status, 'timeout')
  // Only the round's own maintenance abort may still propagate as a throw.
  const maintenance = new AbortController()
  const pending = session.askForDoubt({ id: 'q2', question: '?', signal: maintenance.signal })
  maintenance.abort()
  await assert.rejects(pending)
})

test('sidecar names are safe and files are scoped, atomic to read back, and legacy-safe', () => {
  assert.equal(sidecarName('goal-1'), 'goal-1')
  // Separators collapse to `_`, so a path never escapes the sidecar directory
  // and a traversal fragment cannot masquerade as a Windows reserved name.
  assert.equal(sidecarName('../../con'), '_.._con')
  assert.equal(sidecarName('CON'), 'goal_CON', 'a bare reserved name gets a fallback prefix')
  assert.equal(sidecarName(''), 'goal_default')
  assert.equal(sidecarName('a b/c'), 'a_b_c')

  const root = mkdtempSync(join(tmpdir(), 'gi-sidecar-'))
  try {
    const store = createSidecarStore({ home: () => root })
    assert.equal(store.readSidecar('kind', 'g1', 's1'), undefined)
    assert.equal(store.writeSidecar('kind', 'g1', { version: 1 }, 's1'), true)
    const scoped = JSON.parse(readFileSync(join(root, 'kind', 's1__g1.json'), 'utf8'))
    assert.equal(scoped.sessionId, 's1', 'a scoped write is stamped with its session')
    assert.equal(store.readSidecar('kind', 'g1', 's1').version, 1)
    assert.equal(store.readSidecar('kind', 'g1', 's2'), undefined, 'another session may not read it')
    assert.equal(store.readSidecar('kind', 'g1', ''), undefined)

    // A pre-2.32.2 unscoped file without a sessionId stays readable.
    writeFileSync(join(root, 'kind', 'g2.json'), JSON.stringify({ legacy: true }))
    assert.equal(store.readSidecar('kind', 'g2', 'any-session').legacy, true)
    // ...but never one stamped for a different session.
    writeFileSync(join(root, 'kind', 'g3.json'), JSON.stringify({ sessionId: 'other' }))
    assert.equal(store.readSidecar('kind', 'g3', 'this-one'), undefined)
    // Corrupt files read as absent instead of throwing.
    writeFileSync(join(root, 'kind', 'g4.json'), '{not json')
    assert.equal(store.readSidecar('kind', 'g4', ''), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
