// Tests for the one memory shape (memshape.mjs), the redraft builder (reseed-memory.mjs) and the retired decisions sync (seed.mjs). No network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPlain, composeMemory, monthYear, resolveProject, resolveFeature, featurePath, shapeMemory, queryWithScope, ShapeError, loadGlossary, saveGlossary, mapToGlossary, glossaryToMap } from './memshape.mjs';
import { decisionUnits, doneUnits, coverage, build, counts, mapOutline, MAX_WHAT_WORDS, MAX_WHY_WORDS } from './reseed-memory.mjs';
import { buildPlan, planMarkdown } from './seed.mjs';

const G = {
  projects: {
    BlinkWebinars: { aliases: ['blinkwebinar', 'blinkwebinars', 'webinar funnel', 'funnel round'], features: {
      'Page builder': { description: 'Turns a finished page into a webinar page.', aliases: ['Funnel Builder', 'page drop'], parent: null },
      Tracking: { description: 'What forms report to the data team.', aliases: ['Lead tracking', 'Segment'], parent: null },
      Purchases: { description: 'Who bought the offer.', aliases: ['purchase signal'], parent: 'Tracking' },
      'Bought step': { description: 'Purchase on the timeline.', aliases: [], parent: 'Purchases' },
    } },
    BlinkWork: { aliases: ['blinkwork'], features: { 'Today v2': { description: 'The Today screen.', aliases: ['Today'], parent: null } } },
  },
};

// ── names ──
assert.equal(resolveProject(G, 'BlinkWebinars'), 'BlinkWebinars');
assert.equal(resolveProject(G, 'blinkwebinar'), 'BlinkWebinars');
assert.equal(resolveProject(G, 'Blink Webinars'), 'BlinkWebinars');
assert.equal(resolveProject(G, 'the blinkwebinar funnel'), 'BlinkWebinars'); // long alias inside the text
assert.equal(resolveProject(G, 'funnel round'), 'BlinkWebinars');
assert.equal(resolveProject(G, 'BlinkWork'), 'BlinkWork');
assert.equal(resolveProject(G, 'nothing here'), null);
assert.equal(resolveFeature(G, 'BlinkWebinars', 'funnel builder'), 'Page builder');
assert.equal(resolveFeature(G, 'BlinkWebinars', 'LEAD TRACKING'), 'Tracking');
assert.equal(resolveFeature(G, 'BlinkWebinars', 'Mystery'), null);
assert.equal(resolveFeature(G, 'Nope', 'Tracking'), null);

// ── plain words: rejected ──
const bad = {
  'draft PR #208 is up': /#208/,
  'merged PR 208 today': /PR number/,
  'tracked in BLIWEB-83': /ticket/,
  'built on feat/page-chat-rework': /branch/,
  'fixed on fix/watch-embed-full-width': /branch/,
  'chore/migrate-funnel-skill holds it': /branch/,
  'see studio-executor-handoff.md': /file name/,
  'edited apps/web/src/app/page.tsx': /file/,
  'it lives in ~/Documents/10x/mind': /file path/,
  'commit 9db6616e landed': /commit hash/,
  'in the worktree for the funnel': /engineering word/,
  'an executor builds it': /engineering word/,
  'the handoff plan': /engineering word/,
  'a database migration catch-up': /engineering word/,
};
for (const [t, re] of Object.entries(bad)) {
  const r = checkPlain(t);
  assert.equal(r.ok, false, `should reject: ${t}`);
  assert.match(r.problems.join(' | '), re, t);
}
// ── plain words: accepted ──
for (const t of [
  'The Black Friday page now has a Monthly and Yearly toggle',
  'Pages at mindvalley.com/membership/blackfriday keep their order card',
  'We use Next.js and Node.js for the app',
  'The count went from 22 to 8 minutes, about 3 of 4 pages',
  'Prices of $99, $79 and $59 by tier; ratio 24/7 support',
  'Rebuild a page from its URL; link and/or button text',
  'deadbeef is not a hash because it has no digit',
]) assert.equal(checkPlain(t).ok, true, `should accept: ${t}`);

