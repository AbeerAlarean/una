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
  if (BUGFIX_RE.test(text)) return false; // a bug or review fix is not new design (23 Dec: the brand-click hold)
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

EVIDENCE (what her own checks returned this turn, the workers running right now, recent reports and check files):
"""${String(evidence).slice(0, 16000)}"""

Two kinds of claim matter. (1) Something is safe, proven, verified, tested, passing or live: her own checks this turn (GitHub, a page she loaded, a command she ran) count as evidence. (2) Something is running, keeps going, is being done, or she will do it now: it must appear in the RUNNING WORKERS list or have been launched this turn; a thing said to be running that nothing is running is UNBACKED, and that is the most important miss to catch.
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
  if (m && (!m[1] || /\bstill\b/i.test(m[1])) && t.length < 240) return true;
  // 24 Dec: "still running", "isn't ready yet", "now the card…": progress nobody asked for. Never a line that reports
  // something done, blocked, needing the person, or gone wrong.
  if (t.length > 300) return false;
  if (/\b(merged|is live|are live|done|finished|ready on|ready for you|passed|blocked|need(?:s)? you|your call|your go|failed|broke|error|stuck|wrong)\b/i.test(t)) return false;
  return /\b(still (?:running|going|in progress|being|working|waiting)|(?:isn't|is not|aren't|are not) ready yet|is running now|keeps? (?:going|running)|once (?:it|they) finish(?:es)?|when (?:it|they) finish(?:es)?|is in its (?:final|last))\b/i.test(t)
    || /^now (?:the|i'm|i am|updating|writing|checking)\b/i.test(t);
}

// ── 8. approved work never waits on a question (22 Dec) ─────────────────────────────────────────────────────────
/** The brief's [tag] names a focus card that carries a plan: work the person already approved, so a later question never holds it. */
export function underApprovedPlan(description, cards, matchCard) {
  const m = String(description || '').match(/^\s*\[([^\]]{2,60})\]/);
  if (!m) return false;
  const c = matchCard(cards, m[1].trim());
  return !!(c && c.focus === true && c.plan && !['needs-you', 'blocked'].includes(String(c.state)));
}

// ── 9. a worker waits for its own helpers (22 Dec: a lead ended while its 8 reviews ran; their results reached no one) ──
export const HELPERS_REASON = 'a worker waits for its own helpers: launch them with run_in_background:false (several in one message still run side by side). A helper left in the background reports to a lead that may have ended, and its result is lost';

// ── 10. nothing she hears is lost, and every topic stays visible ────────────────────────────────────────────────
export function missedNote(tasks) {
  return `<missed>These workers finished while you were writing your notes down, so the person has not heard about them: ${tasks.map((t) => `"${t}"`).join('; ')}. Read each one's result, tell the person what is new in one line each, and launch the next step of its plan.</missed>`;
}
export function orphanNote(task, outputFile) {
  return `<orphan>A helper finished after the worker that launched it had already ended, so nobody has its result: "${task}"${outputFile ? ` (its full result: ${outputFile})` : ''}. Read it now and continue that work: relaunch the lead or the next step of the plan. Tell the person in one line only if something changed for them.</orphan>`;
}
export function meanwhileNote(tasks) {
  return `<meanwhile>Since the person's last message, these workers finished: ${tasks.map((t) => `"${t}"`).join('; ')}. After answering their message, add ONE short "Meanwhile" line covering what moved (merged, raised, blocked, needs them). Leave out anything you already told them, and skip the line if nothing is left.</meanwhile>`;
}

