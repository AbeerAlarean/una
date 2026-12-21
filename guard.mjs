// Guards: the person's decisions enforced in code, so they hold under load instead of living only in a rules file.
// Pure helpers (no I/O); server.mjs wires them into the fence, the turn loop and the supervisor clock.
// Added 21 Dec 2026 after a day where una claimed a proof that never ran, acted on a question, let a Sonnet builder
// make UI decisions, spawned junk cards from mistyped tags and left a focus task idle with nobody noticing.

const lc = (s) => String(s ?? '').toLowerCase();

// ── 1. a question gets an answer, never an action ──────────────────────────────────────────────────────────
const QUESTION_START = /^\s*(?:and\s+|so\s+|okay,?\s+|ok,?\s+|but\s+|just\s+|wait,?\s+)*(?:what|which|why|how|is|are|was|were|can|could|should|would|will|do|does|did|where|when|who|give me|tell me|show me|explain|have you|has it|any)\b/i;
const GO_WORDS = /\b(proceed|go ahead|go for it|do it|do this|just do|fix (?:it|this|them)|build (?:it|this|them)|create (?:it|the|a)|raise (?:it|the|a)|push(?: it)?\b|make (?:it|the)|start (?:it|the|on)|continue|carry on|apply|implement|let'?s (?:do|go|build|fix|raise|create|start|proceed|make|add|remove|update|change)|yes,? (?:do|go|proceed|please)|go$|^go\b|^yes$)/im;
/** Is the person's message only asking (a question to answer), with no instruction to act? */
export function isQuestionOnly(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  // sentence by sentence: a go-word inside a question ("should we raise the PR?") is still a question; one outside it is an order
  const sentences = t.split(/(?<=[.?!])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const isQ = (s) => /\?\s*$/.test(s) || QUESTION_START.test(s);
  if (sentences.some((s) => !isQ(s) && GO_WORDS.test(s))) return false;
  if (sentences.length === 1 && GO_WORDS.test(t) && !/\?\s*$/.test(t) && !QUESTION_START.test(t)) return false;
  return sentences.some(isQ);
}
const CHANGES = /\b(push|merge|branch|deploy|revert|roll ?back|close (?:the |#|pr)|delete|remove|create (?:a |the )?(?:pr|branch|ticket|issue)|open (?:a |the )?pr|raise (?:a |the )?pr|mark (?:it |the pr )?ready|publish|unpublish|commit|reset|migrat|send|post (?:to|in|on)|ticket)\b/i;
/** A brief that changes something outside the hub (not a read-only look). */
export function changesSomething(toolInput) {
  const t = toolInput?.subagent_type;
  if (t === 'reader' || t === 'reviewer') return false;
  return CHANGES.test(`${toolInput?.description || ''}\n${toolInput?.prompt || ''}`);
}
export const QUESTION_REASON = 'the person\'s latest message is a QUESTION, so it gets an answer, not an action: answer it first from checked facts and wait for their go before anything that pushes, creates, closes, deploys or deletes (readers and reviewers may still run to find the answer)';

// ── 2. UI work is designed by an Opus expert before anyone builds it ──────────────────────────────────────────
const UI_WORDS = /\b(ui|ux|layout|spacing|padding|margin|font|colou?r|css|style|styling|design|screen|button|icon|logo|badge|pill|card|table|column|header|modal|dialog|panel|tooltip|responsive|mobile|phone view|alignment|align|look)\b/i;
export const DESIGN_MARK = /design decided\s*:/i;
/** A builder brief that changes something the person will see, without a design an expert already decided. */
export function uiNeedsExpert(toolInput) {
  const t = toolInput?.subagent_type;
  if (t === 'expert' || t === 'reviewer' || t === 'reader') return false;
  const text = `${toolInput?.description || ''}\n${toolInput?.prompt || ''}`;
  return UI_WORDS.test(text) && !DESIGN_MARK.test(text);
}
export const UI_REASON = 'this brief changes something the person will see, so an Opus UI/UX expert designs it first (subagent_type "expert"); then brief the builder with the expert\'s decisions under a line "Design decided:" — a builder applies a design, it never makes one';

// ── 3. a worker's [tag] must name an existing card ─────────────────────────────────────────────────────────────
const norm = (s) => lc(s).replace(/[^a-z0-9]+/g, ' ').trim();
/** null when fine; the deny reason when the brief's [tag] matches no card. Untagged briefs pass (no junk card is made either way). */
export function tagVerdict(description, cards, matchCard) {
  const m = String(description || '').match(/^\s*\[([^\]]{2,60})\]/);
  if (!m) return null;
  const tag = m[1].trim();
  if (matchCard(cards, tag)) return null;
  const names = (Array.isArray(cards) ? cards : []).filter((c) => c && c.stage !== 'merged').map((c) => c.name || c.title).filter(Boolean).slice(0, 12);
  return `the tag [${tag}] matches no card, and a mistyped tag no longer makes a new card: tag the worker with its card's exact name (${names.map((n) => `[${n}]`).join(', ') || 'no cards yet'}), or add the card first if this is truly new work the person agreed`;
}

// ── 4. at most two focus tracks ─────────────────────────────────────────────────────────────────────────────────
export const MAX_FOCUS = 2;
/** The deny reason when this write would leave more than MAX_FOCUS focus cards in main-tasks.json; null otherwise. */
export function focusVerdict(newText) {
  let tasks;
  try { tasks = JSON.parse(String(newText)); } catch { return null; } // a half-written file is not ours to judge
  if (!Array.isArray(tasks)) return null;
  const n = tasks.filter((t) => t && t.focus === true && !['merged', 'done'].includes(String(t.stage))).length;
  return n > MAX_FOCUS ? `this would put ${n} tasks in focus; at most ${MAX_FOCUS} are worked at once so none is dropped. Move the rest to pending (focus:false) in priority order` : null;
}
/** The text main-tasks.json would have after this Edit/Write. */
export function textAfter(toolName, toolInput, current) {
  if (toolName === 'Write') return String(toolInput?.content ?? '');
  const cur = String(current ?? '');
  const o = String(toolInput?.old_string ?? '');
  const n = String(toolInput?.new_string ?? '');
  if (!o) return cur + n;
  return toolInput?.replace_all ? cur.split(o).join(n) : cur.replace(o, () => n);
}

// ── 5. the supervisor: no focus task sits idle ─────────────────────────────────────────────────────────────────
export const IDLE_MS = 10 * 60 * 1000;
export const NUDGE_EVERY_MS = 20 * 60 * 1000;
const WAITING_STATES = new Set(['needs-you', 'blocked', 'waiting']);
/**
 * Focus cards that are moving (not waiting on the person or others) yet have no worker tagged to them. One nudge per card
 * per NUDGE_EVERY_MS, and only when una herself is quiet. → the cards to nudge.
 */
export function idleFocus({ cards = [], runningTags = [], matchCard, now = Date.now(), lastNudge = {}, quietMs = 0, busy = false }) {
  if (busy || quietMs < IDLE_MS) return [];
  const out = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || c.focus !== true || ['merged', 'done'].includes(String(c.stage))) continue;
    if (WAITING_STATES.has(String(c.state))) continue;
    const name = c.name || c.title;
    if (runningTags.some((tag) => matchCard([c], tag))) continue;
    if (now - (lastNudge[name] || 0) < NUDGE_EVERY_MS) continue;
    out.push(c);
  }
  return out;
}
export function supervisorNote(cards) {
  const list = cards.map((c) => `"${c.title || c.name}"${c.line ? ` (card says: ${String(c.line).slice(0, 80)})` : ''}`).join('; ');
  return `<supervisor>Hidden check from the server; the person does not see it. These focus tasks are marked moving but no worker is on them and you are quiet: ${list}. For each one, right now: continue its plan from its plan file (launch the next step), OR, if it truly waits on the person or someone else, set its card state to needs-you or waiting with the reason in its line. Never leave a focus task marked moving with nothing running. Reply in one line saying what you started or why it waits.</supervisor>`;
}

// ── 6. claims are audited against evidence ─────────────────────────────────────────────────────────────────────
export const CLAIM_RE = /\b(safe to merge|is safe\b|proven|proves\b|verified|confirmed on (?:real|production)|checked on production|works on production|real (?:data|numbers)|tested end to end|all (?:tests|checks) pass|ready to merge|is live|deployed|fixed and (?:checked|proven))\b/i;
export function hasClaim(text) { return CLAIM_RE.test(String(text ?? '')); }
/** The prompt for the one-shot Opus auditor. */
export function auditPrompt({ claim, evidence }) {
  return `You audit an assistant's claim to its user before the user relies on it. You have no tools. Judge ONLY from the evidence below.

CLAIM (what the assistant just told the user):
"""${String(claim).slice(0, 4000)}"""

EVIDENCE (the reports and check files the claim must rest on):
"""${String(evidence).slice(0, 12000)}"""

Audit only NEW claims the assistant makes as current fact about work it did or checked: something is safe, proven, verified, tested, passing or live. Recounting what the user did or decided, restating a plan, a hold or a known problem, and saying something is NOT yet proven are not claims; ignore them. Is every new claim backed by the evidence? A claim of proof on real or production data needs evidence that real data was actually used. A claim the evidence contradicts or does not show is UNBACKED.
Answer with JSON only: {"backed": true|false, "unbacked": ["short claim", ...], "why": "one plain sentence"}`;
}
/** Parse the auditor's reply; anything unreadable counts as backed (the audit never blocks on its own failure). */
export function parseAudit(text) {
  const m = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return { backed: true };
  try {
    const j = JSON.parse(m[0]);
    return { backed: j.backed !== false, unbacked: Array.isArray(j.unbacked) ? j.unbacked.map(String).slice(0, 5) : [], why: String(j.why || '') };
  } catch { return { backed: true }; }
}
export function auditNote(a) {
  return `<audit>An independent Opus check of your last message found claims the evidence does not back: ${a.unbacked.map((u) => `"${u}"`).join('; ') || 'see why'}. Why: ${a.why} Tell the person in ONE line, straight away, what is actually proven and what is not yet, then get the missing proof (a reader or reviewer) before saying it again.</audit>`;
}

// ── 7. a status-only reply nobody asked for is not shown ────────────────────────────────────────────────────────
export function isEmptyStatus(text) {
  const t = String(text ?? '').trim();
  const m = t.match(/^no change(?: since [^.\n]{0,40})?\.?(?:\s+(.{0,180}))?$/is);
  return !!m && (!m[1] || /\bstill\b/i.test(m[1])) && t.length < 240;
}
