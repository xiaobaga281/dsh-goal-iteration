/**
 * Browser-half contract test: loads client.js inside a fake module-loader so the
 * shipped bundle is exercised exactly as DSH runs it, then asserts the row is
 * driven by the two projections, that the renderer key matches the node kind,
 * and that the row's configuration page writes the verifier route through the
 * page's `form`.
 * Run with: `node --test tests/client.test.mjs`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const source = readFileSync(join(process.cwd(), 'client.js'), 'utf8')

/** Cross-realm comparison helper: vm values carry a different Object prototype. */
const json = (value) => JSON.parse(JSON.stringify(value))

/** Visit every element the stub renderer produced, depth first. */
function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

/** Every element matching a predicate, in render order. */
function pick(node, test) {
  const found = []
  walk(node, (element) => { if (test(element)) found.push(element) })
  return found
}

/**
 * Run the bundle with stubbed React + document and return its exported object.
 * The hook stub keeps one slot list, so a component can be called again after
 * an event handler and read the state it wrote.
 */
function load() {
  let exported
  const elements = []
  const hooks = { slots: [], cursor: 0, effects: [], effectsCursor: 0 }
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    memo: (component) => component,
    useState: (initial) => {
      const index = hooks.cursor++
      if (!(index in hooks.slots)) hooks.slots[index] = initial
      return [hooks.slots[index], (next) => {
        hooks.slots[index] = typeof next === 'function' ? next(hooks.slots[index]) : next
      }]
    },
    // Run each effect slot once, the way a mounted component would, so the
    // catalog load fires and later renders see what it resolved to.
    useEffect: (effect) => {
      const index = hooks.effectsCursor++
      if (index in hooks.effects) return
      hooks.effects[index] = effect()
    },
    useMemo: (factory) => factory(),
    useCallback: (callback) => callback,
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: ({ factory }) => { exported = factory(() => react) } } },
    document: {
      head: {
        querySelector: () => null,
        append: (element) => elements.push(element),
      },
      createElement: () => ({ dataset: {}, textContent: '' }),
    },
    Symbol,
    Object,
    String,
    Number,
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox)
  return {
    exported,
    elements,
    /** Call a component as the slot renderer would, with fresh hook slots. */
    render(component, props) {
      hooks.cursor = 0
      hooks.effectsCursor = 0
      return component(props)
    },
  }
}

/** Minimal cordis context capturing every registration the browser half makes. */
function context(remote = null) {
  const captured = { end: null, definitions: [], slots: [], effects: [], locales: [] }
  const ctx = {
    effect: (run) => { captured.effects.push(run()) },
    locale: { register: (ns, dictionaries) => { captured.locales.push([ns, dictionaries]) } },
    uiConversation: {
      events: {
        register: (definition) => {
          // Mirrors the registry's own gate: a Definition either draws (target +
          // buildViewNode) or records (neither). Declaring only one throws at
          // registration time, which kills every Definition registered after it.
          assert.equal(
            definition.target === undefined,
            definition.buildViewNode === undefined,
            `Definition "${definition.kind}" must declare target and buildViewNode together`,
          )
          captured.definitions.push(definition)
          // One Definition: the row, drawn on its round's `turn/end`.
          if (definition.kind === 'goal-iteration-end') captured.end = definition
          return () => {}
        },
      },
    },
    slots: {
      inject: (name, build) => { captured.slots.push([name, build()]) },
      register: (options, component) => ({ options, component }),
    },
  }
  if (remote !== null) ctx.remote = remote
  // Cordis `ctx.get` reads a service without the `inject` requirement; the
  // client probes both spellings of the optional Remote namespace.
  ctx.get = (name) => {
    if (name === 'remote:models' || name === 'remote.models') return remote?.models
    if (name === 'remote:session' || name === 'remote.session') return remote?.session
    return undefined
  }
  return { captured, ctx }
}

/** A `ctx.remote` whose models namespace answers the live model directory. */
const catalogRemote = (groups) => ({
  models: { catalog: async () => ({ ok: true, value: { groups, failures: [] } }) },
})

/** Dispatch through the per-event-type matcher table the bundle registers. */
const matchOf = (definition, event) => {
  const table = definition.match
  if (typeof table === 'function') return table(event)
  const handler = table?.[event.type]
  return typeof handler === 'function' ? handler(event) : null
}

/** Translate through the dictionary the bundle registered, so text is real. */
const translator = (dictionary) => (key) => dictionary[key] ?? key

/** Register the bundle and hand back its zh dictionary as a translator. */
function boot(remote = null) {
  const loaded = load()
  const { ctx, captured } = context(remote)
  loaded.exported.apply(ctx)
  return { ...loaded, captured, t: translator(captured.locales[0][1].zh) }
}

/** The row component the chat view renders for this plugin. */
const rowComponent = (captured) => captured.slots
  .find(([name]) => name === 'conversation.chat.node')[1].component

/** The configuration face the Plugins page hands a row's entry. */function formFace(value, writes) {
  return {
    state: { status: 'ready', value, writable: true, revision: 7 },
    mutate: async (ops, revision) => { writes.push({ ops, revision }); return true },
  }
}

test('bundle exports inject/apply and installs one stylesheet', () => {
  const { exported, elements } = load()
  assert.deepEqual(json(exported.inject), ['uiConversation', 'slots', 'locale', 'remote'])
  assert.equal(json(exported.inject).some((name) => name.includes(':') || name.includes('remote.')), false, 'no associated Remote key is a required inject dependency')
  assert.equal(typeof exported.apply, 'function')

  const { ctx, captured } = context()
  exported.apply(ctx)
  assert.equal(captured.locales.length, 1)
  assert.equal(captured.locales[0][0], 'goalIteration')
  assert.equal(elements.length, 1)
  assert.match(elements[0].textContent, /目标自迭代|dsh-gi-row/)
  // The row's own configuration page shares the single stylesheet.
  assert.match(elements[0].textContent, /dsh-gi-cfg/)
})

/** The wrapper's row element, or undefined when the row drew nothing. */
const rowElement = (node) => pick(node, (element) => element.type === 'div'
  && element.props?.className === 'dsh-gi-row')[0]

/** The words the row speaks for itself. */
const wordsOf = (node) => rowElement(node)?.props?.['aria-label']

/** Every string the rendered tree carries, in render order. */
function textOf(node) {
  const out = []
  const visit = (value) => {
    if (typeof value === 'string') { out.push(value); return }
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (value === null || value === undefined || typeof value !== 'object') return
    for (const child of value.children ?? []) visit(child)
  }
  visit(node)
  return out.join(' ')
}

/** One round record as the Host folds it. */
const record = (round, patch = {}) => ({
  round, turn: round, ended: 'completed', landed: false, ...patch,
})

/** The two projections a row reads, as one resolver. */
const faces = (goal, rounds) => (key) => (
  key === 'goal' ? goal : key === 'goal-iteration' ? rounds : null
)

test('one Definition, and only a turn/end starts it', () => {
  const { exported } = load()
  const { ctx, captured } = context()
  exported.apply(ctx)

  // There is no longer a Definition over the message that opens a round: the
  // record lives in the Host's fold, so the browser has nothing to carry from
  // one event to the next.
  assert.deepEqual(json(captured.definitions.map((item) => item.kind)), ['goal-iteration-end'])
  const end = captured.end
  assert.equal(end.target, 'chat')
  assert.deepEqual(Object.keys(end.match), ['turn/end'])

  // Every `turn/end` starts exactly one context, keyed by its turn, so two
  // rounds can never share a row and one round can never grow two.
  const first = matchOf(end, { type: 'turn/end', seq: 40, data: { turn: 7 } })
  assert.deepEqual(json(first), { id: 'round-end#7', role: 'start' })
  assert.deepEqual(json(matchOf(end, { type: 'turn/end', seq: 40, data: { turn: 7 } })), json(first))
  assert.equal(matchOf(end, { type: 'turn/end', data: {} }), null)

  // The host-only change event never reaches the browser stream, and the goal
  // message is not this Definition's business any more.
  assert.equal(matchOf(end, { type: 'goal/change', data: { operation: 'edit', goal: { id: 'goal-1' } } }), null)
  assert.equal(matchOf(end, { type: 'user/message', data: { source: { kind: 'goal', goalId: 'g', round: 1, revision: 1 } } }), null)
})

test('the node names its place and nothing else', () => {
  const { exported } = load()
  const { ctx, captured } = context()
  exported.apply(ctx)
  const end = captured.end
  const endEvent = { type: 'turn/end', seq: 134, data: { turn: 3, reason: { kind: 'completed' } } }
  const location = { kind: 'turn', turn: { turn: 3, start: { seq: 120 }, end: endEvent, status: 'closed' } }
  const start = end.start({}, { event: endEvent, location })
  assert.deepEqual(json(start), { turn: 3 })

  const node = end.buildViewNode({ key: 'k', id: 'round-end#3', state: start, start: { event: endEvent, location }, matches: [] })
  assert.equal(node.kind, 'goal-iteration-divider')
  assert.equal(node.target, 'chat')
  assert.equal(node.visibility, 'visible')
  // The turn is the whole payload. Everything else the row says is read from
  // the projection, so a node can never carry a stale copy of a fact the Host
  // has since folded.
  assert.deepEqual(json(node.data), { turn: 3 })

  // The chat view sorts the transcript by `anchorSeq` — a float the host hands
  // out in the seq neighbourhood of each `turn/end` (N): the 继续执行目标 strip
  // sits at `turn/start.seq - 0.1`, the max-tokens notice at `N + 0.05`, the
  // 已完成 footer at `N + 0.1`. A node with no `anchorSeq` sorts on NaN and
  // lands wherever the comparator leaves it. The row takes `N + 0.2`: after its
  // own round has closed, before the next round's strip.
  assert.equal(node.anchorSeq, 134.2)
  assert.ok(node.anchorSeq < 135 - 0.1, 'before the next round\'s strip (turn/start.seq - 0.1)')
  // `groupTree: 'turn'` keeps the row inside its turn but outside the turn's
  // process disclosure; without it the node is folded with the tools whenever
  // the turn collapses.
  assert.equal(node.groupTree, 'turn')
  assert.equal(node.location, location)

  // A silent state and a turn the event does not carry both build nothing.
  assert.equal(end.buildViewNode({ key: 'k', id: 'x', state: { silent: true }, start: {}, matches: [] }), null)
  assert.equal(end.buildViewNode({ key: 'k', id: 'x', state: { turn: 'x' }, start: {}, matches: [] }), null)
  // Without a start Match there is no seq to anchor on; the node must still be
  // well-formed rather than carrying NaN into the comparator.
  assert.equal(end.buildViewNode({ key: 'k', id: 'round-end#3', state: start, start: {}, matches: [] }).anchorSeq, 0.2)
})

