/**
 * dsh-goal-iteration — goal-mode self-iteration.
 *
 * DSH's native goal mode already runs an objective across automatic rounds.
 * What it leaves to the executing model is the judgement "am I done", so a goal
 * quietly loses its aim: every round the model reports progress, marks itself
 * complete, and the user has to start the next round by hand.
 *
 * This plugin moves three things out of the model's hands:
 *
 *   1. Completion authority. Inside an armed goal round, `update_goal`
 *      complete/pause is denied by a tool guard; a system-prompt section says
 *      so up front. Only the runtime ends a goal.
 *   2. The next round's aim. After every goal turn the plugin disarms automatic
 *      continuation, asks an independent, tool-less verifier to audit the round
 *      against the user's literal anchor, and writes the verdict back:
 *        passed                    → complete
 *        failed + focus            → rewrite objective (anchor kept verbatim), resume
 *        failed, no focus          → stop with the ledger, do not spin
 *        budget or stall reached   → stop with the ledger, do not spin
 *        verifier broke            → stop, do not spin; re-audited after resume
 *   3. The anchor. The objective is a five-part document — anchor (verbatim,
 *      never rewritten), the open ledger (only evidence closes an item), the
 *      round focus, what the last audit decided, and the acceptance list — so
 *      sharpening a goal can never drift away from what the user actually asked
 *      for.
 *
 * Derived state lives in the existing `goal` session projection, in this
 * plugin's own `goal-iteration` projection (one row per round, folded once on
 * the Host), and in the goal service; nothing is appended to the durable log
 * from inside an event handler.
 *
 * @module dsh-goal-iteration
 */

import { createRequire } from 'node:module'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_VERIFIER_SYSTEM,
  resolveConfig,
  findAnchor,
  parseObjective,
  composeObjective,
  unparkObjective,
  lastGoalRound,
  isGoalRoundTurn,
  isGoalCreationTurn,
  collectRoundEvidence,
  latestTodos,
  removedTodos,
  lastAssistantMessage,
  extractJson,
  normalizeVerdict,
  quoteAnchor,
  ANCHOR_RETRY_NOTE,
  verifyCitedPaths,
  buildVerifierInput,
  findSessionRoute,
  turnEndReason,
  isBrokenReason,
  routeStillBroken,
  goalHistory,
  detectStall,
  PARK,
  emptyRounds,
  foldRounds,
  cachedRoundsView,
  newestRound,
  roundOfTurn,
  roundsStateSchema,
  roundsViewSchema,
} from './logic.js'

/**
 * Resolve DSH-internal packages from the running installation anchor: a
 * profile-linked plugin is not a child of DSH's node_modules.
 */
const dshRequire = createRequire(
  `${process.env.DSH_INSTALL_DIR || process.cwd()}/package.json`,
)
const schemastery = dshRequire('@deepseek-ai/schemastery')
const z = schemastery.default ?? schemastery
const { createUserMessage } = dshRequire('@deepseek-ai/dsh-llm')
const { isVolatile } = dshRequire('@deepseek-ai/cosmokit')

/** Diagnostic name of this Host plugin. */
export const name = 'goal-iteration'

/** Services required at activation. */
export const inject = ['agents', 'goals', 'llm', 'tools', 'systemPrompt', 'sessions', 'sessionProjections']

/** Source kind of the auxiliary verifier call. */
const VERIFIER_SOURCE = { kind: 'goal-iteration-verifier' }

/**
 * One projection unit over the session log: every goal round this session ran,
 * what it was aimed at, how its turn ended, and what the audit decided.
 *
 * It is the plugin's own reading of its own rounds. The browser row used to
 * re-derive that by parsing the `<goal_round>` prompt off the message content,
 * which is a prompt format rather than a contract; folding it once on the Host
 * makes the row read numbers instead of prose, and takes the regex away from
 * the one place a Host format change would silently blank the UI.
 *
 * `summary: false` keeps the session-list payload as it was: a row of the
 * conversation needs this, a session row does not.
 */
const ROUND_PROJECTION = {
  key: 'goal-iteration',
  stateSchema: roundsStateSchema,
  init: () => emptyRounds(),
  apply: foldRounds,
  wire: { viewSchema: roundsViewSchema, view: cachedRoundsView, summary: false },
  stateVersion: 1,
}

/** Told to the model once, before it plans anything, so it never stalls on "done". */
const AUTHORITY_TEXT = [
  '## 目标模式：完成权不在你手里',
  '',
  '本会话有一个激活中的目标。规则如下：',
  '',
  '- 你不能自行判定目标完成。在目标轮次里调用 `update_goal` 的 `complete` 或 `pause` 会被拒绝。',
  '- 每一轮结束后，运行时会用一个独立验证器对照目标锚点审计这一轮的真实证据：',
  '  通过则目标收工，未通过则自动把下一轮焦点写进目标并继续，不需要用户手动催下一轮。',
  '- 因此这一轮请把当前焦点做到「能拿出证据」的程度，并在最终回复里写清三件事：',
  '  做了什么、证据在哪里（文件/命令/输出）、按锚点还欠什么。',
  '- 如果确实受阻（缺少凭据、外部服务不可用、需要人决策），调用 `update_goal` 的 `blocked` 并写明受阻条件。',
].join('\n')

/**
 * Loader config schema.
 *
 * `provider`, `model` and `maxRounds` are `.volatile()`: the Plugins page only
 * lists a row's configuration when at least one field can be edited without
 * remounting the plugin (`volatileForm` in `@deepseek-ai/dsh-settings`), and a
 * verifier route that needed a restart to take effect would be worse than
 * hand-editing the profile. Volatile fields parse into `{ get() }` references,
 * so they are read where they are used instead of copied at activation.
 */
