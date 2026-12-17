import fs from 'node:fs';
import path from 'node:path';

// Night shift helpers — pure functions (tested in night.test.mjs) plus a small
// incremental usage meter. Everything about spend here is an ESTIMATE from her own session
// logs; there is no API that tells us the real remaining allowance.

const DAY = 24 * 3600 * 1000;

// ── time zones without a library ──────────────────────────────────────────────
function partsInTz(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = Number(p.value);
  return { y: o.year, mo: o.month, d: o.day, h: o.hour, mi: o.minute, s: o.second };
}
function offsetMs(tz, ms) {
  const p = partsInTz(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
/** Wall-clock time in `tz` → UTC ms. Day/month overflow is allowed (d+1 etc.). */
export function wallToUtc(tz, y, mo, d, h = 0, mi = 0) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  return guess - offsetMs(tz, guess - offsetMs(tz, guess));
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * "…your session limit resets 5:30am (Asia/Singapore)" or "resets Oct 13 at 1am (Asia/Singapore)"
 * → the reset as epoch ms, or null when the text has no reset time. `nowMs` is injectable for tests.
 */
export function parseResetTime(text, nowMs = Date.now()) {
  const m = String(text || '').match(
    /resets\s+(?:on\s+)?(?:([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:at\s+)?)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b\s*(?:\(([^)]+)\))?/i,
  );
  if (!m) return null;
  const [, mon, day, hh, mm, ap, tzRaw] = m;
  const tz = (tzRaw || '').trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let h = Number(hh) % 12;
  if (ap.toLowerCase() === 'pm') h += 12;
  const mi = Number(mm || 0);
  if (Number(hh) < 1 || Number(hh) > 12 || mi > 59) return null;
  try {
    const p = partsInTz(nowMs, tz);
    if (mon) {
      const mo = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
      if (!mo) return null;
      let t = wallToUtc(tz, p.y, mo, Number(day), h, mi);
      if (t < nowMs - 36 * 3600 * 1000) t = wallToUtc(tz, p.y + 1, mo, Number(day), h, mi);
      return t;
    }
    let t = wallToUtc(tz, p.y, p.mo, p.d, h, mi);
    if (t <= nowMs) t = wallToUtc(tz, p.y, p.mo, p.d + 1, h, mi);
    return t;
  } catch {
    return null;
  }
}

/** A failed turn's text says a limit was hit (as opposed to "Not logged in" etc.). */
export function looksLikeLimit(text) {
  return /\blimit\b|\bresets\b/i.test(String(text || ''));
}

// ── away / wake decisions ─────────────────────────────────────────────────────
/** Away = no message typed by the person for `awayMs`. Unknown last activity counts as away. */
export function isAway({ now, lastUserAt, awayMs }) {
  if (!lastUserAt) return true;
  return now - lastUserAt >= awayMs;
}
/** Single place that decides whether a heartbeat/limit-reset wake may start a night-shift turn. `working`: inside her working hours, being away is a break, never a night. */
export function wakeDecision({ now, away, limitedUntil = 0, turnActive, rotating, workers = 0, nightIdle = false, capOk = true, working = false }) {
  if (!away) return { wake: false, reason: 'person is active' };
  if (working) return { wake: false, reason: 'working hours: a break, not a night' };
  if (limitedUntil && now < limitedUntil) return { wake: false, reason: 'limited until reset' };
  if (turnActive || rotating) return { wake: false, reason: 'mid-turn' };
  if (workers > 0) return { wake: false, reason: 'workers running' };
  if (nightIdle) return { wake: false, reason: 'nothing left to do' };
  if (!capOk) return { wake: false, reason: 'night share used' };
  return { wake: true, reason: 'away, free, within cap' };
}

// ── cap math (an estimate) ────────────────────────────────────────────────────
/** Start of the current weekly window and the next reset, in the given zone (default: Tue 1am). */
export function weekWindow(nowMs, { dow = 2, hour = 1, tz = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  const p = partsInTz(nowMs, tz);
  const wd = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay();
  let back = (wd - dow + 7) % 7;
  let start = wallToUtc(tz, p.y, p.mo, p.d - back, hour, 0);
  if (start > nowMs) { back += 7; start = wallToUtc(tz, p.y, p.mo, p.d - back, hour, 0); }
  return { start, next: wallToUtc(tz, p.y, p.mo, p.d - back + 7, hour, 0) };
}
/**
 * The night's share: at most half of what is left of the weekly budget, spread over the days
 * until the weekly reset. With no budget known, just the flat per-night cap. ESTIMATE ONLY.
 */
export function capMath({ budget, usedThisWeek = 0, now, nextReset, maxUnits, nightSpent = 0 }) {
  let cap = maxUnits;
  let remaining = null;
  if (Number.isFinite(budget) && budget > 0) {
    remaining = Math.max(0, budget - usedThisWeek);
    const days = Math.max(1, Math.ceil((nextReset - now) / DAY));
    const share = (0.5 * remaining) / days;
    cap = Number.isFinite(maxUnits) ? Math.min(share, maxUnits) : share;
  }
  return { cap, remaining, spent: nightSpent, ok: nightSpent < cap };
}

// ── spend estimate from her session logs ──────────────────────────────────────
// Weights are a rough price ratio, NOT a bill: tokens → "output-weighted Opus million-token units".
//   token mix:  input 1 · cache write 1.25 · cache read 0.1 · output 5
//   model mix:  opus 1 · fable 1.5 (unknown, guessed) · sonnet 0.2 · haiku 0.07
export const TOKEN_WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 };
export const MODEL_WEIGHTS = { opus: 1, fable: 1.5, sonnet: 0.2, haiku: 0.07 };
export function usageUnits(model, u) {
  const fam = Object.keys(MODEL_WEIGHTS).find((k) => String(model || '').toLowerCase().includes(k));
  const w = MODEL_WEIGHTS[fam] ?? 1;
  const t = (u.input_tokens || 0) * TOKEN_WEIGHTS.input
    + (u.cache_creation_input_tokens || 0) * TOKEN_WEIGHTS.cacheWrite
    + (u.cache_read_input_tokens || 0) * TOKEN_WEIGHTS.cacheRead
    + (u.output_tokens || 0) * TOKEN_WEIGHTS.output;
  return (t * w) / 1e6;
}

/** Reads the append-only .jsonl logs incrementally (byte offsets), so a heartbeat is cheap. */
export function createUsageMeter(dir, { maxAgeMs = 8 * DAY } = {}) {
  const files = new Map(); // file → { offset, entries: Map(id → [ts, units]) }
  function walk(d, out, minMtime) {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, out, minMtime);
      else if (e.name.endsWith('.jsonl')) {
        try { if (fs.statSync(p).mtimeMs >= minMtime) out.push(p); } catch {}
      }
    }
  }
  function scanFile(p) {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    const rec = files.get(p) || { offset: 0, entries: new Map() };
    if (st.size < rec.offset) { rec.offset = 0; rec.entries.clear(); }
    if (st.size > rec.offset) {
      const fd = fs.openSync(p, 'r');
      try {
        const buf = Buffer.alloc(st.size - rec.offset);
        fs.readSync(fd, buf, 0, buf.length, rec.offset);
        const text = buf.toString('utf8');
        const cut = text.lastIndexOf('\n');
        if (cut >= 0) {
          rec.offset += Buffer.byteLength(text.slice(0, cut + 1));
          for (const line of text.slice(0, cut).split('\n')) {
            if (!line.includes('"usage"')) continue;
            try {
              const j = JSON.parse(line);
              const msg = j.message;
              if (!msg?.usage || j.type !== 'assistant') continue;
              const ts = Date.parse(j.timestamp);
              if (!ts) continue;
              rec.entries.set(msg.id || `${p}:${rec.offset}:${ts}`, [ts, usageUnits(msg.model, msg.usage)]);
            } catch {}
          }
        }
      } finally { fs.closeSync(fd); }
    }
    files.set(p, rec);
  }
  return {
    /** Estimated units spent since `sinceMs` across her conversation and all her workers. */
    unitsSince(sinceMs, now = Date.now()) {
      const list = [];
      walk(dir, list, Math.max(sinceMs, now - maxAgeMs));
      let sum = 0;
      for (const p of list) {
        scanFile(p);
        for (const [ts, u] of files.get(p).entries.values()) if (ts >= sinceMs) sum += u;
      }
      return sum;
    },
  };
}

