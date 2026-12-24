// Every guard, tested with the person's REAL messages and una's REAL slips from the hub thread (Sep–Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isQuestionOnly, changesSomething, uiNeedsExpert, tagVerdict, focusVerdict, textAfter, idleFocus, supervisorNote, hasClaim, parseAudit, auditNote, isEmptyStatus, IDLE_MS, NUDGE_EVERY_MS } from './guard.mjs';
import { matchCard } from './checks.mjs';

test('a question gets an answer: her real questions are recognised, her real go-messages are not', () => {
  const questions = [
    'Just give me the branch to revert to the latest branch 406 correct', // 21 Dec: una created a branch instead of answering
    'is 403 PR is ready ?',
    'Why I cannot see the card for it?',
    'what is still running ?',
    'Pulse PR is on Pulse repo not blinkwebinar right ?',
    'Can you open the infra ticket that we raised today', // a request she phrased as a question: still only a look
    'Should we raise the PR or not yet?',
  ];
  for (const q of questions) assert.equal(isQuestionOnly(q), true, q);
  const goes = [
    'Okay you can proceed the safety check and create the ticket and market to review.',
    'go', 'yes', 'Yes, proceed to build the fix.',
    'Limit reset , proceed',
    'fix them yes',
    "Okay, let's raise these two PRs for those two fixes",
    'Yes, continue it, it\'s fine. Finish the fix inside for zero seven',
  ];
  for (const g of goes) assert.equal(isQuestionOnly(g), false, g);
});
test('only briefs that change something are held back after a question; readers and reviewers still run', () => {
  assert.equal(changesSomething({ description: '[Fix wrong Silva numbers on production] create rollback branch at pre-#407 main', prompt: 'x' }), true);
  assert.equal(changesSomething({ description: '[X] push #407', prompt: 'x' }), true);
  assert.equal(changesSomething({ subagent_type: 'reader', description: '[X] which branch is pre-407', prompt: 'git log' }), false);
  assert.equal(changesSomething({ subagent_type: 'reviewer', description: '[X] merge-safety #407', prompt: 'merge main in a temp copy' }), false);
  assert.equal(changesSomething({ description: '[X] build the table locally', prompt: 'implement in the worktree, run tests' }), false);
});
test('UI briefs need an Opus expert design first; a builder with "Design decided:" may apply it', () => {
  const small = { subagent_type: 'builder', description: '[Hosted-on label in BlinkWebinars] #407 table spacing + row icons', prompt: 'even spacing, edit/delete icons' }; // 21 Dec: Sonnet decided the UI
  assert.equal(uiNeedsExpert(small), true);
  assert.equal(uiNeedsExpert({ ...small, prompt: 'Design decided: columns 120px each, icons 16px right-aligned. Apply exactly.' }), false);
  assert.equal(uiNeedsExpert({ ...small, subagent_type: 'expert' }), false);
  assert.equal(uiNeedsExpert({ subagent_type: 'builder', description: '[X] fix the shared sales total', prompt: 'count each sales line once in the API sum' }), false);
});
test('a worker tag must name an existing card; a mismatch is refused instead of making a junk card', () => {
  const cards = [{ name: 'Products and true ROAS', title: 'Products and true ROAS', stage: 'fix' }, { name: 'Page editor in every app', title: 'Funnel kit', stage: 'build' }];
  assert.equal(tagVerdict('[Products and true ROAS] fold #407', cards, matchCard), null);
  assert.equal(tagVerdict('[Funnel kit] review part 4a', cards, matchCard), null, 'the title counts too');
  const bad = tagVerdict('[Hosted-on label in BlinkWebinars] put UI on her stack', cards, matchCard); // the 21 Dec junk card
  assert.match(bad, /matches no card/);
  assert.match(bad, /\[Products and true ROAS\]/);
  assert.equal(tagVerdict('untagged look', cards, matchCard), null);
});
test('at most two focus tasks', () => {
  const three = JSON.stringify([{ name: 'a', focus: true }, { name: 'b', focus: true }, { name: 'c', focus: true }, { name: 'd', focus: true, stage: 'merged' }]);
  assert.match(focusVerdict(three), /3 tasks in focus/);
  assert.equal(focusVerdict(JSON.stringify([{ name: 'a', focus: true }, { name: 'b', focus: true }, { name: 'c', focus: false }])), null);
  assert.equal(focusVerdict('{half'), null);
  assert.equal(textAfter('Edit', { old_string: '"focus": false', new_string: '"focus": true' }, '[{"name":"a","focus": false}]'), '[{"name":"a","focus": true}]');
});
test('the supervisor finds a focus task left idle (the 18 Dec Funnel kit stall) and nudges once per 20 minutes', () => {
  const cards = [
    { name: 'Page editor in every app', title: 'Funnel kit', focus: true, stage: 'build', state: 'moving' },
    { name: 'Products and true ROAS', focus: true, stage: 'fix', state: 'moving' },
    { name: 'Pulse', focus: true, stage: 'pr', state: 'waiting' },
    { name: 'Later', focus: false, stage: 'plan', state: 'moving' },
  ];
  const base = { cards, matchCard, now: 10 * NUDGE_EVERY_MS, quietMs: IDLE_MS + 1 };
  const idle = idleFocus({ ...base, runningTags: ['Products and true ROAS'] });
  assert.deepEqual(idle.map((c) => c.name), ['Page editor in every app']);
  assert.equal(idleFocus({ ...base, runningTags: [], busy: true }).length, 0, 'never while she is composing');
  assert.equal(idleFocus({ ...base, runningTags: [], quietMs: 60_000 }).length, 0, 'only after she has been quiet');
  assert.equal(idleFocus({ ...base, runningTags: [], lastNudge: { 'Page editor in every app': base.now - 60_000, 'Products and true ROAS': base.now - 60_000 } }).length, 0, 'once per 20 minutes');
  assert.match(supervisorNote(idle), /^<supervisor>.*Funnel kit.*continue its plan from its plan file/s);
});
test('claims are caught for the audit: the 21 Dec "proves the numbers against production data"', () => {
  assert.equal(hasClaim('One honest limit: sales numbers don\'t show locally. The safety check proves the numbers against production data instead.'), true);
  assert.equal(hasClaim('#407 is safe to merge.'), true);
  assert.equal(hasClaim('A builder is putting the table fix in now.'), false);
  const a = parseAudit('noise {"backed": false, "unbacked": ["numbers proven on production data"], "why": "the reports show only sample data; no sales key was available."} tail');
  assert.equal(a.backed, false);
  assert.match(auditNote(a), /^<audit>.*numbers proven on production data.*ONE line/s);
  assert.equal(parseAudit('garbage').backed, true, 'a broken audit never blocks');
});
test('status-only replies nobody asked for are dropped', () => {
  for (const s of ['No change since the last update.', 'No change since 12:00. The next PR\'s stack is still up for you on localhost.', 'No change.']) assert.equal(isEmptyStatus(s), true, s);
  assert.equal(isEmptyStatus('No change on the card, but #407 is now safe to merge: Sam approved and every check passed, the scan is green and nothing else changed on any surface.'), false);
  assert.equal(isEmptyStatus('#407 is safe to merge.'), false);
});

