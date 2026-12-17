import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isUsageLimit, historyBlock, collapseRepeats, openWorkBlock } from './una-engine.mjs';

test('usage / rate limits are recognised, ordinary failures are not', () => {
  assert.ok(isUsageLimit("You've hit your limit · resets 5pm (Asia/Singapore)"));
  assert.ok(isUsageLimit('Claude usage limit reached'));
  assert.ok(isUsageLimit('429 Too Many Requests'));
  assert.ok(isUsageLimit('You have hit your usage limit. Try again later.'));
  assert.ok(!isUsageLimit('No conversation found with session ID abc'));
  assert.ok(!isUsageLimit('error_during_execution'));
  // negatives: a CLI usage message, an overloaded server, an ordinary use of the word "limit"
  for (const neg of ['Usage: tool exec [OPTIONS] [PROMPT]', 'error: unrecognized option\n\nUsage: tool <cmd>', 'overloaded_error', 'Overloaded', 'API Error: 529 overloaded_error', 'line length limit is 100 characters in eslint', 'the usage of this flag is deprecated']) assert.ok(!isUsageLimit(neg), `not a limit: ${neg}`);
  for (const pos of ['Claude usage limit reached', "You've hit your limit · resets 11pm (Asia/Singapore)", 'rate_limit_error', 'Quota exceeded', 'You exceeded your current quota', 'out of credits', 'Your credit balance is too low', 'Try again later. resets in 3 hours']) assert.ok(isUsageLimit(pos), `a limit: ${pos}`);
});

const thread = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? { kind: 'tally', text: `una ${i}` } : { kind: 'user', text: `person ${i}` }));

test('history: the last 60 messages of the thread, person + una, minus the message being answered', () => {
  const t = [...thread(80), { kind: 'worker', phase: 'done' }, { kind: 'note', text: 'x' }, { kind: 'user', text: 'what is on focus right now?' }];
  const h = historyBlock(t, { exceptLast: 'what is on focus right now?' });
  const lines = h.split('\n').filter((l) => /^\[(person|una)/.test(l));
  assert.equal(lines.length, 60);
  assert.ok(lines[0].includes('20') && lines[59].includes('79'));
  assert.ok(!h.includes('what is on focus'));
  assert.match(h, /\[una\] una 21/);
  assert.match(historyBlock([]), /no earlier messages/);
});

test('collapseRepeats: identical copies glued together collapse to one; real text is untouched', () => {
  const X = 'I cannot ignore codecs. I told you exactly the reason why I need to switch to it.';
  assert.equal(collapseRepeats([X, X, X, X, X, X].join('\n\n')), X);
  assert.equal(collapseRepeats(`${X}\n${X}`), X);
  assert.equal(collapseRepeats(`${X} ${X}`), X);
  assert.equal(collapseRepeats(`${X}${X}${X}`), X);
  assert.equal(collapseRepeats('ha ha'), 'ha ha');
  assert.equal(collapseRepeats('no no no no no no'), 'no no no no no no', 'short phrases are never collapsed');
  assert.equal(collapseRepeats(`${X}\n\nand one more thing`), `${X}\n\nand one more thing`);
  assert.equal(collapseRepeats(''), '');
});

test('the window restores a stopped message without piling copies into the box', () => {
  const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const m = html.match(/function restoreInto\(current, text\)\{[\s\S]*?\n\}/);
  assert.ok(m, 'restoreInto is defined in the window code');
  const restoreInto = new Function(`${m[0]}; return restoreInto;`)();
  const X = 'I cannot ignore codecs. I told you exactly the reason why I need to switch to it.';
  assert.equal(restoreInto('', X), X);
  assert.equal(restoreInto(X, X), X, 'already in the box: unchanged');
  assert.equal(restoreInto(`${X}\n\n${X}`, X), X);
  assert.equal(restoreInto('something new', X), `something new\n\n${X}`);
});

test('the window collapses repeated copies exactly like the server does', () => {
  const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const m = html.match(/function collapseCopies\(t\)\{[\s\S]*?\n\}/);
  assert.ok(m);
  const collapseCopies = new Function(`${m[0]}; return collapseCopies;`)();
  const X = 'I cannot ignore codecs. I told you exactly the reason why I need to switch to it.';
  for (const t of [[X, X, X, X, X, X].join('\n\n'), `${X} ${X}`, 'ha ha', `${X}\n\nand more`, 'no no no no no no']) assert.equal(collapseCopies(t), collapseRepeats(t));
});

test('history is the real thread: the person\'s and una\'s messages verbatim (no cut), the last 60, reports one line each', () => {
  const long = 'x'.repeat(4000) + ' END-OF-LONG';
  const t = [];
  for (let i = 0; i < 40; i++) { t.push({ kind: 'user', text: `q${i}` }, { kind: 'tally', text: `a${i}` }); }
  t.push({ kind: 'user', text: long }, { kind: 'tally', text: `${long} (una)` }, { kind: 'user', text: 'now' });
  const h = historyBlock(t, { exceptLast: 'now' });
  assert.ok(h.includes(long) && h.includes(`${long} (una)`), 'long messages are not cut');
  assert.ok(!h.includes('(cut)'));
  assert.match(h, /The last 60 messages/);
  assert.ok(!h.includes('[person] q0\n') && h.includes('[person] q39'), 'only the last 60');
});

test('open-work block: every running worker (tag, model, started, status, report) and unchecked finished worker, plus the cards', () => {
  const now = Date.parse('2026-11-21T05:00:00Z');
  const b = openWorkBlock({
    now, tz: 'UTC',
    running: [{ tag: 'Faster pages', task: '[Faster pages] fix the conflict', model: 'Sonnet', started: now - 36 * 60000, status: 'running', report: '/runs/c1/final.txt' }],
    finished: [{ tag: 'Memory', task: '[Memory] connect the mind', model: 'Sonnet', finishedAt: now - 90 * 60000, status: 'completed', report: '/runs/c0/final.txt' }],
    cards: [{ name: 'Faster pages', title: 'Faster published pages', stage: 'fix', state: 'doing', focus: true, line: 'conflict fix running' }, { name: 'Old', stage: 'merged' }],
  });
  assert.match(b, /^<open-work>/); assert.match(b, /<\/open-work>$/);
  assert.match(b, /Running workers \(1\):\n- \[Faster pages\] fix the conflict — Sonnet — started 04:24 \(36 min ago\) — running — report: \/runs\/c1\/final\.txt/);
  assert.match(b, /Finished workers not yet checked by you \(1\):\n- \[Memory\] connect the mind — Sonnet — finished 03:30 \(1 h 30 min ago\) — completed — report: \/runs\/c0\/final\.txt/);
  assert.match(b, /Cards in mind\/main-tasks\.json \(1\):\n- Faster published pages \[Faster pages\] — fix · doing · focus — conflict fix running/);
  assert.ok(!b.includes('Old'), 'merged cards are not open work');
  assert.match(openWorkBlock({}), /Running workers \(0\):\n- none/);
});
