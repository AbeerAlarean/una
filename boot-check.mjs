// Prints what una is handed at a cold start, from the real hub, without talking to any model:
// each boot file against its budget, the plans of the focus tasks, and the total. Run: node boot-check.mjs [--full]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.HUB_DIR ||= path.join(process.env.HOME, 'Documents', '10x');
process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'una-boot-check-')); // never the live state
const { mindBoot } = await import('./server.mjs');
const boot = mindBoot('normal');
const kb = (n) => `${Math.round((n / 1024) * 10) / 10} KB`;
const check = boot.match(/<boot-check[^>]*>([\s\S]*?)<\/boot-check>/)?.[1] || '(no boot-check)';
const plans = [...boot.matchAll(/=== plan: ([^\n]+) ===/g)].map((m) => m[1]);
const flags = { cut: (boot.match(/<cut file="/g) || []).length / 2, over: (boot.match(/<over-budget file="/g) || []).length };
console.log(`boot size: ${kb(Buffer.byteLength(boot, 'utf8'))} (about ${Math.round(Buffer.byteLength(boot, 'utf8') / 4 / 1000)}k tokens)`);
console.log(`files: ${check}`);
console.log(`plans loaded: ${plans.length ? plans.join(' · ') : 'none'}`);
console.log(`markers: ${flags.cut} cut, ${flags.over} over budget`);
const noPlan = boot.match(/Focus tasks with NO plan file yet[^\n]*/)?.[0];
if (noPlan) console.log(noPlan);
if (process.argv.includes('--full')) { console.log('\n' + boot); }
process.exit(flags.cut || flags.over ? 1 : 0);
