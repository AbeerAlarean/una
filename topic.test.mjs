// Topic notes per message, run against the REAL hub (read-only) with real past messages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const HUB = path.join(process.env.HOME, 'Documents', '10x');
process.env.HUB_DIR = HUB;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'una-topic-')); // server state goes to a temp dir, never the live one
const { topicNotes } = await import('./server.mjs');
const { NO_TOPIC } = await import('./context.mjs');

const ISAAC = `Pagebuilder egress spike: proposed fix\n\nCause: a crawler (93% of pagebuilder bytes, ~3.8 TB/day) comes through Fastly on www.mindvalley.com. Every URL is unique because of comma-joined itm_source/itm_campaign/otag values, so nothing is cached and every request reaches pagebuilder.\n\nProposed fix (Fastly, mindvalley-com):\n1. Redirect malformed URLs (>2 commas in those parameters) to the same URL without them.\n\nNormal PR plus approval, since it's the production www service.`;
const labels = (r) => r.files.map((f) => f.split(' ')[0]);
const report = (name, r) => console.log(`# ${name}: matched=[${r.names.join(' | ')}] files=[${labels(r).join(', ')}] cut=[${r.cut.join(', ')}] bytes=${r.bytes}`);

test('a) checkout pop-up message → the Checkout pop-up task, optimise-js + osiris-checkout cards', () => {
  const r = topicNotes('Okay for item number two check out pop up what is the solution?', HUB);
  report('a', r);
  assert.ok(r.names.includes('Checkout pop-up') && r.names.includes("Dan's checkout pop-up"));
  assert.ok(labels(r).includes('cards/optimise-js.md') && labels(r).includes('cards/osiris-checkout.md'));
  assert.ok(r.bytes <= 25 * 1024);
});
test('b) "is it now ?" → no match line', () => {
  const r = topicNotes('is it now ?', HUB);
  report('b', r);
  assert.equal(r.block, NO_TOPIC);
});
test('c) Isaac egress message → the egress task and optimise-js card', () => {
  const r = topicNotes(ISAAC, HUB);
  report('c', r);
  assert.ok(r.names.includes('Pagebuilder egress spike'));
  assert.ok(labels(r).includes('cards/optimise-js.md'));
  assert.ok(labels(r).includes('mind/checks/pagebuilder-egress-spike.md') || r.cut.some((c) => c.includes('pagebuilder-egress-spike')));
  assert.ok(r.bytes <= 25 * 1024);
});
test('d) "do you remember POBOF" → no match line', () => {
  const r = topicNotes('do you remember POBOF', HUB);
  report('d', r);
  assert.equal(r.block, NO_TOPIC);
});
test('e) Page checker message → the task, blinkwebinars card, its checks file', () => {
  const r = topicNotes('Page checker: no push until Sunday', HUB);
  report('e', r);
  assert.ok(r.names.includes('Page checker'));
  assert.ok(labels(r).includes('cards/blinkwebinars.md'));
  assert.ok(labels(r).includes('mind/checks/page-checker.md'));
  assert.ok(r.bytes <= 25 * 1024);
});
test('cap: a block never passes 4 KB and says what was cut', () => {
  const r = topicNotes('BlinkWebinars truememory storyblok optimise-js segment osiris blinkwork', HUB);
  report('cap', r);
  assert.ok(r.bytes <= 4 * 1024);
  if (r.cut.length) assert.match(r.block, /\(cut to fit 4 KB:/);
});
test('cap: every real message stays within 4 KB', () => {
  for (const m of ['Okay for item number two check out pop up what is the solution?', ISAAC, 'Page checker: no push until Sunday', 'BlinkWebinars truememory storyblok optimise-js segment osiris blinkwork']) {
    const r = topicNotes(m, HUB);
    assert.ok(r.bytes <= 4 * 1024, `${r.bytes} bytes for "${m.slice(0, 30)}"`);
    assert.equal(Buffer.byteLength(r.block, 'utf8'), r.bytes);
  }
});
test('once per conversation: a card attached on message 1 is only named on message 2', () => {
  const sent = new Set();
  const one = topicNotes('Page checker: no push until Sunday', HUB, sent);
  report('once-1', one);
  assert.ok(one.attached.includes('cards/blinkwebinars.md'));
  for (const l of one.attached) sent.add(l);
  const two = topicNotes('Page checker: what about blinkwebinars?', HUB, sent);
  report('once-2', two);
  assert.ok(two.already.includes('cards/blinkwebinars.md'));
  assert.doesNotMatch(two.block, /### cards\/blinkwebinars\.md/);
  assert.match(two.block, /already attached earlier in this conversation: [^\n]*cards\/blinkwebinars\.md/);
  assert.ok(two.bytes <= 4 * 1024);
  sent.clear(); // a rotation starts a new conversation
  const three = topicNotes('Page checker: no push until Sunday', HUB, sent);
  assert.match(three.block, /### cards\/blinkwebinars\.md/);
});
