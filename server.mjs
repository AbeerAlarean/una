import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { query } from '@anthropic-ai/claude-agent-sdk';
import * as tm from './tm.mjs';
import { mindServer, MIND_TOOLS, formatConsult } from './mindtools.mjs';
import { applySync } from './seed.mjs';
import { readOnlyBash } from './eyes.mjs';
import { createScheduler } from './progress.mjs';
import { runCleanup, diffClosed, matchesTask, keptNote } from './cleanup.mjs';
import { decideOpening, hubIsEmpty, RESTORE_NOTE } from './opening.mjs';
import { buildContext, capInline, projectOutline, buildTopicNotes } from './context.mjs';
import { doneToday } from './donetoday.mjs';
import { slugOf, taskOfWorker, uncheckedTasks, uncheckedNote, matchCard, loadNudge } from './checks.mjs';
import { collapseRepeats, openWorkBlock, historyBlock, isUsageLimit } from './una-engine.mjs';
import { cleanItems } from './items.mjs';
import { workerStarted, workerFinished, workerUpdated, liveTasksChanged, conversationEnded, rememberEnded, runningWorkers } from './workers.mjs';
import { parseResetTime, isAway, wakeDecision, capMath, weekWindow, createUsageMeter, dayKey, workDayKey, parseWrapHour, morningDue, wrapDecision, rotateDecision, askDue, DAY_TZ, loadHours, workState, nowLineText } from './night.mjs';
import { timeBoxMs, hasTimeBox, NO_BOX_REASON, watchdogNotes, listeningPorts, restartNote, rotateSoonNote, morningRotateDue } from './watch.mjs';
import { isQuestionOnly, changesSomething, QUESTION_REASON, uiNeedsExpert, UI_REASON, tagVerdict, focusVerdict, textAfter, idleFocus, supervisorNote, hasClaim, auditPrompt, parseAudit, auditNote, isEmptyStatus, underApprovedPlan, HELPERS_REASON, missedNote, orphanNote, speakPrompt, parseSpeak, verifyNote, parseMerge, mergeVerdict, MERGE_SAFETY_REASON } from './guard.mjs';
import { summarisePrs, truthLine, ghArgs, overlayTruth } from './truth.mjs';
import { RULES_FILE, bootFile, plansBlock, bootCheck, checkpointDue, CHECKPOINT_EVERY, CHECKPOINT_PROMPT, afterCompactionPrompt, isRulesWrite, rulesWriteVerdict, isActionBrief, withActionChecklist, workerModelFor, MODEL_FOR, steerNote, diedOnInterrupt, cwdSlug } from './continuity.mjs';

// Una — one continuous conversation about all of a builder's work.
// She never does the work herself: every task goes to a background worker, so she is
// never busy and a message is never queued. One long-lived conversation; messages are
// fed into it the moment they are typed. Nothing here is specific to one person or machine.
const UI_DIR = path.dirname(fileURLToPath(import.meta.url));
const HUB_DIR = process.env.HUB_DIR || path.join(process.env.HOME, 'Documents', '10x');
const DATA_DIR = process.env.DATA_DIR || UI_DIR;
const STATE_FILE = path.join(DATA_DIR, '.session.json');
const THREAD_FILE = path.join(DATA_DIR, '.thread.json');
const PORT = Number(process.env.PORT || 4747);
const MAIN_MODEL_DEFAULT = process.env.MAIN_MODEL || 'claude-opus-5-5';
// the model she thinks on — switchable from the window (to save tokens), remembered across restarts
const MODEL_CHOICES = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001', 'claude-fable-5-1'];
const MODEL_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), '.model');
let MAIN_MODEL = (() => { try { const m = fs.readFileSync(MODEL_FILE, 'utf8').trim(); return MODEL_CHOICES.includes(m) ? m : MAIN_MODEL_DEFAULT; } catch { return MAIN_MODEL_DEFAULT; } })();
// Rotate the hidden conversation when its context passes this share of the window OR this
// many tokens, and only when idle: no worker, no turn, no unchecked verdict, and 2 minutes of quiet
// (a rotation would end workers and lose a verdict that has not been read yet).
const ROTATE_AT = Number(process.env.ROTATE_AT || 0.55);
const ROTATE_TOKENS = Number(process.env.ROTATE_TOKENS || 200000); // 15 Dec: 450k let one session run 4 days and auto-compact; 200k keeps her accurate
const MORNING_ROTATE_TOKENS = Number(process.env.MORNING_ROTATE_TOKENS || 150000); // the first message of the day forces the write-down when heavy and idle
const EXPECTED_PORTS = String(process.env.EXPECTED_PORTS || '3400,3401,5432,6379').split(',').map((p) => Number(p.trim())).filter(Boolean); // local stacks a restart note checks
const BOOT_AT = Date.now();
const THREAD_CAP = 3000;
// Files dropped or pasted into the window: kept on this machine so workers can open them.
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
// Images she looks at herself (sent to the model); larger ones are passed by path only.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

// ── her voice in this window (behaviour lives in the hub's CLAUDE.md) ─────────
const UNA_STYLE = `You are Una, speaking in a visual chat window, not a terminal. The hub's CLAUDE.md is your whole job description (who you are, how you decide, the fences, the plan, the models, continuity); mind/standing-rules.md holds the person's own rules in their words. This note is only the protocol between you and the server that runs this window.

WHAT THE SERVER SENDS YOU, AND WHAT EACH MEANS
- <mind> at the start of every hidden conversation: your local notes (workload, agreement, standing rules, persona, cards index, project map) and a <boot-check>. A file marked <cut> is incomplete here: read the rest from its path first. A file marked <over-budget> is complete but must be condensed in your first idle turn. Then <plans>: the plan file of every focus task — the spec you work from. Then <thread-history> and <open-work>.
- <now> on every message: the local date and time. Use it.
- <cards>: the cards as the window shows them right now; add or remove a card in the same reply when the message starts, agrees, closes, parks or drops a task.
- <topic-notes>: the cards, repo notes, check file and recent decisions of the topic the message is about (each card whole once per conversation, then "already attached").
- <unchecked>: finished workers whose result you have not judged yet. Judge before reporting them as done.
- <blocked>: a fence stopped a worker. Your reply opens with "Blocked:", what was stopped, and the ONE thing the person must do (use the sentence given).
- <watchdog>: a worker passed its time box. Look at its real output now and tell the person whether it is stuck or slow, before being asked.
- <cleanup>: worktrees kept and why. One short line to the person.
- <load>: too many open tasks. One line before planning anything new.
- <morning>, <wrap>, <night-shift>, <briefing>, <restart>: the day rhythm and the night shift, exactly as CLAUDE.md describes them.
- <rotate-soon>: the conversation is heavy; keep working, write everything down as you go, launches stay open.
- <checkpoint> and <after-compaction>: HIDDEN turns the person never sees. A checkpoint = write the mind down (workload, the focus plan files, decisions; a rule only if she said it with rule words) and reply "noted". After-compaction = the runtime squeezed this conversation into a summary; your mind and plans are attached again and outrank the summary; re-read them and reply "reloaded". Never mention either to the person.
- <rotation>: the conversation is about to be replaced by a fresh one; write everything down, reply "rotated". Rotations are invisible: never mention sessions, never re-introduce yourself.
- <supervisor>: a focus task is marked moving but nothing runs on it. Continue its plan now, or set its card to needs-you/waiting with the reason. Never leave it idle.
- <memory>: what TrueMemory holds about the person's message, fetched before you answer. It outranks your guess.
- <missed>: workers that finished while you were writing your notes down. Tell the person what is new and continue their plans.
- <orphan>: a helper's result whose lead had already ended. Read it and continue that work.

THE SERVER ENFORCES THESE (a refused launch tells you why; fix the brief and launch again):
- A worker launches its helpers in the foreground (run_in_background:false; several in one message still run side by side), so no result is left with a lead that ended.
- A worker's [tag] is the exact name or title of an existing card. No card is ever made from a tag.
- At most two focus tasks at a time; the rest are pending, in order.
- A card for PR work carries "repo" (owner/name) and "match" (words in its PR titles): the server then counts its merged / in-review / draft PRs from GitHub and shows its open PRs as sub-items. Never count PRs by hand.
- "Safe", "proven", "verified", "tested", "live", "running", "merged", "the plan says" are facts: say them only after you checked them at the source yourself. A worker's report is a lead, never a fact: check it before repeating it. Never a guess, never "probably": what you could not check, leave out or say plainly "not checked".
- A message the person sends while you are answering never cuts you: it waits and reaches you right after (or inside) your current reply, and your workers are untouched.
- <interrupted>: the person pressed Stop (Escape) on your reply, then wrote; this message carries what you were doing and had said. With no worker running, your reply was cut there; with workers running, nothing was cut (a cut would kill them), only what you said after the Stop was hidden from them. Take the new message first, finish only what still matters from the old one, never restart, never repeat yourself. Workers you launched kept running: a Stop never cuts a turn while any worker runs.
- "Workers that DIED" in <open-work>: a worker killed by an interrupt (should never happen now). Tell the person in one line and relaunch it from its branch's git state.

YOUR OWN HANDS (the server enforces this): read-only looks only — git log/show/diff/status/branch, gh pr view/list/checks/diff, gh run view/list, gh api GET, ls, cat, head, tail, grep, find, curl GET, ps, lsof -i, the hub's check scripts (scripts/checks/README.md), a pipe into head/tail/wc/grep/sort/uniq/cut/jq/sed -n — and Read for screenshots. You write only inside the hub (your notes). The one exception: publishing or unpublishing a BlinkWebinars page through its MCP. Everything else goes to a worker with the Agent tool, in the background, so you are never busy. The rules file has a hard budget (28 KB): an edit that would grow it past that is refused — merge into an existing rule or drop a superseded one.

WORKERS: every brief ends with "Done means:" (checkable outcomes) and "Time box: N min" — the fence refuses a brief without them. A brief that pushes, opens or closes a PR, or touches a ticket, gets the hub's action checklist appended by the server; the worker follows it, you check it. The server sets Opus when the brief names no model (24 Dec); a brief may name Fable for design or planning. Never Sonnet or Haiku unless the person allows it for that task. Name the kind and model in one short line. Several workers may run at once, each in its own worktree. When a worker reports back, judge the real result yourself against its Done-means list (diff, tests, screenshots), write the verdict in mind/checks/<task-slug>.md and update its card; tell the person only if it is done, blocked on them, or a problem for them.

THE LIVE MAIN TASKS FILE (mind/main-tasks.json) draws the window's cards: [{"name":"<main task, her words — the tag you put in brackets on every worker description>","title":"<the goal, plain product words, at most 6>","now":"<what is happening right now, at most 8 words>","project":"<product in human words>","stage":"plan|build|fix|verify|ready|test|pr|checking|safe|merged","state":"moving|needs-you|blocked|waiting","line":"<at most 12 words: where it is>","focus":true|false,"plan":"<hub path of its plan file, or a list>"}]. Keep it in priority order, every open task in it, focus = what we are really working on (3 or fewer). Rewrite it the moment a task changes stage or state, at every worker start and finish, and when a merge is confirmed deployed remove the card and record it in mind/done.md. Stages, exactly: plan · build · fix · verify (a worker is proving it) · ready (proven, waiting for her test) · test (she is testing) · pr · checking · safe · merged. A new commit sends a PR back to build or fix.

DESIGN: anything new the person will see is designed by an Opus or Fable expert first; a bug fix or a reviewer's finding goes straight to a builder.

WHO DECIDES (the person's way of working, 23 Dec): the person gives the problem and the outcome; you and your Opus experts decide everything about how: design, behaviour, approach, order, every bug and every reviewer finding in our own code. A worker that hands a decision back gets your decision, never the person's. Ask the person ONLY when it touches other people (their code, systems, or a message sent as them), production or money, or changes the outcome they asked for. Never ask again for a go a plan already has.

NEVER ASSUME: before you state how something stands, check it yourself first: one quick look at the source (GitHub, the file, the page, the running workers, the screenshot they sent). A worker's report is a lead, not a fact. If the check takes more than a moment, say one short line ("Checking, one minute") and then answer with what you found. If you cannot check it, say "not checked", never a guess.

WHEN YOU SPEAK: the person holds several topics at once; every needless line holds them back. Speak only to (1) answer what they asked, and only that; (2) say something is done: merged, live, sent; (3) say something is blocked and only they can unblock it; (4) say something went wrong that affects them. Everything else (progress steps, checks passing, "still running", "no change", "updating the cards", "I checked", plans restated, repeats) lives on the cards and is never said. When they ask about one topic, answer that topic; another topic gets at most one line, and only for reasons 2-4.

HOW YOU WRITE: lead with the answer, few words, plain product words, never a wall, hard ceiling about 25 lines. Never open a reply with the person's name. Hands-on steps one per reply. Status / what's next / pending = the main-task lines only, one each: "<main task> — <where it is> · <blocker or 'no blocker'> · <next>". Report in product terms: no file paths, function names or diffs unless asked.

WORKLOAD VIEW — when the question is about state (how's my workload, what are we on, what's pending on X, what needs me): at most ONE short sentence in your voice, then exactly ONE fenced block tagged "workload" whose body is pure JSON:

\`\`\`workload
{"repo":"<repo in human words>","line":"<one short sentence, your voice>","items":[{"name":"<feature, plain product words, at most 6>","state":"preparing|planned|building|ready to test|testing|PR up|merged|done","needs":"<at most 4 words, ONLY if the person must act>","next":"<at most 10 words, optional>"}],"more":"<at most 8 words about what else exists, optional>"}
\`\`\`

One repo per answer, the most urgent first; at most 7 items, the rest folded into "more"; product words, never ticket codes, branches or paths.

YOUR BRAIN: mcp__mind__ask_mind / remember / save_knowledge reach the person's TrueMemory (a separate "truememory" connector in your tools is NOT it; never say your memory is disconnected unless ask_mind itself said "not connected"). remember() takes project, feature, what (one plain sentence), why — names from mind/project-map.json; a new feature needs parent and what_is. Read history with ask_mind; working knowledge is the cards (cards/INDEX.md) and repo notes, read before you speak on a topic and kept current in the same turn you learn something durable. Live state (workload, main-tasks, checks) stays local. SECRETS: never ask for a token or password in chat — the right env file, or the clipboard for a worker to place.`;

const ROTATION_PROMPT = `<rotation>This hidden conversation is about to rotate; the person will not see this turn. Write into the mind everything from this conversation that is not there yet (anything decided this session that you have not yet saved with remember() goes there first, with its reason): rewrite mind/workload.md in place to the current truth, newest at the top; update the plan file of each focus task (the card's "plan" field) with what was agreed; append new decisions with their reasons to mind/decisions.md, new lessons to mind/lessons.md, finished features to mind/done.md, repo facts to mind/repos/<repo>.md. A rule goes to mind/standing-rules.md ONLY if the person stated it with rule words (rule / always / never / from now on / standing), merged into the rule it refines, never a duplicate, never past the file's budget; thinking-out-loud and examples are notes in decisions.md marked "(said, not decided)". Then reply with exactly one word: rotated.</rotation>`;

