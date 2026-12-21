// The truth engine: a card's progress comes from GitHub, not from her memory. A card that carries
// "repo" (owner/name) and "match" (words in its PR titles) gets its merged / open / draft counts and its open PRs
// as sub-items, refreshed by the server every few minutes. She never counts PRs by hand again (21 Dec 2026).

/** gh pr list JSON → { merged, open, draft, closed, items[] } (items = open PRs, oldest first, at most 6). */
export function summarisePrs(prs) {
  const list = Array.isArray(prs) ? prs : [];
  const merged = list.filter((p) => p.state === 'MERGED').length;
  const open = list.filter((p) => p.state === 'OPEN');
  const items = open.slice().sort((a, b) => a.number - b.number).slice(0, 6).map((p) => ({
    name: `#${p.number} ${String(p.title || '').replace(/^\w+(\([^)]*\))?:\s*/, '')}`.slice(0, 60),
    stage: p.isDraft ? 'build' : 'pr',
    state: p.isDraft ? 'moving' : 'waiting',
    now: p.isDraft ? 'Draft on GitHub' : 'Up for review',
  }));
  return { merged, open: open.filter((p) => !p.isDraft).length, draft: open.filter((p) => p.isDraft).length, closed: list.filter((p) => p.state === 'CLOSED').length, items };
}
/** The one-line truth a card shows in front of its own line. */
export function truthLine(s) {
  if (!s) return '';
  const bits = [`${s.merged} merged`];
  if (s.open) bits.push(`${s.open} in review`);
  if (s.draft) bits.push(`${s.draft} draft`);
  return bits.join(' · ');
}
/** gh arguments for one card, or null when the card has no repo/match. */
export function ghArgs(card) {
  const repo = String(card?.repo || '').trim();
  const match = String(card?.match || '').trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !match || /["`$\\]/.test(match)) return null;
  return ['pr', 'list', '--repo', repo, '--author', '@me', '--state', 'all', '--limit', '200', '--search', `${match} in:title`, '--json', 'number,title,state,isDraft']; // the person's own PRs only
}
/** The card as the window shows it: GitHub's truth in front of her line, open PRs as sub-items when she set none. */
export function overlayTruth(card, s) {
  if (!s) return card;
  const t = truthLine(s);
  return { ...card, line: `${t}${card.line ? ` — ${card.line}` : ''}`.slice(0, 140), items: card.items && card.items.length ? card.items : s.items };
}
