// Run from the distribution root. All providers and credentials here are synthetic.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { availableMemory, cmdValue, defaultProbe, hasWindowsBash, probeBusy,
  selectShell, runShell } from '../quota/platform.mjs';
import { parseUsage, poolPace } from '../quota/usage.mjs';

let groups = 0;
function passed(label) {
  console.log('ok ' + ++groups + ' - ' + label);
}

const temp = fs.mkdtempSync(path.resolve('.quota-test-'));
const here = (...parts) => path.join(temp, ...parts);
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const config = json('banjang.config.example.json');
const credit = config.providers.find(p => p.source === 'credit');
const reset = new Date(Date.now() + 3 * 86400e3).toISOString();
const fixtureCommand = file => 'node ' + path.relative('.', here(file)).replaceAll('\\', '/');
const sample = { name: 'sample', command: 'false', usage_filter: '^test$',
  usage_command: fixtureCommand('weekly.cjs') + ' 90' };
Object.assign(config, { state_dir: 'state', output_dir: 'output', minFreeMemGB: 0,
  providers: [sample, credit], routing: { review: ['sample'] } });
const configFile = here('banjang.config.json');
const env = { ...process.env, HOME: temp, USERPROFILE: temp, BANJANG_CONFIG: configFile, OTHER_PASSWORD: 'ambient-canary',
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
  fs.writeFileSync(here('weekly.cjs'), [
    'const reset = ' + JSON.stringify(reset) + ';',
    'console.log("test\\tWeekly\\t" + process.argv[2] + "%\\t" + reset);',
    'console.log("other\\tWeekly\\t1%\\t" + reset);'
  ].join('\n'));
  for (const platform of ['darwin', 'linux', 'freebsd']) {
    assert.deepEqual(defaultProbe(platform), ['ps', '-A', '-o', 'comm=']);
    assert.deepEqual(selectShell({}, platform), ['sh', '-c']);
  }
  assert.deepEqual(defaultProbe('win32'), ['tasklist', '/NH', '/FO', 'CSV']);
  for (const system of ['Linux', 'MINGW64_NT', 'MSYS_NT', 'CYGWIN_NT', '']) {
    const probe = () => hasWindowsBash(env, (exe, args, options) => {
      assert.equal(exe, 'bash');
      assert.equal(args.at(-1), 'uname -s');
      assert.equal(options.env, env);
      return { status: system ? 0 : 1, stdout: system + '\n' };
    });
    assert.equal(selectShell({}, 'win32', probe)[0], !system || system === 'Linux' ? 'cmd' : 'bash');
  }
  assert.equal(selectShell({ bash_path: 'old-bash' }, 'linux')[0], 'old-bash');
  assert.deepEqual(selectShell({ shell: ['custom', '-c'], bash_path: 'old' }, 'win32'), ['custom', '-c']);
  const shell = process.platform === 'win32' ? 'cmd' : 'sh';
  config.shell = shell;
  for (const key of ['root', 'workdir', 'prompt', 'state'])
    assert.equal(cmdValue(key, 'folder\\'), 'folder/');
  assert.equal(cmdValue('title', 'title\\\\'), 'title\\\\\\\\');
  assert.throws(() => cmdValue('title', '"'));
  const title = 'words & more %PATH% !x! $HOME\\';
  const quoted = runShell({ shell }, x => x, 'node -p "process.argv[1]" {title}',
    { encoding: 'utf8', env: { ...env } }, { title });
  assert.equal(quoted.stdout.trim(), title);
  passed('Injected platform defaults, legacy shell and quoted worker arguments');

  for (const platform of ['linux', 'darwin']) {
    const ps = '  /Applications/Example App/Google Chrome\nWeb Content\n';
    assert.equal(probeBusy(ps, 'google chrome', platform), true);
    assert.equal(probeBusy(ps, 'web content', platform), true);
    assert.equal(probeBusy(ps, 'sample', platform), false);
    assert.equal(probeBusy('"Sample App","1"', 'sample app', platform), true);
    assert.equal(probeBusy('', 'sample', platform), null);
  }
  assert.equal(probeBusy('"bad csv"', 'sample', 'win32'), null);
  assert.equal(probeBusy('"Sample.exe","1"', 'sample.exe', 'win32'), true);
  const free = () => 1024;
  const meminfo = () => 'MemFree: 1 kB\nMemAvailable:   4194304 kB\n';
  assert.equal(availableMemory('linux', meminfo, free), 4 * 2 ** 30);
  assert.equal(availableMemory('linux', () => 'MemAvailable: 0 kB', free), 0);
  assert.equal(availableMemory('linux', () => 'MemFree: 1 kB', free), free());
  assert.equal(availableMemory('linux', () => { throw Error(); }, free), free());
  assert.equal(availableMemory('darwin', meminfo, free), free());
  passed('Process paths with spaces, tasklist CSV and Linux available memory');

  const now = Date.UTC(2030, 0, 1);
  const windows = [];
  for (const [kind, duration, label] of [['daily', 1440, 'Daily'], ['monthly', 43200, 'monthly'],
    ['custom', 90, '90m'], ['5h', 300, 'Five Hour'], ['weekly', 10080, 'Weekly']]) {
    const end = now + duration * 30000;
    const win = { kind, used_percent: 20, resets_at: end / 1000 };
    if (kind === 'custom') win.window_minutes = duration;
    windows.push(win);
    const tsv = parseUsage('p\t' + label + '\t80%\t' + new Date(end).toISOString(), {});
    const parsed = parseUsage(JSON.stringify({ windows: [win] }), { usage_format: 'json' });
    assert.deepEqual(tsv, parsed);
    const row = poolPace('p', parsed, {}, now);
    assert.equal(row.target, 50);
    assert.equal(row.state, 'spare');
    assert.equal(row.window_minutes, duration);
    assert.equal(poolPace('p', parsed, {}, end).target, 0);
  }
  const fromJson = list => poolPace('p', parseUsage(JSON.stringify({ windows: list }),
    { usage_format: 'json' }), {}, now);
  windows[0].used_percent = 80;
  assert.equal(fromJson(windows).kind, 'daily');
  assert.equal(fromJson(windows).state, 'ahead');
  windows[3].used_percent = 91;
  assert.equal(fromJson(windows).state, 'wait');
  assert.equal(fromJson(windows.reverse()).kind, '5h');
  assert.equal(fromJson([]).state, 'unknown');
  for (const invalid of [{ kind: 'custom' }, { used_percent: -1 }, { used_percent: 101 },
    { used_percent: '20' }, { resets_at: 'bogus' }, { kind: 'typo' }])
    assert.throws(() => fromJson([windows[0], { ...windows[0], ...invalid }]));
  passed('JSON and TSV lengths, rollover, validation and most constraining window');

  for (const suffix of ['', '\tin 2 hours']) {
    const legacy = parseUsage([
      'p\tWeekly\t  ', 'p\tFive Hour', 'p\tDaily\t\tbad',
      'p\tCurrent FIVE HOUR limit\t5%' + suffix, 'p\tWeekly (all models)\t80' + suffix
    ].join('\n'), {}, now);
    assert.deepEqual(legacy, [
      { kind: '5h', used: 95, end: now + 5 * 3600e3, duration: 300 },
      { kind: 'weekly', used: 20, end: now + 7 * 86400e3, duration: 10080 }
    ]);
    assert.equal(poolPace('p', legacy, {}, now).state, 'wait');
  }
  assert.throws(() => parseUsage('p\tDaily\t10%', {}, now));
  assert.throws(() => parseUsage('p\tWeekly\tbad', {}, now));
  passed('Legacy TSV labels, missing and relative resets, and skipped blank cells');

  budget(...add('test'));
  assert.match(budget('status'), /sample \| 10% \| 57% .*spare/);
  assert.match(budget('dry'), /Assign test -> sample/);
  assert.equal(jobs().length, 1);
  assert.equal(jobs('running').length, 0);
  run('api', ['check'], 4);
  passed('Original offline smoke');

  config.providers.pop();
  assert.match(budget('dry'), /Assign test -> sample/);
  assert.deepEqual(JSON.parse(run('api', ['status'])), []);
  run('api', ['check'], 4);
  const tsv = sample.usage_command;
  const live = { kind: 'daily', used_percent: 80, resets_at: new Date(Date.now() + 12 * 3600e3).toISOString() };
  sample.usage_format = 'json';
  sample.usage_command = fixtureCommand('usage.cjs');
  const setUsage = (list, exit = 0) => fs.writeFileSync(here('usage.cjs'),
    'console.log(JSON.stringify(' + JSON.stringify({ windows: list }) + ')); process.exitCode = ' + exit);
  setUsage([live, { kind: 'weekly', used_percent: 1, resets_at: reset }]);
  assert.match(budget('status'), /sample \| 80% \| 50% .*ahead/);
  assert.doesNotMatch(budget('dry'), /Assign /);
  setUsage([{ ...live, used_percent: 1 }], 1);
  assert.match(budget('status'), /sample .*unknown/);
  setUsage([live, { ...live, kind: 'custom' }]);
  assert.match(budget('status'), /sample .*unknown/);
  sample.source = 'unmetered';
  assert.match(budget('dry'), /Assign test -> sample/);
  delete sample.source;
  delete sample.usage_format;
  config.providers.push(credit, { ...credit, name: 'second' });
  assert.deepEqual(JSON.parse(run('api', ['status'])).map(row => row.name), ['api', 'second']);
  run('api', ['check'], 2);
  config.providers[2].name = credit.name;
  run('api', ['status'], 2);
  config.providers.pop();
  passed('Zero and two credit providers, JSON command, unmetered pool and unique names');
  sample.usage_command = "echo '{\"used\":10,\"resetsAt\":\"" + reset + "\"}'";
  assert.match(budget('status'), /sample .*unknown/);
  sample.usage_command = tsv;
  sample.process_name = 'sample.exe';
  config.process_probe = ['missing-probe-banjang'];
  assert.doesNotMatch(budget('dry'), /Assign /);
  assert.match(budget('dry'), /Process probe unavailable/);
  config.process_probe = [process.execPath, '-e', 'console.log("other")'];
  assert.match(budget('dry'), /Assign test -> sample/);
  delete config.process_probe;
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
  config.providers.push({ name: 'hook', source: 'statusline' });
  run('statusline', [], 0, JSON.stringify({ rate_limits: {
    five_hour: { used_percentage: 95, resets_at: Math.floor(Date.now() / 1000) + 3600 },
    seven_day: { used_percentage: 10, resets_at: Math.floor(Date.parse(reset) / 1000) }
  } }));
  assert.match(budget('status'), /hook \| 95% .*wait .*5h/);
  assert.match(read(here('state', 'BUDGET.md')), /hook \|.*\| 5% left, resets in [01]h[0-5]\dm \|/);
  assert.match(read(here('state', 'pace-line.txt')), /hook 95\/\d+\|\| 5h 5% left [01]h[0-5]\dm/);
  config.providers.pop();
  sample.env = { OTHER_PASSWORD: 'config-canary' };
  fs.writeFileSync(here('worker.cjs'), [
    'const e = process.env;',
    'if (e.OTHER_PASSWORD || e.ANTHROPIC_API_KEY || e.BANJANG_PREPAID_KEY) process.exit(1);',
    'console.error("stderr-canary");',
    'console.log(JSON.stringify({result:"safe password=body-canary"}));'
  ].join('\n'));
  sample.command = fixtureCommand('worker.cjs');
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
  sample.usage_command = tsv.replace(/90$/, '5');
  assert.match(budget('status'), /unknown -> light -> advanced/);
  sample.usage_command = tsv;
  sample.enabled = false;
  fs.writeFileSync(here('account.cjs'), [
    'const fs = require("node:fs"), e = process.env;',
    'if (e.TEST_ACCOUNT !== "2" || !fs.statSync(e.BANJANG_LOCK_DIR + "/acct1").isDirectory() ||',
    '    (process.argv[2] ? e.BANJANG_ORDER_FILE !== undefined : !fs.statSync(e.BANJANG_ORDER_FILE).isFile())) process.exit(1);',
    'console.log(JSON.stringify({result:"account two"}));'
  ].join('\n'));
  const accounts = { name: 'local', accounts: ['one', 'two'], sessions_dir: 'sessions',
    account_env: 'TEST_ACCOUNT', lock_dir: 'locks', order_file: 'order.txt',
    command: fixtureCommand('account.cjs') };
  config.providers.push(accounts);
  delete accounts.sessions_dir;
  config.reserveIdleMin = 0;
  for (const home of accounts.accounts) {
    fs.mkdirSync(here(home, 'sessions'), { recursive: true });
    const window = { used_percent: 10, window_minutes: 10080, resets_at: Math.round(Date.parse(reset) / 1000) };
    const limits = { rate_limits: { primary: window, secondary: window } };
    const file = here(home, 'sessions', 'mock.jsonl');
    fs.writeFileSync(file, JSON.stringify(home === 'one' ? limits : { payload: limits }));
    fs.appendFileSync(file, '\n{"rate_limits":{}}\n{"rate_limits":{"primary":null,"secondary":null}}');
    if (home === 'two') {
      fs.utimesSync(file, 1, 1);
      fs.writeFileSync(here(home, 'sessions', 'new.jsonl'),
        JSON.stringify({ rate_limits: { primary: { ...window, used_percent: null } } }));
    }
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
  delete accounts.order_file;
  accounts.command += ' no-order';
  budget(...add('without order'), '--resource', 'local', '--priority', '1');
  await dispatch();
  assert.ok(jobs('done').some(f => {
    const job = json(path.join(queue, 'done', f));
    return job.title === 'without order' && job.account === 2 && job.exit === '0';
  }));
  passed('Older valid account usage across events and files, with optional order file');
  config.providers.pop();
  passed('Queue, aliases, locks, probe, status and worker');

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
  credit.stopAtUSD = 90;
  run('api', ['check']);
  delete config.apiMaxConcurrent;
  assert.equal(status().note, 'Credit reserved by active calls');
  assert.match(run('api', ['check'], 4), /reserved/);
  budget(...add('occupied'), '--resource', credit.name);
  assert.doesNotMatch(budget('dry'), /Assign occupied/);
  fs.unlinkSync(path.join(queue, jobs()[0]));
  config.apiMaxConcurrent = 3;
  credit.stopAtUSD = 2.99;
  fs.rmSync(slot, { recursive: true });
  passed('Occupied default credit slot blocks status, check and dispatch');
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
  passed('Credit window, low balance and overrun');

  const second = { ...credit, name: 'second', ledger_file: 'billing/second.jsonl',
    credential_source: 'env', key_env: 'SECOND_KEY', model: 'test-model',
    stopAtUSD: 0.5, perCallUSD: 0.25, usd: 2, runner: [process.execPath, '-e',
      'if (process.env.MOCK_KEY !== "second-canary" || process.env.BANJANG_PREPAID_KEY || ' +
      'process.argv[1] !== "test-model" || process.argv[2] !== "0.25") process.exit(1);' +
      'console.log(JSON.stringify({result:"second",total_cost_usd:0.25}))', '{model}', '{limit}'] };
  env.SECOND_KEY = 'second-canary';
  config.providers.push(second);
  const secondLedger = here('state', 'billing', 'second.jsonl');
  const direct = ['run', prompt, temp, '--provider', 'second'];
  paid(2);
  assert.equal(read(run('api', direct).trim()), 'second');
  run('api', ['check', '0.26', '--provider', 'second'], 4);
  assert.equal(json(secondLedger).usd, 0.25);
  budget(...add('second pool'), '--resource', 'second');
  await dispatch();
  assert.equal(JSON.parse(run('api', ['status', '--provider', 'second'])).state, 'exhausted');
  run('api', direct, 4);
  assert.equal(read(secondLedger).trim().split('\n').length, 2);
  assert.equal(read(ledger), saved);
  run('api', ['check', '--provider', 'api']);
  credit.ledger_file = 'api-ledger.jsonl';
  second.ledger_file = 'api-ledger.jsonl';
  run('api', ['status'], 2);
  delete credit.ledger_file;
  config.providers.pop();
  passed('Independent runners, credentials, queue, ledgers and exact credit stop');

  const originalSpent = status().spentUSD;
  credit.name = 'old-pool';
  assert.equal(status().spentUSD, originalSpent);
  delete second.ledger_file;
  config.providers.push(second);
  run('api', ['status'], 2); // ambiguous ownership of an existing legacy ledger
  second.name = 'api';
  run('api', ['check', '--provider', 'old-pool'], 2);
  fs.renameSync(ledger, ledger + '.saved');
  fs.mkdirSync(slot);
  run('api', ['status'], 2); // unresolved lock alone also requires an explicit owner
  fs.rmdirSync(slot);
  fs.renameSync(ledger + '.saved', ledger);
  credit.ledger_file = 'api-ledger.jsonl';
  assert.equal(status()[0].spentUSD, originalSpent);
  assert.equal(status()[1].spentUSD, 0);
  credit.stopAtUSD = 1;
  run('api', ['check', '--provider', 'old-pool'], 4);
  credit.stopAtUSD = 90;
  delete credit.ledger_file;
  config.state_dir = 'fresh';
  run('api', ['run', prompt, temp, '--provider', 'api']);
  assert.equal(status()[1].spentUSD, 0.25);
  assert.equal(status()[0].spentUSD, 0);
  const multiple = config.providers;
  config.providers = [second];
  assert.equal(status().spentUSD, 0.25); // removing the other pool must not reset api
  fs.mkdirSync(here('fresh', 'api.lock.1'));
  run('api', ['status'], 2); // conflicting named and legacy state needs an explicit choice
  config.providers = multiple;
  config.state_dir = 'state';
  config.providers.pop();
  credit.name = 'api';
  passed('Legacy credit ledger migration and ambiguous ownership refusal');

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
  passed('Credit refusal requeue');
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
  passed('Credential, redaction and accounting');

  const example = file => json(path.join('examples', file + '.json'));
  for (const file of ['claude-only', 'claude+codex', 'gemini-cli', 'ollama', 'openai-api-credit', 'aider']) {
    const setup = example(file);
    assert.equal(setup._comment.length, 3);
    for (const p of setup.providers) {
      if (p.accounts) p.accounts = ['one'];
      if (p.source === 'credit') assert.equal(p.enabled, false);
    }
    Object.assign(config, setup, { state_dir: 'example-state', model_aliases: setup.model_aliases ?? {} });
    const report = budget('status');
    if (['gemini-cli', 'aider'].includes(file)) assert.match(report, /\| 0% \| \d+%/);
  }
  const local = example('ollama').providers[0];
  local.command = local.command.replace('ollama run llama3.2', 'node echo.cjs');
  fs.writeFileSync(here('echo.cjs'), 'process.stdout.write(require("node:fs").readFileSync(0))');
  config.providers = [local];
  config.state_dir = 'state';
  config.shell = shell;
  budget(...add('local text'));
  await dispatch();
  const localResult = jobs('done').map(f => json(path.join(queue, 'done', f))).find(j => j.resource === 'ollama');
  assert.equal(read(localResult.result), 'Test');
  passed('Six example configs, daily job probe, local text wrapper and shell override');

  // The custom shell recognizes both the worker template and a private inner command.
  fs.writeFileSync(here('shell.cjs'), [
    'const [, , flag, command, , prompt, cwd] = process.argv;',
    'if (flag !== "--test") process.exit(1);',
    'if (command === "inner-command") process.stdin.pipe(process.stdout);',
    'else if (command.includes("examples/cli.mjs")) {',
    '  const args = ["examples/cli.mjs", cwd, prompt, "text", "inner-command"];',
    '  process.exitCode = require("node:child_process").spawnSync(process.execPath, args, {stdio:"inherit"}).status;',
    '} else process.exit(1);'
  ].join('\n'));
  config.shell = [process.execPath, here('shell.cjs'), '--test'];
  budget(...add('nested shell'));
  await dispatch();
  const nested = jobs('done').map(f => json(path.join(queue, 'done', f))).find(j => j.title === 'nested shell');
  assert.equal(nested.exit, '0');
  assert.equal(read(nested.result), 'Test');
  config.shell = shell;
  passed('CLI adapter uses the worker shell and its configured arguments');

  const guide = read('README.md').replaceAll('\r\n', '\n').split('## Plug in your own AI')[1].split('### Window rules')[0];
  const snippet = language => guide.split('```' + language + '\n')[1].split('```')[0];
  const mine = JSON.parse(snippet('json'));
  fs.writeFileSync(here('usage.mjs'), snippet('js'));
  fs.writeFileSync(here('usage.json'), JSON.stringify({ used: 12, limit: 10, reset }));
  const usage = runShell({ shell }, x => x, mine.usage_command,
    { cwd: here('state'), env: { ...env }, encoding: 'utf8' }, { root: temp + path.sep });
  assert.equal(usage.status, 0, usage.stderr);
  assert.equal(poolPace('mine', parseUsage(usage.stdout, mine), {}).state, 'wait');
  passed('README usage probe runs outside the repo root and caps over-limit usage');

  const responseTest = [
    'process.argv = ["node","mock","model","0.1","5","20"];',
    'globalThis.fetch = async (url, options) => {',
    '  const body = JSON.parse(options.body);',
    '  if (body.input !== "Test" || body.max_output_tokens !== 4096) throw Error("request");',
    '  return {ok:true, json:async()=>({status:"completed", usage:{input_tokens:10,output_tokens:2},',
    '    output:[{content:[{type:"output_text",text:"ok"}]}]})};',
    '};',
    'await import("./examples/openai-credit.mjs");'
  ].join('\n');
  const response = spawnSync(process.execPath, ['--input-type=module', '-e', responseTest],
    { input: 'Test', env: { ...env, OPENAI_API_KEY: 'mock-canary' }, encoding: 'utf8' });
  assert.equal(response.status, 0, response.stderr);
  assert.deepEqual(JSON.parse(response.stdout), { result: 'ok', total_cost_usd: 0.00009, is_error: false });
  passed('Offline HTTP runner with injected fetch');
  console.log(groups + ' groups passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
