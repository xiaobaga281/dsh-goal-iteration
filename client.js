/**
 * Browser half of `dsh-goal-iteration`: one line at the end of every goal
 * round in the conversation flow, and the plugin's configuration page.
 *
 *   ───────── 目标自迭代 ─────────
 *
 * The row is a pure rendering of two projections: the Host's `goal` (what the
 * goal is doing now) and this plugin's own `goal-iteration` (one record per
 * round — what it was aimed at, how its turn ended, whether the audit's rewrite
 * landed, and what the verdict said). A `turn/end` therefore only has to name
 * its turn; everything the row says comes from the fold, not from re-parsing a
 * prompt. Every round keeps its own line, anchored just above the next round's
 * header. A line says 已迭代 only when its own round was audited and the audit
 * rewrote the objective; anything else (the goal parked, the audit still out)
 * says so instead. While a round is live a narrow window of light travels along
 * the rule and the label, so the two light themselves up instead of a band of
 * light crossing a panel. A row whose round has a verdict opens on click to
 * show what the audit said.
 */
window.__ModuleLoader__.load({
  id: 'dsh-goal-iteration',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { memo, useCallback, useEffect, useMemo, useState } = React

    const NS = 'goalIteration'
    // A soft, balanced ease: no dead start (the 0-velocity material curve read
// as sticky), no front-loaded snap (the fast-start curve read as hard), and
// a longer gliding tail so the panel settles instead of stopping abruptly.
    const DRAWER_OPEN_MS = 400
    const DRAWER_CLOSE_MS = 320
    const DRAWER_EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)'
    const zh = {
      'label.iterating': '目标自迭代',
      'label.done': '目标已迭代',
      'label.complete': '目标已完成',
      'label.noop': '目标无需迭代',
      'label.archived': '目标已归档',
      'label.finishedRounds': '共 {rounds} 轮 · 账本已清',
      'label.paused': '目标已暂停',
      'label.blocked': '目标受阻',
      'label.error': '目标发生错误',
      'label.verdict': '判决',
      'label.verdict.passed': '通过',
      'label.verdict.failed': '未通过',
      'label.verdict.stopped': '停机',
      'label.verdict.contract': '合同未通过校验',
      'label.contractInvalid': '目标合同未通过校验',
      'label.verdict.broken': '验证器故障',
      'label.reason': '理由',
      'label.route': '路由',
      'label.anchorHits': '对应锚点',
      'label.noReason': '（验证器没有留下理由）',
      'label.expand': '展开本轮判决',
      'label.collapse': '收起本轮判决',
      'cfg.title': '验证器模型',
      'cfg.mode.follow': '跟随会话当前模型',
      'cfg.mode.custom': '指定路由与模型',
      'cfg.mode.followDesc': '每轮结束后由这个模型对照锚点审计本轮证据。跟随会话即与执行模型同源，最省事；换成另一家模型的判断更不容易被自己的说法带偏。',
      'cfg.provider': '路由',
      'cfg.providerHint': '例如 WorkBuddy / Loomy / 小浣熊 / Cooda',
      'cfg.model': '模型',
      'cfg.modelHint': '例如 DeepSeek-V4.1-Flash',
      'cfg.pickProvider': '选择路由',
      'cfg.pickModel': '先选路由',
      'cfg.pickModelReady': '选择模型',
      'cfg.stale': '已不在目录中',
      'cfg.catalogNote': '选项来自宿主当前的模型目录；读不到时可以手动填写 id。',
      'cfg.rhythm': '迭代节奏',
      'cfg.maxRounds': '最多续轮',
      'cfg.maxRoundsRange': '请填写 1 到 256 之间的整数',
      'cfg.maxRoundsDesc': '原生 goal 的硬上限是 256 轮，那一层只防死循环；这里的数字是本插件自动续轮的次数，用满即停，把目标停在最后一轮焦点上等人工决定。',
      'cfg.save': '保存',
      'cfg.revert': '撤销',
      'cfg.saved': '已保存，立即生效',
      'cfg.unsaved': '有未保存的修改',
      'cfg.failed': '保存失败，请重试',
      'cfg.readonly': '当前无法读写这个插件的配置。',
      'cfg.loading': '读取中…',
      'cfg.summary.follow': '验证器：跟随会话模型',
      'cfg.summary.custom': '验证器：{route}',
      'cfg.summary.broken': '验证器：配置不可用',
    }
    const en = {
      'label.iterating': 'Goal iterating',
      'label.done': 'Goal iterated',
      'label.complete': 'Goal complete',
      'label.noop': 'No iterating needed',
      'label.archived': 'Goal archived',
      'label.finishedRounds': '{rounds} rounds · ledger clear',
      'label.paused': 'Goal paused',
      'label.blocked': 'Goal blocked',
      'label.error': 'Goal error',
      'label.verdict': 'Verdict',
      'label.verdict.passed': 'Passed',
      'label.verdict.failed': 'Failed',
      'label.verdict.stopped': 'Stopped',
      'label.verdict.contract': 'Contract rejected',
      'label.contractInvalid': 'Goal contract rejected',
      'label.verdict.broken': 'Verifier broke',
      'label.reason': 'Reason',
      'label.route': 'Route',
      'label.anchorHits': 'Anchor clauses',
      'label.noReason': '(the verifier left no reason)',
      'label.expand': 'show this round’s verdict',
      'label.collapse': 'hide this round’s verdict',
      'cfg.title': 'Verifier model',
      'cfg.mode.follow': 'Follow the session model',
      'cfg.mode.custom': 'Pin a route and model',
      'cfg.mode.followDesc': 'After every round this model audits the round against the anchor. Following the session keeps it in the same family as the executor; a different model is harder to talk into a false pass.',
      'cfg.provider': 'Route',
      'cfg.providerHint': 'for example WorkBuddy / Loomy / Cooda',
      'cfg.model': 'Model',
      'cfg.modelHint': 'for example DeepSeek-V4.1-Flash',
      'cfg.pickProvider': 'Choose a route',
      'cfg.pickModel': 'Choose a route first',
      'cfg.pickModelReady': 'Choose a model',
      'cfg.stale': 'no longer in the catalog',
      'cfg.catalogNote': 'Options come from the Host model catalog; if it cannot be read, type the ids instead.',
      'cfg.rhythm': 'Iteration pace',
      'cfg.maxRounds': 'Round budget',
      'cfg.maxRoundsRange': 'Enter a whole number from 1 to 256',
      'cfg.maxRoundsDesc': 'The native goal hard cap is 256 rounds and only stops a runaway loop; this number is how many rounds this plugin may auto-continue before it parks the goal on its last focus for a person to decide.',
      'cfg.save': 'Save',
      'cfg.revert': 'Revert',
      'cfg.saved': 'Saved; applies on the next round',
      'cfg.unsaved': 'Unsaved changes',
      'cfg.failed': 'Saving failed; try again',
      'cfg.readonly': 'This plugin configuration cannot be read or written right now.',
      'cfg.loading': 'Reading…',
      'cfg.summary.follow': 'Verifier: follows the session model',
      'cfg.summary.custom': 'Verifier: {route}',
      'cfg.summary.broken': 'Verifier: configuration unavailable',
    }

    const P = 'dsh-gi-'
    /** Keyed slot id of this plugin's configuration page: `<package>#<row id>`. */
    const ROW_KEY = 'dsh-goal-iteration#goal-iteration'

    /**
     * Every colour is a Host theme alias with the dark-theme value as its
     * fallback, so the row follows a light theme the way the Host's own chrome
     * does. The only literal left is the `#000` mask stop, which is geometry,
     * not a theme colour.
     *
     * Active shimmer uses single-layer `background-clip: text` directly on the
     * glyphs so the character strokes themselves brighten to crisp foreground
     * ink (zero duplicate text overlay, zero fuzzy `text-shadow` halo). The
     * `.hl` overlay hides its own `.lab` spacer and carries only a soft
     * bell-curve sheen along the left/right hairlines in phase with the glyphs.
     */
    const CSS = [
      // The row and its verdict panel share one wrapper, so the colours live on
      // the wrapper: a panel sits beside the row, not inside it, and a custom
      // property declared on `.row` would not reach it. The three state colours
      // also serve the configuration page (its "saved"/"failed" line), so the
      // rule both carry is the wrapper's.
      `.${P}box,.${P}cfg{--gi-done:var(--dsw-alias-state-success-primary,#63D9A6);`,
      `--gi-warn:var(--dsw-alias-state-warn-primary,#E3A648);`,
      `--gi-block:var(--dsw-alias-state-error-primary,#F2765B);`,
      // Those three are cartoon-bright: at 11.5px on a light theme they read
      // near 2.2:1 against the page. Text therefore never uses them raw — each
      // one is mixed into the foreground until it passes, and the raw colour is
      // left to the hairlines, which are decoration and carry no meaning alone.
      `--gi-done-ink:color-mix(in srgb,var(--gi-done) 45%,var(--gi-fg));`,
      `--gi-warn-ink:color-mix(in srgb,var(--gi-warn) 45%,var(--gi-fg));`,
      `--gi-block-ink:color-mix(in srgb,var(--gi-block) 45%,var(--gi-fg))}`,
      `.${P}box{display:block;margin:25px 0;overflow-anchor:none;`,
      `--gi-fg:var(--dsw-alias-label-primary,rgba(255,255,255,.94));`,
      // The second tier of text — the row's resting ink, the verdict panel, the
      // round count, the reason a goal parked. `label-tertiary` reads ~3.7:1 on
      // a light page, which is under the 4.5:1 even a small sentence needs, so
      // nothing here is painted with it: quietness is bought with size and
      // tracking, never with contrast.
      `--gi-label-secondary:var(--dsw-alias-label-secondary,rgba(255,255,255,.62));`,
      `--gi-rule:var(--dsw-alias-border-l3,rgba(127,127,127,.28));`,
      `--gi-lit:var(--dsw-alias-state-business-primary,#6FD7FF);`,
      `--gi-line-lit:color-mix(in srgb,var(--gi-fg) 52%,var(--gi-lit) 48%)}`,
      `.${P}row{position:relative;display:flex;align-items:center;gap:16px;`,
      `height:32px;font-size:11.5px;line-height:1;user-select:none;`,
      `--gi-ink:var(--gi-label-secondary);`,
      `--gi-g-base:color-mix(in srgb,var(--gi-ink) 74%,transparent);`,
      `--gi-g-mid:color-mix(in srgb,var(--gi-fg) 66%,var(--gi-ink) 34%);`,
      `--gi-g-peak:var(--gi-fg)}`,
      // A row with a verdict behind it is a control: it opens on click, on
      // Enter and on Space, and says so. Only the ring is drawn — the row's own
      // geometry and colours are the same as a row with nothing to show.
      `.${P}row[role=button]{cursor:pointer;border-radius:6px;outline:none}`,
      `.${P}row[role=button]:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,var(--gi-lit) 55%,transparent)}`,
      `.${P}ln{flex:1 1 0;height:1px;min-width:16px}`,
      `.${P}ln.${P}l{background:linear-gradient(90deg,transparent,var(--gi-rule))}`,
      `.${P}ln.${P}r{background:linear-gradient(270deg,transparent,var(--gi-rule))}`,
      `.${P}lab{position:relative;flex:0 0 auto;display:inline-grid;place-items:center;`,
      `white-space:nowrap;color:var(--gi-ink);`,
      `transition:color .7s cubic-bezier(.22,.8,.24,1),opacity .18s ease}`,
      `.${P}row[role=button]:hover .${P}lab{opacity:.82}`,
      // Tracking lives on the text layer and cancels its own trailing gap, so the
      // box is exactly as wide as the words look — the rules on either side end
      // up the same distance from them. Avoid filter blur/drop-shadow during
      // transitions so long conversation scrolls stay on GPU compositor layers.
      // A clipped-text gradient only paints inside this box. With line-height 1 the
// box is narrower than CJK glyph ink, so descenders/bottom strokes fall outside
// the painted background and vanish. The taller line box stays centered in the
// 32px row and gives the `background-clip:text` sweep the full glyph height.
      `.${P}t{grid-area:1/1;display:block;line-height:1.5;letter-spacing:.34em;margin-right:-.34em;`,
      `transition:opacity .3s cubic-bezier(.22,.8,.24,1),`,
      `transform .34s cubic-bezier(.22,.8,.24,1)}`,
      `.${P}t.${P}nxt{opacity:0;transform:translateY(5px);`,
      `transition:opacity .28s cubic-bezier(.22,1,.36,1) .08s,`,
      `transform .34s cubic-bezier(.22,1,.36,1) .08s}`,
      // One ink per state, scoped to our own row so global Host attributes never
      // collide. Readable ink, not the raw state colour: the words are 11.5px
      // body text, and a parked goal has to be legible in a light theme too. A
      // line whose goal this session has left keeps the neutral label ink — and
      // a passed/done archived line still takes its own word's colour, because
      // those rules come after this one.
      `.${P}row[data-archived]{--gi-ink:var(--gi-label-secondary)}`,
      `.${P}row[data-done],.${P}row[data-noop],.${P}row[data-complete]{--gi-ink:var(--gi-done-ink)}`,
      `.${P}row[data-paused]{--gi-ink:var(--gi-warn-ink)}`,
      `.${P}row[data-blocked]{--gi-ink:var(--gi-block-ink)}`,
      // Cross-fade the active label out and the outcome label in on live transitions.
      `.${P}box[data-from-live] .${P}lab .${P}cur{opacity:0;transform:translateY(-4px)}`,
      `.${P}box[data-from-live] .${P}lab .${P}nxt{opacity:1;transform:none}`,
      // Landing is a hand-over, not a cut. Distinct `@keyframes` (`scan-land`)
      // guarantees the one-shot landing pass always starts from 0% after any
      // length of live `scan` sweep (even > 1.35s).
      `.${P}row[data-done] .${P}hl,.${P}row[data-complete] .${P}hl{animation:${P}scan-land 1.35s linear 1 both}`,
      `.${P}row[data-done] .${P}hl .${P}ln.${P}l,.${P}row[data-complete] .${P}hl .${P}ln.${P}l{background:linear-gradient(90deg,transparent 15%,var(--gi-done))}`,
      `.${P}row[data-done] .${P}hl .${P}ln.${P}r,.${P}row[data-complete] .${P}hl .${P}ln.${P}r{background:linear-gradient(270deg,transparent 15%,var(--gi-done))}`,
      `.${P}row[data-halt] .${P}hl{-webkit-mask-position:50% 0;mask-position:50% 0;animation:${P}fade .36s ease-out 1 both}`,
      `@keyframes ${P}fade{0%{opacity:.85}100%{opacity:0}}`,
      // Live and landing glyph-intrinsic specular wave (Scheme A: crisp foreground peak, zero shadow fog).
      `.${P}box:not([data-settled]) .${P}row[data-live]>.${P}lab .${P}cur{`,
      `background-image:linear-gradient(105deg,var(--gi-g-base) 0%,var(--gi-g-base) 38%,var(--gi-g-mid) 45%,var(--gi-g-peak) 50%,var(--gi-g-mid) 55%,var(--gi-g-base) 62%,var(--gi-g-base) 100%);`,
      `background-size:320% 100%;background-repeat:no-repeat;background-position:100% 0;`,
      `-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:transparent;`,
      `animation:${P}gsweep 1.85s linear infinite}`,
      `.${P}box:not([data-settled]) .${P}row[data-done]>.${P}lab .${P}nxt,`,
      `.${P}box:not([data-settled]) .${P}row[data-complete]>.${P}lab .${P}nxt{`,
      `background-image:linear-gradient(105deg,var(--gi-done) 0%,var(--gi-done) 38%,color-mix(in srgb,var(--gi-fg) 72%,var(--gi-done) 28%) 50%,var(--gi-done) 62%,var(--gi-done) 100%);`,
      `background-size:320% 100%;background-repeat:no-repeat;background-position:100% 0;`,
      `-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;`,
      `animation:${P}gsweep 1.35s linear 1 both}`,
      `@keyframes ${P}gsweep{0%,20%{background-position:100% 0}34%{background-position:73% 0}`,
      `50%{background-position:50% 0}66%{background-position:27% 0}80%,100%{background-position:0% 0}}`,
      `.${P}box[data-from-live] .${P}row[data-blocked]>.${P}lab{animation:${P}bpulse .55s ease-out 1 backwards}`,
      `@keyframes ${P}bpulse{0%{opacity:1;transform:scale(1.02)}100%{opacity:.92;transform:none}}`,
      `.${P}row[data-halt]>.${P}lab{opacity:.55}`,
      // A parked goal is waiting, not finished: it wears the warning colour so
      // it can never be mistaken for the green of a landed verdict. Declared
      // after [data-halt] on purpose — a paused row carries both.
      `.${P}row[data-paused]>.${P}lab{opacity:.92}`,
      // A blocked goal is the executor saying "I cannot go on": the person has
      // to read why. It is not a pause the person chose, and not a verdict.
      `.${P}row[data-blocked]>.${P}lab{opacity:.92}`,
      // A single-round goal never iterates: unless transitioning from live, no sweep.
      `.${P}row[data-noop] .${P}hl{animation:none;opacity:0}`,
      `.${P}box[data-from-live] .${P}row[data-noop] .${P}hl{-webkit-mask-position:50% 0;mask-position:50% 0;animation:${P}fade .36s ease-out 1 both}`,
      // History rows that mounted already settled skip sweep and bloom replay.
      `.${P}box[data-settled] .${P}hl{display:none;animation:none}`,
      // A line from a goal this session has left is archive, not motion: it
      // never sweeps, and its word is a resting colour.
      `.${P}row[data-archived] .${P}hl{display:none;animation:none}`,
      // The one live region a row can carry: the newest round announces the
      // state it moved to and nothing else is spoken. Clipped rather than
      // `display:none` so a screen reader still sees it.
      `.${P}sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;`,
      `overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
      `.${P}box[data-settled] .${P}lab,.${P}box[data-settled] .${P}t,.${P}box[data-settled] .${P}sub{animation:none;transition:none}`,
      `.${P}box[data-settled] .${P}t{background-image:none;-webkit-text-fill-color:currentColor;color:var(--gi-ink)}`,
      // A goal that really iterated closes on its newest round instead of
      // leaving that round saying 已迭代; the last pass lights the words home.
      // Its hierarchy comes from being a size down and tracked out, not from
      // being dimmed twice: a 10.5px sentence at 3.7:1 × .72 is unreadable.
      `.${P}sub{flex:0 0 auto;color:var(--gi-label-secondary);font-size:10.5px;`,
      `line-height:1.5;letter-spacing:.06em;margin-left:-6px}`,
      `.${P}box[data-from-live] .${P}row[data-complete] .${P}sub:not(.${P}ghost){animation:${P}subin .32s cubic-bezier(.22,1,.36,1) .12s both}`,
      // Ends at full opacity: `fill: both` would otherwise leave the settled
      // sentence permanently dimmed to whatever the last keyframe said.
      `@keyframes ${P}subin{0%{opacity:0;transform:translateY(3px)}100%{opacity:1;transform:none}}`,
      // The duplicate row has no words of its own beside the label, but it must
      // reserve the same width or its label drifts out of register with the one
      // underneath. A hidden copy keeps the flex geometry identical.
      `.${P}ghost{visibility:hidden}`,
      // The round count closes the goal with the words, not beside them: same
      // green, a shade quieter. A closing row has it; a parked row's `why`
      // is a different class and keeps the warning colour.
      `.${P}row[data-noop] .${P}sub,.${P}row[data-complete] .${P}sub{color:var(--gi-done-ink)}`,
      // A parked goal says why it parked. Warning colour, dimmer than the words,
      // and never wider than it needs to be.
      `.${P}why{max-width:38ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;`,
      `color:var(--gi-warn-ink)}`,
      // Smooth accordion drawer for verdict details, driven by Web Animations
      // API (`height: 0px ↔ scrollHeight`) instead of nested `grid-template-rows`:
      // - Avoids per-frame LayoutNG intrinsic re-measurement of the inner grid.
      // - Avoids GPU layer promotion/demotion desync from child `transform`.
      // - Disables scroll anchoring (`overflow-anchor: none`) so Chromium never
      //   jerks `scrollTop` mid-expand or mid-collapse.
      // - Zero margin animation (row height is 32px, drawer sits at `margin: 0 2px`).
      // - Interruptible mid-flight and unmounts on exact `anim.onfinish`.
      `.${P}dwrap{overflow:hidden;margin:0 2px;overflow-anchor:none}`,
      `.${P}dwrap[data-open=false]{pointer-events:none}`,
      // What the audit actually said, opened by the row itself: a key column and
      // a value column, no panel border and no background of its own — it reads
      // as the row continuing to speak, not as a card dropped under it.
      `.${P}verdict{display:grid;grid-template-columns:auto 1fr;gap:3px 14px;padding-top:2px;`,
      `contain:layout style;font-size:11px;line-height:1.6;letter-spacing:.02em;color:var(--gi-label-secondary)}`,
      // `label-caption` is a bluish 400 on a lamp: about 2.1:1 in a light theme.
      // The key column is what makes the value readable, so it takes the
      // secondary label ink (≈5.2:1), which is measured rather than decorative.
      `.${P}vkey{color:var(--dsw-alias-label-secondary,rgba(255,255,255,.62));white-space:nowrap}`,
      `.${P}vval{white-space:pre-wrap;word-break:break-word;min-width:0}`,
      `.${P}vval.${P}vok{color:var(--gi-done-ink);opacity:.9}`,
      `.${P}vval.${P}vbad{color:var(--gi-warn-ink);opacity:.9}`,
      // Hairline-only sheen overlay: same geometry as the row, but `.lab` is
      // hidden so it never draws a duplicate layer over the glyphs; a soft
      // bell-curve window relays light along the left rule into the glyphs and
      // back out along the right rule.
      `.${P}hl{position:absolute;inset:0;display:flex;align-items:center;gap:16px;`,
      `pointer-events:none;opacity:0;`,
      `-webkit-mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.24) 26%,#000 50%,rgba(0,0,0,.24) 74%,transparent 100%);`,
      `mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.24) 26%,#000 50%,rgba(0,0,0,.24) 74%,transparent 100%);`,
      `-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;`,
      `-webkit-mask-size:26% 100%;mask-size:26% 100%;`,
      `-webkit-mask-position:-36% 0;mask-position:-36% 0;`,
      `animation:${P}scan 1.85s linear infinite}`,
      `@keyframes ${P}scan{0%{-webkit-mask-position:-36% 0;mask-position:-36% 0;opacity:0}`,
      `10%{opacity:.88}`,
      `28%{-webkit-mask-position:34% 0;mask-position:34% 0;opacity:1}`,
      `50%{-webkit-mask-position:50% 0;mask-position:50% 0;opacity:1}`,
      `72%{-webkit-mask-position:66% 0;mask-position:66% 0;opacity:1}`,
      `90%{opacity:.82}`,
      `100%{-webkit-mask-position:136% 0;mask-position:136% 0;opacity:0}}`,
      `@keyframes ${P}scan-land{0%{-webkit-mask-position:-36% 0;mask-position:-36% 0;opacity:0}`,
      `10%{opacity:.88}`,
      `28%{-webkit-mask-position:34% 0;mask-position:34% 0;opacity:1}`,
      `50%{-webkit-mask-position:50% 0;mask-position:50% 0;opacity:1}`,
      `72%{-webkit-mask-position:66% 0;mask-position:66% 0;opacity:1}`,
      `90%{opacity:.82}`,
      `100%{-webkit-mask-position:136% 0;mask-position:136% 0;opacity:0}}`,
      `.${P}hl .${P}ln.${P}l{background:linear-gradient(90deg,transparent 15%,var(--gi-line-lit))}`,
      `.${P}hl .${P}ln.${P}r{background:linear-gradient(270deg,transparent 15%,var(--gi-line-lit))}`,
      `.${P}hl .${P}lab{visibility:hidden;transition:none}`,
      `.${P}hl .${P}t{transition:none}`,
      `@media(prefers-reduced-motion:reduce){.${P}box *,`,
      `.${P}box *::before,.${P}box *::after,.${P}cfg *,`,
      `.${P}cfg *::before,.${P}cfg *::after{animation:none!important;transition:none!important}`,
      `.${P}t{background-image:none!important;-webkit-text-fill-color:currentColor!important;color:var(--gi-ink)!important}`,
      `.${P}row .${P}hl{display:none}}`,
      `@media(forced-colors:active){.${P}t{background-image:none!important;-webkit-text-fill-color:currentColor!important;color:CanvasText!important}`,
      `.${P}row .${P}hl{display:none}`,
      // `box-shadow` is not painted in this mode, so the focus ring has to be a
      // real outline or a keyboard user never sees where they are.
      `.${P}row[role=button]:focus-visible{outline:2px solid CanvasText;outline-offset:2px}}`,
    ].join('')

    /**
     * The configuration page: the same three-part rhythm as the official
     * plugin pages — a group label, a full-width control, one line of plain
     * explanation underneath — so it reads as a setting, not as a card stack.
     */
    const CARD = [
      `.${P}cfg{display:flex;flex-direction:column;gap:26px;max-width:640px;`,
      `--gi-fg:var(--dsw-alias-label-primary,rgba(255,255,255,.92));`,
      `--gi-fg2:var(--dsw-alias-label-secondary,rgba(255,255,255,.62));`,
      // The page's third tier — 12px notes, the unsaved hint, the input
      // placeholder, the select chevron. It reads as quieter than `--gi-fg2`
      // by size and role, not by contrast: `label-tertiary` is ~3.7:1 on a
      // light page, which no sentence here can afford, so both tiers point at
      // the measured secondary ink.
      `--gi-fg3:var(--dsw-alias-label-secondary,rgba(255,255,255,.62));`,
      `--gi-field:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.05));`,
      `--gi-line:var(--dsw-alias-border-l2,rgba(255,255,255,.12));`,
      `--gi-accent:var(--dsw-alias-state-business-primary,#6FD7FF);`,
      `color:var(--gi-fg);font-size:13px;line-height:1.5}`,
      `.${P}grp{display:flex;flex-direction:column;gap:10px}`,
      `.${P}h{font-size:13px;font-weight:600;color:var(--gi-fg)}`,
      `.${P}field{display:flex;flex-direction:column;gap:8px}`,
      `.${P}flab{font-size:12px;color:var(--gi-fg2)}`,
      `.${P}in,.${P}sel{appearance:none;-webkit-appearance:none;box-sizing:border-box;`,
      `width:100%;height:38px;padding:0 34px 0 12px;border-radius:8px;`,
      `border:1px solid var(--gi-line);background:var(--gi-field);color:var(--gi-fg);`,
      `font:inherit;font-size:13px;outline:none;transition:border-color .18s,box-shadow .18s}`,
      `.${P}in{padding-right:12px;cursor:text}`,
      `.${P}in::placeholder{color:var(--gi-fg3)}`,
      `.${P}in:focus,.${P}sel:focus{border-color:var(--gi-accent);`,
      `box-shadow:0 0 0 3px color-mix(in srgb,var(--gi-accent) 18%,transparent)}`,
      `.${P}sel{cursor:pointer;background-image:none}`,
      `.${P}sel:disabled{opacity:.5;cursor:not-allowed}`,
      `.${P}wrap{position:relative}`,
      `.${P}wrap::after{content:'';position:absolute;right:13px;top:50%;width:7px;`,
      `height:7px;margin-top:-5px;border-right:1.5px solid var(--gi-fg3);`,
      `border-bottom:1.5px solid var(--gi-fg3);transform:rotate(45deg);pointer-events:none}`,
      `.${P}sel option{background:var(--dsw-alias-bg-layer-2,#1b1b1f);color:var(--dsw-alias-label-primary,#f2f2f4)}`,
      `.${P}note{font-size:12px;line-height:1.6;color:var(--gi-fg3)}`,
      `.${P}grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;`,
      `animation:${P}gin .22s cubic-bezier(.22,1,.36,1) both}`,
      `@keyframes ${P}gin{0%{opacity:0;transform:translateY(-4px)}100%{opacity:1;transform:none}}`,
      `.${P}acts{display:flex;align-items:center;gap:12px;margin-top:-6px}`,
      `.${P}btn{height:32px;padding:0 16px;border-radius:8px;border:1px solid var(--gi-line);`,
      `background:transparent;color:var(--gi-fg2);font:inherit;font-size:12.5px;`,
      `cursor:pointer;transition:border-color .18s,color .18s,background .18s}`,
      `.${P}btn:hover:not(:disabled){color:var(--gi-fg);border-color:var(--gi-fg3)}`,
      `.${P}btn.${P}pri{background:var(--gi-accent);border-color:transparent;color:var(--dsw-alias-label-on-color,#08131a);font-weight:600}`,
      `.${P}btn.${P}pri:hover:not(:disabled){filter:brightness(1.08);color:var(--dsw-alias-label-on-color,#08131a)}`,
      `.${P}btn:disabled{opacity:.4;cursor:default}`,
      `.${P}stat{font-size:12px;color:var(--gi-fg3);animation:${P}statin .16s ease-out both}`,
      `@keyframes ${P}statin{0%{opacity:0;transform:translateY(2px)}100%{opacity:1;transform:none}}`,
      `.${P}stat.${P}ok{color:var(--gi-done-ink)}`,
      `.${P}stat.${P}err{color:var(--gi-block-ink)}`,
      `@media(max-width:520px){.${P}grid{grid-template-columns:1fr}}`,
    ].join('')

    /** Install the stylesheet once for the whole web module, not per row. */
    const installStyle = () => {
      if (typeof document === 'undefined') return () => {}
      const owner = document.head.querySelector('style[data-dsh-goal-iteration]')
      if (owner !== null) return () => {}
      const element = document.createElement('style')
      element.dataset.dshGoalIteration = ''
      element.textContent = CSS + CARD
      document.head.append(element)
      return () => element.remove()
    }

    /**
     * The Host model catalog sits behind the `models` Remote namespace since
     * DSH 0.3.0-rc.4 (`remote.models.catalog()`); older Hosts expose it as
     * `remote.session.modelCatalog()`. Read it defensively: a bundle that
     * cannot reach it degrades to typed ids rather than hiding the page, and
     * the row in the conversation flow never depends on it.
     *
     * Associated service names use `remote:<name>` since DSH 0.4.0-alpha.1
     * and `remote.<name>` before that. Both spellings are read through
     * `ctx.get` — without the inject requirement — so neither is a hard
     * dependency and the old hosts stay reachable.
     */
    let pluginCtx = null

    /**
     * The chat view sorts the whole transcript by `anchorSeq`, a float. The
     * host reserves the seq neighbourhood of a `turn/end` (seq N) for the
     * turn's own furniture: header strip at `turn/start.seq - 0.1`, max-tokens
     * notice at `N + 0.05`, the 已完成 footer at `N + 0.1`. The row goes at
     * `N + 0.2` — after the round has fully closed, before the next round's
     * header strip — which is where the person reads it: as the sentence that
     * introduces the round below. Must stay strictly below 1 so it never
     * crosses into the next turn's events.
     */
    const ROW_SEQ_OFFSET = 0.2

    /**
     * How one verdict kind is spoken, and whether it is good news. The kind is
     * a word the Host writes into the objective, so this table is a dictionary,
     * not a decision: everything it can say was decided on the Host.
     */
    const VERDICT_LOOK = {
      passed: { label: 'label.verdict.passed', tone: 'ok' },
      failed: { label: 'label.verdict.failed', tone: 'bad' },
      stopped: { label: 'label.verdict.stopped', tone: 'bad' },
      contract: { label: 'label.verdict.contract', tone: 'bad' },
      broken: { label: 'label.verdict.broken', tone: 'bad' },
    }

    /** Read one optional Remote namespace through both Cordis key spellings. */
    const remoteNamespace = (name) => {
      if (pluginCtx === null || typeof pluginCtx.get !== 'function') return undefined
      for (const key of [`remote:${name}`, `remote.${name}`]) {
        try {
          const service = pluginCtx.get(key)
          if (service !== undefined && service !== null) return service
        } catch { /* the host does not register this namespace */ }
      }
      return undefined
    }

    /**
     * A loader for the Host model catalog, or undefined when this bundle
     * cannot reach one. The namespaces are optional: a host without them
     * simply stays on typed ids, and `ctx.get` reads a service without the
     * inject requirement.
     */
    const catalogApi = () => {
      try {
        const models = remoteNamespace('models')
        if (models !== undefined && typeof models.catalog === 'function') {
          return () => models.catalog()
        }
        const session = remoteNamespace('session')
        if (session !== undefined && typeof session.modelCatalog === 'function') {
          return () => session.modelCatalog()
        }
        return undefined
      } catch {
        return undefined
      }
    }

    /**
     * The model catalog is another bundle's data, arriving as JSON from a remote
     * this one does not own. Normalise it once instead of trusting every
     * `groups.find` on the way to the two pickers: one half-shaped payload used
     * to throw a `TypeError` inside the settings page, which has no error
     * boundary above it and would take the conversation view down with it.
     * Anything unusable collapses to `null`, which the page already reads as
     * "no catalog — type the ids".
     */
    const normalizeCatalog = (value) => {
      if (value === null || typeof value !== 'object') return null
      const groups = []
      for (const group of Array.isArray(value.groups) ? value.groups : []) {
        if (group === null || typeof group !== 'object') continue
        const id = typeof group.id === 'string' ? group.id : ''
        if (id === '') continue
        const models = []
        for (const model of Array.isArray(group.models) ? group.models : []) {
          if (model === null || typeof model !== 'object') continue
          const modelId = typeof model.id === 'string' ? model.id : ''
          if (modelId === '') continue
          const name = typeof model.name === 'string' && model.name !== '' ? model.name : modelId
          models.push({ id: modelId, name })
        }
        const name = typeof group.name === 'string' && group.name !== '' ? group.name : id
        groups.push({ id, name, models })
      }
      return { groups }
    }

    /** Load the live provider/model directory once per mount. */
    const useCatalog = () => {
      const [catalog, setCatalog] = useState(null)
      useEffect(() => {
        let alive = true
        const api = catalogApi()
        if (api === undefined) return () => {}
        Promise.resolve()
          .then(() => api())
          .then((response) => {
            if (!alive) return
            if (response !== null && typeof response === 'object' && response.ok === true) {
              let value = null
              try {
                value = normalizeCatalog(response.value)
              } catch {
                value = null
              }
              setCatalog(value)
            }
          })
          .catch(() => {})
        return () => { alive = false }
      }, [])
      return catalog
    }

    /**
     * The words of a row. While a round is iterating, both `.cur` and an empty
     * `.nxt` slot sit in the DOM so when any outcome arrives — done, complete,
     * paused, blocked or noop — Chromium transitions both existing spans in place.
     * Rows that mounted already settled in conversation history only draw their
     * resting label once.
     */
    const label = (t, kind, fromLive = false) => {
      const look = LOOK[kind]
      if (kind === 'iterating') {
        return h('span', { className: `${P}lab` },
          h('span', { className: `${P}t ${P}cur` }, t('label.iterating')),
          h('span', { className: `${P}t ${P}nxt`, 'aria-hidden': 'true' }),
        )
      }
      if (!fromLive) {
        return h('span', { className: `${P}lab` }, h('span', { className: `${P}t` }, t(look.label)))
      }
      return h('span', { className: `${P}lab` },
        h('span', { className: `${P}t ${P}cur`, 'aria-hidden': 'true' }, t('label.iterating')),
        h('span', { className: `${P}t ${P}nxt` }, t(look.label)),
      )
    }

    const rule = (side) => h('span', { className: `${P}ln ${P}${side}`, 'aria-hidden': 'true' })

    // How a round is spoken for. One table, one function, consulted once — every
    // state the row can show is a row here, and nothing is decided inline.
    //
    // Four inputs, all folded on the Host and read as values here:
    //
    //   landed  the round's verdict was written back: its turn was audited (it
    //           did not end stopped, capped or errored) and the goal's objective
    //           is no longer the one this round was opened on. Only the audit
    //           rewrites the objective; a pause, a manual resume and a close
    //           all leave it as it was, so none of them can be read as a verdict.
    //   phase   the goal's phase now — what happened *after* this round's audit:
    //           a passed one closes the goal, a broken one parks it, a verdict
    //           that re-aims it edits the objective (and that is `landed`).
    //   newest  whether this is the round the goal last opened.
    //   rounds  how many rounds the goal has started. A close on a goal that
    //           really iterated (≥2) is a completion, not a no-op.
    //
    //   newest  phase     landed  rounds  verdict          what the line says
    //   yes     complete  any     iter    any              目标已完成    — the iterated goal closed
    //   yes     complete  any     single  any              目标无需迭代  — one round, never rewritten
    //   yes     paused    any     any     stopped|broken   目标已暂停    — audit parked/broke here
    //   any     any       yes     any     other            目标已迭代    — written back; what happened
    //                                                      afterwards belongs to a later round
    //   no      any       no      any     any              （不画）
    //   yes     paused    no      any     any              目标已暂停    — this is where it stopped
    //   yes     blocked   no      any     any              目标受阻
    //   yes     active    no      any     any              目标自迭代    — the audit is still out
    //
    // The first round is a round like any other here. Its audit is the one that
    // decides whether there is a second round at all, so the line above the
    // second round's 「继续执行目标」 is the first round's: 自迭代 while the audit
    // is out, 已迭代 once it has re-aimed the goal. Without it the first
    // 「继续执行目标」 stood bare and every later row read as if it belonged to
    // the round after the one it describes.
    //
    // A close is the one thing that outranks a landing on the newest round: the
    // goal finished, and that round is where it finished. The earlier rounds
    // that landed keep 已迭代; the close speaks once, on the newest row. Every
    // other landing still outranks the phase because it is the stronger fact:
    // whatever the goal did afterwards — parked, carried on — happened to a
    // later round, not to this one.
    //
    // A park, a block or a close is said **once**, on the round it happened to.
    // That is the newest round — the one with nothing after it. An earlier round
    // that did not land and was followed by another round has no words of its
    // own: it neither iterated nor is where the goal stopped, and painting it
    // with the newest round's state would put the same sentence on every row.
    const LOOK = {
      iterating: { 'data-live': '', label: 'label.iterating' },
      done: { 'data-done': '', label: 'label.done' },
      complete: { 'data-complete': '', label: 'label.complete' },
      noop: { 'data-noop': '', label: 'label.noop' },
      paused: { 'data-halt': '', 'data-paused': '', label: 'label.paused' },
      blocked: { 'data-halt': '', 'data-blocked': '', label: 'label.blocked' },
      // Not a phase: the line a round keeps after the session moved to another
      // goal. Neutral ink, no sweep, settled on mount.
      archived: { 'data-archived': '', label: 'label.archived' },
    }

    /**
     * How one round is spoken for, from the facts the Host folded: whether its
     * verdict landed, where the goal stands now, whether this is the newest
     * round, and how many rounds the goal has started. `none` means the row
     * draws nothing.
     */
    const resolveRow = (phase, landed, newest, roundsStarted, iterated = roundsStarted >= 2, verdictKind = '') => {
      if (!newest) {
        if (isParkedVerdict(verdictKind)) return 'paused'
        return landed ? 'done' : 'none'
      }
      if (phase === 'complete') {
        return iterated ? 'complete' : 'noop'
      }
      if (isParkedVerdict(verdictKind)) {
        return phase === 'blocked' ? 'blocked' : 'paused'
      }
      if (landed) return 'done'
      if (phase === 'paused') return 'paused'
      if (phase === 'blocked') return 'blocked'
      return 'iterating'
    }

    const isParkedVerdict = (kind) => kind === 'stopped' || kind === 'contract' || kind === 'broken'

    /**
     * The round a turn ran in a goal this session has already moved past. The
     * Host keeps those rounds in `previous` — one entry per earlier goal, each
     * carrying its own `rounds` in the same shape as the live ones — so an old
     * turn can still draw its line after a second goal starts instead of the
     * whole earlier transcript going blank. Anything that is not that shape is
     * simply no archive: the caller then draws nothing, exactly as before.
     */
    const archivedRound = (face, turn, goalId) => {
      const previous = face?.previous
      if (!Array.isArray(previous)) return null
      for (const entry of previous) {
        if (entry === null || typeof entry !== 'object') continue
        const entryGoalId = String(entry.goalId ?? '')
        // An entry that claims the live goal is not an archive of it.
        if (entryGoalId === '' || entryGoalId === goalId) continue
        const rounds = Array.isArray(entry.rounds) ? entry.rounds : []
        const round = rounds.find((item) => item !== null && typeof item === 'object'
          && Number(item.turn) === turn)
        if (round === undefined) continue
        return {
          goalId: entryGoalId,
          rounds,
          roundsStarted: Number(entry.roundsStarted),
          // `initial` says the goal was opened from a person's own turn, which
          // is counted in the total but has no round number of its own.
          initial: entry.initial === true,
          round,
        }
      }
      return null
    }

    /**
     * How an archived round is spoken for. Its own goal's phase is gone — the
     * phase on screen belongs to a goal the person has since left — so the words
     * come from the round's own facts: a passing verdict covered this round, a
     * parking verdict still records a stop, and only an ordinary landed
     * rewrite was an iteration. Other rows are neutral archive markers.
     */
    const archivedKind = (round, verdict) => {
      if (verdict !== null && verdict !== undefined && verdict.kind === 'passed') return 'complete'
      if (isParkedVerdict(verdict?.kind)) return 'paused'
      if (round.landed === true && verdict !== null && verdict !== undefined) return 'done'
      return 'archived'
    }

    const prefersReducedMotion = () => {
      try {
        return typeof window !== 'undefined'
          && typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
      } catch {
        return false
      }
    }

    const Divider = memo(function GoalIterationDivider(props) {
      const t = props.t
      const data = props.node?.data ?? props.data ?? {}
      const turn = Number(data.turn)
      // Two projections, both read as values: the session's goal — what the goal
      // is doing now — and this plugin's own rounds, folded once on the Host.
      // The row no longer re-derives any of it from the prompt text it used to
      // parse out of the opening message.
      const useProjection = typeof props.useProjection === 'function' ? props.useProjection : null
      const goalFace = useProjection === null ? null : useProjection('goal')
      const roundsFace = useProjection === null ? null : useProjection('goal-iteration')
      const [open, setOpen] = useState(false)
      const [closing, setClosing] = useState(false)
      const [motion] = useState({
        identity: null,
        settled: null,
        liveSeen: false,
        closeTimer: null,
        drawerEl: null,
        drawerAnim: null,
      })
      const stopDrawerAnim = useCallback(() => {
        if (motion.drawerAnim !== null) {
          try { motion.drawerAnim.cancel() } catch { /* already finished */ }
          motion.drawerAnim = null
        }
      }, [motion])
      const finishClose = useCallback(() => {
        if (motion.closeTimer !== null) {
          clearTimeout(motion.closeTimer)
          motion.closeTimer = null
        }
        // Do not cancel the close animation before React removes the drawer:
        // its `fill: 'both'` holds the element at height 0 / opacity 0 while
        // unmounting. Canceling first drops that fill and snaps the full panel
        // back for a frame (the collapse "pop/flash"). The unmount clears the
        // animation in drawerRef(null) / cleanup after the node is gone.
        setClosing(false)
      }, [motion])
      const animateDrawerOpen = useCallback((el, fromHeight = 0, fromOpacity = 0) => {
        if (el === null || prefersReducedMotion() || typeof el.animate !== 'function') return
        const target = el.scrollHeight
        if (!(target > 0)) return
        stopDrawerAnim()
        const anim = el.animate(
          [
            { height: `${fromHeight}px`, opacity: fromOpacity },
            { height: `${target}px`, opacity: 1 },
          ],
          { duration: DRAWER_OPEN_MS, easing: DRAWER_EASE, fill: 'both' },
        )
        motion.drawerAnim = anim
        const clear = () => { if (motion.drawerAnim === anim) motion.drawerAnim = null }
        anim.onfinish = clear
        anim.oncancel = clear
      }, [motion, stopDrawerAnim])
      const drawerRef = useCallback((el) => {
        if (el === null) {
          stopDrawerAnim()
          motion.drawerEl = null
          return
        }
        const mounted = motion.drawerEl !== el
        motion.drawerEl = el
        if (mounted && motion.drawerAnim === null) {
          animateDrawerOpen(el, 0, 0)
        }
      }, [motion, stopDrawerAnim, animateDrawerOpen])
      const toggle = useCallback(() => {
        if (motion.closeTimer !== null) {
          clearTimeout(motion.closeTimer)
          motion.closeTimer = null
        }
        if (open) {
          setOpen(false)
          if (prefersReducedMotion()) {
            stopDrawerAnim()
            setClosing(false)
            return
          }
          const el = motion.drawerEl
          if (el !== null && typeof el.animate === 'function') {
            const curHeight = typeof el.getBoundingClientRect === 'function'
              ? el.getBoundingClientRect().height
              : el.scrollHeight
            let curOpacity = 1
            try {
              if (typeof getComputedStyle === 'function') {
                const parsed = Number.parseFloat(getComputedStyle(el).opacity)
                if (Number.isFinite(parsed)) curOpacity = parsed
              }
            } catch { /* default opacity 1 */ }
            stopDrawerAnim()
            if (!(curHeight > 0.5)) {
              setClosing(false)
              return
            }
            setClosing(true)
            const anim = el.animate(
              [
                { height: `${curHeight}px`, opacity: curOpacity },
                { height: '0px', opacity: 0 },
              ],
              { duration: DRAWER_CLOSE_MS, easing: DRAWER_EASE, fill: 'both' },
            )
            motion.drawerAnim = anim
            anim.onfinish = () => {
              if (motion.drawerAnim === anim) finishClose()
            }
            // Play right away: the drawer is already on screen at
            // curHeight/curOpacity, so waiting a frame made the click feel
            // glued before the collapse started.
            // Safety fallback in case a backgrounded tab suppresses `onfinish`.
            motion.closeTimer = setTimeout(finishClose, DRAWER_CLOSE_MS + 120)
            return
          }
          setClosing(true)
          motion.closeTimer = setTimeout(finishClose, DRAWER_CLOSE_MS)
        } else {
          const el = motion.drawerEl
          if (el !== null && motion.drawerAnim !== null && typeof el.animate === 'function') {
            const curHeight = typeof el.getBoundingClientRect === 'function'
              ? el.getBoundingClientRect().height
              : 0
            let curOpacity = 0
            try {
              if (typeof getComputedStyle === 'function') {
                const parsed = Number.parseFloat(getComputedStyle(el).opacity)
                if (Number.isFinite(parsed)) curOpacity = parsed
              }
            } catch { /* default opacity 0 */ }
            stopDrawerAnim()
            animateDrawerOpen(el, curHeight, curOpacity)
          }
          setClosing(false)
          setOpen(true)
        }
      }, [open, motion, finishClose, stopDrawerAnim, animateDrawerOpen])
      useEffect(() => () => {
        stopDrawerAnim()
        if (motion.closeTimer !== null) {
          clearTimeout(motion.closeTimer)
          motion.closeTimer = null
        }
      }, [motion, stopDrawerAnim])
      // `conversation.chat.node` is session-scoped, so the live goal projection
      // tells this row whether it speaks for the goal on screen — not merely for
      // some goal that happened earlier.
      const goal = goalFace?.goal ?? null
      if (goal === null) return null
      // A malformed or half-loaded goal face is not a goal mode: never paint a
      // goal row (and never say 已迭代 / 无需迭代) without a real phase.
      if (!['active', 'paused', 'blocked', 'complete'].includes(goal.phase)) return null
      const goalId = String(goal.id ?? '')
      if (goalId === '') return null

      // Reset per-row motion & drawer state if a reused component instance
      // switches to a different goal or turn (e.g. session navigation).
      const identity = `${goalId}:${turn}`
      let effectiveOpen = open
      let effectiveClosing = closing
      // Reset per-row motion & drawer state if a reused component instance
      // switches to a different goal or turn (e.g. session navigation). This
      // ref-like motion object is not React state; the drawer is a transient
      // interaction and the row's phase is its durable state.
      if (motion.identity !== identity) {
        const switched = motion.identity !== null
        motion.identity = identity
        if (switched) {
          motion.settled = null
          motion.liveSeen = false
          stopDrawerAnim()
          if (motion.closeTimer !== null) {
            clearTimeout(motion.closeTimer)
            motion.closeTimer = null
          }
          if (open) {
            effectiveOpen = false
            setOpen(false)
          }
          if (closing) {
            effectiveClosing = false
            setClosing(false)
          }
        }
      }

      // Which round this turn ran, or nothing at all: a turn the person typed
      // themselves has no goal round. A `create_goal` human turn is kept as
      // round 0 so its post-turn audit row and history stay visible.
      //
      // The face only speaks for the goal on screen. A session that created a
      // second goal folds the earlier ones into `previous`, so this row looks
      // its turn up in the live rounds first and, failing that, in the archive.
      const sameGoal = roundsFace !== null && roundsFace !== undefined
        && String(roundsFace.goalId ?? '') === goalId
      const rounds = sameGoal && Array.isArray(roundsFace.rounds) ? roundsFace.rounds : []
      const phase = goal?.phase
      const roundsStarted = sameGoal ? Number(roundsFace.roundsStarted) : NaN
      const goalRounds = rounds.filter((item) => Number(item?.round) > 0)
      const initial = rounds.find((item) => Number(item?.turn) === turn && Number(item?.round) === 0)
      // A round's row is drawn on its own `turn/end`, so the first user goal
      // turn has no row while it runs; the moment the round finishes and the
      // audit starts, the row appears above the next round's header. Look up
      // the record by this node's turn — a completed round keeps its row for
      // the rest of the goal's life, including round 0 after a formal goal
      // round has opened. Disabling the round-0 lookup once a goal round
      // exists is what erased the row above the new round's header.
      const round = goalRounds.find((item) => Number(item?.turn) === turn) ?? initial
      const archive = round === undefined ? archivedRound(roundsFace, turn, goalId) : null
      if (round === undefined && archive === null) return null

      // An archived line is read from the round it describes, never from the
      // goal now on screen: the current phase belongs to a goal the person has
      // since left, and painting it here would be a lie about what happened.
      const archived = archive !== null
      const rowRound = archived ? archive.round : round
      const rowRounds = archived ? archive.rounds : rounds
      const rowStarted = archived ? archive.roundsStarted : roundsStarted

      // Each row is judged on the round it belongs to, not on "now": a later
      // pause must not repaint what an earlier round did, and an earlier round
      // that did land must not lose its words because the goal later stopped.
      const newest = !archived && Number.isFinite(rowStarted) && rowStarted === Number(rowRound.round)
      // A `create_goal` goal carries the human turn as round 0. One goal round
      // after it is already an iteration; a `/goal` goal has no round 0, so its
      // single round is the no-iteration case.
      const hasInitial = (archived && archive.initial === true)
        || rowRounds.some((item) => Number(item?.round) === 0)
      const iterated = hasInitial ? rowStarted >= 1 : rowStarted >= 2
      const verdict = rowRound.verdict ?? null
      const kind = archived
        ? archivedKind(rowRound, verdict)
        : resolveRow(phase, rowRound.landed === true, newest, rowStarted, iterated, verdict?.kind ?? '')
      if (kind === 'none') return null
      if (archived) {
        // Archive is history: it never replays the live sweep on mount.
        if (motion.settled === null) motion.settled = true
      } else if (kind === 'iterating') {
        motion.liveSeen = true
        motion.settled = false
      } else if (motion.settled === null) {
        motion.settled = true
      }
      const settled = archived || motion.settled === true
      const fromLive = !archived && motion.liveSeen && kind !== 'iterating'

      const look = LOOK[kind]
      const view = verdict === null ? null : (VERDICT_LOOK[verdict.kind] ?? VERDICT_LOOK.failed)
      // Which of the user's words the audit checked this round against. Nothing
      // to show before 2.24, or on a row the verifier never judged.
      const hits = verdict === null || !Array.isArray(verdict.anchorHits) ? [] : verdict.anchorHits.filter((hit) => typeof hit === 'string' && hit !== '')
      // Only two states carry a second sentence: a closing line says how many
      // rounds it took, and a parked row explains itself when the audit — not the
      // person — is what stopped it. It is computed before the row's name because
      // a `role=button` row's children are presentational: a sentence that is not
      // part of `aria-label` is never spoken at all.
      const why = kind === 'paused' && verdict?.kind === 'broken'
        ? t('label.error')
        : (kind === 'paused' && verdict?.kind === 'contract' ? t('label.contractInvalid') : '')
      const displayRounds = hasInitial ? rowStarted + 1 : rowStarted
      const sub = kind === 'complete' && Number.isFinite(displayRounds) && displayRounds >= 2
        ? t('label.finishedRounds').replace('{rounds}', String(displayRounds))
        : why
      // The drawer's id, derived from the row it belongs to. A stable id beats a
      // generated one here: the row and its panel are rendered by the same
      // component, and `aria-controls` can only name a panel that exists.
      const panelId = `${P}panel-${
        String(archived ? archive.goalId : goalId).replace(/[^A-Za-z0-9_-]+/g, '-')}-${Number(turn)}`
      const attrs = {
        className: `${P}row`,
        'data-goal-iteration': '',
      }
      for (const key of Object.keys(look)) {
        if (key !== 'label') attrs[key] = look[key]
      }
      if (archived) attrs['data-archived'] = ''
      // A row with a verdict behind it is a control; a row without one is not,
      // and must stay one — an affordance that opens nothing is a lie.
      if (view !== null) {
        const action = t(effectiveOpen ? 'label.collapse' : 'label.expand')
        attrs.role = 'button'
        attrs.tabIndex = 0
        attrs['aria-expanded'] = effectiveOpen ? 'true' : 'false'
        // Only name a panel that is actually in the DOM; aria-controls on a
        // collapsed row pointed at a missing element.
        if ((effectiveOpen || effectiveClosing) && view !== null) attrs['aria-controls'] = panelId
        attrs['aria-label'] = sub === ''
          ? `${t(look.label)} · ${action}`
          : `${t(look.label)} · ${sub} · ${action}`
        attrs.onClick = toggle
        attrs.onKeyDown = (event) => {
          if (event === null || typeof event !== 'object') return
          if (event.key === 'Escape' || event.key === 'Esc') {
            // Escape closes, and only when something is open: a closed row must
            // let the key through, or it would swallow a dialog's own Esc.
            if (!effectiveOpen || event.repeat === true) return
            if (typeof event.preventDefault === 'function') event.preventDefault()
            if (typeof event.stopPropagation === 'function') event.stopPropagation()
            toggle()
            return
          }
          if (event.repeat === true) return
          if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          toggle()
        }
      } else {
        attrs.role = 'separator'
        attrs['aria-label'] = t(look.label)
      }

      // What the audit said, in the order a person reads it. No panel and no
      // border: the same label colour, one size down, level with the rule.
      const reasonText = typeof verdict?.reason === 'string' ? verdict.reason.trim() : ''
      const routeText = typeof verdict?.route === 'string' ? verdict.route.trim() : ''
      const panel = view === null ? [] : [
        [t('label.verdict'), t(view.label), view.tone],
        ...(hits.length === 0 ? [] : [[t('label.anchorHits'), hits.join('｜'), '']]),
        [t('label.reason'), reasonText === '' ? t('label.noReason') : verdict.reason, ''],
        ...(routeText === '' ? [] : [[t('label.route'), routeText, '']]),
      ]

      const boxAttrs = { className: `${P}box` }
      if (settled) boxAttrs['data-settled'] = ''
      if (fromLive) boxAttrs['data-from-live'] = ''
      const drawerVisible = (effectiveOpen || effectiveClosing) && panel.length > 0
      // Only the newest round announces itself: a live region on every row would
      // read the whole transcript aloud whenever the person scrolls back through
      // it. The words are the row's own, so the state change is what is heard.
      const liveText = newest ? (sub === '' ? t(look.label) : `${t(look.label)} · ${sub}`) : ''

      return h('div', boxAttrs,
        h('div', attrs,
          rule('l'),
          label(t, kind, fromLive),
          sub ? h('span', { className: `${P}sub${why === sub ? ` ${P}why` : ''}`, title: sub }, sub) : null,
          rule('r'),
          settled
            ? null
            : h('span', { className: `${P}hl`, 'aria-hidden': 'true' },
              rule('l'),
              label(t, kind, fromLive),
              sub ? h('span', { className: `${P}sub ${P}ghost` }, sub) : null,
              rule('r'),
            ),
        ),
        // Outside the row on purpose: inside a `role=button` the live region
        // would be presentational and never announced.
        liveText === ''
          ? null
          : h('span', { className: `${P}sr`, role: 'status', 'aria-live': 'polite' }, liveText),
        drawerVisible
          ? h('div', {
            className: `${P}dwrap`,
            id: panelId,
            'data-open': effectiveOpen ? 'true' : 'false',
            ref: drawerRef,
          },
            h('div', { className: `${P}verdict`, role: 'group', 'aria-label': t('label.verdict') },
              ...panel.flatMap(([key, value, tone]) => [
                h('span', { className: `${P}vkey` }, key),
                h('span', { className: `${P}vval${tone === '' ? '' : ` ${P}v${tone}`}` }, value),
              ]),
            ),
          )
          : null,
      )
    })

    /**
     * Read the editable fields out of the Host-accepted configuration. The mode
     * is stored, not inferred: a route being empty while the person has just
     * switched to "pin a route" must still show the two inputs.
     */
    const readConfig = (value) => {
      const provider = typeof value?.provider === 'string' ? value.provider : ''
      const model = typeof value?.model === 'string' ? value.model : ''
      return {
        provider,
        model,
        maxRounds: typeof value?.maxRounds === 'number' && Number.isFinite(value.maxRounds)
          ? value.maxRounds
          : 8,
        mode: provider !== '' || model !== '' ? 'custom' : 'follow',
      }
    }

    /** Display name of one route, falling back to the stored ids. */
    const routeLabel = (catalog, route) => {
      const groups = Array.isArray(catalog?.groups) ? catalog.groups : []
      const group = groups.find((item) => item?.id === route.provider) ?? null
      const models = Array.isArray(group?.models) ? group.models : []
      const model = models.find((item) => item?.id === route.model) ?? null
      return `${group?.name ?? route.provider} / ${model?.name ?? route.model}`
    }

    /**
     * The plugin's own configuration page, opened from its row in Plugins. It
     * owns the verifier route — the one choice that changes how strict the
     * audit is — and the round budget that bounds a runaway goal, and writes
     * through the page's `form` so the profile layer stays the Host's.
     */
    const SettingsCard = memo(function GoalIterationSettings(props) {
      const t = props.t
      const form = props.form
      const snapshot = form?.state
      const saved = useMemo(() => readConfig(snapshot?.value), [snapshot?.value])
      /** Edit buffer; null means "showing what the Host accepted". */
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [flash, setFlash] = useState(null)
      const [saveTrack] = useState({ justSaved: false })
      const catalog = useCatalog()

      // A settled Host write (or an outside change) is the new baseline. Keep
      // our own `saved` confirmation toast alive across the matching Host ack.
      useEffect(() => {
        setDraft(null)
        if (saveTrack.justSaved) {
          saveTrack.justSaved = false
        } else {
          setFlash(null)
        }
      }, [saved.mode, saved.provider, saved.model, saved.maxRounds, saveTrack])

      const current = draft ?? { ...saved, maxRoundsText: String(saved.maxRounds) }
      const maxRoundsText = typeof current.maxRoundsText === 'string'
        ? current.maxRoundsText
        : String(current.maxRounds)
      const trimmedRounds = maxRoundsText.trim()
      const parsedRounds = /^\d+$/.test(trimmedRounds) ? Number(trimmedRounds) : NaN
      const maxRoundsValid = Number.isInteger(parsedRounds) && parsedRounds >= 1 && parsedRounds <= 256
      const custom = current.mode === 'custom'
      const trimmedProvider = current.provider.trim()
      const trimmedModel = current.model.trim()
      const incomplete = custom && (trimmedProvider === '' || trimmedModel === '')
      const dirty = current.mode !== saved.mode
        || trimmedProvider !== saved.provider.trim()
        || trimmedModel !== saved.model.trim()
        || !maxRoundsValid
        || parsedRounds !== saved.maxRounds
      const loaded = snapshot?.status === 'ready' && form !== undefined
      const ready = loaded && snapshot.writable !== false

      const edit = useCallback((patch) => {
        saveTrack.justSaved = false
        setFlash(null)
        setDraft({ ...current, maxRoundsText, ...patch })
      }, [current, maxRoundsText, saveTrack])
      const revert = useCallback(() => {
        saveTrack.justSaved = false
        setDraft(null)
        setFlash(null)
      }, [saveTrack])

      const save = useCallback(async () => {
        if (form === undefined || !dirty || incomplete || !maxRoundsValid) return
        setBusy(true)
        setFlash(null)
        try {
          const ops = []
          if (custom) {
            ops.push(
              { op: 'set', path: ['provider'], value: trimmedProvider },
              { op: 'set', path: ['model'], value: trimmedModel },
            )
          } else if (saved.provider !== '' || saved.model !== '') {
            // Clearing the route un-sets both fields, so the verifier inherits
            // the session route again instead of pinning an empty pair.
            ops.push({ op: 'unset', path: ['provider'] }, { op: 'unset', path: ['model'] })
          }
          if (parsedRounds !== saved.maxRounds) {
            ops.push({ op: 'set', path: ['maxRounds'], value: parsedRounds })
          }
          const accepted = ops.length === 0 ? true : await form.mutate(ops, snapshot?.revision)
          if (accepted) {
            saveTrack.justSaved = true
            setDraft(null)
            setFlash('ok')
          } else {
            saveTrack.justSaved = false
            setFlash('err')
          }
        } catch {
          saveTrack.justSaved = false
          setFlash('err')
        } finally {
          setBusy(false)
        }
      }, [form, dirty, incomplete, maxRoundsValid, custom, trimmedProvider, trimmedModel, parsedRounds, saved, snapshot?.revision, saveTrack])

      if (props.view === 'summary') {
        if (snapshot?.status === 'loading') return h('span', null, t('cfg.loading'))
        if (!loaded) return h('span', null, t('cfg.summary.broken'))
        if (saved.provider !== '' && saved.model !== '') {
          return h('span', null, t('cfg.summary.custom').replace('{route}', routeLabel(catalog, saved)))
        }
        return h('span', null, t('cfg.summary.follow'))
      }

      if (snapshot?.status === 'loading') {
        return h('div', { className: `${P}cfg` }, h('div', { className: `${P}note` }, t('cfg.loading')))
      }
      if (!ready) {
        return h('div', { className: `${P}cfg` }, h('div', { className: `${P}note` }, t('cfg.readonly')))
      }

      const groups = Array.isArray(catalog?.groups) ? catalog.groups : []
      // No catalog (offline, or an older Host) is not an error: fall back to the
      // typed ids this page started with.
      const manual = groups.length === 0
      const chosen = groups.find((item) => item.id === current.provider) ?? null
      const modelOptions = Array.isArray(chosen?.models) ? chosen.models : []
      // A route the live catalog no longer lists must stay visible, otherwise
      // the select would silently render some other route as selected.
      const providerStale = !manual && current.provider !== '' && chosen === null
      const modelStale = !manual && current.mode === 'custom' && current.model !== ''
        && !modelOptions.some((item) => item.id === current.model)

      const providerField = h('div', { className: `${P}field` },
        h('div', { className: `${P}flab` }, t('cfg.provider')),
        manual
          ? h('input', {
            className: `${P}in`,
            value: current.provider,
            placeholder: t('cfg.providerHint'),
            'aria-label': t('cfg.provider'),
            spellCheck: false,
            onChange: (event) => { edit({ provider: event.target.value }) },
          })
          : h('div', { className: `${P}wrap` },
            h('select', {
              className: `${P}sel`,
              value: current.provider,
              'aria-label': t('cfg.provider'),
              // Models belong to a provider, so switching one clears the other.
              onChange: (event) => { edit({ provider: event.target.value, model: '' }) },
            },
              h('option', { value: '' }, t('cfg.pickProvider')),
              ...groups.map((item) => h('option', { key: item.id, value: item.id }, item.name)),
              ...(providerStale
                ? [h('option', { key: '__stale', value: current.provider }, `${current.provider} · ${t('cfg.stale')}`)]
                : []),
            ),
          ),
      )

      const modelField = h('div', { className: `${P}field` },
        h('div', { className: `${P}flab` }, t('cfg.model')),
        manual
          ? h('input', {
            className: `${P}in`,
            value: current.model,
            placeholder: t('cfg.modelHint'),
            'aria-label': t('cfg.model'),
            spellCheck: false,
            onChange: (event) => { edit({ model: event.target.value }) },
          })
          : h('div', { className: `${P}wrap` },
            h('select', {
              className: `${P}sel`,
              value: current.model,
              disabled: chosen === null && !modelStale,
              'aria-label': t('cfg.model'),
              onChange: (event) => { edit({ model: event.target.value }) },
            },
              h('option', { value: '' }, chosen === null ? t('cfg.pickModel') : t('cfg.pickModelReady')),
              ...modelOptions.map((item) => h('option', { key: item.id, value: item.id }, item.name)),
              ...(modelStale
                ? [h('option', { key: '__stale', value: current.model }, `${current.model} · ${t('cfg.stale')}`)]
                : []),
            ),
          ),
      )

      const status = flash === 'ok'
        ? h('span', { className: `${P}stat ${P}ok`, role: 'status', 'aria-live': 'polite' }, t('cfg.saved'))
        : flash === 'err'
          ? h('span', { className: `${P}stat ${P}err`, role: 'status', 'aria-live': 'polite' }, t('cfg.failed'))
          : !maxRoundsValid
            ? h('span', { className: `${P}stat ${P}err`, role: 'status', 'aria-live': 'polite' }, t('cfg.maxRoundsRange'))
            : dirty
              ? h('span', { className: `${P}stat`, role: 'status', 'aria-live': 'polite' }, t('cfg.unsaved'))
              : null

      return h('div', { className: `${P}cfg` },
        h('section', { className: `${P}grp` },
          h('div', { className: `${P}h` }, t('cfg.title')),
          h('div', { className: `${P}field` },
            h('div', { className: `${P}wrap` },
              h('select', {
                className: `${P}sel`,
                value: current.mode,
                onChange: (event) => {
                  edit(event.target.value === 'follow'
                    ? { mode: 'follow', provider: '', model: '' }
                    : { mode: 'custom' })
                },
                'aria-label': t('cfg.title'),
              },
                h('option', { value: 'follow' }, t('cfg.mode.follow')),
                h('option', { value: 'custom' }, t('cfg.mode.custom')),
              ),
            ),
          ),
          h('div', { className: `${P}note` }, t('cfg.mode.followDesc')),
          custom
            ? h('div', { className: `${P}grid` }, providerField, modelField)
            : null,
          custom && !manual ? h('div', { className: `${P}note` }, t('cfg.catalogNote')) : null,
        ),
        h('section', { className: `${P}grp` },
          h('div', { className: `${P}h` }, t('cfg.rhythm')),
          h('div', { className: `${P}field` },
            h('div', { className: `${P}flab` }, t('cfg.maxRounds')),
            h('input', {
              className: `${P}in`,
              type: 'number',
              min: 1,
              max: 256,
              step: 1,
              'aria-label': t('cfg.maxRounds'),
              value: maxRoundsText,
              onChange: (event) => {
                const raw = String(event.target.value ?? '')
                const num = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : current.maxRounds
                edit({
                  maxRoundsText: raw,
                  maxRounds: Number.isInteger(num) && num >= 1 && num <= 256 ? num : current.maxRounds,
                })
              },
            }),
          ),
          h('div', { className: `${P}note` }, t('cfg.maxRoundsDesc')),
        ),
        h('div', { className: `${P}acts` },
          h('button', {
            className: `${P}btn ${P}pri`,
            type: 'button',
            disabled: busy || !dirty || incomplete || !maxRoundsValid,
            onClick: save,
          }, t('cfg.save')),
          h('button', {
            className: `${P}btn`,
            type: 'button',
            disabled: busy || !dirty,
            onClick: revert,
          }, t('cfg.revert')),
          status,
        ),
      )
    })

    return {
      // Only stable base services are required. The model catalog's
      // `remote:<namespace>` (DSH 0.4.0-alpha.1+) and `remote.<namespace>`
      // (older) service names are read lazily through `ctx.get` by
      // catalogApi, so a missing namespace or a host on either side of the
      // separator rename cannot stop this client from loading.
      inject: ['uiConversation', 'slots', 'locale', 'remote'],
      apply(ctx) {
        // Read defensively: the row in the conversation flow must survive a
        // browser bundle where the model catalog namespace is not mounted.
        pluginCtx = ctx
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'goal-iteration: dictionaries')
        ctx.effect(installStyle, 'goal-iteration: stylesheet')

        // No Definition watches the message that opens a round: the round is
        // folded on the Host into the `goal-iteration` projection, so the row
        // below only has to name the turn.

        // The row itself: one round, one line, drawn on the round's `turn/end`.
        // It therefore sits above the next round's header instead of under it —
        // the words read as the sentence that introduces the round below. A
        // user goal turn never shows a row while it is running; the row starts
        // the moment that round ends and the goal begins iterating.
        ctx.uiConversation.events.register({
          kind: 'goal-iteration-end',
          target: 'chat',
          match: {
            'turn/end'(event) {
              const turn = Number(event.data?.turn)
              if (!Number.isFinite(turn)) return null
              return { id: `round-end#${turn}`, role: 'start' }
            },
          },
          // A `turn/end` that no round opened still has to return state here:
          // `undefined` is not "no row", it is a thrown assembly error. The
          // component decides: it looks its turn up in the projection and draws
          // nothing when no round ran. `silent` is kept for the one case the
          // node itself can settle — a turn number the event does not carry.
          start(_context, match) {
            const turn = Number(match.event.data?.turn)
            if (!Number.isFinite(turn)) return { silent: true }
            return { turn }
          },
          update(context) {
            return context.state
          },
          // Where the row lands is decided here, by two fields the chat view
          // reads and nothing else — not by which event started the Context.
          //
          // `anchorSeq` is the sort key of the whole transcript. The host
          // lays a turn out in the seq neighbourhood of its `turn/end` (seq N):
          //   header strip   turn/start.seq - 0.1   (groupTree 'turn')
          //   max-tokens     N + 0.05
          //   footer 已完成  N + 0.1                 (groupTree 'turn')
          //   this row       N + 0.2                 (groupTree 'turn')
          // so the row reads after the round's own footer and before the next
          // round's header. A node without it sorts on `undefined` — NaN — and
          // lands wherever the comparator happens to leave it.
          //
          // `groupTree: 'turn'` keeps the row *in* its turn but *outside* the
          // turn's process disclosure. Without it the node joins the step run
          // around it: it is folded with the tools when the turn collapses and
          // sits under the header strip next to the process rows.
          buildViewNode(context) {
            const state = context.state
            if (state === undefined || state.silent === true) return null
            if (!Number.isFinite(Number(state.turn))) return null
            return {
              key: context.key,
              kind: 'goal-iteration-divider',
              id: context.id,
              target: 'chat',
              anchorSeq: Number(context.start?.event?.seq ?? 0) + ROW_SEQ_OFFSET,
              location: context.start?.location ?? { kind: 'unresolved' },
              groupTree: 'turn',
              // The view layer treats a node without `visible` as hidden without
              // ever complaining; every row of this plugin carries it.
              visibility: 'visible',
              // The turn is all the node says. Which goal it belongs to, what it
              // was aimed at, how it ended and what the audit decided are read
              // from the `goal-iteration` projection by the component, so a node
              // never carries a stale copy of a fact the Host already folds.
              data: { turn: Number(state.turn) },
            }
          },
        })

        ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
          name: 'conversation.chat.node',
          key: 'goal-iteration-divider',
          locale: NS,
        }, Divider))

        // The row in Plugins gains a configure control that opens this page,
        // headed by the plugin's own title and description.
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: ROW_KEY,
          locale: NS,
        }, SettingsCard))
      },
    }
  },
})
