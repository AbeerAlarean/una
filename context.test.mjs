import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sahar-ctx-'));
const hub = path.join(tmp, 'hub');
fs.mkdirSync(path.join(hub, 'cards'), { recursive: true });
fs.mkdirSync(path.join(hub, 'mind', 'repos'), { recursive: true });
fs.mkdirSync(path.join(hub, 'history'), { recursive: true });
fs.mkdirSync(path.join(hub, 'mind', 'plans'), { recursive: true });
const w = (rel, text) => fs.writeFileSync(path.join(hub, rel), text);
const INDEX = `# Cards
- storyblok.md — keywords: storyblok, unpublish, locale, slug
- optimise-js.md — keywords: optimise-js, renderer, host page
- segment-tracking.md — keywords: segment, tracking, analytics event
- truememory.md — keywords: truememory, memory bank
`;
w('cards/INDEX.md', INDEX);
w('cards/storyblok.md', '# Storyblok card\nunpublish needs the space id.');
w('cards/segment-tracking.md', '# Segment card\nfire track() once.');
w('cards/optimise-js.md', '# Optimise card\n' + 'x'.repeat(30000));
w('mind/workload.md', 'WORKLOAD-SHORT');
w('mind/agreement.md', 'AGREEMENT-TEXT');
w('mind/standing-rules.md', 'RULES-TEXT');
w('mind/persona.md', 'PERSONA-TEXT');
w('mind/repos/blinkwork.md', '# blinkwork repo note');
w('mind/project-map.json', JSON.stringify({ projects: [{ name: 'BlinkWork', what: 'The BlinkWork platform. More text.', features: [
  { name: 'Sitebuilder', what: 'Builds pages. Second sentence.', parent: null, status: 'active' },
  { name: 'Page tools', what: 'MCP tools that write pages.', parent: 'Sitebuilder', status: 'shipped' }] }] }));
process.env.HUB_DIR = hub;
process.env.DATA_DIR = tmp;
const { matchCards, buildContext, capInline, projectOutline, parseIndex } = await import('./context.mjs');
const { fenceHook, hubContext, mindBoot } = await import('./server.mjs');