// ── dates and composing ──
const NOW = new Date(Date.UTC(2026, 9, 20, 12));
assert.equal(monthYear('2026-10-19', NOW), 'October 2026');
assert.equal(monthYear('2026-09', NOW), 'September 2026');
assert.equal(monthYear('Sep 2026', NOW), 'September 2026');
assert.equal(monthYear(undefined, NOW), 'October 2026');
assert.throws(() => monthYear('last tuesday', NOW), ShapeError);
assert.equal(composeMemory({ project: 'BlinkWebinars', feature: 'Purchases', path: 'Tracking › Purchases', what: 'A buyer shows up.', when: '2026-10-19' }, NOW), 'BlinkWebinars › Tracking › Purchases: A buyer shows up (October 2026).');
assert.equal(
  composeMemory({ project: 'BlinkWebinars', feature: 'Tracking', what: 'The watch page sends two events.', why: 'the frame sends the rest', when: '2026-10-19' }, NOW),
  'BlinkWebinars › Tracking: The watch page sends two events because the frame sends the rest (October 2026).',
);
assert.equal(composeMemory({ project: 'A', feature: 'B', what: 'only what', when: '2026-01-05' }, NOW), 'A › B: only what (January 2026).');

// ── shapeMemory: resolution, flags, errors ──
const ok = shapeMemory({ project: 'blinkwebinar', feature: 'Funnel Builder', what: 'Dropped pages build in one step with live progress', why: 'people got lost in a separate reading step', when: '2026-10-09' }, G, NOW);
assert.equal(ok.project, 'BlinkWebinars');
assert.equal(ok.feature, 'Page builder');
assert.equal(ok.newFeature, false);
assert.equal(ok.text, 'BlinkWebinars › Page builder: Dropped pages build in one step with live progress because people got lost in a separate reading step (October 2026).');

// the path comes from the map, at any depth
assert.equal(featurePath(G, 'BlinkWebinars', 'Purchases'), 'Tracking › Purchases');
assert.equal(featurePath(G, 'BlinkWebinars', 'Bought step'), 'Tracking › Purchases › Bought step');
assert.equal(featurePath(G, 'BlinkWebinars', 'Tracking'), 'Tracking');
const nested = shapeMemory({ project: 'BlinkWebinars', feature: 'purchase signal', what: 'A buyer shows on the timeline', why: 'we see purchases', when: '2026-10-14' }, G, NOW);
assert.equal(nested.feature, 'Purchases');
assert.equal(nested.path, 'Tracking › Purchases');
assert.equal(nested.text, 'BlinkWebinars › Tracking › Purchases: A buyer shows on the timeline because we see purchases (October 2026).');
assert.equal(shapeMemory({ project: 'BlinkWebinars', feature: 'Tracking', what: 'Two events are sent' }, G, NOW).text, 'BlinkWebinars › Tracking: Two events are sent (October 2026).');

// an unknown feature needs parent (or null) and a one-line what_is
const before = JSON.stringify(G);
const offer = { project: 'BlinkWebinars', feature: 'Offer reveal', what: 'The offer appears at one planned time per webinar' };
assert.throws(() => shapeMemory(offer, G, NOW), (e) => e instanceof ShapeError && /not in the project map/.test(e.message) && /parent/.test(e.message) && /what_is/.test(e.message));
assert.throws(() => shapeMemory({ ...offer, parent: null }, G, NOW), /what_is/);
assert.throws(() => shapeMemory({ ...offer, parent: null, what_is: 'short' }, G, NOW), /what_is/);
assert.throws(() => shapeMemory({ ...offer, parent: null, what_is: 'x'.repeat(200) }, G, NOW), /too long/);
assert.throws(() => shapeMemory({ ...offer, parent: 'Nowhere', what_is: 'When the offer appears in a webinar' }, G, NOW), /parent "Nowhere" is not in the project map/);
assert.throws(() => shapeMemory({ ...offer, parent: null, what_is: 'Built in apps/web/src/page.tsx' }, G, NOW), /what_is contains/);
const top = shapeMemory({ ...offer, parent: null, what_is: 'When the offer appears during a webinar' }, G, NOW);
assert.equal(top.newFeature, true);
assert.equal(top.path, 'Offer reveal');
assert.deepEqual(top.glossary.projects.BlinkWebinars.features['Offer reveal'], { description: 'When the offer appears during a webinar', aliases: [], parent: null, status: 'active' });
const child = shapeMemory({ ...offer, feature: 'Reveal timing', parent: 'purchase signal', what_is: 'The planned time for the reveal' }, G, NOW);
assert.equal(child.path, 'Tracking › Purchases › Reveal timing', 'parent resolves through aliases');
assert.equal(child.glossary.projects.BlinkWebinars.features['Reveal timing'].parent, 'Purchases');
assert.equal(JSON.stringify(G), before, 'the input map is not mutated');
assert.equal(shapeMemory(offer, top.glossary, NOW).newFeature, false, 'once added, no extra params are needed');
assert.equal(shapeMemory({ ...offer, parent: 'Tracking', what_is: 'ignored for a known feature' }, top.glossary, NOW).path, 'Offer reveal', 'params are ignored when the feature is known');

