// Continuity: what una is handed at every start, how her mind is written down while she works, and what
// stops the two known ways she "forgets" — a boot file cut silently, and a conversation reset she never
// re-read after. Pure helpers (no I/O) so every rule here is unit-tested; server.mjs wires them.
// Added 17 Dec 2026 after reading every hub thread since September (the person: "fix everything").

const KB = 1024;
const bytesOf = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');

/** Per-file boot budgets (bytes). A file over its budget is never cut silently: see bootFile. */
export const BOOT_BUDGET = {
  'mind/workload.md': 48 * KB,
  'mind/agreement.md': 8 * KB,
  'mind/standing-rules.md': 28 * KB, // never cut (keep: 'all'); over budget = loud marker + the server nags until it is condensed
  'mind/persona.md': 8 * KB,
  'cards/INDEX.md': 8 * KB,
  'mind/project-map.json': 24 * KB,
  plan: 24 * KB, // each plan file of a focus task
};
export const RULES_FILE = 'mind/standing-rules.md';
export const RULES_BUDGET = BOOT_BUDGET[RULES_FILE];

/** The first `bytes` of text, cut back to a line end, never mid-character. */
function headBytes(text, bytes) {
  const buf = Buffer.from(String(text), 'utf8');
  if (buf.length <= bytes) return String(text);
  const s = buf.subarray(0, Math.max(0, bytes)).toString('utf8').replace(/�+$/, '');
  const nl = s.lastIndexOf('\n');
  return nl >= s.length / 2 ? s.slice(0, nl) : s;
}

/**
 * A boot file as una reads it. Whole when within its budget. Over budget:
 *  - keep 'all'  → still whole, with a loud OVER-BUDGET marker on top (used for the rules: a rule is never dropped by a cut);
 *  - keep 'head' → the first part, with a loud CUT marker on top AND at the bottom saying what was left out and where it is.
 * Nothing is ever truncated without a marker the model can read. Returns { text, bytes, cut, over }.
 */
export function bootFile(text, rel, { limit = BOOT_BUDGET[rel] ?? 40 * KB, keep = 'head' } = {}) {
  const body = String(text ?? '');
  const bytes = bytesOf(body);
  if (bytes <= limit) return { text: body, bytes, cut: false, over: false };
  const kb = (n) => `${Math.round(n / KB)} KB`;
  if (keep === 'all') {
    const marker = `<over-budget file="${rel}" size="${kb(bytes)}" budget="${kb(limit)}">This file is over its boot budget. It is loaded WHOLE below (nothing dropped), but it must be condensed: merge rules that say the same thing, drop superseded ones, keep her words short. Do that in your first idle turn, never add to it until it fits.</over-budget>\n`;
    return { text: marker + body, bytes, cut: false, over: true };
  }
  const kept = headBytes(body, limit);
  const lines = body.split('\n').length - kept.split('\n').length;
  const marker = `<cut file="${rel}" kept="${kb(bytesOf(kept))} of ${kb(bytes)}" left-out="${lines} lines">The END of this file is NOT below. Read the rest from ${rel} before answering anything it may cover.</cut>`;
  return { text: `${marker}\n${kept}\n${marker}`, bytes, cut: true, over: true };
}

/** The plan files a card names: `plan` is a hub-relative path or a list of them. Only plans of focus cards boot. */
export function planFilesOf(cards, { focusOnly = true } = {}) {
  const out = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || (focusOnly && c.focus !== true)) continue;
    const plans = Array.isArray(c.plan) ? c.plan : c.plan ? [c.plan] : [];
    for (const p of plans) {
      const rel = String(p || '').trim().replace(/^\/+/, '');
      if (rel && !rel.includes('..')) out.push({ card: String(c.title || c.name || ''), name: String(c.name || ''), rel });
    }
  }
  return out;
}

/**
 * The <plans> block of the boot: every focus card's plan file, whole or head-cut with a loud marker. A focus card with no
 * plan file is named so she writes one; a named file that does not exist is named so she notices.
 * read(rel) → text or null.
 */