test('matchCards: case-insensitive whole words, best match first, no substrings', () => {
  assert.deepEqual(matchCards('Unpublish the Storyblok slug for Bacon', INDEX), ['storyblok.md']);
  assert.deepEqual(matchCards('segment tracking event for a storyblok page', INDEX), ['segment-tracking.md', 'storyblok.md']);
  assert.deepEqual(matchCards('the unstoryblokked thing', INDEX), []);
  assert.deepEqual(matchCards('track the locales', INDEX), ['storyblok.md']); // plural s tolerated
  assert.deepEqual(matchCards('nothing relevant', INDEX), []);
  assert.equal(parseIndex(INDEX).length, 4);
});
test('buildContext: max 3 cards, repo note, cap, no duplicate append', () => {
  const idx = INDEX + '- a.md — keywords: alpha\n- b.md — keywords: beta\n';
  const read = (f) => `body of ${f}`;
  const c = buildContext({ text: 'storyblok segment alpha beta', indexText: idx, readCard: read, maxCards: 3 });
  assert.match(c, /^\n\n--- Context from una's notes \(read first\) ---\n/);
  assert.equal((c.match(/### cards\//g) || []).length, 3);
  const r = buildContext({ text: 'work in blinkwork on storyblok', indexText: INDEX, readCard: read, repoNames: ['blinkwork', 'truememory'], readRepo: (n) => `note ${n}` });
  assert.match(r, /### cards\/storyblok\.md/);
  assert.match(r, /### mind\/repos\/blinkwork\.md\nnote blinkwork/);
  assert.doesNotMatch(r, /truememory\.md/);
  const big = buildContext({ text: 'renderer storyblok segment', indexText: INDEX, readCard: () => 'y'.repeat(20000), capBytes: 24 * 1024 });
  assert.ok(Buffer.byteLength(big) <= 24 * 1024 + 200, `size ${Buffer.byteLength(big)}`);
  assert.match(big, /truncated; full text at cards\//);
  assert.equal(buildContext({ text: `storyblok${c}`, indexText: INDEX, readCard: read }), '');
  assert.equal(buildContext({ text: 'nothing', indexText: INDEX, readCard: read }), '');
});
test('hook: a worker brief gets the cards appended AND the model default', async () => {
  w('mind/main-tasks.json', JSON.stringify([{ name: 'BlinkWork', title: 'BlinkWork', stage: 'build', focus: true }])); // a worker [tag] must name a card (guard.mjs)
  const hook = fenceHook(null, null, null, (ti) => hubContext(ti));
  const out = await hook({ tool_name: 'Agent', tool_input: { description: '[BlinkWork] unpublish pages', prompt: 'Unpublish the Bacon locale slugs in blinkwork. Done means: x. Time box: 10 min' } });
  const ui = out.hookSpecificOutput.updatedInput;
  assert.equal(ui.model, 'sonnet'); // her 16 Dec rule: building and mechanical actions on Sonnet; reviews on Opus (continuity.mjs)
  assert.match(ui.prompt, /^Unpublish the Bacon locale slugs in blinkwork\. Done means: x\. Time box: 10 min\n\n--- Context from una's notes \(read first\) ---\n### cards\/storyblok\.md\n# Storyblok card/);
  assert.match(ui.prompt, /### mind\/repos\/blinkwork\.md/);
  assert.equal(ui.description, '[BlinkWork] unpublish pages');
  const reader = await hook({ tool_name: 'Agent', tool_input: { description: 'check', subagent_type: 'reader', prompt: 'look at the storyblok page. Time box: 5 min' } });
  assert.equal(reader.hookSpecificOutput.updatedInput.model, undefined); // named agents keep their own model
  assert.match(reader.hookSpecificOutput.updatedInput.prompt, /Storyblok card/);
  const plain = await hook({ tool_name: 'Agent', tool_input: { description: 'x', prompt: 'nothing matches here. Time box: 5 min' } });
  assert.deepEqual(plain.hookSpecificOutput.updatedInput, { description: 'x', prompt: 'nothing matches here. Time box: 5 min', model: 'sonnet' });
  const review = await hook({ tool_name: 'Agent', tool_input: { description: '[BlinkWork] merge-safety check on #151', prompt: 'nothing matches here. Time box: 5 min' } });
  assert.equal(review.hookSpecificOutput.updatedInput.model, 'opus'); // a review or check brief runs on Opus
  const opus = await hook({ tool_name: 'Agent', tool_input: { description: 'x', model: 'opus', prompt: 'nothing. Time box: 5 min' } });
  assert.deepEqual(opus, {});
  const action = await hook({ tool_name: 'Agent', tool_input: { description: '[BlinkWork] raise it', prompt: 'then push the branch and open a draft PR. Time box: 5 min' } });
  assert.match(action.hookSpecificOutput.updatedInput.prompt, /Before any push, PR, close or ticket action/); // the action checklist rides every such brief
  const worker = await hook({ tool_name: 'Agent', tool_input: { description: 'x', prompt: 'storyblok', run_in_background: false }, agent_id: 'w1' });
  assert.equal(worker.hookSpecificOutput.updatedInput.prompt, 'storyblok'); // only her own briefs get notes
  const bgHelper = await hook({ tool_name: 'Agent', tool_input: { description: 'Opus final pass part a', prompt: 'review' }, agent_id: 'w1' });
  assert.equal(bgHelper.hookSpecificOutput.permissionDecision, 'deny'); // 22 Dec: a worker waits for its own helpers
});
test('boot: local notes first, a file over budget is cut LOUDLY (never the rules), project outline, cards index, plans', () => {
  w('mind/agreement.md', 'A'.repeat(50000));
  w('mind/standing-rules.md', `RULES-TEXT\n${'R'.repeat(40000)}`);
  w('mind/plans/kit.md', '# KIT PLAN');
  w('mind/main-tasks.json', JSON.stringify([{ name: 'Kit', title: 'Funnel kit', focus: true, plan: 'mind/plans/kit.md' }, { name: 'Later', focus: false, plan: 'mind/plans/none.md' }]));
  const b = mindBoot('normal');
  w('mind/agreement.md', 'AGREEMENT-TEXT');
  w('mind/standing-rules.md', 'RULES-TEXT');
  assert.match(b, /WORKLOAD-SHORT/);
  assert.match(b, /RULES-TEXT/);
  assert.ok(b.includes('R'.repeat(40000)), 'the rules file is never cut');
  assert.match(b, /<over-budget file="mind\/standing-rules\.md"/);
  assert.match(b, /PERSONA-TEXT/);
  assert.match(b, /=== cards\/INDEX\.md ===\n# Cards/);
  assert.match(b, /<cut file="mind\/agreement\.md"[^>]*>The END of this file is NOT below\. Read the rest from mind\/agreement\.md/);
  assert.ok(!b.includes('A'.repeat(41000)));
  assert.match(b, /<boot-check [^>]*>.*OVER BUDGET: mind\/agreement\.md, mind\/standing-rules\.md/);
  assert.match(b, /<plans>[\s\S]*=== plan: mind\/plans\/kit\.md — for "Funnel kit" ===\n# KIT PLAN[\s\S]*<\/plans>/);
  assert.doesNotMatch(b, /none\.md/, 'pending cards do not boot their plans');
  assert.match(b, /BlinkWork — The BlinkWork platform\.\n  Sitebuilder — Builds pages\.\n    Page tools \[shipped\] — MCP tools that write pages\./);
  assert.match(b, /read the matching cards\/<system>\.md/);
  assert.match(b, /Call ask_mind \(TrueMemory\) for history/);
  assert.doesNotMatch(b, /before re-reading local files/);
});
test('projectOutline: indentation, first sentence, status', () => {
  assert.equal(projectOutline({ projects: [{ name: 'P', what: 'One. Two.', features: [{ name: 'F', what: 'f', parent: null }, { name: 'S', what: 's', parent: 'F', status: 'parked' }] }] }), 'P — One.\n  F — f\n    S [parked] — s');
});
test('capInline: small stays whole, large is cut with a pointer', () => {
  assert.equal(capInline('abc', 'x.md'), 'abc');
  assert.match(capInline('é'.repeat(30000), 'x.md'), /truncated; full text at x\.md\)$/);
});