// map file <-> keyed form, and the generated glossary
const mapFileShape = glossaryToMap(G);
assert.ok(Array.isArray(mapFileShape.projects) && mapFileShape.projects[0].features.find((f) => f.name === 'Purchases').parent === 'Tracking');
assert.deepEqual(mapToGlossary(mapFileShape).projects.BlinkWebinars.features.Purchases, { description: 'Who bought the offer.', aliases: ['purchase signal'], parent: 'Tracking', status: 'active' });
const hubTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'projmap-'));
fs.mkdirSync(path.join(hubTmp, 'mind'));
assert.deepEqual(loadGlossary(hubTmp), { projects: {} }, 'empty hub');
saveGlossary(top.glossary, hubTmp);
assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(hubTmp, 'mind', 'project-map.json'), 'utf8')).projects), 'the map file is the array shape');
assert.ok(JSON.parse(fs.readFileSync(path.join(hubTmp, 'mind', 'glossary.json'), 'utf8')).projects.BlinkWebinars.features['Offer reveal'], 'glossary.json is generated');
assert.equal(loadGlossary(hubTmp).projects.BlinkWebinars.features['Offer reveal'].parent, null);
fs.rmSync(path.join(hubTmp, 'mind', 'project-map.json'));
assert.ok(loadGlossary(hubTmp).projects.BlinkWebinars, 'falls back to the older glossary file when there is no map');
fs.rmSync(hubTmp, { recursive: true, force: true });

assert.throws(() => shapeMemory({ project: 'Mystery', feature: 'x', what: 'Something plain happened here' }, G), /Unknown project "Mystery".*BlinkWebinars, BlinkWork/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: '', what: 'Something plain happened here' }, G), /"feature" is required/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'Today', what: 'short' }, G), /"what"/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'Today', what: 'x'.repeat(600) }, G), /too long/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'Today', what: 'Today shows four meetings', why: 'x'.repeat(200) }, G), /"why" is too long/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'Today', what: 'Shipped as PR #400 on the main branch' }, G), (e) => e instanceof ShapeError && /#400/.test(e.message) && /plain product words/.test(e.message));
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'Today', what: 'Today shows four meetings', why: 'the executor said so' }, G), /why contains/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'fix/today-page', what: 'Today shows four meetings' }, G), /feature contains/);
assert.throws(() => shapeMemory({ project: 'BlinkWork', feature: 'a/b', what: 'Today shows four meetings', parent: null, what_is: 'A made up feature name' }, G), /not a usable feature name/);

// ── ask_mind prefix ──
assert.equal(queryWithScope('what did we decide?', { project: 'blinkwork', feature: 'Today' }, G), 'BlinkWork · Today v2: what did we decide?');
assert.equal(queryWithScope('who bought?', { project: 'blinkwebinars', feature: 'purchase signal' }, G), 'BlinkWebinars · Tracking › Purchases: who bought?');
assert.equal(queryWithScope('what did we decide?', { project: 'blinkwork' }, G), 'BlinkWork: what did we decide?');
assert.equal(queryWithScope('what?', { project: 'Unknown', feature: 'Thing' }, G), 'Unknown · Thing: what?');
assert.equal(queryWithScope('plain question', {}, G), 'plain question');