test('the row is drawn from the projection, and a turn no round opened draws nothing', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const goal = { goal: { id: 'goal-1', phase: 'active', objective: 'C' }, roundsStarted: 3 }

  // The turn is looked up in the fold. No record, no row — a turn the person
  // typed themselves never grows a goal line.
  assert.equal(render(view, { t, node: { data: { turn: 9 } }, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 3, rounds: [record(3)] }) }), null)
  // A turn that is not in the fold at all, and a goal that is gone, both draw
  // nothing rather than borrowing another round's words.
  assert.equal(render(view, { t, node: { data: { turn: 3 } }, useProjection: faces(goal, { goalId: 'goal-2', roundsStarted: 3, rounds: [record(3)] }) }), null)
  assert.equal(render(view, { t, node: { data: { turn: 3 } }, useProjection: faces({ goal: null }, { goalId: 'goal-1', roundsStarted: 3, rounds: [record(3)] }) }), null)
  // A browser bundle where the projection is not mounted is not a crash.
  assert.equal(render(view, { t, node: { data: { turn: 3 } }, useProjection: () => undefined }), null)

  // And when it is there, the words come from it.
  const drawn = render(view, { t, node: { data: { turn: 3 } }, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 3, rounds: [record(3, { landed: true })] }) })
  assert.equal(wordsOf(drawn), '目标已迭代')
  // Nothing in the bundle parses the prompt any more: the format the Host
  // writes is not a contract, and reading it was the one silent failure left.
  assert.ok(!source.includes('<goal_round'))
})

test('a create_goal audit in flight shows 自迭代 on its initial turn the moment that turn ends', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const goal = { goal: { id: 'goal-1', phase: 'active', objective: 'x' }, roundsStarted: 0 }
  const auditing = { goalId: 'goal-1', roundsStarted: 0, rounds: [record(0, { turn: 1, ended: 'completed', landed: false })] }
  const row = render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(goal, auditing) })
  assert.match(wordsOf(row), /^目标自迭代/)
  assert.equal(rowElement(row).props['data-live'], '')
  assert.equal(rowElement(row).props['data-settled'], undefined)

  // The audit lands (edit/resume): the same row switches to 已迭代 and stays
  // above the next round's 「继续执行目标」 header.
  const landed = { goalId: 'goal-1', roundsStarted: 0, rounds: [record(0, { turn: 1, landed: true })] }
  const done = render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(goal, landed) })
  assert.equal(wordsOf(done), '目标已迭代')
  // When the next goal round is running (round 1 opened, turn 2 not ended),
  // the round-0 row is still there — this is exactly the row the user saw
  // missing above the new round's header.
  const running = {
    goalId: 'goal-1',
    roundsStarted: 1,
    rounds: [record(0, { turn: 1, landed: true }), record(1, { turn: 2, ended: '', landed: false })],
  }
  const aboveNewRound = render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(goal, running) })
  assert.equal(wordsOf(aboveNewRound), '目标已迭代')
})

test('a goal round has no row while it runs; its row appears from its turn/end once the audit starts', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const goal = { goal: { id: 'goal-1', phase: 'active', objective: 'C' }, roundsStarted: 2 }
  // No node exists for the open turn: only turn/end registers a Definition.
  // When round 2 has ended and its audit is out, its turn/end node draws.
  const auditing = {
    goalId: 'goal-1',
    roundsStarted: 2,
    rounds: [record(1, { turn: 1, landed: true }), record(2, { turn: 2, ended: 'completed', landed: false })],
  }
  const row = render(view, { t, node: { data: { turn: 2 } }, useProjection: faces(goal, auditing) })
  assert.match(wordsOf(row), /^目标自迭代/)
  assert.equal(rowElement(row).props['data-live'], '')
  // A different turn with no round record never borrows the newest round.
  assert.equal(render(view, { t, node: { data: { turn: 8 } }, useProjection: faces(goal, auditing) }), null)
})

test('a create_goal that never iterated says 无需迭代 on its first turn', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const initial = record(0, {
    turn: 1,
    landed: true,
    verdict: { kind: 'passed', anchorHits: [], reason: '读回通过', route: '' },
  })
  const single = render(view, {
    t,
    node: { data: { turn: 1 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'complete', objective: 'x' }, roundsStarted: 0 },
      { goalId: 'goal-1', roundsStarted: 0, rounds: [initial] },
    ),
  })
  assert.match(wordsOf(single), /^目标无需迭代/)
  assert.equal(rowElement(single).props['data-noop'], '')

  // One goal round after the human turn is already an iteration. It must not
  // be spoken for as "无需迭代" merely because roundsStarted is 1.
  const oneGoalRound = [
    initial,
    record(1, {
      turn: 2,
      landed: true,
      verdict: { kind: 'passed', anchorHits: [], reason: '', route: '' },
    }),
  ]
  const oneGoal = { goal: { id: 'goal-1', phase: 'complete', objective: 'x' }, roundsStarted: 1 }
  const one = { goalId: 'goal-1', roundsStarted: 1, rounds: oneGoalRound }
  // Once the first goal round opens, the human turn's own row stays above the
  // next round's header as 已迭代 — never 无需迭代, and never erased.
  assert.match(wordsOf(render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(oneGoal, one) })), /^目标已迭代/)
  const oneGoalRendered = render(view, { t, node: { data: { turn: 2 } }, useProjection: faces(oneGoal, one) })
  assert.match(wordsOf(oneGoalRendered), /^目标已完成/)
  assert.ok(textOf(oneGoalRendered).includes('共 2 轮'), 'two-turn create_goal completion shows total round count')

  // Every completed round keeps its line for the life of the goal.
  const rounds = [
    initial,
    record(1, {
      turn: 2,
      landed: true,
      verdict: { kind: 'failed', anchorHits: [], reason: '', route: '' },
    }),
    record(2, {
      turn: 3,
      landed: true,
      verdict: { kind: 'passed', anchorHits: [], reason: '', route: '' },
    }),
  ]
  const goal = { goal: { id: 'goal-1', phase: 'complete', objective: 'x' }, roundsStarted: 2 }
  const all = { goalId: 'goal-1', roundsStarted: 2, rounds }
  assert.match(wordsOf(render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(goal, all) })), /^目标已迭代/)
  assert.match(wordsOf(render(view, { t, node: { data: { turn: 2 } }, useProjection: faces(goal, all) })), /^目标已迭代/)
  assert.match(wordsOf(render(view, { t, node: { data: { turn: 3 } }, useProjection: faces(goal, all) })), /^目标已完成/)
})

test('a non-goal session never draws a goal row', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const stale = {
    goalId: 'goal-old',
    roundsStarted: 0,
    rounds: [record(0, { turn: 1, landed: true })],
  }
  const node = { data: { turn: 1 } }
  for (const goalFace of [
    null,
    undefined,
    { goal: null },
    { goal: { id: 'goal-x' } },
    { goal: { id: '', phase: 'complete' } },
    // A closed/removed goal can leave its old id and rounds behind; the phase
    // allowlist is what keeps that history from turning into a live goal row.
    { goal: { id: 'goal-old', phase: 'cleared' } },
    { goal: { id: 'goal-old', phase: 'archived' } },
  ]) {
    const drawn = render(view, { t, node, useProjection: faces(goalFace, stale) })
    assert.equal(drawn, null)
    assert.ok(!textOf(drawn).includes('目标已迭代'))
    assert.ok(!textOf(drawn).includes('目标无需迭代'))
  }

  // The guard must not swallow a real goal: a normal landed round still draws.
  const live = render(view, {
    t,
    node,
    useProjection: faces(
      { goal: { id: 'goal-x', phase: 'active' } },
      { goalId: 'goal-x', roundsStarted: 1, rounds: [record(1, { turn: 1, landed: true })] },
    ),
  })
  assert.match(wordsOf(live), /^目标已迭代/)
})

