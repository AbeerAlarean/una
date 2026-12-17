// Topic notes, pure (synthetic hub): each card / repo note in full only once per conversation, and a hard 4 KB cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopicNotes, TOPIC_CAP_BYTES } from './context.mjs';

const big = (tag, kb) => Array.from({ length: kb * 20 }, (_, i) => `${tag} line ${i} ${'x'.repeat(40)}`).join('\n');
const CARDS = { 'alpha.md': big('alpha', 9), 'beta.md': 'beta is small\n', 'gamma.md': big('gamma', 6) };
const base = {
  indexText: '- alpha.md — keywords: alpha\n- beta.md — keywords: beta\n- gamma.md — keywords: gamma',
  map: { projects: [] }, tasks: [], repoNames: ['repoone'],
  readCard: (f) => CARDS[f] ?? null, readRepo: (n) => (n === 'repoone' ? big('repo', 3) : null), readCheck: () => null,
};
const size = (s) => Buffer.byteLength(s, 'utf8');

test('default cap is 4 KB and a heavy message stays within it, naming what was cut and where', () => {
  assert.equal(TOPIC_CAP_BYTES, 4096);
  const r = buildTopicNotes({ ...base, text: 'alpha beta gamma repoone' });
  console.log(`# heavy: bytes=${r.bytes} attached=[${r.attached}] cut=[${r.cut}]`);
  assert.ok(r.bytes <= 4096);
  assert.equal(size(r.block), r.bytes);
  assert.match(r.block, /### cards\/beta\.md\nbeta is small/); // small note whole
  assert.match(r.block, /\(cut to fit 4 KB: [^\n]*cards\/alpha\.md \(partly\)/);
  assert.match(r.block, /read the full text in the hub: [^\n]*cards\/alpha\.md/);
  assert.match(r.block, /… \(cut; the rest is in cards\/alpha\.md\)/);
  assert.ok(r.block.endsWith('</topic-notes>'));
  assert.doesNotMatch(r.block, /�/);
});
test('once per conversation: second message lists the notes as already attached, fresh ones still come in full', () => {
  const sent = new Set();
  const one = buildTopicNotes({ ...base, text: 'beta and repoone', sent });
  assert.deepEqual(one.attached.sort(), ['cards/beta.md', 'mind/repos/repoone.md']);
  for (const l of one.attached) sent.add(l);
  const two = buildTopicNotes({ ...base, text: 'beta again, repoone, and gamma', sent });
  console.log(`# second: ${two.block.split('\n').slice(0, 3).join(' | ')}`);
  assert.deepEqual(two.already.sort(), ['cards/beta.md', 'mind/repos/repoone.md']);
  assert.doesNotMatch(two.block, /### cards\/beta\.md/);
  assert.doesNotMatch(two.block, /### mind\/repos\/repoone\.md/);
  assert.match(two.block, /already attached earlier in this conversation: [^\n]*cards\/beta\.md/);
  assert.match(two.block, /already attached earlier in this conversation: [^\n]*mind\/repos\/repoone\.md/);
  assert.match(two.block, /### cards\/gamma\.md/);
  assert.deepEqual(two.attached, ['cards/gamma.md']);
  assert.ok(two.bytes <= 4096);
});
test('everything already attached: the block is just the "already attached" line', () => {
  const sent = new Set(['cards/beta.md']);
  const r = buildTopicNotes({ ...base, text: 'beta', sent });
  assert.equal(r.block, '<topic-notes matched="beta">\nalready attached earlier in this conversation: cards/beta.md (scroll back, or re-read from the hub)\n</topic-notes>');
  assert.deepEqual(r.attached, []);
});
test('no sent set (workers, old callers): behaves as before, every note attached', () => {
  const r = buildTopicNotes({ ...base, text: 'beta' });
  assert.match(r.block, /### cards\/beta\.md/);
  assert.deepEqual(r.already, []);
});