// ── the real project map + redraft ──
const real = loadGlossary();
assert.ok(Object.keys(real.projects).length >= 5, 'map has the projects');
assert.ok(real.projects.BlinkWebinars.features['Page builder'] && real.projects.BlinkWork.features.Sitebuilder);
assert.equal(featurePath(real, 'BlinkWebinars', 'Purchases'), 'Tracking › Purchases');
assert.equal(featurePath(real, 'BlinkWebinars', 'Rebuild from a live page'), 'Page builder › Rebuild from a live page');
assert.equal(featurePath(real, 'BlinkWork', 'Page Studio'), 'Sitebuilder › Page Studio');
assert.equal(featurePath(real, 'BlinkWork', 'Page sync'), 'Sitebuilder › Publishing › Page sync');
assert.equal(resolveFeature(real, 'BlinkWebinars', 'Funnel Builder'), 'Page builder', 'older names still resolve');
assert.equal(resolveFeature(real, 'BlinkWebinars', 'Lead tracking'), 'Lead event');
assert.equal(resolveFeature(real, 'BlinkWork', 'Today v2'), 'Today');
assert.equal(resolveProject(real, 'blinkwebinar funnel'), 'BlinkWebinars');
assert.equal(resolveProject(real, 'optimise-js'), 'Mindvalley pages');
for (const [pn, p] of Object.entries(real.projects)) {
  assert.ok(p.description.length >= 10, `${pn} has a line`);
  for (const [fn, f] of Object.entries(p.features)) {
    assert.ok(f.description.length >= 10 && f.description.length <= 200, `${pn} › ${fn} has one plain line`);
    assert.ok(checkPlain(f.description).ok, `${pn} › ${fn} is plain`);
    assert.ok(['active', 'shipped', 'parked'].includes(f.status), `${pn} › ${fn} status`);
    assert.ok(f.parent === null || p.features[f.parent], `${pn} › ${fn} parent exists`);
    assert.ok(featurePath(real, pn, fn).split(' › ').length <= 4, `${pn} › ${fn} is not nested too deep`);
  }
}
const g2 = JSON.parse(fs.readFileSync(path.join(process.env.HUB_DIR || path.join(process.env.HOME, 'Documents', '10x'), 'mind', 'glossary.json'), 'utf8'));
assert.deepEqual(Object.keys(g2.projects), Object.keys(real.projects), 'glossary.json is generated from the map');
const res = build();
assert.deepEqual(res.errors, [], 'every curated memory passes the shape check');
assert.deepEqual(res.newFeatures, [], 'every curated feature is in the map');
// The redraft CLI reports missing anchors in the mutable hub notes. Test the
// matching rules below with fixed inputs so edits to workload.md cannot fail this suite.
if (res.missingAnchors.length) console.log(`Historical source anchors missing from current hub notes: ${res.missingAnchors.join(', ')}`);
assert.deepEqual(res.dupes, []);
assert.ok(res.memories.length >= 100);
assert.ok(res.memories.every((m) => /^.+ › .+: .+ \([A-Z][a-z]+ \d{4}\)\.$/.test(m.text)), 'one shape');
assert.ok(res.memories.every((m) => m.text.startsWith(`${m.project} › ${m.path}: `)), 'every memory is anchored to its map path');
assert.ok(res.memories.every((m) => m.what.split(/\s+/).length <= MAX_WHAT_WORDS && m.why.split(/\s+/).filter(Boolean).length <= MAX_WHY_WORDS), 'short what and why');
assert.ok(res.memories.some((m) => m.path === 'Tracking › Purchases') && res.memories.some((m) => m.path.startsWith('Sitebuilder')), 'nested + Sitebuilder memories exist');
assert.ok(res.memories.every((m) => checkPlain(m.text).ok), 'plain words only');
assert.ok(res.memories.every((m) => Object.keys(real.projects).includes(m.project)));
assert.equal(Object.values(counts(res.memories)).reduce((a, p) => a + p.total, 0), res.memories.length);
const outline = mapOutline(real).join('\n');
assert.match(outline, /\n    - Purchases \[shipped\]: /, 'Purchases sits under Tracking in the outline');
assert.match(outline, /- BlinkWork \(/);

// ── source units + coverage ──
const dmd = '# Decisions\n\n## 2026-10-01 A single entry\nbody\n\n## Section\n- 2026-10-02 first bullet\n  more\n- 2026-10-03 second bullet\n';
const du = decisionUnits(dmd);
assert.equal(du.length, 3);
assert.match(du[1].label, /Section › 2026-10-02 first bullet/);
assert.equal(doneUnits('## x\n- ✓ shipped a thing\n- ✗ dropped thing\n- note\n').length, 2);
const cov = coverage(du, [{ src: ['2026-10-01 A single entry', '2026-10-03 second', 'w:workload entry', 'w:missing entry', 'not there'] }], 'workload entry');
assert.deepEqual(cov.missingAnchors, ['w:missing entry', 'not there']);
assert.deepEqual(cov.uncovered.map((u) => u.text.slice(2, 12)), ['2026-10-02']);

// ── seed no longer syncs decisions as memory ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memshape-'));
fs.mkdirSync(path.join(tmp, 'mind', 'repos'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'mind', 'decisions.md'), dmd);
const plan = buildPlan(tmp);
assert.equal(plan.decisions.total, 2);
assert.equal(plan.decisions.fresh, 0);
assert.equal(plan.decisions.episodes, 0);
assert.deepEqual(plan._fresh, []);
assert.match(planMarkdown(plan), /no longer sent as raw memory/);
fs.rmSync(tmp, { recursive: true, force: true });

console.log('memshape: all ok');
