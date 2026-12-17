// Pure-helper tests for donetoday.mjs.
import { dayHeading, doneTitle, doneToday } from './donetoday.mjs';
let bad = 0, n = 0;
const eq = (name, got, exp) => { n++; if (JSON.stringify(got) !== JSON.stringify(exp)) { bad++; console.log(`MISMATCH ${name}: got=${JSON.stringify(got)} expected=${JSON.stringify(exp)}`); } };

eq('heading no padding', dayHeading(new Date(2026, 10, 2)), '2 Nov 2026');
eq('heading two digits', dayHeading(new Date(2026, 10, 17)), '17 Nov 2026');
eq('title cuts at dash', doneTitle('- ✓ CMS replacement sync with Max — deck v2 (Monday plan)'), 'CMS replacement sync with Max');
eq('title drops PR number', doneTitle('- ✓ #289 Built pages keep their pictures — merged by her'), 'Built pages keep their pictures');
eq('title long cuts at paren', doneTitle('- ✓ #289 Built pages keep their Storyblok pictures in our library (+ web build memory fix) — merged'), 'Built pages keep their Storyblok pictures in our library');
eq('title no dash', doneTitle('- ✓ Page images'), 'Page images');

const md = `# Done\n\n## 17 Nov 2026\n- ✓ CMS sync — deck\n- ✓ #5 Second thing — merged\nnot a done line\n\n## 16 Nov 2026\n- ✓ Yesterday item — x\n`;
eq('today only', doneToday(md, new Date(2026, 10, 17)), ['CMS sync', 'Second thing']);
eq('other day', doneToday(md, new Date(2026, 10, 16)), ['Yesterday item']);
eq('no section', doneToday(md, new Date(2026, 10, 18)), []);
eq('empty file', doneToday('', new Date(2026, 10, 17)), []);
eq('missing file', doneToday(null, new Date(2026, 10, 17)), []);

console.log(bad ? `${bad} of ${n} FAILED` : `all ${n} ok`);
process.exit(bad ? 1 : 0);