test('a row only speaks for its own goal, and only a verdict makes it a control', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const goal = { goal: { id: 'goal-1', phase: 'active', objective: 'C' }, roundsStarted: 2 }
  const plain = render(view, { t, node: { data: { turn: 2 } }, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2)] }) })
  assert.equal(rowElement(plain).props.role, 'separator')
  assert.equal('tabIndex' in rowElement(plain).props, false)
  // A row with a verdict behind it opens on click, on Enter and on Space, and
  // says whether it is open.
  const one = record(2, { landed: true, verdict: { kind: 'failed', anchorHits: ['12 个指标全部接上真实数据源', '出处注释'], reason: '证据只有自述', route: 'p/b' } })
  const node = { data: { turn: 2 } }
  const closed = render(view, { t, node, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 2, rounds: [one] }) })
  const row = rowElement(closed)
  assert.equal(row.props.role, 'button')
  assert.equal(row.props.tabIndex, 0)
  assert.equal(row.props['aria-expanded'], 'false')
  assert.match(row.props['aria-label'], /目标已迭代/)
  assert.match(row.props['aria-label'], /展开本轮判决/)
  // Closed, it says nothing more than the words it always said.
  assert.ok(!textOf(closed).includes('证据只有自述'))

  row.props.onClick()
  const opened = render(view, { t, node, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 2, rounds: [one] }) })
  assert.equal(rowElement(opened).props['aria-expanded'], 'true')
  assert.match(rowElement(opened).props['aria-label'], /收起本轮判决/)
  const said = textOf(opened)
  assert.match(said, /判决/)
  assert.match(said, /未通过/)
  // Which of the anchor's words the round was checked against, between the
  // verdict and its reason.
  assert.match(said, /对应锚点/)
  assert.match(said, /12 个指标全部接上真实数据源｜出处注释/)
  assert.ok(said.indexOf('未通过') < said.indexOf('对应锚点') && said.indexOf('对应锚点') < said.indexOf('证据只有自述'))
  assert.match(said, /证据只有自述/)
  assert.match(said, /p\/b/)

  // Space opens it too, and the browser is not allowed to scroll instead.
  let prevented = 0
  const onKey = (key) => rowElement(render(view, { t, node, useProjection: faces(goal, { goalId: 'goal-1', roundsStarted: 2, rounds: [one] }) })).props.onKeyDown({ key, preventDefault: () => { prevented += 1 } })
  // Two fresh mounts for the two wordings below, because the open flag is the
  // component's own state and this harness keeps one slot list per bundle.
  onKey(' ')
  assert.equal(prevented, 1)
  onKey('Tab')
  assert.equal(prevented, 1)

  // A pass says it passed, and a verifier that broke says so in its own words.
  const passBoot = boot()
  const passView = rowComponent(passBoot.captured)
  const hello = record(2, { verdict: { kind: 'passed', reason: '', route: '' } })
  const passProps = {
    t: passBoot.t,
    node,
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'complete', objective: 'C' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [hello] },
    ),
  }
  rowElement(passBoot.render(passView, passProps)).props.onClick()
  const passed = passBoot.render(passView, passProps)
  assert.match(textOf(passed), /通过/)
  assert.match(textOf(passed), /没有留下理由/)
  // A verdict with no anchor clauses — a close, or a row from before 2.24 —
  // draws no anchor line at all.
  assert.doesNotMatch(textOf(passed), /对应锚点/)
  assert.doesNotMatch(textOf(passed), /Anchor clauses/)

  const brokeBoot = boot()
  const brokeView = rowComponent(brokeBoot.captured)
  const broken = record(2, { verdict: { kind: 'broken', reason: '路由不可达', route: '' } })
  const brokeProps = {
    t: brokeBoot.t,
    node,
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'C' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [broken] },
    ),
  }
  rowElement(brokeBoot.render(brokeView, brokeProps)).props.onClick()
  const stopped = brokeBoot.render(brokeView, brokeProps)
  assert.match(wordsOf(stopped), /目标已暂停/)
  assert.match(textOf(stopped), /目标发生错误/)
  assert.match(textOf(stopped), /验证器故障/)
  assert.match(textOf(stopped), /路由不可达/)
})


test('renderer key matches the node kind the row builder emits', () => {
  const { exported } = load()
  const { ctx, captured } = context()
  exported.apply(ctx)

  const registration = captured.slots.find(([name]) => name === 'conversation.chat.node')
  assert.ok(registration, 'conversation.chat.node must be registered')
  const [, view] = registration
  assert.equal(view.options.name, 'conversation.chat.node')
  // The slot key follows the *node* kind the Definition builds, not the
  // Definition kind itself.
  assert.equal(view.options.key, 'goal-iteration-divider')
  assert.equal(typeof view.component, 'function')
})

test('row configuration is registered under the package-row key', () => {
  const { exported } = load()
  const { ctx, captured } = context()
  exported.apply(ctx)

  const registration = captured.slots.find(([name]) => name === 'plugins.row.config')
  assert.ok(registration, 'plugins.row.config must be registered')
  const [, view] = registration
  assert.equal(view.options.name, 'plugins.row.config')
  // Must equal `<package name>#<row id>` or the Plugins page never shows it.
  assert.equal(view.options.key, 'dsh-goal-iteration#goal-iteration')
  assert.equal(view.options.locale, 'goalIteration')
})

test('the row summary names the route the verifier will use', () => {
  const { captured, render, t } = boot()
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const following = render(view.component, { view: 'summary', form: formFace({ provider: '', model: '', maxRounds: 8 }, []), t })
  assert.equal(following.children[0], '验证器：跟随会话模型')

  const pinned = render(view.component, { view: 'summary', form: formFace({ provider: 'WorkBuddy', model: 'DeepSeek-V4.1-Flash', maxRounds: 8 }, []), t })
  assert.equal(pinned.children[0], '验证器：WorkBuddy / DeepSeek-V4.1-Flash')

  const broken = render(view.component, { view: 'summary', form: undefined, t })
  assert.equal(broken.children[0], '验证器：配置不可用')
})

test('pinning a route writes both fields and the round budget', async () => {
  const { captured, render, t } = boot()
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const writes = []
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, writes)

  // Switching the mode alone must reveal the inputs: an empty route is not
  // "still following", or the person could never type one.
  render(view.component, { view: 'page', form, t })
  let node = render(view.component, { view: 'page', form, t })
  const select = pick(node, (element) => element.type === 'select')[0]
  assert.equal(select.props.value, 'follow')
  select.props.onChange({ target: { value: 'custom' } })

  node = render(view.component, { view: 'page', form, t })
  const inputs = pick(node, (element) => element.type === 'input')
  assert.equal(inputs.length, 3, 'route, model and round budget are editable')
  assert.equal(inputs[0].props.value, '')
  assert.equal(inputs[1].props.value, '')
  inputs[0].props.onChange({ target: { value: 'WorkBuddy' } })
  node = render(view.component, { view: 'page', form, t })
  pick(node, (element) => element.type === 'input')[1].props.onChange({ target: { value: 'DeepSeek-V4.1-Flash' } })

  node = render(view.component, { view: 'page', form, t })
  const save = pick(node, (element) => element.type === 'button' && element.props.className.includes('pri'))[0]
  assert.equal(save.props.disabled, false)
  await save.props.onClick()

  assert.equal(writes.length, 1)
  assert.deepEqual(json(writes[0].ops), [
    { op: 'set', path: ['provider'], value: 'WorkBuddy' },
    { op: 'set', path: ['model'], value: 'DeepSeek-V4.1-Flash' },
  ])
  assert.equal(writes[0].revision, 7)
})

test('clearing the route un-sets both fields so the verifier follows the session again', async () => {
  const { captured, render, t } = boot()
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const writes = []
  const form = formFace({ provider: 'WorkBuddy', model: 'DeepSeek-V4.1-Flash', maxRounds: 8 }, writes)

  render(view.component, { view: 'page', form, t })
  let node = render(view.component, { view: 'page', form, t })
  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'follow' } })

  node = render(view.component, { view: 'page', form, t })
  const save = pick(node, (element) => element.type === 'button' && element.props.className.includes('pri'))[0]
  await save.props.onClick()

  assert.deepEqual(json(writes[0].ops), [
    { op: 'unset', path: ['provider'] },
    { op: 'unset', path: ['model'] },
  ])
})

test('an incomplete route cannot be saved', () => {
  const { captured, render, t } = boot()
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const form = formFace({ provider: '', model: '', maxRounds: 8 }, [])
  render(view.component, { view: 'page', form, t })
  let node = render(view.component, { view: 'page', form, t })
  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = render(view.component, { view: 'page', form, t })
  pick(node, (element) => element.type === 'input')[0].props.onChange({ target: { value: 'WorkBuddy' } })

  node = render(view.component, { view: 'page', form, t })
  const save = pick(node, (element) => element.type === 'button' && element.props.className.includes('pri'))[0]
  assert.equal(save.props.disabled, true)
})

test('a configuration the Host cannot write says so instead of pretending', () => {
  const { captured, render, t } = boot()
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const node = render(view.component, { view: 'page', form: undefined, t })
  assert.match(JSON.stringify(node), /当前无法读写这个插件的配置/)

  const loading = render(view.component, {
    view: 'page',
    t,
    form: { state: { status: 'loading', value: undefined, writable: true }, mutate: async () => true },
  })
  assert.match(JSON.stringify(loading), /读取中/)
})

test('a live model catalog turns the two route fields into pickers', async () => {
  const groups = [
    { id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'deepseek-v4', name: 'DeepSeek-V4.1-Flash' }] },
    { id: 'loomy', name: 'Loomy', models: [{ id: 'spark', name: 'Spark-X2.6' }] },
  ]
  const { captured, render, t } = boot(catalogRemote(groups))
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const writes = []
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, writes)
  const page = { view: 'page', form, t }
  render(view.component, page)
  // Let the catalog promise settle; the second render is what a person sees.
  await new Promise((resolve) => setTimeout(resolve, 0))
  let node = render(view.component, page)

  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = render(view.component, page)
  const selects = pick(node, (element) => element.type === 'select')
  assert.equal(selects.length, 3, 'mode, route and model are all pickers')
  assert.deepEqual(
    json(selects[1].children.map((option) => option.props.value)),
    ['', 'workbuddy', 'loomy'],
  )
  // Only the round budget is still typed by hand.
  assert.equal(pick(node, (element) => element.type === 'input').length, 1)

  // Picking a provider stores its id and drops a model from another provider.
  selects[1].props.onChange({ target: { value: 'workbuddy' } })
  node = render(view.component, page)
  const picked = pick(node, (element) => element.type === 'select')
  assert.equal(picked[1].props.value, 'workbuddy')
  assert.equal(picked[2].props.value, '')

  picked[2].props.onChange({ target: { value: 'deepseek-v4' } })
  node = render(view.component, page)
  const save = pick(node, (element) => element.type === 'button' && element.props.className.includes('pri'))[0]
  await save.props.onClick()
  assert.deepEqual(json(writes[0].ops), [
    { op: 'set', path: ['provider'], value: 'workbuddy' },
    { op: 'set', path: ['model'], value: 'deepseek-v4' },
  ])
})

test('the models namespace is preferred over the legacy session catalog', async () => {
  const groups = [{ id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'deepseek-v4', name: 'DeepSeek-V4.1-Flash' }] }]
  let modelsCalls = 0
  let sessionCalls = 0
  const remote = {
    models: { catalog: async () => { modelsCalls += 1; return { ok: true, value: { groups, failures: [] } } } },
    session: { modelCatalog: async () => { sessionCalls += 1; return { ok: true, value: { groups: [], failures: [] } } } },
  }
  const { captured, render, t } = boot(remote)
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, [])
  const page = { view: 'page', form, t }
  render(view.component, page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  let node = render(view.component, page)
  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = render(view.component, page)
  const selects = pick(node, (element) => element.type === 'select')
  assert.equal(selects.length, 3, 'the current models namespace drives the pickers')
  assert.equal(modelsCalls, 1)
  assert.equal(sessionCalls, 0, 'the legacy method is not called when models exists')
})

