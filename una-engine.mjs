/** A usage / rate-limit style failure, as opposed to a bug, a lost session or a CLI usage message. Limit wording only. */
const LIMIT_WORDING = [
  /\blimit\s+(?:reached|hit|exceeded)\b/i, // "usage limit reached", "limit exceeded"
  /\b(?:hit|reached|exceeded)\b[^.\n]{0,30}\blimit\b/i, // "You've hit your limit", "hit your usage limit"
  /rate[\s_-]?limit/i, /\bquota\b/i, /\b429\b/, /too many requests/i,
  /out of (?:usage )?credits|credit balance|insufficient credits/i,
  /\bresets?\s+(?:at\s+|on\s+|in\s+)?\d/i, // "resets 5pm", "resets in 3 hours"
];
export function isUsageLimit(text) {
  const t = String(text || '');
  return LIMIT_WORDING.some((re) => re.test(t));
}

/** One message that arrived as several identical copies glued together (a window box that piled up the same text) is that text once. Short phrases are never collapsed. */
export function collapseRepeats(text) {
  let t = String(text ?? '').trim();
  for (let again = true; again;) {
    again = false;
    for (let k = 12; k >= 2 && !again; k--) {
      for (const sep of ['\n\n', '\n', ' ', '']) {
        const u = (t.length - (k - 1) * sep.length) / k;
        if (!Number.isInteger(u) || u < 12) continue;
        const x = t.slice(0, u);
        if (Array(k).fill(x).join(sep) === t) { t = x.trim(); again = true; break; }
      }
    }
  }
  return t;
}

const clip = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n)} …(cut)` : t; };
/** A thread entry that belongs in what an engine reads: a person's or una's message, or a worker's report coming back. */
const spoken = (e) => ((e.kind === 'user' || e.kind === 'tally') && String(e.text || '').trim()) || (e.kind === 'worker' && e.phase === 'done' && e.task);
const reportLine = (e) => `[worker done] ${clip(e.task, 160)} — ${e.status || 'finished'} — ${e.outputFile ? `report in ${e.outputFile}` : 'no output file'}`;
const lineOf = (e, perMessage) => (e.kind === 'user' ? `[person] ${clip(e.text, perMessage)}` : e.kind === 'worker' ? reportLine(e) : `[una] ${clip(e.text, perMessage)}`);
/** The last `limit` messages of this thread (person + una + finished workers), oldest first. `exceptLast`: the message being answered right now. */
/** The last `limit` messages, every one WHOLE: a long message of the person is often the plan, and una's reply may be the plan she presented. */
export function historyBlock(thread, { limit = 60, perMessage = Infinity, exceptLast = '' } = {}) {
  let msgs = (Array.isArray(thread) ? thread : []).filter(spoken);
  if (exceptLast && msgs.length && msgs[msgs.length - 1].kind === 'user' && String(msgs[msgs.length - 1].text).trim() === String(exceptLast).trim()) msgs = msgs.slice(0, -1);
  msgs = msgs.slice(-limit);
  if (!msgs.length) return '<thread-history>(this thread has no earlier messages)</thread-history>';
  const lines = msgs.map((e) => (e.kind === 'tally' ? `[una] ${clip(e.text, perMessage)}` : lineOf(e, perMessage)));
  return `<thread-history>The last ${msgs.length} messages of this thread, oldest first. This is the conversation so far — continue it as the same una.\n${lines.join('\n')}\n</thread-history>`;
}
const clockOf = (ms, tz) => { try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }); } catch { return ''; } };
const agoOf = (ms, now) => { const m = Math.max(0, Math.round((now - ms) / 60000)); return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };
/**
 * The open work included when Claude starts a new conversation: every running worker, every finished worker she has not checked yet, and the cards.
 * running / finished: [{ tag, task, model, started|finishedAt, status, report }]; cards: the raw main-tasks.json list.
 */
export function openWorkBlock({ running = [], finished = [], died = [], cards = [], now = Date.now(), tz = '' } = {}) {
  // died: [{ tag, task, model, diedAt }] — workers an interrupt of her turn killed (see diedOnInterrupt); listed only when there are any
  const diedLine = (e) => `- ${e.tag ? `[${e.tag}] ` : ''}${String(e.task || '').replace(/^\[[^\]]*\]\s*/, '').trim()} — ${e.model || 'worker'} — DIED at ${clockOf(e.diedAt, tz)} (interrupted) — relaunch from its git state`;
  const diedBlock = Array.isArray(died) && died.length ? `Workers that DIED (${died.length}):\n${died.map(diedLine).join('\n')}\n` : '';
  const w = (e, verb) => `- ${e.tag ? `[${e.tag}] ` : ''}${String(e.task || '').replace(/^\[[^\]]*\]\s*/, '').trim()} — ${e.model || 'worker'} — ${verb === 'running' ? `started ${clockOf(e.started, tz)} (${agoOf(e.started, now)})` : `finished ${clockOf(e.finishedAt, tz)} (${agoOf(e.finishedAt, now)})`} — ${e.status || verb} — report: ${e.report || '(none yet)'}`;
  const cardLine = (c) => `- ${String(c?.title || c?.name || '').trim()}${c?.title && c?.name && c.title !== c.name ? ` [${c.name}]` : ''} — ${c?.stage || 'plan'} · ${c?.state || 'waiting'}${c?.focus === false ? ' · pending' : ' · focus'}${c?.line ? ` — ${String(c.line).trim()}` : ''}`;
  const live = (Array.isArray(cards) ? cards : []).filter((c) => c && String(c.stage) !== 'merged').slice(0, 40);
  return `<open-work>
Running workers (${running.length}):
${running.length ? running.map((e) => w(e, 'running')).join('\n') : '- none'}
Finished workers not yet checked by you (${finished.length}):
${finished.length ? finished.map((e) => w(e, 'finished')).join('\n') : '- none'}
${diedBlock}Cards in mind/main-tasks.json (${live.length}):
${live.length ? live.map(cardLine).join('\n') : '- none'}
</open-work>`;
}
