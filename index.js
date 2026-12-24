/**
 * dsh-goal-iteration — goal-mode self-iteration.
 *
 * DSH's native goal mode already runs an objective across automatic rounds.
 * What it leaves to the executing model is the judgement "am I done", so a goal
 * quietly loses its aim: every round the model reports progress, marks itself
 * complete, and the user has to start the next round by hand.
 *
 * This plugin moves four things out of the model's hands:
 *
 *   1. Completion authority. While a goal is active, `update_goal`
 *      complete/pause is denied by a tool guard; a system-prompt section says
 *      so up front. Only the runtime ends a goal — including after a host
 *      restart, where the goal is active but no longer armed.
 *   2. The next round's aim. After every goal turn the plugin disarms automatic
 *      continuation, asks an independent verifier to audit the round against
 *      the user's literal anchor, and writes the verdict back:
 *        passed                    → complete
 *        failed + focus            → rewrite objective (anchor kept verbatim), resume
 *        failed, no focus          → stop with the ledger, do not spin
 *        budget or stall reached   → stop with the ledger, do not spin
 *        verifier broke            → stop, do not spin; re-audited after resume
 *   3. The anchor. The objective is a six-part document — anchor (verbatim,
 *      never rewritten), the model's brief, the open ledger (only evidence
 *      closes an item), the round focus, what the last audit decided, and the
 *      acceptance list — so
 *      sharpening a goal can never drift away from what the user actually asked
 *      for.
 *   4. The acceptance contract. The first audit derives a GoalContract from
 *      the anchor and brief alone, freezes it in a sidecar, and every later
 *      verdict is checked against it; the verifier cannot widen the contract
 *      mid-round.
 *
 * Derived state lives in the existing `goal` session projection, in this
 * plugin's own `goal-iteration` projection (one row per round, folded once on
 * the Host), and in the goal service; nothing is appended to the durable log
 * from inside an event handler.
 *
 * @module dsh-goal-iteration
 */

import { createRequire } from 'node:module'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  artifactSection,
  gateVerdict,
  isSecretPath,
  loadManifest,
  officeRenderExtension,
  resolveSessionWorkspace,
  registerContractArtifacts,
  saveManifest,
  scanArtifacts,
} from './artifacts.js'
import {
  CONTRACT_SYSTEM,
  CONTRACT_VERSION,
  resolveConfig,
  findAnchor,
  findCreationAnchorMessages,
  findHumanMessagesAfter,
  makeAnchorSnapshot,
  anchorHash,
  buildContractInput,
  normalizeContract,
  validateContract,
  validateContractAmendment,
  clarificationsFromAnswers,
  ambiguityAnswersMatch,
  ambiguityDecisionKey,
  mergeClarifications,
  findAnsweredAmbiguities,
  findAnsweredBlocking,
  stripAnsweredBlocking,
  normalizeContractGap,
  validateContractGap,
  normalizeCriterionDispute,
  validateCriterionDispute,
  gateContractVerdict,
  bindFocusToContract,
  contractAcceptance,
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
  extractContractCandidate,
  normalizeVerdict,
  quoteAnchor,
  ANCHOR_RETRY_NOTE,
  verifyCitedPaths,
  buildVerifierInput,
  findSessionRoute,
  turnEndReason,
  turnBounds,
  isBrokenReason,
  routeStillBroken,
  goalHistory,
  detectStall,
  detectRegression,
  normalizeRoundState,
  pushRoundState,
  carriedAfter,
  parkedObjective,
  PARK,
  emptyRounds,
  foldRounds,
  cachedRoundsView,
  newestRound,
  roundOfTurn,
  roundsStateSchema,
  roundsViewSchema,
} from './logic.js'
import {
  ASK_TOOL_NAME,
  createAskSession,
  answersSummary,
  askOutcomePhrase,
  questionFromVerdict,
  questionFromDispute,
  questionFromEvidenceGap,
  questionsFromAmbiguities,
  answersAccept,
  isExplicitArtifactAcceptance,
} from './questions.js'
import { rebaseReadReceipts, mergeEvidenceReceipts, redactModelText, verifyEvidenceCommit, visualRequirementsFor } from './trusted-evidence.js'
import { observeProgress } from './progress-evidence.js'
import { assessFocusProgress, invalidateProgressState } from './progress.js'
import { createSidecarStore } from './sidecar.js'
import { createArtifactToolkit } from './artifact-toolkit.js'
import { createVerifierRuntime } from './verifier-runtime.js'

/**
 * Resolve DSH-internal packages from the running installation.
 *
 * A profile-linked plugin is not a child of DSH's node_modules, and headless
 * runs do not set `DSH_INSTALL_DIR`. The CLI entry point itself lives inside
 * the installation (`.../app.asar/dsh/node_modules/.../cli.js`), so resolving
 * from it walks up to the host packages without any environment variable.
 * The other anchors cover the desktop app and explicit/legacy invocations.
 */
