import test from 'node:test';
import assert from 'node:assert/strict';
import { timeBoxMs, hasTimeBox, watchdogNotes, listeningPorts, restartNote, rotateSoonNote, morningRotateDue, DEFAULT_BOX_MIN } from './watch.mjs';
import { workerStarted } from './workers.mjs';

test('D1 time box parsed from the brief; default when missing', () => {
  assert.equal(timeBoxMs('…\nDone means: x\nTime box: 15 min'), 15 * 60000);
  assert.equal(timeBoxMs('Time box: 3 minutes'), 3 * 60000);
  assert.equal(timeBoxMs('no box here'), DEFAULT_BOX_MIN * 60000);
  assert.equal(hasTimeBox('Time box: 10 min'), true);
  assert.equal(hasTimeBox('timebox 10'), false);
});

test('D1 workerStarted keeps the box from the brief', () => {
  const map = new Map();
  const e = workerStarted(map, { task_id: 't1', subagent_type: 'builder' }, { agent: 'builder', model: 'Opus', task: '[X] build', brief: 'do it\nTime box: 5 min' }, 1, 1000);
  assert.equal(e.boxMs, 5 * 60000);
  assert.equal(e.warned, false);
});

test('D1 watchdog: a worker past its box gets ONE note with the right numbers; one inside its box gets none', () => {
  const now = 10 * 60000;
  const workers = new Map([
    ['late', { shown: true, task: '[Tag gateway] live check', model: 'Opus', started: 0, boxMs: 5 * 60000 }],
    ['fine', { shown: true, task: '[Pop-up] build', model: 'Opus', started: now - 60000, boxMs: 5 * 60000 }],
    ['shell', { shown: false, task: 'pnpm test', started: 0, boxMs: 60000 }],
  ]);
  const notes = watchdogNotes(workers, now);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, 'late');
  assert.match(notes[0].text, /^<watchdog>Worker "\[Tag gateway\] live check" \(Opus\) passed its time box: running 10 min, box 5 min\./);
  assert.match(notes[0].text, /tell the person in one line whether it is stuck or just slow/);
  assert.equal(watchdogNotes(workers, now + 60000).length, 0, 'warned once only');
});

test('D2 listening ports from lsof text', () => {
  const out = 'node 1 u IPv4 TCP 127.0.0.1:3400 (LISTEN)\npostgres 2 u IPv6 TCP [::1]:5432 (LISTEN)\nnode 3 u TCP *:4747 (LISTEN)\n';
  assert.deepEqual(listeningPorts(out, [3400, 3401, 5432, 6379]), [3400, 5432]);
});

test('D2 restart note names dead workers and dead ports; silent when nothing died', () => {
  const t = restartNote({ dead: [{ task: '[Checkout pop-up] finish stub', model: 'Opus' }], listening: [5432], expected: [3400, 3401, 5432], bootedAt: 0, now: 0 });
  assert.match(t, /^<restart>The una server started just now/);
  assert.match(t, /Workers that died with it: "\[Checkout pop-up\] finish stub" \(Opus\)/);
  assert.match(t, /Local ports listening: 5432; expected but DEAD: 3400, 3401/);
  assert.match(t, /fix any promised handoff/);
  assert.equal(restartNote({ dead: [], listening: [3400, 3401, 5432], expected: [3400, 3401, 5432] }), null);
});

test('D5 rotate-soon note and morning rotation rule', () => {
  assert.match(rotateSoonNote(201000, 200000), /^<rotate-soon>This conversation is heavy \(201k tokens, line 200k\)\. Launches stay open/);
  assert.doesNotMatch(rotateSoonNote(201000, 200000), /NO new worker|refuses/);
  assert.equal(morningRotateDue({ ctx: 160000, workers: 0 }), true);
  assert.equal(morningRotateDue({ ctx: 160000, workers: 1 }), false);
  assert.equal(morningRotateDue({ ctx: 100000, workers: 0 }), false);
});