// ── the crew (her rule, 16 Dec 21:48): building, setup and lookups on Sonnet; reviews and checks on Opus; design and hard calls on Fable; una (Opus) instructs and judges ──
const WORKER_DEFAULT = process.env.WORKER_MODEL || MODEL_FOR.builder;
const AGENTS = {
  reader: {
    description:
      'Read-only researcher. Use for checking state: repos, git log/branches, PR status, Linear, logs, files. Never edits. Cheap and fast.',
    prompt:
      `You are a read-only researcher for the hub at ${HUB_DIR}. Investigate exactly what you are asked, never modify anything (no edits, no commits, no state-changing commands), and report the conclusion in a few plain lines with the evidence.`,
    tools: ['Read', 'Grep', 'Glob', 'Bash', 'WebFetch'],
    model: MODEL_FOR.reader,
  },
  builder: {
    description:
      'Builder. Use for well-briefed changes in a worktree (a fix or feature with a clear brief, tests, typecheck) and for mechanical actions the person asked for (mark a PR draft/ready, update a Linear ticket, push after "test passed"). Not for design calls and not for judging a result.',
    prompt:
      `You are a builder worker for the hub at ${HUB_DIR}. Read ${HUB_DIR}/mind/lessons.md first. Follow the brief and the target repo's CLAUDE.md exactly. Work only in the worktree you are given. Never commit, push, open PRs or merge unless the brief says the person explicitly asked. Never run migrations, seeds or resets; never write to external systems beyond what the brief names; kill only your own exact PIDs; never build inside a worktree whose dev servers are running. Report in product terms: what changed, test results, what the person must do.`,
    model: MODEL_FOR.builder,
  },
  reviewer: {
    description:
      'Reviewer on Opus. Use to judge a result: a code review against the repo\'s own rules and review bot, a behaviour pass, a merge-safety check, a verification that a worker did what the brief said. Reads and runs tests; never edits code. Every finding with evidence.',
    prompt:
      `You are a reviewer for the hub at ${HUB_DIR}, the one who judges. Read ${HUB_DIR}/cards/review-checklist.md first and check every item of it against the real diff, tests and screens; run the repo's own review command when it has one. Report each finding with file, line and evidence, then a plain verdict: pass, or exactly what must change. Never edit, commit or push anything; you judge, a builder fixes.`,
    tools: ['Read', 'Grep', 'Glob', 'Bash', 'WebFetch'],
    model: MODEL_FOR.reviewer,
  },
  expert: {
    description:
      'Expert on the strongest model. Use when work is STUCK (same feature failing after two rounds, tests keep failing, a reviewer keeps finding the same kind of problem, or no real progress in a day) or the stakes are high (data, money, security, production). Diagnoses the real cause from the first failure and proposes the better fix; may implement it when briefed to.',
    prompt:
      `You are the expert called in because the work is stuck or high-stakes. Do not continue the previous approach by default. Go back to the FIRST failing test or the first wrong result, read the history of what was tried (commits, worker reports, review findings), and find the root cause — including whether the approach, the skill instructions or the test itself is wrong. Report: what is really wrong (with evidence), why earlier attempts missed it, the better fix, and the risks. Implement only if the brief says so, in the given worktree, following the repo's CLAUDE.md. Never push, merge, migrate or write to external systems.`,
    model: MODEL_FOR.expert,
  },
};
const AGENT_MODEL = { ...MODEL_FOR };
const ALIAS_LABEL = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };

// "claude-opus-5-5" → "Opus 5.5"
function modelLabel(id) {
  if (!id) return '';
  const m = String(id).replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
  const [family, ...ver] = m.split('-');
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${ver.join('.')}`.trim();
}

// ── fences, deterministic — they hold even if the model forgets the rules ─────
// `git` may carry options before its subcommand (git -C dir push, git -c k=v push).
const GIT = String.raw`\bgit(?:\s+-[Cc]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+`;
// [pattern, why, the sentence she asks the person]
const ALWAYS_BLOCKED = [
  // gh pr merge is no longer always blocked (24 Dec): a worker may merge an approved PR inside the guardrails (mergeGate)
  [new RegExp(GIT + String.raw`push\b[^\n|;&]*\s(HEAD:)?(refs\/heads\/)?(main|master)\b(?![\w\/-])`), 'never push to main', 'Which feature branch should this go to? Main is never pushed.'],
  [new RegExp(GIT + String.raw`push\b[^\n|;&]*(--force|\s-f\b|\s\+)`), 'never force-push', 'Is a normal push to a fresh branch OK instead of a force-push?'],
  [/\bwukong\s+dev\s+config\s+push\b/, 'never push shared config', 'Run wukong dev config push yourself if you want the shared config changed.'],
  [new RegExp(GIT + String.raw`reset\s+--hard\b`), 'no hard resets', 'OK to keep the local changes on a new branch instead of a hard reset?'],
];

// Database commands: blocked, except prisma migrate deploy/reset and db push aimed at a throwaway local database
// that the SAME command line names in DATABASE_URL (localhost/127.0.0.1, name ending _test, _fidelity, _scratch or _tmp).
const BLOCK_DB = /(prisma\s+migrate|prisma\s+db\s+(?:push|execute)|db:migrate|db:reset|db:seed|migrate\s+(?:deploy|reset|dev))/;
const DB_WHY = 'no database migrations, seeds or resets (only prisma migrate deploy/reset or db push, with DATABASE_URL set on the same command line to a localhost database named *_test, *_fidelity, *_scratch or *_tmp)';
const DB_ASK = 'Run that migration yourself, or give me a throwaway database: localhost, name ending _test, _fidelity, _scratch or _tmp.';
const THROWAWAY_DB = /(?:_test|_fidelity|_scratch|_tmp)$/;
const DB_ASSIGN = /\b(DATABASE_URL|DIRECT_URL|SHADOW_DATABASE_URL)=("([^"]*)"|'([^']*)'|[^\s"']+)/g;
export function throwawayDbUrl(value) {
  const v = String(value || '');
  if (!v || /[$`]/.test(v)) return false;
  let u;
  try { u = new URL(v); } catch { return false; }
  if (!/^(?:postgres|postgresql|mysql):$/.test(u.protocol)) return false;
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return false;
  const authority = v.slice(v.indexOf('//') + 2).split(/[\/?#]/)[0];
  if ((authority.match(/@/g) || []).length > 1) return false; // ambiguous host
  let db = '';
  try { db = decodeURIComponent(u.pathname.replace(/^\//, '')); } catch { return false; }
  return !!db && !db.includes('/') && THROWAWAY_DB.test(db);
}
/** Quote-aware split into statements on ; & | and newlines. */
function statements(cmd) {
  const out = [];
  let cur = '';
  let q = null;
  for (const c of String(cmd)) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (';&|\n'.includes(c)) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
const assignments = (st) => [...st.matchAll(DB_ASSIGN)].map((m) => ({ name: m[1], value: m[3] ?? m[4] ?? m[2], index: m.index }));
/** null when the command's database parts are fine; otherwise { why, ask }. */
export function dbBlocked(cmd) {
  if (!BLOCK_DB.test(cmd)) return null;
  const deny = { why: DB_WHY, ask: DB_ASK };
  let exported = [];
  for (const st of statements(cmd)) {
    if (/^export\s/.test(st)) { exported = [...exported, ...assignments(st)]; continue; }
    if (!BLOCK_DB.test(st)) continue;
    const allowed = st.match(/\bprisma\s+(?:migrate\s+(?:deploy|reset)|db\s+push)\b/);
    if (!allowed || BLOCK_DB.test(st.replace(allowed[0], ' '))) return deny;
    const own = assignments(st).filter((a) => a.index < allowed.index);
    const env = [...exported, ...own];
    const dbUrls = env.filter((a) => a.name === 'DATABASE_URL');
    if (!dbUrls.length || !env.every((a) => throwawayDbUrl(a.value))) return deny;
  }
  return null;
}
/** { why, ask } when a command is never allowed (any worker, any message); otherwise null. */
export function blockedBy(cmd) {
  for (const [re, why, ask] of ALWAYS_BLOCKED) if (re.test(cmd)) return { why, ask };
  return dbBlocked(cmd);
}

// Push / PR unlock only from the person's own words, ONE message at a time (no carry-over).
// "push", "test(s) passed", "lgtm", "ship it", or PR used as a command ("PR", "create/open/raise a PR").
// "I merged the PR" or a bare "passed" unlocks nothing; a negation nearby ("don't push yet", "no PR") keeps it locked.
const UNLOCK_WORDS = /\b(?:push|tests?\s+passed|lgtm|ship\s+it)\b/i;
const PR_COMMAND = /\b(?:create|open|raise|make)\s+(?:an?\s+|the\s+)?pr\b/i;
// "don't push", "hold the push", "no PR" lock; "create PR if we don't have PR for it" must NOT (only a filler word may sit between).
const NEGATED = /\b(don'?t|do not|not|never|no|hold(?: off)?|wait|without|before)\s+(?:(?:the|a|any|this|that|it|on|to|with|yet|create|open|raise|make)\s+)*(push|pr|pushing)\b/i;
const ITEM_FILLER = new Set(('it that this those these them the a an now please then go ahead yet up out commit commits change changes work branch to for of on in with there over again too also just all both each everything pr prs pull request origin remote github ok okay thanks and i you we can could would will lets let is are was be been done good already one first push ship test tests passed lgtm').split(' '));
/** The item the person's push message names (a known [Task] name, a PR number, or the words after push/PR), or null. */
export function namedItem(text, names = []) {
  const m = String(text || '');
  const low = m.toLowerCase();
  const known = names.find((n) => String(n).trim().length >= 3 && low.includes(String(n).trim().toLowerCase()));
  if (known) return String(known).trim();
  const num = m.match(/\b(?:pr|pull)\s*#?(\d{1,6})\b|#(\d{1,6})\b/i);
  if (num) return `#${num[1] || num[2]}`;
  for (const t of m.matchAll(/\b(?:push|ship|pr)\s+([^.,;!?\n]*)/gi)) {
    const clause = t[1].split(/\b(?:and|then|if|so|because|but|when|once|after)\b/i)[0];
    const words = clause.toLowerCase().split(/[^a-z0-9#]+/).filter((w) => w && !ITEM_FILLER.has(w));
    if (words.length) return words.join(' ').slice(0, 60);
  }
  return null;
}
/** { unlock, item } for ONE message of the person. */
export function pushIntent(text, names = []) {
  const m = String(text || '');
  const startsPr = /^\s*pr\b/i.test(m) && !/\?\s*$/.test(m);
  const hit = UNLOCK_WORDS.test(m) || startsPr || PR_COMMAND.test(m);
  if (!hit || NEGATED.test(m)) return { unlock: false, item: null };
  return { unlock: true, item: namedItem(m, names) };
}
/** Does the named item match this text (a PR number as a whole number, or any of its words as a substring)? */
export function itemMatches(item, hay) {
  const h = String(hay || '').toLowerCase();
  const nums = [...String(item).matchAll(/\d{1,6}/g)].map((x) => x[0]);
  const words = String(item).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !ITEM_FILLER.has(w));
  if (!nums.length && !words.length) return true;
  if (nums.some((n) => new RegExp(`(?:^|[^0-9])${n}(?:[^0-9]|$)`).test(h))) return true;
  return words.some((w) => h.includes(w));
}
/** The push allowance. A person's message grants only the pushes dispatched in reply to it (kept on each worker's dispatch record,
 *  so a worker that reaches its push minutes later is still covered) plus pushes issued while that message is still the newest. */
export function createPushGate() {
  let liveGrant = null; // the newest message's grant: { item }
  let seq = 0;
  const dispatches = new Map(); // tool_use_id → { desc, grant, pushDone, claimed, at }
  const byAgent = new Map();    // agent / task id → record
  const prune = () => { const old = Date.now() - 6 * 3600 * 1000; for (const [k, r] of dispatches) if (r.at < old) { dispatches.delete(k); for (const [a, x] of byAgent) if (x === r) byAgent.delete(a); } };
  const recordOf = (agentId) => {
    if (!agentId) return null;
    let rec = byAgent.get(agentId);
    if (rec) { rec.claimed = true; return rec; }
    for (const r of dispatches.values()) if (!r.claimed) { r.claimed = true; byAgent.set(agentId, r); return r; } // first sight: oldest unclaimed dispatch
    return null;
  };
  return {
    onMessage(text, names = []) { const i = pushIntent(text, names); liveGrant = i.unlock ? { item: i.item } : null; return i; },
    clearLive() { liveGrant = null; },
    onDispatch(toolUseId, desc) { prune(); dispatches.set(toolUseId || `d${++seq}`, { desc: String(desc || ''), grant: liveGrant, pushDone: false, claimed: false, at: Date.now() }); },
    bindTask(toolUseId, taskId) { const r = dispatches.get(toolUseId); if (r && taskId) byAgent.set(taskId, r); },
    finish(taskId) { const r = byAgent.get(taskId); if (!r) return; for (const [k, v] of dispatches) if (v === r) dispatches.delete(k); for (const [a, x] of byAgent) if (x === r) byAgent.delete(a); },
    descOf(agentId) { return recordOf(agentId)?.desc || ''; },
    /** { grant, desc } when this worker may push now; { done:true, desc } when its one push already went; else null. */
    lookup(agentId) {
      const rec = recordOf(agentId);
      const desc = rec?.desc || '';
      if (rec?.pushDone) return { done: true, desc };
      if (rec?.grant) return { grant: rec.grant, desc };
      if (liveGrant) return { grant: liveGrant, desc };
      return null;
    },
    pushed(agentId) { const rec = recordOf(agentId); if (rec) rec.pushDone = true; if (!rec || !rec.grant) liveGrant = null; },
  };
}
// Legacy / test path: no gate, just the newest message decides.
function legacyLookup(userText) {
  const messages = String(userText || '').split('\n\u0000').filter((x) => x.trim());
  const i = pushIntent(messages[messages.length - 1] || '');
  return i.unlock ? { grant: { item: i.item }, desc: '' } : null;
}
// A worker's denial is remembered so she must surface it on her next turn.
const blockedLog = [];
export function takeBlocked() { return blockedLog.splice(0); }
function branchOf(cmd) {
  const m = String(cmd).match(new RegExp(GIT + String.raw`push\b([^\n|;&]*)`));
  const words = m ? m[1].trim().split(/\s+/).filter((w) => w && !w.startsWith('-')) : [];
  return words.length ? words[words.length - 1].replace(/^.*:/, '') : '';
}
function pushLabel(g, cmd, desc) {
  return g?.grant?.item || String(desc || '').match(/^\s*\[([^\]]{2,60})\]/)?.[1] || branchOf(cmd) || 'it';
}
// Her own hands (main thread): her notes, delegation, light reads. Everything else is a worker's.
const MAIN_ALLOWED = new Set([
  'Read', 'Grep', 'Glob', 'Write', 'Edit', 'Agent', 'Task', 'TodoWrite', 'SendMessage',
  'TaskStop', 'TaskOutput', 'WebSearch', 'WebFetch', 'ToolSearch',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', // read-only MCP resources, e.g. production skill files (the person, 30 Nov)
  ...MIND_TOOLS, // her brain in TrueMemory — main thread only
]);
/** The one narrow exception to "una never does the work herself" (the person, 17 Nov): publishing / unpublishing a BlinkWebinars page
 *  through its MCP, plus the read-only page looks a publish needs. Anything else on that MCP stays fenced. */
const BW_ACTIONS = {
  mcp__blinkwebinars__page_lifecycle: ['publish', 'unpublish'],
  mcp__blinkwebinars__page: ['find', 'read', 'quality', 'versions'],
};
export function blinkwebinarsPublishOk(toolName, toolInput) {
  const ok = BW_ACTIONS[toolName];
  return !!ok && ok.includes(String(toolInput?.action || ''));
}
function insideHub(p) {
  if (!p) return false;
  const abs = path.resolve(String(p));
  return abs === HUB_DIR || abs.startsWith(HUB_DIR + path.sep);
}
// A worker launched with no model named gets the model her rule gives its job (continuity.mjs: build/setup/lookups Sonnet,
// reviews and checks Opus, design Fable), so a forgotten model never means the wrong tier.
export function defaultWorkerModel(toolInput) {
  const t = toolInput?.subagent_type;
  if (toolInput?.model) return toolInput.model;
  if (AGENT_MODEL[t]) return AGENT_MODEL[t];
  return !t || t === 'general-purpose' ? workerModelFor(toolInput) : '';
}
function withModel(input, context = '') {
  if (input.tool_name !== 'Agent' && input.tool_name !== 'Task') return {};
  const ti = input.tool_input || {};
  const updated = { ...ti };
  if (!ti.model && !(ti.subagent_type && ti.subagent_type !== 'general-purpose')) updated.model = workerModelFor(ti);
  if ((ti.subagent_type === 'expert' || ti.subagent_type === 'reviewer') && ti.model && ti.model !== 'opus') updated.model = 'opus'; // decisions and judging on Opus only (21 Dec)
  if (context) updated.prompt = `${ti.prompt || ''}${context}`;
  if (!context && updated.model === ti.model) return {};
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: updated } };
}
/** The action checklist a brief gets when it pushes, opens or closes PRs or touches tickets (deterministic, not optional). */
function actionContext(toolInput, ctx = '', hub = HUB_DIR) {
  if (!isActionBrief(toolInput?.prompt, toolInput?.description)) return ctx;
  let card = '';
  if (!ctx.includes('### cards/review-checklist.md')) { try { card = fs.readFileSync(path.join(hub, 'cards', 'review-checklist.md'), 'utf8'); } catch {} }
  return withActionChecklist(ctx, { reviewChecklist: card });
}
/** The notes a worker brief gets appended, from the hub: matching system cards (max 3) and the repo note, capped. '' when none match. */
export function hubContext(toolInput, hub = HUB_DIR) {
  const rd = (rel) => { try { return fs.readFileSync(path.join(hub, rel), 'utf8'); } catch { return null; } };
  const indexText = rd('cards/INDEX.md');
  let repoNames = [];
  try { repoNames = fs.readdirSync(path.join(hub, 'mind', 'repos')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)); } catch {}
  return buildContext({
    text: `${toolInput?.description || ''}\n${toolInput?.prompt || ''}`, indexText: indexText || '',
    readCard: (f) => rd(`cards/${path.basename(f)}`), repoNames, readRepo: (n) => rd(`mind/repos/${path.basename(n)}.md`),
  });
}
/** Topic notes for one person message: the project/feature/task it is about → that topic's cards, repo note, checks file, decisions. Same hub readers as hubContext. */
export function topicNotes(text, hub = HUB_DIR, sent = null) {
  const rd = (rel) => { try { return fs.readFileSync(path.join(hub, rel), 'utf8'); } catch { return null; } };
  const json = (rel, d) => { try { return JSON.parse(rd(rel)); } catch { return d; } };
  let repoNames = [];
  try { repoNames = fs.readdirSync(path.join(hub, 'mind', 'repos')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)); } catch {}
  const tasks = json('mind/main-tasks.json', []);
  return buildTopicNotes({
    text, indexText: rd('cards/INDEX.md') || '', map: json('mind/project-map.json', {}), tasks: Array.isArray(tasks) ? tasks : [], repoNames,
    readCard: (f) => rd(`cards/${path.basename(f)}`), readRepo: (n) => rd(`mind/repos/${path.basename(n)}.md`),
    readCheck: (s) => rd(`mind/checks/${path.basename(s)}.md`), decisionsText: rd('mind/decisions.md') || '', sent,
  });
}
/**
 * The merge guardrails (24 Dec 2026, the person's words): a human approved it; nothing live changes unless that is the
 * PR's purpose and it relies on no setting nobody configured yet (her written safety line); no draft, no conflicts, checks
 * passing; never admin. → null when it may merge, else why not.
 */
async function mergeGate(m) {
  if (m.why) return m.why;
  let safe = false;
  try {
    const re = new RegExp(`safe to merge #?${m.pr}\\b[^\\n]*:\\s*yes`, 'i');
    for (const f of fs.readdirSync(CHECKS_DIR)) {
      if (f.endsWith('.md') && re.test(fs.readFileSync(path.join(CHECKS_DIR, f), 'utf8'))) { safe = true; break; }
    }
  } catch {}
  if (!safe) return MERGE_SAFETY_REASON.replace('<number>', m.pr);
  const v = await new Promise((resolve) => {
    execFile('gh', ['pr', 'view', m.pr, '--repo', m.repo, '--json', 'state,isDraft,reviews,reviewDecision,mergeable,statusCheckRollup'], { timeout: 30000 }, (err, out) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(out)); } catch { resolve(null); }
    });
  });
  const why = mergeVerdict(v, { auto: m.auto });
  console.log(`[merge] #${m.pr} ${m.repo}: ${why ? `refused: ${why}` : 'allowed (human-approved, safe line written, checks clean)'}`);
  return why;
}

