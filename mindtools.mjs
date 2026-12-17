// Una's brain as tools on her main thread: an in-process SDK MCP server named "mind".
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import * as tm from './tm.mjs';
import { saveKnowledge } from './seed.mjs';
import { loadGlossary, saveGlossary, shapeMemory, queryWithScope, ShapeError } from './memshape.mjs';

export const MIND_TOOLS = ['mcp__mind__ask_mind', 'mcp__mind__remember', 'mcp__mind__save_knowledge'];

const NOT_CONNECTED = 'TrueMemory not connected — ask the person to Connect TrueMemory (the pill at the top of the window). Meanwhile use the local notes in mind/.';

/** consult() result → compact text: ≤12 facts, ≤6 excerpts of ≤1500 chars. */
export function formatConsult(c, { maxFacts = 12, maxExcerpts = 6, maxChars = 1500 } = {}) {
  const fact = (m) => (typeof m === 'string' ? m : m?.fact || m?.content || m?.text || m?.memory || JSON.stringify(m));
  const facts = (c?.memories || []).slice(0, maxFacts).map((m) => `- ${String(fact(m)).trim()}`);
  const ex = (c?.excerpts || []).slice(0, maxExcerpts).map((e) => `[${e.filename || 'note'}]\n${String(e.content || '').slice(0, maxChars).trim()}`);
  if (!facts.length && !ex.length) return 'Nothing in the mind matched that.';
  return [facts.length ? `FACTS\n${facts.join('\n')}` : '', ex.length ? `EXCERPTS\n${ex.join('\n\n')}` : ''].filter(Boolean).join('\n\n');
}

/** Descriptions for una’s mind tools. */
export const MIND_DESCRIPTIONS = {
  ask_mind: "Ask your mind (the person's TrueMemory): decisions with reasons, project notes, history, lessons. Call before answering or briefing on any task. Returns facts and note excerpts. Pass project (and feature) when the question is about one, so the answer is anchored to it.",
  remember: "Write one decision, rule, correction, fact or task outcome into your memory, always in the one shape: project, feature, what (ONE short plain sentence, about 25 words, a non-technical reader understands), why (one short reason phrased as a clause after because), when (optional date, default now). Every memory is anchored to a path in the project map (mind/project-map.json): it is stored as \"Project › Parent › Feature: what because why (Month Year).\" and the path is filled in for you. Use the map's names (aliases are resolved). A feature the map does not have yet is rejected unless you also pass parent (an existing feature of that project, or null for a top-level one) and what_is (one plain line: what the feature is for a user); then it is added to the map in its place. Plain product words only: no PR numbers, branch names, file paths, commit hashes, tickets, or words like worktree, executor, handoff.",
  save_knowledge: 'Save or replace a project note or document in your mind as markdown. Same filename replaces the earlier one.',
};

/**
 * Handlers for una’s mind tools. Each returns { text, isError? }.
 * `deps` is injectable for tests (a stub TrueMemory client); the defaults are the real ones.
 */
export function createMindHandlers(deps = {}) {
  const d = { tm, loadGlossary, saveGlossary, shapeMemory, queryWithScope, saveKnowledge, ...deps };
  const failText = (err) => ({ text: err instanceof d.tm.TmError && /Not connected|expired|Connect/i.test(err.message) ? NOT_CONNECTED : d.tm.friendlyError(err), isError: true });
  return {
    async ask_mind({ query, project, feature }) {
      try { return { text: formatConsult(await d.tm.consult(d.queryWithScope(query, { project, feature }, d.loadGlossary()))) }; } catch (err) { return failText(err); }
    },
    async remember(input) {
      if (!input.why?.trim()) return { text: 'Add a short reason so this memory makes sense on its own.', isError: true };
      try {
        const g = d.loadGlossary();
        const r = d.shapeMemory(input, g);
        await d.tm.addMemory(r.text);
        if (r.newFeature) d.saveGlossary(d.shapeMemory(input, d.loadGlossary()).glossary); // re-read so a parallel remember() is not overwritten
        return { text: r.newFeature ? `Remembered under ${r.project} · ${r.path} (new feature, added to the project map).` : `Remembered under ${r.project} · ${r.path}.` };
      } catch (err) {
        if (err instanceof ShapeError) return { text: err.message, isError: true };
        return failText(err);
      }
    },
    async save_knowledge({ filename, markdown }) {
      try { const r = await d.saveKnowledge(filename, markdown); return { text: `Saved ${r.name} (${r.status}).` }; } catch (err) { return failText(err); }
    },
  };
}

const asMcp = (r) => ({ content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) });

/** The Claude MCP tool definitions over a set of handlers (exported so a test can call them exactly as the SDK would). */
export function buildMindTools(h) {
  return [
    tool('ask_mind', MIND_DESCRIPTIONS.ask_mind, { query: z.string().min(2), project: z.string().optional(), feature: z.string().optional() }, async (a) => asMcp(await h.ask_mind(a))),
    tool('remember', MIND_DESCRIPTIONS.remember, { project: z.string().min(2), feature: z.string().min(2), what: z.string().min(8), why: z.string().optional(), when: z.string().optional(), parent: z.string().nullable().optional(), what_is: z.string().optional() }, async (a) => asMcp(await h.remember(a))),
    tool('save_knowledge', MIND_DESCRIPTIONS.save_knowledge, { filename: z.string().min(3), markdown: z.string().min(1) }, async (a) => asMcp(await h.save_knowledge(a))),
  ];
}

export const mindServer = createSdkMcpServer({ name: 'mind', version: '1.0.0', tools: buildMindTools(createMindHandlers()) });