// ── day rhythm: morning briefing + end-of-day wrap (pure, tested in day.test.mjs) ──
export const DAY_TZ = 'Asia/Singapore';
/** Local calendar date YYYY-MM-DD of `ms` in `tz`. */
export function dayKey(ms, tz = DAY_TZ) {
  const p = partsInTz(ms, tz);
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
/** "18:30", "18.5" or 18.5 → hours as a number (18.5); falls back to `dflt` on junk. */
export function parseWrapHour(v, dflt = 18.5) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  const n = m ? Number(m[1]) + Number(m[2]) / 60 : Number(s);
  return s !== '' && Number.isFinite(n) && n >= 0 && n < 24 ? n : dflt;
}
// ── working hours: when the person is at work, when it is evening, night or the weekend ──
// Defaults match her rules (no Saturday or Sunday; the day wraps at 18:30); mind/hours.json in the hub overrides them.
export const DEFAULT_HOURS = { tz: DAY_TZ, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:30' };
export const DAY_STARTS_AT = 5; // a local day, for "first message of the day", begins at 05:00 — 00:30 is still last night
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const toHours = (s, dflt) => parseWrapHour(s, dflt);
/** The hub's working hours: mind/hours.json merged over the defaults; junk falls back to the defaults. */
export function loadHours(hubDir) {
  let h = {};
  try { h = JSON.parse(fs.readFileSync(path.join(hubDir, 'mind', 'hours.json'), 'utf8')) || {}; } catch {}
  const days = Array.isArray(h.days) ? h.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : DEFAULT_HOURS.days;
  let tz = String(h.tz || DEFAULT_HOURS.tz);
  try { partsInTz(Date.now(), tz); } catch { tz = DEFAULT_HOURS.tz; }
  return { tz, days: days.length ? days : DEFAULT_HOURS.days, start: h.start || DEFAULT_HOURS.start, end: h.end || DEFAULT_HOURS.end };
}
/** Local date key of the WORKING day: the day rolls at DAY_STARTS_AT, not at midnight. */
export function workDayKey(ms, tz = DAY_TZ, startsAt = DAY_STARTS_AT) {
  return dayKey(ms - startsAt * 3600 * 1000, tz);
}
/** Where `now` sits in the person's week: { working, weekend, phase, label }. phase: working hours | before work | after hours | night | weekend. */
export function workState({ now = Date.now(), hours = DEFAULT_HOURS } = {}) {
  const tz = hours.tz || DAY_TZ;
  const p = partsInTz(now, tz);
  const dow = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay();
  const h = p.h + p.mi / 60;
  const start = toHours(hours.start, 9), end = toHours(hours.end, 18.5);
  const days = hours.days || DEFAULT_HOURS.days;
  const window = `${days.map((d) => DOW[d]).join('/').replace(/^Mon\/Tue\/Wed\/Thu\/Fri$/, 'Mon–Fri')} ${hours.start}–${hours.end}, ${tz}`;
  let phase;
  if (!days.includes(dow)) phase = 'weekend';
  else if (h >= start && h < end) phase = 'working hours';
  else if (h >= end && h < 23) phase = 'after hours';
  else if (h >= 6 && h < start) phase = 'before work';
  else phase = 'night';
  const working = phase === 'working hours';
  // when working hours next begin (for the note she gets at night / on a weekend)
  let next = null;
  if (!working) {
    for (let add = 0; add <= 7 && next == null; add++) {
      const q = partsInTz(now + add * DAY, tz);
      const qd = new Date(Date.UTC(q.y, q.mo - 1, q.d)).getUTCDay();
      if (!days.includes(qd)) continue;
      const t = wallToUtc(tz, q.y, q.mo, q.d, Math.floor(start), Math.round((start % 1) * 60));
      if (t > now) next = t;
    }
  }
  const label = working ? `working hours (${window})` : `${phase}, outside working hours (${window})${next ? `; work resumes ${DOW[new Date(Date.UTC(partsInTz(next, tz).y, partsInTz(next, tz).mo - 1, partsInTz(next, tz).d)).getUTCDay()]} ${hours.start}` : ''}`;
  return { working, weekend: phase === 'weekend', phase, label, next };
}
/** "61 min ago" / "3 h 10 min ago" / "yesterday" for the person's last message; '' when unknown. */
export function agoText(lastUserAt, now = Date.now(), tz = DAY_TZ) {
  if (!lastUserAt) return '';
  const m = Math.max(0, Math.round((now - lastUserAt) / 60000));
  if (m < 60) return `${m} min ago`;
  if (dayKey(lastUserAt, tz) === dayKey(now, tz)) return `${Math.floor(m / 60)} h ${m % 60} min ago`;
  return dayKey(lastUserAt, tz) === dayKey(now - DAY, tz) ? 'yesterday' : `${Math.round(m / 60 / 24)} days ago`;
}
/** The <now> line every message carries: the local time, day or night against her working hours, and when she last wrote. */
export function nowLineText({ now = Date.now(), hours = DEFAULT_HOURS, lastUserAt = 0 } = {}) {
  const tz = hours.tz || DAY_TZ;
  const clock = new Date(now).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz, timeZoneName: 'short' });
  const ws = workState({ now, hours });
  const ago = agoText(lastUserAt, now, tz);
  return `<now>${clock} — ${ws.label}${ago ? `; the person last wrote ${ago}` : ''}</now>`;
}

