// Read Claude Code status JSON from stdin and cache the latest rate limits.
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from './api.mjs';

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;
let input;
try { input = JSON.parse(raw); } catch {}
const limits = {};
for (const key of ['five_hour', 'seven_day']) {
  const { used_percentage, resets_at } = input?.rate_limits?.[key] ?? {};
  if (Number.isFinite(used_percentage) && used_percentage >= 0 && used_percentage <= 100 &&
      Number.isSafeInteger(resets_at) && resets_at > 0 && resets_at <= 8640000000000)
    limits[key] = { used_percentage, resets_at };
}
const model = typeof input?.model?.display_name === 'string' ? input.model.display_name : '';
fs.mkdirSync(stateDir, { recursive: true });
if (Object.keys(limits).length) {
  try {
    fs.writeFileSync(path.join(stateDir, 'claude-latest.json'),
      JSON.stringify({ at: Date.now(), rate_limits: limits }));
  } catch {}
}
let pace = '';
try { pace = fs.readFileSync(path.join(stateDir, 'pace-line.txt'), 'utf8').trim(); } catch {}
const percent = window => window?.used_percentage == null ? '-' : Math.round(100 - window.used_percentage) + '% left';
const line = Object.keys(limits).length ? `${model} | 5h ${percent(limits.five_hour)} | week ${percent(limits.seven_day)}` : model;
process.stdout.write(pace ? `${line} | ${pace}` : line);
