/**
 * Verifier questions: the model-facing ask_user_question schema, its argument
 * validation, and the pure helpers that turn a verifier doubt into a question
 * the Host can put in front of the person. No DSH imports — unit-testable.
 * @module dsh-goal-iteration/questions
 */

export const ASK_TOOL_NAME = 'ask_user_question'

export const ASK_TOOL_SCHEMA = {
  name: ASK_TOOL_NAME,
  description: '向用户提出一个简短、具体的问题，等待用户在官方问答框中回答后继续本轮审计。'
    + '仅在证据无法决定、且答案会改变本轮判决或下一轮方向时使用；一次问清，给出选项与影响。'
    + '不要问执行模型已经能回答的实现细节，也不要用提问代替读取产物。用户跳过或超时未回答时，'
    + '按现有证据判决，把该点记为 unknown 或 left，不要因此判通过。',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: '要问用户的问题；一次调用最多 3 个，每个问题必须有稳定且唯一的 id。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: '稳定 id，会原样出现在回答里' },
            question: { type: 'string', description: '具体问题' },
            header: { type: 'string', description: '可选短标题，例如「确认」「选方案」' },
            options: {
              type: 'array',
              description: '可选选项；推荐项放第一位，并在 label 末尾加「（推荐）」',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  label: { type: 'string', description: '简短选项名' },
                  description: { type: 'string', description: '一句话说明影响或取舍' },
                },
                required: ['label'],
              },
            },
            multi_select: { type: 'boolean', description: '是否允许多选，默认 false' },
          },
          required: ['id', 'question'],
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
}

/** Validate and bound one model-written question batch. */
export function normalizeAskQuestions(args) {
  const raw = Array.isArray(args?.questions) ? args.questions : []
  if (raw.length === 0) return { error: 'questions 必须是非空数组，每项含 id 与 question' }
  if (raw.length > 3) return { error: '一次最多向用户提 3 个问题，请合并或分批' }
  const ids = new Set()
  const questions = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { error: '每个问题必须是对象' }
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const question = typeof item.question === 'string' ? item.question.trim() : ''
    if (id === '' || question === '') return { error: '每个问题都需要非空 id 与 question' }
    if (ids.has(id)) return { error: `问题 id 重复：${id}` }
    ids.add(id)
    const next = { id: id.slice(0, 80), question: question.slice(0, 1000) }
    if (typeof item.header === 'string' && item.header.trim() !== '') {
      next.header = item.header.trim().slice(0, 80)
    }
    if (Array.isArray(item.options) && item.options.length > 0) {
      const options = []
      for (const option of item.options.slice(0, 8)) {
        if (option === null || typeof option !== 'object') continue
        const label = typeof option.label === 'string' ? option.label.trim() : ''
        if (label === '') continue
        options.push({
          label: label.slice(0, 120),
          ...(typeof option.description === 'string' && option.description.trim() !== ''
            ? { description: option.description.trim().slice(0, 240) }
            : {}),
        })
      }
      if (options.length > 0) next.options = options
    }
    if (item.multi_select === true || item.multiSelect === true) next.multiSelect = true
    questions.push(next)
  }
  return { questions }
}

