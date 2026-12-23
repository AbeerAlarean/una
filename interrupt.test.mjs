// A message sent while una answers, or a Stop, must never kill her background workers (18 Dec 2026: an SDK
// interrupt of her turn killed every running worker, five times in one day). Real HTTP server, fake Claude SDK.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { steerNote, diedOnInterrupt, cwdSlug } from './continuity.mjs';
import { openWorkBlock } from './una-engine.mjs';

const ui = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// The fake SDK: a "slow" turn says PART ONE, then waits for a release file (or an interrupt) before PART TWO.
// interrupt() behaves like the real CLI without the spare declaration: it kills the running worker, whose
// output file then ends with the interrupted marker.
const fakeSdk = `
import fs from 'node:fs';
import path from 'node:path';
export const tool = (...args) => args;
export const createSdkMcpServer = (server) => server;
const D = process.env.DATA_DIR;
const record = (file, value) => fs.appendFileSync(path.join(D, file), JSON.stringify(value) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function query({ prompt, options }) {
  if (typeof prompt === 'string' && prompt.startsWith('You are the last check')) {
    record('speak', prompt.slice(prompt.indexOf('THE ASSISTANT\\'S DRAFT'), prompt.indexOf('WHAT THE ASSISTANT ACTUALLY')));
    return (async function* () { yield { type: 'assistant', message: { content: [{ type: 'text', text: process.env.FAKE_SPEAK || '{"send": true, "unchecked": [], "text": ""}' }] } }; yield { type: 'result', subtype: 'success', result: '' }; })();
  }
  record('options', { perTaskStopAffordance: options.perTaskStopAffordance === true });
  let interrupted = false;
  async function* run() {
    yield { type: 'system', subtype: 'init', session_id: 'fake', model: options.model };
    for await (const message of prompt) {
      const text = message.message.content[0].text;
      record('chat', text);
      const slow = text.endsWith('slow with worker') || text.endsWith('slow alone') || text.endsWith('slow hidden worker');
      if (slow) {
        const worker = !text.endsWith('slow alone');
        if (worker) {
          yield { type: 'system', subtype: 'task_started', task_id: 'w1', task_type: 'local_agent', description: '[Example task] build the thing' };
          // the map loses the worker (out of sync): the server believes nothing runs
          if (text.endsWith('slow hidden worker')) yield { type: 'system', subtype: 'background_tasks_changed', tasks: [] };
        }
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'PART ONE' }] } };
        while (!interrupted && !fs.existsSync(path.join(D, 'release'))) await sleep(20);
        if (interrupted) {
          if (worker) {
            const dir = path.join(process.env.UNA_TASKS_TMP, 'claude-' + process.getuid(), process.env.SLUG, 'fake', 'tasks');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'w1.output'), JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) + '\\n');
            yield { type: 'system', subtype: 'task_notification', task_id: 'w1', status: 'stopped', output_file: path.join(dir, 'w1.output'), summary: 'stopped' };
          }
          yield { type: 'result', subtype: 'error_during_execution', is_error: true };
          continue;
        }
        fs.rmSync(path.join(D, 'release'), { force: true });
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'PART TWO' }] } };
        yield { type: 'result', subtype: 'success' };
        continue;
      }
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'ANSWER ' + text.split('\\n').at(-1) }] } };
      yield { type: 'result', subtype: 'success' };
    }
  }
  const it = run();
  return {
    [Symbol.asyncIterator]() { return it; },
    next: (v) => it.next(v),
    async interrupt() { record('interrupt', 1); interrupted = true; },
    async setModel() {},
    close() {},
  };
}
`;

async function startServer(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'una-intr-'));
  const write = (file, text) => { const f = path.join(root, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  write('hub/mind/main-tasks.json', JSON.stringify([{ name: 'Example task', stage: 'build' }]));
  write('hub/mind/workload.md', '# WORKLOAD');
  write('hub/cards/INDEX.md', '');
  write('data/.thread.json', '[]');
  write('mock-sdk.mjs', fakeSdk);
  write('preload.mjs', `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '@anthropic-ai/claude-agent-sdk') return { url: new URL('./mock-sdk.mjs', import.meta.url).href, shortCircuit: true };
      return next(specifier, context);
    } });
    globalThis.fetch = () => { throw new Error('External fetch disabled in this test'); };
  `);
  write('bin/security', '#!/bin/sh\nexit 1\n');
  fs.chmodSync(path.join(root, 'bin', 'security'), 0o755);
  const hub = path.join(root, 'hub');
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', path.join(root, 'preload.mjs'), 'server.mjs'], {
    cwd: ui, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(port), HOME: root, HUB_DIR: hub, DATA_DIR: path.join(root, 'data'),
      PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, SAHAR_CLEANUP: 'off', NIGHT_CAFFEINATE: '0',
      UNA_TASKS_TMP: path.join(root, 'tmp'), SLUG: cwdSlug(hub),
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill(); await exited; fs.rmSync(root, { recursive: true, force: true }); });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const until = async (pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const r = await pred(); if (r) return r; await sleep(25); }
    assert.fail(`Server did not reach expected state.\n${log}`);
  };
  await until(async () => { try { return (await fetch(base + '/health')).ok; } catch { return false; } });
  const read = (file) => {
    const f = path.join(root, 'data', file);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse) : [];
  };
  const thread = () => JSON.parse(fs.readFileSync(path.join(root, 'data/.thread.json'), 'utf8'));
  const said = () => thread().filter((e) => e.kind === 'tally').map((e) => e.text);
  const health = async () => (await fetch(base + '/health')).json();
  return {
    read, until, said, health, thread,
    release: () => fs.writeFileSync(path.join(root, 'data', 'release'), ''),
    post: (route, body = {}) => fetch(base + route, { method: 'POST', body: JSON.stringify(body) }),
  };
}