const pluginRequire = createRequire(import.meta.url)
const hostRequireFactories = []
if (process.env.DSH_INSTALL_DIR) {
  hostRequireFactories.push(() => createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')))
}
if (process.argv[1]) {
  hostRequireFactories.push(() => createRequire(process.argv[1]))
}
if (process.resourcesPath) {
  hostRequireFactories.push(() => createRequire(join(process.resourcesPath, 'app.asar', 'dsh', 'package.json')))
}
if (process.execPath) {
  hostRequireFactories.push(() => createRequire(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')))
}
hostRequireFactories.push(() => createRequire(join(process.cwd(), 'package.json')))
hostRequireFactories.push(() => pluginRequire)

/** First anchor that can resolve `id`; throws with every failed anchor's cause. */
function hostRequireFor(id) {
  const failures = []
  for (const make of hostRequireFactories) {
    try {
      const require = make()
      require.resolve(id)
      return require
    } catch (error) {
      failures.push(error)
    }
  }
  const error = new Error(
    `dsh-goal-iteration: cannot resolve ${id}; set DSH_INSTALL_DIR to the DSH installation directory`,
  )
  error.cause = failures[0]
  throw error
}

const dshRequire = hostRequireFor('@deepseek-ai/dsh-llm')
const schemastery = hostRequireFor('@deepseek-ai/schemastery')('@deepseek-ai/schemastery')
const z = schemastery.default ?? schemastery
const { createUserMessage, createAssistantMessage, createToolResultMessage } = dshRequire('@deepseek-ai/dsh-llm')
const { isVolatile } = dshRequire('@deepseek-ai/cosmokit')
const { callVerifier } = createVerifierRuntime({ createUserMessage, createAssistantMessage, createToolResultMessage })

/** Diagnostic name of this Host plugin. */
export const name = 'goal-iteration'

/** Services required at activation. */
export const inject = ['agents', 'goals', 'llm', 'tools', 'systemPrompt', 'sessions', 'sessionProjections']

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
  stateVersion: 2,
}

/**
 * Whether the executing model may decide this goal's lifecycle.
 *
 * One predicate for the tool guard and the prompt section, because the two used
 * to disagree: the text said "complete is refused" while the guard refused it
 * only inside an armed automatic round. A host that aborted, capped or restarted
 * a round leaves the goal `active` but `disarmed`; from then on the card reads
 * "in progress" while nothing drives it, and the next ordinary chat turn was
 * enough for the model to close the goal with no audit at all. Every active goal
 * is locked, whatever `activation` says: the plugin ends goals from its own
 * verdict path (`ctx.goals.complete`), which never goes through the tool.
 */
function completionLocked(goal) {
  return goal !== null && goal !== undefined && goal.phase === 'active'
}

/** Told to the model once, before it plans anything, so it never stalls on "done". */
const AUTHORITY_TEXT = [
  '## 目标模式：完成权不在你手里',
  '',
  '本会话有一个激活中的目标。规则如下：',
  '',
  '- 你不能自行判定目标完成。只要目标处于激活状态（包括恢复会话后的普通对话），调用 `update_goal` 的 `complete` 或 `pause` 都会被拒绝。',
  '- 每一轮结束后，运行时会用一个独立验证器对照目标锚点审计这一轮的真实证据：',
  '  通过则目标收工，未通过则自动把下一轮焦点写进目标并继续，不需要用户手动催下一轮。',
  '- 因此这一轮请把当前焦点做到「能拿出证据」的程度，并在最终回复里写清三件事：',
  '  做了什么、证据在哪里（文件/命令/输出）、按锚点还欠什么。',
  '- 如果确实受阻（缺少凭据、外部服务不可用、需要人决策），调用 `update_goal` 的 `blocked` 并写明受阻条件；若前几轮因宿主连续轮次门槛无法直接调用 `blocked`，请在最终回复里明确写出受阻条件与需要用户确认的问题，轮末验证器会暂停交人。',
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
  askUser: z.boolean().default(true),
  askUserMax: z.number().step(1).min(0).max(5).default(3),
  askUserTimeoutMs: z.number().step(1).min(10000).max(900000).default(180000),
  stallRounds: z.number().step(1).min(2).max(20).default(3),
  verifierMaxTokens: z.number().step(1).min(64).max(8192).default(2400),
  verifierTimeoutMs: z.number().step(1).min(1000).max(300000).default(60000),
  artifactCheck: z.boolean().default(true),
  artifactTools: z.boolean().default(true),
  maxArtifacts: z.number().step(1).min(1).max(64).default(24),
  maxArtifactTotalChars: z.number().step(1).min(1000).max(40000).default(8000),
  maxArtifactToolCalls: z.number().step(1).min(1).max(24).default(12),
  writeTools: z.string().default('write,edit,apply_patch,create_file,multi_edit,str_replace_editor'),
  readTools: z.string().default('read,view,cat,open,read_file,read_many_files,read_multiple_files'),
  shellTools: z.string().default('bash,shell,exec,run_command,run,pwsh,powershell,cmd'),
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
 * A chat message that only moves the conversation along: “继续”, “好的”, “？”.
 * It says nothing about the artifacts, so it must not waive a visual review and
 * must not be folded into the anchor as a clarification.
 */
const ACK_ONLY = /^(?:继续|接续|往下|接着|好的|好|行|可以|嗯+|哦+|呃|ok|okay|yes|y|收到|明白|了解|知道了?|谢谢|感谢|thx|thanks|go|continue)$/i

function isBareAck(text) {
  const value = String(text ?? '').trim()
  if (value === '') return true
  if (value.length > 24) return false
  const plain = value.replace(/[\s。！!…，,、；;：:]+$/g, '').replace(/^[\s。！!…，,、；;：:？?]+/g, '')
  if (plain === '') return true
  return ACK_ONLY.test(plain)
}

/** Chat replies require an explicit, affirmative review of the presented artifact. */
const confirmsVisualReview = text => isExplicitArtifactAcceptance(text, { context: 'chat' })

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
    message=redactModelText(String(message))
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
  const file = join(process.env.DSH_GOAL_ITERATION_HOME || join(homedir(), '.dsh'), 'goal-iteration-diag.jsonl')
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
      mkdirSync(dirname(file), { recursive: true })
      if (size < 0) {
        try { size = statSync(file).size } catch { size = 0 }
      }
      const entry = `${JSON.stringify({ at: new Date().toISOString(), ...record },(_,v)=>typeof v==='string'?redactModelText(v):v)}\n`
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
  for(let i=events.length-1;i>=0;i--) {
    const event=events[i]
    if(event.type==='turn/start' && Number.isFinite(Number(event.data?.turn))) return Number(event.data.turn)
  }
  return 0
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

  const { readSidecar, writeSidecar } = createSidecarStore()
  let mounted = true
  const audits = new Map()
  const checkedSignals = new WeakMap()
  const observedByAgent = new WeakMap() // one bounded previous-round observation cache per live agent
  // A prior handoff is not authority: reuse only a natural, actually admitted next
  // round in this mount, with the same pinned permissions and frozen contract.
  const handoffs = new WeakMap()
  const fenceCache = new WeakMap()
  const accessTypes = new Set(['permission/preset','approval/policy','sandbox/mode','model/selection','workspace-root/change','working-directory/change'])
  function accessFence(session, rows) {
    let record=fenceCache.get(session)
    if(!record || rows.length<record.count || rows[record.count-1]!==record.tail)
      record={count:0,values:new Map()}
    for(let i=record.count;i<rows.length;i++) {
      const e=rows[i]; if(!accessTypes.has(e?.type)) continue
      const d=e.data??{}
      const value=e.type==='permission/preset'?d.preset:e.type==='approval/policy'?d.policy:e.type==='sandbox/mode'?d.mode:
        e.type==='model/selection'?[d.provider,d.model,d.effort]:[d.cwd,d.host?.id,d.host?.cwd]
      record.values.set(e.type,[e.seq??i,value,d.source])
      record.key=undefined
    }
    record.count=rows.length; record.tail=rows.at(-1); fenceCache.set(session,record)
    record.key??=JSON.stringify([...record.values.entries()].sort(([a],[b])=>a.localeCompare(b)))
    const v=k=>record.values.get(k)?.[1]
    return {key:record.key,pinned:typeof v('permission/preset')==='string'&&!!v('permission/preset')&&['ask','never'].includes(v('approval/policy'))&&['read-only','workspace-write','danger-full-access'].includes(v('sandbox/mode'))}
  }
  const channelByAgent = new WeakMap() // does not persist interpretations across user edits or restarts
  const pendingRechecks = new WeakMap()
  const stale = () => Object.assign(new Error('audit scope changed'), { code: 'AUDIT_STALE' })
  const storageFailure = part => Object.assign(new Error(`${part}未能安全保存，已保留旧版本；请释放占用或磁盘空间后恢复`), { code: 'AUDIT_PERSIST_FAILED' })
  const currentAudit = (agent, session, goalId, rev, turn) => {
    if (!mounted || !currentConfig().enabled || agent.session !== session
      || (agent.id !== undefined && ctx.agents.get(agent.id) !== agent)) return false
    const now = ctx.goals.get(agent)
    return now?.id === goalId && now.revision === rev && now.phase === 'active'
      && latestTurn(session.snapshotEvents()) <= turn
  }
  // Only an observed edit can requeue a stale result. Never resume a paused/deleted goal
  // or loop after a verifier error. Coalesce edits to the newest revision.
  function scheduleRecheck(agent, lease) {
    if (!lease.edited || pendingRechecks.has(agent)) return
    const token = {}
    pendingRechecks.set(agent, token)
    setTimeout(() => {
      if (pendingRechecks.get(agent) !== token) return
      pendingRechecks.delete(agent)
      if (!mounted || !currentConfig().enabled || agent.session !== lease.session) return
      if (agent.id !== undefined && ctx.agents.get(agent.id) !== agent) return
      const latest = ctx.goals.get(agent)
      if (latest?.id === lease.goalId && latest.phase === 'active' && latest.activation === 'disarmed'
        && latestTurn(lease.session.snapshotEvents()) === lease.turn) maybeVerify(agent, lease.turn)
    }, 0)
  }

  /** Load one goal's anchor snapshot, rejecting a file that does not match itself. */
  function loadAnchorSnapshot(goalId, sessionId = '') {
    const value = readSidecar('goal-iteration-anchors', goalId, sessionId)
    if (value === undefined || value.version !== 1 || String(value.goalId ?? '') !== String(goalId ?? '')) return undefined
    if (typeof sessionId === 'string' && sessionId !== '' && value.sessionId !== undefined && String(value.sessionId) !== sessionId) return undefined
    if (typeof value.text !== 'string' || value.text.trim() === '') return undefined
    const segments = Array.isArray(value.segments) ? value.segments : []
    if (value.anchorHash !== anchorHash(segments)) return undefined
    return { ...value, text: value.text.trim() }
  }

  /** The literal anchor for one goal: snapshot first, then the create event. */
  function resolveAnchor(events, goalId, current, sessionId = '') {
    const snapshot = loadAnchorSnapshot(goalId, sessionId)
    if (snapshot !== undefined) return { text: snapshot.text, brief: snapshot.brief ?? '', snapshot, source: snapshot.source }
    const capture = findCreationAnchorMessages(events, goalId)
    if (capture.text !== '') {
      const made = makeAnchorSnapshot({ goalId, capture, objective: current?.objective ?? '' })
      writeSidecar('goal-iteration-anchors', goalId, made, sessionId)
      return { text: made.text, brief: '', snapshot: made, source: made.source }
    }
    const text = String(findAnchor(events, goalId) ?? current?.anchor ?? '').trim()
    const fallbackSegments = text === '' ? [] : [{ text, seq: 0, turn: 0 }]
    const made = makeAnchorSnapshot({
      goalId,
      capture: { segments: fallbackSegments, text, source: 'goal-objective', contextIncomplete: true, hash: anchorHash(fallbackSegments) },
      objective: current?.objective ?? '',
    })
    if (text !== '') writeSidecar('goal-iteration-anchors', goalId, made, sessionId)
    return { text, brief: '', snapshot: made, source: 'goal-objective' }
  }

  /** The execution model's explanation, kept separate from the user's words. */
  function briefFor(current, anchor) {
    const parsed = current ?? {}
    const explicit = typeof parsed.brief === 'string' ? parsed.brief.trim() : ''
    if (explicit !== '') return explicit
    const oldAnchor = String(parsed.anchor ?? '').trim()
    return oldAnchor !== '' && oldAnchor !== String(anchor ?? '').trim() ? oldAnchor : ''
  }

  /**
   * Snapshot the create message and rewrite `objective` to `【锚点】` + `【目标说明】`.
   * The snapshot is written first: even if the edit loses a CAS race, the next
   * audit still has the user's words.
   */
  function captureAnchorOnCreate(agent, goal, cfg, change) {
    if (goal === undefined || typeof goal.id !== 'string') return undefined
    const sessionId = agent?.session?.id ?? ''
    const events = [...(agent?.session?.snapshotEvents?.() ?? [])]
    const hasCreate = events.some(event => event?.type === 'goal/change'
      && event.data?.operation === 'create'
      && event.data?.goal?.id === goal.id)
    if (!hasCreate && change !== undefined) events.push({ type: 'goal/change', data: change })
    const capture = findCreationAnchorMessages(events, goal.id)
    if (capture.text === '') {
      // `/goal <objective>` carries the user's literal words inside `goal.objective`
      // directly; persist that anchor text (never an empty-text sidecar).
      const literal = String(parseObjective(goal.objective).anchor || goal.objective || '').trim()
      if (literal !== '') {
        const segments = [{ text: literal, seq: 0, turn: 0 }]
        const fallbackSnapshot = makeAnchorSnapshot({
          goalId: goal.id,
          capture: { segments, text: literal, source: 'goal-objective', contextIncomplete: false, hash: anchorHash(segments) },
          objective: goal.objective,
        })
        if (!writeSidecar('goal-iteration-anchors', goal.id, fallbackSnapshot, sessionId)) {
          diag({ step: 'anchor-write-failed', session: sessionId, goalId: goal.id })
        }
      }
      diag({ step: 'anchor-fallback', session: sessionId, goalId: goal.id, source: 'goal-objective' })
      return undefined
    }
    const snapshot = makeAnchorSnapshot({ goalId: goal.id, capture, objective: goal.objective })
    const saved = writeSidecar('goal-iteration-anchors', goal.id, snapshot, sessionId)
    if (!saved) diag({ step: 'anchor-write-failed', session: sessionId, goalId: goal.id })
    const parsed = parseObjective(goal.objective)
    if (parsed.anchor === capture.text && parsed.brief !== '') return undefined
    const brief = briefFor(parsed, capture.text)
    const objective = composeObjective({
      anchor: capture.text,
      brief,
      carried: parsed.carried,
      focus: parsed.focus,
      acceptance: parsed.acceptance,
      verdict: parsed.verdict,
    }, cfg.maxObjectiveChars)
    if (objective === goal.objective) return undefined
    diag({ step: 'anchor-objective-normalized', session: sessionId, goalId: goal.id, source: snapshot.source })
    return objective
  }

  /** Load a contract only when it belongs to this session, goal, and anchor. */
  function loadContractFor(goalId, hash, anchor, brief = '', sessionId = '', briefEdited = false) {
    const value = readSidecar('goal-iteration-contracts', goalId, sessionId)
    if (value === undefined || value.version !== CONTRACT_VERSION) return undefined
    if (String(value.goalId ?? '') !== String(goalId ?? '') || String(value.anchorHash ?? '') !== String(hash ?? '')) return undefined
    const contract = normalizeContract(value,anchor)
    const check = validateContract(contract, anchor)
    if (!check.valid) return undefined
    // If a cached contract is blocked on ambiguities OR the user explicitly
    // edited `【目标说明】` while paused (e.g. after a contract ambiguity or
    // criterion dispute), do not reuse a stale contract whose `brief` changed.
    const hasBlocking = (contract.ambiguities ?? []).some(item => item.blocking === true)
    if (hasBlocking || briefEdited) {
      const savedBrief = typeof value.brief === 'string' ? value.brief.trim() : ''
      const currentBrief = String(brief ?? '').trim()
      if (savedBrief !== currentBrief) return undefined
    }
    return {
      ...contract,
      goalId,
      anchorHash: value.anchorHash,
      brief: typeof value.brief === 'string' ? value.brief : '',
      revision: Number.isFinite(value.revision) ? value.revision : 1,
      history: Array.isArray(value.history) ? value.history : [],
    }
  }

  /**
   * Ask the person the questions a contract raised. A blocking ambiguity is a
   * question for a human, but the contract stage used to have no way to ask: it
   * parked the goal straight away. Ask first, fold the answer into the brief and
   * regenerate the contract once. Only when no answer arrives — or the ambiguity
   * survives it — is the goal parked, with the ask outcome in its notice.
   */
  async function resolveContractQuestions({ goalId, contract, anchor, brief, hash, routes, cfg, sessionId, signal, askSession, onClarified }) {
    const blockingOf = (value) => (Array.isArray(value?.ambiguities) ? value.ambiguities : [])
      .filter(item => item.blocking === true)
    if (blockingOf(contract).length === 0) return { contract, brief, asked: null, askNote: '' }
    if (askSession === undefined || askSession.available !== true) {
      const asked = { status: 'unavailable', reason: '宿主未提供官方问答框或本轮未启用提问' }
      return { contract, brief, asked, askNote: `${askOutcomePhrase(asked)}；合同歧义仍待确认` }
    }
    // The same ask may surface a second, genuinely new ambiguity after the
    // answer is folded in (or the model re-asks one the person skipped). Keep
    // the person in the same card flow while the question budget lasts instead
    // of parking after every single rephrase; never re-ask a question that was
    // explicitly left blank in this audit.
    const skippedClarification = (ambiguity) => ({
      decisionKey: ambiguityDecisionKey(ambiguity),
      question: String(ambiguity.question ?? '').trim(),
      text: String(ambiguity.text ?? '').trim(),
      options: (Array.isArray(ambiguity.options) ? ambiguity.options : [])
        .map(option => String(option?.label ?? '').trim())
        .filter(Boolean),
      answer: '',
    })
    let current = contract
    let currentBrief = brief
    let asked = null
    let answeredRounds = 0
    const sessionClarifications = []
    const skipped = []
    for (let step = 0; step < 5; step += 1) {
      const blocking = blockingOf(current)
      if (blocking.length === 0) break
      const fresh = step === 0
        ? blocking
        : blocking.filter(item => !skipped.some(old => ambiguityAnswersMatch(item, skippedClarification(old))))
      if (fresh.length === 0) break
      const askContract = fresh.length === blocking.length
        ? current
        : { ...current, ambiguities: (current.ambiguities ?? []).filter(item => item.blocking !== true || fresh.includes(item)) }
      checkedSignals.get(signal)?.()
      const outcome = await askSession.runQuestions(questionsFromAmbiguities(askContract, 'contract'), signal)
      checkedSignals.get(signal)?.()
      asked = outcome
      if (outcome.status !== 'answered') break
      const summary = answersSummary(outcome.answers)
      if (summary === '') {
        asked = { ...outcome, status: 'skipped' }
        break
      }
      const clarifications = clarificationsFromAnswers(askContract, outcome.answers)
      if (clarifications.length === 0) {
        asked = { ...outcome, status: 'skipped' }
        break
      }
      const answeredIds = new Set(clarifications.map(item => item.id))
      blockingOf(askContract).slice(0, 3).forEach((item, index) => {
        if (!answeredIds.has(`contract-${index + 1}`)) skipped.push(item)
      })
      sessionClarifications.push(...clarifications)
      // The answer becomes part of the interpreted brief, not the anchor: the
      // user's literal words still stay verbatim. Regenerating with the enlarged
      // brief lets the contract resolve its own ambiguity.
      const nextBrief = `${currentBrief}${currentBrief === '' ? '' : ' '}【用户确认】${summary}`.trim()
      // The answer settles this blocking ambiguity for good. Pass it explicitly
      // (not only inside the brief) so the model resolves it instead of listing
      // the same question again, and so the Host can check the reply against it.
      // A confirmed answer remains part of the handoff even if regeneration or storage fails.
      if (typeof onClarified === 'function') onClarified({contract:current,brief:nextBrief})
      const regenerated = await generateContract({
        goalId,
        anchor,
        brief: nextBrief,
        hash,
        routes,
        cfg,
        sessionId,
        parentSignal: signal,
        base: current,
        clarifications,
      })
      const unanswered=skipped.filter(old=>!findAnsweredAmbiguities({ambiguities:[old]},sessionClarifications).length)
      const omitted=unanswered.filter(old=>!blockingOf(regenerated).some(item=>ambiguityAnswersMatch(item,skippedClarification(old))))
      if(omitted.length) {
        regenerated.ambiguities=[...(regenerated.ambiguities??[]),...omitted]
        checkedSignals.get(signal)?.()
        saveContractFor(goalId,regenerated,sessionId)
      }
      current = regenerated
      currentBrief = nextBrief
      answeredRounds += 1
      // A later round in this same loop (or the verifier call after it) may
      // fail. Tell the caller now so the parked objective/diagnostics keep the
      // answer already resolved, matching the contract revision on disk,
      // instead of reverting to the pre-answer brief and losing that answer on
      // resume.
      if (typeof onClarified === 'function') {
        try { onClarified({ contract: current, brief: currentBrief }) } catch { /* progress only */ }
      }
    }
    const remaining = blockingOf(current)
    if (remaining.length === 0) {
      return { contract: current, brief: currentBrief, asked, askNote: '' }
    }
    // Say what actually happened: a timeout/unavailable ask never regenerated
    // the contract, and a rephrased or brand-new question is not the same
    // "该歧义仍在" as the one the person just answered.
    const phrase = askOutcomePhrase(asked, { timeoutMs: cfg.askUserTimeoutMs })
    let askNote
    if (answeredRounds === 0) {
      askNote = phrase === '' ? '目标合同仍存在必须向你确认的歧义' : `${phrase}；合同歧义仍待确认`
    } else if (asked?.status !== 'answered') {
      askNote = `${phrase === '' ? '未能继续向你提问' : phrase}；重立后的合同仍有待确认歧义`
    } else if (remaining.some(item => skipped.some(old => ambiguityAnswersMatch(item, skippedClarification(old))))) {
      askNote = `${phrase}；你未回答的歧义仍待确认`
    } else if (findAnsweredBlocking(current, sessionClarifications).length > 0) {
      askNote = `${phrase}；重立合同后该歧义仍在`
    } else {
      askNote = `${phrase}；重立合同后仍有待确认的歧义`
    }
    return { contract: current, brief: currentBrief, asked, askNote }
  }

  function saveContractFor(goalId, contract, sessionId = '') {
    if (!writeSidecar('goal-iteration-contracts', goalId, contract, sessionId)) {
      diag({ step: 'contract-write-failed', goalId })
      throw storageFailure('验收合同')
    }
  }

  /** The error a contract that stays invalid after one corrective retry throws. */
  function contractInvalidError(problems) {
    const detail = problems.map(item => item.message).join('；')
    const structural=problems.some(p=>['CONTRACT_REQUIREMENTS','CONTRACT_JSON','CONTRACT_AMBIGUITY_SHAPE'].includes(p.code))
    const error=new Error(structural?'验证器未能按目标原话生成完整验收清单；未执行下一轮，也未判定目标失败':`合同未通过校验：${detail}`)
    error.code = structural?'CONTRACT_STRUCTURE_FAILED':'CONTRACT_INVALID'
    error.detail = detail
    error.problems = problems
    return error
  }

  async function generateContract({ goalId, anchor, brief, hash, routes, cfg, gap, base, sessionId, parentSignal, clarifications }) {
    // Any answer already given to an earlier blocking ambiguity stays part of
    // the contract's authoritative input — including when this call is a
    // contractGap repair or a retry after a rejected reply.
    const allClarifications = mergeClarifications(base?.clarifications, clarifications)
    const baseInput = buildContractInput({ anchor, brief, gap, base, clarifications: allClarifications })
    const hooks={assertScope:checkedSignals.get(parentSignal)}
    // The contract asks the model to read the whole anchor and produce a
    // structured list; on reasoning routes the default verdict budget can be
    // spent before the first visible token. Give it a floor, still bounded by
    // the host's configured ceiling.
    const contractCfg = { ...cfg, system: CONTRACT_SYSTEM, verifierMaxTokens: Math.min(Math.max(cfg.verifierMaxTokens, 4096), 8192) }
    let failure = new Error('no contract route available')
    const configuredKey = cfg.provider !== '' && cfg.model !== '' ? `${cfg.provider}|${cfg.model}` : ''
    for (let idx = 0; idx < routes.length; idx += 1) {
      const route = routes[idx]
      hooks.assertScope?.()
      if(idx>0)diag({step:'contract-route-fallback',session:sessionId,goalId,provider:route.provider,model:route.model})
      if (parentSignal?.aborted) throw new Error('contract aborted')
      let input = baseInput
      // An invalid contract is a fixable format mistake (usually a quote copied
      // from 【用户确认】 instead of the anchor), not a broken verifier: give the
      // same route one corrective retry with the exact problems before moving on.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const timeoutMs = attemptTimeoutMs(cfg, input.length)
        let controller = new AbortController()
        let timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          let signal = linkSignal(controller.signal, parentSignal)
          let reply = await callVerifier(ctx, route, contractCfg, input, signal, undefined, sessionId,hooks)
          if (parentSignal?.aborted) throw new Error('contract aborted')
          if (controller.signal.aborted) throw new Error(`contract timed out after ${timeoutMs}ms`)
          // A reasoning route can spend the whole budget before its first visible
          // token, or stop mid-JSON with a partial contract. In either case the
          // reply is a budget truncation, not a judgement about the goal: ask the
          // same route once with the host ceiling before blaming the model. The
          // retry gets its own full timeout window: inheriting the time the first
          // call burned would turn a slow-but-working route into a false park.
          const truncated = reply.finish === 'length' || reply.finish === 'max-tokens'
          if ((reply.text.trim() === '' || truncated) && contractCfg.verifierMaxTokens < 8192) {
            diag({ step: 'contract-retry-budget', goalId, provider: route.provider, model: route.model, chars: reply.text.length, finish: reply.finish })
            clearTimeout(timer)
            controller = new AbortController()
            timer = setTimeout(() => controller.abort(), timeoutMs)
            signal = linkSignal(controller.signal, parentSignal)
            reply = await callVerifier(ctx, route, { ...contractCfg, verifierMaxTokens: 8192 }, input, signal, undefined, sessionId,hooks)
            if (parentSignal?.aborted) throw new Error('contract aborted')
            if (controller.signal.aborted) throw new Error(`contract timed out after ${timeoutMs}ms`)
          }
          const raw = extractContractCandidate(reply.text)
          diag({ step: 'contract-reply', goalId, provider: route.provider, model: route.model, chars: reply.text.length, finish: reply.finish })
          if (raw === undefined || raw === null || Array.isArray(raw)) {
            const problems=[{code:'CONTRACT_JSON',message:'未收到可独立解析的目标合同对象；按原话填写验收条目，不要返回执行报告、占位或空清单'}]
            diag({step:'contract-structure-invalid',goalId,attempt:attempt+1,provider:route.provider,model:route.model})
            if(attempt===0){
              input=buildContractInput({anchor,brief,gap,base,clarifications:allClarifications,problems})
              diag({step:'contract-retry-feedback',goalId,reason:'structure'})
              continue
            }
            failure=contractInvalidError(problems);break
          }
          const contract = normalizeContract(raw,anchor)
          contract.goalId = goalId
          contract.anchorHash = hash
          contract.brief = String(brief ?? '').trim()
          contract.revision = base === undefined ? 1 : Number(base.revision ?? 1) + 1
          // Carry the gap-repair count explicitly. Ambiguity resolution also
          // regenerates on top of `base` (adding to history), so history length
          // cannot stand in for "this contract already used its gap repair".
          const legacyGrown = base?.gapRepairs === undefined
            && Array.isArray(base?.history) && base.history.length > 0 ? 1 : 0
          const priorGapRepairs = Number.isSafeInteger(base?.gapRepairs) ? base.gapRepairs : legacyGrown
          contract.gapRepairs = Math.max(0, priorGapRepairs) + (gap === undefined ? 0 : 1)
          // Only Host-collected answers are trusted here; ignore any
          // clarification field the model itself tried to put in its JSON.
          if (allClarifications.length > 0) contract.clarifications = allClarifications
          else delete contract.clarifications
          if (base !== undefined) {
            const { history, ...previous } = base
            contract.history = [...(Array.isArray(history) ? history : []), previous].slice(-3)
          }
          const answeredHits = findAnsweredAmbiguities(contract, allClarifications)
          const check = validateContract(contract, anchor)
          if (gap !== undefined && base) {
            const amendment = validateContractAmendment(base, contract, gap)
            if (amendment.problems.length) { check.valid = false; check.problems.push(...amendment.problems) }
          }
          const problems = [
            ...check.problems,
            ...answeredHits.map(hit => ({
              code: 'CONTRACT_AMBIGUITY_ANSWERED',
              message: hit.ambiguity.blocking === true
                ? `用户已回答 ${hit.clarification.id}「${hit.clarification.answer}」，但重立的合同仍把等价歧义列为 blocking（${hit.ambiguity.question || hit.ambiguity.text}）：必须按回答消解并删除这条歧义，不得再问用户`
                : `用户已回答 ${hit.clarification.id}「${hit.clarification.answer}」，但重立的合同仍把等价问题列为待确认歧义（${hit.ambiguity.question || hit.ambiguity.text}）：必须按回答消解并删除这条歧义`,
            })),
          ]
          if (problems.length > 0) {
            diag({ step: 'contract-invalid', goalId, attempt: attempt + 1, problems })
            if (attempt === 0) {
              diag({ step: 'contract-retry-feedback', goalId, codes: problems.map(item => item.code) })
              input = buildContractInput({ anchor, brief, gap, base, problems, rejected: contract, clarifications: allClarifications })
              continue
            }
            // The model still re-listed an ambiguity the person already
            // answered. The answer wins: drop the stale blocking ambiguity
            // rather than park the goal on a question that was answered.
            if (check.valid && answeredHits.length > 0) {
              const stripped = stripAnsweredBlocking(contract, allClarifications)
              diag({ step: 'contract-ambiguity-dropped', goalId, removed: stripped.removed })
              checkedSignals.get(parentSignal)?.()
              saveContractFor(goalId, stripped.contract, sessionId)
              diag({ step: 'contract-created', goalId, revision: stripped.contract.revision, requirements: stripped.contract.requirements.length })
              return stripped.contract
            }
            failure = contractInvalidError(problems)
            break
          }
          checkedSignals.get(parentSignal)?.()
          saveContractFor(goalId, contract, sessionId)
          diag({ step: 'contract-created', goalId, revision: contract.revision, requirements: contract.requirements.length })
          return contract
        } catch (error) {
          if (parentSignal?.aborted || error?.code === 'AUDIT_STALE' || error?.code === 'AUDIT_ACCESS_CHANGED' || error?.code === 'AUDIT_PERSIST_FAILED') throw error
          failure = error
          const unreachable = error?.routeUnreachable === true
            || (controller.signal.aborted && error?.afterTools !== true)
          // Only the configured attempt may refresh the configured key: a fallback
          // failing must not re-break a configured route that recovered.
          if (route.configuredRoute === true && unreachable) {
            const reason = redactModelText(String(error?.message ?? error)).slice(0, 200)
            brokenRoutes.set(configuredKey, { at: Date.now(), reason })
            diag({ step: 'route-broken', session: sessionId, provider: route.provider, model: route.model, reason })
          }
          break
        } finally {
          clearTimeout(timer)
        }
      }
    }
    throw failure
  }

  async function ensureContract({ goalId, anchor, brief, hash, routes, cfg, sessionId, parentSignal, briefEdited = false }) {
    const loaded = loadContractFor(goalId, hash, anchor, brief, sessionId, briefEdited)
    if (loaded !== undefined) {
      diag({ step: 'contract-loaded', goalId, revision: loaded.revision })
      return loaded
    }
    return generateContract({ goalId, anchor, brief, hash, routes, cfg, sessionId, parentSignal })
  }

  /** Combine an attempt timeout signal with the host's maintenance abort signal. */
  function linkSignal(timeoutSignal, parentSignal) {
    if (parentSignal === undefined) return timeoutSignal
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeoutSignal, parentSignal])
    const combined = new AbortController()
    const abort = () => { if (!combined.signal.aborted) combined.abort() }
    if (timeoutSignal.aborted || parentSignal.aborted) { abort(); return combined.signal }
    timeoutSignal.addEventListener('abort', abort, { once: true })
    parentSignal.addEventListener('abort', abort, { once: true })
    return combined.signal
  }

  /**
   * Locate the latest park-for-question edit (`目标合同待确认` / `合同判据待确认`)
   * for this goal, so human answers sent afterwards can be merged into the
   * anchor and unblock contract regeneration instead of deadlocking.
   */
  function findPendingQuestionSeq(events, goalId) {
    let found
    for (const event of events ?? []) {
      if (event?.type !== 'goal/change') continue
      if (event.data?.operation !== 'edit') continue
      if (String(event.data?.goal?.id ?? '') !== String(goalId ?? '')) continue
      const obj = String(event.data?.goal?.objective ?? '')
      if (obj.includes('（目标合同待确认：')) found = { seq: event.seq, kind: 'ambiguity' }
      else if (obj.includes('（合同判据待确认：')) found = { seq: event.seq, kind: 'dispute' }
    }
    return found
  }

  /**
   * A park is a question, not a verdict: the work already owed must survive it.
   * A verdict-shaped empty ledger here would tell `carriedAfter` that every
   * carried item was explicitly closed, and the person answering the question
   * would resume a goal whose outstanding work had vanished.
   */
  function parkedLedger(carried) {
    const items = Array.isArray(carried) ? carried.filter(item => typeof item === 'string' && item.trim() !== '') : []
    return {
      ledgerItems: items.map(text => ({ text, criterionId: '', blocking: true })),
      ledgerSpecified: true,
      left: [...items],
      leftSpecified: true,
    }
  }

  /**
   * The forced-stop verdict both question parks share. The question itself is
   * a stop even when carried work is preserved: `carriedAfter` would otherwise
   * give the goal a ledger fallback focus and resume it without the person
   * ever answering the question.
   */
  function questionParkVerdict({ reason, auditNotice, auditFocus, carried, acceptance }) {
    return {
      passed: false,
      outcome: 'UNKNOWN',
      reason,
      anchorHits: [],
      criteria: [],
      ...parkedLedger(carried),
      nextFocus: '',
      nextFocusCriterion: '',
      acceptance,
      missing: [],
      artifactRefs: [],
      forcePark: true,
      auditNotice,
      auditFocus,
    }
  }

  /** A contract with a blocking ambiguity is a question for the person, not a verdict. */
  function parkContractAmbiguity(agent, goalId, expectedRevision, contract, anchor, brief, carried, acceptance, round, auditedTurn, triggerTurn = auditedTurn, askNote = '') {
    const questions = (contract.ambiguities ?? [])
      .filter(item => item.blocking === true)
      .map(item => item.question || item.text)
      .filter(Boolean)
    const detail = questions.slice(0, 3).join('；') || '目标合同存在未确认歧义'
    const asked = askNote === '' ? '' : `；${askNote}`
    const parked = questionParkVerdict({
      reason: `目标合同待确认：${detail}${asked}`,
      auditNotice: `（目标合同待确认：${detail}${asked}；确认后按播放继续）`,
      auditFocus: `先确认：${detail}`,
      carried,
      acceptance,
    })
    diag({ step: 'contract-parked', goalId, round })
    const outcome = applyVerdict(agent, goalId, expectedRevision, parked, anchor, brief, carried, acceptance, round, auditedTurn, '', contract, undefined, triggerTurn)
    // A contract question is not a failed audit: once the person answers it,
    // the same round must be auditable again instead of being skipped as seen.
    unsee(agent?.session, `${goalId}:${auditedTurn}`)
    return outcome
  }

  /**
   * A criterion the verifier says cannot be judged from the anchor is a
   * question for the person, not a failed round: burning the rest of the budget
   * on a requirement nobody can prove either way ends the goal with a ledger
   * that can never close.
   */
  function parkCriterionDispute(agent, goalId, expectedRevision, dispute, contract, anchor, brief, carried, acceptance, round, auditedTurn, triggerTurn = auditedTurn, askNote = '') {
    const detail = `${dispute.id}：${dispute.why}`
    const asked = askNote === '' ? '' : `；${askNote}`
    const parked = questionParkVerdict({
      reason: `合同判据待确认：${detail}${asked}`,
      auditNotice: `（合同判据待确认：${detail}${asked}；确认后按播放继续）`,
      auditFocus: `先确认 ${detail}`,
      carried,
      acceptance,
    })
    diag({ step: 'criterion-dispute-parked', goalId, round, id: dispute.id })
    const outcome = applyVerdict(agent, goalId, expectedRevision, parked, anchor, brief, carried, acceptance, round, auditedTurn, '', contract, undefined, triggerTurn)
    // Like a contract question, this is not a failed audit: once the person has
    // answered, the same round must be auditable again.
    unsee(agent?.session, `${goalId}:${auditedTurn}`)
    return outcome
  }

  /** Optional Host services; the plugin stays inert without them. */
  let defaultModel
  let workspaceChanges
  let attachments
  let officeKit
  let userQuestions
  ctx.inject(['agentDefaultModel'], (child) => {
    defaultModel = child.agentDefaultModel
    child.effect(() => () => { defaultModel = undefined })
  })
  ctx.inject(['workspaceChanges'], (child) => {
    workspaceChanges = child.workspaceChanges
    child.effect(() => () => { workspaceChanges = undefined })
  })
  ctx.inject(['attachments'], (child) => {
    attachments = child.attachments
    child.effect(() => () => { attachments = undefined })
  })
  ctx.inject(['officeKit'], (child) => {
    officeKit = child.officeKit
    child.effect(() => () => { officeKit = undefined })
  })
  // The official question box is optional: an older Host (or a headless
  // profile with no interactive client) leaves it undefined and the verifier
  // simply never gets the ask tool.
  ctx.inject(['userQuestions'], (child) => {
    userQuestions = child.userQuestions
    child.effect(() => () => { userQuestions = undefined })
  })
  const getAttachments = () => attachments ?? (typeof ctx.get === 'function' ? ctx.get('attachments') : undefined)
  const getOfficeKit = () => officeKit ?? (typeof ctx.get === 'function' ? ctx.get('officeKit') : undefined)
  const getUserQuestions = () => userQuestions ?? (typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined)

  /** Whether a verifier route explicitly advertises image input modality. */
  async function routeSupportsVision(route, signal) {
    const att = getAttachments()
    if (att === undefined || (typeof att.saveImage !== 'function' && typeof att.saveImages !== 'function')) return false
    if (route === undefined || route === null || typeof ctx.llm?.resolveModelInfo !== 'function') return false
    try {
      const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
      return Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
    } catch {
      return false
    }
  }

  /**
   * Read DSH's native `workspaceChanges` summary + bounded unified diff for
   * one turn, when available. Gives the verifier ground-truth changed files
   * (including silent script/PTC writes) and exact line hunks.
   */
  async function collectWorkspaceDiff(session, events, turn, signal) {
    if (workspaceChanges === undefined || typeof workspaceChanges.summary !== 'function') {
      return { files: [], diffText: '' }
    }
    let changeEvent
    for (const event of events ?? []) {
      if (event?.type === 'workspace/changes' && Number(event.data?.turn) === Number(turn)) {
        changeEvent = event
      }
    }
    if (changeEvent === undefined) return { files: [], diffText: '' }
    let summary
    try {
      summary = workspaceChanges.summary(session.id, changeEvent.seq)
    } catch {
      return { files: [], diffText: '' }
    }
    if (summary === undefined || !Array.isArray(summary.files) || summary.files.length === 0) {
      return { files: [], diffText: '' }
    }
    // A secret-bearing file is never shown to the verifier, not even its name
    // and not even a hunk: the model that configured the verifier route may be
    // a different provider from the one executing the goal.
    const safeFiles = summary.files
      .map((file, index) => ({ file, index }))
      .filter(item => item.file !== null && typeof item.file === 'object'
        && typeof item.file.path === 'string' && !isSecretPath(item.file.path))
    const lines = [`本轮共改动 ${summary.total} 个文件（+${summary.added} / -${summary.deleted}）：`]
    for (const { file } of safeFiles.slice(0, 16)) {
      const tag = file.binary ? ' [binary]' : (file.oversized ? ' [oversized]' : ` (+${file.added}/-${file.deleted})`)
      lines.push(`- ${file.display ?? file.path}${tag}`)
    }
    let used = lines.join('\n').length
    const cap = 3600
    if (typeof workspaceChanges.diff === 'function') {
      for (const { file, index } of safeFiles.slice(0, 6)) {
        checkedSignals.get(signal)?.()
        if (used >= cap - 200) break
        if (file.binary || file.oversized) continue
        try {
          const diff = await workspaceChanges.diff(session.id, changeEvent.seq, index, signal)
          if (diff === undefined || diff.kind !== 'text' || !Array.isArray(diff.hunks) || diff.hunks.length === 0) continue
          const hunkLines = []
          for (const hunk of diff.hunks.slice(0, 3)) {
            hunkLines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`)
            for (const row of (hunk.lines ?? []).slice(0, 24)) hunkLines.push(row)
          }
          const block = `\n--- ${diff.display ?? diff.path}\n${hunkLines.join('\n')}`
          if (used + block.length <= cap) {
            lines.push(block)
            used += block.length
          } else {
            lines.push(`${block.slice(0, Math.max(0, cap - used))}…`)
            used = cap
          }
        } catch { /* diff unavailable for this file */ }
      }
    }
    return { files: safeFiles.map(item => item.file), diffText: redactModelText(lines.join('\n')) }
  }

  // ---- the round projection -------------------------------------------------
  // Registered once for the whole plugin, on the plugin's own fiber: the Host
  // folds it lazily per session and ships the view to the browser. The handle
  // is only a readable face — `register` installs the unit synchronously and
  // answers with the handle a microtask later, so an audit that runs before the
  // hand-off falls back to the log instead of waiting for it.
  let projection
  if (typeof ctx.sessionProjections?.register === 'function') {
    ctx.effect(() => {
      let live = true
      let retained
      /** Run one returned disposer or handle method, containing busy-link releases. */
      const invoke = (fn, self) => {
        try {
          const disposal = fn.call(self)
          if (disposal !== null && typeof disposal === 'object') void Promise.resolve(disposal).catch(() => {})
        } catch { /* already released with the fiber */ }
      }
      const pending = ctx.sessionProjections.register(ROUND_PROJECTION)
      const release = (handle) => {
        if (handle !== undefined && handle !== null && typeof handle.dispose === 'function') invoke(handle.dispose, handle)
        else if (typeof pending === 'function') invoke(pending, undefined)
      }
      // DSH 0.4 resolves to a ProjectionHandle carrying dispose(). Older hosts
      // only expose the callable effect disposer returned by register(); keep
      // both release paths so a reload cannot leave a duplicate registration.
      void Promise.resolve(pending).then(
        (handle) => {
          retained = handle
          if (live) projection = handle
          else release(handle)
        },
        (error) => { if (live) warn(`could not register the round projection: ${error?.message ?? error}`) },
      )
      return () => {
        live = false
        projection = undefined
        if (retained !== undefined) release(retained)
        else if (typeof pending === 'function') invoke(pending, undefined)
        retained = undefined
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
  function roundFacts(session, events, goalId = undefined) {
    const folded = roundState(session)
    if (folded !== undefined && folded !== null && (goalId === undefined || String(folded.goalId ?? '') === String(goalId))) {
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
      last: lastGoalRound(events, goalId),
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

  /** Wait until the goal round driver has queued the next round, if it is going to. */
  async function waitForQueuedGoalRound(agent, timeoutMs = 2000) {
    if (agent.inbox === undefined) return false
    const queued = () => agent.inbox.nextTurn.some(message => message?.source?.kind === 'goal')
    if (queued()) return true
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
      if (queued()) return true
    }
    return false
  }

  /**
   * Verifications that finished their synchronous prelude at `turn/end` and
   * are waiting for the agent's true idle phase. The host's `runMaintenance`
   * is the only hook that keeps `agent.whenIdle()` pending for work which is
   * not another turn: a one-shot headless runner exits as soon as `whenIdle`
   * resolves, so a bare fire-and-forget verifier loses its `llm` / `goals`
   * services to `inactive context`. Maintenance keeps the session alive until
   * the verdict lands, while the public status stays `idle`.
   */
  const pendingVerifications = new WeakMap()

  /** Start one pending verification as a maintenance task, or leave it for the next idle transition. */
  function startPendingVerification(agent) {
    const pending = pendingVerifications.get(agent)
    if (pending === undefined || pending.started) return
    if (agent.id !== undefined && ctx.agents.get(agent.id) !== agent) {
      pendingVerifications.delete(agent)
      return
    }
    pending.started = true
    const finish = () => {
      if (pendingVerifications.get(agent) === pending) pendingVerifications.delete(agent)
    }
    const fail = (error) => {
      finish()
      if (typeof pending.onFail === 'function') pending.onFail()
      warn(`verification maintenance failed for agent "${agent.id ?? '?'}": ${error?.message ?? error}`)
    }
    if (typeof agent.runMaintenance !== 'function') {
      // Older hosts and the test harness have no maintenance phase; preserve
      // the old fire-and-forget path instead of dropping the audit.
      finish()
      void pending.run().catch(fail)
      return
    }
    try {
      void agent.runMaintenance(async (maintenanceSignal) => {
        try {
          await pending.run(maintenanceSignal)
        } finally {
          finish()
        }
      }).catch(fail)
    } catch {
      // Another maintenance task or the turn driver still owns the agent.
      // `agent/status` will call us again at the next idle transition; the
      // whenIdle fallback covers a host that does not emit that event.
      pending.started = false
      const retry = () => {
        if (pendingVerifications.get(agent) === pending) startPendingVerification(agent)
      }
      if (typeof agent.whenIdle === 'function') void agent.whenIdle().then(retry, retry)
      else setTimeout(retry, 25)
    }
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
          try {
            return currentConfig().enabled !== false && completionLocked(ctx.goals.get(agent)) ? AUTHORITY_TEXT : ''
          }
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
  /** Track plugin-authored objectives so human edits can be distinguished from our own writes. */
  const ownObjectives = new WeakMap()
  /** Track objectives edited by the executing model during an armed round so it cannot hijack the anchor. */
  const modelEditedObjectives = new WeakMap()
  const rememberTrackedObjective = (store, agent, objective) => {
    if (!agent?.session || typeof objective !== 'string' || objective === '') return
    let set = store.get(agent.session)
    if (set === undefined) {
      set = new Set()
      store.set(agent.session, set)
    }
    set.add(objective)
    const trimmed = objective.trim()
    if (trimmed !== '') set.add(trimmed)
    while (set.size > 48) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      set.delete(oldest)
    }
  }
  const hasTrackedObjective = (store, agent, objective) => {
    const set = store.get(agent?.session)
    if (set === undefined) return false
    return set.has(objective) || set.has(objective.trim())
  }
  const rememberOwnObjective = (agent, objective) => rememberTrackedObjective(ownObjectives, agent, objective)
  const rememberModelObjective = (agent, objective) => rememberTrackedObjective(modelEditedObjectives, agent, objective)

  ctx.effect(() => ctx.tools.guard((execution) => {
    if (currentConfig().enabled === false) return undefined
    if (execution.name !== 'update_goal') return undefined
    const agent = execution.agent
    if (agent === undefined) return undefined
    let goal
    try {
      goal = ctx.goals.get(agent)
    } catch {
      return undefined
    }
    if (goal === undefined || !completionLocked(goal)) return undefined
    const action = execution.arguments?.action
    if (action === 'edit') {
      const nextObjective = execution.arguments?.objective
      if (typeof nextObjective === 'string' && nextObjective !== '') {
        rememberModelObjective(agent, nextObjective)
      }
      return undefined
    }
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
  /** The host's ceiling when `create_goal` omitted `max_goal_rounds`. */
  const HOST_DEFAULT_MAX_ROUNDS = 256

  /**
   * The goal carries its own round ceiling (`maxGoalRounds`), and the host
   * prints `Round: n/M` from it. The configured `maxRounds` is the default for
   * goals that still carry the host default, and a ceiling for goals that ask
   * for more — it is not a floor that overwrites a smaller explicit value.
   *
   * `create_goal` may pass `max_goal_rounds: 4`; that is the caller's contract
   * and survives the audit. A goal with the host default (256) is aligned to
   * the configured budget, and a configuration lowered below a goal's own
   * ceiling still takes effect (but never below what the goal already spent:
   * the host refuses `resume` at `roundsStarted >= maxGoalRounds`).
   *
   * The one exception is a goal this plugin parked for budget and the person
   * then raised the configured budget: `resume` lifts the ceiling so play is
   * admitted at the new number. That is recovery, not a silent rewrite of a
   * running goal's explicit budget.
   */
  function budgetPatch(goal, cfg, operation = 'audit') {
    const own = Number(goal.maxGoalRounds)
    const spent = Number(goal.roundsStarted)
    if (!(cfg.maxRounds > spent)) return {}
    if (own === cfg.maxRounds) return {}
    if (own === HOST_DEFAULT_MAX_ROUNDS) return { maxGoalRounds: cfg.maxRounds }
    if (cfg.maxRounds < own) return { maxGoalRounds: cfg.maxRounds }
    if (operation === 'resume' && parkedObjective(String(goal.objective ?? '')).kind === 'budget') {
      return { maxGoalRounds: cfg.maxRounds }
    }
    return {}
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
      if (typeof patch?.objective === 'string') rememberOwnObjective(agent, patch.objective)
      ctx.goals.edit(agent, { id: goal.id, revision: goal.revision }, patch)
      return ctx.goals.get(agent)
    } catch (error) {
      warn(`could not edit goal "${goal.id}" (${Object.keys(patch).join(', ')}): ${error?.message ?? error}`)
      return undefined
    }
  }

  /**
   * The single exit through which a goal is parked.
   *
   * Every stop ends here — forced verdicts (contract ambiguity, criterion
   * dispute, evidence gap, an unanswered doubt), no next focus / budget /
   * stall, a broken round, an over-budget anchor, a verifier failure. Callers
   * describe only why it stops (objective parts + verdict payload); the
   * mechanical part lives in one place: composeObjective, the CAS edit with
   * the extra round of room from parkPatch, and pausing the goal if it is
   * still active. spec.objective may be supplied pre-composed;
   * spec.skipObjective pauses without touching the objective; spec.allowPaused
   * edits a goal the Host already paused (and never pauses it twice).
   * @returns {{outcome: string, paused: boolean}}
   */
  function parkGoal(agent, goal, spec = {}) {
    if (goal === undefined || goal === null) return { outcome: 'skipped', paused: false }
    const allowPaused = spec.allowPaused === true
    if (goal.phase !== 'active' && !(allowPaused && goal.phase === 'paused')) {
      return { outcome: 'skipped', paused: false }
    }
    const cfg = currentConfig()
    const cap = Number.isFinite(spec.cap) ? spec.cap : cfg.maxObjectiveChars
    let objective = spec.objective
    if (objective === undefined && spec.skipObjective !== true) {
      try {
        objective = composeObjective({
          anchor: spec.anchor,
          brief: spec.brief,
          carried: spec.carried,
          focus: spec.focus,
          acceptance: spec.acceptance,
          notice: spec.notice,
          verdict: spec.verdict,
        }, cap)
      } catch (error) {
        warn(`could not compose the parked objective: ${error?.message ?? error}`)
      }
    }
    let outcome = 'skipped'
    try {
      const patch=parkPatch(goal,typeof objective==='string'?objective:goal.objective)
      const changes=Object.keys(patch).length>0
      if(changes && !editGoal(agent,goal,patch))return {outcome:'failed: 停机记录未能保存',paused:false}
      const latest = ctx.goals.get(agent)
      if(latest?.id!==goal.id || latest.revision!==goal.revision+(changes?1:0))return {outcome:'skipped (goal changed)',paused:false}
      if (latest !== undefined && latest.id === goal.id && latest.phase === 'active') {
        ctx.goals.pause(agent, { id: latest.id, revision: latest.revision })
        outcome = 'parked'
      } else if (latest !== undefined && latest.id === goal.id && latest.phase === 'paused') {
        outcome = 'edited-paused'
      }
    } catch (error) {
      outcome = `failed: ${error?.message ?? error}`
    }
    return { outcome, paused: outcome === 'parked' }
  }

  /** A broken round reaches this handler from several signals; park it once. */
  const parkedBrokenRounds = new Set()

  /**
   * A round the host aborted, capped or broke never produced the evidence a
   * verdict needs, so it is never audited. Leaving the goal `active` in that
   * state is the one condition nothing recovers from: the card reads
   * "in progress" while no round is queued, and the next ordinary chat turn is
   * enough for the model to close an un-audited goal. Park it with the reason,
   * keeping the focus and the ledger verbatim — pressing play continues the
   * same work instead of starting over.
   */
  function parkBrokenRound(agent, goal, kind, detail = '', options = {}) {
    // The deferred caller may find that the Host already paused the goal while
    // the turn ended. That pause is the person's own stop, so keep it; still
    // add the reason to the objective when asked (allowPaused), but never
    // pause an already paused goal again.
    const allowPaused = options?.allowPaused === true
    if (goal?.phase !== 'active' && !(allowPaused && goal?.phase === 'paused')) return false
    const cfg = currentConfig()
    const dedupe = `${goal.id}|${goal.revision}|${kind}`
    if (parkedBrokenRounds.has(dedupe)) return false
    parkedBrokenRounds.add(dedupe)
    const why = {
      aborted: '这一轮被宿主中止（用户停止或会话中断）',
      'max-tokens': '这一轮被 token 上限截断',
      error: '这一轮因上游报错中断',
      repair: '上一轮没有跑完，无法补审',
    }[kind] ?? '这一轮没有产生可审计的证据'
    const parsed = parseObjective(String(goal.objective ?? ''))
    const anchor = String(parsed.anchor ?? '').trim()
    const notice = `${PARK.verifier}：${why}${detail === '' ? '' : `（${detail}）`}；焦点与账本已保留，恢复后重审这一轮）`
    // An over-budget anchor cannot be re-written without repeating the whole
    // over-budget objective; the pause still tells the person why.
    const skipObjective = anchor === '' || anchor.length > cfg.maxObjectiveChars
    const { outcome } = parkGoal(agent, goal, {
      anchor,
      brief: parsed.brief,
      // Keep the aim and the ledger: a capped round must not read as a
      // fresh start the next time the person presses play.
      carried: parsed.carried,
      focus: parsed.focus,
      acceptance: parsed.acceptance,
      notice,
      verdict: { kind: 'broken', anchorHits: parsed.verdict?.anchorHits ?? [], reason: why, route: '' },
      skipObjective,
      allowPaused,
    })
    diag({
      step: 'round-parked',
      session: agent?.session?.id,
      goalId: goal.id,
      round: Number(goal.roundsStarted) || 0,
      why: kind,
      detail: String(detail).slice(0, 200),
      outcome,
    })
    warn(`round ${Number(goal.roundsStarted) || 0} parked without a verdict (${kind})${detail === '' ? '' : `: ${detail}`}`)
    return outcome === 'parked'
  }

  /**
   * The anchor is re-injected into every round prompt and every verifier input.
   * Past `maxObjectiveChars` the Host still accepts the objective (it only trims
   * and checks it is not empty), so a 20 KB pasted requirement would ride along
   * round after round. The plugin does not cut the person's own words: it parks
   * the goal and names the number to change.
   */
  function parkObjectiveOverBudget(agent, goal, chars, cap) {
    const parsed = parseObjective(String(goal?.objective ?? ''))
    const notice = `${PARK.budget}锚点超出预算（${chars}/${cap} 字符）：请缩短锚点，或在 profile 提高 maxObjectiveChars 后按播放继续）`
    const anchor = String(parsed.anchor ?? '').trim()
    const { outcome } = parkGoal(agent, goal, {
      anchor,
      brief: parsed.brief,
      carried: parsed.carried,
      focus: parsed.focus,
      acceptance: parsed.acceptance,
      notice,
      verdict: parsed.verdict,
      cap,
      skipObjective: anchor === '',
    })
    diag({ step: 'anchor-over-budget', session: agent?.session?.id, goalId: goal?.id, chars, cap, outcome })
    return `锚点超出预算（${chars}/${cap} 字符），已暂停目标：请缩短锚点，或在配置里提高 maxObjectiveChars`
  }

  function latestSessionSeq(agent) {
    let max = 0
    try {
      for (const event of agent?.session?.snapshotEvents?.() ?? []) {
        const seq = Number(event?.seq)
        if (Number.isFinite(seq) && seq > max) max = seq
      }
    } catch { /* session log unavailable */ }
    return max
  }

  /**
   * Synchronize a human edit to `【锚点】` (or `【目标说明】`) into the anchor
   * sidecar — including edits made inside a paused/structured goal card that
   * still carries `【本轮焦点】` park markers and `【上轮判决】`.
   */
  function syncHumanAnchorEdit(agent, goal, sourceOp) {
    const obj = String(goal?.objective ?? '')
    if (obj === '') return false
    if (hasTrackedObjective(ownObjectives, agent, obj)) return false
    if (hasTrackedObjective(modelEditedObjectives, agent, obj)) return false
    // Strict reading: a human edit that happens to contain a section-marker
    // line must never be silently truncated into a new anchor. If the document
    // is not canonically parseable, leave the existing snapshot alone and let
    // the normal `resume` path decide; the alternative (anchoring on the whole
    // six-part document) is worse than keeping the previous verified anchor.
    const parsed = parseObjective(obj, { strict: true })
    if (parsed.unparsed === true) {
      diag({ step: 'anchor-edit-unparsed', session: agent?.session?.id ?? '', goalId: goal?.id })
      return false
    }
    const nextAnchor = String(parsed.anchor || obj).trim()
    if (nextAnchor === '') return false
    const sessionId = agent?.session?.id ?? ''
    const existing = loadAnchorSnapshot(goal.id, sessionId)
    const events = agent?.session?.snapshotEvents?.() ?? []
    const prevResolvedSeq = Number(existing?.resolvedQuestionSeq ?? 0)
    if (existing === undefined) {
      // Without a prior snapshot on disk, `resume` should let `resolveAnchor`
      // capture from the original creation messages, and a structured/parked
      // objective on `edit` is ignored unless it clearly differs from `create`.
      if (sourceOp !== 'edit') return false
      if (parsed.verdict !== undefined || parkedObjective(obj).parked) {
        let createdAnchor = ''
        try { createdAnchor = String(findAnchor(events, goal.id) ?? '').trim() } catch { /* ignore */ }
        if (createdAnchor === '' || createdAnchor.replace(/\r\n/g, '\n') === nextAnchor.replace(/\r\n/g, '\n')) {
          return false
        }
      }
    } else {
      // Unchanged from the exact objective stored on the snapshot (e.g. a CAS
      // race left the pre-normalization create objective intact).
      if (String(existing.objective ?? '').trim() === obj.trim()) return false
      const normalizedNext = nextAnchor.replace(/\r\n/g, '\n').trim()
      const normalizedExisting = existing.text.replace(/\r\n/g, '\n').trim()
      const nextBrief = String(parsed.brief ?? '').trim()
      if (normalizedExisting === normalizedNext) {
        const prevBrief = typeof existing.brief === 'string'
          ? existing.brief.trim()
          : briefFor(parseObjective(existing.objective ?? ''), existing.text)
        if (nextBrief === prevBrief) return false
        const updated = {
          ...existing,
          brief: nextBrief,
          briefEdited: true,
          objective: obj,
          updatedAt: new Date().toISOString(),
        }
        if (writeSidecar('goal-iteration-anchors', goal.id, updated, sessionId)) {
          diag({ step: 'anchor-brief-edited', session: sessionId, goalId: goal.id, via: sourceOp })
          return true
        }
        return false
      }
    }
    const segments = [{ text: nextAnchor, seq: 0, turn: 0 }]
    const anchorEditedSeq = sourceOp === 'edit'
      ? latestSessionSeq(agent)
      : Number(existing?.anchorEditedSeq ?? 0)
    const snapshot = {
      ...makeAnchorSnapshot({
        goalId: goal.id,
        capture: {
          segments,
          text: nextAnchor,
          source: 'goal-objective',
          contextIncomplete: false,
          hash: anchorHash(segments),
        },
        objective: obj,
      }),
      brief: String(parsed.brief ?? '').trim(),
      ...(prevResolvedSeq > 0 ? { resolvedQuestionSeq: prevResolvedSeq } : {}),
      ...(anchorEditedSeq > 0 ? { anchorEditedSeq } : {}),
    }
    if (writeSidecar('goal-iteration-anchors', goal.id, snapshot, sessionId)) {
      diag({ step: 'anchor-user-edited', session: sessionId, goalId: goal.id, via: sourceOp })
      return true
    }
    return false
  }

  // ---- one goal mutation, one edit ------------------------------------------
  /**
   * The `goal/changed` operations after which the goal itself needs plugin
   * alignment:
   *
   * `create` — align host default maxGoalRounds (256) to configured budget and
   * capture the anchor snapshot.
   *
   * `edit` — when the user manually edits the goal (either `/goal edit` or
   * editing `【锚点】` / `【目标说明】` inside a paused goal card), update the
   * anchor snapshot so the next audit builds a matching contract instead of
   * reusing a stale blocking contract or reverting the user's edit.
   *
   * `resume` — sync any anchor edit made before restart/upgrade, raise budget
   * ceiling if parked for budget, and normalize park markers left in the
   * objective.
   */
  function onGoalChanged(agent, change) {
    if (currentConfig().enabled === false) return
    const goal = change?.goal
    if (goal === null || typeof goal !== 'object') return
    if (goal.id === undefined || !Number.isSafeInteger(goal.revision)) return
    const operation = change.operation
    if (operation === 'edit') {
      const lease = audits.get(agent)
      if (lease && goal.id === lease.goalId && !lease.mutating && goal.revision !== lease.revision
        && !hasTrackedObjective(ownObjectives, agent, String(goal.objective ?? ''))) {
        lease.edited = true
        lease.controller.abort()
      }
      syncHumanAnchorEdit(agent, goal, 'edit')
      return
    }
    if (operation !== 'create' && operation !== 'resume') return
    if (operation === 'resume') {
      syncHumanAnchorEdit(agent, goal, 'resume')
    }
    const cfg = currentConfig()
    const patch = budgetPatch(goal, cfg, operation)
    if (operation === 'create') {
      const objective = captureAnchorOnCreate(agent, goal, cfg, change)
      if (objective !== undefined && objective !== goal.objective) patch.objective = objective
    }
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
   * Park a goal that the verifier judged MET, but whose current snapshot cannot
   * prove yet. This is deliberately not an iteration: no nextFocus, no resume,
   * no new goal round. The person sees a finished target with the exact proof
   * gap, and can add evidence / confirm a visual instead of watching the same
   * audit burn another round.
   */
  function parkEvidenceGap(agent, goalId, expectedRevision, verdict, anchor, brief, acceptance, round, auditedTurn, route, label, gate, contract, triggerTurn = auditedTurn, askNote = '') {
    const problems = Array.isArray(gate?.problems) ? gate.problems : []
    const detail = problems.map(item => item.message).slice(0, 4).join('；')
    const asked = askNote === '' ? '' : `；${askNote}`
    const reason = `${label}${detail === '' ? '' : `：${detail}`}${verdict.reason === '' ? '' : `。${verdict.reason}`}${asked}`
    const isVisualReview = gate?.review === true || gate?.failureClass === 'UNREADABLE_VISUAL'
    const witnessed = new Set(gate?.confirmedCriteria ?? [])
    const parked = {
      ...verdict,
      criteria:(verdict.criteria??[]).map(item=>item.status==='met'&&!witnessed.has(item.id)?{...item,status:'unknown'}:item),
      passed: false,
      forcePark: true,
      outcome: 'UNKNOWN',
      nextFocus: '',
      nextFocusCriterion: '',
      left: [],
      leftSpecified: true,
      ledgerItems: [],
      ledgerSpecified: true,
      reason,
      auditNotice: isVisualReview
        ? `（${label}${detail === '' ? '' : `：${detail}`}${asked}；不再开新轮，查看产物并在对话中回复确认后按播放继续，或切换支持视觉的验证器）`
        : `（${label}${detail === '' ? '' : `：${detail}`}${asked}；不再开新轮，补证据或确认后按播放继续）`,
      auditFocus: '验证器认为工作已完成；先补证据或人工确认，不重新铺开工作。',
    }
    return applyVerdict(agent, goalId, expectedRevision, parked, anchor, brief, [], acceptance, round, auditedTurn, route, contract, undefined, triggerTurn)
  }

  /**
   * Write one verdict back into the live goal, CAS-checked against its id and
   * revision. `route` is the verifier that answered, written into the objective
   * next to the reason: the person reading the row can then tell a strict audit
   * from a strict *model*.
   */
  function applyVerdict(agent, goalId, expectedRevision, verdict, anchor, brief, carried, acceptance, round, auditedTurn, route, contract, progress, triggerTurn = auditedTurn) {
    const cfg = currentConfig()
    // The rewrite has to land in the gap between two rounds. Compare against
    // `triggerTurn` (the turn that initiated this audit), NOT `auditedTurn`:
    // when repairing a stranded earlier round (`auditedTurn < triggerTurn`),
    // `facts.turn === triggerTurn` is expected and must not skip the repair!
    const ownerSession=agent.session, eventsAtEntry=ownerSession.snapshotEvents()
    const beforeScope=accessFence(ownerSession,eventsAtEntry).key
    const facts = roundFacts(ownerSession,eventsAtEntry,goalId)
    if (Number(facts.turn) > Number(triggerTurn)) {
      unsee(agent?.session, `${goalId}:${auditedTurn}`)
      return `round ${round}: skipped (a newer turn already started)`
    }
    const current = ctx.goals.get(agent)
    // A skipped verdict hands the turn back: otherwise a goal that moved on
    // between the audit and its verdict stays `active + disarmed` with this
    // round marked seen, so nothing ever audits it again.
    if (current === undefined || current.id !== goalId) {
      unsee(agent?.session, `${goalId}:${auditedTurn}`)
      return 'goal changed; skipped'
    }
    if (current.revision !== expectedRevision) {
      unsee(agent?.session, `${goalId}:${auditedTurn}`)
      return `round ${round}: skipped (goal moved on to revision ${current.revision})`
    }
    // A pause/block landed after this turn closed: the person parked the goal,
    // so neither finishing it nor re-aiming it is ours to do.
    if (!mounted || !cfg.enabled || current.phase !== 'active') {
      unsee(agent?.session, `${goalId}:${auditedTurn}`)
      return `round ${round}: skipped (goal is ${current.phase})`
    }
    const ref = { id: current.id, revision: current.revision }
    const audit = { goalId, turn: auditedTurn, revision: current.revision + 1 }

    // The ledger that will be written if this verdict iterates: what the
    // verifier says is still open, or — when it forgot to restate the field
    // at all — what the goal already carried. An explicit empty `left` is a
    // resolution, not an omission: otherwise a verifier that closes every
    // carried item could never let the goal pass. Old obligations also require
    // a criterion-bound, scope-validated settlement receipt before disappearing.
    const rawCriteria = Array.isArray(verdict.criteria) ? verdict.criteria : []
    const contractCritical = Array.isArray(contract?.requirements)
      ? new Map(contract.requirements.map(item => [item.id, item.critical === true]))
      : undefined
    const criteria = contractCritical === undefined
      ? rawCriteria
      : rawCriteria.map(item => (contractCritical.has(item.id) ? { ...item, critical: contractCritical.get(item.id) } : item))
    const nextCarried = carriedAfter({ ...verdict, criteria }, carried)
    // The acceptance list the executor reads is derived from the contract, not
    // from whatever the verifier felt like restating: the verifier keeps the
    // wording of the requirements it named, and the Host fills in every one it
    // left out. Without the contract the old behaviour stands.
    const merged = contractAcceptance(contract, verdict.acceptance, criteria, progress?.regressed)
    const nextAcceptance = merged.bound
      ? merged.acceptance
      : (verdict.acceptance.length > 0 ? verdict.acceptance : acceptance)
    if (merged.bound && (merged.dropped.length > 0 || merged.filled.length > 0)) {
      diag({
        step: 'acceptance-normalized',
        goalId,
        round,
        dropped: merged.dropped.length,
        filled: merged.filled.length,
      })
    }
    const allCriticalMet = criteria.length > 0
      && !criteria.some(item => item.critical !== false && item.status !== 'met')
    // A pass with open items is still re-read as a fail. But a focus that
    // points at no unmet criterion is a perfectionist "one more polish", not a
    // next round: drop it and park instead of spending a round on it.
    const unmetIds = new Set(criteria.filter(item => item.status !== 'met').map(item => item.id))
    const criticalUnmet = criteria.filter(item => item.critical !== false && item.status !== 'met')
    const focusIds = Array.isArray(verdict.nextFocusCriteria) && verdict.nextFocusCriteria.length > 0
      ? verdict.nextFocusCriteria
      : (verdict.nextFocusCriterion !== '' ? [verdict.nextFocusCriterion] : [])
    const focusBound = focusIds.length === 0
      || (criteria.length > 0 && focusIds.some(id => unmetIds.has(id)))
    const downgraded = verdict.passed && (nextCarried.length > 0 || criticalUnmet.length > 0)
      ? {
        ...verdict,
        passed: false,
        reason: `${verdict.reason}（${nextCarried.length > 0 ? `账本仍有 ${nextCarried.length} 项未结` : `有 ${criticalUnmet.length} 条关键验收未成立`}，不允许通过）`.trim(),
      }
      : verdict
    // The closure path reaches here without having passed the contract gate, so
    // the binding is applied here as well. It is idempotent: a focus the gate
    // already bound, or already withdrew, comes back untouched.
    const bound = contract === undefined || contract === null
      ? { verdict: downgraded, withheld: false }
      : bindFocusToContract(downgraded, contract)
    const effective = bound.verdict

    if (effective.passed) {
      if (!progress?.commitReceipt) throw new Error('验收提交缺少当前范围的核验记录')
      // A pass has to leave its own reason on the goal before closing it: the
      // projection and the expanded row read the verdict from the objective,
      // and a bare `complete` would keep showing the previous round's failure
      // (or no reason at all). Write the passed verdict first, then close the
      // revision it produced.
      if (current.phase !== 'complete') {
        const passedObjective = composeObjective(
          {
            anchor,
            brief,
            carried: nextCarried,
            focus: parseObjective(current.objective).focus,
            acceptance: nextAcceptance,
            verdict: {
              kind: 'passed', audit,
              anchorHits: effective.anchorHits ?? [],
              reason: effective.reason,
              route,
            },
          },
          cfg.maxObjectiveChars,
        )
        const edited = passedObjective === current.objective
          ? current
          : editGoal(agent, current, { objective: passedObjective })
        if (!edited) throw new Error('无法写入通过判决；目标尚未完成')
        const target = edited
        if (target.id !== goalId || target.objective !== passedObjective || target.revision !== current.revision+(passedObjective===current.objective?0:1)) return 'goal changed; skipped'
        // edit publishes synchronously: an observer may replace an already-read file
        // or the current goal/session before this second Host operation.
        const seal = progress.seal(target)
        if (seal.stale) return 'goal changed; skipped'
        if (!seal.ok) {
          const reason = '最终提交前证据已改变：'+seal.problems.map(p=>p.message).slice(0,3).join('；')
          const stopped = parkGoal(agent,target,{anchor,brief,carried,focus:reason,notice:'（仅重审受影响的验收证据；按播放恢复）',
            acceptance:contractAcceptance(contract,effective.acceptance,seal.criteria).acceptance,
            verdict:{kind:'stopped',audit:{...audit,revision:target.revision+1},reason,route}})
          return `round ${round}: stopped (${stopped.outcome}) — ${reason}`
        }
        ctx.goals.complete(agent, { id: target.id, revision: target.revision })
      }
      return `round ${round}: verified complete`
    }

    // Three ways to stop: nothing left worth doing, no rounds left to do it
    // in, or rounds spent with the ledger not moving. All three must leave the
    // ledger behind before they park. A goal that stops with work outstanding
    // but no record of what is outstanding is how a project ends up
    // half-built: the next person sees a paused goal and no idea where it broke.
    let history = []
    try { history = goalHistory(agent.session.snapshotEvents(), goalId) } catch { history = [] }
    const stall = detectStall(history, nextCarried, cfg.stallRounds, {
      trail: Array.isArray(progress?.trail) ? progress.trail : [],
      current: criteria,
      artifactsChanged: progress?.artifactsChanged === true,
      ledgerShrank: Array.isArray(carried) && carried.length > 0 && nextCarried.length < carried.length,
    })
    // A round that failed to pass almost always still owes something: the ledger
    // says what. Ending the goal the moment the verifier forgets to restate a
    // focus turns "one more round of closing out" into "paused again", which the
    // person then has to resume by hand — round after round. The ledger is the
    // fallback focus, because closing it is exactly the work that is left.
    //
    // A focus the contract gate *withdrew* is a different case from a focus the
    // verifier never wrote: the verifier asked for something the user's contract
    // does not contain. One unmet critical requirement is the only thing the
    // Host may put in its place; otherwise the ledger speaks, and with nothing
    // in the ledger the goal stops. What the verdict says must match what the
    // goal then does — the reason used to claim it had stopped while the round
    // went on anyway.
    const withheld = effective.focusWithheld === true
    let effectiveFocus
    let withheldNote = ''
    if (withheld && criticalUnmet.length === 1) {
      const only = criticalUnmet[0]
      effectiveFocus = `补齐 ${only.id}：${only.statement || only.id}`
      withheldNote = `（焦点已由 Host 改绑到唯一未满足的关键要求 ${only.id}）`
    } else if (withheld && nextCarried.length > 0) {
      effectiveFocus = `逐条销账：${nextCarried.slice(0, 6).join('；')}`
      withheldNote = '（焦点已撤回，按账本兜底）'
    } else if (withheld) {
      effectiveFocus = ''
      withheldNote = `（没有可绑定的关键要求${criticalUnmet.length > 1 ? `，还有 ${criticalUnmet.length} 条未满足` : ''}，停机等人）`
    } else {
      effectiveFocus = effective.nextFocus !== '' && focusBound && !allCriticalMet
        ? effective.nextFocus
        : (nextCarried.length > 0
          ? `逐条销账：${nextCarried.slice(0, 6).join('；')}`
          : (criticalUnmet.length > 0
            ? `逐条补齐：${criticalUnmet.slice(0, 6).map(item => item.statement || item.id).join('；')}`
            : ''))
    }
    if (withheldNote !== '') {
      effective.reason = `${effective.reason}${effective.reason === '' ? '' : ' '}${withheldNote}`.trim()
      // The verdict segment is capped, so a long reason pushes this note out of
      // what the person reads on the row. The trail has to keep it.
      diag({
        step: 'focus-withheld',
        goalId,
        round,
        rebound: effectiveFocus.startsWith('补齐 ') ? effectiveFocus.slice(0, 40) : '',
        ledgerFallback: effectiveFocus.startsWith('逐条销账：'),
        stopped: effectiveFocus === '',
      })
    }
    // A contract question or a criterion dispute is explicitly a stop, even
    // when its preserved ledger could otherwise supply a fallback focus.
    // Planning only: no change to contract acceptance, authority, pause decisions,
    // or the final completion gate. Unknown/non-comparable observations are a no-op.
    let controlledStall=stall.stalled
    let handoffReason=''
    if(progress?.plan && effective.forcePark!==true && effectiveFocus && round<roundCap(current,cfg)) {
      const ids=focusIds.length?focusIds:criticalUnmet.map(c=>c.id)
      const handoff=progress.plan(ids,stall.stalled,roundCap(current,cfg)-round)
      if(handoff) {
        if(handoff.decision==='continue')controlledStall=false
        if(handoff.decision==='park'){controlledStall=true;handoffReason=handoff.reason||'同一证据缺口连续未推进。'}
        if(handoff.focusHint) effectiveFocus+='\n'+handoff.focusHint
      }
    }
    const stopped = effective.forcePark === true
      ? 'no next focus'
      : (effectiveFocus === ''
        ? 'no next focus'
        : (round >= roundCap(current, cfg)
          ? 'budget reached'
          : (controlledStall ? 'stalled' : '')))
    if (stopped !== '') {
      const notice = typeof effective.auditNotice === 'string' && effective.auditNotice !== ''
        ? effective.auditNotice
        : (stopped === 'stalled'
          ? (handoffReason ? `${PARK.stalled}${handoffReason}）` : stall.kind === 'criteria'
            ? `${PARK.stalled}连续 ${cfg.stallRounds} 轮没有任何一条要求从 unmet 变成 met，需人决定方向）`
            : `${PARK.stalled}账本已连续 ${cfg.stallRounds} 轮无变化，前几轮的焦点一项都没推进，需人决定方向）`)
          : stopped === 'budget reached'
            ? `${PARK.budget}已用满 ${roundCap(current, cfg)} 轮，停在这里等人接手）`
            : (withheld ? `${PARK.withheld}，账本也没有可兜底的活，等人定方向）` : ''))
      const focus = typeof effective.auditFocus === 'string' && effective.auditFocus !== ''
        ? effective.auditFocus
        : (stopped === 'no next focus'
          ? `${PARK.stopped}上面这些就是要接着做的）`
          : effectiveFocus)
      // The park itself, plus the room to press play again (see parkPatch),
      // and the pause — all through the one parking exit.
      const parked = parkGoal(agent, current, {
        anchor,
        brief,
        carried: nextCarried,
        focus,
        acceptance: nextAcceptance,
        notice,
        // The anchor clauses the verdict checked ride along: the park says
        // what was being aimed at when it stopped.
        verdict: { kind: 'stopped', audit, anchorHits: effective.anchorHits ?? [], reason: effective.reason, route },
        cap: cfg.maxObjectiveChars,
      })
      if (String(parked.outcome).startsWith('failed')) {
        warn(`could not park after stopping: ${parked.outcome}`)
      }
      return `round ${round}: stopped (${stopped}), ${nextCarried.length} open — ${effective.reason}`
    }

    // The executor never sees the verifier's budget notes, so the budget has
    // to travel inside the objective: the host re-reads it at every round.
    const nextRound = round + 1
    const cap = roundCap(current, cfg)
    const remaining = Math.max(0, cap - round)
    const budgetNote = remaining <= 1
      ? `（预算：下一轮是最后一轮（第 ${nextRound} / ${cap} 轮），本轮请收口，缺口如实写进自述）`
      : remaining === 2
        ? `（预算：还剩 ${remaining} 轮（下一轮是第 ${nextRound} / ${cap} 轮），请开始收口，不要再铺新的面）`
        : ''
    // A contract with more open critical requirements than rounds left cannot
    // be closed one at a time. Saying so while there is still room to merge work
    // is the difference between a goal that lands and one that runs out of
    // budget with every requirement half done.
    const gapNote = criticalUnmet.length > 0 && criticalUnmet.length > remaining
      ? `（合同还有 ${criticalUnmet.length} 条关键要求未满足，${remaining <= 0 ? '本轮是最后一轮' : `本轮之后只剩 ${remaining} 轮`}：能一起做的合并做，别一条一轮）`
      : ''
    const notice = [budgetNote, gapNote].filter(item => item !== '').join('\n')
    const objective = composeObjective(
      {
        anchor,
        brief,
        carried: nextCarried,
        focus: effectiveFocus,
        acceptance: nextAcceptance,
        notice,
        // The verdict rides in the objective, so the next round's executor and
        // the person both read why the goal was re-aimed — ≤480 characters of
        // reason, no ledger, no focus. The anchor clauses it was checked
        // against are the one line that tells whether the round was still on
        // the user's path.
        verdict: { kind: 'failed', audit, anchorHits: effective.anchorHits ?? [], reason: effective.reason, route },
      },
      cfg.maxObjectiveChars,
    )

    if (objective !== current.objective) {
      rememberOwnObjective(agent, objective)
      ctx.goals.edit(agent, ref, { objective })
    }
    const latest = ctx.goals.get(agent)
    if (!latest || latest.id!==goalId || latest.phase!=='active' || latest.objective!==objective
      || latest.revision!==current.revision+(objective!==current.objective?1:0) || !currentAudit(agent,ownerSession,goalId,latest.revision,triggerTurn))
      return 'goal changed; skipped'
    if (accessFence(ownerSession,ownerSession.snapshotEvents()).key!==beforeScope) {
      const result=parkGoal(agent,latest,{anchor,brief,carried:nextCarried,acceptance:nextAcceptance,
        focus:'重新核对当前授权范围，不重做可能已产生外部效果的步骤。',notice:'（授权范围已变，未自动派发下一轮）',
        verdict:{kind:'stopped',audit:{...audit,revision:latest.revision+1},reason:'原范围的推进指引已作废。',route}})
      return `round ${round}: stopped (${result.outcome})`
    }
    if (latest.activation === 'disarmed') ctx.goals.resume(agent, { id: latest.id, revision: latest.revision })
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
    // Durable edits, including budget adjustment and parking, must wait for the
    // session/event publisher to unwind. Only claim the driver synchronously.
    const events = session.snapshotEvents()
    const facts = roundFacts(session, events, goal.id)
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
        // A round that can never be audited must not leave the goal reading
        // "in progress" for the rest of the session: park it where the person
        // can see the interrupted round and press play to re-run it.
        if (goal.activation === 'armed') ctx.goals.disarm(agent)
        queueMicrotask(() => {
          if (currentAudit(agent, session, goal.id, goal.revision, turn))
            parkBrokenRound(agent, goal, 'repair', `turn ${auditedTurn} ended with ${repairedReason}`)
        })
        return
      }
    }
    const goalId = goal.id
    let expectedRevision = goal.revision
    const round = goalRound?.round ?? 0
    const current = parseObjective(goal.objective)
    const anchorInfo = resolveAnchor(events, goalId, current, session.id)
    const anchor = anchorInfo.text
    let brief = briefFor(current, anchor)
    const carried = current.carried
    const acceptance = current.acceptance
    if (anchor === '') {
      trace({ step: 'skip', turn, why: 'empty-anchor' })
      return
    }
    // The anchor is paid for on every round and in every verifier input.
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
    trace({ step: 'verify-start', turn, auditedTurn, round, goalId, revision: expectedRevision, anchorSource: anchorInfo.source })

    const lease = { controller: new AbortController(), session, goalId, revision: expectedRevision, turn, edited: false, mutating: false }
    audits.get(agent)?.controller.abort()
    audits.set(agent, lease)
    const run = async (hostSignal) => {
      const maintenanceSignal = linkSignal(lease.controller.signal, hostSignal)
      const access=accessFence(session,session.snapshotEvents())
      const assertFresh = () => {
        if (audits.get(agent) !== lease || maintenanceSignal.aborted || !currentAudit(agent, session, goalId, expectedRevision, turn)) throw stale()
        const live=currentConfig()
        if(live.provider!==cfg.provider || live.model!==cfg.model || live.artifactTools!==cfg.artifactTools || live.artifactCheck!==cfg.artifactCheck || live.askUser!==cfg.askUser || access.key!==accessFence(session,session.snapshotEvents()).key)throw Object.assign(new Error('权限、模型或工作区已改变；按新范围重新核验，不复用旧观察'),{code:'AUDIT_ACCESS_CHANGED'})
      }
      checkedSignals.set(maintenanceSignal, assertFresh)
      let usedRoute = ''
      let effectiveAnchor = anchor
      try {
        await Promise.resolve() // a mock/legacy maintenance callback may run inside session.append
        assertFresh()
        const budget = budgetPatch(goal, cfg, 'audit')
        if (budget.maxGoalRounds !== undefined) {
          lease.mutating = true
          let fresh
          try { fresh = editGoal(agent, goal, budget) } finally { lease.mutating = false }
          if (!fresh) throw new Error('无法对齐目标轮次预算')
          goal = fresh
          expectedRevision = lease.revision = fresh.revision
        }
        if (anchor.length > cfg.maxObjectiveChars) {
          warn(parkObjectiveOverBudget(agent, goal, anchor.length, cfg.maxObjectiveChars))
          unsee(session, `${goalId}:${auditedTurn}`)
          return
        }
        if (maintenanceSignal?.aborted) {
          unsee(session, `${goalId}:${auditedTurn}`)
          trace({ step: 'verify-aborted', turn, round })
          return
        }
        // Let the round's own writes become durable first: a verdict has to be
        // about what the turn actually left behind, not a half-flushed log.
        try {
          await ctx.sessions.flush(session)
        } catch (error) {
          warn(`checkpoint before verifying turn ${turn} failed: ${error?.message ?? error}`)
        }
        assertFresh()
        const settled = session.snapshotEvents()
        // If this goal was parked on a contract ambiguity or criterion dispute
        // and the user answered in chat before resuming, fold those answers
        // into the anchor snapshot (producing a new hash) so the contract
        // regenerates cleanly instead of deadlocking on the old blocking sidecar.
        let activeSnapshot = anchorInfo.snapshot
        let effectiveAnchorSignature = activeSnapshot?.anchorHash ?? anchorHash([{ text: anchor }])
        let clarifications = []
        // One question session per round, shared by the verifier's own
        // ask_user_question calls and every Host-detected doubt below. The
        // round's question budget means the same thing on both paths.
        const askService = getUserQuestions()
        const askAllowed = cfg.askUser === true && cfg.askUserMax > 0 && agent !== undefined
          && typeof askService?.ask === 'function'
          // Subagent-origin sessions cannot answer: the Host rejects
          // delegated callers with DELEGATED_CALLER.
          && String(agent?.session?.header?.origin ?? '') !== 'subagent'
        // The attempt loop clears/arms the route deadline around a question.
        const askHooks = { onStart: undefined, onEnd: undefined }
        const askSession = createAskSession({
          ask: askAllowed
            ? ({ questions, agent: askAgent, signal, timeoutMs }) => askService.ask({ questions, agent: askAgent, signal, timeoutMs })
            : undefined,
          agent,
          askMax: cfg.askUserMax,
          askTimeoutMs: cfg.askUserTimeoutMs,
          round,
          trace,
          onAskStart: () => { if (typeof askHooks.onStart === 'function') askHooks.onStart() },
          onAskEnd: () => { if (typeof askHooks.onEnd === 'function') askHooks.onEnd() },
        })
        /** A Host-initiated question, asked outside any verifier model attempt. */
        const askWithDeadline = async ({ id, header, question, options }) => {
          assertFresh()
          if (askSession.available !== true) return { status: 'unavailable', reason: '宿主未提供官方问答框' }
          // The ask session owns the deadline: the Host rejects with ASK_TIMED_OUT,
          // and the session's own backstop turns an abort into a `timeout` outcome.
          // A second timer here would abort the parent signal first, and a person
          // who simply did not answer would be thrown out as a broken verifier.
          const answer=await askSession.askForDoubt({ id, header, question, options, signal: maintenanceSignal })
          assertFresh()
          return answer
        }
        // Ask about exact versions. A human decision cannot manufacture a missing
        // file, replace a failed check, or stand in for an unmet requirement.
        const approvedGaps = []
        const directResponseCriterionIds=new Set()
        const askEvidenceGap = async (verdict, gapGate, gapLabel) => {
          assertFresh()
          const problems = gapGate?.problems ?? []
          const humanCodes = new Set(['ARTIFACT_UNREADABLE_VISUAL','REF_UNREADABLE_VISUAL','REF_NOT_FRESH','ARTIFACT_NO_READBACK','WRITE_NO_READBACK','REFS_MISSING','REF_NOT_RELEVANT','VERIFIER_NOT_READ','ARTIFACT_UNCHECKED','ARTIFACT_RECEIPT_MISSING','VISUAL_COVERAGE_MISSING'])
          const affected = new Set(problems.map(p => p.artifactId).filter(Boolean))
          const targets = audit.manifest.filter(i => i.hash && (affected.has(i.id) || (!affected.size && i.relevant)))
          const recovery = evidenceRecovery(verdict,problems)
          if (recovery) return { recovered:true, verdict:recovery }
          // Resolve ambiguous legacy proof methods without feeding executor claims into the classifier.
          if(problems.length && problems.every(p=>p.code==='CRITERION_MODE_CLARIFICATION')) {
            const ids=[...new Set(problems.map(p=>p.criterionId).filter(Boolean))]
            const rs=contract.requirements.filter(r=>ids.includes(r.id))
            const key=JSON.stringify([goalId,anchorSignature,contract.revision,rs.map(r=>[r.id,r.quote,r.statement,r.evidenceNeeded])])
            let modes=channelByAgent.get(agent)
            if(modes?.key!==key) {
              modes={key,items:new Map()}
              try {
                const prompt='只标记冻结条目的证据渠道，不做完成判决。只有用户要求交付的就是聊天里这份可阅读文本，才能选 response；凡需操作、制作文件、验证真实状态或实际执行必须 external。无法确定选 unknown。按下列 id 返回 {"modes":[{"id":"…","method":"response|external|unknown","quote":"逐字引用支持该渠道的用户原话"}]}。执行者的自述不是证据。\n用户原话：'+effectiveAnchor+'\n冻结条目：'+JSON.stringify(rs.map(r=>({id:r.id,quote:r.quote,statement:r.statement})))
                const ctrl=new AbortController(), t=setTimeout(()=>ctrl.abort(),Math.min(cfg.verifierTimeoutMs||60000,45000))
                try {
                  const parsed=extractJson((await callVerifier(ctx,used,{...cfg,system:'只用用户的原始要求区分实际交付物与关于交付的描述。请只输出 JSON。',verifierMaxTokens:900},prompt,linkSignal(ctrl.signal,maintenanceSignal),undefined,session.id,{assertScope:assertFresh})).text)
                  for(const m of Array.isArray(parsed?.modes)?parsed.modes:[]) if(ids.includes(m?.id)&&['response','external'].includes(m.method)&&typeof m.quote==='string'&&m.quote.trim()&&effectiveAnchor.includes(m.quote)) modes.items.set(m.id,m.method)
                } finally { clearTimeout(t) }
              } catch { /* no valid scope: never grant response fallback */ }
              assertFresh()
              channelByAgent.set(agent,modes)
            }
            for (const req of rs) {
              let mode=modes.items.get(req.id)
              if(!mode) {
                const q='scope-'+req.id
                const ask=await askWithDeadline({id:q,header:'确认交付范围',question:`「${req.statement}」是验收对话里实际给出的内容，还是需要验证外部操作的结果？`,
                  options:[{label:'验收答复内容本身'},{label:'需要实际操作结果'}]})
                assertFresh()
                const a=ask.status==='answered'&&ask.answers?.find(a=>a.id===q&&!a.custom&&a.selected?.length===1)
                mode=a?.selected?.[0]==='验收答复内容本身'?'response':a?.selected?.[0]==='需要实际操作结果'?'external':undefined
                if(!mode)return {accepted:false,note:'交付范围未确认；未将执行方自述当成实际操作结果'}
                modes.items.set(req.id,mode)
              }
              if(mode==='external') {
                const p={code:'EXTERNAL_RESULT_REQUIRED',repair:'executor-evidence',criterionId:req.id,message:'提交本项实际操作的可核对结果或回执；不要把口头说明当作操作，不为验收新建无关文件。'}
                const recovery=evidenceRecovery(verdict,[p])
                return recovery?{recovered:true,verdict:recovery}:{accepted:false,note:p.message}
              }
              directResponseCriterionIds.add(req.id)
            }
            const {gate:_gate,...confirmed}=verdict
            const token='response:'+report?.event?.seq
            return {accepted:true,verdict:{...confirmed,passed:true,criteria:confirmed.criteria.map(c=>ids.includes(c.id)?{...c,evidenceRefs:[...new Set([...(c.evidenceRefs??[]),token])]}:c)}}
          }
          if (problems.length && problems.every(p=>p.code==='CRITERION_HUMAN_MISSING')) {
            const ids=[...new Set(problems.map(p=>p.criterionId).filter(Boolean))]
            const criteria=verdict.criteria.map(c=>({...c}))
            for(const id of ids) {
              const req=contract.requirements.find(r=>r.id===id)
              if(!req || req.evidencePolicy?.kind!=='human')return {accepted:false,note:'确认范围与当前合同不符'}
              const qid='accept-'+id
              const ask=await askWithDeadline({id:qid,header:'确认本项验收',question:`是否接受这一项为已达成？\n${id}：${req.statement}\n用户原话：${req.quote}`,
                options:[{label:'接受当前产物，完成目标',description:'仅确认此项，其他要求仍须分别验收'},{label:'不接受，我补充证据',description:'不得据此标记完成'}]})
              assertFresh()
              if(ask.status!=='answered'||!answersAccept(ask.answers,{questionId:qid}))return {accepted:false,note:'该条要求未获明确确认'}
              const witness='human:'+id
              available.add(witness)
              const c=criteria.find(x=>x.id===id)
              if(c)c.evidenceRefs=[...new Set([...(c.evidenceRefs??[]),witness])]
            }
            const {gate:_gate,...confirmed}=verdict
            return {accepted:ids.length>0,verdict:{...confirmed,passed:true,criteria,reason:verdict.reason+'（用户已逐项确认）'}}
          }
          if(!gapGate.review && !problems.some(p=>p.repair==='human-review')) {
            return {accepted:false,note:'可用工具未取得充分证据；不要求人工替验证器签字'}
          }
          if (!targets.length || problems.some(p => !humanCodes.has(p.code)))
            return { accepted:false, note:'此缺口不能通过签字代替实际证据' }
          const staged = []
          for (const item of targets) {
            const reqs = visualReqs().filter(r=>r.artifactId===item.id)
            const critical = contract.requirements.filter(r=>r.critical!==false).map(r=>r.id)
            const ids = reqs.length ? [...new Set(reqs.map(r=>r.criterionId))] : critical
            const location = reqs.map(r=>[r.artifact, r.pages==='all'?'所有页':Array.isArray(r.pages)?'第 '+r.pages.join('、')+' 页':'',r.sheet,r.range].filter(Boolean).join(' ')).join('；')
            const ask = await askWithDeadline({
              id: 'evidence-gap', header:'确认产物证据',
              question: questionFromEvidenceGap(gapGate,gapLabel) + `\n仅此项：${item.path}（版本 ${item.hash}；验收项 ${ids.join('、')}${location ? '；'+location : ''}）。`,
              options:[{label:'接受当前产物，完成目标',description:'只确认上面列出的版本和验收范围'},{label:'不接受，我补充证据',description:'保留目标和待补事项'}],
            })
            assertFresh()
            if (ask.status !== 'answered' || !answersAccept(ask.answers, {questionId:'evidence-gap'}))
              return {accepted:false, note:ask.status==='answered'?'未确认接受当前产物：'+answersSummary(ask.answers):askOutcomePhrase(ask,{timeoutMs:cfg.askUserTimeoutMs})}
            const scope = evidenceScope()
            const base = {sessionId:scope.sessionId,goalId,revision:scope.revision,contractRevision:scope.contractRevision,anchorHash:scope.anchorHash,id:item.id,hash:item.hash,criterionIds:ids}
            if (reqs.length) staged.push(...reqs.map(r=>({...base,criterionIds:[r.criterionId],pages:r.pages,sheet:r.sheet,range:r.range})))
            else staged.push(base)
          }
          approvedGaps.push(...staged)
          const {gate:_gate,...rest}=verdict
          return {accepted:true,verdict:{...rest,passed:true,reason:`${verdict.reason}（用户已确认接受当前产物：${targets.map(i=>i.id+'@'+i.hash).join('、')}）`}}
        }

        const parkedQ = findPendingQuestionSeq(settled, goalId)
        const resolvedSeq = Number(activeSnapshot?.resolvedQuestionSeq ?? 0)
        const editedSeq = Number(activeSnapshot?.anchorEditedSeq ?? 0)
        if (parkedQ !== undefined && parkedQ.seq > resolvedSeq) {
          const existingSeqs = new Set(
            (Array.isArray(activeSnapshot?.segments) ? activeSnapshot.segments : [])
              .map(seg => Number(seg?.seq))
              .filter(n => Number.isFinite(n) && n > 0),
          )
          clarifications = findHumanMessagesAfter(settled, Math.max(parkedQ.seq, editedSeq))
            .filter(item => !existingSeqs.has(Number(item.seq)))
            // "继续"/"好的"/"？" is chat noise, not a clarification: folding it
            // into the anchor changed the anchorHash and rebuilt the contract
            // over nothing the person actually said.
            .filter(item => !isBareAck(item.text))
          if (clarifications.length > 0) {
            const extra = clarifications.map(item => item.text).join('\n\n')
            const baseText = activeSnapshot?.text ?? anchor
            const mergedText = `${baseText}\n\n【用户补充确认】\n${extra}`
            const mergedSegments = [
              ...(Array.isArray(activeSnapshot?.segments) ? activeSnapshot.segments : [{ text: baseText, seq: 0, turn: 0 }]),
              ...clarifications,
            ]
            const mergedHash = anchorHash(mergedSegments)
            const refreshed = {
              ...makeAnchorSnapshot({
                goalId,
                capture: {
                  segments: mergedSegments,
                  text: mergedText,
                  source: 'user-message-thread',
                  contextIncomplete: false,
                  hash: mergedHash,
                },
                objective: goal.objective,
              }),
              brief: typeof activeSnapshot?.brief === 'string' ? activeSnapshot.brief : brief,
              ...(editedSeq > 0 ? { anchorEditedSeq: editedSeq } : {}),
              resolvedQuestionSeq: parkedQ.seq,
            }
            if (writeSidecar('goal-iteration-anchors', goalId, refreshed, session.id)) {
              activeSnapshot = refreshed
              effectiveAnchor = mergedText
              effectiveAnchorSignature = mergedHash
              trace({ step: 'anchor-clarified', turn, round, kind: parkedQ.kind, count: clarifications.length })
            } else {
              throw storageFailure('用户补充确认')
            }
          }
        }
        // What is on disk *now*: writes this round, read-backs, hashes, and
        // the previous manifest reconciled against them. Also pull native
        // `workspaceChanges` when the Host provides it.
        const workspace = resolveSessionWorkspace(settled, session)
        assertFresh()
        const wsDiff = await collectWorkspaceDiff(session, settled, auditedTurn, maintenanceSignal)
        assertFresh()
        let audit = { manifest: [], writes: [], checks: [] }
        let auditError = ''
        let artifactsChanged = wsDiff.files.length > 0
        if (cfg.artifactCheck) {
          try {
            const previous = loadManifest(session.id, goalId)
            const prevHashByPath = new Map(previous.map(item => [item.path, item.hash]))
            const roundNo = round === 0 ? 1 : round
            audit = scanArtifacts({
              events: settled,
              turn: auditedTurn,
              root: workspace,
              previous,
              anchor: effectiveAnchor,
              carried,
              focus: current.focus,
              round: roundNo,
              workspaceChangedFiles: wsDiff.files,
              opts: {
                maxArtifacts: cfg.maxArtifacts,
                writeTools: cfg.writeTools,
                readTools: cfg.readTools,
                shellTools: cfg.shellTools,
                forceRefresh: roundNo >= roundCap(goal, cfg) - 1,
              },
            })
            if (audit.writes.length > 0 || audit.manifest.some(item => prevHashByPath.get(item.path) !== item.hash)) {
              artifactsChanged = true
            }
            saveManifest(session.id, audit.manifest, goalId)
            trace({
              step: 'artifact-scan',
              turn,
              round,
              root: workspace,
              writes: audit.writes.length,
              artifacts: audit.manifest.length,
              stale: audit.manifest.filter(item => item.status === 'stale').length,
              missing: audit.manifest.filter(item => item.status === 'missing').length,
              unreadable: audit.manifest.filter(item => item.status === 'unreadable').length,
            })
          } catch (error) {
            auditError = redactModelText(String(error?.message ?? error))
            trace({ step: 'artifact-scan-failed', turn, round, reason: auditError.slice(0, 200) })
            warn(`artifact scan failed on round ${round}: ${auditError}`)
          }
        }
        // The closing self-report is shown on its own and left out of the
        // evidence, which used to carry it a second time.
        const report = lastAssistantMessage(settled, auditedTurn)

        // The configured model is a preference, not a single point of failure.
        // If it cannot answer, the audit falls back to whatever model this
        // conversation is already running on, so a stale route in the settings
        // page degrades the verifier instead of stopping the goal.
        const key = `${cfg.provider}|${cfg.model}`
        const attempts = []
        const configured = cfg.provider !== '' && cfg.model !== ''
        if (configured && !routeBroken(key)) {
          const own = canonicalProvider(ctx, { provider: cfg.provider, model: cfg.model })
          // Tag the configured attempt: only a failure of *this* route may
          // refresh `brokenRoutes[key]`. Index 0 is not the configured route
          // when the configured route is already broken and the conversation's
          // own model took its place.
          if (own !== undefined) attempts.push({ ...own, configuredRoute: true })
        }
        const sessionRoute = canonicalProvider(ctx, sessionRouteOf(defaultModel, settled))
        if (sessionRoute !== undefined
          && !attempts.some((item) => item.provider === sessionRoute.provider && item.model === sessionRoute.model)) {
          attempts.push(sessionRoute)
        }
        if (attempts.length === 0) throw new Error('no verifier model route available')

        // The contract is built before this round's evidence is handed over.
        // A contract written after the evidence is a rationalisation of what
        // happened, not a reading of what the person asked for.
        const anchorSignature = effectiveAnchorSignature
        let contract = await ensureContract({
          goalId,
          anchor: effectiveAnchor,
          brief,
          hash: anchorSignature,
          routes: attempts,
          cfg,
          sessionId: session.id,
          parentSignal: maintenanceSignal,
          briefEdited: activeSnapshot?.briefEdited === true,
        })
        const resolved = await resolveContractQuestions({
          goalId,
          contract,
          anchor: effectiveAnchor,
          brief,
          hash: anchorSignature,
          routes: attempts,
          cfg,
          sessionId: session.id,
          signal: maintenanceSignal,
          askSession,
          onClarified: ({ contract: clarifiedContract, brief: clarifiedBrief }) => {
            contract = clarifiedContract
            brief = clarifiedBrief
          },
        })
        assertFresh()
        contract = resolved.contract
        if(cfg.artifactCheck && workspace) registerContractArtifacts({contract,manifest:audit.manifest,root:workspace,anchor:effectiveAnchor})
        brief = resolved.brief
        const blocking = (contract.ambiguities ?? []).filter(item => item.blocking === true)
        if (blocking.length > 0) {
          const askNote = resolved.askNote || '目标合同仍存在必须向你确认的歧义'
          const parked = parkContractAmbiguity(agent, goalId, expectedRevision, contract, effectiveAnchor, brief, carried, acceptance, round, auditedTurn, turn, askNote)
          trace({ step: 'contract-parked', turn, round, questions: blocking.length, ask: resolved.asked?.status ?? 'none', outcome: parked })
          warn(parked)
          return
        }
        // Once the contract is unblocked, mark any earlier pending question as
        // resolved and clear `briefEdited` so later ordinary chat messages never
        // get mis-appended to the anchor or invalidate the frozen contract.
        if (activeSnapshot !== undefined) {
          const curResolved = Number(activeSnapshot.resolvedQuestionSeq ?? 0)
          const shouldMarkResolved = parkedQ !== undefined && parkedQ.seq > curResolved
          const shouldClearBriefEdited = activeSnapshot.briefEdited === true
          if (shouldMarkResolved || shouldClearBriefEdited) {
            const nextSnap = {
              ...activeSnapshot,
              ...(shouldMarkResolved ? { resolvedQuestionSeq: parkedQ.seq } : {}),
              ...(shouldClearBriefEdited ? { briefEdited: false } : {}),
            }
            if (writeSidecar('goal-iteration-anchors', goalId, nextSnap, session.id)) {
              activeSnapshot = nextSnap
            } else throw storageFailure('已确认问题状态')
          }
        }
        // What the previous verdicts concluded about each requirement. Without
        // it the verifier re-judges everything from scratch every round and has
        // no way to notice that a requirement it called met last round no longer
        // holds — the file is still there and still hashes the same way.
        const roundState = normalizeRoundState(
          readSidecar('goal-iteration-rounds', goalId, session.id),
          goalId,
          anchorSignature,
        )
        const criteriaTrail = roundState.rounds.map(item => item.criteria)
        const priorCriteria = criteriaTrail.length > 0 ? criteriaTrail[criteriaTrail.length - 1] : []
        const roundEvidence = collectRoundEvidence(settled, auditedTurn, cfg.maxEvidenceChars, report?.event?.seq, {
          readTools: cfg.readTools,
          shellTools: cfg.shellTools,
        })
        const currentTodos = latestTodos(settled)
        const currentRemoved = removedTodos(settled, auditedTurn)
        const currentHistory = goalHistory(settled, goalId)
        // If an earlier audit parked on UNREADABLE_VISUAL and the person
        // confirmed in chat afterwards without modifying those visual files,
        // waive the visual-unreadable gate for the exact confirmed file hashes
        // and surface the person's confirmation in `clarifications`.
        // A parked review is a request, not a pre-approval. Bind a reply to the
        // same contract and file version. Multiple files require naming one.
        const visualPathKey = p => process.platform === 'win32' ? String(p).toLowerCase() : String(p)
        const humanConfirmedVisualIds = new Set()
        const pendingVisual = activeSnapshot?.pendingVisualReview
        const evidenceScope = () => ({sessionId:session.id,root:workspace,goalId,revision:expectedRevision,
          contractRevision:contract.revision,anchorHash:anchorSignature,turn:auditedTurn,accessKey:access.key})
        const visualReqs = () => visualRequirementsFor(contract,audit.manifest,workspace)
        if (pendingVisual?.goalId===goalId && pendingVisual.anchorHash===anchorSignature
          && pendingVisual.contractRevision===contract.revision && Array.isArray(pendingVisual.items)) {
          const replies=findHumanMessagesAfter(settled,Number(pendingVisual.seq)).filter(msg=>confirmsVisualReview(msg.text))
          for(const rec of pendingVisual.items) {
            const item=audit.manifest.find(i=>i.id===rec.id && i.hash===rec.hash && visualPathKey(i.path)===visualPathKey(rec.path))
            const name=String(rec.path).split(/[\\/]/).pop()
            const reply=replies.find(m=>pendingVisual.items.length===1 || (name && m.text.includes(name)))
            if(!item || !reply) continue
            approvedGaps.push({...rec,...evidenceScope()})
            humanConfirmedVisualIds.add(item.id)
            if(!clarifications.some(m=>m.seq===reply.seq))clarifications.push(reply)
          }
        }
        const recordPendingVisualReview = (gate,outcome) => {
          if (/skipped|failed:/.test(String(outcome)) || !(gate?.review || gate?.failureClass==='UNREADABLE_VISUAL')) return
          const ids=new Set(gate.problems?.map(p=>p.artifactId).filter(Boolean))
          const items=[]
          for(const i of audit.manifest.filter(i=>i.hash && (ids.has(i.id)||(!ids.size && i.relevant)) && (i.kind==='image'||officeRenderExtension(i.path)))) {
            const reqs=visualReqs().filter(r=>r.artifactId===i.id)
            const base={id:i.id,path:i.path,hash:i.hash}
            if(reqs.length)items.push(...reqs.map(r=>({...base,criterionIds:[r.criterionId],pages:r.pages,sheet:r.sheet,range:r.range})))
            else items.push({...base,criterionIds:contract.requirements.filter(r=>r.critical!==false).map(r=>r.id)})
          }
          if(items.length && activeSnapshot) {
            const next={...activeSnapshot,pendingVisualReview:{goalId,anchorHash:anchorSignature,contractRevision:contract.revision,seq:latestSessionSeq(agent),items}}
            if(writeSidecar('goal-iteration-anchors',goalId,next,session.id))activeSnapshot=next
          }
        }
        const channelKey=JSON.stringify([goalId,anchorSignature,contract.revision,workspace,contract.requirements.map(r=>[r.id,r.quote,r.statement,r.evidenceNeeded,r.evidencePolicy])])
        const available = new Set(audit.checks.filter(c=>c.ok===true && c.outputHash && Number.isFinite(c.seq)).map(c=>`check:${c.seq}:${c.outputHash}`))
        if (report?.event?.seq!==undefined && report.text?.trim()) available.add('response:'+report.event.seq)
        let inTurn=false
        for(const evt of settled) {
          if(evt.type==='turn/start') inTurn=Number(evt.data?.turn)===Number(auditedTurn)
          if(evt.type==='turn/end') inTurn=false
          if(!inTurn || evt.type!=='tool/result')continue
          const m=evt.data?.message
          if(m?.isError!==false || !Array.isArray(m.content) || !m.content.length || (m.exitCode!==undefined && m.exitCode!==0))continue
          if(m.content.some(c=>c?.type==='json' && (c.value?.success===true || c.value?.ok===true))) available.add('host:'+evt.seq)
        }
        const receiptKeys = receipts => {
          const keys = new Set(available)
          for(const r of receipts?.values?.() ?? []) if(r.hash && (r.bodyRead || r.visual)) keys.add(`artifact:${r.id}:${r.hash}`)
          return keys
        }
        const makeInput = (visionCapable, officeRenderCapable, manifest = audit.manifest, toolsReadable=false, previousObservations) => buildVerifierInput({
          anchor: effectiveAnchor,
          brief,
          contract,
          carried,
          selfReport: report?.text ?? '',
          focus: current.focus,
          acceptance,
          todos: currentTodos,
          removed: currentRemoved,
          history: currentHistory,
          round: round === 0 ? 1 : round,
          // The goal's own ceiling, not the configured default: a goal created
          // with 256 rounds must not be told its budget ran out at round 8.
          maxRounds: roundCap(goal, cfg),
          evidence: roundEvidence,
          artifacts: artifactSection(manifest, {
            maxChars: cfg.maxArtifactTotalChars,
            includeExcerpts: !toolsReadable,
            maxArtifacts: cfg.maxArtifacts,
            visionCapable,
            officeRenderCapable,
          }),
          checks: audit.checks,
          priorCriteria,
          criteriaTrail,
          workspaceDiff: wsDiff.diffText,
          evidenceReceipts: receiptKeys(previousObservations),
          clarifications,
        })
        let input = '' // built lazily for the actual route; do not extract the same files twice

        let text = null
        let failure = null
        let used = null
        let usedVisionCapable = false
        let usedOfficeRenderCapable = false
        let usedMaxTokens = cfg.verifierMaxTokens
        let usedToolsDegraded = false
        let toolkit
        const readsByRoute = new Map()
        const routeReadsOf = (route) => {
          const rKey = `${route.provider}|${route.model}`
          let state = readsByRoute.get(rKey)
          if (state === undefined) {
            state = {
              receipts: new Map(), readIds: new Set(),
              visualReadIds: new Set(),
              renderFailedIds: new Set(),
              manifest: audit.manifest.map(item => ({ ...item })),
            }
            readsByRoute.set(rKey, state)
          }
          return state
        }
        // An unusable reply is not the same failure as an unreachable route. The
        // model answered — it just wrote something JSON cannot carry, or a
        // verdict that quotes no clause of the anchor — so the cheapest recovery
        // is to ask the same route once more before giving up, and giving up
        // means parking the goal, which the person reads as the goal stopping
        // for no reason at all.
        let lastAttemptKey = ''
        let retried = false
        let budgetRetry = false
        // What the re-ask has to fix, appended to the same input. Cleared once
        // consumed so an earlier resolved warning never leaks into a later retry.
        let retryNote = ''
        let readRetried = false
        let readRetryNote = ''
        let contractRepaired = false
        let contractRetried = false
        let disputeRetried = false
        // One ask per disputed requirement and one doubt ask per round, with
        // what the person answered, so a repeated doubt parks instead of re-asking.
        const disputeAsked = new Map()
        let doubtAsked = false
        let doubtAnswer = ''
        let doubtText = ''
        let verdictAskNote = ''
        let contractVerdict
        for (let index = 0; index < attempts.length; index += 1) {
          if (maintenanceSignal?.aborted) throw new Error('verification aborted')
          const attempt = attempts[index]
          const curAttemptKey = `${attempt.provider}|${attempt.model}`
          if (curAttemptKey !== lastAttemptKey) {
            lastAttemptKey = curAttemptKey
            retried = false
            budgetRetry = false
            retryNote = ''
            readRetried = false
            readRetryNote = ''
            contractRetried = false
            disputeRetried = false
          }
          const callCfg = budgetRetry
            ? { ...cfg, verifierMaxTokens: Math.max(cfg.verifierMaxTokens, 8192) }
            : cfg
          budgetRetry = false
          // Each route gets its own full window. A fallback that inherits the
          // time the broken route already burned is not a fallback.
          const attemptController = new AbortController()
          const pendingNotes = retryNote + readRetryNote
          retryNote = ''
          readRetryNote = ''
          const fellBack = index > 0
            && (attempts[0].provider !== attempt.provider || attempts[0].model !== attempt.model)
          const signal = linkSignal(attemptController.signal, maintenanceSignal)
          let timer
          try {
            assertFresh()
            const visionCapable = await routeSupportsVision(attempt, signal)
            assertFresh()
            const currentOfficeKit = getOfficeKit()
            const currentAttachments = getAttachments()
            const officeRenderCapable = visionCapable && typeof currentOfficeKit?.renderImages === 'function'
            const priorReads = routeReadsOf(attempt)
            const routeKey=attempt.provider+'|'+attempt.model
            const prev=observedByAgent.get(agent)
            if(access.pinned && prev?.accessKey===access.key && prev.routeKey===routeKey && prev.key===channelKey && prev.nextRevision===expectedRevision && !priorReads.receipts.size) {
              const sameIntent=auditedTurn>prev.turn && parseObjective(goal.objective).verdict?.audit?.goalId===goalId
                && goal.objective===prev.nextObjective
              const rebound=rebaseReadReceipts(prev.receipts,{manifest:priorReads.manifest,scope:{...evidenceScope(),routeKey},previousScope:prev.scope,unchangedIntent:sameIntent})
              for(const [id,r] of rebound) {priorReads.receipts.set(id,r);if(r.bodyRead||r.visual)priorReads.readIds.add(id);if(r.visual)priorReads.visualReadIds.add(id)}
            }
            const baseInput = makeInput(visionCapable, officeRenderCapable, priorReads.manifest,cfg.artifactTools,priorReads.receipts)
            const askEnabled = askSession.available
            const askNote = askEnabled
              ? `\n\n【可用动作：向用户提问】如果你对锚点/合同的理解、某条判据是否成立、或产物里的事实有疑问，且答案必须由人给出、会改变本轮判决或下一轮方向，可调用 ${ASK_TOOL_NAME}（本轮最多 ${cfg.askUserMax} 次，单次最多等待 ${Math.round(cfg.askUserTimeoutMs / 1000)} 秒）。一次问清，给出选项与影响；不要问执行模型已经能回答的实现细节，不要用它代替读产物。得到回答后，把影响下一轮的结论写进 reason、nextFocus 或 acceptance，让执行模型看得到。用户跳过或超时后按现有证据判决，把该点记为 unknown 或 left，不要因此判通过；不要在问题里粘贴密钥或凭据。若锚点/合同明确说「由我确认」「等我确认」「经我同意」而证据里还没有确认结果，本轮必须直接调用 ${ASK_TOOL_NAME} 问清，不要只把确认清单写进 nextFocus 让执行模型去问。`
              : ''
            const prompt = baseInput + pendingNotes + askNote
            const timeoutMs = attemptTimeoutMs(cfg, prompt.length)
            // The question box pauses the verifier while a person reads it. That
            // time is not the route's time: clear the deadline on ask, and give
            // the route its full window again after the answer (or its timeout).
            const armAttemptTimer = (ms) => {
              if (timer !== undefined) clearTimeout(timer)
              timer = setTimeout(() => attemptController.abort(), ms)
            }
            armAttemptTimer(timeoutMs)
            askHooks.onStart = () => {
              if (timer !== undefined) {
                clearTimeout(timer)
                timer = undefined
              }
            }
            askHooks.onEnd = () => {
              if (!attemptController.signal.aborted && !maintenanceSignal?.aborted) {
                armAttemptTimer(timeoutMs)
              }
            }
            trace({
              step: 'verify-route',
              turn,
              provider: attempt.provider,
              model: attempt.model,
              timeoutMs,
              maxTokens: callCfg.verifierMaxTokens,
              fallback: fellBack,
              vision: visionCapable,
              officeRender: officeRenderCapable,
              ask: askEnabled,
            })
            toolkit = (cfg.artifactTools && (priorReads.manifest.length > 0 || audit.checks.length > 0)) || askEnabled
              ? createArtifactToolkit({
                manifest: priorReads.manifest,
                root: workspace,
                cfg,
                round: round === 0 ? 1 : round,
                trace,
                visionCapable,
                officeRenderCapable,
                attachments: currentAttachments,
                officeKit: currentOfficeKit,
                sessionId: session.id,
                priorReceipts: priorReads.receipts, scope:{...evidenceScope(),routeKey}, checks:audit.checks,
                priorReadIds: priorReads.readIds,
                priorVisualReadIds: priorReads.visualReadIds,
                priorRenderFailedIds: priorReads.renderFailedIds,
                enableArtifacts: cfg.artifactTools && (priorReads.manifest.length > 0 || audit.checks.length > 0),
                askSession,
              })
              : undefined
            const reply = await callVerifier(ctx, attempt, callCfg, prompt, signal, toolkit, session.id, {
                assertScope:assertFresh,
              // A tool read (a page render, a 4 MB document, a person answering
              // the question box) is its own phase: the route must not be billed
              // for it, or a healthy route gets circuit-broken for ten minutes
              // over work it actually completed.
              onToolStart: () => {
                if (timer !== undefined) {
                  clearTimeout(timer)
                  timer = undefined
                }
              },
              onToolExecuted: () => {
                if (!attemptController.signal.aborted && !maintenanceSignal?.aborted) {
                  armAttemptTimer(timeoutMs)
                }
              },
            })
            if (toolkit !== undefined) {
              priorReads.receipts = mergeEvidenceReceipts(priorReads.receipts,toolkit.receipts)
              for (const id of toolkit.readIds) priorReads.readIds.add(id)
              for (const id of toolkit.visualReadIds) priorReads.visualReadIds.add(id)
              for (const id of toolkit.renderFailedIds) priorReads.renderFailedIds.add(id)
            }
            if (maintenanceSignal?.aborted) throw new Error('verification aborted')
            if (attemptController.signal.aborted) {
              const timedOut = new Error(`verifier timed out after ${timeoutMs}ms`)
              // The timer fired after the model had already read artifacts: the
              // route answered, the attempt budget was too small. Not broken.
              if (Number(reply.toolsUsed) > 0) timedOut.afterTools = true
              throw timedOut
            }
            const replyText = reply.text
            // Two things make a reply unusable. JSON that will not parse, and a
            // verdict none of whose anchor quotes is actually in the anchor: the
            // alignment record is the point of the audit, and a verdict that
            // cannot say which of the user's words it checked has not checked.
            let parsed = extractJson(replyText)
            // A reply can be cut off and still parse: `extractJson` closes the
            // dangling object, so a verdict whose `left` list ended mid-way
            // reads as complete and the entries it never wrote vanish from the
            // ledger. When the finish reason says the model ran out of tokens
            // and the text stops before its closing brace, ask once with the
            // larger ceiling instead of adopting the truncated ledger.
            const trimmedReply = replyText.trim().replace(/`+$/, '').trim()
            if ((reply.finish === 'length' || reply.finish === 'max-tokens') && !trimmedReply.endsWith('}')) {
              if (callCfg.verifierMaxTokens < 8192) {
                budgetRetry = true
                trace({
                  step: 'verify-retry',
                  turn,
                  round,
                  why: 'truncated-json',
                  chars: replyText.length,
                  finish: reply.finish,
                  maxTokens: 8192,
                })
                attempts.splice(index + 1, 0, attempt)
                failure = new Error(`verifier reply was truncated (${replyText.length} chars, finish ${reply.finish || 'none'})`)
                continue
              }
              // Already at the ceiling: a half-written ledger cannot be trusted,
              // so the verdict is treated as unreadable (one re-ask, then park).
              parsed = undefined
            }
            // A contract gap is not a verdict: it says the contract missed an
            // anchor clause. The quote is checked before anything is rebuilt,
            // so a paraphrase cannot enlarge the contract.
            const hasContractGap = parsed !== undefined
              && parsed.contractGap !== undefined && parsed.contractGap !== null
              && typeof parsed.contractGap === 'object' && !Array.isArray(parsed.contractGap)
              && Object.values(parsed.contractGap).some(v => typeof v === 'string' && v.trim() !== '')
            if (hasContractGap) {
              const gap = normalizeContractGap(parsed.contractGap)
              const gapCheck = validateContractGap(gap, effectiveAnchor)
              if (!gapCheck.valid) throw new Error(`invalid contractGap: ${gapCheck.problems.map(item => item.code).join(', ')}`)
              // One repair per anchor, not one per turn: a contract that has
              // already grown once is frozen for the rest of this anchor. The
              // explicit `gapRepairs` count is the durable marker; a legacy
              // sidecar written before that field fell back to a non-empty
              // history, so a resumed session cannot quietly buy a second
              // enlargement.
              const alreadyGrown = Number.isSafeInteger(contract.gapRepairs)
                ? contract.gapRepairs > 0
                : (Array.isArray(contract.history) && contract.history.length > 0)
              if (contractRepaired || alreadyGrown) throw new Error('contractGap repeated; refusing to enlarge the contract twice')
              diag({ step: 'contract-gap', goalId, revision: contract.revision, quote: gap.quote.slice(0, 120) })
              const gapContract = await generateContract({
                goalId,
                anchor: effectiveAnchor,
                brief,
                hash: anchorSignature,
                routes: attempts,
                cfg,
                gap,
                base: contract,
                sessionId: session.id,
                parentSignal: maintenanceSignal,
              })
              // A gap repair can surface a blocking ambiguity of its own; it is
              // still a question for the person, so go through the same
              // ask-first flow as the initial contract instead of parking cold.
              const gapResolved = await resolveContractQuestions({
                goalId,
                contract: gapContract,
                anchor: effectiveAnchor,
                brief,
                hash: anchorSignature,
                routes: attempts,
                cfg,
                sessionId: session.id,
                signal: maintenanceSignal,
                askSession,
                onClarified: ({ contract: clarifiedContract, brief: clarifiedBrief }) => {
                  contract = clarifiedContract
                  brief = clarifiedBrief
                },
              })
              contract = gapResolved.contract
              assertFresh()
              if(cfg.artifactCheck && workspace) registerContractArtifacts({contract,manifest:priorReads.manifest,root:workspace,anchor:effectiveAnchor})
              priorReads.receipts.clear()
              brief = gapResolved.brief
              const stillBlocking = (contract.ambiguities ?? []).filter(item => item.blocking === true)
              if (stillBlocking.length > 0) {
                const askNote = gapResolved.askNote || '目标合同仍存在必须向你确认的歧义'
                const parked = parkContractAmbiguity(agent, goalId, expectedRevision, contract, effectiveAnchor, brief, carried, acceptance, round, auditedTurn, turn, askNote)
                trace({ step: 'contract-parked', turn, round, questions: stillBlocking.length, ask: gapResolved.asked?.status ?? 'none', outcome: parked })
                warn(parked)
                return
              }
              input = makeInput(visionCapable, officeRenderCapable, priorReads.manifest)
              contractRepaired = true
              trace({ step: 'contract-regenerated', turn, round, revision: contract.revision })
              attempts.splice(index + 1, 0, attempt)
              continue
            }
            // A criterion the verifier says it cannot judge is not a verdict
            // either: it is a question for the person. Parking here is what
            // stops a goal from spending every remaining round on a requirement
            // that can never be proved either way.
            const hasCriterionDispute = parsed !== undefined
              && parsed.criterionDispute !== undefined && parsed.criterionDispute !== null
              && typeof parsed.criterionDispute === 'object' && !Array.isArray(parsed.criterionDispute)
              && Object.values(parsed.criterionDispute).some(v => typeof v === 'string' && v.trim() !== '')
            if (hasCriterionDispute) {
              const dispute = normalizeCriterionDispute(parsed.criterionDispute)
              const disputeCheck = validateCriterionDispute(dispute, contract, effectiveAnchor, criteriaTrail)
              if (!disputeCheck.valid) {
                if (disputeRetried === false) {
                  disputeRetried = true
                  retryNote = `\n\n【判据异议】上一次回复的 criterionDispute 没通过核对：${disputeCheck.problems.map(item => `${item.code}（${item.message}）`).join('；')}。criterionDispute.id 必须是合同里的要求 id，quote 必须逐字出现在锚点里，why 不能为空，而且这条要求必须至少有一次被判过 unmet（不是 unknown）。不满足就不要报异议，按合同正常给判决。`
                  trace({ step: 'dispute-retry', turn, round, problems: disputeCheck.problems })
                  attempts.splice(index + 1, 0, attempt)
                  continue
                }
                throw new Error(`invalid criterionDispute: ${disputeCheck.problems.map(item => item.code).join(', ')}`)
              }
              // Ask the person first, once per disputed requirement. A dispute is a
              // question, and a question never shown to the person must not read as
              // the goal stopping on the verifier's own doubt. A dispute raised again
              // after its answer is the verifier's own decision to stop.
              let disputeAnswer = disputeAsked.get(dispute.id)
              let askNote = ''
              if (disputeAnswer === undefined) {
                const ask = await askWithDeadline({
                  id: 'criterion-dispute',
                  header: '确认验收判据',
                  question: questionFromDispute(dispute, contract),
                })
                if (ask.status === 'answered') {
                  disputeAnswer = answersSummary(ask.answers)
                  disputeAsked.set(dispute.id, disputeAnswer)
                  retryNote = `\n\n【判据异议已问用户】用户对「${dispute.id}」的回答：${disputeAnswer}。请依据该回答重新核对这条判据并给出判决 JSON；不要再次输出同一 criterionDispute，除非回答后仍无法确定。`
                  trace({ step: 'criterion-dispute-asked', turn, round, id: dispute.id })
                  attempts.splice(index + 1, 0, attempt)
                  continue
                }
                askNote = askOutcomePhrase(ask, { timeoutMs: cfg.askUserTimeoutMs })
                disputeAsked.set(dispute.id, '')
              } else if (disputeAnswer !== '') {
                askNote = `已向你提问，你的回答：${disputeAnswer}；验证器据此仍认为无法判定`
              } else {
                askNote = '本轮未能就这条要求向你提问'
              }
              const parked = parkCriterionDispute(agent, goalId, expectedRevision, dispute, contract, effectiveAnchor, brief, carried, acceptance, round, auditedTurn, turn, askNote)
              trace({ step: 'criterion-dispute-parked', turn, round, id: dispute.id, outcome: parked })
              warn(parked)
              return
            }
            if (parsed !== undefined && quoteAnchor(normalizeVerdict(parsed).anchorHits, effectiveAnchor).length > 0) {
              const contractCheck = gateContractVerdict(normalizeVerdict(parsed), contract, {carried,evidenceReceipts:receiptKeys(priorReads.receipts)})
              if (!contractCheck.ok) {
                if (contractRetried === false) {
                  contractRetried = true
                  retryNote = `\n\n【合同门禁】上一次判决没有通过合同检查：${contractCheck.problems.map(item => `${item.code}（${item.message}）`).join('；')}。请按合同逐条给 criteria，所有 critical 都要覆盖；nextFocus.criterionId / criterionIds 只能指向 unmet 的关键要求；账本项必须绑定合同 criterion。只输出修正后的 JSON。`
                  trace({ step: 'contract-retry', turn, round, problems: contractCheck.problems })
                  attempts.splice(index + 1, 0, attempt)
                  continue
                }
                throw new Error(`contract verdict invalid: ${contractCheck.problems.map(item => item.code).join(', ')}`)
              }
              contractVerdict = contractCheck.verdict
            }
            const named = parsed !== undefined && quoteAnchor(normalizeVerdict(parsed).anchorHits, effectiveAnchor).length > 0
            if (!named) {
              const why = parsed === undefined
                ? 'verifier reply was unreadable'
                : 'verifier reply quoted no clause of the anchor'
              const detail = `${why} (${replyText.length} chars, tail ${JSON.stringify(replyText.slice(-120))}, finish ${reply.finish || 'none'}, route ${attempt.provider}/${attempt.model})`
              if (retried === false) {
                retried = true
                if (parsed !== undefined) retryNote = ANCHOR_RETRY_NOTE
                const truncated = reply.finish === 'length' || reply.finish === 'max-tokens'
                if (parsed === undefined && (replyText.trim() === '' || truncated) && callCfg.verifierMaxTokens < 8192) {
                  budgetRetry = true
                }
                trace({
                  step: 'verify-retry',
                  turn,
                  round,
                  chars: replyText.length,
                  tail: replyText.slice(-120),
                  finish: reply.finish,
                  provider: attempt.provider,
                  model: attempt.model,
                  why,
                  budgetRaised: budgetRetry,
                })
                attempts.splice(index + 1, 0, attempt)
                failure = new Error(detail)
                continue
              }
              throw new Error(detail)
            }
            // A verdict about files the verifier has not opened is exactly the
            // shallow audit this plugin exists to prevent. Give the same route
            // one clean second pass with the missing ids spelled out; its tool
            // budget starts over, and already-read ids are not asked for again.
            // Missing files cannot be read, so exclude them from the retry list.
            const unread = toolkit === undefined || reply.toolsDegraded === true
              ? []
              : priorReads.manifest.filter((item) => {
                if (!item.relevant || item.status === 'missing') return false
                const isReadable = item.kind === 'text' || item.kind === 'html' || item.kind === 'document'
                const isVisualImage = visionCapable && item.kind === 'image' && !toolkit.renderFailedIds.has(item.id)
                const isRenderableDoc = officeRenderCapable && item.kind === 'binary'
                  && officeRenderExtension(item.path) !== undefined
                  && !toolkit.renderFailedIds.has(item.id)
                const needsPptxVisual = officeRenderCapable
                  && item.kind === 'document'
                  && officeRenderExtension(item.path) === 'pptx'
                  && !toolkit.visualReadIds.has(item.id)
                  && !toolkit.renderFailedIds.has(item.id)
                if (needsPptxVisual) return true
                return (isReadable || isVisualImage || isRenderableDoc) && !toolkit.readIds.has(item.id)
              })
            // When the verdict already says the goal is semantically MET, the
            // Host gate plus one closure owns the proof gap. Re-asking here
            // would spend the same tokens twice before that closure even starts.
            const candidate = contractVerdict ?? normalizeVerdict(parsed)
            const candMet = new Set(
              (Array.isArray(candidate.criteria) ? candidate.criteria : [])
                .filter(item => item.status === 'met')
                .map(item => item.id),
            )
            const candOpen = candidate.ledgerSpecified === true
              ? [...new Set([
                ...candidate.ledgerItems
                  .filter(item => item.blocking !== false)
                  .filter(item => !(item.criterionId !== '' && candMet.has(item.criterionId)))
                  .map(item => item.text),
                ...(candidate.leftSpecified === true ? candidate.left : []),
              ])]
              : (candidate.leftSpecified === true ? candidate.left : carried)
            const candCriticalUnmet = (Array.isArray(candidate.criteria) ? candidate.criteria : [])
              .filter(item => item.critical !== false && item.status !== 'met')
            const gateWillClose = cfg.artifactCheck
              && candidate.passed === true
              && candOpen.length === 0
              && candCriticalUnmet.length === 0
            if (unread.length > 0 && readRetried === false && !gateWillClose) {
              readRetried = true
              readRetryNote = `\n\n【补充要求】你还没有读取或视觉查验本轮相关产物：${unread.map(item => `${item.id}（${item.path}）`).join('、')}。请先逐个调用 read_artifact 读到正文或渲染页面，再给最终判决；只 list_artifacts 不算审查。`
              trace({
                step: 'verify-retry',
                turn,
                round,
                why: 'artifacts-unread',
                ids: unread.map(item => item.id),
              })
              attempts.splice(index + 1, 0, attempt)
              failure = new Error('verifier skipped artifact reads')
              continue
            }
            // A verifier can stop with no next focus because it wants a person to
            // decide something, and put that doubt only in its reason. Ask the
            // person first instead of parking on the doubt: a usable answer goes
            // back to the same route, and only an unanswered question may stop.
            const doubtSource = contractVerdict ?? candidate
            const doubt = doubtSource.forcePark === true || doubtSource.passed === true || doubtSource.nextFocus !== ''
              ? ''
              : questionFromVerdict(doubtSource)
            if (doubt !== '' && doubtAsked === false) {
              doubtAsked = true
              doubtText = doubt
              const ask = await askWithDeadline({ id: 'verdict-doubt', header: '需要你决定', question: doubt })
              if (ask.status === 'answered') {
                doubtAnswer = answersSummary(ask.answers)
                retryNote = `\n\n【验证器疑问已问用户】验证器本来想停下等你决定：${doubt}\n用户回答：${doubtAnswer}。请依据该回答重新给出判决 JSON；若已可判断，请给出明确焦点、收口或 passed。`
                trace({ step: 'verdict-doubt-asked', turn, round, outcome: 'answered' })
                attempts.splice(index + 1, 0, attempt)
                failure = new Error('verifier doubt answered; asking the verifier to use it')
                continue
              }
              verdictAskNote = askOutcomePhrase(ask, { timeoutMs: cfg.askUserTimeoutMs })
              trace({ step: 'verdict-doubt-asked', turn, round, outcome: ask.status })
            } else if (doubt !== '' && doubtAnswer !== '' && verdictAskNote === '') {
              verdictAskNote = `已向你提问，你的回答：${doubtAnswer}；验证器据此仍停下等你决定`
            }
            audit.manifest = priorReads.manifest
            text = replyText
            used = attempt
            usedVisionCapable = visionCapable
            usedOfficeRenderCapable = officeRenderCapable
            usedMaxTokens = callCfg.verifierMaxTokens
            usedToolsDegraded = reply.toolsDegraded === true
            input = baseInput
            if (fellBack) {
              warn(`verifier route ${attempts[0].provider}/${attempts[0].model} failed; fell back to ${attempt.provider}/${attempt.model}`)
            }
            break
          } catch (error) {
            if (maintenanceSignal?.aborted || error?.code === 'AUDIT_STALE' || error?.code === 'AUDIT_ACCESS_CHANGED' || error?.code === 'AUDIT_PERSIST_FAILED') throw error
            failure = error
            // Only an unreachable route is remembered. A model that answered
            // with garbage did answer; the next audit should still try it first
            // and fall back only if it fails again. A window that ran out after
            // the verifier already executed tools is a budget problem, not a
            // dead provider: the route served its tool turns fine.
            const unreachable = error?.routeUnreachable === true
              || (attemptController.signal.aborted && error?.afterTools !== true)
            // And only the configured route may refresh the configured key: a
            // fallback failing used to re-break a configured route that had
            // already recovered, because it happened to be index 0.
            if (attempt.configuredRoute === true && unreachable) {
              const reason = redactModelText(String(error?.message ?? error)).slice(0, 200)
              brokenRoutes.set(key, { at: Date.now(), reason })
              trace({ step: 'route-broken', turn, provider: attempt.provider, model: attempt.model, reason })
            }
          } finally {
            if (timer !== undefined) clearTimeout(timer)
            askHooks.onStart = undefined
            askHooks.onEnd = undefined
          }
        }
        if (used === null) throw failure ?? new Error('verifier produced no verdict')
        usedRoute = `${used.provider}/${used.model}`
        // The record carries only the quotes that are really the user's words;
        // a paraphrase is dropped here, after having served its purpose above.
        const parsed = contractVerdict ?? normalizeVerdict(extractJson(text))
        const quoted = { ...parsed, anchorHits: quoteAnchor(parsed.anchorHits, effectiveAnchor) }
        // Semantic MET is stricter than `passed:true`: a verifier that still
        // leaves a carried ledger item or a critical criterion open has not
        // actually met the goal. That case must go through the normal ledger
        // path, not the evidence closure, or parking it would erase the work.
        const quotedMet = new Set(
          (Array.isArray(quoted.criteria) ? quoted.criteria : [])
            .filter(item => item.status === 'met')
            .map(item => item.id),
        )
        const quotedOpen = quoted.ledgerSpecified === true
          ? [...new Set([
            ...quoted.ledgerItems
              .filter(item => item.blocking !== false)
              .filter(item => !(item.criterionId !== '' && quotedMet.has(item.criterionId)))
              .map(item => item.text),
            ...(quoted.leftSpecified === true ? quoted.left : []),
          ])]
          : (quoted.leftSpecified === true ? quoted.left : carried)
        const quotedCriticalUnmet = (Array.isArray(quoted.criteria) ? quoted.criteria : [])
          .filter(item => item.critical !== false && item.status !== 'met')
        const semanticMet = quoted.passed === true
          && quotedOpen.length === 0
          && quotedCriticalUnmet.length === 0
        // The Host gate, not the prompt, is what makes a pass mean "the current
        // artifact state supports it". A write with no read-back, a changed or
        // deleted tracked file, or a missing artifactRef stops the pass here.
        let allReceipts = mergeEvidenceReceipts(toolkit?.receipts)
        let approvedReceipt, preparedProof
        let immediateProof
        const commitProof = (candidate, priorReceipt, afterOwnEdit=false) => {
          if (!afterOwnEdit) assertFresh()
          const currentEvents=session.snapshotEvents()
          const liveWorkspace=resolveSessionWorkspace(currentEvents,session)
          if(liveWorkspace!==workspace || accessFence(session,currentEvents).key!==access.key) {
            const problem={code:'EVIDENCE_SCOPE_UNAVAILABLE',repair:'human-review',message:'核验期间权限、模型或工作区已改变，旧签收无效；请确认当前范围后恢复'}
            return {ok:false,problems:[problem],dependencies:[],changed:[]}
          }
          const scope = {...evidenceScope(),routeKey:used.provider+'|'+used.model,availableReceipts:receiptKeys(allReceipts),directResponseCriterionIds}
          const capabilities={artifactTools:cfg.artifactTools&&!usedToolsDegraded,visionCapable:usedVisionCapable,
            officeRenderCapable:usedOfficeRenderCapable,renderFailedIds:toolkit?.renderFailedIds}
          const settledRefs=(candidate.settlements??[]).map(s=>[...allReceipts.values()].find(r=>s.receipt===`artifact:${r.id}:${r.hash}`)).filter(Boolean).map(r=>({id:r.id,hash:r.hash}))
          const checked=settledRefs.length?{...candidate,artifactRefs:[...(candidate.artifactRefs??[]),...settledRefs]}:candidate
          const proof=verifyEvidenceCommit({anchor:effectiveAnchor,manifest:audit.manifest,contract,verdict:checked,receipts:allReceipts,
            scope,checks:audit.checks,approvedGaps,priorReceipt,capabilities})
          return proof
        }
        const displayGate=(gate,candidate)=>{
          // Only mark individually proven items green. An unverified model claim
          // remains in the decision reason but never becomes a green checklist row.
          const proof=commitProof(candidate)
          const invalidCriteria=new Set(gate.problems?.map(p=>p.criterionId).filter(Boolean))
          const invalidFiles=new Set(gate.problems?.map(p=>p.artifactId).filter(Boolean))
          const unresolvedFiles=gate.problems?.some(p=>p.code==='REFS_MISSING' || p.code==='REF_NOT_RELEVANT')
          const confirmed=(proof.receipt?.claims??[]).filter(c=>!invalidCriteria.has(c.criterionId)
            && (!c.id||(!invalidFiles.has(c.id)&&!unresolvedFiles)))
          return {...gate,confirmedCriteria:confirmed.map(c=>c.criterionId)}
        }
        const gateWithProof = (candidate,proof) => {
          if(proof.ok) { immediateProof=proof.receipt; return candidate }
          const problems=proof.problems
          const review=problems.every(p=>p.repair==='human-review')
          return {...candidate,passed:false,gate:{ok:false,allowPass:false,blocking:true,outcomeMet:true,
            failureClass:review?'UNREADABLE_VISUAL':'EVIDENCE_GAP',review,repairable:problems.some(p=>p.repair==='same-round-read'),
            affectedArtifacts:[...new Set(problems.map(p=>p.artifactId).filter(Boolean))],problems}}
        }
        // Return work to the executor ONLY if it can produce the missing evidence inside
        // this goal. Never ask it to invent a receipt, change contracts, or broaden access.
        let counterDirected=false, currentCounter='', fieldProof
        // A truthfully refuted field is an existing requirement, not a new free-text debt.
        // Keep real unresolved obligations; correct only the criterion actually inspected.
        function addressFieldConflicts(candidate, conflicts) {
          const ids=[...new Set(conflicts.map(p=>p.criterionId))], bound=new Set(ids)
          const settled=new Set((candidate.settlements??[]).filter(s=>bound.has(s.criterionId)).map(s=>s.text))
          const detail=conflicts.slice(0,3).map(p=>p.criterionId+'：'+p.message).join('；')
          counterDirected=true
          return {...candidate,passed:false,outcome:'UNMET',
            criteria:(candidate.criteria??[]).map(c=>bound.has(c.id)?{...c,status:'unmet'}:c),
            settledTexts:(candidate.settledTexts??[]).filter(t=>!settled.has(t)),
            nextFocus:'只修正交付物中仍与原要求不符的字段。'+detail,nextFocusCriterion:ids[0],nextFocusCriteria:ids,
            reason:'当前文件的实际字段与判定不一致。'+detail}
        }
        function evidenceRecovery(candidate,problems) {
          // These are fresh version-bound Host findings, never verifier prose or a stale sidecar.
          if(problems.length && problems.every(p=>p.code==='JSON_FIELD_MISMATCH' && p.criterionId && p.pending?.length))
            return addressFieldConflicts(candidate,problems)
          const kind = p=> p.repair==='executor-evidence' || ['ARTIFACT_MISSING','REF_MISSING','ARTIFACT_STALE','REF_HASH_MISMATCH','WRITE_NOT_TRACKED','CITED_PATH_MISSING'].includes(p.code)
          const gaps = problems.filter(p=>kind(p) && p.code!=='EVIDENCE_SCOPE_UNAVAILABLE')
          if (!gaps.length || round>=roundCap(goal,cfg)) return undefined
          const labels=gaps.slice(0,4).map(p=>[p.criterionId,p.artifactId,p.message].filter(Boolean).join('：'))
          const focus='只补验收证据：'+labels.join('；')
          if(current.focus === focus || carried.includes(focus))return undefined
          const critical=contract.requirements.filter(r=>r.critical!==false)
          const matching=new Set(gaps.map(p=>p.criterionId).filter(Boolean))
          if(!matching.size && critical.length===1) matching.add(critical[0].id)
          const criteria=(candidate.criteria??[]).map(c=>matching.has(c.id)?{...c,status:'unmet'}:c)
          const ledger=[...new Set([...carried,focus])]
          return {...candidate,passed:false,outcome:'UNKNOWN',forcePark:false,criteria,nextFocus:focus,
            nextFocusCriterion:[...matching][0]??'',nextFocusCriteria:[...matching],left:ledger,leftSpecified:true,
            ledgerItems:ledger.map(text=>({text,criterionId:'',blocking:true})),ledgerSpecified:true,
            reason:'当前证据不足；下一轮只补上述可核验项，不重复整项任务。'}
        }
        let verdict = cfg.artifactCheck
          ? gateVerdict(quoted, {
            manifest: audit.manifest,
            writes: audit.writes,
            verifierReads: usedToolsDegraded ? undefined : toolkit?.readIds,
            visionCapable: usedVisionCapable,
            officeRenderCapable: usedOfficeRenderCapable,
            verifierVisualReads: usedToolsDegraded ? undefined : toolkit?.visualReadIds,
            renderFailedIds: toolkit?.renderFailedIds,
            humanConfirmedIds: humanConfirmedVisualIds,
          })
          : quoted
        if (verdict.passed && !auditError) verdict=gateWithProof(verdict,commitProof(verdict))
        // A scan that could not run cannot prove the artifacts are current. Do
        // not turn that into a pass, and do not save the empty manifest over the
        // real one: the next round needs the history this one failed to read.
        if (cfg.artifactCheck && auditError !== '' && verdict.passed === true) {
          verdict.passed = false
          verdict.reason = `${verdict.reason}${verdict.reason === '' ? '' : ' '}（产物检查：本轮产物扫描失败，无法确认当前状态）`
          verdict.gate = {
            ok: false,
            failureClass: 'EVIDENCE_GAP',
            blocking: true,
            repairable: false,
            allowPass: false,
            outcomeMet: true,
            review: false,
            problems: [{ code: 'SCAN_ERROR', message: '本轮产物扫描失败，无法确认当前状态' }],
            affectedArtifacts: [],
          }
        }
        // Only check cited absolute paths on a *passing* verdict: a failing
        // verdict legitimately names files that are still missing ("缺少 D:\x.md").
        const citations = verdict.passed === true
          ? verifyCitedPaths(verdict.reason, existsSync)
          : { missing: [], reason: verdict.reason }
        const cited = citations.missing.length === 0
          ? verdict
          : {
            ...verdict,
            passed: false,
            reason: citations.reason,
            gate: {
              ...(verdict.gate ?? {}),
              ok: false,
              failureClass: 'EVIDENCE_GAP',
              blocking: true,
              repairable: true,
              allowPass: false,
              outcomeMet: true,
              review: false,
              problems: [
                ...(verdict.gate?.problems ?? []),
                { code: 'CITED_PATH_MISSING', message: `判决引用的路径不存在：${citations.missing.slice(0, 4).join('、')}` },
              ],
              affectedArtifacts: verdict.gate?.affectedArtifacts ?? [],
            },
          }
        if (citations.missing.length > 0) {
          trace({ step: 'cited-path-missing', turn, round, missing: citations.missing.slice(0, 6) })
        }
        // A pass the gate refused is not automatically "goal not met". In 2.28
        // the verifier's semantic pass is kept separate: a repairable evidence
        // gap gets exactly one closure pass on the same snapshot; it never
        // becomes a new goal round. A visual-only gap goes to human review; a
        // non-repairable gap parks with the exact proof that is missing.
        const gate = cited.gate ?? (semanticMet && cited.passed === false
          ? {
            ok: false,
            failureClass: 'EVIDENCE_GAP',
            blocking: true,
            repairable: false,
            allowPass: false,
            outcomeMet: true,
            review: false,
            problems: [{ code: 'GATE_UNCLASSIFIED', message: cited.reason }],
            affectedArtifacts: [],
          }
          : undefined)
        let finalVerdict = cited
        let finalRoute = usedRoute
        let anyArtifactReads = (toolkit?.readIds?.size ?? 0) > 0
        const persistManifest = () => {
          if (cfg.artifactCheck && auditError === '' && anyArtifactReads) {
            saveManifest(session.id, audit.manifest, goalId)
          }
        }
        if (semanticMet && cited.passed === false && gate !== undefined) {
          const label = gate.review === true || gate.failureClass === 'UNREADABLE_VISUAL'
            ? '验证器判定已达成 · 待人工确认'
            : '验证器判定已达成 · 证据待补'
          if (gate.repairable === true && gate.review !== true) {
            assertFresh()
            const closureToolkit = cfg.artifactTools && audit.manifest.length > 0
              ? createArtifactToolkit({
                manifest: audit.manifest,
                root: workspace,
                cfg,
                round: round === 0 ? 1 : round,
                trace,
                visionCapable: usedVisionCapable,
                officeRenderCapable: usedOfficeRenderCapable,
                attachments: getAttachments(),
                officeKit: getOfficeKit(),
                sessionId: session.id,
                priorReceipts:toolkit?.receipts, scope:{...evidenceScope(),routeKey:used.provider+'|'+used.model}, checks:audit.checks,
                priorRenderFailedIds: toolkit?.renderFailedIds,
              })
              : undefined
            const detail = gate.problems.map(item => `- ${item.message}`).join('\n')
            const closureInput = `${input}\n\n【收口】你上一轮已经判定目标满足（passed=true），但 Host 的产物闸门发现以下证据缺口：\n${detail}\n\n这不是新的工作轮次。只允许做三件事：\n1. 用 read_artifact 读取或视觉渲染上面点名的缺失产物；\n2. 核对 artifactRefs 的 id 与当前 hash；\n3. 对同一个目标重新给出最终判决。\n不要提出新工作、不要扩大范围、不要写文件、不要重写验收清单。\n如果补读后目标仍成立，passed=true，left 必须是空数组；如果发现目标其实不成立，passed=false 并在 reason 说明哪条验收不成立。\n输出与上一轮相同的 JSON。`
            const closureController = new AbortController()
            const closureTimeout = attemptTimeoutMs(cfg, closureInput.length)
            let closureTimer
            const armClosureTimer = () => {
              if (closureTimer !== undefined) clearTimeout(closureTimer)
              closureTimer = setTimeout(() => closureController.abort(), closureTimeout)
            }
            armClosureTimer()
            // A tool read/render inside the closure is its own phase: the
            // route must not be billed (or aborted) for work it was told to do.
            const closureHooks = {
                assertScope:assertFresh,
              onToolStart: () => {
                if (closureTimer !== undefined) {
                  clearTimeout(closureTimer)
                  closureTimer = undefined
                }
              },
              onToolExecuted: () => {
                if (!closureController.signal.aborted && !maintenanceSignal?.aborted) armClosureTimer()
              },
            }
            try {
              let closureCfg = usedMaxTokens > cfg.verifierMaxTokens
                ? { ...cfg, verifierMaxTokens: usedMaxTokens }
                : cfg
              const closureSignal = linkSignal(closureController.signal, maintenanceSignal)
              let reply = await callVerifier(ctx, used, closureCfg, closureInput, closureSignal, closureToolkit, session.id, closureHooks)
              if (maintenanceSignal?.aborted) throw new Error('closure aborted')
              if (closureController.signal.aborted) throw new Error(`closure timed out after ${closureTimeout}ms`)
              let closedParsed = extractJson(reply.text)
              const closureTruncated = reply.finish === 'length' || reply.finish === 'max-tokens'
              if (closedParsed === undefined && (reply.text.trim() === '' || closureTruncated) && closureCfg.verifierMaxTokens < 8192) {
                closureCfg = { ...closureCfg, verifierMaxTokens: 8192 }
                trace({ step: 'closure-retry', turn, round, finish: reply.finish, maxTokens: 8192 })
                reply = await callVerifier(ctx, used, closureCfg, closureInput, closureSignal, closureToolkit, session.id, closureHooks)
                if (maintenanceSignal?.aborted) throw new Error('closure aborted')
                if (closureController.signal.aborted) throw new Error(`closure timed out after ${closureTimeout}ms`)
                closedParsed = extractJson(reply.text)
              }
              if (closedParsed === undefined) throw new Error('closure reply was unreadable')
              const closedRaw = normalizeVerdict(closedParsed)
              const closedHits = quoteAnchor(closedRaw.anchorHits, effectiveAnchor)
              if (closedHits.length === 0) throw new Error('closure quoted no verbatim clause of the anchor')
              const closedQuoted = { ...closedRaw, anchorHits: closedHits }
              allReceipts = mergeEvidenceReceipts(allReceipts,closureToolkit?.receipts)
              const closedContract = gateContractVerdict(closedQuoted, contract, {carried,evidenceReceipts:receiptKeys(allReceipts)})
              if (!closedContract.ok) {
                throw new Error(`closure contract invalid: ${closedContract.problems.map(item => item.code).join(', ')}`)
              }
              const closed = closedContract.verdict
              // The closure finishes the proof the first pass started; a read
              // already performed by that pass stays valid evidence. Without
              // the union, the closure re-reads some artifacts, the original
              // pass's reads look missing, and a repairable gap parks forever.
              const closureReadIds = new Set([
                ...(toolkit?.readIds ?? []),
                ...(closureToolkit?.readIds ?? []),
              ])
              if (closureReadIds.size > 0) anyArtifactReads = true
              const closureVisualReadIds = new Set([
                ...(toolkit?.visualReadIds ?? []),
                ...(closureToolkit?.visualReadIds ?? []),
              ])
              const closureRenderFailedIds = new Set([
                ...(toolkit?.renderFailedIds ?? []),
                ...(closureToolkit?.renderFailedIds ?? []),
              ])
              for (const id of closureVisualReadIds) closureRenderFailedIds.delete(id)
              const closureToolsDegraded = usedToolsDegraded || reply.toolsDegraded === true
              let closedGate = cfg.artifactCheck
                ? gateVerdict(closed, {
                  manifest: audit.manifest,
                  writes: audit.writes,
                  verifierReads: closureToolsDegraded ? undefined : closureReadIds,
                  visionCapable: usedVisionCapable,
                  officeRenderCapable: usedOfficeRenderCapable,
                  verifierVisualReads: closureToolsDegraded ? undefined : closureVisualReadIds,
                  renderFailedIds: closureRenderFailedIds,
                  humanConfirmedIds: humanConfirmedVisualIds,
                })
                : closed
              if (closedGate.passed && !auditError) closedGate=gateWithProof(closedGate,commitProof(closedGate))
              if (closedGate.passed === true) {
                const closedCites = verifyCitedPaths(closedGate.reason, existsSync)
                if (closedCites.missing.length > 0) {
                  closedGate = {
                    ...closedGate,
                    passed: false,
                    reason: closedCites.reason,
                    gate: {
                      ...(closedGate.gate ?? {}),
                      ok: false,
                      failureClass: 'EVIDENCE_GAP',
                      blocking: true,
                      repairable: false,
                      allowPass: false,
                      outcomeMet: true,
                      review: false,
                      problems: [
                        ...(closedGate.gate?.problems ?? []),
                        { code: 'CITED_PATH_MISSING', message: `判决引用的路径不存在：${closedCites.missing.slice(0, 4).join('、')}` },
                      ],
                      affectedArtifacts: closedGate.gate?.affectedArtifacts ?? [],
                    },
                  }
                }
              }
              // The closure may answer "actually, the target is not met". That
              // is a semantic fail, not a proof gap: keep its ledger/criteria
              // and let the normal verdict path decide, instead of parking it
              // as MET and erasing the work it just named.
              const closedMet = new Set(
                (Array.isArray(closed.criteria) ? closed.criteria : [])
                  .filter(item => item.status === 'met')
                  .map(item => item.id),
              )
              const closedOpen = closed.ledgerSpecified === true
                ? [...new Set([
                  ...closed.ledgerItems
                    .filter(item => item.blocking !== false)
                    .filter(item => !(item.criterionId !== '' && closedMet.has(item.criterionId)))
                    .map(item => item.text),
                  ...(closed.leftSpecified === true ? closed.left : []),
                ])]
                : (closed.leftSpecified === true ? closed.left : carried)
              const closedCriticalUnmet = (Array.isArray(closed.criteria) ? closed.criteria : [])
                .filter(item => item.critical !== false && item.status !== 'met')
              const closureSemanticMet = closed.passed === true
                && closedOpen.length === 0
                && closedCriticalUnmet.length === 0
              // A closure that explicitly leaves work open is not a pass. An
              // omitted `left` after a semantically MET closure is treated as
              // empty: the closure's job is to finish the proof, not to reopen
              // the ledger. A semantic fail keeps whatever it returned.
              if (closureSemanticMet && closedGate.passed === true && closedGate.leftSpecified !== true) {
                closedGate.left = []
                closedGate.leftSpecified = true
              }
              const closureOk = closureSemanticMet
                && closedGate.passed === true
                && closedGate.left.length === 0
                && closedGate.gate?.review !== true
              trace({
                step: 'closure',
                turn,
                round,
                ok: closureOk,
                semanticMet: closureSemanticMet,
                failureClass: gate.failureClass,
                problems: gate.problems.map(item => item.code),
                readIds: [...closureReadIds],
              })
              if (closureOk) {
                finalVerdict = closedGate
                finalRoute = `${usedRoute} +closure`
              } else if (!closureSemanticMet) {
                // The closure found the target itself unmet. Do not park it as
                // "已达成"; carry its verdict into applyVerdict so its ledger
                // and criteria become the next focus (or a visible stop).
                finalVerdict = closedGate
                finalRoute = `${usedRoute} +closure-reject`
                trace({ step: 'closure-reject', turn, round, reason: closedGate.reason })
              } else {
                const closedLabel = closedGate.gate?.review === true || closedGate.gate?.failureClass === 'UNREADABLE_VISUAL'
                  ? '验证器判定已达成 · 待人工确认'
                  : '验证器判定已达成 · 证据待补'
                persistManifest()
                const closedGapGate = closedGate.gate ?? gate
                const decision = await askEvidenceGap(closedGate, closedGapGate, closedLabel)
                if (decision.accepted || decision.recovered) {
                  trace({ step: decision.accepted?'evidence-gap-confirmed':'evidence-recovery-focus', turn, round })
                  finalVerdict = decision.verdict
                  finalRoute = `${usedRoute} +closure`
                } else {
                const parked = parkEvidenceGap(agent, goalId, expectedRevision, closedGate, effectiveAnchor, brief, acceptance, round, auditedTurn, usedRoute, closedLabel, displayGate(closedGapGate,closedGate), contract, turn, decision.note)
                recordPendingVisualReview(closedGapGate, parked)
                trace({ step: 'closure-parked', turn, round, outcome: parked })
                warn(parked)
                return
                }
              }
            } catch (closureError) {
              if (maintenanceSignal?.aborted || closureError?.code === 'AUDIT_STALE' || closureError?.code === 'AUDIT_ACCESS_CHANGED' || closureError?.code === 'AUDIT_PERSIST_FAILED') throw closureError
              const reason = String(closureError?.message ?? closureError).slice(0, 200)
              trace({ step: 'closure-failed', turn, round, reason })
              persistManifest()
              const decision = await askEvidenceGap(cited, gate, label)
              if (decision.accepted || decision.recovered) {
                trace({ step: decision.accepted?'evidence-gap-confirmed':'evidence-recovery-focus', turn, round, closureFailed: true })
                finalVerdict = decision.verdict
                finalRoute = `${usedRoute} +closure`
              } else {
                const parked = parkEvidenceGap(agent, goalId, expectedRevision, cited, effectiveAnchor, brief, acceptance, round, auditedTurn, usedRoute, label, displayGate(gate,cited), contract, turn, decision.note)
                recordPendingVisualReview(gate, parked)
                warn(`${parked}（收口失败：${reason}）`)
                return
              }
            } finally {
              clearTimeout(closureTimer)
            }
          } else {
            persistManifest()
            const decision = await askEvidenceGap(cited, gate, label)
            if (decision.accepted || decision.recovered) {
              trace({ step: decision.accepted?'evidence-gap-confirmed':'evidence-recovery-focus', turn, round, failureClass: gate.failureClass })
              finalVerdict = decision.verdict
            } else {
            const parked = parkEvidenceGap(agent, goalId, expectedRevision, cited, effectiveAnchor, brief, acceptance, round, auditedTurn, usedRoute, label, displayGate(gate,cited), contract, turn, decision.note)
            recordPendingVisualReview(gate, parked)
            trace({
              step: 'gate-parked',
              turn,
              failureClass: gate.failureClass,
              repairable: gate.repairable,
              problems: gate.problems.map(item => item.code),
              outcome: parked,
            })
            warn(parked)
            return
            }
          }
        }
        // The manifest was saved only when the scan succeeded (see above). A
        // failed scan leaves the previous sidecar untouched: writing its empty
        // or half-built replacement here would erase the real history on the
        // next round, when that history is exactly what the audit needs.
        //
        // A requirement that was met last round and is not met now is the one
        // failure mode nothing else in the audit can see: the file is still on
        // disk, still hashes the same way, and the ledger never mentioned it.
        // It is named in the reason so the person reading the row sees it, and
        // it rides into the next round's criteria trail. This is a diagnostic,
        // not a second pass gate: a critical regression is already stopped by
        // the criticalUnmet check above; a non-critical one is named but does
        // not by itself turn a contract-valid pass into a fail.
        persistManifest()
        if (verdictAskNote !== '') {
          // The verifier said a person has to decide, and the person did not
          // answer (or the question could not be asked). The Host must not
          // make that decision for them by running the ledger as a fallback
          // focus: park with the ledger kept, so play continues the same work.
          finalVerdict = {
            ...finalVerdict,
            forcePark: true,
            auditNotice: `（${verdictAskNote}；回答后按播放继续）`,
            auditFocus: `先确认：${doubtText === '' ? '验证器留下的疑问' : doubtText}`,
            reason: `${finalVerdict.reason}${finalVerdict.reason === '' ? '' : ' '}（${verdictAskNote}）`,
          }
        }
        assertFresh()
        if (finalVerdict.passed) {
          // All successful exits converge here, also after any asynchronous question.
          // A successful immediate proof remains valid on this synchronous call stack;
          // human acceptance must verify the current filesystem and contract again.
          const contractGate=gateContractVerdict(finalVerdict,contract,{carried,evidenceReceipts:receiptKeys(allReceipts)})
          if(!contractGate.ok || auditError) throw new Error('提交前核验失败：'+(auditError || contractGate.problems.map(p=>p.message).join('；')))
          finalVerdict=contractGate.verdict
          const result = immediateProof && approvedGaps.length===0 ? {ok:true,receipt:immediateProof} : commitProof(finalVerdict,immediateProof)
          if(result.ok) {
            const claims=result.receipt.claims??[]
            for(const r of contract.requirements.filter(r=>r.critical!==false)) {
              if(claims.filter(c=>c.criterionId===r.id).length!==1)throw new Error('缺少唯一、可追溯的验收来源：'+r.id)
            }
            const receipt={version:1,stage:'prepared',sessionId:session.id,goalId,revision:expectedRevision,turn:auditedTurn,anchorHash:anchorSignature,claims,
              contractRevision:contract.revision,dependencies:result.receipt.dependencies,
              criteria:(finalVerdict.criteria??[]).map(c=>({id:c.id,status:c.status,evidenceRefs:c.evidenceRefs??[],
                ...(c.evidence?{evidence:redactModelText(String(c.evidence)).slice(0,240)}:{})})),
              approvals:approvedGaps.map(({id,hash,criterionIds,pages,sheet,range})=>({id,hash,criterionIds,pages,sheet,range}))}
            if(!writeSidecar('goal-iteration-acceptance',goalId,receipt,session.id))throw storageFailure('验收凭据')
            approvedReceipt=receipt
            preparedProof=result.receipt
          } else {
            finalVerdict=evidenceRecovery(finalVerdict,result.problems) ?? {...finalVerdict,passed:false,forcePark:true,outcome:'UNKNOWN',
              auditNotice:'（当前证据已改变或不足，不使用旧签收）',reason:result.problems.map(p=>p.message).join('；')}
          }
        }
        // An unpaid ledger may already have changed passed=true to false. That
        // aggregation must not leave a known-false component green or defeat stall detection.
        if(!finalVerdict.passed && !finalVerdict.forcePark && !counterDirected && cfg.artifactCheck && !auditError && allReceipts.size) {
          const claimed=new Set((finalVerdict.criteria??[]).filter(c=>c.status==='met').map(c=>c.id))
          if(contract.requirements.some(r=>claimed.has(r.id)&&r.critical!==false&&r.evidencePolicy?.jsonTests?.length)) {
            fieldProof=commitProof(finalVerdict)
            const bad=fieldProof.problems.filter(p=>p.code==='JSON_FIELD_MISMATCH' && claimed.has(p.criterionId) && p.pending?.length)
            if(bad.length)finalVerdict=addressFieldConflicts(finalVerdict,bad)
          }
        }
        const regressed = detectRegression(priorCriteria, finalVerdict.criteria)
        if (regressed.length > 0) {
          finalVerdict = {
            ...finalVerdict,
            reason: `${finalVerdict.reason}${finalVerdict.reason === '' ? '' : ' '}（回归：${regressed.join('、')} 上轮已满足，本轮不再成立）`.trim(),
          }
          trace({ step: 'regression', turn, round, ids: regressed })
        }
        let handoffState, handoffFocus
        const hasMeasure=r=>r.critical!==false && (r.evidencePolicy?.jsonTests?.length ||
          (r.evidencePolicy?.kind==='visual' && (r.evidencePolicy.pages||r.evidencePolicy.range||r.evidencePolicy.sheet)))
        const stepRoute=used.provider+'|'+used.model
        const progressKey=access.pinned && contract.requirements.some(hasMeasure)?anchorHash([{text:JSON.stringify([session.id,channelKey,stepRoute,access.key,contract.requirements])}]):''
        const previous=handoffs.get(agent)
        const bounds=previous?turnBounds(settled,auditedTurn):undefined
        // rc.4 UserMessage has source but no turn; the enclosing durable events own it.
        const admitted=bounds?.start>=0 && bounds.end>bounds.start?settled.filter(e=>e.seq>bounds.start && e.seq<bounds.end
          && e.type==='user/message' && e.data?.source?.kind==='goal').map(e=>e.data.source):[]
        const admission=previous && auditedTurn>previous.turn && goal.objective===previous.objective && expectedRevision===previous.revision
          && current.verdict?.audit?.goalId===goalId && current.verdict.audit.turn===previous.turn && admitted.length===1
          && admitted[0].goalId===goalId && admitted[0].round===round && admitted[0].revision===expectedRevision
        const plan=(ids,legacyStalled,budgetRemaining)=>{
          if (!progressKey || !ids.length || !cfg.artifactCheck) return
          const wanted=new Set(ids)
          if(!contract.requirements.some(r=>wanted.has(r.id)&&hasMeasure(r)))return
          handoffFocus=JSON.stringify([...wanted].sort())
          const prior=admission && previous.key===progressKey && previous.focus===handoffFocus?previous.state:undefined
          if(auditError || !allReceipts.size){handoffState=invalidateProgressState(prior,round);return}
          const proof=fieldProof??commitProof(finalVerdict)
          const snapshot=observeProgress({anchor:effectiveAnchor,contract,scope:{...evidenceScope(),routeKey:stepRoute},
            manifest:audit.manifest,receipts:allReceipts,proof})
          const result=assessFocusProgress({scopeKey:progressKey,focusIds:ids,prior,current:snapshot,legacyStalled,round,budgetRemaining})
          handoffState=result.state??invalidateProgressState(prior,round)
          const fields=proof.problems.filter(p=>p.code==='JSON_FIELD_MISMATCH' && wanted.has(p.criterionId) && p.pending?.length)
            .map(p=>[p.criterionId,[...p.pending].sort()]).sort(([a],[b])=>a.localeCompare(b))
          if(fields.length && (counterDirected || (prior && previous.counter))) {
            currentCounter=anchorHash([{text:JSON.stringify(fields)}])
            if(prior && previous.counter===currentCounter && result.signal!=='advanced') {
              trace({step:'focus-counterexample-repeated',turn:auditedTurn,round})
              return {...result,decision:'park',reason:'已定向补作一次，当前交付物仍有完全相同的字段不符合原要求；未再开轮。'}
            }
          }
          trace({step:'focus-progress',turn:auditedTurn,round,signal:result.signal,decision:result.decision})
          return result
        }
        const outcome = applyVerdict(agent, goalId, expectedRevision, finalVerdict, effectiveAnchor, brief, carried, acceptance, round, auditedTurn, finalRoute, contract, {
          trail: criteriaTrail, commitReceipt:approvedReceipt, plan,
          seal(target) {
            if(audits.get(agent)!==lease || maintenanceSignal.aborted || !currentAudit(agent,session,goalId,target.revision,turn))return {stale:true}
            const proof=commitProof(finalVerdict,preparedProof,true)
            if(proof.ok)return proof
            const bad=new Set(proof.problems.map(p=>p.criterionId).filter(Boolean))
            const changed=new Set([...proof.changed,...proof.problems.map(p=>p.artifactId).filter(Boolean)])
            const good=new Set((proof.receipt?.claims??[]).filter(c=>!bad.has(c.criterionId)&&!changed.has(c.id)).map(c=>c.criterionId))
            const criteria=(finalVerdict.criteria??[]).map(c=>c.status==='met'&&!good.has(c.id)?{...c,status:'unknown'}:c)
            finalVerdict={...finalVerdict,passed:false,criteria,reason:proof.problems.map(p=>p.message).join('；'),settledTexts:[]}
            return {...proof,criteria}
          },
          regressed,
          artifactsChanged,
        }, turn)
        if (outcome.includes(': iterate') && handoffState) {
          const next=ctx.goals.get(agent)
          if(next?.phase==='active'&&next.id===goalId)handoffs.set(agent,{state:handoffState,counter:currentCounter,key:progressKey,focus:handoffFocus,objective:next.objective,revision:next.revision,turn:auditedTurn})
        } else handoffs.delete(agent)
        if (outcome.includes(': iterate') && allReceipts?.size) {
          const next=ctx.goals.get(agent)
          if(access.pinned && next?.id===goalId && next.phase==='active')observedByAgent.set(agent,{accessKey:access.key,key:channelKey,turn:auditedTurn,routeKey:used.provider+'|'+used.model,
            nextRevision:next.revision,nextObjective:next.objective,scope:{...evidenceScope(),routeKey:used.provider+'|'+used.model},receipts:new Map([...allReceipts].slice(0,cfg.maxArtifacts))})
        } else if(!outcome.includes('skipped')) observedByAgent.delete(agent)
        trace({ step: 'verdict', turn, round, passed: finalVerdict.passed, anchorHits: finalVerdict.anchorHits, outcome })
        warn(outcome)
        // Remember what this round concluded, so the next audit can tell a
        // regression from a requirement that was never met, and so a stalled
        // goal is not judged only by whether its ledger text was reworded.
        if (Array.isArray(finalVerdict.criteria) && finalVerdict.criteria.length > 0 && !/skipped/.test(outcome)) {
          const next = pushRoundState(roundState, {
            round: round === 0 ? 1 : round,
            turn: auditedTurn,
            focus: current.focus,
            left: carriedAfter(finalVerdict, carried),
            criteria: finalVerdict.criteria,
            ...(handoffState?{progress:handoffState}:{}),
          })
          if (!writeSidecar('goal-iteration-rounds', goalId, next, session.id)) {
            diag({ step: 'round-state-write-failed', goalId, round })
          }
        }
        // An iterating verdict resumes the goal. The round driver reserves the
        // next round from a `goal/changed` listener, asynchronously; prevent a
        // one-shot headless runner from calling `io.exit` in the gap between
        // the resume and that reservation. Once the round is queued, the
        // maintenance wake latch starts it before `whenIdle()` resolves.
        if (/\biterate\b/.test(outcome) && !(await waitForQueuedGoalRound(agent))) {
          trace({ step: 'round-wait-timeout', turn, round })
        }
      } catch (error) {
        if (maintenanceSignal.aborted || error?.code === 'AUDIT_STALE' || !currentAudit(agent, session, goalId, expectedRevision, turn)) {
          unsee(session, `${goalId}:${auditedTurn}`)
          trace({ step: 'verify-superseded', turn, round })
          return
        }
        // A broken verifier cannot confirm anything, and leaving the goal
        // disarmed-but-active hides that from the person: it reads "in progress"
        // while nothing will ever move it. Park it where it can be seen, and
        // hand the turn back so the round is audited again once resumed.
        // A malformed or empty contract is a verifier fault, not ambiguity in the
        // person's goal. An ungrounded contract is reported separately.
        const structural = error?.code === 'CONTRACT_STRUCTURE_FAILED'
        const contractInvalid = structural || error?.code === 'CONTRACT_INVALID'
        const reason = redactModelText(String(error?.message ?? error))
        trace({ step: 'verify-failed', turn, round, reason })
        warn(`${contractInvalid ? 'contract invalid' : 'verifier failed'} on round ${round}: ${reason}`)
        unsee(session, `${goalId}:${auditedTurn}`)
        try {
          const parked = ctx.goals.get(agent)
          if (parked?.id === goalId && parked.revision === expectedRevision && parked.phase === 'active') {
            // Say why. A goal that parks with nothing on it is indistinguishable
            // from one that gave up by itself: the person sees 「目标已暂停」and
            // has no way to learn the audit never actually failed.
            const result = parkGoal(agent, parked, {
              anchor: effectiveAnchor,
              brief,
              carried,
              focus: structural?'从原目标重新建立验收清单，不重复执行已做的工作。':PARK.error,
              acceptance,
              notice: structural?`${PARK.contractUnavailable}验证器纠正后仍未给出完整、可用的验收清单。目标未失败；按播放重试，或先切换验证器）`:contractInvalid
                ? `${PARK.contractInvalid}${redactModelText(String(error?.detail ?? reason)).slice(0, 120)}；恢复后会重新生成合同）`
                : `${PARK.verifier}，目标发生错误；恢复后重审这一轮）`,
              verdict: { kind: contractInvalid && !structural ? 'contract' : 'broken', audit: { goalId, turn: auditedTurn, revision: parked.revision + 1 }, reason: String(reason).slice(0, 160), route: usedRoute },
              cap: cfg.maxObjectiveChars,
            })
            if (result.paused) trace({ step: 'parked', turn, round, phase: 'paused' })
            if (String(result.outcome).startsWith('failed')) {
              warn(`could not park the goal after verifier failure: ${result.outcome}`)
            }
          }
        } catch (pauseError) {
          warn(`could not park the goal after verifier failure: ${pauseError?.message ?? pauseError}`)
        }
      } finally {
        checkedSignals.delete(maintenanceSignal)
        if (audits.get(agent) === lease) { audits.delete(agent); scheduleRecheck(agent, lease) }
      }
    }

    // Headless must keep the agent alive after its last turn: run the verifier
    // as a maintenance task so `agent.whenIdle()` stays pending until the
    // verdict has landed. In web/SDK hosts the same path simply runs it after
    // the turn's idle transition, before any goal round is reserved.
    pendingVerifications.set(agent, { turn, run, started: false, onFail: () => unsee(session, `${goalId}:${auditedTurn}`) })
    startPendingVerification(agent)
  }

  ctx.effect(() => {
    // Claim the idle transition before the goal round driver can reserve the
    // next round: the verifier must land before the executor starts again.
    const offIdle = ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') startPendingVerification(agent)
    }, { prepend: true })
    const off = ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      if (currentConfig().enabled === false) return
      const turn = event.data?.turn
      const reason = event.data?.reason?.kind
      // A round that was aborted, capped or broken by an upstream error never
      // produced the evidence a verdict needs. Verifying it would only burn a
      // verifier call to learn "failed" on an empty turn — but skipping it in
      // silence leaves the goal `active` with nothing driving it, which reads
      // as "in progress" and lets the model close it un-audited later.
      if (isBrokenReason(reason)) {
        diag({ step: 'skip', session: session.id, turn, why: `turn-${reason}` })
        const agent = ctx.agents.get(session.id)
        if (agent === undefined || agent.session !== session) return
        let goal
        try {
          goal = ctx.goals.get(agent)
        } catch {
          return
        }
        if (!completionLocked(goal)) return
        // Only a goal round left without a verdict says anything about the
        // goal: aborting an ordinary chat turn must not pause a running goal.
        let goalRound = false
        try {
          const events = session.snapshotEvents()
          goalRound = isGoalRoundTurn(events, Number(turn)) || isGoalCreationTurn(events, Number(turn), goal.id)
        } catch {
          goalRound = false
        }
        if (!goalRound) {
          diag({ step: 'skip', session: session.id, turn, why: `turn-${reason}-not-a-goal-round` })
          return
        }
        // This listener runs inside the Host's session-append publication: an
        // `ctx.goals.edit/pause` here re-enters `session.append` and is refused
        // with "session append cannot reenter while another append is being
        // published" (observed in a real aborted goal round). Defer one
        // macrotask so the append stack has unwound, then re-read the goal:
        // the Host's own stop may have paused it in the meantime.
        setTimeout(() => {
          try {
            const latest = ctx.goals.get(agent)
            if (!mounted || !currentConfig().enabled || agent.session !== session || ctx.agents.get(session.id) !== agent) return
            if (!latest || latest.id !== goal.id || latestTurn(session.snapshotEvents()) > Number(turn)) return
            if (latest.phase !== 'active' && latest.phase !== 'paused') return
            if (latest.revision !== goal.revision && !(latest.phase === 'paused'
              && latest.objective === goal.objective && latest.revision === goal.revision + 1)) return
            parkBrokenRound(agent, latest, reason, `turn ${turn}`, {
              allowPaused: latest.phase === 'paused',
            })
          } catch (error) {
            warn(`could not park broken turn ${turn}: ${error?.message ?? error}`)
          }
        }, 0)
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
        warn(`could not correct goal "${change?.goal?.id ?? '?'}": ${error?.message ?? error}`)
      }
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      audits.get(agent)?.controller.abort()
      audits.delete(agent)
      observedByAgent.delete(agent)
      handoffs.delete(agent)
      channelByAgent.delete(agent)
      pendingRechecks.delete(agent)
      pendingVerifications.delete(agent)
      verified.delete(agent.session)
      disarmAuthority(agent)
    })
    const offCreated = ctx.on('agent/created', ({ agent }) => armAuthority(agent))
    return () => {
      mounted = false
      for (const lease of audits.values()) lease.controller.abort()
      audits.clear()
      offIdle()
      off()
      offGoal()
      offDisposed()
      offCreated()
      for (const agent of [...authority.keys()]) disarmAuthority(agent)
    }
  }, 'goal-iteration: round verification')
}
