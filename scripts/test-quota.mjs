// Run from the distribution root. All providers and credentials here are synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const temp = fs.mkdtempSync(path.resolve('.quota-test-'));
const here = (...parts) => path.join(temp, ...parts);
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const config = json('banjang.config.example.json');
const credit = config.providers.find(p => p.source === 'credit');
const reset = new Date(Date.now() + 3 * 86400e3).toISOString();
const sample = { name: 'sample', command: 'false', usage_filter: '^test$',
  usage_command: "printf 'test\\tWeekly\\t90%%\\t" + reset + "\\nother\\tWeekly\\t1%%\\t" + reset + "\\n'" };
Object.assign(config, { state_dir: 'state', output_dir: 'output', minFreeMemGB: 0,
  providers: [sample, credit], routing: { review: ['sample'] } });
const configFile = here('banjang.config.json');
const env = { ...process.env, BANJANG_CONFIG: configFile, OTHER_PASSWORD: 'ambient-canary',
  BANJANG_PREPAID_KEY: 'env-canary', ANTHROPIC_API_KEY: 'wrong-key' };
const prompt = here('prompt.md');
const queue = here('state', 'backlog');
const ledger = here('state', 'api-ledger.jsonl');
const jobs = (dir = '') => fs.readdirSync(path.join(queue, dir)).filter(f => f.endsWith('.json'));
function run(module, args, expected = 0, input = '') {
  fs.writeFileSync(configFile, JSON.stringify(config));
  const result = spawnSync(process.execPath, ['quota/' + module + '.mjs', ...args],
    { env, encoding: 'utf8', input, timeout: 15000 });
  assert.equal(result.status, expected, module + ' ' + args[0] + ' ' + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /canary|wrong-key/);
  return result.stdout;
}
const budget = (...args) => run('budget', args);
const add = title => ['add', '--title', title, '--prompt', prompt, '--workdir', temp];
const paid = expected => run('api', ['run', prompt, temp], expected);
async function dispatch() {
  budget('run');
  for (let i = 0; i < 100; i++) {
    if (fs.readdirSync(path.join(queue, 'running')).some(f => f.endsWith('.exit'))) {
      budget('status');
      return;
    }
    await delay(100);
  }
  assert.fail('Missing worker exit');
}