test('the colon Remote namespace key is tried before the legacy dot key', async () => {
  const groups = [{ id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'deepseek-v4', name: 'DeepSeek-V4.1-Flash' }] }]
  const seen = []
  const loaded = load()
  const { ctx, captured } = context(null)
  // Simulate a host where only the legacy dot spelling exists: the client
  // must first try the canonical 0.4 name, then fall back to the dot name.
  ctx.get = (name) => {
    seen.push(name)
    if (name === 'remote.models') return { catalog: async () => ({ ok: true, value: { groups, failures: [] } }) }
    return undefined
  }
  loaded.exported.apply(ctx)
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, [])
  const page = { view: 'page', form, t: translator(captured.locales[0][1].zh) }
  loaded.render(view.component, page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  let node = loaded.render(view.component, page)
  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = loaded.render(view.component, page)
  assert.equal(pick(node, (element) => element.type === 'select').length, 3)
  assert.deepEqual(seen.slice(0, 2), ['remote:models', 'remote.models'], 'colon key first, legacy dot key second')
})

test('an older Host with only session.modelCatalog still gets pickers', async () => {
  const groups = [{ id: 'loomy', name: 'Loomy', models: [{ id: 'spark', name: 'Spark-X2.6' }] }]
  const { captured, render, t } = boot({ session: { modelCatalog: async () => ({ ok: true, value: { groups, failures: [] } }) } })
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, [])
  const page = { view: 'page', form, t }
  render(view.component, page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  let node = render(view.component, page)
  pick(node, (element) => element.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = render(view.component, page)
  const selects = pick(node, (element) => element.type === 'select')
  assert.equal(selects.length, 3, 'the old session method still turns the fields into pickers')
  assert.deepEqual(json(selects[1].children.map((option) => option.props.value)), ['', 'loomy'])
})

test('the summary shows catalog names rather than stored ids', async () => {
  const groups = [
    { id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'deepseek-v4', name: 'DeepSeek-V4.1-Flash' }] },
  ]
  const { captured, render, t } = boot(catalogRemote(groups))
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const form = formFace({ provider: 'workbuddy', model: 'deepseek-v4', maxRounds: 8 }, [])
  render(view.component, { view: 'summary', form, t })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const node = render(view.component, { view: 'summary', form, t })
  assert.equal(node.children[0], '验证器：WorkBuddy / DeepSeek-V4.1-Flash')
})

test('a stored route the catalog no longer lists stays visible instead of silently swapping', async () => {
  const groups = [{ id: 'loomy', name: 'Loomy', models: [{ id: 'spark', name: 'Spark-X2.6' }] }]
  const { captured, render, t } = boot(catalogRemote(groups))
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const form = formFace({ provider: 'gone', model: 'ghost', maxRounds: 8 }, [])
  const page = { view: 'page', form, t }
  render(view.component, page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const node = render(view.component, page)

  const selects = pick(node, (element) => element.type === 'select')
  const routeValues = selects[1].children.map((option) => option.props.value)
  assert.deepEqual(json(routeValues), ['', 'loomy', 'gone'])
  const routeLabels = selects[1].children.map((option) => option.children[0])
  assert.match(routeLabels[2], /已不在目录中/)
  // The stale model is shown under the stale route, not dropped.
  assert.deepEqual(json(selects[2].children.map((option) => option.props.value)), ['', 'ghost'])
})

// The row says one of seven things, and which one is a pure function of the
// facts the Host folded. This walks the whole table: every phase, with and
// without a landed verdict, on the newest round and on an earlier one. A close
// is the one case where the phase outranks a landing: an iterated goal that has
// completed says 已完成 on its newest row, not 已迭代. If a cell changes, it
// changes here first — nothing about the row's words is decided anywhere else.

test('every word the row can say comes from one table', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  // `landed` is the Host's reading of the round; `newest` is the goal's round
  // counter. The row is a pure function of those two facts and the goal's
  // phase, and this walks the whole table.
  const draw = ({ phase, landed = false, newest = true, round = 2 }) => {
    const roundsStarted = newest ? round : round + 1
    return render(view, {
      t,
      node: { data: { turn: round } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase, objective: 'x' }, roundsStarted },
        { goalId: 'goal-1', roundsStarted, rounds: [record(round, { landed })] },
      ),
    })
  }
  const words = (node) => (node === null ? '（不画）' : rowElement(node).props['aria-label'])

  // phase     landed  newest  → words
  const table = [
    // A close on the newest round outranks a landing: the goal finished here,
    // and a goal that really iterated (two or more rounds) says 已完成. Its
    // earlier landed rows still say 已迭代, because that is what they did.
    ['complete', true, true, '目标已完成'],
    ['complete', false, true, '目标已完成'],
    // A landed round keeps its words whatever the goal did afterwards, and
    // whether or not a later round has opened.
    ['active', true, true, '目标已迭代'],
    ['active', true, false, '目标已迭代'],
    ['paused', true, false, '目标已迭代'],
    ['complete', true, false, '目标已迭代'],
    // The audit of the newest round is still out.
    ['active', false, true, '目标自迭代'],
    // A park, a block or a close is said once — on the newest round.
    ['paused', false, true, '目标已暂停'],
    ['blocked', false, true, '目标受阻'],
    // An earlier round that did not land has no words of its own: it neither
    // iterated nor is where the goal stopped.
    ['active', false, false, '（不画）'],
    ['paused', false, false, '（不画）'],
    ['blocked', false, false, '（不画）'],
    ['complete', false, false, '（不画）'],
  ]
  for (const [phase, landed, newest, expected] of table) {
    const got = words(draw({ phase, landed, newest }))
    assert.equal(got, expected, `${phase} landed=${landed} newest=${newest}`)
  }

  // Round one is read by the same table. Until 2.24.1 the two iteration words
  // were withheld from it, so the line above the second round's 「继续执行目标」
  // never drew, and every later row read as if it belonged to the round after
  // the one it describes.
  for (const [landed, expected] of [[false, '目标自迭代'], [true, '目标已迭代']]) {
    const got = words(draw({ phase: 'active', landed, round: 1 }))
    assert.equal(got, expected, `round one, landed=${landed}`)
  }

  // Right words in the wrong skin is still the wrong row: each state carries its
  // own marker, and the sweep exists only while the audit is actually running.
  const skin = (node) => Object.keys(rowElement(node).props).filter((key) => key.startsWith('data-')).sort()
  assert.deepEqual(skin(draw({ phase: 'active' })), ['data-goal-iteration', 'data-live'])
  assert.deepEqual(skin(draw({ phase: 'active', landed: true })), ['data-done', 'data-goal-iteration'])
  assert.deepEqual(skin(draw({ phase: 'paused' })), ['data-goal-iteration', 'data-halt', 'data-paused'])
  assert.deepEqual(skin(draw({ phase: 'blocked' })), ['data-blocked', 'data-goal-iteration', 'data-halt'])
  assert.deepEqual(skin(draw({ phase: 'complete' })), ['data-complete', 'data-goal-iteration'])
  assert.deepEqual(skin(draw({ phase: 'complete', landed: true })), ['data-complete', 'data-goal-iteration'])
  // One round, never opened a second: the closing row is a no-op, not a
  // completion, even though the passing audit wrote its verdict into objective.
  assert.deepEqual(skin(draw({ phase: 'complete', round: 1, landed: true })), ['data-goal-iteration', 'data-noop'])

  // A closing line after several rounds carries the count; a single-round one
  // does not pad itself with "共 1 轮".
  assert.ok(textOf(draw({ phase: 'complete', round: 4, newest: true })).includes('共 4 轮'))
  assert.ok(!textOf(draw({ phase: 'complete', round: 1 })).includes('共 1 轮'))

  // A pause caused by a verifier that could not answer says so — and it is the
  // verdict that says it, not a phrase the row greps out of the objective.
  const brokenRow = (verdict) => render(view, {
    t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'x' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { verdict })] },
    ),
  })
  assert.match(textOf(brokenRow({ kind: 'broken', reason: '路由不可达', route: '' })), /目标发生错误/)
  const contractRow = textOf(brokenRow({ kind: 'contract', reason: '合同未通过校验：要求 r5 的 quote 不在锚点里', route: '' }))
  assert.match(contractRow, /目标合同未通过校验/, 'a rejected contract says so instead of blaming the verifier')
  assert.ok(!contractRow.includes('目标发生错误'))
  assert.ok(!contractRow.includes('验证器故障'))
  assert.ok(!textOf(draw({ phase: 'paused' })).includes('目标发生错误'))
})

test('a round that ended any way still has its own line, and an earlier one keeps it', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const show = (item, phase, objective, roundsStarted) => {
    const out = render(view, {
      t,
      node: { data: { turn: item.turn } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase, objective }, roundsStarted },
        { goalId: 'goal-1', roundsStarted, rounds: [item] },
      ),
    })
    return out === null ? null : rowElement(out).props['aria-label']
  }
  // The row exists whatever closed the turn: a person who paused mid-round still
  // has to be able to read where the goal stopped.
  for (const ended of ['aborted', 'interrupted', 'error', 'max-tokens', 'forked', 'completed']) {
    assert.ok(show(record(3, { ended }), 'active', 'C', 3), `a ${ended} round still gets its row`)
  }

  // A three-round goal, read while round three's audit is still out.
  const C = '【锚点】x【上轮遗留】…【本轮焦点】v3'
  // Round one ran on the goal's own words; its audit re-aimed the goal, so it
  // landed and keeps that word even though two rounds have opened since.
  assert.equal(show(record(1, { landed: true }), 'active', C, 3), '目标已迭代')
  // Round two ran on an earlier objective and the goal has moved on to C — it
  // landed, and it keeps those words even though a later round has started since.
  assert.equal(show(record(2, { landed: true }), 'active', C, 3), '目标已迭代')
  // Round three opened on C and the goal still says C: the turn is over and the
  // verdict is not back. That line has to be there the moment the round ends.
  assert.equal(show(record(3), 'active', C, 3), '目标自迭代')
})

