// Exercise the real HTTP server and worker hooks with a fake Claude SDK and an isolated hub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const ui = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const fakeSdk = `
import fs from 'node:fs';
import path from 'node:path';
export const tool = (...args) => args;
export const createSdkMcpServer = (server) => server;
const record = (file, value) => fs.appendFileSync(path.join(process.env.DATA_DIR, file), JSON.stringify(value) + '\\n');
const limit = "You've hit your limit";
export function query(args) {
  const { prompt } = args;
  if (typeof prompt === 'string' && prompt.startsWith('You are the last check')) {
    record('speak', prompt.slice(prompt.indexOf('THE ASSISTANT\\'S DRAFT'), prompt.indexOf('WHAT THE ASSISTANT ACTUALLY')));
    return (async function* () { yield { type: 'assistant', message: { content: [{ type: 'text', text: process.env.FAKE_SPEAK || '{"send": true, "unchecked": [], "text": ""}' }] } }; yield { type: 'result', subtype: 'success', result: '' }; })();
  }
  return realQuery(args);
}
async function* realQuery({ prompt, options }) {
  if (typeof prompt === 'string') {
    record('claude-worker', prompt);
    yield { type: 'result', is_error: true, result: limit };
    return;
  }
  yield { type: 'system', subtype: 'init', session_id: 'fake', model: options.model };
  for await (const message of prompt) {
    const text = message.message.content[0].text;
    record('chat', text);
    if (text.endsWith('start the worker')) {
      const input = JSON.parse(process.env.FAKE_WORKER);
      const id = 'tool-1';
      yield { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', id, input }] } };
      const hook = await options.hooks.PreToolUse[0].hooks[0]({ tool_name: 'Agent', tool_input: input, tool_use_id: id });
      const result = hook.hookSpecificOutput;
      if (result?.permissionDecision !== 'deny') {
        record('claude-worker', (result?.updatedInput || input).prompt);
        yield { type: 'system', subtype: 'task_started', task_id: 'claude-1', tool_use_id: id, task_type: 'local_agent' };
        yield { type: 'system', subtype: 'task_notification', task_id: 'claude-1', status: process.env.WORKER_LIMIT === '1' ? 'failed' : 'completed', summary: limit };
      }
    }
    // ghost workers: tasks that end without a closing notification must still leave the count
    if (text.endsWith('ghost start')) {
      yield { type: 'system', subtype: 'task_started', task_id: 'g-agent', task_type: 'local_agent', description: '[Example task] ghost worker' };
      yield { type: 'system', subtype: 'task_started', task_id: 'g-shell', task_type: 'local_bash', description: 'sleep 999' };
      yield { type: 'system', subtype: 'task_started', task_id: 'g-shell2', task_type: 'local_bash', description: 'tail -f log' };
    }
    if (text.endsWith('ghost list')) yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'g-agent', task_type: 'local_agent', description: '[Example task] ghost worker' }, { task_id: 'g-shell2', task_type: 'local_bash', description: 'tail -f log' }] };
    if (text.endsWith('ghost kill')) {
      yield { type: 'system', subtype: 'task_updated', task_id: 'g-shell2', patch: { status: 'killed' } };
      yield { type: 'system', subtype: 'task_updated', task_id: 'g-agent', patch: { status: 'completed' } };
      yield { type: 'system', subtype: 'task_notification', task_id: 'g-agent', status: 'completed', summary: 'ok' };
    }
    if (text.endsWith('hit the chat limit')) yield { type: 'result', is_error: true, result: limit };
    else {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'CLAUDE ANSWER' }] } };
      yield { type: 'result', subtype: 'success' };
    }
  }
}
`;

// A stand-in `codex` on PATH that only records being run — the server must never start it.
const fakeCodex = `#!/bin/sh
echo run >> "$DATA_DIR/codex"
`;

// legacy = old Codex settings left behind in the hub (a card's engine field, mind/engine.json): they must change nothing.
async function startServer(t, { legacy = false, limit = false, worker = null, approved = false, speak = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'una-server-'));
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const tasks = [{ name: 'Example task', stage: 'build', ...(legacy ? { engine: 'codex' } : {}), ...(approved ? { focus: true, plan: 'mind/plans/example.md', state: 'moving' } : {}) },
    { name: 'Two items', stage: 'build', items: [{ name: 'CMS-38 Big videos', stage: 'build', state: 'moving', now: 'Moving big videos' }, { name: 'CMS-41 Thumbnails', stage: 'ready', state: 'needs-you', now: 'Waiting for your test' }] }];
  write('hub/mind/main-tasks.json', JSON.stringify(tasks));
  if (legacy) write('hub/mind/engine.json', '{"una":"codex","default":"codex"}');
  write('hub/mind/workload.md', '# WORKLOAD MARKER');
  write('hub/mind/agreement.md', '# AGREEMENT MARKER');
  write('hub/cards/INDEX.md', '- github-and-prs.md — keywords: GitHub');
  write('hub/cards/github-and-prs.md', '# CARD MARKER');
  write('hub/mind/repos/example.md', '# REPO MARKER');
  write('data/.thread.json', JSON.stringify([{ kind: 'user', text: 'THREAD MARKER', t: Date.now() }]));
  write('mock-sdk.mjs', fakeSdk);
  write('preload.mjs', `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '@anthropic-ai/claude-agent-sdk') return { url: new URL('./mock-sdk.mjs', import.meta.url).href, shortCircuit: true };
      return next(specifier, context);
    } });
    globalThis.fetch = () => { throw new Error('External fetch disabled in this test'); };
  `);
  write('bin/codex', fakeCodex);
  write('bin/security', '#!/bin/sh\nexit 1\n');
  for (const name of ['codex', 'security']) fs.chmodSync(path.join(root, 'bin', name), 0o755);
  const brief = 'Read the example repository and GitHub PRs.\nDone means: a list of PRs.\nTime box: 5 min';
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', path.join(root, 'preload.mjs'), 'server.mjs'], {
    cwd: ui, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, PORT: String(port), HOME: root, HUB_DIR: path.join(root, 'hub'),
      DATA_DIR: path.join(root, 'data'),
      PATH: `${path.join(root, 'bin')}:${process.env.PATH}`, SAHAR_CLEANUP: 'off', NIGHT_CAFFEINATE: '0',
      WORKER_LIMIT: limit ? '1' : '0',
      ...(speak ? { FAKE_SPEAK: speak } : {}),
      FAKE_WORKER: JSON.stringify(worker || { description: '[Example task] check GitHub PRs', subagent_type: 'builder', prompt: brief }),
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    fs.rmSync(root, { recursive: true, force: true });
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const until = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await predicate();
      if (result) return result;
      await sleep(30);
    }
    assert.fail(`Server did not reach expected state.\n${log}`);
  };
  await until(async () => {
    try { return (await fetch(base + '/health')).ok; } catch { return false; }
  });
  const read = (file) => {
    if (!fs.existsSync(path.join(root, 'data', file))) return [];
    return fs.readFileSync(path.join(root, 'data', file), 'utf8').trim().split('\n').map(JSON.parse);
  };
  return {
    base, brief, read, until,
    thread: () => JSON.parse(fs.readFileSync(path.join(root, 'data/.thread.json'), 'utf8')),
    post: (route, body) => fetch(base + route, { method: 'POST', body: JSON.stringify(body) }),
  };
}

test('chat runs on Claude only, reports Claude limits and loads context just once', async (t) => {
  const s = await startServer(t, { legacy: true });
  const initial = 'first question about this task';
  await s.post('/message', { text: Array(6).fill(initial).join('\n\n') });
  await s.post('/message', { text: initial });
  await s.until(() => s.thread().some((e) => e.kind === 'tally'));
  await s.post('/message', { text: 'hit the chat limit' });
  await s.until(() => s.thread().some((e) => e.kind === 'tally' && /hit your limit/.test(e.text)));
  const [first, second] = s.read('chat');
  assert.equal(first.split(initial).length - 1, 1);
  assert.match(first, /WORKLOAD MARKER/);
  assert.match(first, /THREAD MARKER/);
  assert.match(first, /<open-work>/);
  assert.doesNotMatch(second, /<mind>|<thread-history>|<open-work>|<catch-up>|<handover>/);
  assert.equal(s.thread().filter((e) => e.text === initial).length, 1);
  assert.deepEqual(s.read('codex'), [], 'the server never starts another engine');
  assert.equal((await fetch(s.base + '/engine')).status, 404);
  assert.equal((await s.post('/engine', { engine: 'codex' })).status, 404);
  assert.equal((await s.post('/task-engine', { name: 'Example task', engine: 'codex' })).status, 404);
  assert.equal((await s.post('/model', { model: 'codex:gpt' })).status, 400);
  assert.equal(s.thread().filter((e) => e.kind === 'tally' && /hit your limit/.test(e.text)).length, 1, 'a Claude limit is one plain notice in the window');
  const html = await (await fetch(s.base)).text();
  assert.doesNotMatch(html, /codex|engineSwitch|engpick|data-engine/i);
});

test('workers always run on Claude, whatever a card or mind/engine.json says', async (t) => {
  for (const legacy of [false, true]) {
    const s = await startServer(t, { legacy });
    await s.post('/message', { text: 'start the worker' });
    const [prompt] = await s.until(() => s.read('claude-worker').length && s.read('claude-worker'));
    assert.ok(prompt.startsWith(s.brief));
    assert.match(prompt, /CARD MARKER/);
    assert.match(prompt, /REPO MARKER/);
    await s.until(() => s.thread().some((e) => e.kind === 'worker' && e.phase === 'done' && e.status === 'completed'));
    assert.deepEqual(s.read('codex'), []);
    const tasks = await (await fetch(s.base + '/tasks')).text().catch(() => '');
    assert.doesNotMatch(tasks, /"engines?"/);
  }
});

test('a worker that hits a usage limit is reported once and not relaunched anywhere', async (t) => {
  for (const legacy of [false, true]) {
    const s = await startServer(t, { legacy, limit: true });
    await s.post('/message', { text: 'start the worker' });
    const done = () => s.thread().filter((e) => e.kind === 'worker' && e.phase === 'done');
    await s.until(() => done().length === 1);
    await sleep(300);
    assert.deepEqual(done().map((e) => e.status), ['failed']);
    assert.equal(s.thread().filter((e) => e.kind === 'note' && /running again/.test(e.text)).length, 0);
    assert.equal(s.read('claude-worker').length, 1, 'no second launch');
    assert.deepEqual(s.read('codex'), []);
  }
});

test('worker count shows only what really runs: killed, stopped and vanished tasks drop off at once', async (t) => {
  const s = await startServer(t);
  // workers = real workers (Agent tasks) only; tasks = everything live, background shells included
  const count = async () => { const h = await (await fetch(s.base + '/health')).json(); return `${h.workers}/${h.tasks}`; };
  await s.post('/message', { text: 'ghost start' });
  await s.until(async () => (await count()) === '1/3');
  await s.post('/message', { text: 'ghost list' });
  await s.until(async () => (await count()) === '1/2'); // g-shell vanished from the live list without a notification
  await s.post('/message', { text: 'ghost kill' });
  await s.until(async () => (await count()) === '0/0');
  // the worker that ended early still gets its one "done" line in the thread
  await s.until(() => s.thread().some((e) => e.kind === 'worker' && e.phase === 'done' && e.task === '[Example task] ghost worker'));
});

test('the window\'s "N workers running" counts workers only, never their shell commands', async (t) => {
  const s = await startServer(t);
  await s.post('/message', { text: 'ghost start' }); // 1 worker + 2 shell commands
  await s.until(async () => (await (await fetch(s.base + '/health')).json()).tasks === 3);
  // what a freshly (re)loaded window is told
  const ctl = new AbortController();
  const res = await fetch(s.base + '/events', { signal: ctl.signal });
  const reader = res.body.getReader();
  let buf = '';
  while (!buf.includes('\n\n')) buf += new TextDecoder().decode((await reader.read()).value);
  ctl.abort();
  const hello = JSON.parse(buf.slice(buf.indexOf('data: ') + 6, buf.indexOf('\n\n')));
  assert.equal(hello.type, 'hello');
  assert.equal(hello.workers, 1, 'hello: one worker, its two shell commands are not workers');
});

test('cards carry their sub-items; a card without items has none', async (t) => {
  const s = await startServer(t);
  const tasks = await (await fetch(s.base + '/tasks')).json();
  assert.deepEqual(tasks.find((x) => x.name === 'Example task').items, []);
  assert.deepEqual(tasks.find((x) => x.name === 'Two items').items.map((i) => [i.name, i.stage, i.state]), [['CMS-38 Big videos', 'build', 'moving'], ['CMS-41 Thumbnails', 'ready', 'needs-you']]);
  // drawn as a lettered list (A., B., …) with the main tasks' own title + status classes, never as dark boxes
  const html = await (await fetch(s.base)).text();
  assert.match(html, /<span class="n">\$\{L\}\.<\/span><div><div class="tn">/);
  assert.match(html, /<div class="tl"><span class="tx">\$\{esc\(STAGE_LABEL\[it\.stage\]/);
  assert.doesNotMatch(html, /\.titem\b|#34312d/);
});

// 21 Dec 2026: the person's decisions enforced through the REAL server, not only as rules.
test('a question no longer holds work (23 Dec: the hold made her ask instead of decide)', async (t) => {
  const worker = { description: '[Example task] create rollback branch at pre-407 main', subagent_type: 'builder', prompt: 'git branch rollback/pre-407 and push it.\nDone means: branch on GitHub.\nTime box: 5 min' };
  const s = await startServer(t, { worker });
  await s.post('/message', { text: 'can you tell me which branch to revert to and start the worker' });
  await s.until(() => s.read('claude-worker').length === 1);
});
test('a worker tag that names no card is refused, and no junk card appears', async (t) => {
  const brief = 'Look at it.\nDone means: x.\nTime box: 5 min';
  const s = await startServer(t, { worker: { description: '[Hosted-on label in BlinkWebinars] put UI on her stack', subagent_type: 'reader', prompt: brief } });
  await s.post('/message', { text: 'go ahead and start the worker' });
  await s.until(() => s.thread().some((e) => e.kind === 'tally'));
  await sleep(200);
  assert.deepEqual(s.read('claude-worker'), []);
  const tasks = await (await fetch(s.base + '/tasks')).json();
  assert.ok(!tasks.some((c) => /Hosted-on/.test(c.name)), 'no card was made from the tag');
});
test('UI work by a builder without an expert design is refused; with "Design decided:" it runs', async (t) => {
  const s = await startServer(t, { worker: { description: '[Example task] table spacing + row icons', subagent_type: 'builder', prompt: 'even spacing on the table.\nDone means: x.\nTime box: 5 min' } });
  await s.post('/message', { text: 'go ahead and start the worker' });
  await s.until(() => s.thread().some((e) => e.kind === 'tally'));
  await sleep(200);
  assert.deepEqual(s.read('claude-worker'), []);
  const s2 = await startServer(t, { worker: { description: '[Example task] table spacing + row icons', subagent_type: 'builder', prompt: 'Design decided: 120px columns.\nDone means: x.\nTime box: 5 min' } });
  await s2.post('/message', { text: 'go ahead and start the worker' });
  await s2.until(() => s2.read('claude-worker').length === 1);
});

// 22 Dec: approved work keeps going after a question; a worker's helpers must run in the foreground.
test('a question does not hold work under an approved plan', async (t) => {
  const s = await startServer(t, { approved: true, worker: { description: '[Example task] push the branch and open the PR', subagent_type: 'builder', prompt: 'push and open a draft PR.\nDone means: PR up.\nTime box: 5 min' } });
  await s.post('/message', { text: 'where are we? can you start the worker' });
  await s.until(() => s.read('claude-worker').length === 1);
});

// 23 Dec: check before speaking. Nothing reaches the person unchecked or as noise; their question always gets an answer.
test('a reply with unchecked facts is sent back to her hidden, then only the checked version is shown', async (t) => {
  const s = await startServer(t, { speak: '{"send": true, "unchecked": ["the plan says it is her call"], "text": "CHECKED ANSWER"}' });
  await s.post('/message', { text: 'where are we on the kit' });
  await s.until(() => s.read('chat').some((c) => /<verify>/.test(c)));
  assert.ok(!s.thread().some((e) => e.kind === 'tally' && /the plan says/.test(e.text)), 'the unchecked draft never reached the window');
  await s.until(() => s.thread().some((e) => e.kind === 'tally' && e.text === 'CHECKED ANSWER'));
  assert.equal(s.thread().filter((e) => e.kind === 'tally').length, 1, 'one message, no correction');
});
test('the person always gets an answer, even when the check calls it noise', async (t) => {
  const s = await startServer(t, { speak: '{"send": false, "unchecked": [], "text": ""}' });
  await s.post('/message', { text: 'where are we on the kit' });
  await s.until(() => s.thread().some((e) => e.kind === 'tally'));
});