/** Keep only the model-facing answer fields, with a bounded free-form tail. */
export function normalizeAskAnswers(value) {
  if (value === null || typeof value !== 'object' || !Array.isArray(value.answers)) return undefined
  const answers = []
  for (const item of value.answers) {
    if (item === null || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (id === '') continue
    const selected = Array.isArray(item.selected)
      ? item.selected
        .filter(choice => typeof choice === 'string')
        .map(choice => choice.trim())
        .filter(choice => choice !== '')
        .slice(0, 8)
      : []
    const answer = { id, selected }
    const custom = typeof item.custom === 'string' ? item.custom.trim() : ''
    if (custom !== '') {
      answer.custom = custom.slice(0, 2000)
      if (custom.length > 2000) answer.customTruncated = true
    }
    answers.push(answer)
  }
  return answers
}

/** Whether every answer item is an explicit skip (no selection, no custom text). */
export function answersAreSkipped(answers) {
  return Array.isArray(answers) && answers.length > 0
    && answers.every(item => (item.selected?.length ?? 0) === 0 && (item.custom ?? '') === '')
}

/** One-line human summary of an answer batch, bounded for notices. */
export function answersSummary(answers) {
  const parts = []
  for (const item of Array.isArray(answers) ? answers : []) {
    const text = [
      ...(Array.isArray(item.selected) ? item.selected : []),
      ...(typeof item.custom === 'string' && item.custom !== '' ? [item.custom] : []),
    ].join('、').trim()
    if (text !== '') parts.push(`${item.id}：${text}`)
  }
  const joined = parts.join('；')
  return joined.length > 240 ? `${joined.slice(0, 237)}…` : joined
}

/** A notice fragment describing what happened when the Host tried to ask. */
export function askOutcomePhrase(outcome, options = {}) {
  if (outcome === null || outcome === undefined) return ''
  switch (outcome.status) {
    case 'answered': {
      const summary = answersSummary(outcome.answers)
      return summary === '' ? '已向你提问并收到回答' : `已向你提问，你的回答：${summary}`
    }
    case 'skipped':
      return '已向你提问，但你跳过了全部问题，没有给出回答'
    case 'timeout': {
      const ms = Number(outcome.timeoutMs ?? options.timeoutMs ?? 0)
      return ms > 0 ? `已向你提问，但 ${Math.round(ms / 1000)} 秒内没有收到回答` : '已向你提问，但没有收到回答'
    }
    case 'cap':
      return '本轮向用户提问的次数已用尽，未能再向你提问'
    case 'unavailable':
      return `当前无法向你提问${outcome.reason ? `（${outcome.reason}）` : ''}`
    case 'failed':
      return `向你提问失败${outcome.reason ? `（${outcome.reason}）` : ''}`
    case 'invalid':
      return '向你提问的参数无效，未能展示问题'
    default:
      return ''
  }
}

/**
 * Detect a verifier doubt that was only written into a verdict instead of
 * being asked. An explicit `question` field is always the answer. The prose
 * fallback is deliberately tight: a question mark alone is not enough, since
 * failure reasons often contain a rhetorical question ("这能算完成吗？") that
 * is not for the person to answer. A sentence counts only when it asks the
 * person to confirm/decide, or offers a concrete choice; without a question
 * mark only an explicit request for the person's decision counts.
 */
export function questionFromVerdict(verdict) {
  if (verdict === null || typeof verdict !== 'object' || verdict.passed === true) return ''
  const explicit = typeof verdict.question === 'string' ? verdict.question.trim() : ''
  if (explicit !== '') return explicit.slice(0, 1000)
  const reason = typeof verdict.reason === 'string' ? verdict.reason.trim() : ''
  // An explicit request aimed at the person is enough without a question mark.
  const asksPerson = /请(?:你|您)?(?:确认|决定|选择|告诉我|指示)|需要(?:你|您)(?:来)?(?:确认|决定|选择|提供|补充)|由(?:你|您)(?:来)?(?:确认|决定)|等(?:你|您)(?:确认|回复)/
  // A question mark also needs a choice or a yes/no question addressed to the
  // person; otherwise it is just a rhetorical part of the failure prose.
  const offersChoice = /哪(?:一|个|种|边)|是否(?:需要|要|接受|同意|确认|可以|愿意|应该|继续|采用|按|用)|要不要|需不需要|(?:是|按|选|用|要|采用)[^。！？!?]{0,30}还是|[，,]\s*还是|(?:你|您)(?:来)?(?:决定|选|定|确认)/
  const isQuestion = (sentence) => asksPerson.test(sentence)
    || (/[?？]/.test(sentence) && offersChoice.test(sentence))
  const candidates = []
  if (reason !== '') {
    const sentences = reason.split(/(?<=[。！？!?；;\n])/).map(item => item.trim()).filter(Boolean)
    for (const sentence of sentences) {
      if (isQuestion(sentence)) candidates.push(sentence)
    }
  }
  if (candidates.length === 0) {
    for (const item of [...(Array.isArray(verdict.left) ? verdict.left : []), ...(Array.isArray(verdict.missing) ? verdict.missing : [])]) {
      if (typeof item === 'string' && /[?？]/.test(item) && isQuestion(item)) candidates.push(item.trim())
    }
  }
  if (candidates.length === 0) return ''
  const text = candidates.slice(0, 2).join(' ').trim()
  return text.length > 1000 ? `${text.slice(0, 997)}…` : text
}

/** Questions a contract's blocking ambiguities want answered. */
export function questionsFromAmbiguities(contract, prefix = 'contract') {
  const blocking = (Array.isArray(contract?.ambiguities) ? contract.ambiguities : [])
    .filter(item => item.blocking === true)
  return blocking.slice(0, 3).map((item, index) => {
    const question = String(item.question || item.text || '').slice(0, 1000)
    const options = (Array.isArray(item.options) ? item.options : [])
      .map(option => {
        if (option === null || typeof option !== 'object' || Array.isArray(option)) return undefined
        const label = typeof option.label === 'string' ? option.label.trim() : ''
        if (label === '') return undefined
        return {
          label: label.slice(0, 120),
          ...(typeof option.description === 'string' && option.description.trim() !== ''
            ? { description: option.description.trim().slice(0, 240) }
            : {}),
        }
      })
      .filter(Boolean)
      .slice(0, 4)
    return {
      id: `${prefix}-${index + 1}`,
      header: '确认目标',
      question,
      ...(options.length > 0 ? { options } : {}),
    }
  }).filter(item => item.question !== '')
}

/** The one question that makes a criterion dispute a human decision. */
export function questionFromDispute(dispute, contract) {
  const id = String(dispute?.id ?? '').trim()
  const requirement = (Array.isArray(contract?.requirements) ? contract.requirements : [])
    .find(item => item.id === id)
  const statement = String(requirement?.statement ?? '').trim()
  const why = String(dispute?.why ?? '').trim()
  const head = statement === '' ? `要求 ${id}` : `要求 ${id}「${statement}」`
  return `${head}：验证器认为按锚点无法确定怎么验收——${why}。请说明这条要求按什么标准算通过？`.slice(0, 1000)
}

/** A question describing what the Host gate could not prove. */
export function questionFromEvidenceGap(gate, label = '') {
  const problems = (Array.isArray(gate?.problems) ? gate.problems : [])
    .map(item => String(item?.message ?? '').trim())
    .filter(Boolean)
    .slice(0, 4)
  const detail = problems.join('；')
  return `${label === '' ? '目标已达成' : label}，但 Host 无法自动核验以下证据：${detail === '' ? '产物证据不足' : detail}。请确认是否接受当前产物，或说明还需要补充什么？`.slice(0, 1000)
}

/**
 * This decision waives proof and completes a goal. Recognize a short list of
 * entire affirmative statements, never the presence/absence of a substring.
 * Chat needs an explicit object; the question card itself supplies that scope.
 */
export function isExplicitArtifactAcceptance(value, { context = 'card' } = {}) {
  if (typeof value !== 'string' || value.length > 200) return false
  const t = value.normalize('NFKC').trim().replace(/[.!。！]+$/u, '').trim()
  if (!t || /[?？\r\n]/u.test(t)) return false
  if (/^(?:我(?:已|已经)?|本人)?(?:确认接受|同意接受|接受|认可)(?:当前|本次|这份|这些|该)(?:全部|所有)?(?:产物|交付物|成品|结果)(?:[,，、 ]*(?:可以|同意)?(?:完成目标|收工|结束目标))?$/u.test(t)) return true
  if (/^(?:海报|图像|图片|图表|画面|成品)(?:我)?(?:已|已经)?(?:看过|看了|核验过)[,， ]*(?:视觉效果|效果|排版)?(?:确认通过|确认无误|没有问题|没问题)$/u.test(t)) return true
  if (/^(?:i (?:explicitly )?accept (?:the|these|this) (?:current )?(?:deliverables?|artifacts?|results?)|i approve (?:the|this) (?:current )?(?:deliverable|artifact|result))$/i.test(t)) return true
  return context === 'card' && /^(?:确认没问题|确认无误|确认接受|接受|同意接受|验收通过|我同意|我接受|i accept|i approve|approved)$/i.test(t)
}

/** A malformed reply, mixed decision or freeform condition is not consent. */
export function answersAccept(answers, { questionId = 'evidence-gap' } = {}) {
  if (!Array.isArray(answers) || answers.length !== 1) return false
  const answer = answers[0]
  if (answer?.id !== questionId || answer.customTruncated === true) return false
  const choices = answer.selected ?? []
  if (!Array.isArray(choices) || choices.length > 1) return false
  const custom = typeof answer.custom === 'string' ? answer.custom.trim() : ''
  if (choices.length === 1 && !isExplicitArtifactAcceptance(choices[0], { context: 'chat' })) return false
  if (custom !== '' && !isExplicitArtifactAcceptance(custom)) return false
  return choices.length === 1 || custom !== ''
}

/**
 * One verifier round's question budget and execution. Both the model's
 * ask_user_question tool calls and the Host's forced ask-first gate use this
 * session, so "how many questions were asked" and how a skip/timeout is
 * reported cannot drift between the two paths.
 */
export function createAskSession({
  ask = undefined,
  agent = undefined,
  askMax = 0,
  askTimeoutMs = 180000,
  round = 0,
  trace = undefined,
  onAskStart = undefined,
  onAskEnd = undefined,
  isSubagent = false,
} = {}) {
  let asked = 0
  const max = Number.isFinite(Number(askMax)) ? Math.max(0, Math.floor(Number(askMax))) : 0
  const timeoutMs = Number.isFinite(Number(askTimeoutMs)) ? Math.max(1000, Math.floor(Number(askTimeoutMs))) : 180000
  const available = typeof ask === 'function' && agent !== undefined && max > 0 && isSubagent !== true
  const traceAsk = (record) => { try { if (typeof trace === 'function') trace(record) } catch { /* diagnostics only */ } }

  async function runQuestions(questions, signal) {
    if (!available) return { status: 'unavailable', reason: '当前宿主未提供官方问答框，或本轮未启用提问' }
    if (asked >= max) return { status: 'cap', max }
    const built = normalizeAskQuestions({ questions })
    if (built.error !== undefined) return { status: 'invalid', reason: built.error }
    asked += 1
    if (typeof onAskStart === 'function') onAskStart()
    const controller = new AbortController()
    const abortFromParent = () => controller.abort()
    if (signal !== undefined) signal.addEventListener('abort', abortFromParent, { once: true })
    // Let the Host own the deadline: userQuestions.ask({ timeoutMs }) shows the
    // countdown in the question card and rejects with ASK_TIMED_OUT, which is
    // the protocol the official timed tool uses. The local timer is only a
    // backstop for older Hosts that ignore timeoutMs.
    const timer = setTimeout(() => controller.abort(), timeoutMs + 5000)
    try {
      const result = await ask({
        questions: built.questions,
        agent,
        signal: controller.signal,
        timeoutMs,
      })
      const answers = normalizeAskAnswers(result)
      if (answers === undefined) {
        traceAsk({ step: 'ask-user-failed', round, asked, reason: 'no-answer-batch' })
        return { status: 'failed', reason: '问答服务没有返回可用的答案批次' }
      }
      traceAsk({
        step: 'ask-user',
        round,
        asked,
        ids: built.questions.map(question => question.id),
        answers: answers.map(answer => ({ id: answer.id, selected: answer.selected.length, custom: answer.custom !== undefined })),
      })
      // An empty batch is not an answer: a Host that returns `answers: []`
      // (card dismissed without entries) must read as skipped, not as an
      // "answered" turn with nothing in it that then loops the verifier.
      if (answers.length === 0 || answersAreSkipped(answers)) {
        return { status: 'skipped', answers }
      }
      return { status: 'answered', answers }
    } catch (error) {
      if (signal?.aborted) throw error
      if (error?.code === 'ASK_TIMED_OUT' || controller.signal.aborted) {
        traceAsk({ step: 'ask-user-timeout', round, timeoutMs })
        return { status: 'timeout', timeoutMs }
      }
      const reason = String(error?.message ?? error).slice(0, 200)
      traceAsk({ step: 'ask-user-failed', round, reason })
      return { status: 'failed', reason }
    } finally {
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', abortFromParent)
      if (typeof onAskEnd === 'function') onAskEnd()
    }
  }

  /** Run one model-written ask_user_question tool call and format its result. */
  async function runToolCall(call, signal) {
    let args = {}
    try {
      const parsed = typeof call?.arguments === 'string'
        ? JSON.parse(call.arguments || '{}')
        : call?.arguments
      if (parsed !== null && typeof parsed === 'object') args = parsed
    } catch {
      return { text: '参数不是合法 JSON', isError: true }
    }
    const built = normalizeAskQuestions(args)
    if (built.error !== undefined) return { text: built.error, isError: true }
    if (!available) {
      return { text: '当前宿主未提供官方问答框，无法向用户提问；请按现有证据判决或停车交人。', isError: true }
    }
    if (asked >= max) {
      return { text: `本轮向用户提问的次数已用尽（最多 ${max} 次），请按现有证据判决。`, isError: true }
    }
    const outcome = await runQuestions(built.questions, signal)
    if (outcome.status === 'answered') return { text: JSON.stringify({ answers: outcome.answers }) }
    if (outcome.status === 'timeout') {
      return {
        text: `用户未在 ${Math.round(timeoutMs / 1000)} 秒内回答。请按现有证据判决；把该点记为 unknown 或 left，不要因此判通过。`,
        isError: true,
      }
    }
    if (outcome.status === 'failed') {
      return {
        text: `向用户提问失败：${outcome.reason}。请按现有证据判决；若仍需要人决定，Host 会先尝试提问，无法提问时再停车。`,
        isError: true,
      }
    }
    if (outcome.status === 'invalid') return { text: outcome.reason ?? '问题参数无效', isError: true }
    return { text: '本轮无法向用户提问，请按现有证据判决。', isError: true }
  }

  return {
    available,
    max,
    timeoutMs,
    asked: () => asked,
    remaining: () => Math.max(0, max - asked),
    runQuestions,
    runToolCall,
    /** A one-question ask-first gate for a Host-detected doubt. */
    askForDoubt: async ({ id = 'host-question', header, question, options, signal }) => {
      const result = await runQuestions([{
        id,
        ...(header !== undefined ? { header } : {}),
        question: String(question ?? '').slice(0, 1000),
        ...(options !== undefined ? { options } : {}),
      }], signal)
      return result
    },
  }
}
