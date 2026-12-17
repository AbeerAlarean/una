// Card sub-items: separate pieces of work under one card, each drawn as its own row with its own stage/state.
/** items: separate pieces of work drawn as their own rows on one card — [{name, stage, state, now}]. Bad entries are dropped. */
const ITEM_STAGES = ['plan', 'build', 'fix', 'verify', 'ready', 'test', 'pr', 'review', 'checking', 'safe', 'merged', 'done', 'live'];
const ITEM_STATES = ['moving', 'needs-you', 'blocked', 'waiting'];
export function cleanItems(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const e of v.slice(0, 6)) {
    if (!e || typeof e !== 'object') continue;
    const name = String(e.name ?? '').trim().slice(0, 60);
    if (!name) continue;
    const stage = ITEM_STAGES.includes(e.stage) ? e.stage : 'build';
    const state = ITEM_STATES.includes(e.state) ? e.state : 'waiting';
    const now = String(e.now ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8).join(' ').slice(0, 90);
    out.push({ name, stage, state, now });
  }
  return out;
}
