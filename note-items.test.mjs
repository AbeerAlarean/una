// The Today note (the window's "note" view) must show a card's sub-items too, not only the cards view.
// Runs the page's own renderNote() from public/index.html with a stub DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', 'index.html'), 'utf8');

/** The source of `function name(...) { ... }` in the page script (brace-matched). */
function fnSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `index.html has function ${name}`);
  let depth = 0;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}
const constLine = (name) => html.split('\n').find((l) => l.startsWith(`const ${name} =`));

function renderNoteWith(tasks) {
  const ctx = {
    nbEl: { innerHTML: '' },
    noteCol: { classList: { contains: () => false } },
    document: { getElementById: () => ({ textContent: '' }) },
    lastAllTasks: tasks, lastDone: [],
  };
  vm.createContext(ctx);
  // any note* helper the page defines (e.g. a sub-item list builder) comes along
  const extra = [...html.matchAll(/^function (note\w+)\(/gm)].map((m) => fnSource(m[1])).join('\n');
  vm.runInContext([constLine('STAGE_LABEL'), constLine('LISTS'), fnSource('listOf'), fnSource('groupTasks'), fnSource('nowOf'), fnSource('esc'), fnSource('nbDate'), fnSource('nbStatus'), extra, fnSource('renderNote'), 'renderNote();'].join('\n'), ctx);
  return ctx.nbEl.innerHTML;
}

const card = (extra) => ({ name: 'Storyblok replacement', title: 'Storyblok retirement', stage: 'plan', state: 'moving', now: 'Next: plan the move', focus: true, ...extra });

test('the Today note lists a card\'s sub-items as A., B. under it, each with its own status', () => {
  const out = renderNoteWith([card({ items: [
    { name: 'CMS-44 PageBuilder files move', stage: 'plan', state: 'waiting', now: 'Plan together after #349' },
    { name: 'CMS-45 Thumbnails', stage: 'ready', state: 'needs-you', now: 'Waiting for your test' },
  ] })]);
  assert.match(out, /Storyblok retirement/);
  assert.match(out, /A\.<\/span><span class="body"><span class="t">CMS-44 PageBuilder files move<\/span>/);
  assert.match(out, /B\.<\/span><span class="body"><span class="t">CMS-45 Thumbnails<\/span>/);
  assert.match(out, /Plan together after #349/);
  assert.match(out, /your call/, 'a needs-you sub-item shows the same "your call" mark as a main task');
  assert.ok(out.indexOf('Storyblok retirement') < out.indexOf('CMS-44'), 'sub-items sit under their card');
});

test('the Today note: a card without items renders exactly one row, no sub-list', () => {
  const out = renderNoteWith([card({ items: [] })]);
  assert.doesNotMatch(out, /nb-sub/);
  assert.equal((out.match(/class="it"/g) || []).length, 1);
});

test('sub-items escape their text', () => {
  const out = renderNoteWith([card({ items: [{ name: '<b>x</b>', stage: 'build', state: 'moving', now: '' }] })]);
  assert.match(out, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('the Today note: three lists in order — Ongoing, On hold, Waiting on others — each with its count', () => {
  const out = renderNoteWith([
    card({ name: 'w', title: 'Waits on Don', state: 'waiting', focus: false }),
    card({ name: 'h', title: 'Parked for later', state: 'needs-you', focus: false }),
    card({ name: 'o', title: 'Being built', state: 'moving', focus: true }),
    card({ name: 'h2', title: 'Also parked', state: 'needs-you', focus: false }),
  ]);
  const at = (s) => out.indexOf(s);
  assert.ok(at('Ongoing') >= 0 && at('Ongoing') < at('Being built'));
  assert.ok(at('Being built') < at('On hold') && at('On hold') < at('Parked for later') && at('Parked for later') < at('Also parked'));
  assert.ok(at('Also parked') < at('Waiting on others') && at('Waiting on others') < at('Waits on Don'));
  assert.match(out, /On hold <span class="c">2<\/span>/);
  assert.match(out, /Waiting on others <span class="c">1<\/span>/);
});

test('the Today note shows the card line and never the "not checked yet" placeholder', () => {
  const out = renderNoteWith([card({ line: 'Draft PR up, conflicts fixed', now: 'Not checked yet \u2014 una is checking the result', stage: 'verify' })]);
  assert.match(out, /Draft PR up, conflicts fixed/);
  assert.doesNotMatch(out, /not checked yet|una is checking/i);
});
