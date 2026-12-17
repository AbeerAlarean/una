// The worker count shows only what is really running: unit tests for workers.mjs and card items (items.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { workerStarted, workerFinished, workerUpdated, liveTasksChanged, conversationEnded, rememberEnded, runningWorkers } from './workers.mjs';
import { cleanItems } from './items.mjs';

const agent = (id, extra = {}) => ({ task_id: id, task_type: 'local_agent', description: `[Card] ${id}`, ...extra });
const shell = (id, extra = {}) => ({ task_id: id, task_type: 'local_bash', description: `run ${id}`, ...extra });
const meta = (id) => ({ agent: 'builder', model: 'Sonnet', task: `[Card] ${id}` });

test('start + closing notification: counted, then gone', () => {
  const map = new Map();
  workerStarted(map, agent('a'), meta('a'), 1);
  workerStarted(map, shell('s'), { agent: 'worker', task: 'run s' }, 1);
  assert.equal(map.size, 2);
  assert.equal(map.get('a').shown, true);
  assert.equal(map.get('s').shown, false, 'a background shell counts but is not shown as a worker');
  assert.equal(workerFinished(map, { task_id: 'a' }).task, '[Card] a');
  assert.equal(map.size, 1);
});

test('ambient tasks never count', () => {
  const map = new Map();
  assert.equal(workerStarted(map, agent('x', { ambient: true }), meta('x')), null);
  liveTasksChanged(map, [{ ...shell('w'), ambient: true }]);
  assert.equal(map.size, 0);
});

test('killed / stopped / failed via task_updated drops at once; running/paused does not', () => {
  for (const status of ['killed', 'stopped', 'failed', 'completed']) {
    const map = new Map();
    workerStarted(map, shell('s'), {}, 1);
    const r = workerUpdated(map, { task_id: 's', patch: { status } });
    assert.equal(map.size, 0, status);
    assert.equal(r.changed, true);
    assert.equal(r.removed.status, status);
  }
  const map = new Map();
  workerStarted(map, agent('a'), meta('a'), 1);
  assert.equal(workerUpdated(map, { task_id: 'a', patch: { status: 'running' } }).changed, false);
  assert.equal(workerUpdated(map, { task_id: 'a', patch: { status: 'paused' } }).changed, false);
  assert.equal(map.size, 1);
  assert.equal(workerUpdated(map, { task_id: 'nope', patch: { status: 'killed' } }).changed, false);
});

test('live list replaces the set: a task missing from it has ended (no notification needed)', () => {
  const map = new Map();
  workerStarted(map, agent('a'), meta('a'), 1);
  workerStarted(map, shell('s'), {}, 1);
  workerStarted(map, shell('dead'), {}, 1);
  const r = liveTasksChanged(map, [agent('a'), shell('s')], 1);
  assert.deepEqual([...map.keys()].sort(), ['a', 's']);
  assert.deepEqual(r.removed.map(([id]) => id), ['dead']);
  assert.equal(r.changed, true);
  assert.equal(map.get('a').task, '[Card] a', 'known entries keep their meta');
  assert.equal(liveTasksChanged(map, [])?.removed.length, 2);
  assert.equal(map.size, 0);
});

test('live list adds a live task whose start we missed; the later start fills in its meta', () => {
  const map = new Map();
  liveTasksChanged(map, [agent('a'), shell('s')], 2);
  assert.equal(map.size, 2);
  assert.equal(map.get('a').shown, true);
  assert.equal(map.get('s').shown, false);
  workerStarted(map, agent('a'), meta('a'), 2);
  assert.equal(map.get('a').model, 'Sonnet');
  assert.equal(map.size, 2);
});

test('a foreground task is not dropped by the background list until it is moved to the background', () => {
  const map = new Map();
  workerStarted(map, agent('fg', { is_backgrounded: false }), meta('fg'), 1);
  liveTasksChanged(map, [], 1);
  assert.equal(map.size, 1, 'foreground worker still running');
  workerUpdated(map, { task_id: 'fg', patch: { is_backgrounded: true } });
  liveTasksChanged(map, [], 1);
  assert.equal(map.size, 0);
});

test('when a conversation process ends, only its own tasks go', () => {
  const map = new Map();
  workerStarted(map, agent('old'), meta('old'), 1);
  workerStarted(map, shell('olds'), {}, 1);
  workerStarted(map, agent('new'), meta('new'), 2);
  assert.equal(conversationEnded(map, 1), 2);
  assert.deepEqual([...map.keys()], ['new']);
});

test('entries removed early are remembered (capped) so the late notification still finds them', () => {
  const ended = new Map();
  for (let i = 0; i < 5; i++) rememberEnded(ended, `t${i}`, { task: `t${i}` }, 3);
  assert.deepEqual([...ended.keys()], ['t2', 't3', 't4']);
});

test('card items: kept, cleaned, capped; bad ones dropped', () => {
  assert.deepEqual(cleanItems(undefined), []);
  assert.deepEqual(cleanItems('x'), []);
  const got = cleanItems([
    { name: 'CMS-38 Big videos', stage: 'build', state: 'moving', now: 'Moving the big videos to the new player now' },
    { name: 'CMS-41 Thumbnails', stage: 'nonsense', state: 'odd', now: '' },
    { name: '' }, null, 'plain string',
  ]);
  assert.deepEqual(got, [
    { name: 'CMS-38 Big videos', stage: 'build', state: 'moving', now: 'Moving the big videos to the new player' },
    { name: 'CMS-41 Thumbnails', stage: 'build', state: 'waiting', now: '' },
  ]);
  assert.equal(cleanItems(Array.from({ length: 9 }, (_, i) => ({ name: `i${i}` }))).length, 6);
});

test('runningWorkers counts real workers (Agent tasks) only, not shells', () => {
  const map = new Map();
  workerStarted(map, agent('a'), meta('a'), 1);
  workerStarted(map, shell('s1'), {}, 1);
  workerStarted(map, shell('s2', { is_backgrounded: false, owned_by_subagent: true }), {}, 1);
  liveTasksChanged(map, [agent('a'), shell('s1'), shell('s3')], 1); // a shell only the live list knew about
  assert.equal(map.size, 4);
  assert.equal(runningWorkers(map), 1);
  workerFinished(map, { task_id: 'a' });
  assert.equal(runningWorkers(map), 0);
});