try {
  fs.writeFileSync(prompt, 'Test');
  budget(...add('test'));
  assert.match(budget('status'), /sample \| 10% \| 57% .*spare/);
  assert.match(budget('dry'), /Assign test -> sample/);
  assert.equal(jobs().length, 1);
  assert.equal(jobs('running').length, 0);
  run('api', ['check'], 4);
  console.log('Offline smoke passed');

  config.providers.pop();
  run('budget', ['status'], 2);
  config.providers.push(credit, { ...credit, name: 'duplicate' });
  run('api', ['status'], 2);
  config.providers.pop();
  const tsv = sample.usage_command;
  sample.usage_command = "echo '{\"used\":10,\"resetsAt\":\"" + reset + "\"}'";
  assert.match(budget('status'), /sample .*unknown/);
  sample.usage_command = tsv;
  sample.process_name = 'sample.exe';
  config.process_probe = ['missing-probe-banjang'];
  assert.doesNotMatch(budget('dry'), /Assign /);
  assert.match(budget('dry'), /Process probe unavailable/);
  delete config.process_probe;
  assert.match(budget('dry'), /Assign test -> sample/);
  delete sample.process_name;
  run('budget', [...add('unsafe'), '--env', 'OTHER_PASSWORD=job-canary'], 2);
  for (const title of ['caf\u00e9', 'caf\u00e9', '\u6771']) budget(...add(title));
  assert.equal(jobs().length, 4);
  assert.ok(jobs().some(f => f.includes('\u6771')));
  run('statusline', [], 0, JSON.stringify({ private: 'raw-canary', rate_limits: {
    five_hour: { used_percentage: '10', resets_at: 22 }, extra: 'extra-canary',
    seven_day: { used_percentage: 20, resets_at: 2000000000, extra: 'field-canary' }
  } }));
  assert.deepEqual(json(here('state', 'claude-latest.json')).rate_limits,
    { seven_day: { used_percentage: 20, resets_at: 2000000000 } });
  assert.ok(!fs.existsSync(here('state', 'claude-statusline-raw.json')));
  sample.env = { OTHER_PASSWORD: 'config-canary' };
  sample.command = "test -z \"$OTHER_PASSWORD$ANTHROPIC_API_KEY$BANJANG_PREPAID_KEY\" && " +
    "echo stderr-canary >&2 && echo '{\"result\":\"safe password=body-canary\"}'";
  delete config.output_dir;
  await dispatch();
  const finished = json(path.join(queue, 'done', jobs('done')[0]));
  assert.equal(path.dirname(finished.result), here('state', 'out'));
  config.output_dir = 'output';
  assert.equal(read(finished.result), 'safe [redacted]');
  assert.ok(!('env' in finished));
  sample.command = "echo stdout-canary && echo ../fake.md";
  await dispatch();
  assert.ok(jobs('done').some(f => json(path.join(queue, 'done', f)).exit === '3'));
  assert.ok(!fs.readdirSync(path.join(queue, 'running')).some(f => f.endsWith('.out')));
  config.model_aliases = { light: 'sample', advanced: 'sample' };
  config.routing.review = ['light', 'advanced', 'unknown'];
  sample.usage_command = tsv.replace('90%%', '5%%');
  assert.match(budget('status'), /unknown -> light -> advanced/);
  sample.usage_command = tsv;
  sample.enabled = false;
  const accounts = { name: 'local', accounts: ['one', 'two'], sessions_dir: 'sessions',
    account_env: 'TEST_ACCOUNT', lock_dir: 'locks', order_file: 'order.txt',
    command: 'test "$TEST_ACCOUNT" = 2 && test -d "$BANJANG_LOCK_DIR/acct1" && ' +
      'test -f "$BANJANG_ORDER_FILE" && echo \'{"result":"account two"}\'' };
  config.providers.push(accounts);
  delete accounts.sessions_dir;
  config.reserveIdleMin = 0;
  for (const home of accounts.accounts) {
    fs.mkdirSync(here(home, 'sessions'), { recursive: true });
    const window = { used_percent: 10, window_minutes: 10080, resets_at: Math.round(Date.parse(reset) / 1000) };
    fs.writeFileSync(here(home, 'sessions', 'mock.jsonl'),
      JSON.stringify({ rate_limits: { primary: window, secondary: window } }));
  }
  fs.mkdirSync(here('state', 'locks', 'acct1'), { recursive: true });
  assert.match(budget('dry'), /local account 2/);
  assert.equal(read(here('state', 'order.txt')), '1 2');
  const active = path.join(queue, 'running', 'mock.json');
  fs.writeFileSync(active, JSON.stringify({ resource: 'local', account: 2 }));
  assert.doesNotMatch(budget('dry'), /Assign /);
  fs.unlinkSync(active);
  await dispatch();
  assert.ok(jobs('done').some(f => {
    const job = json(path.join(queue, 'done', f));
    return job.account === 2 && job.exit === '0';
  }));
  config.providers.pop();
  console.log('Queue, aliases, locks, probe, status and worker checks passed');

  Object.assign(credit, { enabled: true, keyFile: 'key', expiresAt: reset, credential_env: 'MOCK_KEY',
    runner: ['missing-banjang-runner'] });
  run('api', ['check'], 4);
  fs.writeFileSync(here('key'), 'file-canary');
  // Hold the accounting gate precisely when the native launch fails.
  const gate = here('state', 'api.accounting');
  fs.writeFileSync(here('busy.cjs'), [
    'const cp = require("node:child_process"), launch = cp.spawnSync;',
    'cp.spawnSync = (...args) => { const result = launch(...args);',
    '  if (result.error) require("node:fs").mkdirSync(__dirname + "/state/api.accounting");',
    '  return result; };',
    'require("node:module").syncBuiltinESMExports();'
  ].join('\n'));
  env.NODE_OPTIONS = '--require "' + here('busy.cjs').replaceAll('\\', '/') + '"';
  paid(3);
  delete env.NODE_OPTIONS;
  fs.rmdirSync(gate);
  assert.ok(!fs.existsSync(here('state', 'api.lock.1')));
  assert.ok(!fs.existsSync(ledger));
  const mock = (key, extra = '') => [process.execPath, '-e',
    'const k = process.env.MOCK_KEY; if (k !== ' + JSON.stringify(key) +
    ' || process.env.OTHER_PASSWORD || process.env.ANTHROPIC_API_KEY || process.env.BANJANG_PREPAID_KEY) process.exit(1);' +
    extra + 'console.log(JSON.stringify({total_cost_usd:0.012345,result:k+" "+k.toUpperCase()+" "+Buffer.from(k).toString("base64")}))'];
  credit.runner = mock('file-canary');
  assert.equal(read(paid(0).trim()), '[redacted] [redacted] [redacted]');
  assert.equal(json(ledger).usd, 0.012345);
  fs.writeFileSync(here('key'), 'file{2}canary');
  credit.runner = mock('file{2}canary');
  assert.equal(read(paid(0).trim()), '[redacted] [redacted] [redacted]');
  credit.credential_source = 'cli';
  credit.auth_command = [process.execPath, '-e', 'console.log("unrelated")'];
  run('api', ['check'], 4);
  credit.token_pattern = '^mock-[a-z]+$';
  credit.auth_command[2] = 'console.log("mock-canary")';
  credit.runner = mock('mock-canary');
  paid(0);
  credit.credential_source = 'env';
  credit.runner = mock('env-canary');
  sample.enabled = false;
  await dispatch();
  assert.ok(jobs('done').some(f => {
    const job = json(path.join(queue, 'done', f));
    return job.resource === 'api' && job.exit === '0' && read(job.result).startsWith('[redacted]');
  }));
  credit.runner = [process.execPath, '-e', 'console.error("diagnostic-canary"); process.exit(1)'];
  paid(3);
  const estimate = JSON.parse(read(ledger).trim().split('\n').pop());
  assert.equal(estimate.estimated, true);
  assert.equal(estimate.usd, credit.perCallUSD);
  const slot = here('state', 'api.lock.1');
  const saved = read(ledger);
  const start = Date.now() - 3600e3;
  const iso = time => new Date(time).toISOString();
  credit.startedAt = iso(start);
  const entries = [
    { at: iso(start - 1), usd: 999 }, { at: credit.startedAt, usd: 1 },
    { at: iso(start + 1), usd: 0.5 }, { at: reset, usd: 999 }
  ];
  fs.writeFileSync(ledger, entries.map(row => JSON.stringify(row) + '\n').join(''));
  const status = () => JSON.parse(run('api', ['status']));
  assert.equal(status().spentUSD, 1.5);
  credit.startedAt = iso(start + 2);
  assert.equal(status().spentUSD, 0);
  credit.startedAt = iso(Date.now() + 3600e3);
  run('api', ['check'], 4);
  credit.startedAt = iso(start);
  fs.appendFileSync(ledger, '{"usd":1}\n');
  assert.match(run('api', ['check'], 4), /ledger/);
  fs.writeFileSync(ledger, '');
  credit.startedAt = '';
  credit.stopAtUSD = 3;
  assert.equal(status().callSlots, 3);
  credit.stopAtUSD = 2.99;
  assert.equal(status().callSlots, 1);
  fs.mkdirSync(slot);
  fs.writeFileSync(path.join(slot, 'owner'), String(process.pid));
  fs.writeFileSync(path.join(slot, 'usd'), '1');
  paid(4);
  assert.equal(read(ledger), '');
  fs.rmSync(slot, { recursive: true });
  for (const title of ['low-one', 'low-two']) budget(...add(title), '--resource', credit.name);
  await dispatch();
  assert.equal(jobs().length, 1, 'Low balance dispatched more than one job');
  assert.equal(jobs('running').length, 0);
  fs.unlinkSync(path.join(queue, jobs()[0]));
  fs.writeFileSync(ledger, '');
  credit.stopAtUSD = 90;
  credit.runner = [process.execPath, '-e', 'console.log(JSON.stringify({total_cost_usd:1.25,result:"done"}))'];
  assert.equal(read(paid(0).trim()), 'done');
  assert.equal(json(ledger).usd, 1.25);
  assert.equal(read(path.join(slot, 'unresolved')), '1');
  assert.match(run('api', ['check'], 4), /reconciliation/);
  paid(4);
  assert.equal(json(ledger).usd, 1.25);
  fs.rmSync(slot, { recursive: true });
  run('api', ['check']);
  fs.writeFileSync(ledger, saved);
  console.log('Credit window, low balance and overrun checks passed');

  for (const code of [4, 5]) {
    const name = 'retry-' + code + '.json';
    const file = path.join(queue, 'running', name);
    fs.writeFileSync(file, JSON.stringify({ resource: credit.name, requestedAny: code === 5,
      title: 'retry', startedAt: reset, created: reset }));
    fs.writeFileSync(file.replace(/\.json$/, '.exit'), String(code));
    budget('status');
    assert.equal(json(path.join(queue, name)).startedAt, undefined);
    assert.equal(json(path.join(queue, name)).resource, code === 5 ? 'any' : credit.name);
    assert.ok(!fs.existsSync(file) && !fs.existsSync(path.join(queue, 'done', name)));
    fs.unlinkSync(path.join(queue, name));
  }
  console.log('Credit refusal requeue checks passed');
  fs.mkdirSync(slot);
  assert.match(run('api', ['check'], 4), /reconciliation/);
  fs.rmdirSync(slot);
  fs.renameSync(ledger, ledger + '.saved');
  credit.runner = mock('env-canary', 'require("fs").mkdirSync("state/api-ledger.jsonl");');
  paid(4);
  fs.rmdirSync(ledger);
  fs.renameSync(ledger + '.saved', ledger);
  assert.equal(Number(read(path.join(slot, 'unresolved'))), credit.perCallUSD);
  assert.match(run('api', ['check'], 4), /reconciliation/);
  paid(4);
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      else assert.doesNotMatch(read(file), /canary|wrong-key/);
    }
  }
  scan(here('state'));
  scan(here('output'));
  console.log('Credential, redaction and accounting checks passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