// 22 Dec: the stalls of that night, replayed.
import { underApprovedPlan, needsAudit, missedNote, orphanNote, meanwhileNote } from './guard.mjs';
test('approved plan work is never held by a later question (16:20 and 22:53 on 22 Dec)', () => {
  const cards = [
    { name: 'Page editor in every app', title: 'Funnel kit', focus: true, plan: 'mind/plans/funnel-kit-pr-cut.md', state: 'moving' },
    { name: 'Lifebook tag', focus: false, plan: 'mind/plans/x.md' },
    { name: 'Waiting one', focus: true, plan: 'p.md', state: 'needs-you' },
  ];
  assert.equal(underApprovedPlan('[Page editor in every app] raise 4 screen parts to merged', cards, matchCard), true);
  assert.equal(underApprovedPlan('[Funnel kit] raise part 8', cards, matchCard), true);
  assert.equal(underApprovedPlan('[Lifebook tag] push', cards, matchCard), false, 'not in focus: needs the go');
  assert.equal(underApprovedPlan('[Waiting one] push', cards, matchCard), false, 'it waits on the person');
  assert.equal(underApprovedPlan('untagged push', cards, matchCard), false);
});
test('"keeps going overnight" with nothing running is audited (21:25 on 22 Dec)', () => {
  assert.equal(needsAudit('Canvas part 7 and the 3 screen parts keep going overnight until they\'re merged.'), true);
  assert.equal(needsAudit('I\'ll push it once the checks are green.'), true);
  assert.equal(needsAudit('Good night.'), false);
});
test('missed, orphan and meanwhile notes name the work', () => {
  assert.match(missedNote(['Opus final pass part a']), /^<missed>.*"Opus final pass part a".*launch the next step/s);
  assert.match(orphanNote('Opus Holocron review part d', '/tmp/x.output'), /^<orphan>.*part d.*\/tmp\/x\.output.*relaunch the lead/s);
  assert.match(meanwhileNote(['[Funnel kit] raise part 7']), /^<meanwhile>.*ONE short "Meanwhile" line/s);
});

