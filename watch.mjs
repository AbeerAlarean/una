// Watchdog, restart note and heavy-context notes: pure helpers (no I/O) so they are unit-testable.
// Wired by server.mjs. Added 15 Dec 2026 (Fable expert, the person's "fix yourself first"): workers must never
// overrun or die silently, and a heavy conversation must reach its rotation instead of growing forever.

export const DEFAULT_BOX_MIN = 20;
export const BOX_RE = /time\s*box:\s*(\d{1,3})\s*(?:min|minutes?|m)\b/i;

/** "… Time box: 15 min …" → 15*60000 ms; no box → the default. */
export function timeBoxMs(brief, dflt = DEFAULT_BOX_MIN) {
  const m = String(brief || '').match(BOX_RE);
  const min = m ? Number(m[1]) : dflt;
  return Math.max(1, min || dflt) * 60000;
}
export function hasTimeBox(brief) { return BOX_RE.test(String(brief || '')); }
export const NO_BOX_REASON = 'every worker brief ends with "Done means:" (checkable outcomes) and "Time box: N min" — add both and launch again';

/** Workers past their box, not yet warned → one note each. Marks them warned (so each worker is reported once). */
export function watchdogNotes(workers, now = Date.now()) {
  const out = [];
  for (const [id, w] of workers) {
    if (!w || !w.shown || w.warned) continue;
    const box = w.boxMs || DEFAULT_BOX_MIN * 60000;
    const age = now - (typeof w.started === 'number' ? w.started : now);
    if (age <= box) continue;
    w.warned = true;
    const mins = Math.round(age / 60000);
    out.push({
      id,
      text: `<watchdog>Worker "${w.task || id}"${w.model ? ` (${w.model})` : ''} passed its time box: running ${mins} min, box ${Math.round(box / 60000)} min. Look at its real output NOW (files, screenshots, ports, git), tell the person in one line whether it is stuck or just slow, and resume, replace or stop it (TaskStop). Never wait for her to ask.</watchdog>`,
    });
  }
  return out;
}

/** The ports that appear as LISTEN in `lsof -i -P -n` output, out of the ones asked for. */
export function listeningPorts(lsofOutput, ports) {
  const txt = String(lsofOutput || '');
  return ports.filter((p) => new RegExp(`:${p}\\s+\\(LISTEN\\)`).test(txt));
}

/** The note after a server start when something died with it; null when nothing is wrong. */
export function restartNote({ dead = [], listening = [], expected = [], bootedAt = Date.now(), now = Date.now() } = {}) {
  const missing = expected.filter((p) => !listening.includes(p));
  if (!dead.length && !missing.length) return null;
  const since = Math.round((now - bootedAt) / 60000);
  const deadLine = dead.length ? dead.map((w) => `"${w.task || '?'}"${w.model ? ` (${w.model})` : ''}`).join(', ') : 'none';
  return `<restart>The una server started ${since <= 1 ? 'just now' : `${since} min ago`} (Mac reboot or app restart). Workers that died with it: ${deadLine}. Local ports listening: ${listening.join(', ') || 'none'}; expected but DEAD: ${missing.join(', ') || 'none'}. Tell the person in one line what died, relaunch what a card still needs (a restarted worker first checks what the dead one left), and fix any promised handoff (a test stack, a URL) before anything else.</restart>`;
}

/** Heavy-context note: once per session when the context passes the rotation line while work is still running. */
export function rotateSoonNote(ctx, threshold) {
  return `<rotate-soon>This conversation is heavy (${Math.round(ctx / 1000)}k tokens, line ${Math.round(threshold / 1000)}k). Launches stay open: keep working as normal. Write every verdict and decision into the mind as you go; the rotation runs by itself once no worker is running and things are quiet, and the thread continues.</rotate-soon>`;
}

/** Should the morning write-down force a rotation first? Heavy and no worker running. */
export function morningRotateDue({ ctx = 0, workers = 0, threshold = 150000 } = {}) {
  return ctx > threshold && workers === 0;
}