export function plansBlock(cards, read, { limit = BOOT_BUDGET.plan } = {}) {
  const focus = (Array.isArray(cards) ? cards : []).filter((c) => c && c.focus === true);
  const files = planFilesOf(cards);
  const parts = [];
  const missing = [];
  for (const f of files) {
    const text = read(f.rel);
    if (text == null) { missing.push(`${f.rel} (named by "${f.card}", file not found)`); continue; }
    const b = bootFile(text, f.rel, { limit, keep: 'head' });
    parts.push(`=== plan: ${f.rel} — for "${f.card}" ===\n${b.text}`);
  }
  const noPlan = focus.filter((c) => !planFilesOf([c]).length).map((c) => String(c.title || c.name || ''));
  const head = '<plans>THE PLAN of each focus task is below. It is the spec you work from: never re-decide what it settles, never deviate from it without her word, and when a plan changes with her agreement, update ITS FILE in the same turn (the card\'s "plan" field names it).';
  const notes = [];
  if (noPlan.length) notes.push(`Focus tasks with NO plan file yet (write one in mind/plans/ from what is already agreed, put its path in the card's "plan" field): ${noPlan.join('; ')}.`);
  if (missing.length) notes.push(`Plan files named but missing: ${missing.join('; ')}.`);
  return `${head}${notes.length ? `\n${notes.join('\n')}` : ''}${parts.length ? `\n\n${parts.join('\n\n')}` : '\n(no plan files loaded)'}\n</plans>`;
}

/** One line for the log and the boot: each file's size against its budget; names the ones over. */
export function bootCheck(entries) {
  const kb = (n) => `${Math.round((n / KB) * 10) / 10}k`;
  const over = entries.filter((e) => e.over || e.cut);
  const total = entries.reduce((n, e) => n + (e.bytes || 0), 0);
  const line = entries.map((e) => `${e.rel} ${kb(e.bytes)}${e.cut ? ' CUT' : e.over ? ' OVER' : ''}`).join(' · ');
  return { over: over.map((e) => e.rel), total, text: `<boot-check total="${kb(total)}">${line}${over.length ? ` — OVER BUDGET: ${over.map((e) => e.rel).join(', ')}` : ' — all within budget'}</boot-check>` };
}

// ── write-down checkpoints and the reset she must re-read after ───────────────────────────────────────────────
export const CHECKPOINT_EVERY = 120000; // tokens of growth between hidden write-downs
export const CHECKPOINT_IDLE_MS = 45 * 1000; // quiet for this long (no message, no worker event) before one runs

/** Should a hidden checkpoint turn run now? Only between turns, on a quiet moment, never while rotating or with input waiting. */
export function checkpointDue({ ctx = 0, lastCheckpointCtx = 0, every = CHECKPOINT_EVERY, turnActive = false, rotating = false, hidden = false, pendingInput = 0, sinceActivityMs = Infinity, idleMs = CHECKPOINT_IDLE_MS, hasConversation = true } = {}) {
  if (!hasConversation || rotating || hidden || turnActive) return false;
  if (pendingInput > 0) return false;
  if (ctx - lastCheckpointCtx < every) return false;
  return sinceActivityMs >= idleMs;
}

export const CHECKPOINT_PROMPT = `<checkpoint>Hidden turn; the person will not see it and must not be answered here. Write the mind down NOW so nothing from this conversation lives only in it: (1) mind/workload.md rewritten in place to the current truth, newest at the top; (2) the plan file of each focus task updated with anything agreed since (the card's "plan" field names it); (3) decisions she made since the last write-down appended to mind/decisions.md with their reasons; (4) a rule ONLY if she stated one with rule words ("rule", "always", "never", "from now on", "standing") — merged into mind/standing-rules.md, never a duplicate, never over its budget; thinking-out-loud and examples are notes in decisions.md marked "(said, not decided)", not rules. Then reply with exactly one word: noted.</checkpoint>`;

/** The hidden prompt after the runtime compacted the conversation: the mind and plans again, verbatim, and a re-read order. */
export function afterCompactionPrompt({ mind = '', plans = '', openWork = '' } = {}) {
  return `<after-compaction>Hidden turn; the person will not see it. The runtime just COMPACTED this conversation into a summary, and summaries lose specifics: exact wording, the order of a plan, what she said was NOT decided. Your mind and the focus plans are attached again below; they outrank the summary wherever they differ. Read them now, then re-read mind/workload.md and each focus plan file from disk before your next answer about state or plan. Do not mention this to the person. Reply with exactly one word: reloaded.
${mind}
${plans}
${openWork}
</after-compaction>`;
}