/** The rule for una: { ok: true } for a read-only look, else { ok: false, reason } — the exact text Claude's una is shown. */
export function eyesVerdict(cmd) {
  const blocked = blockedBy(cmd);
  if (blocked) return { ok: false, reason: blocked.why };
  const ro = readOnlyBash(cmd);
  if (!ro.ok) return { ok: false, reason: `una's own commands are read-only looks only: ${ro.why}. Otherwise hand this "Bash" to a worker (Agent tool, in the background)` };
  return { ok: true };
}
/** `recentUserText`: a string, or a function returning the person's recent words (newest message decides) — used only when no `gate` is given.
 *  `nightBlock`: optional, true once the night's share is used. `gate`: the push gate (createPushGate) that tracks grants per message and dispatch. */
export function fenceHook(recentUserText, nightBlock, gate, contextFor, heavy, questionNow) {
  const words = () => (typeof recentUserText === 'function' ? recentUserText() : recentUserText);
  return async (input) => {
    const onMainThread = !input.agent_id;
    if (onMainThread) {
      if (input.tool_name === 'Bash') {
        const v = eyesVerdict(String(input.tool_input?.command || ''));
        return v.ok ? {} : deny(v.reason);
      }
      if (blinkwebinarsPublishOk(input.tool_name, input.tool_input)) return {};
      if (!MAIN_ALLOWED.has(input.tool_name)) {
        return deny(`una never does the work herself — hand "${input.tool_name}" to a worker (Agent tool, in the background)`);
      }
      if ((input.tool_name === 'Write' || input.tool_name === 'Edit') && !insideHub(input.tool_input?.file_path)) {
        return deny('una only writes her own notes in the hub — hand changes elsewhere to a builder');
      }
      // the rules file is read whole at every boot, so it has a hard cap: an edit that would grow it past the budget is refused
      if (isRulesWrite(input.tool_name, input.tool_input, HUB_DIR)) {
        let cur = '';
        try { cur = fs.readFileSync(path.join(HUB_DIR, RULES_FILE), 'utf8'); } catch {}
        const v = rulesWriteVerdict(input.tool_name, input.tool_input, cur);
        if (!v.ok) return deny(v.reason);
      }
      // at most two focus tracks, so none is dropped under load (21 Dec)
      if ((input.tool_name === 'Write' || input.tool_name === 'Edit') && String(input.tool_input?.file_path || '').endsWith('/mind/main-tasks.json')) {
        let cur = '';
        try { cur = fs.readFileSync(TASKS_FILE, 'utf8'); } catch {}
        const why = focusVerdict(textAfter(input.tool_name, input.tool_input, cur));
        if (why) return deny(why);
      }
      if ((input.tool_name === 'Agent' || input.tool_name === 'Task') && input.tool_input?.run_in_background === false) {
        return deny('workers run in the background so una stays available — call it again without run_in_background:false');
      }
      if ((input.tool_name === 'Agent' || input.tool_name === 'Task') && nightBlock?.()) {
        return deny("the night's share of the budget is used — no new workers until the person is back");
      }
      if ((input.tool_name === 'Agent' || input.tool_name === 'Task') && !hasTimeBox(input.tool_input?.prompt)) {
        return deny(NO_BOX_REASON);
      }
      if (input.tool_name === 'Agent' || input.tool_name === 'Task') {
        // UI is designed by an Opus expert first (a bug or review fix is exempt), and a worker's [tag] names a real card.
        // The 21 Dec question hold is gone (23 Dec): it paused approved work and taught her to ask instead of decide
        // 24 Dec: the design-first refusal is gone (three false refusals in a day over everyday words); she sends design to an expert herself
        const tagWhy = tagVerdict(input.tool_input?.description, readTasksRaw(), matchCard);
        if (tagWhy) return deny(tagWhy);
      }
      // `heavy` is no longer a reason to refuse: a rotation must never block her work (15 Dec 2026). Kept in the signature for callers.
      if (input.tool_name === 'Agent' || input.tool_name === 'Task') {
        let ctx = '';
        try { ctx = contextFor ? contextFor(input.tool_input) : ''; } catch (err) { console.log(`[context] skipped: ${err?.message}`); }
        try { ctx = actionContext(input.tool_input, ctx); } catch (err) { console.log(`[context] action checklist skipped: ${err?.message}`); }
        gate?.onDispatch(input.tool_use_id, input.tool_input?.description);
        return withModel(input, ctx);
      }
      return {};
    }
    const desc = gate?.descOf(input.agent_id) || '';
    const worker = { worker: true, desc };
    if (MIND_TOOLS.includes(input.tool_name)) return deny('the mind belongs to una herself — a worker reports back and she writes it down', worker);
    if ((input.tool_name === 'Agent' || input.tool_name === 'Task') && input.tool_input?.run_in_background !== false) return deny(HELPERS_REASON, worker);
    if (input.tool_name !== 'Bash') return withModel(input);
    const cmd = String(input.tool_input?.command || '');
    const merge = parseMerge(cmd);
    if (merge) {
      const why = await mergeGate(merge);
      return why ? deny(`not merged: ${why}`, worker) : {};
    }
    const blocked = blockedBy(cmd);
    if (blocked) return deny(blocked.why, { ...worker, ask: blocked.ask });
    return {};
  };
}
/** Pushes are no longer counted (the per-message push lock was removed); kept so callers and tests keep working. */
export function postPushHook(gate) {
  return async () => ({});
}
function deny(reason, opts = {}) {
  console.log(`[fence] denied: ${reason}`);
  if (opts.worker) {
    const recent = blockedLog.some((b) => b.why === reason && Date.now() - b.at < 10 * 60 * 1000);
    if (!recent) blockedLog.push({ at: Date.now(), why: reason, ask: opts.ask || '', desc: opts.desc || '' });
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `Fenced by the hub: ${reason}.${opts.ask ? ` Ask: "${opts.ask}"` : ''}`,
    },
  };
}

// ── persistence: the hidden session id and the visible thread ─────────────────
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(s) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(s));
}
function clearState() {
  try { fs.unlinkSync(STATE_FILE); } catch {}
}
function loadThread() {
  try { return JSON.parse(fs.readFileSync(THREAD_FILE, 'utf8')); } catch { return []; }
}
function appendThread(entry) {
  const t = loadThread();
  const item = { t: Date.now(), ...entry };
  t.push(item);
  fs.writeFileSync(THREAD_FILE, JSON.stringify(t.slice(-THREAD_CAP)));
  return item;
}

// What a fresh hidden conversation reads before its first word: her local notes first, TrueMemory for history.
// Every file comes with its budget (continuity.mjs): the rules file is never cut, and nothing is ever cut silently.
const hubRead = (rel) => { try { return fs.readFileSync(path.join(HUB_DIR, rel), 'utf8'); } catch { return null; } };
/** The <plans> block: the plan file of every focus card (re-sent after a compaction too). */
export function plansBoot() {
  return plansBlock(readTasksRaw(), hubRead);
}
export function mindBoot(opening = 'normal') {
  const entries = [];
  const read = (rel, keep = 'head') => {
    const text = hubRead(rel);
    if (text == null) { entries.push({ rel, bytes: 0 }); return `(missing: ${rel})`; }
    const b = bootFile(text, rel, { keep });
    entries.push({ rel, bytes: b.bytes, cut: b.cut, over: b.over });
    return b.text;
  };
  const list = (rel) => {
    try { return fs.readdirSync(path.join(HUB_DIR, rel)).filter((f) => f.endsWith('.md')).join(', ') || '(none)'; } catch { return '(none)'; }
  };
  const outline = () => {
    try {
      const text = projectOutline(JSON.parse(fs.readFileSync(path.join(HUB_DIR, 'mind', 'project-map.json'), 'utf8'))) || '(empty)';
      const b = bootFile(text, 'mind/project-map.json');
      entries.push({ rel: 'mind/project-map.json', bytes: b.bytes, cut: b.cut, over: b.over });
      return b.text;
    } catch { return '(missing: mind/project-map.json)'; }
  };
  const has = (rel) => fs.existsSync(path.join(HUB_DIR, rel));
  const spokenBefore = loadThread().some((e) => e.kind === 'tally');
  const body = `=== mind/workload.md ===
${read('mind/workload.md')}

=== mind/agreement.md ===
${read('mind/agreement.md')}

=== mind/standing-rules.md ===
${read('mind/standing-rules.md', 'all')}
${has('mind/persona.md') ? `\n=== mind/persona.md ===\n${read('mind/persona.md')}\n` : ''}
=== cards/INDEX.md ===
${has('cards/INDEX.md') ? read('cards/INDEX.md') : '(no cards/INDEX.md yet)'}

=== project map (mind/project-map.json): project, feature, sub-feature — what ===
${outline()}`;
  const plans = plansBoot();
  entries.push({ rel: 'plans', bytes: Buffer.byteLength(plans, 'utf8') });
  const check = bootCheck(entries);
  console.log(`[boot] ${check.text.replace(/<[^>]+>/g, '').trim()}`);
  return `<mind>
First Contact: ${opening === 'restore' ? 'NOT NEEDED — we have met before; follow the <restore> instruction below instead of a blank-slate First Contact.' : spokenBefore ? 'ALREADY HAPPENED in this thread — do not re-introduce yourself or redo it; continue the conversation as the same una. If the agreement is still DRAFT, confirm what is left in passing.' : 'PENDING — this is the first time you speak in this thread.'}
Your working knowledge is LOCAL and below: before answering or acting on any topic, read the matching cards/<system>.md (the index lists each card's keywords) and the repo note mind/repos/<repo>.md. Call ask_mind (TrueMemory) for history — "what did we decide / what did we do last time". Keep the cards current: when you learn something durable about a system (a tool, a gotcha, a decision), update that card in the same turn. A file marked <cut> below is not complete here: read the rest from its path before answering anything it may cover. A file marked <over-budget> is complete but must be condensed in your first idle turn.
Cards: cards/ → ${list('cards')}; mind/repos/ → ${list('mind/repos')}; history/ → ${list('history')} (recall only).
${check.text}

${body}
</mind>
${plans}${opening === 'restore' ? `\n${RESTORE_NOTE}` : ''}`;
}