test('a round the person stopped never claims the landing of the round after it', () => {
  // The real stream this was written against (session s2, four rounds):
  //   seq 161 turn/end t2 aborted    → r2 stopped by hand, never audited
  //   seq 164 resume                 → r3 opens on the *same* objective
  //   seq 270 turn/end t3 completed  → r3 audited, objective rewritten
  // Until 2.18.2 both r2 and r3 read "目标已迭代": r2 only compared objectives,
  // saw the goal no longer said what r2 ran on, and took r3's landing for its
  // own. `landed` is now decided by the Host's fold, which only credits a round
  // whose own turn was audited (tests/projection.test.mjs walks that fold); the
  // row's job is to say what it is given, once, on the round it happened to.
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const show = (item, phase, objective, roundsStarted) => {
    const out = render(view, {
      t,
      node: { data: { turn: item.turn } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase, objective }, roundsStarted },
        { goalId: 'goal-1', roundsStarted, rounds: [item] },
      ),
    })
    return out === null ? null : rowElement(out).props['aria-label']
  }
  const B = '【锚点】x【本轮焦点】v2'
  const r2 = record(2, { ended: 'aborted' })
  const r3 = record(3, { landed: true })

  // While r2 is the newest round the row still speaks — about the goal, not
  // about a landing: stopped and paused → 已暂停; resumed by hand → 自迭代.
  assert.equal(show(r2, 'paused', B, 2), '目标已暂停')
  assert.equal(show(r2, 'active', B, 2), '目标自迭代')
  // r3 opens on the same words: r2 is no longer the newest round and never
  // landed, so the line between the two strips disappears.
  assert.equal(show(r2, 'active', B, 3), null)
  // r3's audit rewrites the objective. That landing belongs to r3 alone, and it
  // survives the goal being paused afterwards.
  assert.equal(show(r3, 'active', B, 3), '目标已迭代')
  assert.equal(show(r3, 'paused', B, 3), '目标已迭代')
  // A single-round goal closes without opening a second round. Even when the
  // passing audit wrote its verdict into the objective (`landed` true), there
  // was no iteration to report: it says 无需迭代, not 已完成.
  assert.equal(show(record(1, { landed: true }), 'complete', '写一个精美的散文', 1), '目标无需迭代')
  // A completed multi-round goal says 已完成 on its newest row, even though the
  // passing audit also changed the objective.
  assert.equal(show(record(2, { landed: true }), 'complete', '写一个精美的散文', 2), '目标已完成')
})


test('every colour is a Host theme alias; the only literals left are artwork', () => {
  // Names as defined by `@deepseek-ai/dsh-client-ui-theme`. A misspelt alias
  // (`bg-l2`, `state-warning-primary`) resolves to nothing and silently falls
  // back to the dark-theme literal, so a wrong name is a light-theme bug.
  const known = new Set([
    'bg-base', 'bg-layer-1', 'bg-layer-2', 'bg-layer-3', 'bg-overlay', 'bg-skeleton',
    'border-l1', 'border-l2', 'border-l3', 'border-l4', 'border-selected',
    'label-primary', 'label-secondary', 'label-tertiary', 'label-caption', 'label-dimmed', 'label-on-color',
    'state-business-primary', 'state-business-tertiary', 'state-done-primary',
    'state-error-primary', 'state-error-secondary', 'state-warn-primary', 'state-warn-secondary',
    'state-success-primary', 'state-success-secondary', 'state-success-tertiary',
  ])
  const used = new Set([...source.matchAll(/--dsw-alias-([a-z0-9-]+)/g)].map((match) => match[1]))
  for (const name of used) assert.ok(known.has(name), `unknown theme alias: --dsw-alias-${name}`)
  assert.ok(used.has('state-success-primary') && used.has('state-error-primary'))

  const withoutFallbacks = source.replace(/var\(--dsw-alias-[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g, 'var(alias)')
  const bare = [...withoutFallbacks.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0].toLowerCase())
  const artwork = new Set(['#fff', '#000'])
  assert.deepEqual([...new Set(bare.filter((colour) => !artwork.has(colour)))], [])
})

test('the sweep brightens the glyphs themselves via background-clip:text without a hazy overlay', () => {
  // The overlay `.hl` hides its own `.lab` spacer and only sweeps the side
  // hairlines; the glyphs themselves brighten via single-layer
  // `background-clip: text` so there is neither an opaque duplicate nor a
  // fuzzy text-shadow fog crossing the letters.
  assert.match(source, /\.\$\{P\}hl \.\$\{P\}lab\{visibility:hidden/)
  assert.ok(!/\.\$\{P\}hl \.\$\{P\}lab\{[^}]*label-on-color/.test(source))
  assert.ok(!source.includes('text-shadow:'))
  assert.ok(source.includes('background-clip:text'))
  // The hairline overlay must still reserve the subtitle's width, or its side
  // rules drift out of register with the row underneath.
  assert.ok(source.includes('.${P}ghost{visibility:hidden}'))
  assert.ok(source.includes('className: `${P}sub ${P}ghost`'))
})

test('both dictionaries carry the same keys, and every key is spoken somewhere', () => {
  const { captured } = boot()
  const [, dictionaries] = captured.locales[0]
  const zhKeys = Object.keys(dictionaries.zh).sort()
  assert.deepEqual(Object.keys(dictionaries.en).sort(), zhKeys)
  // Spoken either directly (`t('…')`) or through the LOOK table's `label` field.
  const spoken = new Set([...source.matchAll(/'((?:label|cfg)\.[A-Za-z.]+)'/g)].map((match) => match[1]))
  for (const key of zhKeys) assert.ok(spoken.has(key), `dictionary key never used: ${key}`)
})
test('replay says 已完成 when a closed goal really iterated', async () => {
  const { composeObjective } = await import('../logic.js')
  const written = composeObjective({ anchor: 'A', focus: 'B', verdict: { kind: 'failed', reason: 'Needs a second round',
    audit: { goalId: 'g1', turn: 1, revision: 2 } } }, 2000)
  const { replayStream } = await import('../tools/replay.mjs')
  const goal = (objective, phase = 'active') => ({ id: 'g1', objective, phase })
  const events = [
    { seq: 1, type: 'goal/change', data: { kind: 'goal/change', operation: 'create', goal: goal('A') } },
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    { seq: 3, type: 'user/message', data: { turn: 1, source: { kind: 'goal', goalId: 'g1', round: 1 } } },
    { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 5, type: 'goal/change', data: { kind: 'goal/change', operation: 'edit', goal: { ...goal(written), revision: 2 } } },
    { seq: 6, type: 'turn/start', data: { turn: 2 } },
    { seq: 7, type: 'user/message', data: { turn: 2, source: { kind: 'goal', goalId: 'g1', round: 2 } } },
    { seq: 8, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    { seq: 9, type: 'goal/change', data: { kind: 'goal/change', operation: 'complete', goal: goal('B', 'complete') } },
  ]
  const { rounds } = replayStream(events, process.cwd())
  assert.deepEqual(rounds.map((round) => round.words), ['已迭代', '已完成'])
})

test('a sanitised transcript reads back exactly as the screen did', async () => {
  const { replayStream } = await import('../tools/replay.mjs')
  const events = readFileSync(join(process.cwd(), 'tests/fixtures/stream-park-resume.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const { rounds, trace } = replayStream(events, process.cwd())
  // Four rounds: the goal's first round — audited like any other, its landing
  // is what opened round two —, a round the person stopped, the round that
  // landed after it, and the one the goal was paused in.
  assert.deepEqual(rounds, [
    { round: 1, words: '已迭代', ended: 'completed' },
    { round: 2, words: '·', ended: 'aborted' },
    { round: 3, words: '已迭代', ended: 'completed' },
    { round: 4, words: '已暂停', ended: 'aborted' },
  ])
  // Along the way: round one speaks the moment its turn closes and lands on its
  // audit; the stopped round spoke while it was the newest, round three speaks
  // the moment its turn closes (audit still out), the landing goes to round
  // three alone, and the pause is said on round four. Each line is "what the
  // screen read right after seq N", so a log line that changes nothing does
  // not need its own entry.
  const at = (seq) => trace.filter((line) => line.seq <= seq).at(-1).rows.join(' ')
  assert.equal(at(12), 'r1:自迭代')
  // The old focus-only format has no verifier receipt. Wait for the actual driver handoff.
  assert.equal(at(31), 'r1:自迭代')
  assert.equal(at(44), 'r1:已迭代 r2:自迭代')
  assert.equal(at(61), 'r1:已迭代 r2:已暂停')
  assert.equal(at(64), 'r1:已迭代 r2:自迭代')
  assert.equal(at(90), 'r1:已迭代 r2:· r3:自迭代')
  assert.equal(at(91), 'r1:已迭代 r2:· r3:自迭代')
  assert.equal(at(130), 'r1:已迭代 r2:· r3:已迭代 r4:已暂停')
})

test('a newest round that parked via objective edit renders 目标已暂停 (and error subtitle when broken)', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const stoppedRow = render(view, {
    t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'parked' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { landed: true, verdict: { kind: 'stopped', reason: '目标已达成 · 待人工确认', route: 'p/m' } })] },
    ),
  })
  assert.match(wordsOf(stoppedRow), /^目标已暂停/)
  assert.equal(rowElement(stoppedRow).props['data-paused'], '')

  const brokenRow = render(view, {
    t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'broken' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { landed: true, verdict: { kind: 'broken', reason: 'timeout', route: 'p/m' } })] },
    ),
  })
  assert.match(wordsOf(brokenRow), /^目标已暂停/)
  assert.match(textOf(brokenRow), /目标发生错误/)

  // A create_goal that parks on turn 1 (round 0) still shows its paused row so the user can expand why.
  const initialPaused = render(view, {
    t,
    node: { data: { turn: 1 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'parked' }, roundsStarted: 0 },
      { goalId: 'goal-1', roundsStarted: 0, rounds: [record(0, { turn: 1, landed: true, verdict: { kind: 'stopped', reason: '目标合同待确认', route: '' } })] },
    ),
  })
  assert.match(wordsOf(initialPaused), /^目标已暂停/)
})