// ── the rules file has a hard cap: an edit that would push it over its budget is refused ─────────────────────
/** Is this tool call a write to the rules file? */
export function isRulesWrite(toolName, toolInput, hubDir) {
  if (toolName !== 'Edit' && toolName !== 'Write' && toolName !== 'MultiEdit') return false;
  const p = String(toolInput?.file_path || '');
  return p.endsWith(`/${RULES_FILE}`) && (!hubDir || p.startsWith(hubDir));
}
/** The size the rules file would have after this Edit/Write, from its current text. */
export function sizeAfterEdit(toolName, toolInput, currentText) {
  const cur = String(currentText ?? '');
  if (toolName === 'Write') return bytesOf(toolInput?.content);
  if (toolName === 'MultiEdit') {
    let t = cur;
    for (const e of toolInput?.edits || []) t = e?.replace_all ? t.split(String(e.old_string ?? '')).join(String(e.new_string ?? '')) : t.replace(String(e?.old_string ?? ''), () => String(e?.new_string ?? ''));
    return bytesOf(t);
  }
  const oldS = String(toolInput?.old_string ?? ''), newS = String(toolInput?.new_string ?? '');
  if (!oldS) return bytesOf(cur) + bytesOf(newS);
  const n = toolInput?.replace_all ? cur.split(oldS).length - 1 : (cur.includes(oldS) ? 1 : 0);
  return bytesOf(cur) + n * (bytesOf(newS) - bytesOf(oldS));
}
/** { ok } or { ok:false, reason } for a write to the rules file. Shrinking is always fine; growing past the budget is not. */
export function rulesWriteVerdict(toolName, toolInput, currentText, budget = RULES_BUDGET) {
  const before = bytesOf(currentText);
  const after = sizeAfterEdit(toolName, toolInput, currentText);
  if (after <= budget || after <= before) return { ok: true, before, after };
  return {
    ok: false, before, after,
    reason: `the rules file would be ${Math.round(after / KB)} KB, over its ${Math.round(budget / KB)} KB budget — the boot reads it whole, so it never grows past that. Merge the new rule into the one it refines, or drop a superseded one in the same edit; a rule is written only when she said it with rule words (rule / always / never / from now on)`,
  };
}