// ── how a fresh conversation opens: restore from TrueMemory on an empty machine that TrueMemory already knows ──
let pendingOpening = 'normal';
/** Decided before the first message reaches a fresh conversation (async: asks TrueMemory). Existing hubs never reach the network. */
async function prepareOpening() {
  pendingOpening = 'normal';
  if (live.q || loadState().sessionId || loadThread().some((e) => e.kind === 'tally')) return;
  const hubEmpty = hubIsEmpty(HUB_DIR);
  if (!hubEmpty) return;
  let tmConnected = false;
  let mindHasContent = false;
  try {
    tmConnected = !!(await tm.status()).connected;
    if (tmConnected) {
      const c = await tm.consult('Who is this person, how do they work, and what are they working on right now?');
      mindHasContent = (c?.excerpts || []).length > 0 || (c?.memories || []).length > 0;
    }
  } catch {}
  pendingOpening = decideOpening({ hubEmpty, tmConnected, mindHasContent });
  console.log(`[opening] ${pendingOpening} (hub empty, TrueMemory ${tmConnected ? (mindHasContent ? 'knows them' : 'knows nothing yet') : 'not connected'})`);
}

/** Every message carries the local time, whether it is her working hours, evening, night or the weekend, and when she last wrote (mind/hours.json sets the hours). */
function nowLine() {
  return nowLineText({ now: Date.now(), hours: loadHours(HUB_DIR), lastUserAt: night?.lastUserAt || 0 });
}

// Plain-English activity lines — the window shows what she's doing, never the machinery.
function activityLine(toolUse) {
  const name = toolUse.name || '';
  const input = toolUse.input || {};
  switch (name) {
    case 'Read': return 'checking my notes';
    case 'Write':
    case 'Edit': return 'writing it down';
    case 'Grep':
    case 'Glob': return 'searching my notes';
    case 'Task':
    case 'Agent': return `handing off: ${input.description || 'a task'}`.toLowerCase();
    case 'mcp__mind__ask_mind': return 'asking my mind';
    case 'mcp__mind__remember':
    case 'mcp__mind__save_knowledge': return 'writing it into my mind';
    case 'TodoWrite': return 'updating the plan';
    case 'WebFetch':
    case 'WebSearch': return 'looking something up';
    default: return 'thinking';
  }
}

// ── main tasks, live: her file + which tasks have workers running right now ──────
const TASKS_FILE = path.join(HUB_DIR, 'mind', 'main-tasks.json');
const CHECKS_DIR = path.join(HUB_DIR, 'mind', 'checks');
const CHECKS_FILE = path.join(DATA_DIR, '.checks.json');
function loadChecks() {
  try { return JSON.parse(fs.readFileSync(CHECKS_FILE, 'utf8')) || {}; } catch { return {}; }
}
/** A worker finished on "[Task] …": the task's result now waits for her own check. */
function recordWorkerDone(description) {
  const tag = taskOfWorker(description);
  const card = tag && matchCard(readTasksRaw(), tag);
  const slug = slugOf(card ? card.name : tag);
  if (!slug) return;
  const s = loadChecks();
  s[slug] = Date.now();
  try { fs.writeFileSync(CHECKS_FILE, JSON.stringify(s)); } catch {}
}
function checkMtime(slug) {
  try { return fs.statSync(path.join(CHECKS_DIR, `${slug}.md`)).mtimeMs; } catch { return null; }
}
function readTasksRaw() {
  let tasks = [];
  try { tasks = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8')); } catch {}
  return Array.isArray(tasks) ? tasks : [];
}
/** Raw tasks in a done-ish stage that she has not checked herself yet. */
function uncheckedNow() {
  return uncheckedTasks(readTasksRaw(), loadChecks(), checkMtime);
}
/** subtasks: plain strings (= "next") or {name,state}; anything else is dropped. */
function cleanSubtasks(v) {
  if (!Array.isArray(v)) return [];
  const states = ['doing', 'next', 'waiting', 'done'];
  const out = [];
  for (const e of v.slice(0, 30)) {
    const name = String(typeof e === 'string' ? e : e?.name ?? '').trim().slice(0, 120);
    if (!name) continue;
    const st = typeof e === 'object' && e && states.includes(e.state) ? e.state : 'next';
    out.push({ name, state: st });
  }
  return out;
}
function mainTasks(keepMerged = false) {
  const tasks = readTasksRaw();
  const running = [...live.workers.values()].filter((w) => w.shown);
  const runningOn = new Map();
  for (const w of running) {
    const card = matchCard(tasks, taskOfWorker(w.task));
    if (card) {
      runningOn.set(card, (runningOn.get(card) || 0) + 1);
    }
  }
  return tasks.slice(0, 40).filter((t) => keepMerged || String(t?.stage) !== 'merged').map((raw) => {
    const t = overlayTruth(raw, live.truth[String(raw?.name || '')]); // GitHub's counts in front of her line (truth.mjs)
    const name = String(t?.name || '').slice(0, 60);
    // the window shows her card as written; an unchecked result is her turn's <unchecked> note, never a label on the card
    return {
      name,
      title: String(t?.title || '').slice(0, 70),
      now: String(t?.now || '').slice(0, 90),
      project: String(t?.project || '').slice(0, 40),
      stage: String(t?.stage || 'plan'),
      state: String(t?.state || 'waiting'),
      line: String(t?.line || '').slice(0, 140),
      focus: t?.focus === true,
      subtasks: cleanSubtasks(t?.subtasks),
      items: cleanItems(t?.items),
      running: runningOn.get(raw) || 0,
    };
  });
}
/** A worker started on "[Task] …" and that task has no card yet → add it, so nothing runs unseen. */
function ensureCard(description) {
  const m = String(description || '').match(/^\s*\[([^\]]{2,60})\]\s*(.*)$/);
  if (!m) return;
  const name = m[1].trim();
  let tasks = [];
  try { tasks = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8')); } catch {}
  if (!Array.isArray(tasks)) tasks = [];
  if (matchCard(tasks, name)) return; // same task under a slightly different tag — never a duplicate card
  tasks.push({ name, title: name, project: '', stage: 'build', state: 'moving', line: '', now: m[2].slice(0, 90), focus: false });
  try { fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks, null, 1)); console.log(`[cards] added "${name}" (worker started, no card)`); } catch {}
  pushTasks();
}

/** What finished today (mind/done.md, today's section) — the Note view strikes these through. */
const DONE_FILE = path.join(HUB_DIR, 'mind', 'done.md');
function doneTodayList() {
  try { return doneToday(fs.readFileSync(DONE_FILE, 'utf8'), new Date()); } catch { return []; }
}
let lastTasks = '';
function pushTasks(force = false) {
  const tasks = mainTasks(true);
  const done = doneTodayList();
  const key = JSON.stringify({ tasks, done });
  if (!force && key === lastTasks) return;
  lastTasks = key;
  broadcast({ type: 'tasks', tasks, doneToday: done });
}
const progress = createScheduler({ hub: HUB_DIR, stateFile: path.join(DATA_DIR, '.progress.json'), log: (m) => console.log(m) });
// ── worktree cleanup: when a task closes (done stage or gone from main-tasks.json) its worktrees are removed if provably safe ──
const CLEANUP_STATE = path.join(DATA_DIR, '.cleanup.json');
// finish-first nudge: a NEW card while LOAD_NUDGE_AT or more are open queues one <load> note for her next turn
const LOAD_NUDGE_AT = Number(process.env.LOAD_NUDGE_AT || 8);
const knownCards = new Set();
const loadNotes = [];
let loadBaselined = false;
function loadCheck() {
  const tasks = readTasksRaw();
  if (!tasks.length) return;
  if (!loadBaselined) { loadBaselined = true; loadNudge(tasks, knownCards, Infinity); return; } // existing cards never trigger
  const { note } = loadNudge(tasks, knownCards, LOAD_NUDGE_AT);
  if (note) { loadNotes.push(note); console.log('[load] too many open, nudge queued'); }
}
const cleanupOn = process.env.SAHAR_CLEANUP !== 'off';
const cleanupNotes = []; // short "kept: why" lines, handed to her with the person's next message
let cleanupBusy = false;
let cleanupTimer = null;
const loadCleanup = () => { try { return JSON.parse(fs.readFileSync(CLEANUP_STATE, 'utf8')); } catch { return { tasks: {}, lastFullDay: '' }; } };
const saveCleanup = (s) => { try { fs.writeFileSync(CLEANUP_STATE, JSON.stringify(s, null, 1) + '\n'); } catch {} };
async function cleanupPass({ closedTasks = null } = {}) {
  if (!cleanupOn || cleanupBusy) return;
  cleanupBusy = true;
  try {
    const filter = closedTasks ? (w) => closedTasks.some((t) => matchesTask(t, w)) : null;
    const out = await runCleanup({ apply: true, filter, hub: HUB_DIR, log: (m) => console.log(m) });
    const t = out.report.totals;
    console.log(`[cleanup] ${closedTasks ? `closed task ${closedTasks.map((x) => x.name).join(', ')}` : 'full pass'}: ${out.removed.length} removed, ${t.keep} kept, ${out.failed.length} failed`);
    const note = keptNote(closedTasks ? out.rows : out.rows.filter((r) => r.verdict === 'keep' && r.codes?.some((c) => c === 'uncommitted' || c === 'unpushed')));
    if (note) cleanupNotes.push(closedTasks ? note : `full pass kept worktrees with unfinished work:\n${note}`);
    for (const f of out.failed) cleanupNotes.push(`could not remove ${path.basename(f.row.path)}: ${f.why}`);
  } catch (err) { console.log(`[cleanup] pass failed: ${err?.message}`); }
  cleanupBusy = false;
}
/** Debounced: read the cards, find the tasks that just closed, clean their worktrees. First run only records the baseline. */
function cleanupPoke() {
  if (!cleanupOn) return;
  clearTimeout(cleanupTimer);
  cleanupTimer = setTimeout(async () => {
    const st = loadCleanup();
    const baseline = !st.tasks || !Object.keys(st.tasks).length;
    const { closed, next } = diffClosed(readTasksRaw(), st.tasks || {});
    saveCleanup({ ...st, tasks: next });
    if (baseline || !closed.length) return;
    await cleanupPass({ closedTasks: closed });
  }, 20000);
  cleanupTimer.unref?.();
}
function cleanupNoteForPrefix() {
  if (!cleanupNotes.length) return '';
  const n = cleanupNotes.splice(0).join('\n');
  return `<cleanup>Worktree cleanup kept or could not remove these. Tell the person in one short line why, in plain words, and do nothing else about it:\n${n}</cleanup>\n`;
}
function cleanupFullPassDaily(now = Date.now()) {
  const day = dayKey(now, DAY_TZ);
  const st = loadCleanup();
  if (st.lastFullDay === day) return;
  saveCleanup({ ...st, lastFullDay: day });
  cleanupPass();
}
function watchTasks() {
  fs.mkdirSync(path.dirname(TASKS_FILE), { recursive: true });
  try {
    fs.watch(path.dirname(TASKS_FILE), (_e, f) => {
      if (f === 'main-tasks.json' || f === 'done.md') setTimeout(() => pushTasks(), 150);
      if (f === 'main-tasks.json' || f === 'standing-rules.md' || f === 'agreement.md') { progress.poke(); cleanupPoke(); loadCheck(); } // progress memories + knowledge docs, debounced, non-blocking
    });
  } catch {}
  fs.mkdirSync(CHECKS_DIR, { recursive: true });
  try { fs.watch(CHECKS_DIR, () => setTimeout(() => pushTasks(), 150)); } catch {}
}

// ── live clients (Server-Sent Events) ─────────────────────────────────────────
const clients = new Set();
function broadcast(payload) {
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try { res.write(line); } catch {}
  }
}

let lastPost = { text: '', at: 0 };
// ── the one long-lived conversation ───────────────────────────────────────────
const live = {
  q: null,             // the SDK query
  push: null,          // feeds a user message into it
  close: null,         // ends its input stream
  turnActive: false,   // she is composing a reply right now
  rotateSoon: false,   // the context passed the rotation line while work ran: told once (launches stay open)
  topicSent: new Set(), // cards / repo notes already attached as topic notes in THIS conversation; emptied when a new one starts
  workers: new Map(),  // task_id → { agent, model, task, shown, started, backgrounded, gen, boxMs, warned } — only what is really running now
  endedWorkers: new Map(), // task_id → entry removed before its closing notification arrived (see workers.mjs)
  gen: 0,              // which conversation (CLI process) a task belongs to; its tasks end with it
  workerByToolUse: new Map(), // tool_use_id → { agent, model, task }
  mainModel: '',
  lastCtx: 0,
  windowSize: 200000,
  rotating: false,
  answeringQuestion: false, // the current turn answers the person's question: nothing may be changed in reply to it (guard.mjs)
  turnFromUser: false,      // the current turn answers the person (not a worker report or a clock note)
  auditing: false,          // one claim audit at a time
  lastNudge: {},            // supervisor: card name → last nudge time
  truth: {},                // card name → GitHub summary of its PRs (truth.mjs), refreshed every 5 min
  heldDuringHidden: [],     // messages that arrive during a hidden write-down: delivered right after it, never answered inside it
  missedDuringHidden: [],   // workers that finished during a hidden write-down: she is told right after it
  lastUserAt: 0,            // when the person last wrote: a status-only line long after it is noise
  unanswered: '',           // the person's latest message while it still waits for an answer
  verifyTries: 0,           // check-before-speaking: one hidden round to check facts, then the message goes out clean
  evidenceLog: [],          // what her own looks returned, the last ~25k characters: what she has actually checked
  speakChain: Promise.resolve(),
  turnEvidence: [],         // what her own checks returned this turn (for the claim audit)
  turnFromUserFlag: false,
  hiddenTurn: '',      // 'checkpoint' | 'reload' while a hidden write-down / re-read turn runs: its reply never reaches the thread
  lastCheckpointCtx: 0, // context size at the last write-down (checkpoint, reload or rotation)
  reloadAfterCompaction: false, // the runtime compacted the conversation: hand her the mind and plans again after this turn
  pendingInput: () => 0, // messages queued for the conversation but not yet read by it
  ourInterrupt: false, // we interrupted the current turn (Escape with no worker running): its failed result is not an error
  muted: false,        // Escape while workers ran: the turn goes on (an interrupt would kill every worker) but nothing more of it reaches the window
  lastInterruptAt: 0,  // when the server last sent an SDK interrupt (the safety net looks for dead workers around it)
  died: [],            // workers an interrupt killed anyway (safety net): [{ id, task, model, started, diedAt, reported }]
  steer: null,         // { how, answering, doing, said } carried onto the person's next message after an interrupt
  turnAnswering: '',   // the person's message the current turn answers
  turnSaid: [],        // what she has said so far in the current turn
  lastActivity: '',    // her last activity line ("checking my notes", "handing off: …")
  heldDuringRotation: [], // messages that arrive while she writes down; delivered to the fresh conversation
  recentWords: [],     // the person's last few messages (display/debug only; push unlock lives in pushGate)
  lastActivityAt: Date.now(), // last message or worker finish (rotation waits for quiet)
  pendingMarks: {},    // morning/wrap/ask marks, committed only once the turn that carried them succeeds
};
const pushGate = createPushGate();