test('history mounts skip replay while live transitions animate all outcomes and drawer closes smoothly', async () => {
  const histBoot = boot()
  const histView = rowComponent(histBoot.captured)
  const settledNode = histBoot.render(histView, {
    t: histBoot.t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'complete', objective: 'done' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { landed: true, verdict: { kind: 'passed', reason: 'ok', route: '' } })] },
    ),
  })
  assert.equal('data-settled' in settledNode.props, true)
  assert.equal('data-from-live' in settledNode.props, false)
  assert.equal(pick(settledNode, (el) => el.props?.className === 'dsh-gi-hl').length, 0)

  // Live transition from iterating -> paused/blocked keeps wrapper data-from-live and dual cur/nxt spans
  for (const [phase, expected] of [['paused', '目标已暂停'], ['blocked', '目标受阻']]) {
    const liveBoot = boot()
    const liveView = rowComponent(liveBoot.captured)
    const active = liveBoot.render(liveView, {
      t: liveBoot.t,
      node: { data: { turn: 2 } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase: 'active', objective: 'run' }, roundsStarted: 2 },
        { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2)] },
      ),
    })
    assert.equal('data-settled' in active.props, false)
    assert.equal(pick(active, (el) => el.props?.className === 'dsh-gi-hl').length, 1)
    assert.equal(pick(active, (el) => typeof el.props?.className === 'string' && el.props.className.includes('dsh-gi-nxt')).length, 2)

    const halted = liveBoot.render(liveView, {
      t: liveBoot.t,
      node: { data: { turn: 2 } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase, objective: 'run' }, roundsStarted: 2 },
        { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { verdict: { kind: 'stopped', reason: 'wait', route: '' } })] },
      ),
    })
    assert.equal('data-settled' in halted.props, false)
    assert.equal('data-from-live' in halted.props, true)
    assert.match(wordsOf(halted), new RegExp(`^${expected}`))
    const nxtSpans = pick(halted, (el) => typeof el.props?.className === 'string' && el.props.className.includes('dsh-gi-nxt'))
    assert.ok(nxtSpans.some((el) => el.children.includes(expected)))

    // Accordion open -> closing -> unmounted cleanly
    rowElement(halted).props.onClick()
    const props = {
      t: liveBoot.t,
      node: { data: { turn: 2 } },
      useProjection: faces(
        { goal: { id: 'goal-1', phase, objective: 'run' }, roundsStarted: 2 },
        { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { verdict: { kind: 'stopped', reason: 'wait', route: '' } })] },
      ),
    }
    const opened = liveBoot.render(liveView, props)
    assert.equal(pick(opened, (el) => el.props?.className === 'dsh-gi-dwrap')[0]?.props['data-open'], 'true')
    rowElement(opened).props.onClick()
    const closing = liveBoot.render(liveView, props)
    assert.equal(pick(closing, (el) => el.props?.className === 'dsh-gi-dwrap')[0]?.props['data-open'], 'false')
    await new Promise((resolve) => setTimeout(resolve, 380))
    const unmounted = liveBoot.render(liveView, props)
    assert.equal(pick(unmounted, (el) => el.props?.className === 'dsh-gi-dwrap').length, 0)
  }

  // GPU-friendly stylesheet without blur(2px), drop-shadow, or hazy text-shadow mask over glyphs
  assert.ok(!source.includes('blur(2px)'))
  assert.ok(!source.includes('drop-shadow('))
  assert.ok(!source.includes('text-shadow:'))
  assert.ok(source.includes('background-clip:text'))
  assert.ok(source.includes('visibility:hidden;transition:none'))
  assert.ok(source.includes('overflow-anchor:none'))
})

test('verdict drawer uses interruptible WAAPI height animation without scroll-anchor jank, and forced-colors resets text clip', () => {
  assert.ok(source.includes('contain:layout style'))
  assert.doesNotMatch(source, /dwrap[^}]*margin-top/)
  assert.match(source, /@keyframes \$\{P\}scan-land\{/)
  assert.match(source, /animation:\$\{P\}scan-land 1\.35s linear 1 both/)
  assert.match(source, /@media\(forced-colors:active\)/)

  // Exercise WAAPI ref lifecycle: mount expand -> collapse -> onfinish unmount, plus mid-collapse reversal
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const props = {
    t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'paused', objective: 'run' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(2, { landed: true, verdict: { kind: 'stopped', reason: 'wait', route: '' } })] },
    ),
  }
  const anims = []
  let liveHeight = 96
  const fakeEl = {
    scrollHeight: 96,
    getBoundingClientRect: () => ({ height: liveHeight }),
    animate(keyframes, options) {
      const anim = {
        keyframes: json(keyframes),
        options: json(options),
        cancelled: false,
        pauses: 0,
        plays: 0,
        onfinish: null,
        oncancel: null,
        pause() { this.pauses += 1 },
        play() { this.plays += 1 },
        cancel() { this.cancelled = true; this.oncancel?.() },
      }
      anims.push(anim)
      return anim
    },
  }
  rowElement(render(view, props)).props.onClick()
  const opened = render(view, props)
  const wrap = pick(opened, (el) => el.props?.className === 'dsh-gi-dwrap')[0]
  assert.equal(typeof wrap.props.ref, 'function')
  // Mounting ref starts expand WAAPI from 0px -> 96px
  wrap.props.ref(fakeEl)
  assert.equal(anims.length, 1)
  assert.equal(anims[0].keyframes[0].height, '0px')
  assert.equal(anims[0].keyframes[1].height, '96px')
  // Fluid, immediately responsive curve; no pause waiting for an extra frame.
  assert.equal(anims[0].options.duration, 400)
  assert.equal(anims[0].options.easing, 'cubic-bezier(0.25, 0.1, 0.25, 1)')
  assert.equal(anims[0].pauses, 0, 'open starts in the click frame, not one frame later')

  // Clicking collapse starts WAAPI from live height -> 0px
  liveHeight = 64
  rowElement(opened).props.onClick()
  const closing = render(view, props)
  assert.equal(anims[0].cancelled, true, 'in-flight expand animation is cancelled before closing')
  assert.equal(anims.length, 2)
  assert.equal(anims[1].keyframes[0].height, '64px')
  assert.equal(anims[1].keyframes.at(-1).height, '0px')
  assert.equal(anims[1].options.duration, 320)
  assert.equal(anims[1].options.easing, 'cubic-bezier(0.25, 0.1, 0.25, 1)')
  assert.equal(anims[1].pauses, 0, 'collapse starts in the click frame, not one frame later')
  assert.equal(pick(closing, (el) => el.props?.className === 'dsh-gi-dwrap')[0]?.props['data-open'], 'false')

  // Clicking expand mid-collapse smoothly reverses from current height instead of snapping
  liveHeight = 28
  rowElement(closing).props.onClick()
  const reopened = render(view, props)
  assert.equal(anims[1].cancelled, true)
  assert.equal(anims.length, 3)
  assert.equal(anims[2].keyframes[0].height, '28px')
  assert.equal(anims[2].keyframes[1].height, '96px')

  // Closing cleanly unmounts on `anim.onfinish`
  liveHeight = 96
  rowElement(reopened).props.onClick()
  render(view, props)
  assert.equal(anims.length, 4)
  anims[3].onfinish()
  // The finished fill:both animation must stay applied until React removes the
  // node; canceling it in onfinish snaps the full panel back for a frame.
  assert.equal(anims[3].cancelled, false, 'collapse keeps its 0px/opacity-0 fill while unmounting')
  assert.equal(pick(render(view, props), (el) => el.props?.className === 'dsh-gi-dwrap').length, 0)
  // React detaches the ref during unmount; that is where the animation is released.
  wrap.props.ref(null)
  assert.equal(anims[3].cancelled, true, 'unmount ref cleanup releases the held close animation')
})

test('stopped or broken rounds never render as green done, settled rows emit one span, and Divider resets on identity change', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)

  // Non-newest stopped round stays amber paused even after a later round opened
  const oldStopped = render(view, {
    t,
    node: { data: { turn: 1 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'active', objective: 'r2' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(1, { landed: true, verdict: { kind: 'stopped', reason: '停机', route: '' } }), record(2)] },
    ),
  })
  assert.equal(rowElement(oldStopped).props['data-paused'], '')
  assert.match(wordsOf(oldStopped), /^目标已暂停/)

  // Open the drawer on goal-1:turn 1, then switch the same mounted Divider to goal-2:turn 2
  rowElement(oldStopped).props.onClick()
  const opened = render(view, {
    t,
    node: { data: { turn: 1 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'active', objective: 'r2' }, roundsStarted: 2 },
      { goalId: 'goal-1', roundsStarted: 2, rounds: [record(1, { landed: true, verdict: { kind: 'stopped', reason: '停机', route: '' } }), record(2)] },
    ),
  })
  assert.equal(rowElement(opened).props['aria-expanded'], 'true')

  // Key repeat on Enter/Space is ignored while open
  let prevented = 0
  rowElement(opened).props.onKeyDown({ key: 'Enter', repeat: true, preventDefault: () => { prevented += 1 } })
  assert.equal(prevented, 0)

  const switched = render(view, {
    t,
    node: { data: { turn: 2 } },
    useProjection: faces(
      { goal: { id: 'goal-2', phase: 'complete', objective: 'ok' }, roundsStarted: 2 },
      { goalId: 'goal-2', roundsStarted: 2, rounds: [record(2, { landed: true, verdict: { kind: 'passed', reason: '通过', route: '' } })] },
    ),
  })
  assert.equal(rowElement(switched).props['aria-expanded'], 'false', 'switching goalId:turn closes stale drawer')
  assert.equal(pick(switched, (el) => el.props?.className === 'dsh-gi-dwrap').length, 0)
  // Settled history row renders a single text span with no phantom "目标自迭代"
  assert.equal(textOf(switched).includes('目标自迭代'), false)
  assert.equal(pick(switched, (el) => typeof el.props?.className === 'string' && el.props.className.includes('dsh-gi-cur')).length, 0)
})