// ── worker briefs that push, open or close PRs, or touch tickets, carry the action checklist deterministically ─
export const ACTION_RE = /\b(push(?:es|ed|ing)?|pull request|\bPRs?\b|draft|mark(?:ed|ing)? (?:it |the pr )?ready|ready for review|close (?:the |it |#)|closing|reopen|merge|linear|ticket|issue|holocron|release)\b/i;
export const ACTION_MARK = '\n\n--- Before any push, PR, close or ticket action (from the hub; not optional) ---\n';
export const ACTION_CHECKLIST = `1. Size rechecked after EVERY commit (fixes included) against the repo's limit, with the number in your report; a commit that would cross it is NOT pushed — report the split instead.
2. PR title and description updated FIRST, then the push; description says what the PR does now.
3. Commits clean: 1–3 commits per PR, built fresh from origin/main, never stacked on another PR's branch, review fixes folded in before the first push; after that, one fix commit per bot round at most.
4. Every PR attached to its ticket when it opens (the repo does not do it alone); the ticket key in the title.
5. NEVER another PR's number in titles, bodies, comments, commits or close notes.
6. Never close a PR without the person's explicit ok on that exact PR; confirm which PRs before closing any; at most two PRs open at a time in other teams' repos.
7. Never push to main/master, never force-push, never merge: those are hers.
8. Tell una the exact state at the end (PR number, head commit, size, checks), so she can verify on GitHub herself.`;
/** Does this brief lead to a push / PR / close / ticket action? */
export function isActionBrief(prompt, description = '') {
  return ACTION_RE.test(`${description}\n${prompt}`);
}
/** The brief with the action checklist (and the hub's review checklist card, when given) appended once. */
export function withActionChecklist(prompt, { reviewChecklist = '' } = {}) {
  const p = String(prompt || '');
  if (p.includes(ACTION_MARK)) return p;
  const card = reviewChecklist ? `\n\n--- Review checklist (cards/review-checklist.md) ---\n${String(reviewChecklist).trim()}\n` : '';
  return `${p}${ACTION_MARK}${ACTION_CHECKLIST}${card}`;
}

// ── steering: a message sent while she is answering interrupts the reply and is folded in, with what she was doing ──
const tail = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `…${t.slice(-n)}` : t; };
/**
 * The note that rides the person's next message after an interrupt. `how`: 'sent' (they typed while she was answering)
 * or 'stopped' (they pressed Escape, then wrote). answering = the message she was answering; doing = her last activity line;
 * said = what she had already said in that reply. '' when there is nothing to carry.
 */
export function steerNote({ how = 'sent', answering = '', doing = '', said = '' } = {}) {
  if (!answering && !doing && !said) return '';
  const what = answering ? `your reply to "${tail(answering, 240)}"` : 'your reply';
  const where = [doing ? `you were ${doing}` : '', said ? `you had already said: "${tail(said, 400)}"` : ''].filter(Boolean).join('; ');
  if (how === 'muted') {
    // Escape while workers ran: the turn was NOT interrupted (that kills every worker); only the window stopped showing it
    return `<interrupted>The person pressed Stop on ${what}${where ? ` (${where})` : ''} and this is their next message. Because workers were running, nothing was cut: your turn finished on its own, but nothing you said after the Stop was shown to them. Take the new message first; repeat only what they still need from what they did not see. Workers you launched are still running.</interrupted>\n`;
  }
  const lead = how === 'stopped'
    ? `The person stopped ${what}${where ? ` (${where})` : ''} and this is their next message.`
    : `The person sent this WHILE you were composing ${what}${where ? ` (${where})` : ''}; that reply was cut there.`;
  return `<interrupted>${lead} Continue with BOTH in mind: take the new message into account first, finish only what still matters from the earlier one, never restart from scratch and never repeat what you already said. Workers you launched are still running.</interrupted>\n`;
}

// ── which model a worker gets when the brief names none ──────────────────────────────────────────────────────
/** Her rule (16 Dec 21:48): building, setup and lookups on Sonnet; design and hard calls on Fable; reviews and checks on Opus. */
export const MODEL_FOR = { reader: 'opus', builder: 'opus', reviewer: 'opus', expert: 'opus' }; // 24 Dec: a worker or helper that names no model runs on Opus (the Sonnet default kept beating her "Opus only")
export const REVIEW_RE = /\b(review|reviewer|safety check|merge-safety|safe to merge|verify|verification|audit|holocron|behaviour pass|behavior pass|qa pass|check (?:the|this|every|all) (?:pr|diff|code|result))\b/i;
/** The model a worker should run on: the brief's own, else by agent kind, else by what the brief is for. */
export function workerModelFor(toolInput) {
  if (toolInput?.model) return toolInput.model;
  const t = toolInput?.subagent_type;
  if (t && MODEL_FOR[t]) return MODEL_FOR[t];
  return 'opus'; // 24 Dec: untyped helpers fell through to Sonnet here; everything without a model runs on Opus
}

// ── safety net: an interrupt of her turn can kill background workers (18 Dec 2026, five times in one day) ─────────
// The server no longer interrupts while workers run, but if an interrupt ever happens anyway, each worker that was
// running is checked: the CLI writes "[Request interrupted by user" as the last line of a worker it killed.
export const INTERRUPTED_MARK = /\[Request interrupted by user/;
/** The folder the CLI names after a working directory ("/Users/a/10x" → "-Users-a-10x"). */
export const cwdSlug = (cwd) => String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');
/**
 * Workers that died to an interrupt. `running` = [[taskId, entry]] snapshotted just before the interrupt;
 * `tailOf(taskId)` returns the end of that worker's output file ('' when none). Pure: the caller does the reading.
 * Returns [{ id, task, model, started, diedAt }].
 */
export function diedOnInterrupt(running, tailOf, at = Date.now()) {
  const died = [];
  for (const [id, w] of Array.isArray(running) ? running : []) {
    if (!id || (w && w.shown === false)) continue;
    let end = '';
    try { end = String(tailOf(id) || ''); } catch {}
    if (INTERRUPTED_MARK.test(end)) died.push({ id, task: w?.task || '', model: w?.model || '', started: w?.started || 0, diedAt: at });
  }
  return died;
}