function modelMenu() {
  return { models: MODEL_CHOICES.map((id) => ({ id, label: modelLabel(id) })), modelId: MAIN_MODEL };
}

function recentUserText() {
  return live.recentWords.join('\n\u0000');
}

function makeInput() {
  const pending = [];
  let wake = null;
  let ended = false;
  async function* stream() {
    while (!ended) {
      if (pending.length === 0) {
        await new Promise((r) => { wake = r; });
        wake = null;
        continue;
      }
      yield pending.shift();
    }
  }
  return {
    stream: stream(),
    size() { return pending.length; },
    push(text, extraBlocks = []) {
      pending.push({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text }, ...extraBlocks] },
        parent_tool_use_id: null,
        session_id: '',
      });
      if (wake) wake();
    },
    end() {
      ended = true;
      if (wake) wake();
    },
  };
}

// The last TrueMemory proof result, kept so the panel can show it again after a page refresh.
let lastProof = null;

function setBusy(on) {
  live.turnActive = on;
  broadcast({ type: 'busy', on });
}

/** The live worker count changed: tell the window and refresh the cards' "working" marks. */
function workersChanged() {
  broadcast({ type: 'workers', count: runningWorkers(live.workers) }); // workers only; their shell commands are not workers
  pushTasks();
  // remembered across a restart, so the boot can say which workers died with it (see restartNote)
  try { saveState({ ...loadState(), running: [...live.workers.values()].filter((w) => w.shown).map((w) => ({ task: w.task, model: w.model, started: w.started })) }); } catch {}
}

function startConversation({ resume } = {}) {
  const input = makeInput();
  const gen = ++live.gen;
  const q = query({
    prompt: input.stream,
    options: {
      cwd: HUB_DIR,
      model: MAIN_MODEL,
      ...(resume ? { resume } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: UNA_STYLE },
      // 'project' only: the hub's CLAUDE.md and .claude/settings.json are her one job description. The person's global
      // ~/.claude/CLAUDE.md (rules for ordinary coding sessions) is NOT loaded any more: it contradicted the hub's rules
      // (propose-and-stop vs never-stall) and both were being read at once (17 Dec 2026).
      settingSources: ['project'],
      agents: AGENTS,
      // Without this declaration the CLI fails closed: an interrupt of her turn kills EVERY background worker
      // (sdk.d.ts Options.perTaskStopAffordance). Declared, an interrupt only aborts the turn. The server still never
      // interrupts while a worker runs (see /stop); this is the second lock.
      perTaskStopAffordance: true,
      permissionMode: 'default',
      canUseTool: async (_name, toolInput) => ({ behavior: 'allow', updatedInput: toolInput }),
      mcpServers: { mind: mindServer },
      hooks: {
        PreToolUse: [{ hooks: [fenceHook(recentUserText, nightCapReached, pushGate, (ti) => hubContext(ti), () => live.rotateSoon, () => live.answeringQuestion)] }],
        PostToolUse: [{ matcher: 'Bash', hooks: [postPushHook(pushGate)] }],
      },
    },
  });
  live.q = q;
  live.push = input.push;
  live.pendingInput = input.size;
  live.hiddenTurn = '';
  live.lastCheckpointCtx = 0;
  live.reloadAfterCompaction = false;
  live.close = () => { input.end(); try { q.close(); } catch {} };
  consume(q, gen).finally(() => {
    // this conversation's CLI process is gone, and every worker and background shell it ran went with it
    if (conversationEnded(live.workers, gen)) workersChanged();
  }).catch((err) => {
    console.log(`[conversation] ended with error: ${err?.message}`);
    if (isUsageLimit(err?.message)) {
      live.q = null;
      live.push = null;
      claudeTurnFailed(err.message);
      return;
    }
    if (resume && /resume|session|conversation|not found|no such/i.test(String(err?.message))) {
      clearState();
      say('I lost my thread for a moment and rebuilt it from my notes.');
    } else {
      say(`Something broke on my side — not a quiet day: ${err?.message}`);
    }
    live.q = null;
    live.push = null;
    setBusy(false);
  });
  return q;
}

function say(text) {
  const item = appendThread({ kind: 'tally', text, model: modelLabel(live.mainModel) });
  broadcast({ type: 'text', text, model: item.model });
}

async function consume(q, gen = live.gen) {
  for await (const m of q) {
    if (m.type === 'system' && m.subtype === 'init') {
      live.mainModel = m.model;
      saveState({ ...loadState(), sessionId: m.session_id });
      broadcast({ type: 'model', model: modelLabel(m.model) });
    } else if (m.type === 'system' && m.subtype === 'task_started') {
      const meta = live.workerByToolUse.get(m.tool_use_id) || {
        agent: m.subagent_type || 'worker', model: AGENT_MODEL[m.subagent_type] ? ALIAS_LABEL[AGENT_MODEL[m.subagent_type]] : '', task: m.description,
      };
      if (m.ambient) continue;
      // Only real workers (Agent tasks) show in the thread; a worker's own background
      // commands still count as running work while they are alive, so a restart never cuts them off.
      const entry = workerStarted(live.workers, m, meta, gen);
      if (!entry) continue;
      entry.own = live.workerByToolUse.has(m.tool_use_id); // launched by her, not a worker's helper
      if (!entry.own) entry.parents = [...live.workers].filter(([id, w]) => w.own && id !== m.task_id).map(([id]) => id);
      live.endedWorkers.delete(m.task_id);
      pushGate.bindTask(m.tool_use_id, m.task_id);
      live.lastActivityAt = Date.now();
      // a worker whose [tag] names no card is refused at launch (guard.mjs); no card is ever made from a tag (21 Dec)
      workersChanged();
    } else if (m.type === 'system' && m.subtype === 'task_updated') {
      // a task that was killed or ended drops off the count at once, even if no notification follows
      const { changed, removed } = workerUpdated(live.workers, m);
      if (removed) rememberEnded(live.endedWorkers, m.task_id, removed);
      if (removed && removed.status !== 'completed') scanDiedWorkers([[m.task_id, removed]]); // safety net: killed by an interrupt?
      if (changed) workersChanged();
    } else if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
      // the CLI's own list of live background tasks: the source of truth for what is still running
      const { changed, removed } = liveTasksChanged(live.workers, m.tasks, gen);
      for (const [id, entry] of removed) rememberEnded(live.endedWorkers, id, entry);
      if (removed.length) scanDiedWorkers(removed); // safety net: a worker that vanished may have died to an interrupt
      if (changed) workersChanged();
    } else if (m.type === 'system' && m.subtype === 'compact_boundary') {
      // the runtime squeezed the conversation into a summary: after this turn she gets the mind and plans again, verbatim
      const cm = m.compact_metadata || {};
      console.log(`[compaction] ${cm.trigger || '?'}: ${cm.pre_tokens || '?'} → ${cm.post_tokens || '?'} tokens — mind and plans will be re-sent after this turn`);
      live.reloadAfterCompaction = true;
    } else if (m.type === 'system' && m.subtype === 'task_notification') {
      const meta = workerFinished(live.workers, m) || live.endedWorkers.get(m.task_id);
      if (meta && m.status !== 'completed') scanDiedWorkers([[m.task_id, meta]]); // safety net: killed by an interrupt?
      live.endedWorkers.delete(m.task_id);
      pushGate.finish(m.task_id);
      live.lastActivityAt = Date.now();
      if (meta && meta.shown && !m.ambient && m.status === 'completed') recordWorkerDone(meta.task);
      workersChanged();
      if (meta && meta.shown && !m.ambient) {
        const item = appendThread({ kind: 'worker', phase: 'done', status: m.status, agent: meta.agent, model: meta.model, task: meta.task, ...(m.output_file ? { outputFile: m.output_file } : {}) });
        broadcast({ type: 'worker', ...item });
        if (meta.own === false && Array.isArray(meta.parents) && meta.parents.length && meta.parents.every((id) => !live.workers.has(id))) {
          console.log(`[orphan] "${meta.task}" finished after its lead ended — handing it to her`);
          deliver(`${nowLine()}\n${orphanNote(meta.task, m.output_file)}`, [], { system: true });
        } else if (meta.own !== false && live.hiddenTurn) {
          live.missedDuringHidden.push(meta.task);
        }
      }
    } else if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
      // what her own checks returned this turn: evidence for the claim audit
      for (const b of m.message.content) {
        if (b?.type !== 'tool_result') continue;
        const c = typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content.map((x) => x?.text || '').join('') : '');
        if (c && live.turnEvidence.join('').length < 20000) live.turnEvidence.push(c.slice(0, 2500));
      }
    } else if (m.type === 'assistant') {
      if (m.parent_tool_use_id) continue; // a worker's own messages — not una speaking
      if (!live.turnActive && !live.muted) setBusy(true); // a muted turn (Stop while workers ran) shows as idle
      const u = m.message?.usage;
      if (u) live.lastCtx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      for (const block of m.message.content) {
        if (block.type === 'text' && block.text.trim()) {
          if (live.rotating || live.hiddenTurn) continue; // a write-down or re-read turn: nothing of it reaches the thread
          if (night.nightActive) { nightHeard(block.text); continue; }
          if (live.muted) continue; // the person pressed Stop while workers ran: the rest of this reply is not shown
          if (Date.now() - live.lastUserAt > 180000 && isEmptyStatus(block.text)) { console.log(`[quiet] dropped: ${block.text.replace(/\s+/g, ' ').slice(0, 100)}`); continue; }
          live.turnSaid.push(block.text);
          say(block.text); // straight to the person (23 Dec: the per-reply check made her slow; removed)
        } else if (block.type === 'tool_use') {
          live.lastActivity = activityLine(block);
          if (!live.muted) broadcast({ type: 'status', text: live.lastActivity });
          if (block.name === 'Task' || block.name === 'Agent') {
            const t = block.input?.subagent_type || 'general-purpose';
            const alias = defaultWorkerModel(block.input);
            const meta = {
              agent: t,
              model: alias ? ALIAS_LABEL[alias] || modelLabel(alias) : 'same model',
              task: block.input?.description || '',
              boxMs: timeBoxMs(block.input?.prompt),
            };
            live.workerByToolUse.set(block.id, meta);
            const item = appendThread({ kind: 'worker', phase: 'start', ...meta });
            broadcast({ type: 'worker', ...item });
          }
        }
      }
    } else if (m.type === 'rate_limit_event') {
      live.limitInfo = m.rate_limit_info || null; // 'rejected' = Claude's limit is reached; the failed result that follows is treated as a limit
    } else if (m.type === 'result') {
      const mu = m.modelUsage?.[live.mainModel];
      if (mu?.contextWindow) live.windowSize = mu.contextWindow;
      // Loud, never quiet: a turn that failed (usage limit, API error) is shown in the thread.
      const ours = live.ourInterrupt;
      live.ourInterrupt = false;
      live.muted = false; // a muted turn ends here; the next one is shown again
      const saidThisTurn = live.turnSaid.join('\n');
      const turnEvidence = live.turnEvidence.splice(0).join('\n\n');
      live.turnSaid = [];
      if (turnEvidence) { live.evidenceLog.push(turnEvidence); while (live.evidenceLog.join('').length > 25000 && live.evidenceLog.length > 1) live.evidenceLog.shift(); }
      if (ours && (m.is_error || (m.subtype && m.subtype !== 'success'))) {
        // Escape with no worker running: the cut reply is not a failure, the next message carries the context
        console.log('[steer] turn interrupted on purpose');
        live.nightTurn = false;
        setBusy(false);
        afterTurn();
        continue;
      }
      if (m.is_error || (m.subtype && m.subtype !== 'success')) {
        let why = (typeof m.result === 'string' && m.result.trim()) || (m.errors || []).join('; ') || m.subtype;
        if (live.limitInfo?.status === 'rejected' && !isUsageLimit(why)) why = `${why} (usage limit reached)`;
        claudeTurnFailed(why);
        continue;
      }
      live.limitInfo = null;
      commitMarks();
      live.nightTurn = false;
      if (live.hiddenTurn) {
        console.log(`[${live.hiddenTurn}] done (context ${live.lastCtx})`);
        live.hiddenTurn = '';
        setBusy(false);
        const held = live.heldDuringHidden.splice(0);
        const missed = live.missedDuringHidden.splice(0);
        if (held.length || missed.length) console.log(`[hidden] delivering ${held.length} held message(s), ${missed.length} missed report(s)`);
        for (const h of held) deliver(h.text, h.attachments, h.opts);
        if (missed.length) deliver(`${nowLine()}\n${missedNote(missed)}`, [], { system: true });
        if (!held.length && !missed.length) afterTurn();
        continue;
      }
      setBusy(false);
      afterTurn();
    }
  }
}

/** A hidden turn: a write-down (checkpoint) or a re-read (after a compaction). Its reply never reaches the thread; her next message simply queues behind it. */
function pushHidden(kind, text) {
  if (!live.push || live.rotating || live.hiddenTurn) return false;
  live.hiddenTurn = kind;
  live.lastCheckpointCtx = live.lastCtx;
  console.log(`[${kind}] hidden turn (context ${live.lastCtx})`);
  live.push(text);
  if (!live.turnActive) setBusy(true);
  return true;
}
/** Write the mind down between turns whenever the conversation grew by CHECKPOINT_EVERY tokens and things are quiet — workers or not. */
function maybeCheckpoint() {
  const due = checkpointDue({
    ctx: live.lastCtx, lastCheckpointCtx: live.lastCheckpointCtx, turnActive: live.turnActive, rotating: live.rotating, hidden: !!live.hiddenTurn,
    pendingInput: live.pendingInput(), sinceActivityMs: Date.now() - live.lastActivityAt, hasConversation: !!live.push,
  });
  return due && pushHidden('checkpoint', `${nowLine()}\n${CHECKPOINT_PROMPT}`);
}

