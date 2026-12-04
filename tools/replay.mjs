/**
 * Replay one sanitised DSH session log offline, through the plugin's real rules:
 * the Host fold in `logic.js` and the row's own word table, sliced out of the
 * shipped `client.js`. Nothing here re-implements the judgement — if the screen
 * and this printout ever disagree, one of the two is reading a different rule.
 *
 * Usage: `node tools/replay.mjs tests/fixtures/stream-park-resume.jsonl [pluginDir]`
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { emptyRounds, foldRounds, roundsView } from '../logic.js'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The words each row state prints as, for a terminal. */
const WORDS = {
  none: '·',
  iterating: '自迭代',
  done: '已迭代',
  complete: '已完成',
  noop: '无需迭代',
  paused: '已暂停',
  blocked: '受阻',
}

/**
 * Pull `resolveRow` out of the shipped bundle. It is the one decision the row
 * still makes, so the tool reads it from the source instead of copying it.
 */
function loadRowRule(pluginDir = join(HERE, '..')) {
  const source = readFileSync(join(pluginDir, 'client.js'), 'utf8')
  const start = source.indexOf('const resolveRow = ')
  const end = source.indexOf('const Divider = memo(', start)
  if (start < 0 || end < 0) throw new Error('could not find resolveRow in client.js')
  return new Function(`${source.slice(start, end)}; return resolveRow`)()
}

/**
 * Walk a log: fold it, and after every event that changed what a row would say,
 * record one line of what the screen would read at that moment.
 *
 * @returns {{rounds: {round: number, words: string, ended: string}[], trace: {seq: number, rows: string[]}[]}}
 */
export function replayStream(events, pluginDir) {
  const resolveRow = loadRowRule(pluginDir)
  let state = emptyRounds()
  let phase = ''
  let printed = ''
  const trace = []
  const rowKindOf = (view, round) => {
    const hasInitial = view.rounds.some((item) => Number(item?.round) === 0)
    const iterated = hasInitial ? view.roundsStarted >= 1 : view.roundsStarted >= 2
    return resolveRow(
      phase,
      round.landed === true,
      round.round === view.roundsStarted,
      view.roundsStarted,
      iterated,
      round.verdict?.kind ?? '',
    )
  }
  /** Record what the rows would read, when that differs from the last line. */
  const speak = (seq) => {
    const view = roundsView(state)
    const rows = view.rounds.map((round) => {
      const kind = rowKindOf(view, round)
      return `r${round.round}:${WORDS[kind] ?? kind}`
    })
    const line = rows.join(' ')
    if (line === printed) return
    printed = line
    trace.push({ seq, rows })
  }
  for (const event of events) {
    state = foldRounds(state, event)
    if (event.type === 'goal/change' && event.data?.kind === 'goal/change') {
      phase = String(event.data.goal?.phase ?? '')
    }
    speak(event.seq)
  }
  const view = roundsView(state)
  return {
    rounds: view.rounds.map((round) => ({
      round: round.round,
      words: WORDS[rowKindOf(view, round)],
      ended: round.ended,
    })),
    trace,
  }
}

// ---- cli ------------------------------------------------------------------
const [, , file, pluginDir] = process.argv
if (file !== undefined) {
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const row = JSON.parse(line)
    return row.event ?? row
  })
  const { rounds, trace } = replayStream(events, pluginDir)
  for (const line of trace) console.log(`${String(line.seq).padStart(7)}  ${line.rows.join(' ') || '（无行）'}`)
  console.log('')
  for (const round of rounds) console.log(`  r${round.round}  ${round.words.padEnd(4)} ended=${round.ended || '—'}`)
}