// ── 11. "it's running" must be true ─────────────────────────────────────────────────────────────────────────────
export const RUNNING_RE = /\b(keeps? going|keep running|running now|is running|are running|is being \w+|are being \w+|going up now|is going up|I've (?:re)?started|I've just (?:re)?started|I'll (?:push|raise|start|check|send|run|fix|merge|mark)|overnight until)\b/i;
export function needsAudit(text) { return hasClaim(text) || RUNNING_RE.test(String(text ?? '')); }

// ── 12. speak only when it matters, and only what is checked (23 Dec) ───────────────────────────────────────────
// Her draft for a turn is held, never streamed. One Opus pass decides BEFORE the person sees anything: is it worth their
// attention, and is every fact in it backed by what she actually checked? Unchecked facts go back to her (hidden) to check
// first; noise is dropped. The person never reads a correction, because nothing wrong was sent.
export function speakPrompt({ draft, personAsked, evidence, final = false }) {
  return `You are the last check before a busy person reads a message from their assistant. They hold five topics at once; every needless line costs them. You have no tools; judge only from what is below.

THE PERSON'S LATEST MESSAGE${personAsked ? ' (still waiting for an answer)' : ' (already answered; this draft was NOT asked for)'}:
"""${String(personAsked || '').slice(0, 3000)}"""

THE ASSISTANT'S DRAFT:
"""${String(draft).slice(0, 6000)}"""

WHAT THE ASSISTANT KNOWS (the recent conversation, her notes, her own looks this session, the workers running now, recent worker reports):
"""${String(evidence).slice(0, 30000)}"""

Decide two things.
1. SEND. If the person is waiting for an answer: send, but only the answer to their message, plus at most ONE line about another topic if something there is done, blocked on them, or went wrong for them. If nobody asked: send only if it tells them something is done (merged, live, sent), blocked and only they can unblock it, a decision only they can make, or a problem that affects them. Progress steps, "still running", "no change", "I checked…", "updating the cards", plans restated, repeats of what they were already told: never send.
2. CHECKED (only if you would send). List the claims about how things stand RIGHT NOW that the evidence does not show or contradicts: something is done, merged, live, passing, running, ready, sent, on the clipboard, "checked just now", or what a file, plan or page currently says. Facts from the conversation or her notes (IDs, what someone asked, earlier decisions, how something works) are fine unless the evidence contradicts them. Her own plans and what she is about to do are fine. A worker's report counts for what its output shows, not for what it merely asserts about a plan, a file or production.

${final ? 'THIS IS THE FINAL PASS: the assistant already had one round to check. In "text", remove every unchecked statement, or where the person needs it, keep it marked plainly as "not checked".\n' : ''}Answer JSON only: {"send": true|false, "unchecked": ["short statement", ...], "text": "the message to send: the draft trimmed to what passes rule 1, in the assistant's own words, nothing added; empty when send is false"}`;
}
/** → { send, unchecked[], text }. Unreadable → send the draft when the person is waiting, else drop it (never lose an answer, never add noise). */
export function parseSpeak(out, { draft, waiting }) {
  const m = String(out ?? '').match(/\{[\s\S]*\}/);
  try {
    const j = JSON.parse(m[0]);
    const unchecked = Array.isArray(j.unchecked) ? j.unchecked.map(String).filter(Boolean).slice(0, 6) : [];
    const send = waiting ? true : j.send === true;
    const text = String(j.text || '').trim() || (send ? String(draft).trim() : '');
    return { send, unchecked, text };
  } catch {
    return { send: !!waiting, unchecked: [], text: waiting ? String(draft).trim() : '' };
  }
}
export function verifyNote(unchecked) {
  return `<verify>Your last message was NOT sent: it states things you have not checked: ${unchecked.map((u) => `"${u}"`).join('; ')}. Check each one now at its source (GitHub, the file, the page, the running workers; a worker's word is not enough), then write the message again with only checked facts. Anything you cannot check: leave it out, or say plainly it is not checked. The person has seen nothing of it.</verify>`;
}
/** A brief that fixes a bug or a reviewer's finding is not new design: it never needs an expert first. */
export const BUGFIX_RE = /\b(bug|must-fix|regression|broken|review (?:point|finding|fix)|holocron|reviewer|fix (?:the|a|its) (?:bug|crash|error|failing))\b/i;

// ── 13. merging (24 Dec): she merges an approved PR herself, inside these guardrails ─────────────────────────────
// The person's rules: a human approved it; it's really safe (nothing live changes unless that is the PR's purpose; it
// relies on no setting nobody has configured yet). The server checks what it can see on GitHub; the safety judgement is
// hers, written in the PR's check file. Anything that relies on someone else, she leaves for the person to merge.
/** → { pr, repo } from a single `gh pr merge` command, or { why } when the command is not one plain merge. */
export function parseMerge(cmd) {
  const c = String(cmd || '').trim();
  if (!/\bgh\s+pr\s+merge\b/.test(c)) return null;
  if (/[;&|`$]|\n/.test(c)) return { why: 'a merge runs as one plain command on its own: `gh pr merge <number> --repo owner/name --squash` (nothing chained)' };
  if (/--admin\b/.test(c)) return { why: 'never merge with admin rights: that skips a required review. Leave it for the person' };
  const url = c.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/);
  const repoFlag = c.match(/(?:--repo|-R)\s+([\w.-]+\/[\w.-]+)/);
  const num = c.match(/\bmerge\s+#?(\d+)\b/);
  const pr = url ? url[2] : num ? num[1] : null;
  const repo = url ? url[1] : repoFlag ? repoFlag[1] : null;
  if (!pr || !repo) return { why: 'name the PR and the repo exactly: `gh pr merge <number> --repo owner/name`' };
  return { pr, repo, auto: /--auto\b/.test(c) };
}
const BOT = (login, type) => /\[bot\]$|bot$/i.test(String(login || '')) || String(type || '') === 'Bot';
/** GitHub's view of the PR (gh pr view --json …) → null when it may merge, else the reason. */
export function mergeVerdict(v, { auto = false } = {}) {
  if (!v) return 'could not read the PR from GitHub, so it cannot be checked: leave it for the person';
  if (v.isDraft) return 'it is still a draft';
  if (v.state && v.state !== 'OPEN') return `it is ${String(v.state).toLowerCase()}, not open`;
  const humanApproved = (v.reviews || []).some((r) => r.state === 'APPROVED' && !BOT(r.author?.login, r.author?.__typename));
  if (!humanApproved) return 'no person has approved it yet (a bot approval does not count): wait for a human approval, or leave it for the person';
  if (v.reviewDecision === 'CHANGES_REQUESTED') return 'a reviewer requested changes';
  if (v.mergeable === 'CONFLICTING') return 'it has conflicts with its base';
  const checks = v.statusCheckRollup || [];
  const failed = checks.filter((s) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(String(s.conclusion || s.state)));
  if (failed.length) return `checks failing: ${failed.map((s) => s.name || s.context).slice(0, 4).join(', ')}`;
  const pending = checks.filter((s) => !s.conclusion && ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED'].includes(String(s.status || s.state)));
  if (pending.length && !auto) return 'checks still running: wait until they pass (or use --auto so GitHub merges when they do)';
  return null;
}
export const MERGE_SAFETY_REASON = 'before merging, write in the PR\'s check file (mind/checks/) a line "Safe to merge #<number>: yes" with why: nothing live changes unless that is the PR\'s purpose, and it relies on no setting or secret nobody has configured yet. If it relies on someone else, do not merge: leave it for the person and tell them why';