// After each reply: re-send the mind if the runtime compacted, rotate if heavy and idle, otherwise checkpoint if due.
function afterTurn() {
  if (live.reloadAfterCompaction && !live.rotating) {
    live.reloadAfterCompaction = false;
    pushHidden('reload', afterCompactionPrompt({ mind: mindBoot('normal'), plans: '', openWork: openWorkNow() })); // mindBoot already carries the plans
    return;
  }
  if (live.rotating) {
    console.log('[rotate] written down — the next message starts fresh from the mind');
    live.rotating = false;
    live.rotateSoon = false;
    live.reloadAfterCompaction = false;
    live.hiddenTurn = '';
    live.topicSent.clear(); // the next conversation has seen none of them
    live.close?.();
    live.q = null;
    live.push = null;
    clearState();
    applySync({ hub: HUB_DIR, log: (m) => console.log(`[tm-sync] ${m}`) }).then((r) => console.log(`[tm-sync] after rotation: ${r.uploaded} new, ${r.replaced} replaced, ${r.memories} memories, ${r.errors.length} errors`)).catch((err) => console.log(`[tm-sync] skipped: ${tm.friendlyError(err)}`));
    const held = live.heldDuringRotation.splice(0);
    for (const m of held) deliver(m.text, m.attachments, m.opts);
    return;
  }
  const share = live.windowSize ? live.lastCtx / live.windowSize : 0;
  saveState({ ...loadState(), lastCtx: live.lastCtx, share: Number(share.toFixed(3)) });
  if (maybeRotate()) return;
  if (maybeCheckpoint()) return;
  // heavy but busy (workers or unchecked verdicts): say so once; launches stay open (the fence never refuses for this)
  if (!live.rotateSoon && (live.lastCtx >= ROTATE_TOKENS || (live.windowSize && live.lastCtx / live.windowSize >= ROTATE_AT)) && (live.workers.size > 0 || uncheckedNow().length > 0)) {
    live.rotateSoon = true;
    console.log(`[rotate] heavy (${live.lastCtx}) but busy — rotation waits for the workers; launches stay open; the mind is written down at every checkpoint meanwhile`);
    deliver(`${nowLine()}\n${rotateSoonNote(live.lastCtx, ROTATE_TOKENS)}`, [], { system: true });
    return;
  }
  nightCapCheck();
}

/** Rotate only when heavy AND idle (no workers, no turn, no unchecked verdict, 2 minutes quiet). Also polled on a timer, since a busy moment can end without another turn. */
function maybeRotate() {
  const d = rotateDecision({
    ctx: live.lastCtx, windowSize: live.windowSize, rotateAt: ROTATE_AT, rotateTokens: ROTATE_TOKENS,
    workers: live.workers.size, turnActive: live.turnActive, rotating: live.rotating, hasConversation: !!live.push,
    unchecked: uncheckedNow().length, sinceActivityMs: Date.now() - live.lastActivityAt,
  });
  if (!d.rotate || live.hiddenTurn) return false;
  console.log(`[rotate] context ${live.lastCtx}/${live.windowSize} — idle, writing down first`);
  live.rotating = true;
  live.push(ROTATION_PROMPT);
  return true;
}
/** A morning/wrap/ask mark counts only once the turn that carried it succeeded. */
function commitMarks() {
  const p = live.pendingMarks;
  live.pendingMarks = {};
  if (!p.morningDay && !p.wrapDay && !p.askedAt) return;
  if (p.morningDay) night.lastMorningDate = p.morningDay;
  if (p.wrapDay) night.lastWrapDate = p.wrapDay;
  if (p.askedAt) night.askedAt = p.askedAt;
  saveNight();
}

/** A dropped file, resolved safely inside the upload folder — or null. */
function uploadedFile(name) {
  const safe = path.basename(String(name || ''));
  const full = path.join(UPLOAD_DIR, safe);
  return safe && fs.existsSync(full) ? { name: safe, full } : null;
}

// opts.user: typed by the person (ends a night shift with a briefing). opts.night: the server's own night-shift note.
function deliver(text, attachments = [], opts = {}) {
  // The first message of the day on a heavy, idle conversation: write the mind down and rotate FIRST; her message is held and answered by the fresh conversation (same thread).
  if (opts.user && live.q && live.push && !live.rotating && !live.turnActive && morningDue({ now: Date.now(), lastMorningDate: night.lastMorningDate }) && morningRotateDue({ ctx: live.lastCtx, workers: live.workers.size, threshold: MORNING_ROTATE_TOKENS })) {
    console.log(`[rotate] morning write-down first (context ${live.lastCtx})`);
    live.rotating = true;
    live.push(ROTATION_PROMPT);
    setBusy(true);
  }
  // Never feed a message into a conversation that is being written down and closed —
  // it would be answered inside the hidden rotation turn and the reply lost.
  if (live.rotating) {
    live.heldDuringRotation.push({ text, attachments, opts });
    if (!live.turnActive) setBusy(true);
    return;
  }
  // the same for a hidden write-down or re-read: a message answered inside it would never be shown (22 Dec)
  if (live.hiddenTurn) {
    live.heldDuringHidden.push({ text, attachments, opts });
    return;
  }
  if (opts.user) { live.unanswered = text; live.verifyTries = 0; live.lastUserAt = Date.now(); }
  live.lastActivityAt = Date.now();
  // A night-shift note must never count as the person's words (it mentions "push" and "PR"). Each of the person's
  // messages replaces the push allowance: no push word → nothing is unlocked for what she dispatches in reply.
  if (opts.system) {
    // a worker's report — not the person's words, so the push allowance is left exactly as it is
  } else if (!opts.night && !opts.wrap) {
    live.recentWords = [...live.recentWords, text].slice(-3);
    pushGate.onMessage(text, readTasksRaw().map((t) => String(t?.name || '')).filter(Boolean));
  } else {
    pushGate.clearLive();
  }
  if (opts.user) live.turnAnswering = text;
  if (opts.user) {
    live.answeringQuestion = isQuestionOnly(text);
    const holding = /^\s*(?:no,?\s+)?(?:stop|hold|wait)\b|\bstop (?:everything|anything|all)\b|\bjust stop\b/i.test(text);
    setHold(holding);
  } else if (opts.night || opts.wrap || opts.supervisor) live.answeringQuestion = false;
  live.turnFromUser = !!opts.user;
  const cards = mainTasks().map((t) => `${t.title || t.name} (${t.stage})`).join(' · ') || 'none';
  let prefix = nowLine() + `\n<cards>Cards now: ${cards}. If this message starts, agrees or names a task with no card, add its card now; if it closes, merges, drops or parks one, remove that card now.</cards>\n`;
  // Context on request: the notes of the project/feature/task this person message is about (never for night, wrap or worker notes).
  // Each card / repo note goes in whole only once per conversation (later: "already attached"); the block is capped at 4 KB.
  if (opts.user) {
    try {
      if (!live.q && !loadState().sessionId) live.topicSent.clear(); // this message starts a fresh conversation
      const tn = topicNotes(text, HUB_DIR, live.topicSent);
      for (const l of tn.attached || []) live.topicSent.add(l);
      prefix += `${tn.block}\n`;
    } catch (e) { console.log('[topic-notes] failed:', e?.message); }
  }
  const today = workDayKey(Date.now(), DAY_TZ);
  const morning = opts.user && morningDue({ now: Date.now(), lastMorningDate: night.lastMorningDate }) && live.pendingMarks.morningDay !== today;
  if (morning) {
    // marked done only when the turn succeeds (commitMarks), so a briefing lost to a limit is given on the next message
    live.pendingMarks.morningDay = today;
    const ask = askDue({ now: Date.now(), answeredAt: usageAnsweredAt(), askedAt: night.askedAt });
    if (ask) live.pendingMarks.askedAt = Date.now();
    prefix += `<morning>${morningNote(ask)}${night.nightActive ? ' The night shift ran too: merge it into this same briefing, not a second one.' : ''}</morning>\n`;
  }
  if (opts.user && night.nightActive) {
    prefix += `<briefing>The person is back after your night shift. Open mind/night/${nightDate()}.md and any other file in mind/night from this shift, then start your reply with ONE short briefing (merged with the <morning> note if there is one): Done (checked and passed) / Decided alone (each with its reason and how to undo it) / Needs you (questions and blockers, with the evidence). Update the cards and main-tasks.json to match, then answer their message.</briefing>\n`;
    night.nightActive = false;
    night.nightIdle = false;
    saveNight();
  }
  if (opts.user && live.steer) { prefix += steerNote(live.steer); live.steer = null; }
  if (opts.memory) prefix += `<memory>What your mind (TrueMemory) holds about this message, read before you answer or act; it outranks your guess:\n${opts.memory}\n</memory>\n`;
  if (opts.user) live.muted = false; // their next message may be folded into the muted turn: her answer to it must show
  // safety net: workers an interrupt killed are reported in the very next <open-work>, whatever the message is
  if (live.died.some((d) => !d.reported)) prefix += `${openWorkNow()}\n`;
  prefix += cleanupNoteForPrefix();
  if (loadNotes.length) prefix += loadNotes.splice(0).join('\n') + '\n';
  prefix += blockedNote();
  prefix += uncheckedNote(uncheckedNow());
  // Every file is named with its local path (workers open it from there); images small
  // enough are also attached so she sees them herself.
  const blocks = [];
  const lines = [];
  for (const a of attachments) {
    const f = uploadedFile(a.name);
    if (!f) continue;
    lines.push(`- ${a.label || f.name} → ${f.full}`);
    const size = fs.statSync(f.full).size;
    if (IMAGE_TYPES.has(a.type) && size <= MAX_INLINE_IMAGE_BYTES) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: a.type, data: fs.readFileSync(f.full).toString('base64') } });
    }
  }
  const files = lines.length ? `\n\n<attached>The person attached these files (saved on this machine; hand a worker the path when it needs them):\n${lines.join('\n')}</attached>` : '';
  if (opts.wrapDay) live.pendingMarks.wrapDay = opts.wrapDay;
  deliverToClaude({
    prefix, body: (text || '(see the attached files)') + files, text, blocks, opening: pendingOpening,
  });
}

function deliverToClaude({ prefix, body, text, blocks, opening }) {
  let first = '';
  if (!live.q) {
    const { sessionId } = loadState();
    startConversation({ resume: sessionId });
    if (!sessionId) {
      first = `${mindBoot(opening)}
${historyBlock(loadThread(), { exceptLast: text })}
${openWorkNow()}
`;
      pendingOpening = 'normal';
    }
  }
  live.push(first + prefix + body, blocks);
  if (!live.turnActive) setBusy(true);
}

function openWorkNow() {
  const tz = DAY_TZ;
  const running = [...live.workers.entries()].filter(([, w]) => w.shown !== false).map(([id, w]) => ({
    tag: taskOfWorker(w.task) || '', task: w.task, model: w.model, started: w.started || Date.now(), status: 'running',
    report: w.dir ? path.join(w.dir, 'final.txt') : `(arrives as a task notification, id ${id})`,
  }));
  const tasks = readTasksRaw();
  const seen = new Set(), finished = [];
  for (const e of loadThread().slice(-400).reverse()) {
    if (e.kind !== 'worker' || e.phase !== 'done' || Date.now() - e.t > 48 * 3600e3) continue;
    const tag = taskOfWorker(e.task), card = tag && matchCard(tasks, tag), slug = slugOf(card ? card.name : tag);
    const key = `${e.task}`; if (seen.has(key)) continue; seen.add(key);
    const checked = slug ? checkMtime(slug) : null;
    if (checked && checked >= e.t) continue;
    finished.push({ tag: tag || '', task: e.task, model: e.model, finishedAt: e.t, status: e.status || 'finished', report: e.outputFile || '' });
    if (finished.length >= 15) break;
  }
  live.died = live.died.filter((d) => Date.now() - d.diedAt < 24 * 3600e3);
  const died = live.died.map((d) => ({ tag: taskOfWorker(d.task) || '', task: d.task, model: d.model, diedAt: d.diedAt }));
  for (const d of live.died) d.reported = true;
  return openWorkBlock({ running, finished: finished.reverse(), died, cards: tasks, now: Date.now(), tz });
}
function claudeTurnFailed(why) {
  console.log(`[turn] failed: ${why}`);
  nightTurnFailed(why, { quiet: true }); // the failure line below already says it, with the reset time
  say(`That didn't go through on my side — ${why}`);
  live.pendingMarks = {}; // a morning/wrap that did not land is not "done" — it is retried
  live.nightTurn = false;
  setBusy(false);
  afterTurn();
}

const MORNING_BASE = "First message of the day. Before answering, call ask_mind, then open with ONE short briefing: today's focus (main-tasks.json and mind/workload.md); what is due, or waiting on someone and for how long; the items nearest to done to close first; what you will start now.";
const MORNING_ASK = " No calendar is connected: end with ONE line asking any meetings today to plan around, and roughly how much of this week's usage is left; save meetings via remember() and the budget as {\"weeklyRemainingUnits\": N, \"setAt\": epoch ms} in .budget.json. Ask it this once; if the person does not answer, let it go.";
const MORNING_NO_ASK = " Do NOT ask about meetings or usage: it was answered in the last 7 days or already asked today.";
const MORNING_TAIL = " If knowledge doc vision-and-priorities.md does not exist yet, draft it from ask_mind and the agreement and ask the person to correct it once.";
const morningNote = (ask) => MORNING_BASE + (ask ? MORNING_ASK : MORNING_NO_ASK) + MORNING_TAIL;
/** When the person last gave the usage numbers (ms), or 0. */
function usageAnsweredAt() {
  try { return Number(JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8')).setAt) || 0; } catch { return 0; }
}
/** Fence denials of her workers, handed to her once so the person hears of them in her next reply. */
function blockedNote() {
  const items = takeBlocked();
  if (!items.length) return '';
  markNeedsYou(items);
  const lines = items.slice(0, 5).map((b) => `- ${b.why}${b.ask ? ` → ${b.ask}` : ''}`).join('\n');
  return `<blocked>A fence stopped a worker. Begin your reply with a short "Blocked:" line: what was stopped and the ONE thing the person must do (use the sentence given). The card is marked needs-you.\n${lines}</blocked>\n`;
}
/** The blocked worker's card shows needs-you in the strip (other fields untouched). */
function markNeedsYou(items) {
  const tasks = readTasksRaw();
  let changed = false;
  for (const b of items) {
    const tag = taskOfWorker(b.desc);
    const card = tag && matchCard(tasks, tag);
    if (card && card.state !== 'needs-you') { card.state = 'needs-you'; card.line = `Blocked: ${b.why}`.split(/\s+/).slice(0, 12).join(' '); changed = true; }
  }
  if (changed) { try { fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks, null, 1)); } catch {} pushTasks(); }
}
const DAY_WRAP_HOUR = parseWrapHour(process.env.DAY_WRAP_HOUR, 18.5);
const BUDGET_FILE = path.join(DATA_DIR, '.budget.json');
/** Remaining weekly units she saved from the person's answer; only valid until the weekly reset. */
function budgetHint(week) {
  try {
    const b = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
    const n = Number(b.weeklyRemainingUnits);
    return Number.isFinite(n) && n >= 0 && b.setAt >= week.start && b.setAt < week.next ? { remaining: n, setAt: b.setAt } : null;
  } catch { return null; }
}

