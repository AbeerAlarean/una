// The continuity rules, deterministically: nothing is cut silently, plans boot, checkpoints and reloads fire, the rules file is capped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootFile, planFilesOf, plansBlock, bootCheck, checkpointDue, afterCompactionPrompt, CHECKPOINT_PROMPT, isRulesWrite, sizeAfterEdit, rulesWriteVerdict, isActionBrief, withActionChecklist, ACTION_MARK, workerModelFor, RULES_BUDGET } from './continuity.mjs';

const big = (n, ch = 'r') => Array.from({ length: n }, (_, i) => `${i + 1}. ${ch.repeat(60)}`).join('\n');

test('a small boot file is handed over whole, untouched', () => {
  const r = bootFile('# rules\n1. be kind\n', 'mind/standing-rules.md');
  assert.equal(r.text, '# rules\n1. be kind\n');
  assert.equal(r.cut, false); assert.equal(r.over, false);
});
test('the rules file is NEVER cut: over budget it is still whole, with a loud marker on top', () => {
  const text = big(700);
  const r = bootFile(text, 'mind/standing-rules.md', { limit: 1024, keep: 'all' });
  assert.ok(r.over && !r.cut);
  assert.ok(r.text.startsWith('<over-budget file="mind/standing-rules.md"'));
  assert.ok(r.text.endsWith(text), 'every rule is still there');
});
test('a head-cut file carries the CUT marker at the top AND the bottom, naming where the rest is', () => {
  const text = big(400, 'w');
  const r = bootFile(text, 'mind/workload.md', { limit: 2048 });
  assert.ok(r.cut);
  const marks = r.text.split('<cut file="mind/workload.md"').length - 1;
  assert.equal(marks, 2);
  assert.ok(/Read the rest from mind\/workload\.md/.test(r.text));
  assert.ok(r.text.includes('1. wwww'), 'the newest (top) lines are kept');
  assert.ok(!r.text.includes('400. wwww'), 'the bottom is what was cut');
});
test('plan files: only focus cards, string or list, no path tricks', () => {
  const cards = [
    { name: 'Funnel kit', title: 'Funnel kit', focus: true, plan: ['mind/plans/a.md', '/mind/plans/b.md'] },
    { name: 'Later', focus: false, plan: 'mind/plans/later.md' },
    { name: 'Evil', focus: true, plan: '../../etc/passwd' },
    { name: 'No plan', focus: true },
  ];
  assert.deepEqual(planFilesOf(cards).map((p) => p.rel), ['mind/plans/a.md', 'mind/plans/b.md']);
  assert.deepEqual(planFilesOf(cards, { focusOnly: false }).map((p) => p.rel), ['mind/plans/a.md', 'mind/plans/b.md', 'mind/plans/later.md']);
});
test('the plans block loads each focus plan, names missing files and focus tasks without a plan', () => {
  const cards = [
    { name: 'Funnel kit', title: 'Funnel kit', focus: true, plan: ['mind/plans/kit.md', 'mind/plans/gone.md'] },
    { name: 'Stories', title: 'Take down a story', focus: true },
    { name: 'Later', focus: false, plan: 'mind/plans/later.md' },
  ];
  const files = { 'mind/plans/kit.md': '# Kit plan\n1. core\n2. canvas', 'mind/plans/later.md': 'later' };
  const b = plansBlock(cards, (rel) => files[rel] ?? null);
  assert.ok(b.startsWith('<plans>') && b.endsWith('</plans>'));
  assert.ok(b.includes('=== plan: mind/plans/kit.md — for "Funnel kit" ===\n# Kit plan'));
  assert.ok(!b.includes('later'), 'pending cards do not boot');
  assert.ok(b.includes('Plan files named but missing: mind/plans/gone.md'));
  assert.ok(b.includes('Focus tasks with NO plan file yet') && b.includes('Take down a story'));
});
test('boot check names what is over budget and sums the total', () => {
  const c = bootCheck([{ rel: 'a', bytes: 1024 }, { rel: 'b', bytes: 2048, over: true }, { rel: 'c', bytes: 512, cut: true }]);
  assert.deepEqual(c.over, ['b', 'c']);
  assert.equal(c.total, 3584);
  assert.ok(c.text.includes('OVER BUDGET: b, c'));
  assert.ok(bootCheck([{ rel: 'a', bytes: 10 }]).text.includes('all within budget'));
});
test('checkpoint: fires after enough growth on a quiet moment, never mid-turn, while rotating, hidden, or with input waiting', () => {
  const base = { ctx: 250000, lastCheckpointCtx: 100000, sinceActivityMs: 60000 };
  assert.equal(checkpointDue(base), true);
  assert.equal(checkpointDue({ ...base, ctx: 160000 }), false, 'not enough growth');
  assert.equal(checkpointDue({ ...base, turnActive: true }), false);
  assert.equal(checkpointDue({ ...base, rotating: true }), false);
  assert.equal(checkpointDue({ ...base, hidden: true }), false);
  assert.equal(checkpointDue({ ...base, pendingInput: 1 }), false);
  assert.equal(checkpointDue({ ...base, sinceActivityMs: 10000 }), false, 'not quiet yet');
  assert.equal(checkpointDue({ ...base, hasConversation: false }), false);
  assert.ok(CHECKPOINT_PROMPT.startsWith('<checkpoint>') && /exactly one word: noted/.test(CHECKPOINT_PROMPT));
  assert.ok(/rule words/.test(CHECKPOINT_PROMPT), 'musings never become rules');
});
test('after a compaction she gets the mind and the plans again, verbatim, and a re-read order', () => {
  const p = afterCompactionPrompt({ mind: '<mind>M</mind>', plans: '<plans>P</plans>', openWork: '<open-work>W</open-work>' });
  assert.ok(p.startsWith('<after-compaction>') && p.trim().endsWith('</after-compaction>'));
  assert.ok(p.includes('<mind>M</mind>') && p.includes('<plans>P</plans>') && p.includes('<open-work>W</open-work>'));
  assert.ok(/outrank the summary/.test(p) && /exactly one word: reloaded/.test(p));
});
test('rules file writes: only the rules file, size computed per tool, growth past the budget refused, shrinking always fine', () => {
  const hub = '/u/Documents/10x';
  assert.equal(isRulesWrite('Edit', { file_path: `${hub}/mind/standing-rules.md` }, hub), true);
  assert.equal(isRulesWrite('Write', { file_path: `${hub}/mind/standing-rules.md` }, hub), true);
  assert.equal(isRulesWrite('Edit', { file_path: `${hub}/mind/workload.md` }, hub), false);
  assert.equal(isRulesWrite('Read', { file_path: `${hub}/mind/standing-rules.md` }, hub), false);
  const cur = 'a\n1. one\n2. two\n';
  assert.equal(sizeAfterEdit('Edit', { old_string: '2. two', new_string: '2. two and more' }, cur), cur.length + 9);
  assert.equal(sizeAfterEdit('Edit', { old_string: 'x', new_string: 'yyyy' }, cur), cur.length, 'an edit that matches nothing changes nothing');
  assert.equal(sizeAfterEdit('Edit', { old_string: '', new_string: '3. three\n' }, cur), cur.length + 9);
  assert.equal(sizeAfterEdit('Write', { content: 'short' }, cur), 5);
  assert.equal(sizeAfterEdit('MultiEdit', { edits: [{ old_string: 'one', new_string: 'ONE!' }, { old_string: 'two', new_string: '' }] }, cur), cur.length + 1 - 3);
  const full = 'x'.repeat(RULES_BUDGET - 10);
  assert.equal(rulesWriteVerdict('Edit', { old_string: 'x', new_string: 'y' }, full).ok, true, 'same size');
  assert.equal(rulesWriteVerdict('Edit', { old_string: 'xx', new_string: 'x' }, 'x'.repeat(RULES_BUDGET + 500)).ok, true, 'shrinking an over-budget file is always allowed');
  const grow = rulesWriteVerdict('Edit', { old_string: '', new_string: 'z'.repeat(100) }, full);
  assert.equal(grow.ok, false);
  assert.ok(/over its 28 KB budget/.test(grow.reason) && /rule words/.test(grow.reason));
  assert.equal(rulesWriteVerdict('Write', { content: 'w'.repeat(RULES_BUDGET + 1) }, '').ok, false);
});
test('action briefs get the checklist once; others are untouched', () => {
  assert.equal(isActionBrief('Fix the bug in a worktree. Done means: tests pass. Time box: 20 min'), false);
  assert.equal(isActionBrief('Then push the branch and open a draft PR. Time box: 20 min'), true);
  assert.equal(isActionBrief('Attach it to the Linear ticket', '[Funnel kit] ticket'), true);
  assert.equal(isActionBrief('x', '[Funnel kit] close #144 as superseded'), true);
  const once = withActionChecklist('push it', { reviewChecklist: '# card\n1. nothing unused' });
  assert.ok(once.includes(ACTION_MARK) && once.includes('1. Size rechecked after EVERY commit') && once.includes('# card'));
  assert.equal(withActionChecklist(once), once, 'appended only once');
});
test("worker models: anything that names no model runs on Opus (24 Dec), the brief's own model wins", () => {
  assert.equal(workerModelFor({ subagent_type: 'builder' }), 'opus');
  assert.equal(workerModelFor({ subagent_type: 'reader' }), 'opus');
  assert.equal(workerModelFor({ subagent_type: 'reviewer' }), 'opus');
  assert.equal(workerModelFor({ subagent_type: 'expert' }), 'opus'); // her rule 21 Dec: experts on Opus only
  assert.equal(workerModelFor({ subagent_type: 'builder', model: 'opus' }), 'opus');
  assert.equal(workerModelFor({ description: '[Kit] merge-safety check on #151', prompt: 'x' }), 'opus');
  assert.equal(workerModelFor({ description: '[Kit] code review PR #143', prompt: 'x' }), 'opus');
  assert.equal(workerModelFor({ description: '[Kit] switch her stack', prompt: 'restart on port 3200' }), 'opus');
  assert.equal(workerModelFor({ subagent_type: 'builder', model: 'sonnet' }), 'sonnet', 'an explicit choice is kept');
});
test('steer note: what she was answering, doing and had said, for a send-while-busy and for an Escape', async () => {
  const { steerNote } = await import('./continuity.mjs');
  const n = steerNote({ how: 'sent', answering: 'where are we on the kit', doing: 'checking my notes', said: 'The map is ready.' });
  assert.ok(n.startsWith('<interrupted>The person sent this WHILE you were composing your reply to "where are we on the kit"'));
  assert.ok(n.includes('you were checking my notes') && n.includes('you had already said: "The map is ready."'));
  assert.ok(/never restart from scratch/.test(n) && n.endsWith('</interrupted>\n'));
  const s = steerNote({ how: 'stopped', answering: 'x' });
  assert.ok(s.startsWith('<interrupted>The person stopped your reply to "x" and this is their next message.'));
  assert.equal(steerNote({}), '');
  const long = steerNote({ said: 'w'.repeat(1000) });
  assert.ok(long.includes('…' + 'w'.repeat(400)) && !long.includes('w'.repeat(401)));
});
