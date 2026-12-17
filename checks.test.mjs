// Pure-helper tests for checks.mjs.
import { slugOf, taskOfWorker, isChecked, uncheckedTasks, overlayVerify, uncheckedNote, VERIFY_LINE, matchCard, sameCard, cardWords } from './checks.mjs';
let bad = 0, n = 0;
const eq = (name, got, exp) => { n++; if (JSON.stringify(got) !== JSON.stringify(exp)) { bad++; console.log(`MISMATCH ${name}: got=${JSON.stringify(got)} expected=${JSON.stringify(exp)}`); } };

eq('slug basic', slugOf('Smart chat'), 'smart-chat');
eq('slug punctuation', slugOf("Remind Sam about Vishen's items"), 'remind-sam-about-vishen-s-items');
eq('slug trims', slugOf('  --Minds PR!! '), 'minds-pr');
eq('slug empty', slugOf(''), '');
eq('slug caps length', slugOf('a'.repeat(100)).length, 60);
eq('worker tag', taskOfWorker('[Smart chat] fix the band'), 'Smart chat');
eq('worker no tag', taskOfWorker('fix the band'), null);

eq('no worker record = nothing to check', isChecked({}, 'minds', null), true);
eq('worker done, no file', isChecked({ minds: 100 }, 'minds', null), false);
eq('file older than worker', isChecked({ minds: 100 }, 'minds', 50), false);
eq('file same instant is not enough', isChecked({ minds: 100 }, 'minds', 100), false);
eq('file newer', isChecked({ minds: 100 }, 'minds', 101), true);

const tasks = [
  { name: 'Minds', stage: 'ready' }, { name: 'Smart chat', stage: 'build' }, { name: 'PR one', stage: 'pr' },
  { name: 'Safe one', stage: 'safe' }, { name: 'Old', stage: 'merged' }, { name: 'Fresh', stage: 'test' },
];
const state = { minds: 100, 'smart-chat': 100, 'pr-one': 100, 'safe-one': 100, old: 100 };
const mt = (slug) => ({ 'safe-one': 200 }[slug] ?? null);
eq('unchecked picks checked-stage tasks only', uncheckedTasks(tasks, state, mt).map((t) => t.name), ['Minds', 'PR one', 'Old']);
eq('non-array tolerated', uncheckedTasks(null, state, mt), []);
eq('overlay unchecked', overlayVerify({ name: 'a', stage: 'pr', now: 'x' }, true), { name: 'a', stage: 'verify', now: VERIFY_LINE });
eq('overlay checked untouched', overlayVerify({ name: 'a', stage: 'pr', now: 'x' }, false), { name: 'a', stage: 'pr', now: 'x' });
eq('note empty', uncheckedNote([]), '');
eq('note lists titles', /Minds, PR one/.test(uncheckedNote([{ name: 'm', title: 'Minds' }, { name: 'PR one' }])), true);
eq('note tag', uncheckedNote([{ name: 'a' }]).startsWith('<unchecked>'), true);

// ── a worker's tag finds its existing card ──
const cards = [{ name: 'Smart chat', title: 'Finishing the builder chat' }, { name: 'Minds PR', title: 'Linking minds to TrueMemory' }, { name: 'Reference URL', title: 'Reference URL proof pass' }];
eq('words drop filler and punctuation', cardWords('The Smart-chat, PR!'), ['smart', 'chat']);
eq('exact', matchCard(cards, 'Smart chat')?.name, 'Smart chat');
eq('case + punctuation', matchCard(cards, 'smart  CHAT!')?.name, 'Smart chat');
eq('the is ignored', matchCard(cards, 'the Smart chat')?.name, 'Smart chat');
eq('plural', matchCard(cards, 'Smart chats')?.name, 'Smart chat');
eq('matches the title too', matchCard(cards, 'Finishing the builder chat')?.name, 'Smart chat');
eq('prefix at 70%+', sameCard('Reference URL proof', 'Reference URL proof pass'), true);
eq('too short a prefix is a different task', sameCard('Reference', 'Reference URL proof pass'), false);
eq('different task', matchCard(cards, 'Offer reveal'), null);
eq('reordered words ≥70%', sameCard('chat smart', 'Smart chat'), true);
eq('one shared word of three is not a match', sameCard('Smart chat fix now', 'Smart cards'), false);
eq('no cards', matchCard([], 'x'), null);

console.log(bad ? `FAILED (${bad})` : `checks: all ${n} cases ok`);
process.exit(bad ? 1 : 0);
