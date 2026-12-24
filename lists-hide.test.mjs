// On hold / Waiting on others can be hidden from their header; the choice is remembered; Ongoing always shows.
// Runs the page's own renderNote() and list helpers from public/index.html with a stub DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const html = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', 'index.html'), 'utf8');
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

function run(stored, tasks) {
  const store = new Map(stored === undefined ? [] : [['sahar.listsShut', stored]]);
  const ctx = {
    nbEl: { innerHTML: '' },
    noteCol: { classList: { contains: () => false } },
    document: { getElementById: () => ({ textContent: '' }) },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    lastAllTasks: tasks, lastDone: [],
  };
  vm.createContext(ctx);
  const extra = [...html.matchAll(/^function (note\w+)\(/gm)].map((m) => fnSource(m[1])).join('\n');
  vm.runInContext([constLine('STAGE_LABEL'), constLine('LISTS'), fnSource('listOf'), fnSource('groupTasks'), fnSource('nowOf'), fnSource('esc'), fnSource('nbDate'), fnSource('nbStatus'), extra, fnSource('listCols'), fnSource('listHead'), fnSource('renderNote'), 'renderNote();'].join('\n'), ctx);
  return ctx;
}
const tasks = [
  { name: 'a', title: 'Alpha task', stage: 'build', state: 'moving', focus: true },
  { name: 'b', title: 'Beta task', stage: 'plan', state: 'needs-you' },
  { name: 'c', title: 'Gamma task', stage: 'plan', state: 'waiting' },
];

test('nothing stored: every list shows, hold and waiting headers are expanded buttons', () => {
  const ctx = run(undefined, tasks);
  const out = ctx.nbEl.innerHTML;
  assert.equal((out.match(/class="later shut"/g) || []).length, 0);
  assert.match(out, /class="lbl ltog" data-list="hold" aria-expanded="true"/);
  assert.match(out, /class="lbl ltog" data-list="waiting" aria-expanded="true"/);
  assert.doesNotMatch(out, /data-list="ongoing"/, 'Ongoing has no hide toggle');
});

test('hidden lists keep their header and count, and are marked shut', () => {
  const ctx = run('["hold","waiting"]', tasks);
  const out = ctx.nbEl.innerHTML;
  assert.equal((out.match(/class="later shut"/g) || []).length, 2);
  assert.match(out, /data-list="hold" aria-expanded="false"[^>]*>On hold <span class="c">1<\/span>/);
  assert.match(out, /data-list="waiting" aria-expanded="false"[^>]*>Waiting on others <span class="c">1<\/span>/);
  assert.match(out, /Alpha task/, 'Ongoing still shows its tasks');
});

test('stored junk or "ongoing" never hides Ongoing', () => {
  assert.deepEqual([...run('["ongoing","x"]', tasks).noteShutLists()], []);
  assert.deepEqual([...run('not json', tasks).noteShutLists()], []);
});

test('a hidden list gives its column back to the others; header is a labelled button', () => {
  const ctx = run('["hold"]', tasks);
  assert.equal(ctx.listCols(ctx.noteShutLists()), 'minmax(0,1fr) auto minmax(0,1fr)');
  assert.equal(ctx.listHead('ongoing', 'Ongoing', 2, false), 'Ongoing<span class="c">2</span>');
  assert.match(ctx.listHead('hold', 'On hold', 3, true), /^<button type="button" class="ltog" data-list="hold" aria-expanded="false" aria-label="On hold, 3: show list">/);
});
