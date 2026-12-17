// What finished today, read from the "Done" notebook (mind/done.md): the section headed with today's date.
// Pure helpers; the server passes the file text and the current date.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "17 Nov 2026" — the heading form done.md uses (no zero padding on the day). */
export function dayHeading(d) {
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** A short plain title for one done line: text after the tick, up to the first " — ", without a leading "#123". */
export function doneTitle(line) {
  let t = String(line).replace(/^\s*-\s*✓\s*/, '');
  const cut = t.indexOf(' — ');
  if (cut > 0) t = t.slice(0, cut);
  t = t.replace(/^#\d+\s+/, '').replace(/\*\*/g, '').trim();
  if (t.length > 64) {
    const paren = t.indexOf(' (');
    t = paren > 12 ? t.slice(0, paren) : t.slice(0, 63).trimEnd() + '…';
  }
  return t;
}

/** Titles of the done items under today's heading, in file order. */
export function doneToday(md, date = new Date()) {
  const head = `## ${dayHeading(date)}`;
  const out = [];
  let inside = false;
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trimEnd();
    if (/^##\s/.test(line)) { inside = line.trim() === head; continue; }
    if (inside && /^\s*-\s*✓/.test(line)) {
      const t = doneTitle(line);
      if (t) out.push(t);
    }
  }
  return out.slice(0, 20);
}