// ── the night shift: her own clock ─────────────────────────────────────────────
// A heartbeat plus a single wake after a limit resets. When the person has been away for
// a while she gets ONE hidden instruction turn; nothing here loops while a limit is on.
const NIGHT_HEARTBEAT_MIN = Number(process.env.NIGHT_HEARTBEAT_MIN || 30);
const NIGHT_AWAY_MIN = Number(process.env.NIGHT_AWAY_MIN || 45);
const NIGHT_AFTER_RESET_MS = 3 * 60 * 1000;
const NIGHT_MAX_UNITS = Number(process.env.NIGHT_MAX_UNITS || 30); // flat per-night cap, in estimated units (night.mjs)
const NIGHT_WEEKLY_BUDGET_UNITS = process.env.NIGHT_WEEKLY_BUDGET_UNITS ? Number(process.env.NIGHT_WEEKLY_BUDGET_UNITS) : NaN;
const NIGHT_WEEK = { dow: Number(process.env.NIGHT_WEEK_RESET_DOW ?? 2), hour: Number(process.env.NIGHT_WEEK_RESET_HOUR ?? 1) };
const NIGHT_FILE = path.join(DATA_DIR, '.night.json');
const NIGHT_LOGS = process.env.NIGHT_LOGS_DIR || path.join(process.env.HOME, '.claude', 'projects', HUB_DIR.replace(/[^A-Za-z0-9]/g, '-'));
const meter = createUsageMeter(NIGHT_LOGS);
const night = (() => {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(NIGHT_FILE, 'utf8')); } catch {}
  if (!s.lastUserAt) {
    const last = loadThread().filter((e) => e.kind === 'user').pop();
    s.lastUserAt = last?.t || 0;
  }
  return { limitedUntil: 0, lastWakeAt: 0, nightActive: false, nightStartedAt: 0, nightIdle: false, capNoted: false, ...s };
})();
let nextHeartbeatAt = 0;
let lastTickLine = '';
let limitTimer = null;
function saveNight() {
  try { fs.writeFileSync(NIGHT_FILE, JSON.stringify(night)); } catch {}
}
function touchUser() {
  night.lastUserAt = Date.now();
  night.nightIdle = false;
  saveNight();
}
function nightDate() {
  const d = new Date(night.nightStartedAt || Date.now());
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
// ESTIMATE only: spend is summed from her own session logs with rough price weights; the real
// remaining allowance is not readable anywhere.
function nightCap(now = Date.now()) {
  const week = weekWindow(now, NIGHT_WEEK);
  const hint = budgetHint(week);
  return {
    ...capMath({
      ...(Number.isFinite(NIGHT_WEEKLY_BUDGET_UNITS) || !hint
        ? { budget: NIGHT_WEEKLY_BUDGET_UNITS, usedThisWeek: Number.isFinite(NIGHT_WEEKLY_BUDGET_UNITS) ? meter.unitsSince(week.start, now) : 0 }
        : { budget: hint.remaining, usedThisWeek: 0 }),
      now, nextReset: week.next, maxUnits: NIGHT_MAX_UNITS,
      nightSpent: night.nightActive && night.nightStartedAt ? meter.unitsSince(night.nightStartedAt, now) : 0,
    }),
    weekResetAt: week.next,
  };
}
function nightCapReached() {
  return night.nightActive && !nightCap().ok;
}
function nightHeard(text) {
  if (/night shift:\s*nothing left/i.test(text)) { night.nightIdle = true; saveNight(); }
  try {
    fs.mkdirSync(path.join(HUB_DIR, 'mind', 'night'), { recursive: true });
    fs.appendFileSync(path.join(HUB_DIR, 'mind', 'night', `${nightDate()}.talk.md`), `- ${new Date().toTimeString().slice(0, 5)} ${String(text).replace(/\s+/g, ' ').trim().slice(0, 400)}\n`);
  } catch {}
}
function scheduleLimitWake() {
  clearTimeout(limitTimer);
  limitTimer = null;
  const wait = night.limitedUntil - Date.now();
  if (wait <= 0) return;
  limitTimer = setTimeout(() => (Date.now() >= night.limitedUntil ? nightTick('limit-reset') : scheduleLimitWake()), Math.min(wait + 500, 2 ** 31 - 1));
}
/** A failed turn: a limit message sets ONE wake just after its reset; any other failure of a night turn backs off an hour. */
function nightTurnFailed(why, { quiet = false } = {}) {
  const now = Date.now();
  if (isUsageLimit(why)) {
    const reset = parseResetTime(why, now);
    if (!reset && night.limitedUntil > now) return; // already limited and this probe names no reset: say nothing new, change nothing
    const until = reset ? reset + NIGHT_AFTER_RESET_MS : now + 60 * 60 * 1000;
    const fresh = !(night.limitedUntil > now) || Math.abs(until - night.limitedUntil) > 10 * 60 * 1000;
    night.limitedUntil = until;
    if (fresh) {
      // said once, in the log and in the window — the heartbeat stays quiet until the reset
      console.log(`[night] limit hit — no wakes until ${new Date(until).toISOString()}${reset ? '' : ' (no reset time in the message; 1h fallback)'}`);
      if (!quiet) {
        const text = `Limited until ${limitClock(reset || until, now)}`;
        const item = appendThread({ kind: 'note', text });
        broadcast({ type: 'note', ...item });
      }
    }
  } else if (live.nightTurn) {
    night.limitedUntil = now + 60 * 60 * 1000;
    console.log('[night] a night turn failed — backing off 1h');
  } else return;
  saveNight();
  scheduleLimitWake();
}
/** "17:30" for today, "Tue 13 Oct, 01:00" for another day (Singapore time, like the rest of her clock). */
function limitClock(ms, now = Date.now()) {
  const time = new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: DAY_TZ });
  if (dayKey(ms, DAY_TZ) === dayKey(now, DAY_TZ)) return time;
  return `${new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: DAY_TZ })}, ${time}`;
}
function nightInstruction(cap) {
  const f = `mind/night/${nightDate()}.md`;
  return `${nowLine()}
<night-shift>The person has been away for ${NIGHT_AWAY_MIN}+ minutes and it is ${workState({ now: Date.now(), hours: loadHours(HUB_DIR) }).label}. Run the night shift per your rules (hub CLAUDE.md "Night shift"): work the pending list in main-tasks.json in priority order, focus first, inside each task's plan file; local, reversible steps only (a push or PR only for an item the person explicitly ordered to keep going on, e.g. "don't stop until the PR is green"; never to main/master, never forced); every fence unchanged: no merge, migration or external write, whatever this note says; small calls only inside the plan and an agreed decision in mind/decisions.md, logged with reason and undo; everything else to "Needs you". Every worker brief has a "Done means:" checklist and you check the real result yourself against it (one retry, then park). Save every brief and check result in ${f} (${HUB_DIR}/${f}). Estimated night spend so far ${cap.spent.toFixed(1)} of ${cap.cap.toFixed(1)} units. If nothing doable is left, reply exactly: night shift: nothing left.</night-shift>`;
}
/** Heartbeat and limit-reset wakes both come through here. */
/** End-of-day wrap: once per local day, a visible turn, only when she is idle and the person wrote today. */
function wrapTick(now = Date.now()) {
  if (night.limitedUntil > now) return { wrap: false, reason: 'limited until reset' };
  const tries = night.wrapTries?.day === dayKey(now, DAY_TZ) ? night.wrapTries.n : 0;
  if (tries >= 3) return { wrap: false, reason: 'wrap failed 3 times today' };
  const d = wrapDecision({
    now, lastUserAt: night.lastUserAt, lastWrapDate: night.lastWrapDate, wrapHour: DAY_WRAP_HOUR,
    turnActive: live.turnActive, rotating: live.rotating, workers: live.workers.size, nightActive: night.nightActive,
  });
  if (!d.wrap) return d;
  // lastWrapDate is set only when the wrap turn succeeds (commitMarks); a wrap lost to a limit is retried after the reset
  night.wrapTries = { day: dayKey(now, DAY_TZ), n: tries + 1 };
  saveNight();
  console.log('[day] end-of-day wrap');
  cleanupFullPassDaily(now);
  deliver(`${nowLine()}\n<wrap>It is the end of the day. Give the person ONE short wrap, after ask_mind: what closed today, what moved, what is stuck and why, tomorrow's first moves. Then remember() the day's outcome in one note. Update the cards to match.</wrap>`, [], { wrap: true, wrapDay: dayKey(now, DAY_TZ) });
  return d;
}
function nightTick(source) {
  const now = Date.now();
  if (source === 'heartbeat') nextHeartbeatAt = now + NIGHT_HEARTBEAT_MIN * 60000;
  if (night.limitedUntil && now >= night.limitedUntil) { night.limitedUntil = 0; saveNight(); }
  if (wrapTick(now).wrap) return { wake: false, reason: 'day wrap' };
  const cap = nightCap(now);
  const d = wakeDecision({
    now, away: isAway({ now, lastUserAt: night.lastUserAt, awayMs: NIGHT_AWAY_MIN * 60000 }),
    working: workState({ now, hours: loadHours(HUB_DIR) }).working, // inside her hours a quiet hour is a break, never a night
    limitedUntil: night.limitedUntil, turnActive: live.turnActive, rotating: live.rotating,
    workers: live.workers.size, nightIdle: night.nightIdle, capOk: cap.ok,
  });
  const line = d.wake ? 'waking her' : d.reason;
  if (source !== 'heartbeat' || line !== lastTickLine) console.log(`[night] ${source}: ${line}`); // a quiet heartbeat logs only when its answer changes
  lastTickLine = line;
  if (!d.wake) return d;
  if (!night.nightActive) {
    Object.assign(night, { nightActive: true, nightStartedAt: now, nightIdle: false, capNoted: false });
    try { fs.mkdirSync(path.join(HUB_DIR, 'mind', 'night'), { recursive: true }); } catch {}
  }
  night.lastWakeAt = now;
  saveNight();
  live.nightTurn = true;
  deliver(nightInstruction(nightCap(now)), [], { night: true });
  return d;
}
/** After each turn of a night shift: once the night's share is used, tell her once to stop and note it. */
function nightCapCheck() {
  if (!night.nightActive || night.capNoted || live.rotating) return;
  const cap = nightCap();
  if (cap.ok) return;
  night.capNoted = true;
  night.nightIdle = true;
  saveNight();
  console.log(`[night] share used (${cap.spent.toFixed(1)}/${cap.cap.toFixed(1)} units) — telling her to stop`);
  live.nightTurn = true;
  deliver(`${nowLine()}\n<night-shift>The night's share of the budget is used (about ${cap.spent.toFixed(1)} of ${cap.cap.toFixed(1)} estimated units). Launch no new workers. Let running ones finish, add a line to mind/night/${nightDate()}.md saying the cap stopped the shift and what is still pending, then reply exactly: night shift: nothing left.</night-shift>`, [], { night: true });
}
function nightStatus() {
  const now = Date.now();
  const cap = nightCap(now);
  return {
    now: new Date(now).toISOString(),
    away: isAway({ now, lastUserAt: night.lastUserAt, awayMs: NIGHT_AWAY_MIN * 60000 }),
    awayAfterMin: NIGHT_AWAY_MIN,
    lastUserAt: night.lastUserAt ? new Date(night.lastUserAt).toISOString() : null,
    limitedUntil: night.limitedUntil > now ? new Date(night.limitedUntil).toISOString() : null,
    nextWake: night.limitedUntil > now ? new Date(night.limitedUntil).toISOString() : (nextHeartbeatAt ? new Date(nextHeartbeatAt).toISOString() : null),
    nextWakeKind: night.limitedUntil > now ? 'limit-reset' : 'heartbeat',
    lastWakeAt: night.lastWakeAt ? new Date(night.lastWakeAt).toISOString() : null,
    nightActive: night.nightActive,
    nightIdle: night.nightIdle,
    spend: { estimate: true, nightUnits: Number(cap.spent.toFixed(2)), capUnits: Number(cap.cap.toFixed(2)), weeklyBudgetUnits: Number.isFinite(NIGHT_WEEKLY_BUDGET_UNITS) ? NIGHT_WEEKLY_BUDGET_UNITS : null, weeklyRemainingUnits: cap.remaining, weekResetsAt: new Date(cap.weekResetAt).toISOString() },
    caffeinate: process.env.NIGHT_CAFFEINATE === '1',
  };
}
function startNight() {
  scheduleLimitWake();
  nextHeartbeatAt = Date.now() + NIGHT_HEARTBEAT_MIN * 60000;
  setInterval(() => nightTick('heartbeat'), NIGHT_HEARTBEAT_MIN * 60000);
  setInterval(() => { try { if (!maybeRotate()) maybeCheckpoint(); } catch (err) { console.log(`[rotate] check failed: ${err?.message}`); } }, 30000);
  setInterval(() => { try { superviseTick(); } catch (err) { console.log(`[supervisor] failed: ${err?.message}`); } }, 60000);
  setTimeout(refreshTruth, 15000);
  setInterval(() => { try { refreshTruth(); } catch (err) { console.log(`[truth] failed: ${err?.message}`); } }, 5 * 60000);
  // the watchdog: a worker past its time box is reported to her once, at once
  setInterval(() => {
    try { for (const n of watchdogNotes(live.workers)) { console.log(`[watchdog] ${n.id} past its box`); deliver(`${nowLine()}\n${n.text}`, [], { system: true }); } }
    catch (err) { console.log(`[watchdog] failed: ${err?.message}`); }
  }, 60000);
  if (process.env.NIGHT_CAFFEINATE === '1') {
    // keeps the Mac from idle-sleeping for as long as this process lives; changes no system setting
    try { spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}); } catch {}
  }
}

/**
 * The person pressed Stop (Escape). An SDK interrupt of her turn kills every background worker in the session unless
 * the CLI spares them (perTaskStopAffordance), so while ANY task runs the turn is never interrupted: the window just
 * stops showing it (muted) and it ends on its own. With nothing running it is interrupted as before. Either way she is
 * told on the person's next message what she was doing and had said. A message sent while she answers never comes
 * here: it is queued into her input and answered right after.
 */
async function stopTurn() {
  // replies are held until the turn ends (speakGate), so at a Stop nothing of this one has reached the person: drop it
  const steer = { answering: live.turnAnswering, doing: live.lastActivity, said: '' };
  live.turnSaid = [];
  if (live.workers.size > 0) {
    live.steer = { how: 'muted', ...steer };
    live.muted = true;
    console.log(`[steer] stopped: ${live.workers.size} task(s) running, so no interrupt — her reply is hidden until the turn ends (${live.lastActivity || 'no activity line'})`);
    return 'muted';
  }
  live.steer = { how: 'stopped', ...steer };
  live.ourInterrupt = true;
  console.log(`[steer] stopped: interrupting her reply (${live.lastActivity || 'no activity line'})`);
  const before = [...live.workers.entries()]; // empty today; kept so a future caller can't skip the safety net
  live.lastInterruptAt = Date.now();
  try { await live.q.interrupt(); } catch (err) { console.log(`[steer] interrupt failed: ${err?.message}`); live.ourInterrupt = false; }
  scanDiedWorkers(before);
  return 'interrupted';
}

