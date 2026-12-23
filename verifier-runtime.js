/**
 * Verifier runtime: the model-stream collector and the bounded, read-only
 * artifact-tool loop around it.
 *
 * The Host's @deepseek-ai/dsh-llm message constructors are injected through
 * the factory so this module stays free of Host package resolution.
 *
 * @module dsh-goal-iteration/verifier-runtime
 */

import { ASK_TOOL_NAME } from './questions.js'
import { redactModelText } from './evidence-privacy.js'

/** Source kind of the auxiliary verifier call. */
const VERIFIER_SOURCE = { kind: 'goal-iteration-verifier' }

export function createVerifierRuntime({ createUserMessage, createAssistantMessage, createToolResultMessage }) {
  /** One model stream: join text, assemble tool calls from deltas and block ends. */
  async function streamVerifier(ctx, callConfig, messages, tools, cfg, signal, sessionId) {
    let text = ''
    let finish = ''
    let failure = null
    const calls = new Map()
    const absorb = (id, name, args) => {
      if (typeof id !== 'string' || id === '') return
      const entry = calls.get(id) ?? { id, name: '', arguments: '' }
      if (typeof name === 'string' && name !== '') entry.name = name
      if (typeof args === 'string') entry.arguments += args
      calls.set(id, entry)
    }
    for await (const chunk of ctx.llm.stream({
      ...callConfig,
      messages,
      ...(tools !== undefined ? { tools } : {}),
      system: cfg.system,
      temperature: 0,
      ...(typeof sessionId === 'string' && sessionId !== '' ? { sessionId } : {}),
      purpose: 'goal-iteration-verifier',
      signal,
    })) {
      if (signal.aborted) break
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'tool-call-delta') absorb(chunk.id, chunk.name, chunk.argumentsDelta)
      else if (chunk.type === 'finish') {
        finish = String(chunk.reason?.kind ?? '')
        if (chunk.reason?.failure !== undefined) failure = chunk.reason.failure
      } else if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call'
        && typeof chunk.block.id === 'string' && chunk.block.id !== '') {
        // The completed block is authoritative; deltas may have been partial.
        const previous = calls.get(chunk.block.id)
        calls.set(chunk.block.id, {
          id: chunk.block.id,
          name: chunk.block.name || previous?.name || '',
          arguments: chunk.block.arguments || previous?.arguments || '',
        })
      }
    }
    return { text, calls: [...calls.values()].filter(item => item.name !== ''), finish, failure }
  }

  /**
   * A verifier call with a bounded, read-only artifact-tool loop.
   *
   * `hooks` is optional. `assertScope` checks current authority before any new
   * provider/tool request and after waits. Its error is not a route failure.
   *   - `onToolStart` runs before a tool executes (the attempt window is cleared,
   *     so a slow render or a question box is not charged to the route), and
   *   - `onToolExecuted` runs after each successful tool call (the attempt window
   *     is armed again from zero, giving the model a fresh window to finish).
   *
   * Every error that escapes after at least one tool ran carries
   * `afterTools: true`: a window that ran out while the model was still reading
   * artifacts means the tool work was fine and the *attempt budget* was short —
   * that must not be remembered as an unreachable route for ten minutes.
   */
  async function callVerifier(ctx, route, cfg, input, signal, toolkit, sessionId, hooks) {
    const onToolStart = typeof hooks?.onToolStart === 'function' ? hooks.onToolStart : undefined
    const onToolExecuted = typeof hooks?.onToolExecuted === 'function' ? hooks.onToolExecuted : undefined
    let revoked=false, refusal
    const assertScope=()=>{if(revoked)throw refusal;try{hooks?.assertScope?.()}catch(error){revoked=true;refusal=error;throw error}}
    let call
    assertScope()
    try {
      call = await ctx.llm.prepareCall({
        provider: route.provider,
        model: route.model,
        maxTokens: cfg.verifierMaxTokens,
      }, signal)
    } catch (error) {
      assertScope()
      // Tag it so the caller can tell "the route is down" from "the model
      // answered badly": only the former is worth remembering.
      if (error !== null && typeof error === 'object') error.routeUnreachable = true
      throw error
    }
    assertScope()
    const messages = [createUserMessage({
      content: [{ type: 'text', text: redactModelText(input) }],
      source: VERIFIER_SOURCE,
    })]
    const tools = toolkit === undefined ? undefined : toolkit.schemas
    let executed = 0
    /** Mark an error thrown after tool work: the route was alive, the window was not. */
    const afterTools = (error) => {
      if (executed > 0 && error !== null && typeof error === 'object') error.afterTools = true
      return error
    }
    // Three tool-reading turns plus one final answer request: four model round
    // trips at most, even when the model calls tools on every turn (parallel
    // tool calls within a turn still allow up to `cfg.maxArtifactToolCalls`).
    const maxToolSteps = 3
    let toolsDegraded = false
    for (let step = 0; step < maxToolSteps; step += 1) {
      // The first request may discover that the route cannot take tools at all;
      // that is a degraded audit, not a dead goal, so it is retried once as text.
      let result
      assertScope()
      try {
        result = await streamVerifier(ctx, call.config, messages, toolsDegraded ? undefined : tools, cfg, signal, sessionId)
      } catch (error) {
        assertScope()
        if (signal?.aborted || tools === undefined || toolsDegraded || step > 0) {
          if (!signal?.aborted && error !== null && typeof error === 'object') error.routeUnreachable = true
          throw afterTools(error)
        }
        try {
          const evidence = toolkit?.fallbackText?.() ?? ''
          if (evidence) messages.push(createUserMessage({source:VERIFIER_SOURCE,content:[{type:'text',text:'本路由无工具，以下仅为本次已读取的完整小文件；未列文件没有获得读取凭据。\n'+redactModelText(evidence)}]}))
          if (hooks?.onToolsDegraded) await hooks.onToolsDegraded()
          assertScope()
          result = await streamVerifier(ctx, call.config, messages, undefined, cfg, signal, sessionId)
          toolsDegraded = true
        } catch (retryError) {
          assertScope()
          if (!signal?.aborted && retryError !== null && typeof retryError === 'object') retryError.routeUnreachable = true
          throw afterTools(retryError)
        }
      }
      assertScope()
      if (result.calls.length === 0 || toolkit === undefined || toolsDegraded) {
        if (result.text === '' && result.failure !== null) {
          const error = new Error(String(result.failure?.message ?? 'verifier route failed'))
          error.routeUnreachable = true
          throw afterTools(error)
        }
        return { text: result.text, finish: result.finish, toolsDegraded, toolsUsed: executed }
      }
      messages.push(createAssistantMessage({
        content: [
          ...(result.text.trim() === '' ? [] : [{ type: 'text', text: result.text }]),
          ...result.calls.map(item => ({
            type: 'tool-call',
            id: item.id,
            name: item.name,
            arguments: item.arguments,
          })),
        ],
        source: { kind: 'model', provider: route.provider, model: route.model },
      }))
      for (const item of result.calls) {
        let outcome
        if (executed >= cfg.maxArtifactToolCalls && item.name !== ASK_TOOL_NAME) {
          outcome = { text: '工具调用预算已用尽，请直接给出判决 JSON', isError: true }
        } else {
          executed += 1
          // The tool has its own phase: the model's attempt window is cleared so a
          // 4-page render (or a person answering a question) cannot spend it.
          if (onToolStart !== undefined) {
            try { onToolStart(executed) } catch { /* timer bookkeeping only */ }
          }
          assertScope()
          try {
            outcome = await toolkit.run(item, signal)
          } catch (error) {
            assertScope()
            throw afterTools(error)
          }
          assertScope()
          if (onToolExecuted !== undefined) {
            try { onToolExecuted(executed) } catch { /* timer bookkeeping only */ }
          }
        }
        messages.push(createToolResultMessage({
          callId: item.id,
          content: Array.isArray(outcome.content) ? outcome.content.map(block => block?.type === 'text' ? {...block, text:redactModelText(block.text)} : block) : [{ type:'text', text:redactModelText(outcome.text) }],
          isError: outcome.isError === true,
        }))
      }
      if (executed >= cfg.maxArtifactToolCalls || step === maxToolSteps - 1) {
        // Force the answer: the tools are withdrawn and the model has to write
        // the JSON with what it already read.
        let final
        assertScope()
        try {
          final = await streamVerifier(ctx, call.config, messages, undefined, cfg, signal, sessionId)
        } catch (error) {
          assertScope()
          throw afterTools(error)
        }
        assertScope()
        if (final.text === '' && final.failure !== null) {
          const error = new Error(String(final.failure?.message ?? 'verifier route failed'))
          error.routeUnreachable = true
          throw afterTools(error)
        }
        return { text: final.text, finish: final.finish, toolsUsed: executed }
      }
    }
  }

  return { streamVerifier, callVerifier }
}