/** The person's first message of a working day (days roll at DAY_STARTS_AT): no morning has been delivered for that day yet. */
export function morningDue({ now, lastMorningDate, tz = DAY_TZ }) {
  return lastMorningDate !== workDayKey(now, tz);
}
/** Heartbeat check for the end-of-day wrap. Once per local day, after the wrap hour, only if the person wrote today. */
export function wrapDecision({ now, lastUserAt, lastWrapDate, wrapHour = 18.5, tz = DAY_TZ, turnActive = false, rotating = false, workers = 0, nightActive = false }) {
  const p = partsInTz(now, tz);
  if (nightActive) return { wrap: false, reason: 'night shift' };
  if (p.h + p.mi / 60 < wrapHour) return { wrap: false, reason: 'before wrap time' };
  if (lastWrapDate === dayKey(now, tz)) return { wrap: false, reason: 'already wrapped today' };
  if (!lastUserAt || dayKey(lastUserAt, tz) !== dayKey(now, tz)) return { wrap: false, reason: 'person sent nothing today' };
  if (turnActive || rotating) return { wrap: false, reason: 'mid-turn' };
  if (workers > 0) return { wrap: false, reason: 'workers running' };
  return { wrap: true, reason: 'end of day' };
}

// ── rotation: only when truly idle (pure, tested in night.test.mjs) ───────────
export const ROTATE_IDLE_MS = 2 * 60 * 1000;
/** Rotate the hidden conversation only when it is heavy AND idle: no workers, no turn, no unchecked verdict waiting, and quiet for `minIdleMs`. */
export function rotateDecision({ ctx = 0, windowSize = 0, rotateAt = 0.55, rotateTokens = 160000, workers = 0, turnActive = false, rotating = false, hasConversation = true, unchecked = 0, sinceActivityMs = Infinity, minIdleMs = ROTATE_IDLE_MS }) {
  const share = windowSize ? ctx / windowSize : 0;
  if (!hasConversation || rotating) return { rotate: false, reason: 'no live conversation' };
  if (share < rotateAt && ctx < rotateTokens) return { rotate: false, reason: 'not heavy' };
  if (turnActive) return { rotate: false, reason: 'mid-turn' };
  if (workers > 0) return { rotate: false, reason: 'workers running' };
  if (unchecked > 0) return { rotate: false, reason: 'a worker verdict is waiting' };
  if (sinceActivityMs < minIdleMs) return { rotate: false, reason: 'not idle long enough' };
  return { rotate: true, reason: 'heavy and idle' };
}

// ── morning usage/meetings question: at most once a day, not if answered within a week ──
export const ASK_EVERY_MS = 7 * DAY;
export function askDue({ now, answeredAt = 0, askedAt = 0, tz = DAY_TZ }) {
  if (askedAt && dayKey(askedAt, tz) === dayKey(now, tz)) return false; // never twice in a day; silence is accepted
  return !answeredAt || now - answeredAt >= ASK_EVERY_MS;
}
