// Local job allowance only. Include active attempts and failures as well as successes.
import fs from 'node:fs';
import path from 'node:path';

const [, , state, name, allowance] = process.argv;
if (!(Number.isSafeInteger(+allowance) && +allowance > 0)) process.exit(2);
const midnight = new Date().setUTCHours(0, 0, 0, 0);
let count = 0;
for (const folder of ['running', 'done']) {
  const dir = path.join(state, 'backlog', folder);
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const job = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (job.resource === name && Date.parse(job.startedAt) >= midnight) count++;
  }
}
console.log(JSON.stringify({ windows: [{
  kind: 'daily', used_percent: Math.min(100, 100 * count / allowance),
  resets_at: new Date(midnight + 86400e3).toISOString()
}] }));