test('the conversation declares the per-task stop control, so an interrupt would spare workers', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'hello' });
  await s.until(() => s.said().length);
  assert.deepEqual(s.read('options').map((o) => o.perTaskStopAffordance), [true]);
});

test('a message sent while she answers never interrupts: it is queued and answered right after', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'slow with worker' });
  await s.until(async () => (await s.health()).workers === 1);
  assert.deepEqual(s.said(), [], 'a reply is held until its turn ends, then checked (23 Dec)');
  await s.post('/message', { text: 'and also this' });
  await sleep(200);
  assert.deepEqual(s.read('interrupt'), [], 'no SDK interrupt for a message');
  assert.equal(s.read('chat').length, 1, 'the new message waits for the current turn');
  assert.equal((await s.health()).workers, 1, 'the worker is still running');
  s.release();
  await s.until(() => s.said().some((x) => x.startsWith('ANSWER')));
  assert.deepEqual(s.said(), ['PART ONE\nPART TWO', 'ANSWER and also this'], 'the first reply arrives whole, then the new message is answered');
  const chat = s.read('chat');
  assert.equal(chat.length, 2);
  assert.doesNotMatch(chat[1], /<interrupted>/, 'nothing was cut, so no interrupted note');
  assert.deepEqual(s.read('interrupt'), []);
});

test('Stop while a worker runs: no interrupt, the rest of the reply is hidden, the next message says so', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'slow with worker' });
  await s.until(async () => (await s.health()).workers === 1);
  const r = await (await s.post('/stop')).json();
  assert.equal(r.workers, 1);
  assert.equal((await s.health()).busy, false, 'the window shows her idle at once');
  s.release();
  await sleep(300);
  assert.deepEqual(s.read('interrupt'), [], 'no SDK interrupt while a worker runs');
  assert.deepEqual(s.said(), [], 'nothing of a stopped reply reaches the window (it was still held)');
  assert.equal((await s.health()).workers, 1, 'the worker kept running');
  await s.post('/message', { text: 'next one' });
  await s.until(() => s.said().some((x) => x.startsWith('ANSWER')));
  const last = s.read('chat').at(-1);
  assert.match(last, /<interrupted>The person pressed Stop on your reply to "slow with worker"/);
  assert.match(last, /nothing was cut/);
  assert.equal(s.said().at(-1), 'ANSWER next one', 'her answer to the next message is shown again');
});

test('Stop with nothing running still cuts the reply (the old behaviour, safe without workers)', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'slow alone' });
  await s.until(() => s.read('chat').length === 1);
  await sleep(150);
  await s.post('/stop');
  await s.until(() => s.read('interrupt').length === 1);
  await s.post('/message', { text: 'after stop' });
  await s.until(() => s.said().some((x) => x.startsWith('ANSWER')));
  assert.match(s.read('chat').at(-1), /<interrupted>The person stopped your reply to "slow alone"/);
  assert.ok(!s.said().includes('PART TWO'));
});

test('safety net: a worker killed by an interrupt anyway is reported in the next <open-work> as DIED', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'slow hidden worker' }); // the server's map lost the worker, so it believes nothing runs
  await s.until(() => s.read('chat').length === 1);
  await sleep(150);
  await s.post('/stop');
  await s.until(() => s.read('interrupt').length === 1);
  await sleep(300);
  await s.post('/message', { text: 'what now' });
  await s.until(() => s.said().some((x) => x.startsWith('ANSWER')));
  const last = s.read('chat').at(-1);
  assert.match(last, /<open-work>/);
  assert.match(last, /Workers that DIED \(1\):\n- \[Example task\] build the thing — .* — DIED at \d\d:\d\d \(interrupted\) — relaunch from its git state/);
  await s.post('/message', { text: 'and then' });
  await s.until(() => s.said().filter((x) => x.startsWith('ANSWER')).length === 2);
  assert.doesNotMatch(s.read('chat').at(-1), /<open-work>/, 'reported once, not on every message');
});

test('diedOnInterrupt: only workers whose output ends with the interrupted marker', () => {
  const tails = { a: '{"text":"[Request interrupted by user]"}', b: 'all done', c: '[Request interrupted by user for tool use]' };
  const d = diedOnInterrupt([['a', { task: 'A', model: 'Sonnet', shown: true }], ['b', { task: 'B' }], ['c', { task: 'C', shown: false }], ['x', { task: 'X' }]], (id) => tails[id], 1000);
  assert.deepEqual(d, [{ id: 'a', task: 'A', model: 'Sonnet', started: 0, diedAt: 1000 }]);
  assert.deepEqual(diedOnInterrupt([['a', {}]], () => { throw new Error('gone'); }), []);
  assert.equal(cwdSlug('/Users/a/Documents/10x'), '-Users-a-Documents-10x');
});

test('openWorkBlock lists died workers only when there are any; steer note for a muted Stop', () => {
  const at = Date.UTC(2026, 11, 18, 4, 9);
  const b = openWorkBlock({ died: [{ tag: 'T', task: '[T] build', model: 'Sonnet', diedAt: at }], tz: 'UTC', now: at });
  assert.match(b, /Workers that DIED \(1\):\n- \[T\] build — Sonnet — DIED at 04:09 \(interrupted\) — relaunch from its git state\nCards in/);
  assert.doesNotMatch(openWorkBlock({}), /DIED/);
  const n = steerNote({ how: 'muted', answering: 'q', said: 'x' });
  assert.match(n, /^<interrupted>The person pressed Stop on your reply to "q" \(you had already said: "x"\)/);
  assert.match(n, /Workers you launched are still running\.<\/interrupted>\n$/);
});
