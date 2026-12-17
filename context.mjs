// Sahar's working knowledge: pure helpers that turn the hub's cards, repo notes and project map into text.

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** cards/INDEX.md → [{ file, keywords[] }]. Lines look like "- storyblok.md — keywords: storyblok, unpublish, locale". */
export function parseIndex(indexText) {
  const out = [];
  for (const line of String(indexText || '').split('\n')) {
    const m = line.match(/^\s*[-*]\s+`?([\w.\-]+\.md)`?\s*(?:[—–:-]+\s*)?(?:keywords?\s*:\s*)?(.*)$/i);
    if (!m) continue;
    const keywords = m[2].split(/[,;]/).map((k) => k.trim().toLowerCase().replace(/^[`'"]|[`'"]$/g, '')).filter((k) => k.length >= 2);
    if (keywords.length) out.push({ file: m[1], keywords });
  }
  return out;
}
/** Case-insensitive whole-word match (a trailing plural s is tolerated). */
export function hasWord(text, word) {
  return new RegExp(`(?<![a-z0-9])${esc(word).replace(/\s+/g, '\\s+')}s?(?![a-z0-9])`, 'i').test(text);
}
/** Card files whose INDEX keywords appear in the text, best match (most distinct keywords) first. */
export function matchCards(text, indexText) {
  const t = String(text || '');
  return parseIndex(indexText)
    .map((c, i) => ({ file: c.file, i, score: c.keywords.filter((k) => hasWord(t, k)).length }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((c) => c.file);
}
/** Repo notes (mind/repos/<name>.md base names) whose name appears in the text ("blinkwork", "mv-pagebuilder-optimise-js", "mv pagebuilder optimise js"). */
export function matchRepos(text, repoNames) {
  const t = String(text || '');
  return (repoNames || []).filter((n) => n && (hasWord(t, n) || hasWord(t, n.replace(/[-_]+/g, ' '))));
}
const cut = (text, bytes, where) => {
  const buf = Buffer.from(String(text), 'utf8');
  if (buf.length <= bytes) return String(text);
  return `${buf.subarray(0, bytes).toString('utf8').replace(/�+$/, '')}\n… (truncated; full text at ${where})`;
};
/**
 * The block appended to a worker brief: up to maxCards matching cards in full, plus the repo note(s) for any repo named,
 * all within capBytes. '' when nothing matches. readCard(file) / readRepo(name) return text or null.
 */
export function buildContext({ text, indexText, readCard, repoNames = [], readRepo = () => null, maxCards = 3, capBytes = 24 * 1024 }) {
  if (String(text || '').includes(CONTEXT_MARK)) return '';
  const parts = [];
  let left = capBytes;
  const add = (label, body, where) => {
    if (body == null || left < 600) return;
    const piece = `### ${label}\n${cut(body, left - 80, where)}`;
    parts.push(piece);
    left -= Buffer.byteLength(piece, 'utf8') + 2;
  };
  for (const f of matchCards(text, indexText).slice(0, maxCards)) add(`cards/${f}`, readCard(f), `cards/${f}`);
  for (const r of matchRepos(text, repoNames).slice(0, 2)) add(`mind/repos/${r}.md`, readRepo(r), `mind/repos/${r}.md`);
  return parts.length ? `${CONTEXT_MARK}${parts.join('\n\n')}\n` : '';
}
export const CONTEXT_MARK = '\n\n--- Context from una\'s notes (read first) ---\n';

/** Inline a boot file: whole when small, the first limit bytes plus a pointer when large. */
export function capInline(text, rel, limit = 40 * 1024) {
  return cut(text, limit, rel);
}
/** project-map.json → an indented outline: project, feature, sub-feature, each with its one-line what. */
export function projectOutline(map, maxWhat = 140) {
  const one = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); const sent = t.match(/^.*?[.!?](?=\s|$)/)?.[0] || t; return (sent.length > maxWhat ? `${sent.slice(0, maxWhat - 1)}…` : sent); };
  const lines = [];
  for (const p of map?.projects || []) {
    lines.push(`${p.name}${p.what ? ` — ${one(p.what)}` : ''}`);
    const feats = p.features || [];
    const names = new Set(feats.map((f) => f.name));
    const seen = new Set();
    const walk = (parent, depth) => {
      for (const f of feats) {
        const par = f.parent && names.has(f.parent) ? f.parent : null;
        if (par !== parent || seen.has(f.name)) continue;
        seen.add(f.name);
        const st = f.status && f.status !== 'active' ? ` [${f.status}]` : '';
        lines.push(`${'  '.repeat(depth)}${f.name}${st}${f.what ? ` — ${one(f.what)}` : ''}`);
        walk(f.name, depth + 1);
      }
    };
    walk(null, 1);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Topic notes: per person message, find the project / feature / task it is about and attach that topic's notes.
// Reuses matchCards / matchRepos / hasWord above — no second matcher.
// ---------------------------------------------------------------------------------------------------------------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Phrase in text, case-insensitive, whole words, built on hasWord. Punctuation is ignored ("pop-up" = "pop up") and a long
 *  word of the phrase may be split in the text ("checkout" = "check out"). The other direction ("pagebuilder" for
 *  "page builder") is NOT matched, so run-together words in a message never hit a two-word name. */
export function hasPhrase(text, phrase) {
  const t = norm(text), p = norm(phrase);
  if (p.length < 2 || !t) return false;
  if (hasWord(t, p)) return true;
  if (!p.split(' ').some((w) => w.length >= 6)) return false;
  const tokenAlt = (w) => {
    const alts = [esc(w)];
    if (w.length >= 6) for (let i = 3; i <= w.length - 3; i++) alts.push(`${esc(w.slice(0, i))} ${esc(w.slice(i))}`);
    return `(?:${alts.join('|')})`;
  };
  return new RegExp(`(?<![a-z0-9])${p.split(' ').map(tokenAlt).join(' ')}s?(?![a-z0-9])`).test(t);
}
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const sizeOf = (s) => Buffer.byteLength(s, 'utf8');

/**
 * Find what a message is about. Sources: project-map projects + features (name and aliases), main-tasks name and title,
 * and the cards INDEX keywords (through matchCards). Returns { names, cards[], repos[], tasks[], decisionNames[] }.
 */
export function findTopics({ text, indexText, map, tasks = [], repoNames = [] }) {
  const names = [];
  const decisionNames = [];
  const specificText = []; // feature + task names: what the message is about
  const broadTerms = [];   // per matched project: its name and aliases (a project maps to its single best card)
  const matchedProjects = [];
  const matchedFeatures = [];
  const hit = (list) => list.some((p) => p && hasPhrase(text, p));
  for (const p of map?.projects || []) {
    const pMatch = hit([p.name, ...(p.aliases || [])]);
    const projectTerms = [p.name, ...(p.aliases || [])];
    if (pMatch) { matchedProjects.push(p); names.push(p.name); decisionNames.push(p.name); broadTerms.push(projectTerms.join('\n')); }
    for (const f of p.features || []) {
      if (!hit([f.name, ...(f.aliases || [])])) continue;
      matchedFeatures.push({ f, p });
      names.push(f.name);
      if (hasPhrase(text, f.name)) decisionNames.push(f.name);
      specificText.push([f.name, ...(f.aliases || []).filter((a) => hasPhrase(text, a))].join('\n')); broadTerms.push(projectTerms.join('\n'));
      if (!pMatch && !matchedProjects.includes(p)) matchedProjects.push(p);
    }
  }
  const matchedTasks = [];
  for (const t of tasks) {
    const tn = String(t?.name || ''), tt = String(t?.title || '');
    const direct = hit([tn, tt]);
    const viaFeature = matchedFeatures.some(({ f }) => hasPhrase(tn, f.name) || hasPhrase(tt, f.name));
    if (!direct && !viaFeature) continue;
    matchedTasks.push(t);
    names.push(tn);
    if (direct && hasPhrase(text, tn)) decisionNames.push(tn);
    else decisionNames.push(...matchedFeatures.filter(({ f }) => hasPhrase(tn, f.name) || hasPhrase(tt, f.name)).map(({ f }) => f.name));
    if (t.project) {
      const pr = (map?.projects || []).find((p) => norm(p.name) === norm(t.project));
      specificText.push([tn, tt].join('\n'));
      if (pr) { if (!matchedProjects.includes(pr)) matchedProjects.push(pr); broadTerms.push([pr.name, ...(pr.aliases || [])].join('\n')); }
    } else specificText.push([tn, tt].join('\n'));
  }
  const topicCards = [...new Set([...matchCards(specificText.join('\n'), indexText), ...broadTerms.map((b) => matchCards(b, indexText)[0]).filter(Boolean)])];
  const cardsFor = () => [...topicCards, ...matchCards(text, indexText).filter((c) => !topicCards.includes(c))];
  const repoText = matchedProjects.map((p) => [p.name, ...(p.aliases || [])].join('\n')).join('\n');
  return {
    names: [...new Set(names)],
    cards: cardsFor(),
    repos: matchRepos(`${text}\n${repoText}`, repoNames),
    tasks: matchedTasks,
    topicCardCount: topicCards.length,
    decisionNames: [...new Set(decisionNames)].filter((n) => norm(n).length >= 2),
  };
}

export const NO_TOPIC = '<topic-notes>no topic matched — search memory before answering</topic-notes>';
export const TOPIC_CAP_BYTES = 4 * 1024;
/** The first `bytes` of text, cut back to a line end when one is near, never mid-character. */
const headOf = (text, bytes) => {
  const buf = Buffer.from(String(text), 'utf8');
  if (buf.length <= bytes) return String(text);
  const s = buf.subarray(0, Math.max(0, bytes)).toString('utf8').replace(/�+$/, '');
  const nl = s.lastIndexOf('\n');
  return nl >= s.length / 2 ? s.slice(0, nl) : s;
};
/**
 * The <topic-notes> block for one person message. Order: matched cards, repo notes of matched projects, the matched task's
 * checks file, then the last 15 decision lines naming a matched topic. Reads through readCard(file) / readRepo(name) /
 * readCheck(slug) → text or null.
 * `sent` (optional Set): cards and repo notes already attached in THIS conversation. They are not attached again, only listed
 * as "already attached". Checks files and decision lines change over time, so they are always fresh.
 * The whole block stays within capBytes (default 4 KB): when the notes don't fit, each gets a fair share, a cut note ends at
 * its hub path, and notes left out entirely are named with their paths. Returns `attached`: the card/repo labels now
 * attached (whole or in part) — the caller adds them to its `sent` set.
 */
export function buildTopicNotes({ text, indexText, map, tasks, repoNames, readCard, readRepo, readCheck, decisionsText = '', capBytes = TOPIC_CAP_BYTES, maxCards = 4, maxDecisionChars = 700, sent = null }) {
  const topics = findTopics({ text, indexText, map, tasks, repoNames });
  if (!topics.names.length && !topics.cards.length && !topics.repos.length) return { block: NO_TOPIC, names: [], files: [], cut: [], already: [], attached: [], bytes: sizeOf(NO_TOPIC) };
  const items = [];
  const already = [];
  const once = (label) => { if (sent && sent.has(label)) { already.push(label); return false; } return true; };
  const cardItem = (f) => { const label = `cards/${f}`; if (!once(label)) return null; const b = readCard(f); return b != null ? { label, where: label, body: b, once: true } : null; };
  const topicCards = topics.cards.slice(0, topics.topicCardCount).slice(0, maxCards);
  const keywordCards = topics.cards.slice(topics.topicCardCount).slice(0, Math.max(0, maxCards - topicCards.length));
  for (const f of topicCards) { const c = cardItem(f); if (c) items.push(c); }
  for (const r of topics.repos.slice(0, 3)) {
    const label = `mind/repos/${r}.md`;
    if (!once(label)) continue;
    const b = readRepo(r); if (b != null) items.push({ label, where: label, body: b, once: true });
  }
  for (const t of topics.tasks) { const s = slugify(t.name); const b = s ? readCheck(s) : null; if (b != null) items.push({ label: `mind/checks/${s}.md`, where: `mind/checks/${s}.md`, body: b }); }
  if (topics.decisionNames.length) {
    const lines = String(decisionsText).split('\n').filter((l) => l.trim() && topics.decisionNames.some((n) => hasPhrase(l, n))).slice(-15)
      .map((l) => (l.length > maxDecisionChars ? `${l.slice(0, maxDecisionChars)}…` : l));
    if (lines.length) items.push({ label: `mind/decisions.md (last ${lines.length} lines naming ${topics.decisionNames.join(', ')})`, where: 'mind/decisions.md', body: lines.join('\n') });
  }
  for (const f of keywordCards) { const c = cardItem(f); if (c) items.push(c); } // keyword-only cards rank last when a topic was named
  const matched = topics.names.length ? topics.names : [...topics.cards.map((c) => c.replace(/\.md$/, '')), ...topics.repos];
  const open = `<topic-notes matched="${matched.join(', ').replace(/"/g, "'")}">\n`;
  const close = '\n</topic-notes>';
  const alreadyLine = already.length ? `already attached earlier in this conversation: ${already.join(', ')} (scroll back, or re-read from the hub)` : '';
  const noteFor = (partly, left) => {
    if (!partly.length && !left.length) return '';
    const bits = [...partly.map((i) => `${i.label} (partly)`), ...left.map((i) => `${i.label} (left out)`)];
    const paths = [...new Set([...partly, ...left].map((i) => i.where))];
    return `\n\n(cut to fit ${Math.round(capBytes / 1024)} KB: ${bits.join('; ')} — read the full text in the hub: ${paths.join(', ')})`;
  };
  const MORE = (where) => `\n… (cut; the rest is in ${where})`;
  const MIN_SHARE = 240; // a share smaller than this is no use: the note is left out and named instead
  // room for the frame, the already line, and the longest possible cut note (every item partly + left out)
  const frame = sizeOf(open) + sizeOf(close) + (alreadyLine ? sizeOf(alreadyLine) + 2 : 0) + sizeOf(noteFor(items, []));
  let room = capBytes - frame;
  const share = new Map();
  // fair shares (water-filling): small notes whole, what is left split evenly between the bigger ones
  const bySize = items.map((it, i) => ({ i, need: sizeOf(`### ${it.label}\n${it.body}`) + 2 })).sort((a, b) => a.need - b.need);
  for (let k = 0; k < bySize.length; k++) {
    const fair = Math.floor(room / (bySize.length - k));
    const give = Math.min(bySize[k].need, fair);
    if (give < bySize[k].need && give < MIN_SHARE) continue; // whole small notes always go in; a sliver of a big one never does
    share.set(bySize[k].i, give);
    room -= give;
  }
  const kept = [], partly = [], left = [], attached = [];
  items.forEach((it, i) => {
    const give = share.get(i);
    if (!give) { left.push(it); return; }
    const head = `### ${it.label}\n`;
    const whole = `${head}${it.body}`;
    if (sizeOf(whole) + 2 <= give) kept.push(whole);
    else { kept.push(`${head}${headOf(it.body, give - 2 - sizeOf(head) - sizeOf(MORE(it.where)))}${MORE(it.where)}`); partly.push(it); }
    if (it.once) attached.push(it.label);
  });
  const body = [alreadyLine, ...kept].filter(Boolean).join('\n\n');
  let block = `${open}${body}${noteFor(partly, left)}${close}`;
  if (sizeOf(block) > capBytes) block = `${headOf(block, capBytes - sizeOf(close))}${close}`; // never expected; the cap is hard
  return {
    block, names: matched, files: kept.length ? items.filter((it) => !left.includes(it)).map((it) => it.label) : [],
    cut: [...partly, ...left].map((it) => it.label), already, attached, bytes: sizeOf(block),
  };
}