export const Config = z.object({
  enabled: z.boolean().default(true),
  provider: z.string().default('').volatile(),
  model: z.string().default('').volatile(),
  system: z.string().default(''),
  maxEvidenceChars: z.number().step(1).min(1000).max(200000).default(14000),
  maxObjectiveChars: z.number().step(1).min(200).max(8000).default(4000),
  maxRounds: z.number().step(1).min(1).max(256).default(8).volatile(),
  stallRounds: z.number().step(1).min(2).max(20).default(3),
  verifierMaxTokens: z.number().step(1).min(64).max(8192).default(2400),
  verifierTimeoutMs: z.number().step(1).min(1000).max(300000).default(60000),
  diagMaxBytes: z.number().step(1).min(65536).max(536870912).default(5242880),
})

/** Detach volatile references so the live config reads as plain data again. */
function plainConfig(value) {
  if (isVolatile(value)) return plainConfig(value.get())
  if (Array.isArray(value)) return value.map(plainConfig)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plainConfig(child)]))
  }
  return value
}

/** Re-export the default prompt for consumers/tests. */
export { DEFAULT_VERIFIER_SYSTEM }

/** One-shot verifier call: no tools, full history in, strict JSON out. */
async function callVerifier(ctx, route, cfg, input, signal) {
  let call
  try {
    call = await ctx.llm.prepareCall({
      provider: route.provider,
      model: route.model,
      maxTokens: cfg.verifierMaxTokens,
    }, signal)
  } catch (error) {
    // Tag it so the caller can tell "the route is down" from "the model
    // answered badly": only the former is worth remembering.
    if (error !== null && typeof error === 'object') error.routeUnreachable = true
    throw error
  }
  const messages = [createUserMessage({
    content: [{ type: 'text', text: input }],
    source: VERIFIER_SOURCE,
  })]
  let text = ''
  for await (const chunk of call.stream({
    ...call.config,
    messages,
    system: cfg.system,
    purpose: 'goal-iteration-verifier',
    signal,
  })) {
    if (signal.aborted) break
    if (chunk.type === 'text-delta') text += chunk.text
  }
  return text
}

/**
 * How long one verifier route may take. The window grows with the evidence: a
 * 14K-character round on a slow route is not the same question as a 2K one, and
 * a timeout that ignores that parks long rounds for being long. Capped at
 * twice the base so a huge round cannot hold the goal hostage for minutes.
 */
function attemptTimeoutMs(cfg, inputChars) {
  const base = cfg.verifierTimeoutMs
  return Math.min(base * 2, Math.round(base + Number(inputChars) / 150))
}

/**
 * The model this conversation itself runs on: the live selection, or — when the
 * selection is empty — the route the last real call went through. This is the
 * safety net the audit falls back to, so it must never come back half-filled.
 */
function sessionRouteOf(defaultModel, events) {
  const selection = defaultModel?.currentSelection?.()
  if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string'
    && selection.provider !== '' && selection.model !== '') {
    return { provider: selection.provider, model: selection.model }
  }
  return findSessionRoute(events)
}

/**
 * Accept a provider display name where the registry expects an adapter id.
 * The settings page stores ids, but a profile written by hand may carry the
 * name shown in the model menu; translating it here keeps that value usable
 * instead of turning it into an unroutable call.
 */
function canonicalProvider(ctx, route) {
  if (route === null || route === undefined) return route
  try {
    const providers = ctx.llm.listProviders()
    if (providers.some((item) => item !== null && typeof item === 'object' && item.id === route.provider)) {
      return route
    }
    const byName = providers.find((item) => item !== null && typeof item === 'object' && item.name === route.provider)
    if (byName !== undefined) return { provider: byName.id, model: route.model }
  } catch { /* registry unavailable: keep the stored value */ }
  return route
}

/**
 * One line in the Host log. `logger` is a cordis built-in that is present on
 * every context in practice, so it is not listed in `inject`; the optional
 * call keeps the plugin loadable on a Host where it is not.
 */
function makeLogger(ctx) {
  const seen = new Set()
  return (message) => {
    if (seen.has(message)) return
    seen.add(message)
    try {
      ctx.logger?.warn?.(`goal-iteration: ${message}`)
    } catch {
      try { console.warn(`goal-iteration: ${message}`) } catch { /* reporting is not the failure */ }
    }
  }
}

/**
 * Append-only decision trail, kept to a size a person can still open. The host
 * logger is ephemeral and deduplicated, so a skipped verification leaves no
 * trace anyone can read afterwards; this file is the one place a round's
 * outcome can be reconstructed without the UI. Once it outgrows `maxBytes`
 * its older half is dropped: the newest decisions are the ones anyone comes
 * looking for, and an unbounded file next to the profile is how a diagnostic
 * aid turns into a disk problem.
 */
function makeDiag(maxBytes, warn) {
  const file = join(homedir(), '.dsh', 'goal-iteration-diag.jsonl')
  let broken = false
  let size = -1
  const rotate = () => {
    const text = readFileSync(file, 'utf8')
    const keep = text.slice(Math.floor(text.length / 2))
    const nextLine = keep.indexOf('\n')
    writeFileSync(file, nextLine >= 0 ? keep.slice(nextLine + 1) : keep, 'utf8')
  }
  return (record) => {
    if (broken || process.env.DSH_GOAL_ITERATION_DIAG === '0') return
    try {
      if (size < 0) {
        try { size = statSync(file).size } catch { size = 0 }
      }
      const entry = `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`
      const bytes = Buffer.byteLength(entry, 'utf8')
      if (size + bytes > maxBytes) {
        rotate()
        size = statSync(file).size
      }
      appendFileSync(file, entry, 'utf8')
      size += bytes
    } catch {
      // One unreadable write is enough to stop trying; the host log keeps the
      // decisions from here on, and the person is told once.
      broken = true
      warn(`cannot write ${file}; the decision trail is off for this session`)
    }
  }
}