test('SettingsCard allows clearing maxRounds during typing, preserves saved flash, and updates model placeholder after choosing route', async () => {
  const groups = [{ id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'm1', name: 'Model 1' }] }]
  const { captured, render, t } = boot(catalogRemote(groups))
  const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')

  const writes = []
  const form = formFace({ provider: '', model: '', maxRounds: 8 }, writes)
  const page = { view: 'page', form, t }
  render(view.component, page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  let node = render(view.component, page)

  // Switch to custom and choose a provider -> model placeholder changes from 先选路由 to 选择模型
  pick(node, (el) => el.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
  node = render(view.component, page)
  assert.equal(pick(node, (el) => el.type === 'select')[2].children[0].children[0], '先选路由')
  pick(node, (el) => el.type === 'select')[1].props.onChange({ target: { value: 'workbuddy' } })
  node = render(view.component, page)
  assert.equal(pick(node, (el) => el.type === 'select')[2].children[0].children[0], '选择模型')
  pick(node, (el) => el.type === 'select')[2].props.onChange({ target: { value: 'm1' } })

  // Clear maxRounds input with Backspace -> stays empty, shows range error, disables Save (does not snap to "1")
  node = render(view.component, page)
  const roundInput = pick(node, (el) => el.type === 'input')[0]
  roundInput.props.onChange({ target: { value: '' } })
  node = render(view.component, page)
  assert.equal(pick(node, (el) => el.type === 'input')[0].props.value, '')
  assert.equal(pick(node, (el) => el.type === 'button' && el.props.className.includes('pri'))[0].props.disabled, true)
  assert.match(textOf(node), /1 到 256/)

  // Type valid "12" and save -> flash "已保存" persists after save and clears on next edit
  pick(node, (el) => el.type === 'input')[0].props.onChange({ target: { value: '12' } })
  node = render(view.component, page)
  const saveBtn = pick(node, (el) => el.type === 'button' && el.props.className.includes('pri'))[0]
  assert.equal(saveBtn.props.disabled, false)
  await saveBtn.props.onClick()
  node = render(view.component, page)
  assert.match(textOf(node), /已保存/)

  // Subsequent edit clears stale "已保存" flash
  pick(node, (el) => el.type === 'input')[0].props.onChange({ target: { value: '14' } })
  node = render(view.component, page)
  assert.equal(textOf(node).includes('已保存'), false)
  assert.match(textOf(node), /有未保存的修改/)
})

// ── accessibility: readable ink, a real focus ring, one live region ─────────

