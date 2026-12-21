// The card's progress comes from GitHub (the 21 Dec "17 of 34" vs "22 of 36" confusion can't happen again).
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarisePrs, truthLine, ghArgs, overlayTruth } from './truth.mjs';

const prs = [
  { number: 136, title: 'feat(funnel-core): Funnel kit: core', state: 'MERGED', isDraft: false },
  { number: 169, title: 'feat(funnel-ui): Funnel kit — Flows canvas, part 6', state: 'MERGED', isDraft: false },
  { number: 144, title: 'Funnel kit part 2 (old)', state: 'CLOSED', isDraft: true },
  { number: 178, title: 'feat(funnel-ui): Funnel kit — studio part 2b', state: 'OPEN', isDraft: true },
  { number: 177, title: 'feat(funnel-ui): Funnel kit — studio part 2', state: 'OPEN', isDraft: false },
];
test('counts and open sub-items come from the PRs themselves', () => {
  const s = summarisePrs(prs);
  assert.deepEqual([s.merged, s.open, s.draft, s.closed], [2, 1, 1, 1]);
  assert.deepEqual(s.items.map((i) => i.name), ['#177 Funnel kit — studio part 2', '#178 Funnel kit — studio part 2b']);
  assert.equal(truthLine(s), '2 merged · 1 in review · 1 draft');
});
test('only well-formed repo/match make a GitHub call', () => {
  assert.deepEqual(ghArgs({ repo: 'mindvalley-ai/env-adstudio', match: 'Funnel kit' }).slice(0, 4), ['pr', 'list', '--repo', 'mindvalley-ai/env-adstudio']);
  assert.equal(ghArgs({ repo: 'bad repo', match: 'x' }), null);
  assert.equal(ghArgs({ repo: 'a/b', match: 'x"; rm -rf' }), null);
  assert.equal(ghArgs({ name: 'no repo' }), null);
});
test('the window shows the truth in front of her line; her own sub-items win', () => {
  const s = summarisePrs(prs);
  const c = overlayTruth({ name: 'Page editor in every app', line: '7 server parts local' }, s);
  assert.equal(c.line, '2 merged · 1 in review · 1 draft — 7 server parts local');
  assert.equal(c.items.length, 2);
  assert.equal(overlayTruth({ name: 'x', items: [{ name: 'mine' }] }, s).items[0].name, 'mine');
  assert.equal(overlayTruth({ name: 'x', line: 'y' }, null).line, 'y');
});