/** The newest turn a session opened, from its own log. */
function latestTurn(events) {
  let turn = 0
  for (const event of events) {
    if (event.type === 'turn/start' && Number.isFinite(Number(event.data?.turn))) turn = Number(event.data.turn)
  }
  return turn
}

/**
 * Install the completion guard, the authority section, the round projection and
 * the per-round verifier.
 * @param ctx - Host plugin context.
 * @param config - Loader-validated config.
 */
export function apply(ctx, config) {
  // Volatile fields change while the plugin stays mounted, so the live values
  // are read where they are used instead of being copied once here.
  const currentConfig = () => resolveConfig(plainConfig(config))
  const warn = makeLogger(ctx)
  const diag = makeDiag(currentConfig().diagMaxBytes, warn)

  /** Optional default-model service; the plugin stays inert without it. */
  let defaultModel
  ctx.inject(['agentDefaultModel'], (child) => {
    defaultModel = child.agentDefaultModel
    child.effect(() => () => { defaultModel = undefined })
  })

  // ---- the round projection -------------------------------------------------
  // Registered once for the whole plugin, on the plugin's own fiber: the Host
  // folds it lazily per session and ships the view to the browser. The handle
  // is only a readable face — `register` installs the unit synchronously and
  // answers with the handle a microtask later, so an audit that runs before the
  // hand-off falls back to the log instead of waiting for it.
  let projection
  if (typeof ctx.sessionProjections?.register === 'function') {
    ctx.effect(() => {
      const pending = ctx.sessionProjections.register(ROUND_PROJECTION)
      let live = true
      void Promise.resolve(pending).then(
        (handle) => { if (live) projection = handle },
        (error) => warn(`could not register the round projection: ${error?.message ?? error}`),
      )
      return () => {
        live = false
        projection = undefined
        try {
          const disposal = pending()
          if (disposal !== null && typeof disposal === 'object') void Promise.resolve(disposal).catch(() => {})
        } catch { /* already released with the fiber */ }
      }
    }, 'goal-iteration: round projection')
  }

  /** The folded round state of one session, when the projection is live. */
  function roundState(session) {
    if (projection === undefined || session === undefined) return undefined
    try { return projection.stateOf(session) } catch { return undefined }
  }

  /**
   * The facts an audit needs about one session's rounds: which turn a round
   * opened, how that round ended, which turn is the newest, and which round
   * number is current.
   *
   * Answered from the folded projection — one pass over the log, shared with
   * the browser — and from the log itself when the projection is not mounted.
   * Both read the same events, so they cannot disagree; the projection only
   * saves the walk.
   */
  function roundFacts(session, events) {
    const folded = roundState(session)
    if (folded !== undefined && folded !== null) {
      const last = newestRound(folded)
      return {
        last: last === undefined ? undefined : { round: last.round, turn: last.turn },
        turn: Number(folded.turn) || 0,
        isRound: (turn) => roundOfTurn(folded, turn) !== undefined,
        endedOf: (turn) => {
          const round = roundOfTurn(folded, turn)
          return round === undefined ? null : (round.ended === '' ? null : round.ended)
        },
      }
    }
    return {
      last: lastGoalRound(events),
      turn: latestTurn(events),
      isRound: (turn) => isGoalRoundTurn(events, turn),
      endedOf: (turn) => turnEndReason(events, turn),
    }
  }

  /** Per-session dedupe of verified turns. Pure cache; the log is the truth. */
  const verified = new WeakMap()
  /**
   * Configured routes that already failed here, keyed by the configured pair,
   * with the moment they failed. One outage should cost one request, not one
   * per round; but a route the person has since repaired must be tried again
   * without a restart, so the memory expires.
   */
  const brokenRoutes = new Map()
  const BROKEN_ROUTE_TTL_MS = 10 * 60 * 1000
  function seen(session, key) {
    let set = verified.get(session)
    if (set === undefined) {
      set = new Set()
      verified.set(session, set)
    }
    if (set.has(key)) return true
    set.add(key)
    return false
  }
  /**
   * A turn only stays "seen" once a verdict has actually landed for it. When
   * the verifier breaks, the turn is handed back so that after the person
   * resumes the goal the same round is audited again instead of being skipped
   * forever while the driver runs it on a stale objective.
   */
  function unsee(session, key) {
    verified.get(session)?.delete(key)
  }
  /** Whether the configured route is currently remembered as broken. */
  function routeBroken(key, now = Date.now()) {
    const entry = brokenRoutes.get(key)
    if (entry === undefined) return false
    if (!routeStillBroken(entry, now, BROKEN_ROUTE_TTL_MS)) {
      brokenRoutes.delete(key)
      return false
    }
    return true
  }

  // ---- completion authority, only where there is a goal ---------------------
  // The section is registered on each agent's own context and resolves its
  // text when the prompt is assembled: the full rules while that agent has an
  // active goal, nothing otherwise — so a plain conversation never carries
  // "goal mode" at all. (A global section can only be constant, and that is
  // what every conversation used to pay for.) Agents alive at mount are armed
  // here; later ones arrive through `agent/created`. `section()` attaches the
  // effect to the agent's own fiber, so it unloads with the agent; the
  // disposers are kept as well so unloading this plugin takes them down too,
  // whichever happens first.
  const authority = new Map()
  const armAuthority = (agent) => {
    if (!agent || authority.has(agent)) return
    const scope = agent.ctx?.systemPrompt
    if (typeof scope?.section !== 'function') return
    try {
      authority.set(agent, scope.section({
        name: 'goal-iteration:authority',
        order: 550,
        text: () => {
          try { return ctx.goals.get(agent)?.phase === 'active' ? AUTHORITY_TEXT : '' }
          catch { return '' }
        },
      }))
    } catch (error) {
      // The agent went away between `list()` and here, or is already unloading.
      warn(`could not register the authority section: ${error?.message ?? error}`)
    }
  }
  const disarmAuthority = (agent) => {
    const dispose = authority.get(agent)
    if (dispose === undefined) return
    authority.delete(agent)
    try { dispose() } catch { /* already unloaded with the agent */ }
  }
  for (const agent of ctx.agents.list?.() ?? []) armAuthority(agent)

  // ---- completion authority ------------------------------------------------
  // A goal round may work, report and get blocked, but not decide it is done.
  // Denial is synchronous, so the model sees a failed call and keeps going in
  // the same round instead of ending the goal.
  ctx.effect(() => ctx.tools.guard((execution) => {
    if (execution.name !== 'update_goal') return undefined
    const agent = execution.agent
    if (agent === undefined) return undefined
    let goal
    try {
      goal = ctx.goals.get(agent)
    } catch {
      return undefined
    }
    if (goal === undefined || goal.phase !== 'active' || goal.activation !== 'armed') return undefined
    const action = execution.arguments?.action
    if (action !== 'complete' && action !== 'pause') return undefined
    return {
      reason: [
        '目标完成由运行时在轮末独立验证后判定，模型不能自行把目标标记完成或暂停。',
        '请继续推进本轮焦点；如果确实受阻，改用 `update_goal` 的 `blocked` 并写明受阻条件。',
      ].join(''),
      info: { name: 'GoalIterationAuthority', code: 'GOAL_COMPLETION_RESERVED' },
    }
  }), 'goal-iteration: completion guard')

  // ---- the goal's round budget ------------------------------------------------
  /**
   * The goal carries its own round ceiling (`maxGoalRounds`), and the host
   * prints `Round: n/M` from it. The objective carries the same budget as
   * prose; letting the two come from different numbers made every round read
   * "8 of 256" next to a note about eight rounds. So the goal's ceiling follows
   * the configured budget — with one limit: never below what the goal has
   * already spent.
   *
   * The limit is the host's, not a taste. `resume` is refused while
   * `roundsStarted >= maxGoalRounds`, live and again in replay, and nothing in
   * the UI can raise the ceiling; a goal whose ceiling came down under its
   * spend could never be played again. A budget raised mid-run is picked up at
   * the next audit or resume, whichever comes first; a budget lowered below
   * the spend leaves the ceiling where it is.
   */
  function budgetPatch(goal, cfg) {
    const own = Number(goal.maxGoalRounds)
    const spent = Number(goal.roundsStarted)
    if (own === cfg.maxRounds || !(cfg.maxRounds > spent)) return {}
    return { maxGoalRounds: cfg.maxRounds }
  }

  /**
   * The edit that parks a goal: the objective that says why, plus one round of
   * room when the goal has spent its whole ceiling. Without the room, a goal
   * parked by its budget is parked for good — the host refuses the resume and
   * the person has no control to raise the ceiling. The room is not a budget
   * increase: the next audit judges against the ceiling as the host prints it,
   * so a play without raising the number runs round 9 of 9 and parks again.
   */
  function parkPatch(goal, objective) {
    const patch = {}
    if (objective !== goal.objective) patch.objective = objective
    const room = Number(goal.roundsStarted) + 1
    if (room > Number(goal.maxGoalRounds)) patch.maxGoalRounds = room
    return patch
  }

  /** One CAS edit of the goal; the goal as it is afterwards, or `undefined`. */
  function editGoal(agent, goal, patch) {
    try {
      ctx.goals.edit(agent, { id: goal.id, revision: goal.revision }, patch)
      return ctx.goals.get(agent)
    } catch (error) {
      warn(`could not edit goal "${goal.id}" (${Object.keys(patch).join(', ')}): ${error?.message ?? error}`)
      return undefined
    }
  }

  // ---- one goal mutation, one edit ------------------------------------------
  /**
   * The two `goal/changed` operations after which the goal itself is not what
   * the next round needs: the plugin's only writes to a goal it did not judge.
   * (The budget's third sync point is the audit itself, see `budgetPatch`.)
   *
   * `create` — the goal's own round ceiling is the configured budget. A goal
   * the executor made with `create_goal` carries the host default of 256; the
   * person's number wins from round one.
   *
   * `resume` — the ceiling follows a budget the person raised while the goal
   * was parked, and a goal this plugin parked carries the note it parked
   * itself with. Running the next round on 「（已停下，等人接手）」 would audit a
   * notice as if it were a direction. The real focus survives the park; if the
   * park threw it away, the ledger becomes the focus, because closing it is
   * exactly the work that remains. A goal the person re-aimed by hand carries
   * no marker and is never touched. Both corrections land as one edit, so the
   * next round sees one revision, not two.
   */
  function onGoalChanged(agent, change) {
    const goal = change?.goal
    if (goal === null || typeof goal !== 'object') return
    if (goal.id === undefined || !Number.isSafeInteger(goal.revision)) return
    const operation = change.operation
    if (operation !== 'create' && operation !== 'resume') return
    const cfg = currentConfig()
    const patch = budgetPatch(goal, cfg)
    let kind = ''
    if (operation === 'resume') {
      const unparks = unparkObjective(String(goal.objective ?? ''), cfg.maxObjectiveChars)
      if (unparks.changed && unparks.text !== '' && unparks.text !== goal.objective) {
        patch.objective = unparks.text
        kind = unparks.kind
      }
    }
    if (Object.keys(patch).length === 0) return
    const fresh = editGoal(agent, goal, patch)
    if (fresh === undefined) return
    const session = agent.session?.id
    if (patch.maxGoalRounds !== undefined) {
      diag({ step: 'budget-synced', session, goalId: goal.id, budget: cfg.maxRounds, operation })
    }
    if (patch.objective !== undefined) diag({ step: 'resume-normalized', session, goalId: goal.id, kind })
  }

  // ---- verdict application -------------------------------------------------
  /**
   * How many rounds this goal may run in total.
   *
   * The goal carries its own ceiling (`maxGoalRounds`), and the plugin keeps it
   * aligned with the configured budget (`budgetPatch`). Reading the configured
   * number directly would still be wrong for a goal the ceiling of which cannot
   * follow a lowered budget — more rounds spent than the new number allows —
   * and parks every such round forever: `round >= budget` stays true, so each
   * verdict reads as "budget reached" and the person has to resume by hand
   * after every single round. The goal is what the host prints and what the
   * driver enforces; it is the only number both sides agree on.
   */
  const roundCap = (goal, cfg) => {
    const own = Number(goal?.maxGoalRounds)
    return Number.isFinite(own) && own > 0 ? own : cfg.maxRounds
  }

  /**
   * Write one verdict back into the live goal, CAS-checked against its id and
   * revision. `route` is the verifier that answered, written into the objective
   * next to the reason: the person reading the row can then tell a strict audit
   * from a strict *model*.
   */
  function applyVerdict(agent, goalId, expectedRevision, verdict, anchor, carried, acceptance, round, auditedTurn, route) {
    const cfg = currentConfig()
    // The rewrite has to land in the gap between two rounds. A newer turn means
    // this verdict is about work that is already superseded. `agent.status` is
    // not a usable proxy: it still reads `running` while the closed round is
    // tearing down, which discarded every verdict arriving in that window.
    const facts = roundFacts(agent.session, agent.session.snapshotEvents())
    if (Number(facts.turn) > Number(auditedTurn)) {
      return `round ${round}: skipped (a newer turn already started)`
    }
    const current = ctx.goals.get(agent)
    if (current === undefined || current.id !== goalId) return 'goal changed; skipped'
    if (current.revision !== expectedRevision) {
      return `round ${round}: skipped (goal moved on to revision ${current.revision})`
    }
    // A pause/block landed after this turn closed: the person parked the goal,
    // so neither finishing it nor re-aiming it is ours to do.
    if (current.phase !== 'active') return `round ${round}: skipped (goal is ${current.phase})`
    const ref = { id: current.id, revision: current.revision }

    // The ledger that will be written if this verdict iterates: what the
    // verifier says is still open, or — when it forgot to restate it — what
    // the goal already carried. The ledger never shrinks by omission.
    const nextCarried = verdict.left.length > 0 ? verdict.left : carried
    const nextAcceptance = verdict.acceptance.length > 0 ? verdict.acceptance : acceptance
    // "left must be empty to pass" is written in the prompt; this makes it true
    // whatever the model does. A pass with open items is re-read as a fail.
    const effective = verdict.passed && nextCarried.length > 0
      ? {
        ...verdict,
        passed: false,
        reason: `${verdict.reason}（账本仍有 ${nextCarried.length} 项未结，不允许通过）`.trim(),
      }
      : verdict

    if (effective.passed) {
      // The verdict passed, so the goal is over no matter what the snapshot says
      // right now. Guarding on `active` used to leave a goal that had been
      // paused a moment earlier sitting at 「目标已暂停」 while the audit that
      // closed it had already been written — the person saw a parked goal and a
      // passing verdict at the same time.
      if (current.phase !== 'complete') ctx.goals.complete(agent, ref)
      return `round ${round}: verified complete`
    }

    // Three ways to stop: nothing left worth doing, no rounds left to do it
    // in, or rounds spent with the ledger not moving. All three must leave the
    // ledger behind before they park. A goal that stops with work outstanding
    // but no record of what is outstanding is how a project ends up
    // half-built: the next person sees a paused goal and no idea where it broke.
    let history = []
    try { history = goalHistory(agent.session.snapshotEvents(), goalId) } catch { history = [] }
    const stall = detectStall(history, nextCarried, cfg.stallRounds)
    // A round that failed to pass almost always still owes something: the ledger
    // says what. Ending the goal the moment the verifier forgets to restate a
    // focus turns "one more round of closing out" into "paused again", which the
    // person then has to resume by hand — round after round. The ledger is the
    // fallback focus, because closing it is exactly the work that is left.
    const effectiveFocus = effective.nextFocus !== ''
      ? effective.nextFocus
      : (nextCarried.length > 0
        ? `逐条销账：${nextCarried.slice(0, 6).join('；')}`
        : '')
    const stopped = effectiveFocus === ''
      ? 'no next focus'
      : (round >= roundCap(current, cfg)
        ? 'budget reached'
        : (stall.stalled ? 'stalled' : ''))
    if (stopped !== '') {
      const notice = stopped === 'stalled'
        ? `${PARK.stalled}账本已连续 ${cfg.stallRounds} 轮无变化，前几轮的焦点一项都没推进，需人决定方向）`
        : stopped === 'budget reached'
          ? `${PARK.budget}已用满 ${roundCap(current, cfg)} 轮，停在这里等人接手）`
          : ''
      const focus = stopped === 'no next focus'
        ? `${PARK.stopped}上面这些就是要接着做的）`
        : effectiveFocus
      try {
        const objective = composeObjective(
          {
            anchor,
            carried: nextCarried,
            focus,
            acceptance: nextAcceptance,
            notice,
            // The anchor clauses the verdict checked ride along: the park
            // says what was being aimed at when it stopped.
            verdict: { kind: 'stopped', anchorHits: effective.anchorHits ?? [], reason: effective.reason, route },
          },
          cfg.maxObjectiveChars,
        )
        // The park itself, plus the room to press play again (see `parkPatch`).
        editGoal(agent, current, parkPatch(current, objective))
      } catch (error) {
        warn(`could not write the final ledger: ${error?.message ?? error}`)
      }
      try {
        const parked = ctx.goals.get(agent)
        if (parked !== undefined && parked.id === goalId && parked.phase === 'active') {
          ctx.goals.pause(agent, { id: parked.id, revision: parked.revision })
        }
      } catch (error) {
        warn(`could not park after stopping: ${error?.message ?? error}`)
      }
      return `round ${round}: stopped (${stopped}), ${nextCarried.length} open — ${effective.reason}`
    }

    // The executor never sees the verifier's budget notes, so the budget has
    // to travel inside the objective: the host re-reads it at every round.
    const audited = round === 0 ? 1 : round
    const cap = roundCap(current, cfg)
    const remaining = cap - audited
    const notice = remaining <= 1
      ? `（预算：下一轮是最后一轮（第 ${audited + 1} / ${cap} 轮），本轮请收口，缺口如实写进自述）`
      : remaining === 2
        ? `（预算：还剩 ${remaining} 轮（下一轮是第 ${audited + 1} / ${cap} 轮），请开始收口，不要再铺新的面）`
        : ''
    const objective = composeObjective(
      {
        anchor,
        carried: nextCarried,
        focus: effectiveFocus,
        acceptance: nextAcceptance,
        notice,
        // The verdict rides in the objective, so the next round's executor and
        // the person both read why the goal was re-aimed — ≤200 characters of
        // reason, no ledger, no focus. The anchor clauses it was checked
        // against are the one line that tells whether the round was still on
        // the user's path.
        verdict: { kind: 'failed', anchorHits: effective.anchorHits ?? [], reason: effective.reason, route },
      },
      cfg.maxObjectiveChars,
    )

    if (objective !== current.objective) ctx.goals.edit(agent, ref, { objective })
    const latest = ctx.goals.get(agent)
    if (latest !== undefined && latest.id === goalId && latest.phase === 'active'
      && latest.activation === 'disarmed') {
      ctx.goals.resume(agent, { id: latest.id, revision: latest.revision })
    }
    return `round ${round}: iterate → ${effectiveFocus}`
  }

  // ---- per-round verification ---------------------------------------------
  /** Disarm first (synchronously), then verify off the agent's own turn. */
  function maybeVerify(agent, turn) {
    const session = agent.session
    // Every record names the session it is about, so a trail with several
    // conversations in it can still be read one conversation at a time.
    const trace = (record) => diag({ session: session.id, ...record })
    const cfg = currentConfig()
    if (!cfg.enabled) {
      trace({ step: 'skip', turn, why: 'disabled' })
      return
    }
    let goal
    try {
      goal = ctx.goals.get(agent)
    } catch (error) {
      trace({ step: 'skip', turn, why: 'goal-unavailable', detail: String(error?.message ?? error) })
      return
    }
    if (goal === undefined) {
      trace({ step: 'skip', turn, why: 'no-goal' })
      return
    }
    // A paused or blocked goal is the person's decision, not a pending round.
    // Auditing it would spend a verifier call on a goal nobody asked to advance,
    // and the verdict could rewrite an objective that is deliberately parked.
    if (goal.phase !== 'active') {
      trace({ step: 'skip', turn, why: `goal-${goal.phase}` })
      return
    }
    // A budget the person raised while the goal was running takes effect from
    // this audit on — before the verifier is told the ceiling and before the
    // objective's own budget note is written, so the host's `Round: n/M` and
    // the note never disagree within one round.
    const budget = budgetPatch(goal, cfg)
    if (budget.maxGoalRounds !== undefined) {
      const fresh = editGoal(agent, goal, budget)
      if (fresh !== undefined) {
        diag({ step: 'budget-synced', session: session.id, goalId: goal.id, budget: cfg.maxRounds, operation: 'audit' })
        goal = fresh
      }
    }

    const events = session.snapshotEvents()
    const facts = roundFacts(session, events)
    // The first round of a goal is opened by the message that created it, so
    // demanding a goal-sourced opening would skip exactly that round and leave
    // the driver to run a second one just so something gets audited — which is
    // what showed up as a stray "目标已迭代" row under finished work.
    //
    // Normally the audited turn is the one that just closed. It is not, when a
    // goal round ended without ever being audited: a host restart kills the
    // verifier mid-flight and strands an active goal that nothing drives again.
    // The next turn repairs that round instead of leaving the goal hanging.
    const goalRound = facts.last
    let auditedTurn
    if (facts.isRound(turn)) {
      auditedTurn = turn
    } else if (isGoalCreationTurn(events, turn, goal.id) || turn === 1) {
      // `create_goal` asks for a direct human turn, so the round that created the
      // goal carries no goal-sourced message. It is still a round to audit, and
      // it is always the session's first turn.
      auditedTurn = turn
    } else if (goalRound !== undefined) {
      auditedTurn = goalRound.turn
    }
    if (auditedTurn === undefined) {
      trace({ step: 'skip', turn, why: 'not-a-goal-round' })
      return
    }
    // Repairing a stranded round: only a round that ended cleanly has the
    // evidence a verdict needs. An aborted or error-struck round would only
    // cost a verifier call to be told "failed" on nothing.
    if (auditedTurn !== turn) {
      const repairedReason = facts.endedOf(auditedTurn)
      if (isBrokenReason(repairedReason)) {
        trace({ step: 'skip', turn, why: 'repair-skipped', auditedTurn, reason: repairedReason })
        return
      }
    }
    if (seen(session, `${goal.id}:${auditedTurn}`)) {
      trace({ step: 'skip', turn, why: 'already-verified', auditedTurn })
      return
    }

    // Take the wheel before the round driver sees `idle`, otherwise it queues
    // the next round with the stale objective and the verifier races it.
    try {
      if (goal.activation === 'armed') ctx.goals.disarm(agent)
    } catch (error) {
      warn(`could not disarm before verifying turn ${turn}: ${error?.message ?? error}`)
    }

    const goalId = goal.id
    const expectedRevision = goal.revision
    const round = goalRound?.round ?? 0
    const current = parseObjective(goal.objective)
    const anchor = findAnchor(events, goalId) ?? current.anchor
    const carried = current.carried
    const acceptance = current.acceptance
    trace({ step: 'verify-start', turn, auditedTurn, round, goalId, revision: expectedRevision })

    ;(async () => {
      let usedRoute = ''
      try {
        // Let the round's own writes become durable first: a verdict has to be
        // about what the turn actually left behind, not a half-flushed log.
        try {
          await ctx.sessions.flush(session)
        } catch (error) {
          warn(`checkpoint before verifying turn ${turn} failed: ${error?.message ?? error}`)
        }
        const settled = session.snapshotEvents()
        // The closing self-report is shown on its own and left out of the
        // evidence, which used to carry it a second time.
        const report = lastAssistantMessage(settled, auditedTurn)
        const input = buildVerifierInput({
          anchor,
          carried,
          selfReport: report?.text ?? '',
          focus: current.focus,
          acceptance,
          todos: latestTodos(settled),
          removed: removedTodos(settled, auditedTurn),
          history: goalHistory(settled, goalId),
          round: round === 0 ? 1 : round,
          // The goal's own ceiling, not the configured default: a goal created
          // with 256 rounds must not be told its budget ran out at round 8.
          maxRounds: roundCap(goal, cfg),
          evidence: collectRoundEvidence(settled, auditedTurn, cfg.maxEvidenceChars, report?.event?.seq),
        })

        // The configured model is a preference, not a single point of failure.
        // If it cannot answer, the audit falls back to whatever model this
        // conversation is already running on, so a stale route in the settings
        // page degrades the verifier instead of stopping the goal.
        const key = `${cfg.provider}|${cfg.model}`
        const attempts = []
        const configured = cfg.provider !== '' && cfg.model !== ''
        if (configured && !routeBroken(key)) {
          const own = canonicalProvider(ctx, { provider: cfg.provider, model: cfg.model })
          if (own !== undefined) attempts.push(own)
        }
        const sessionRoute = canonicalProvider(ctx, sessionRouteOf(defaultModel, settled))
        if (sessionRoute !== undefined
          && !attempts.some((item) => item.provider === sessionRoute.provider && item.model === sessionRoute.model)) {
          attempts.push(sessionRoute)
        }
        if (attempts.length === 0) throw new Error('no verifier model route available')

        let text = null
        let failure = null
        let used = null
        // An unusable reply is not the same failure as an unreachable route. The
        // model answered — it just wrote something JSON cannot carry, or a
        // verdict that quotes no clause of the anchor — so the cheapest recovery
        // is to ask the same route once more before giving up, and giving up
        // means parking the goal, which the person reads as the goal stopping
        // for no reason at all.
        let retried = false
        // What the re-ask has to fix, appended to the same input. Only a reply
        // that named no anchor clause gets a note: it is told what is missing.
        let retryNote = ''
        for (let index = 0; index < attempts.length; index += 1) {
          const attempt = attempts[index]
          const prompt = input + retryNote
          // Each route gets its own full window. A fallback that inherits the
          // time the broken route already burned is not a fallback.
          const attemptController = new AbortController()
          const timeoutMs = attemptTimeoutMs(cfg, prompt.length)
          const timer = setTimeout(() => attemptController.abort(), timeoutMs)
          const fellBack = index > 0
            && (attempts[0].provider !== attempt.provider || attempts[0].model !== attempt.model)
          trace({ step: 'verify-route', turn, provider: attempt.provider, model: attempt.model, timeoutMs, maxTokens: cfg.verifierMaxTokens, fallback: fellBack })
          try {
            const reply = await callVerifier(ctx, attempt, cfg, prompt, attemptController.signal)
            if (attemptController.signal.aborted) throw new Error(`verifier timed out after ${timeoutMs}ms`)
            // Two things make a reply unusable. JSON that will not parse, and a
            // verdict none of whose anchor quotes is actually in the anchor: the
            // alignment record is the point of the audit, and a verdict that
            // cannot say which of the user's words it checked has not checked.
            const parsed = extractJson(reply)
            const named = parsed !== undefined && quoteAnchor(normalizeVerdict(parsed).anchorHits, anchor).length > 0
            if (!named) {
              const why = parsed === undefined
                ? 'verifier reply was unreadable'
                : 'verifier reply quoted no clause of the anchor'
              const detail = `${why} (${reply.length} chars, tail ${JSON.stringify(reply.slice(-120))})`
              if (retried === false) {
                retried = true
                if (parsed !== undefined) retryNote = ANCHOR_RETRY_NOTE
                trace({ step: 'verify-retry', turn, round, chars: reply.length, tail: reply.slice(-120), why })
                attempts.splice(index + 1, 0, attempt)
                failure = new Error(detail)
                continue
              }
              throw new Error(detail)
            }
            text = reply
            used = attempt
            if (fellBack) {
              warn(`verifier route ${attempts[0].provider}/${attempts[0].model} failed; fell back to ${attempt.provider}/${attempt.model}`)
            }
            break
          } catch (error) {
            failure = error
            // Only an unreachable route is remembered. A model that answered
            // with garbage did answer; the next audit should still try it first
            // and fall back only if it fails again.
            const unreachable = attemptController.signal.aborted || error?.routeUnreachable === true
            if (index === 0 && configured && unreachable) {
              const reason = String(error?.message ?? error).slice(0, 200)
              brokenRoutes.set(key, { at: Date.now(), reason })
              trace({ step: 'route-broken', turn, provider: attempt.provider, model: attempt.model, reason })
            }
          } finally {
            clearTimeout(timer)
          }
        }
        if (used === null) throw failure ?? new Error('verifier produced no verdict')
        usedRoute = `${used.provider}/${used.model}`
        // The record carries only the quotes that are really the user's words;
        // a paraphrase is dropped here, after having served its purpose above.
        const parsed = normalizeVerdict(extractJson(text))
        const verdict = { ...parsed, anchorHits: quoteAnchor(parsed.anchorHits, anchor) }
        // A verdict that cites files which are not there is not evidence, it is
        // a sentence that sounds like evidence. Only absolute paths are checked:
        // a relative one resolves against the Host's working directory, which is
        // not the workspace the round wrote to.
        const citations = verifyCitedPaths(verdict.reason, existsSync)
        const cited = citations.missing.length === 0
          ? verdict
          : { ...verdict, passed: false, reason: citations.reason }
        if (citations.missing.length > 0) {
          trace({ step: 'cited-path-missing', turn, round, missing: citations.missing.slice(0, 6) })
        }
        const outcome = applyVerdict(agent, goalId, expectedRevision, cited, anchor, carried, acceptance, round, auditedTurn, usedRoute)
        trace({ step: 'verdict', turn, round, passed: cited.passed, anchorHits: cited.anchorHits, outcome })
        warn(outcome)
      } catch (error) {
        // A broken verifier cannot confirm anything, and leaving the goal
        // disarmed-but-active hides that from the person: it reads "in progress"
        // while nothing will ever move it. Park it where it can be seen, and
        // hand the turn back so the round is audited again once resumed.
        const reason = error?.message ?? String(error)
        trace({ step: 'verify-failed', turn, round, reason })
        warn(`verifier failed on round ${round}: ${reason}`)
        unsee(session, `${goalId}:${auditedTurn}`)
        try {
          const parked = ctx.goals.get(agent)
          if (parked !== undefined && parked.id === goalId && parked.phase === 'active') {
            // Say why. A goal that parks with nothing on it is indistinguishable
            // from one that gave up by itself: the person sees 「目标已暂停」and
            // has no way to learn the audit never actually failed.
            try {
              const objective = composeObjective({
                anchor,
                carried,
                focus: PARK.error,
                acceptance,
                notice: `${PARK.verifier}，目标发生错误；恢复后重审这一轮）`,
                verdict: { kind: 'broken', reason: String(reason).slice(0, 160), route: usedRoute },
              }, cfg.maxObjectiveChars)
              // Why it parked, plus the room to press play again if the ceiling
              // was already spent (see `parkPatch`).
              editGoal(agent, parked, parkPatch(parked, objective))
            } catch (editError) {
              warn(`could not record why the goal parked: ${editError?.message ?? editError}`)
            }
            const latest = ctx.goals.get(agent)
            if (latest !== undefined && latest.id === goalId && latest.phase === 'active') {
              ctx.goals.pause(agent, { id: latest.id, revision: latest.revision })
              trace({ step: 'parked', turn, round, phase: 'paused' })
            }
          }
        } catch (pauseError) {
          warn(`could not park the goal after verifier failure: ${pauseError?.message ?? pauseError}`)
        }
      }
    })()
  }

  ctx.effect(() => {
    const off = ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      const turn = event.data?.turn
      const reason = event.data?.reason?.kind
      // A round that was aborted, capped or broken by an upstream error never
      // produced the evidence a verdict needs. Verifying it would only burn a
      // verifier call to learn "failed" on an empty turn.
      if (isBrokenReason(reason)) {
        diag({ step: 'skip', session: session.id, turn, why: `turn-${reason}` })
        return
      }
      const agent = ctx.agents.get(session.id)
      if (agent === undefined || agent.session !== session) {
        diag({ step: 'skip', session: session.id, turn, why: 'no-agent' })
        return
      }
      maybeVerify(agent, turn)
    })
    const offGoal = ctx.on('goal/changed', ({ agent, change }) => {
      try {
        onGoalChanged(agent, change)
      } catch (error) {
        warn(`could not correct goal "${change?.ref?.id ?? '?'}": ${error?.message ?? error}`)
      }
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      verified.delete(agent.session)
      disarmAuthority(agent)
    })
    const offCreated = ctx.on('agent/created', ({ agent }) => armAuthority(agent))
    return () => {
      off()
      offGoal()
      offDisposed()
      offCreated()
      for (const agent of [...authority.keys()]) disarmAuthority(agent)
    }
  }, 'goal-iteration: round verification')
}