test('readable ink, a forced-colors focus ring and a clipped live region are in the stylesheet', () => {
  // A status word is 11.5px body text. The raw state colours are lamp-bright —
  // #22C55E on a light page is about 2.3:1 — so text takes a mix with the
  // foreground and the raw colour is left to the rules.
  assert.match(source, /--gi-done-ink:color-mix\(in srgb,var\(--gi-done\) 45%,var\(--gi-fg\)\)/)
  assert.match(source, /--gi-warn-ink:color-mix\(in srgb,var\(--gi-warn\) 45%,var\(--gi-fg\)\)/)
  assert.match(source, /\.\$\{P\}row\[data-done\],\.\$\{P\}row\[data-noop\],\.\$\{P\}row\[data-complete\]\{--gi-ink:var\(--gi-done-ink\)\}/)
  assert.match(source, /\.\$\{P\}row\[data-paused\]\{--gi-ink:var\(--gi-warn-ink\)\}/)
  assert.match(source, /\.\$\{P\}row\[data-blocked\]\{--gi-ink:var\(--gi-block-ink\)\}/)
  // CJK glyph ink is taller than a line-height:1 box; the gradient is clipped to
// the box, so a short line box made the bottom strokes vanish mid-sweep.
  assert.match(source, /\.\$\{P\}t\{grid-area:1\/1;display:block;line-height:1\.5;/)
  assert.match(source, /\.\$\{P\}sub\{[^}]*line-height:1\.5;/)
  // The drawer's key column is 11px text too; `label-caption` reads ~2.1:1.
  assert.match(source, /\.\$\{P\}vkey\{color:var\(--dsw-alias-label-secondary/)
  assert.doesNotMatch(source, /var\(--dsw-alias-label-caption/)
  // Forced colours does not paint box-shadow, so the ring has to be an outline.
  assert.match(source, /\.\$\{P\}row\[role=button\]:focus-visible\{outline:2px solid CanvasText;outline-offset:2px\}/)
  // The live region is clipped, not `display:none`, or nobody would hear it.
  assert.match(source, /\.\$\{P\}sr\{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;/)
  assert.match(source, /overflow:hidden;clip:rect\(0 0 0 0\);clip-path:inset\(50%\);white-space:nowrap/)
  // aria-controls is attached only while the drawer element is mounted (below).
  assert.match(source, /attrs\['aria-controls'\] = panelId/)
  assert.match(source, /role: 'status', 'aria-live': 'polite'/)
  // An archived line is neutral and never sweeps.
  assert.match(source, /\.\$\{P\}row\[data-archived\]\{--gi-ink:var\(--gi-label-secondary\)\}/)
  assert.match(source, /\.\$\{P\}row\[data-archived\] \.\$\{P\}hl\{display:none;animation:none\}/)

  // The second sentence ("共 N 轮 · 账本已清", "目标发生错误") is 10.5px text, so
  // it cannot be both the dimmest ink (~3.7:1 for label-tertiary on a light
  // page) and dimmed again by opacity — that is nowhere near 4.5:1. It takes
  // the measured secondary ink, and neither its resting rule nor the `subin`
  // entrance leaves a residual opacity behind (`fill: both` makes the last
  // keyframe permanent, so the animation must end at 1).
  assert.match(source, /--gi-label-secondary:var\(--dsw-alias-label-secondary,rgba\(255,255,255,\.62\)\)/)
  assert.match(source, /\.\$\{P\}sub\{flex:0 0 auto;color:var\(--gi-label-secondary\);font-size:10\.5px;/)
  assert.match(source, /@keyframes \$\{P\}subin\{0%\{opacity:0;transform:translateY\(3px\)\}100%\{opacity:1;transform:none\}\}/)
  assert.match(source, /\.\$\{P\}row\[data-noop\] \.\$\{P\}sub,\.\$\{P\}row\[data-complete\] \.\$\{P\}sub\{color:var\(--gi-done-ink\)\}/)
  assert.match(source, /`color:var\(--gi-warn-ink\)\}`/)
  assert.doesNotMatch(source, /\.\$\{P\}sub[^`]*opacity/)
  assert.doesNotMatch(source, /\.\$\{P\}why[^`]*opacity/)

  // The resting row ink (the `iterating` line, and the base every state mixes
  // from) and the verdict panel's 11px body are text too: both take the measured
  // secondary tier, and the row no longer declares the tertiary one at all — a
  // stale `var(--gi-label)` would silently resolve to nothing.
  assert.match(source, /`--gi-ink:var\(--gi-label-secondary\);`/)
  assert.match(source, /letter-spacing:\.02em;color:var\(--gi-label-secondary\)\}/)
  assert.doesNotMatch(source, /var\(--gi-label\)/)

  // The settings page's helper text is text too: 12px notes, the unsaved hint
  // and the input placeholder all resolve through `--gi-fg3`, which now points
  // at the same measured tier — and the tertiary alias is gone from the file, so
  // no small print can quietly fall back to 3.7:1 again.
  assert.match(source, /`--gi-fg3:var\(--dsw-alias-label-secondary,rgba\(255,255,255,\.62\)\);`/)
  assert.match(source, /\.\$\{P\}note\{font-size:12px;line-height:1\.6;color:var\(--gi-fg3\)\}/)
  assert.match(source, /\.\$\{P\}stat\{font-size:12px;color:var\(--gi-fg3\);/)
  assert.doesNotMatch(source, /--dsw-alias-label-tertiary/)
})

test('the row name carries its second sentence, and Escape closes the drawer', async () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const verdict = { kind: 'passed', anchorHits: [], reason: '读回通过', route: 'p/m' }
  const props = {
    t,
    node: { data: { turn: 3 } },
    useProjection: faces(
      { goal: { id: 'goal-1', phase: 'complete', objective: 'x' }, roundsStarted: 3 },
      { goalId: 'goal-1', roundsStarted: 3, rounds: [record(3, { landed: true, verdict })] },
    ),
  }
  const closed = render(view, props)
  const row = rowElement(closed)
  assert.equal(row.props.role, 'button')
  assert.equal(row.props['aria-expanded'], 'false')
  // Inside a button the visible children are presentational, so the sub clause
  // is folded into the name: word · sub · action, in that order.
  assert.equal(row.props['aria-label'], '目标已完成 · 共 3 轮 · 账本已清 · 展开本轮判决')
  // Collapsed rows do not name a panel that is not in the DOM.
  assert.equal(row.props['aria-controls'], undefined)

  let prevented = 0
  let stopped = 0
  const press = (node, key) => rowElement(node).props.onKeyDown({
    key,
    preventDefault: () => { prevented += 1 },
    stopPropagation: () => { stopped += 1 },
  })
  // A closed row must let Escape through: another layer may own the key.
  press(closed, 'Escape')
  assert.equal(prevented, 0)
  assert.equal(stopped, 0)

  row.props.onClick()
  const opened = render(view, props)
  assert.equal(rowElement(opened).props['aria-expanded'], 'true')
  const drawer = pick(opened, (el) => el.props?.className === 'dsh-gi-dwrap')[0]
  assert.equal(drawer.props.id, rowElement(opened).props['aria-controls'], 'the panel is the element the row controls')

  press(opened, 'Escape')
  assert.equal(prevented, 1, 'Escape is consumed by the open drawer')
  assert.equal(stopped, 1, 'and does not reach an outer layer')
  const closing = render(view, props)
  assert.equal(rowElement(closing).props['aria-expanded'], 'false')
  assert.equal(pick(closing, (el) => el.props?.className === 'dsh-gi-dwrap')[0]?.props['data-open'], 'false')

  // …and it un-mounts when the collapse animation ends, as click-closing does.
  await new Promise((resolve) => setTimeout(resolve, 400))
  const shut = render(view, props)
  assert.equal(pick(shut, (el) => el.props?.className === 'dsh-gi-dwrap').length, 0)
  assert.ok(!textOf(shut).includes('读回通过'))
})

test('only the newest round carries a polite live region', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const goal = { goal: { id: 'goal-1', phase: 'active', objective: 'x' }, roundsStarted: 3 }
  const rounds = { goalId: 'goal-1', roundsStarted: 3, rounds: [record(2, { landed: true }), record(3)] }

  const newest = render(view, { t, node: { data: { turn: 3 } }, useProjection: faces(goal, rounds) })
  const live = pick(newest, (el) => el.props?.role === 'status')
  assert.equal(live.length, 1)
  assert.equal(live[0].props['aria-live'], 'polite')
  assert.equal(live[0].props.className, 'dsh-gi-sr')
  assert.deepEqual(json(live[0].children), ['目标自迭代'])
  // Outside the row: inside a role=button it would be presentational.
  assert.equal(rowElement(newest).children.includes(live[0]), false)

  // A history row still draws its own line, but announces nothing.
  const old = render(view, { t, node: { data: { turn: 2 } }, useProjection: faces(goal, rounds) })
  assert.match(wordsOf(old), /^目标已迭代/)
  assert.equal(pick(old, (el) => el.props?.role === 'status').length, 0)
})

// ── the model catalog is another bundle's JSON ──────────────────────────────

test('a half-shaped catalog degrades to typed ids instead of throwing', async () => {
  const cases = [
    { groups: {} },
    { groups: [{ models: {} }] },
    { groups: [{ id: 'workbuddy', models: {} }] },
    { groups: 'nope', failures: [] },
    { groups: [null, 7, 'x'] },
    { get groups() { throw new Error('boom') } },
    null,
  ]
  for (const value of cases) {
    const { captured, render, t } = boot({ models: { catalog: async () => ({ ok: true, value }) } })
    const [, view] = captured.slots.find(([name]) => name === 'plugins.row.config')
    const form = formFace({ provider: '', model: '', maxRounds: 8 }, [])
    const page = { view: 'page', form, t }
    render(view.component, page)
    await new Promise((resolve) => setTimeout(resolve, 0))
    let node = render(view.component, page)

    // Switching to "pin a route" must survive whatever the catalog turned out to
    // be: a picker when something usable arrived, the typed fallback otherwise.
    pick(node, (el) => el.type === 'select')[0].props.onChange({ target: { value: 'custom' } })
    node = render(view.component, page)
    const selects = pick(node, (el) => el.type === 'select')
    if (selects.length > 1) {
      assert.ok(selects[1].children.length >= 1, 'a usable group still renders a route option')
    } else {
      assert.ok(pick(node, (el) => el.type === 'input').length >= 2, 'no catalog falls back to typed ids')
    }

    // The summary face reads the same normalised object, so it cannot throw here
    // either — it names the stored ids when the catalog cannot.
    const summary = render(view.component, {
      view: 'summary',
      t,
      form: formFace({ provider: 'gone', model: 'ghost', maxRounds: 8 }, []),
    })
    assert.equal(summary.children[0], '验证器：gone / ghost')
  }

  // A well-shaped catalog keeps its names; an unnamed model falls back to its id.
  const good = boot(catalogRemote([{ id: 'wb', name: 'WorkBuddy', models: [{ id: 'm1' }, { id: '' }, null] }]))
  const [, page] = good.captured.slots.find(([name]) => name === 'plugins.row.config')
  const form = formFace({ provider: 'wb', model: 'm1', maxRounds: 8 }, [])
  good.render(page.component, { view: 'summary', form, t: good.t })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const summary = good.render(page.component, { view: 'summary', form, t: good.t })
  assert.equal(summary.children[0], '验证器：WorkBuddy / m1')
})

// ── a second goal in one session keeps the earlier lines ────────────────────

test('starting another goal preserves the rendered parking verdict and its reason', async () => {
  const { composeObjective, emptyRounds, foldRounds, roundsView } = await import('../logic.js')
  for (const [kind, visible] of [
    ['stopped', '目标已暂停'], ['contract', '目标已暂停 · 目标合同未通过校验'],
    ['broken', '目标已暂停 · 目标发生错误'], ['failed', '目标已迭代'],
  ]) {
    const { captured, render, t } = boot(), view = rowComponent(captured)
    let seq = 0
    const event = (type, data) => ({ seq: ++seq, type, data })
    const change = (id, operation, revision, objective, phase, roundsStarted) => event('goal/change', {
      kind: 'goal/change', version: 1, operation, goal: { id, revision, objective, phase }, roundsStarted,
    })
    const anchor = 'Render a report', reason = 'Fixture ' + kind
    const rewritten = composeObjective({ anchor, focus: 'Check it',
      verdict: { kind, reason, audit: { goalId: 'first', turn: 1, revision: 2 } } }, 2000)
    const parked = kind !== 'failed', phase = parked ? 'paused' : 'active'
    const events = [change('first', 'create', 1, anchor, 'active', 0), event('turn/start', { turn: 1 }),
      event('user/message', { role: 'user', source: { kind: 'goal', goalId: 'first', round: 1, revision: 1 } }),
      event('turn/end', { turn: 1, reason: { kind: 'completed' } }), change('first', 'edit', 2, rewritten, 'active', 1),
      change('first', parked ? 'pause' : 'resume', 3, rewritten, phase, 1)]
    const first = events.reduce(foldRounds, emptyRounds())
    const archived = foldRounds(first, change('second', 'create', 1, 'New goal', 'active', 0))
    const draw = (state, id, phase) => render(view, {
      t, node: { data: { turn: 1 } }, useProjection: faces({ goal: { id, phase } }, roundsView(state)),
    })
    const label = visible + ' · 展开本轮判决'
    assert.equal(wordsOf(draw(first, 'first', phase)), label, kind)
    const row = draw(archived, 'second', 'active')
    assert.equal(wordsOf(row), label, kind)
    assert.equal(Object.hasOwn(rowElement(row).props, 'data-paused'), parked)
    assert.equal(rowElement(row).props['data-archived'], '')
    assert.equal(Object.hasOwn(row.props, 'data-settled'), true)
    rowElement(row).props.onClick()
    assert.match(textOf(draw(archived, 'second', 'active')), new RegExp(reason))
  }
})

test('a second goal keeps the earlier goal’s lines as archived rows', () => {
  const { captured, render, t } = boot()
  const view = rowComponent(captured)
  const oldRounds = [
    record(0, { turn: 1, landed: true, verdict: { kind: 'passed', reason: '首轮通过', route: '' } }),
    record(1, { turn: 2, landed: true, verdict: { kind: 'failed', reason: '证据只有自述', route: 'p/m' } }),
    record(2, { turn: 3, verdict: { kind: 'passed', reason: '完成', route: 'p/m' } }),
    record(3, { turn: 5 }),
  ]
  const face = {
    goalId: 'goal-2',
    roundsStarted: 1,
    rounds: [record(1, { turn: 4, landed: true, verdict: { kind: 'failed', reason: '', route: '' } })],
    previous: [{ goalId: 'goal-1', roundsStarted: 3, rounds: oldRounds }],
  }
  const goal = { goal: { id: 'goal-2', phase: 'active', objective: 'B' }, roundsStarted: 1 }
  const draw = (turn) => render(view, { t, node: { data: { turn } }, useProjection: faces(goal, face) })

  // The live goal's own round is untouched by the archive, and says nothing
  // about the old goal: no archive marker, no stale phase.
  const live = draw(4)
  assert.equal(rowElement(live).props.role, 'button')
  assert.equal('data-archived' in rowElement(live).props, false)
  assert.equal('data-archived' in live.props, false)

  // A passing verdict on the old goal still says that goal completed — read
  // from the round, not from the goal now on screen.
  const passed = draw(3)
  assert.equal(rowElement(passed).props['data-archived'], '')
  assert.equal('data-settled' in passed.props, true, 'archive mounts settled, never replays the sweep')
  assert.equal(pick(passed, (el) => el.props?.className === 'dsh-gi-hl').length, 0)
  assert.equal(wordsOf(passed), '目标已完成 · 共 4 轮 · 账本已清 · 展开本轮判决')

  // Its drawer still opens, from the old round's own verdict.
  rowElement(passed).props.onClick()
  const opened = draw(3)
  const drawer = pick(opened, (el) => el.props?.className === 'dsh-gi-dwrap')[0]
  assert.equal(drawer.props.id, rowElement(opened).props['aria-controls'])
  assert.match(textOf(opened), /通过/)
  assert.match(textOf(opened), /p\/m/)

  // A landed rewrite on the old goal keeps its own word.
  const landed = draw(2)
  assert.equal(rowElement(landed).props['data-archived'], '')
  assert.match(wordsOf(landed), /^目标已迭代/)
  assert.equal('data-settled' in landed.props, true)

  // A round with nothing to report about the old goal is neutral archive: no
  // verdict, so it is a separator and announces nothing.
  const neutral = draw(5)
  assert.equal(rowElement(neutral).props.role, 'separator')
  assert.equal(wordsOf(neutral), '目标已归档')
  assert.equal(rowElement(neutral).props['data-archived'], '')
  assert.equal('data-settled' in neutral.props, true)
  assert.equal(pick(neutral, (el) => el.props?.role === 'status').length, 0)

  // Without `previous` an old turn draws nothing, exactly as before.
  const bare = { goalId: 'goal-2', roundsStarted: 1, rounds: [record(1, { turn: 4 })] }
  assert.equal(render(view, { t, node: { data: { turn: 3 } }, useProjection: faces(goal, bare) }), null)

  // An archive entry without a usable `roundsStarted` still draws its line; it
  // just has no count to add.
  const noCount = render(view, {
    t,
    node: { data: { turn: 3 } },
    useProjection: faces(goal, {
      ...bare,
      previous: [{ goalId: 'goal-1', roundsStarted: 'many', rounds: [{ turn: 3 }] }],
    }),
  })
  assert.equal(wordsOf(noCount), '目标已归档')

  // An entry that only flags `initial` still counts the person's own turn in
  // the total, exactly as a round-0 record would.
  const flagged = render(view, {
    t,
    node: { data: { turn: 7 } },
    useProjection: faces(goal, {
      ...bare,
      previous: [{
        goalId: 'goal-1',
        roundsStarted: 2,
        initial: true,
        rounds: [record(2, { turn: 7, verdict: { kind: 'passed', reason: '', route: '' } })],
      }],
    }),
  })
  assert.equal(wordsOf(flagged), '目标已完成 · 共 3 轮 · 账本已清 · 展开本轮判决')

  // A half-shaped archive is simply no archive — never a crash.
  for (const previous of [
    'nope', 7, null, {},
    [null, 5, 'x'],
    [{ goalId: '', rounds: oldRounds }],
    [{ goalId: 'goal-2', rounds: oldRounds }],
    [{ goalId: 'goal-1', rounds: {} }],
    [{ goalId: 'goal-1', rounds: [null, 'x', { turn: 9 }] }],
    [{ goalId: 'goal-1', roundsStarted: 'many', rounds: [{ turn: 3 }] }],
  ]) {
    const drawn = render(view, { t, node: { data: { turn: 1 } }, useProjection: faces(goal, { ...bare, previous }) })
    assert.equal(drawn, null, `previous=${String(JSON.stringify(previous))}`)
  }
})