// 23 Dec: check before speaking.
import { parseSpeak, speakPrompt, verifyNote, BUGFIX_RE } from './guard.mjs';
test('the before-speaking check: noise dropped, an answer never lost, unchecked facts sent back', () => {
  assert.deepEqual(parseSpeak('{"send": false, "unchecked": [], "text": ""}', { draft: 'No change since 10:12.', waiting: false }), { send: false, unchecked: [], text: '' });
  assert.equal(parseSpeak('{"send": false, "unchecked": [], "text": ""}', { draft: 'Yes, it is merged.', waiting: true }).send, true, 'the person asked: always answered');
  assert.equal(parseSpeak('garbage', { draft: 'answer', waiting: true }).text, 'answer', 'a broken check never loses an answer');
  assert.equal(parseSpeak('garbage', { draft: 'progress', waiting: false }).send, false, 'a broken check never adds noise');
  const v = parseSpeak('{"send": true, "unchecked": ["the plan says this is Abir\\u0027s call"], "text": "x"}', { draft: 'x', waiting: true });
  assert.deepEqual(v.unchecked, ["the plan says this is Abir's call"]);
  assert.match(verifyNote(v.unchecked), /^<verify>.*NOT sent.*a worker's word is not enough/s);
  assert.match(speakPrompt({ draft: 'd', personAsked: 'q', evidence: 'e', final: true }), /FINAL PASS/);
  assert.doesNotMatch(speakPrompt({ draft: 'd', personAsked: '', evidence: 'e' }), /FINAL PASS/);
});
test('a bug or reviewer fix skips the design step (the 23 Dec brand-click hold)', () => {
  assert.equal(uiNeedsExpert({ subagent_type: 'builder', description: '[Funnel kit] fix Holocron must-fix: brand click closes the picker', prompt: 'keep the picker open on a brand click' }), false);
  assert.equal(uiNeedsExpert({ subagent_type: 'builder', description: '[Funnel kit] new table spacing', prompt: 'even spacing' }), true);
  assert.ok(BUGFIX_RE.test('a reviewer finding'));
});

// 24 Dec: progress lines nobody asked for are dropped; anything done, blocked or wrong is kept.
test('progress noise is dropped, results are kept (24 Dec real lines)', () => {
  for (const s of ['The BlinkWork move is in its final side-by-side test run. I\'ll check the results myself once it finishes.', 'The BlinkWork move is still running its last build and test pass.', 'Now the check file, the gates part, and the card.', 'No change since 10:12.'])
    assert.equal(isEmptyStatus(s), true, s);
  for (const s of ['The BlinkWork move is ready on your machine. Nothing is pushed.', 'Part 1 merged at 10:12.', 'Blocked: the worker needs your key.', 'The build failed on lint; fixing it now.'])
    assert.equal(isEmptyStatus(s), false, s);
});

// 24 Dec: she merges approved PRs herself, inside the person's guardrails.
import { parseMerge, mergeVerdict } from './guard.mjs';
test('merge commands: one plain merge with PR and repo named; never admin, never chained', () => {
  assert.deepEqual(parseMerge('gh pr merge 207 --repo mindvalley-ai/env-adstudio --squash'), { pr: '207', repo: 'mindvalley-ai/env-adstudio', auto: false });
  assert.deepEqual(parseMerge('gh pr merge https://github.com/mindvalley-ai/blinkwebinars/pull/410 --squash --auto'), { pr: '410', repo: 'mindvalley-ai/blinkwebinars', auto: true });
  assert.match(parseMerge('gh pr merge 207 --repo a/b --admin').why, /admin/);
  assert.match(parseMerge('gh pr merge 207 --repo a/b && gh pr merge 208 --repo a/b').why, /one plain command/);
  assert.match(parseMerge('gh pr merge 207').why, /name the PR and the repo/);
  assert.equal(parseMerge('gh pr view 207'), null);
});
test('merge verdict: a human approval, no conflicts, checks passing', () => {
  const ok = { state: 'OPEN', isDraft: false, reviews: [{ state: 'APPROVED', author: { login: 'sam-dev' } }], mergeable: 'MERGEABLE', statusCheckRollup: [{ name: 'Test', conclusion: 'SUCCESS' }] };
  assert.equal(mergeVerdict(ok), null);
  assert.match(mergeVerdict({ ...ok, reviews: [{ state: 'APPROVED', author: { login: 'holocron[bot]' } }] }), /no person has approved/);
  assert.match(mergeVerdict({ ...ok, isDraft: true }), /draft/);
  assert.match(mergeVerdict({ ...ok, mergeable: 'CONFLICTING' }), /conflicts/);
  assert.match(mergeVerdict({ ...ok, statusCheckRollup: [{ name: 'Lint', conclusion: 'FAILURE' }] }), /Lint/);
  assert.match(mergeVerdict({ ...ok, statusCheckRollup: [{ name: 'Build', status: 'IN_PROGRESS' }] }), /still running/);
  assert.equal(mergeVerdict({ ...ok, statusCheckRollup: [{ name: 'Build', status: 'IN_PROGRESS' }] }, { auto: true }), null);
  assert.match(mergeVerdict({ ...ok, reviewDecision: 'CHANGES_REQUESTED' }), /requested changes/);
  assert.match(mergeVerdict(null), /could not read/);
});
