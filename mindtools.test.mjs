import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMindTools, createMindHandlers } from './mindtools.mjs';
import { saveKnowledge, sha256 } from './seed.mjs';
import { login, MIND_ID, BRAIN_NAME } from './tm.mjs';

test('mind tools consult and write to the mind, and save knowledge in its brain', async (t) => {
  const hub = fs.mkdtempSync(path.join(os.tmpdir(), 'una-mind-test-'));
  t.after(() => fs.rmSync(hub, { recursive: true, force: true }));
  fs.mkdirSync(path.join(hub, 'mind'));
  const syncFile = path.join(hub, 'mind/tm-sync.json');
  const markdown = '# Lesson\nKeep the reason with the decision.';
  fs.writeFileSync(syncFile, JSON.stringify({ 'lesson.md': { packId: 'legacy', sha256: sha256(markdown) } }));

  const calls = [];
  const mind = `/minds/${MIND_ID}`;
  let attached = false;
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const route = new URL(url).pathname;
    calls.push({ route, method, body: typeof body === 'string' ? JSON.parse(body) : body });
    const response = (data) => Response.json(data);
    switch (`${method} ${route}`) {
      case 'POST /auth/login':
        return response({ id_token: 'fake', refresh_token: 'fake', expires_in: 3600, user: { id: 'user-1' } });
      case `POST ${mind}/consult`:
        return response({ memories: [{ fact: 'A fact from the mind.' }] });
      case `POST ${mind}/memories`:
        return response({ status: 'processing', job_id: 'queued' });
      case `GET ${mind}/brains`:
        return response(attached ? [{ id: 'brain', name: BRAIN_NAME }] : []);
      case 'GET /brains':
        return response({ brains: [{ id: 'legacy-brain', name: 'An older brain', user_id: 'user-1' }] });
      case 'POST /brains':
        return response({ id: 'brain' });
      case `PUT ${mind}/brains/brain`:
        attached = true;
        return new Response(null, { status: 204 });
      case 'POST /knowledge-packs':
        assert.equal(await body.get('file').text(), markdown);
        return response({ id: `pack-${++uploads}`, status: 'ready' });
      case 'POST /brains/brain/knowledge-packs':
        return response({});
      default:
        assert.fail(`Unexpected request ${method} ${route}`);
    }
  });
  await login('test@example.com', 'fake');
  const glossary = { projects: { Webinar: { features: { Tracking: { aliases: [], parent: null } } } } };
  const handlers = createMindHandlers({ loadGlossary: () => glossary, saveKnowledge: (name, md) => saveKnowledge(name, md, { hub }) });
  const tools = Object.fromEntries(buildMindTools(handlers).map((tool) => [tool.name, tool.handler]));
  const ask = await tools.ask_mind({ query: 'What happened?', project: 'Webinar', feature: 'Tracking' });
  assert.match(ask.content[0].text, /A fact from the mind/);
  assert.deepEqual(calls.find((c) => c.route.endsWith('/consult')).body, { query: 'Webinar · Tracking: What happened?' });
  const withoutReason = await tools.remember({ project: 'Webinar', feature: 'Tracking', what: 'Forms report the lead before sign-in.' });
  assert.equal(withoutReason.isError, true);
  assert.equal(calls.some((c) => c.route.endsWith('/memories')), false);
  const remember = await tools.remember({
    project: 'Webinar', feature: 'Tracking', what: 'Forms report the lead before sign-in.', why: 'the dashboard needs earlier counts.', when: '2026-11-23',
  });
  assert.equal(remember.isError, undefined);
  assert.deepEqual(calls.find((c) => c.route.endsWith('/memories')).body, {
    data: 'Webinar › Tracking: Forms report the lead before sign-in because the dashboard needs earlier counts (November 2026).',
    type: 'text',
  });

  for (const filename of ['lesson.md', 'another.md', 'lesson.md']) {
    const result = await tools.save_knowledge({ filename, markdown });
    assert.equal(result.isError, undefined);
  }
  assert.deepEqual(calls.filter((c) => c.method === 'POST' && c.route === '/brains').map((c) => c.body.name), [BRAIN_NAME]);
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 1);
  assert.equal(uploads, 2);
  assert.equal(calls.some((c) => c.method === 'DELETE'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(syncFile, 'utf8'))['lesson.md'].mindId, MIND_ID);
});