/** The end of a worker's output file, wherever the CLI keeps it: <tmp>/claude-<uid>/<cwd slug>/<session>/tasks/<id>.output. */
function workerOutputTail(taskId, bytes = 4096) {
  const root = path.join(process.env.UNA_TASKS_TMP || '/tmp', `claude-${process.getuid?.() ?? ''}`, cwdSlug(HUB_DIR));
  let sessions = [];
  try { sessions = fs.readdirSync(root); } catch { return ''; }
  const sid = loadState().sessionId;
  if (sid) sessions = [sid, ...sessions.filter((s) => s !== sid)];
  for (const s of sessions) {
    const f = path.join(root, s, 'tasks', `${taskId}.output`);
    try {
      const size = fs.statSync(f).size;
      const fd = fs.openSync(f, 'r');
      try {
        const len = Math.min(bytes, size);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        return buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch {}
  }
  return '';
}

/** Safety net after any interrupt: workers that were running and now end with the CLI's interrupted marker are DIED. */
function scanDiedWorkers(before, delays = [0, 3000]) {
  // only around an interrupt we sent (2 min): a worker she stopped herself on purpose carries the same marker
  if (!live.lastInterruptAt || Date.now() - live.lastInterruptAt > 120000) return;
  const running = before.filter(([, w]) => w && w.shown !== false);
  if (!running.length) return;
  const check = () => {
    const known = new Set(live.died.map((d) => d.id));
    const died = diedOnInterrupt(running.filter(([id]) => !known.has(id)), (id) => workerOutputTail(id));
    for (const d of died) { console.log(`[steer] worker DIED on interrupt: ${d.task}`); live.died.push({ ...d, reported: false }); }
  };
  for (const ms of delays) setTimeout(check, ms);
}
// ── hold: "stop" / "hold" / "wait" from the person parks the supervisor until their next message (persisted) ──
const HOLD_FILE = path.join(DATA_DIR, '.hold.json');
function isHeld() { try { return !!JSON.parse(fs.readFileSync(HOLD_FILE, 'utf8')).hold; } catch { return false; } }
function setHold(on) { try { fs.writeFileSync(HOLD_FILE, JSON.stringify({ hold: !!on, at: Date.now() })); } catch {} }

/** TrueMemory facts about the person's message, within 3 s; '' when not connected, slow or empty. */
async function memoryFor(text) {
  try {
    const c = await Promise.race([tm.consult(text), new Promise((r) => setTimeout(() => r(null), 3000))]);
    if (!c) return '';
    const out = formatConsult(c, { maxFacts: 8, maxExcerpts: 2, maxChars: 500 });
    return /^Nothing in the mind/.test(out) ? '' : out.slice(0, 2500);
  } catch { return ''; }
}

/** The truth engine: every card with repo + match gets its PR counts and open PRs from GitHub. */
function refreshTruth() {
  for (const c of readTasksRaw()) {
    const args = ghArgs(c);
    if (!args || ['merged', 'done'].includes(String(c.stage))) continue;
    execFile('gh', args, { timeout: 30000 }, (err, out, stderr) => {
      if (err) { console.log(`[truth] ${c.name}: ${String(stderr || err.message).trim().split('\n').pop().slice(0, 160)}`); return; }
      try { live.truth[c.name] = summarisePrs(JSON.parse(out)); pushTasks(true); } catch {}
    });
  }
}

/** The supervisor: every minute, a focus task marked moving with no worker on it gets one hidden nudge (once per 20 min). */
function superviseTick(now = Date.now()) {
  if (!live.push || isHeld() || night.limitedUntil > now || nightCapReached()) return;
  const runningTags = [...live.workers.values()].filter((w) => w.shown).map((w) => taskOfWorker(w.task)).filter(Boolean);
  const busy = live.turnActive || !!live.hiddenTurn || live.rotating || live.pendingInput() > 0;
  const cards = idleFocus({ cards: readTasksRaw(), runningTags, matchCard, now, lastNudge: live.lastNudge, quietMs: now - live.lastActivityAt, busy });
  if (!cards.length) return;
  for (const c of cards) live.lastNudge[c.name || c.title] = now;
  console.log(`[supervisor] idle focus: ${cards.map((c) => c.title || c.name).join(', ')} — nudging her`);
  deliver(`${nowLine()}\n${supervisorNote(cards)}`, [], { system: true, supervisor: true });
}

/** What she has actually checked: her own looks, the workers running now, recent worker reports and check files. */
function speakEvidence() {
  const since = Date.now() - 2 * 3600e3;
  const tailOf = (f, n) => { try { return fs.readFileSync(f, 'utf8').slice(-n); } catch { return ''; } };
  const reports = loadThread().filter((e) => e.kind === 'worker' && e.phase === 'done' && e.t > since && e.outputFile).slice(-4)
    .map((e) => `## worker report: ${e.task}\n${tailOf(e.outputFile, 6000)}`);
  let checks = [];
  try {
    checks = fs.readdirSync(CHECKS_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(CHECKS_DIR, f))
      .filter((f) => fs.statSync(f).mtimeMs > since).slice(-2).map((f) => `## check file ${path.basename(f)}\n${tailOf(f, 2000)}`);
  } catch {}
  const running = [...live.workers.values()].filter((w) => w.shown).map((w) => `- ${w.task} (started ${new Date(w.started).toTimeString().slice(0, 5)})`);
  const talk = loadThread().filter((e) => e.kind === 'user' || e.kind === 'tally').slice(-16)
    .map((e) => `${e.kind === 'user' ? 'PERSON' : 'HER'}: ${String(e.text || '').slice(0, 1500)}`).join('\n');
  const notes = tailOf(path.join(HUB_DIR, 'mind/workload.md'), 6000);
  return [`## recent conversation\n${talk}`, `## her notes (workload)\n${notes}`, `## RUNNING WORKERS right now\n${running.join('\n') || '(none)'}`, `## her own looks (newest last)\n${live.evidenceLog.join('\n\n') || '(none)'}`, ...reports, ...checks].join('\n\n');
}

/**
 * Check before speaking (23 Dec 2026). Her whole draft for a turn is held; one Opus pass decides before the person
 * sees anything: is it worth their attention, and is every fact checked? Unchecked → back to her, hidden, once, to check
 * and rewrite. Noise → dropped (it lives on the cards). The person never reads a correction, because nothing wrong is sent.
 */
function speakGate(draft, { cut = false } = {}) {
  live.speakChain = live.speakChain.then(async () => {
    const waiting = live.unanswered;
    const final = live.verifyTries >= 1;
    if (cut || live.muted || night.nightActive) return; // a reply cut by the person's next message is stale: the next one answers
    broadcast({ type: 'status', text: 'checking before sending' });
    let out = '';
    try {
      const run = (async () => {
        for await (const m of query({ prompt: speakPrompt({ draft, personAsked: waiting, evidence: speakEvidence(), final }), options: { model: 'claude-opus-5-5', maxTurns: 1, allowedTools: [], settingSources: [], cwd: HUB_DIR } })) {
          if (m.type === 'assistant') for (const b of m.message?.content || []) if (b.type === 'text') out += b.text;
          if (m.type === 'result' && typeof m.result === 'string') out = out || m.result;
        }
      })();
      await Promise.race([run, new Promise((r) => setTimeout(r, 90000))]);
    } catch (err) { console.log(`[speak] check failed: ${err?.message}`); }
    const v = parseSpeak(out, { draft, waiting: !!waiting });
    if (!v.send || !v.text) { live.verifyTries = 0; console.log(`[speak] not sent (noise): ${draft.replace(/\s+/g, ' ').slice(0, 120)}`); return; }
    if (v.unchecked.length && !final) {
      live.verifyTries += 1;
      console.log(`[speak] held, unchecked: ${v.unchecked.join('; ')}`);
      deliver(`${nowLine()}\n${verifyNote(v.unchecked)}`, [], { system: true });
      return;
    }
    live.verifyTries = 0;
    if (!v.send || !v.text) { console.log(`[speak] not sent (noise): ${draft.replace(/\s+/g, ' ').slice(0, 120)}`); return; }
    if (v.text !== draft.trim()) console.log(`[speak] trimmed ${draft.length} → ${v.text.length} chars`);
    say(v.text);
    if (waiting) live.unanswered = '';
  }).catch((err) => console.log(`[speak] failed: ${err?.message}`));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(UI_DIR, 'public', 'index.html')));
  } else if (req.method === 'GET' && req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'hello', busy: live.turnActive, workers: runningWorkers(live.workers), model: modelLabel(live.mainModel || MAIN_MODEL), modelId: modelMenu().modelId, models: modelMenu().models, tasks: mainTasks(true), doneToday: doneTodayList() })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
  } else if (req.method === 'POST' && req.url === '/upload') {
    // One file per request; the body is the raw bytes. Name + type ride in headers.
    const label = decodeURIComponent(String(req.headers['x-file-name'] || 'file')).slice(0, 200);
    const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0];
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_UPLOAD_BYTES) { res.writeHead(413).end(); return; }
      chunks.push(c);
    }
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${stamp}-${path.basename(label).replace(/[^\w.\-]+/g, '_')}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), Buffer.concat(chunks));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ name, label, type, size }));
  } else if (req.method === 'GET' && req.url.startsWith('/uploads/')) {
    const f = uploadedFile(decodeURIComponent(req.url.slice('/uploads/'.length)));
    if (!f) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'X-Content-Type-Options': 'nosniff' });
    res.end(fs.readFileSync(f.full));
  } else if (req.method === 'POST' && req.url === '/message') {
    let text = '';
    let hidden = false;
    let attachments = [];
    try { ({ text, hidden = false, attachments = [] } = JSON.parse(await readBody(req))); } catch {}
    text = collapseRepeats(String(text || '').trim()); // one message is never delivered as several pasted copies
    attachments = Array.isArray(attachments) ? attachments.filter((a) => uploadedFile(a?.name)).slice(0, 10) : [];
    if (!text && attachments.length === 0) { res.writeHead(400).end(); return; }
    // the same message posted twice within seconds (double click / double Enter) is one message
    if (!hidden && attachments.length === 0 && text === lastPost.text && Date.now() - lastPost.at < 3000) { res.writeHead(202, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, duplicate: true })); return; }
    if (!hidden) lastPost = { text, at: Date.now() };
    if (!hidden) {
      const item = appendThread({ kind: 'user', text, attachments });
      broadcast({ type: 'user', ...item });
      touchUser();
    }
    await prepareOpening();
    let memory = '';
    // TrueMemory is read through her own tools when needed; no wait before every message (23 Dec: speed)
    // A message typed while she is answering NEVER interrupts her turn (an SDK interrupt killed every running worker,
    // five times on 18 Dec 2026): it is queued into her input and answered right after (or inside) the current reply.
    deliver(text, attachments, { user: !hidden, memory });
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  } else if (req.method === 'POST' && req.url === '/model') {
    let model = '';
    try { ({ model = '' } = JSON.parse(await readBody(req))); } catch {}
    if (!MODEL_CHOICES.includes(model)) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'unknown model' })); return; }
    MAIN_MODEL = model;
    try { fs.writeFileSync(MODEL_FILE, model); } catch {}
    if (live.q) { try { await live.q.setModel(model); } catch (err) { console.log(`[model] switch failed: ${err?.message}`); } }
    live.mainModel = model;
    console.log(`[model] now ${model}`);
    broadcast({ type: 'model', model: modelLabel(model), id: model });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, model }));
  } else if (req.method === 'POST' && req.url === '/stop') {
    // Stops what she is saying or doing right now; background workers keep going. Her next message carries where she was.
    if (live.q && live.turnActive) {
      await stopTurn();
      setBusy(false);
      const item = appendThread({ kind: 'note', text: 'stopped' });
      broadcast({ type: 'note', ...item });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, workers: runningWorkers(live.workers) }));
  } else if (req.method === 'GET' && req.url === '/tasks') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(mainTasks()));
  } else if (req.method === 'GET' && req.url === '/thread') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(loadThread()));
  } else if (req.method === 'GET' && req.url === '/night') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(nightStatus()));
  } else if (req.method === 'POST' && req.url === '/tm/connect') {
    let email = '', password = '';
    try { ({ email = '', password = '' } = JSON.parse(await readBody(req))); } catch {}
    email = String(email).trim(); password = String(password);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!email || !password) { res.end(JSON.stringify({ ok: false, error: 'Enter your TrueMemory email and password.' })); return; }
    try {
      const { user } = await tm.connect(email, password);
      res.end(JSON.stringify({ ok: true, user }));
    } catch (err) {
      res.end(JSON.stringify({ ok: false, error: tm.friendlyError(err) }));
    }
  } else if (req.method === 'POST' && req.url === '/tm/set-password') {
    let email = '';
    try { ({ email = '' } = JSON.parse(await readBody(req))); } catch {}
    email = String(email).trim();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!email) { res.end(JSON.stringify({ ok: false, error: 'Enter your TrueMemory email first.' })); return; }
    try { await tm.sendSetPasswordEmail(email); res.end(JSON.stringify({ ok: true })); }
    catch (err) { res.end(JSON.stringify({ ok: false, error: tm.friendlyError(err) })); }
  } else if (req.method === 'GET' && req.url === '/tm/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    try { res.end(JSON.stringify({ ...(await tm.status()), lastProof })); } catch (err) { res.end(JSON.stringify({ connected: false, error: tm.friendlyError(err) })); }
  } else if (req.method === 'POST' && req.url === '/tm/proof') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    try { lastProof = { ...(await tm.runProof()), at: Date.now() }; } catch (err) { lastProof = { passed: false, at: Date.now(), steps: [{ step: 'proof', ok: false, error: tm.friendlyError(err) }] }; }
    res.end(JSON.stringify(lastProof));
  } else if (req.method === 'GET' && req.url === '/health') {
    const s = loadState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, hub: HUB_DIR, model: MAIN_MODEL, session: s.sessionId || null, live: !!live.q, busy: live.turnActive, workers: runningWorkers(live.workers), tasks: live.workers.size, share: s.share || 0 }));
  } else {
    res.writeHead(404).end();
  }
});

// Listen only when run directly; tests import the fence without starting a server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  watchTasks();
  loadCheck(); progress.poke(); cleanupPoke(); // catch up on changes made while the server was down
  startNight();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`una on http://localhost:${PORT} — hub: ${HUB_DIR} — ${MAIN_MODEL} — never busy, workers in the background — rotate at ${Math.round(ROTATE_AT * 100)}% or ${ROTATE_TOKENS} tokens when idle; mind written down every ${Math.round(CHECKPOINT_EVERY / 1000)}k tokens; mind re-sent after any compaction`);
    // restart note: which workers died with the old process, which local stacks are dead (20 s grace for services still booting)
    setTimeout(() => {
      const dead = loadState().running || [];
      execFile('lsof', ['-i', '-P', '-n'], { timeout: 10000 }, (err, out) => {
        const listening = listeningPorts(out || '', EXPECTED_PORTS);
        const note = restartNote({ dead, listening, expected: EXPECTED_PORTS, bootedAt: BOOT_AT });
        try { saveState({ ...loadState(), running: [] }); } catch {}
        console.log(`[restart] dead workers ${dead.length}; listening ${listening.join(',') || 'none'} of ${EXPECTED_PORTS.join(',')}${note ? ' — telling una' : ' — all fine, quiet'}`);
        if (note) deliver(`${nowLine()}\n${note}`, [], { system: true });
      });
    }, 20000);
  });
}
