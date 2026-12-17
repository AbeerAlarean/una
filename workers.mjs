// What is really running right now: the live worker map, kept true from the SDK's task messages.
//
// Edges (task_started / task_notification) alone left ghosts: a worker or background shell that was
// killed, stopped by its parent, or lost with the CLI process never sent its closing notification, so
// the "N workers running" count only ever went up. Three extra sources make the map exact:
//   1. task_updated with an ending status (completed / failed / killed / stopped) removes the task at once;
//   2. background_tasks_changed is the CLI's full list of LIVE background tasks (replace semantics):
//      anything we hold that is not in it has ended, and any live task we missed is added;
//   3. when a conversation's CLI process ends (rotation, error, close) every task it owned is gone.
// Background shells count only while the CLI lists them as live; ambient (housekeeping) tasks never count.
// Each worker carries its time box (boxMs, from "Time box: N min" in the brief) and a warned flag for the watchdog.
import { timeBoxMs } from './watch.mjs';

export const ENDED = new Set(['completed', 'failed', 'killed', 'stopped']);

/** A task started. meta = { agent, model, task, ... } decided by the caller. Returns the stored entry, or null if ignored. */
export function workerStarted(map, m, meta, gen = 0, now = Date.now()) {
  if (!m || !m.task_id || m.ambient) return null;
  const entry = {
    ...meta,
    shown: m.task_type ? m.task_type === 'local_agent' : !!m.subagent_type,
    started: meta?.started || now,
    boxMs: meta?.boxMs || timeBoxMs(meta?.brief),
    warned: false,
    // a foreground task is not in the CLI's background list until it is moved there
    backgrounded: m.is_backgrounded !== false,
    gen,
  };
  map.set(m.task_id, entry);
  return entry;
}

/** A task's closing notification. Returns the entry it removed (or undefined). */
export function workerFinished(map, m) {
  const entry = map.get(m?.task_id);
  map.delete(m?.task_id);
  return entry;
}

/** task_updated: an ending status removes the task; a move to the background is remembered. Returns { changed, removed }. */
export function workerUpdated(map, m) {
  const entry = map.get(m?.task_id);
  const patch = m?.patch || {};
  if (!entry) return { changed: false, removed: null };
  if (patch.status && ENDED.has(patch.status)) {
    map.delete(m.task_id);
    return { changed: true, removed: { ...entry, status: patch.status } };
  }
  if (patch.is_backgrounded === true && entry.backgrounded === false) {
    entry.backgrounded = true;
    return { changed: false, removed: null };
  }
  return { changed: false, removed: null };
}

/** background_tasks_changed: replace our background set with the CLI's live list. Returns { changed, removed: [[id, entry]] }. */
export function liveTasksChanged(map, tasks, gen = 0, now = Date.now()) {
  const live = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (t && t.task_id && !t.ambient) live.set(t.task_id, t);
  }
  const removed = [];
  for (const [id, w] of map) {
    if (w.backgrounded !== false && !live.has(id)) { map.delete(id); removed.push([id, w]); }
  }
  let added = 0;
  for (const [id, t] of live) {
    const had = map.get(id);
    if (had) { had.backgrounded = true; continue; }
    map.set(id, {
      agent: t.task_type === 'local_agent' ? 'worker' : 'shell', model: '', task: t.description || '',
      shown: t.task_type === 'local_agent', started: now, backgrounded: true, gen,
    });
    added++;
  }
  return { changed: removed.length > 0 || added > 0, removed };
}

/** The CLI process of conversation `gen` ended: every task it owned ended with it. Returns how many were dropped. */
export function conversationEnded(map, gen) {
  let n = 0;
  for (const [id, w] of map) if (w.gen === gen) { map.delete(id); n++; }
  return n;
}

/** Entries removed early (before their closing notification) are kept briefly, so the notification can
 *  still post the thread's "done" line and start the check reminder. Oldest dropped beyond `max`. */
export function rememberEnded(ended, id, entry, max = 200) {
  if (!id || !entry) return;
  ended.set(id, entry);
  while (ended.size > max) ended.delete(ended.keys().next().value);
}

/** How many WORKERS are running: Agent tasks only. A worker's own shell commands (its builds, test runs, dev
 *  servers, foreground waits) are live tasks too and stay in the map (rotation waits for them), but they are
 *  not workers — counting them made "N workers running" read 9 while 2 workers ran. */
export function runningWorkers(map) {
  let n = 0;
  for (const w of map.values()) if (w.shown) n++;
  return n;
}
