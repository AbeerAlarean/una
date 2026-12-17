// Her clock: working hours, the working day, the <now> line, and no night shift inside working hours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { workState, workDayKey, nowLineText, agoText, wakeDecision, DEFAULT_HOURS, wallToUtc } from './night.mjs';

const sgt = (y, mo, d, h, mi = 0) => wallToUtc('Asia/Singapore', y, mo, d, h, mi);

test('working hours, evening, night, before work and the weekend are told apart', () => {
  assert.equal(workState({ now: sgt(2026, 12, 17, 15, 8) }).phase, 'working hours'); // Thursday
  assert.equal(workState({ now: sgt(2026, 12, 17, 15, 8) }).working, true);
  assert.equal(workState({ now: sgt(2026, 12, 17, 19, 0) }).phase, 'after hours');
  assert.equal(workState({ now: sgt(2026, 12, 17, 23, 30) }).phase, 'night');
  assert.equal(workState({ now: sgt(2026, 12, 18, 0, 1) }).phase, 'night');
  assert.equal(workState({ now: sgt(2026, 12, 18, 7, 30) }).phase, 'before work');
  assert.equal(workState({ now: sgt(2026, 12, 19, 11, 0) }).phase, 'weekend'); // Saturday
  assert.equal(workState({ now: sgt(2026, 12, 19, 11, 0) }).weekend, true);
  const sat = workState({ now: sgt(2026, 12, 19, 11, 0) });
  assert.match(sat.label, /weekend, outside working hours \(Mon–Fri 09:00–18:30, Asia\/Singapore\); work resumes Mon 09:00/);
  assert.match(workState({ now: sgt(2026, 12, 17, 15, 8) }).label, /^working hours \(Mon–Fri 09:00–18:30, Asia\/Singapore\)$/);
});
test('the working day rolls at 05:00, not midnight', () => {
  assert.equal(workDayKey(sgt(2026, 12, 18, 0, 30)), '2026-12-17');
  assert.equal(workDayKey(sgt(2026, 12, 18, 4, 59)), '2026-12-17');
  assert.equal(workDayKey(sgt(2026, 12, 18, 5, 0)), '2026-12-18');
});
test('the <now> line carries the clock, the phase and when she last wrote', () => {
  const now = sgt(2026, 12, 17, 15, 8);
  const line = nowLineText({ now, lastUserAt: now - 61 * 60000 });
  assert.match(line, /^<now>Thursday,? 17 December 2026 at 15:08 .*— working hours \(Mon–Fri 09:00–18:30, Asia\/Singapore\); the person last wrote 1 h 1 min ago<\/now>$/);
  assert.match(nowLineText({ now: sgt(2026, 12, 19, 11, 0), lastUserAt: sgt(2026, 12, 18, 17, 0) }), /weekend.*the person last wrote yesterday/);
  assert.match(nowLineText({ now }), /<\/now>$/);
  assert.equal(agoText(now - 5 * 60000, now), '5 min ago');
});
test('no night shift inside working hours, even when she has been quiet for an hour', () => {
  const base = { now: 1000, away: true, turnActive: false, rotating: false };
  assert.equal(wakeDecision({ ...base, working: true }).wake, false);
  assert.equal(wakeDecision({ ...base, working: true }).reason, 'working hours: a break, not a night');
  assert.equal(wakeDecision({ ...base, working: false }).wake, true);
});
test('hours file: junk falls back to the defaults', async () => {
  const { loadHours } = await import('./night.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const hub = fs.mkdtempSync(path.join(os.tmpdir(), 'una-hours-'));
  assert.deepEqual(loadHours(hub), DEFAULT_HOURS);
  fs.mkdirSync(path.join(hub, 'mind'));
  fs.writeFileSync(path.join(hub, 'mind', 'hours.json'), '{"tz":"Nowhere/Land","days":[9],"start":"08:00"}');
  const h = loadHours(hub);
  assert.equal(h.tz, 'Asia/Singapore'); assert.deepEqual(h.days, [1, 2, 3, 4, 5]); assert.equal(h.start, '08:00'); assert.equal(h.end, '18:30');
});
