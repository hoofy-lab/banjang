#!/usr/bin/env node
// Run once per scheduler tick. Both status and dry refresh the usage snapshots.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { config as cfg, providers, stateDir, outputDir, root, resolvePath, cleanEnv,
  status as creditStatus, configPath, creditEnv, executable } from './api.mjs';

const now = Date.now();
const week = 7 * 86400e3;
const bash = executable(cfg.bash_path || 'bash');
const queue = path.join(stateDir, 'backlog');
const running = path.join(queue, 'running');
const done = path.join(queue, 'done');
for (const dir of [running, done]) fs.mkdirSync(dir, { recursive: true });
const log = message => fs.appendFileSync(path.join(stateDir, 'budget.log'),
  `${new Date().toISOString()} ${message}\n`);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const round = x => +x.toFixed(1);

function pace(provider, used, reset, window = week, extra = {}) {
  const { name } = provider;
  if (!Number.isFinite(used) || !reset || !(window > 0)) return { name, state: 'unknown', ...extra };
  if (reset < now) {
    used = 0;
    reset += window * Math.ceil((now - reset) / window);
  }
  const left = reset - now;
  const target = Math.round(Math.max(0, Math.min(1, 1 - left / window)) * 100);
  const delta = Math.round(used - target);
  const hoursLeft = round(left / 3600e3);
  const remain = 100 - used;
  let state = 'on-track';
  if (hoursLeft <= (cfg.finalHours ?? 30) && remain > 5) state = 'final';
  else if (delta > (cfg.band ?? 8)) state = 'ahead';
  else if (delta < -(cfg.band ?? 8)) state = 'spare';
  const perDay = round(remain / Math.max(left / 86400e3, 0.04));
  return { name, used: Math.round(used), target, delta, hoursLeft,
    resetsAt: new Date(reset).toISOString(), perDay, state, ...extra };
}

function shortWindow(row, used, reset) {
  if (Number.isFinite(used)) {
    row.fiveHourUsed = Math.round(used);
    if (reset > now && 100 - used < (cfg.fiveHourStopRemaining ?? 10)) row.state = 'wait';
  }
  return row;
}

function statusline(provider) {
  try {
    const { at, rate_limits: limits } = json(path.join(stateDir, 'claude-latest.json'));
    const { seven_day: weekly, five_hour: short } = limits;
    const row = pace(provider, weekly?.used_percentage, weekly?.resets_at * 1000, week,
      { seenAt: new Date(at).toISOString() });
    return shortWindow(row, short?.used_percentage, short?.resets_at * 1000);
  } catch { return { name: provider.name, state: 'unknown', note: 'No status line data yet' }; }
}

// Inspect the last 400 KB of each of the four newest account session logs.
function recentFiles(dir, depth = 0, files = []) {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) recentFiles(file, depth + 1, files);
      else if (entry.name.endsWith('.jsonl')) files.push({ file, ...fs.statSync(file) });
    }
  } catch {}
  return files;
}

function accountUsage(provider, home, index) {
  const name = provider.name + (index + 1);
  const files = recentFiles(resolvePath(provider.sessions_dir || 'sessions', resolvePath(home)))
    .sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 4);
  const idleMin = Math.round((now - (files[0]?.mtimeMs || 0)) / 60000);
  for (const { file, size } of files) {
    const buf = Buffer.alloc(Math.min(size, 400000));
    try {
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, buf.length, size - buf.length); }
      finally { fs.closeSync(fd); }
    } catch { continue; }
    const text = buf.toString();
    const pos = text.lastIndexOf('"rate_limits":{');
    if (pos < 0) continue;
    const match = /"primary":\{"used_percent":([\d.]+),"window_minutes":(\d+),"resets_at":(\d+)\},"secondary":\{"used_percent":([\d.]+),"window_minutes":(\d+),"resets_at":(\d+)\}/.exec(text.slice(pos, pos + 600));
    if (!match) continue;
    const row = pace({ ...provider, name }, +match[4], match[6] * 1000, match[5] * 60000, { idleMin });
    const short = match[3] * 1000 > now ? Math.round(+match[1]) : 0;
    return shortWindow(row, short, Infinity);
  }
  return { name, state: 'unknown', idleMin };
}

const probeResults = new Map();
function probe(provider) {
  const { name, usage_command: command } = provider;
  if (!command) return { name, state: 'unknown' };
  if (!probeResults.has(command)) {
    const result = spawnSync(bash, ['--noprofile', '--norc', '-c', command], {
      env: cleanEnv(), encoding: 'utf8', timeout: 60000, windowsHide: true
    });
    probeResults.set(command, result.stdout || '');
  }
  const text = probeResults.get(command);
  // A shared TSV probe may describe several pools in a single response.
  const filter = new RegExp(provider.usage_filter || '', 'i');
  let weekly, short;
  for (const line of text.split(/\r?\n/)) {
    const [pool, window, remaining, reset] = line.split('\t');
    if (!remaining || !filter.test(pool)) continue;
    const used = 100 - parseFloat(remaining);
    if (/weekly/i.test(window)) weekly = { used, reset: Date.parse(reset) || now + week };
    if (/five hour/i.test(window)) short = used;
  }
  if (!weekly) return { name, state: 'unknown' };
  return shortWindow(pace(provider, weekly.used, weekly.reset), short, Infinity);
}

function collect(p) {
  if (p.source === 'credit') return [creditStatus()];
  if (p.accounts) return p.accounts.map((home, i) => accountUsage(p, home, i));
  if (p.source === 'statusline') return [statusline(p)];
  return [probe(p)];
}

const ranks = { final: 0, spare: 1, 'on-track': 2, unknown: 3, ahead: 4,
  wait: 9, disabled: 9, expired: 9, exhausted: 9 };
const rank = row => ranks[row?.state] ?? 3;
const byDelta = (a, b) => (a.delta ?? 0) - (b.delta ?? 0);
const best = rows => [...rows].sort((a, b) => rank(a) - rank(b) || byDelta(a, b))[0];

function recommend(usage) {
  const result = {};
  for (const [task, order] of Object.entries(cfg.routing ?? {})) {
    const score = name => rank(best(usage.get(cfg.model_aliases?.[name] ?? name) || []));
    const usable = order.filter(name => score(name) < 9);
    // Keep configured precedence for on-track and unknown providers.
    const tier = name => score(name) === 3 ? 2 : score(name);
    result[task] = usable.length ? usable.sort((a, b) => tier(a) - tier(b)) : order;
  }
  for (const p of providers.filter(p => p.advice)) {
    const state = best(usage.get(p.name))?.state;
    result['_' + p.name] = ['ahead', 'wait'].includes(state) ? p.advice.save
      : ['spare', 'final'].includes(state) ? p.advice.spare : p.advice.normal;
  }
  return result;
}

function lockBusy(p, number, active) {
  if (active.some(j => j.resource === p.name && (!j.account || j.account === number))) return true;
  if (!p.lock_dir) return true;
  // The wrapper owns this directory from atomic mkdir through completion.
  try {
    fs.lstatSync(path.join(resolvePath(p.lock_dir, stateDir), 'acct' + number));
    return true;
  } catch (e) { return e.code !== 'ENOENT'; }
}

function processBusy(image) {
  try {
    const probe = cfg.process_probe ?? ['tasklist', '/NH', '/FO', 'CSV'];
    const [exe, ...args] = probe.map(s => s.replaceAll('{image}', () => image));
    const result = spawnSync(executable(exe), args, {
      encoding: 'utf8', env: cleanEnv(), windowsHide: true, timeout: 15000
    });
    if (result.error || result.status !== 0) return null;
    const names = result.stdout.trim().split(/\r?\n/).map(line => {
      const match = /^(?:"([^"]+)",|([^\s"]+)$)/.exec(line);
      return (match?.[1] || match?.[2])?.toLowerCase();
    });
    if (names.some(n => !n)) return null;
    return names.includes(image.toLowerCase());
  } catch { return null; }
}

function jobs(dir) {
  const list = [];
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const file = path.join(dir, name);
    try {
      // Project only the supported fields, including when reading older queue entries.
      const { id, title, prompt, workdir, resource, priority, created, account, startedAt, requestedAny } = json(file);
      list.push({ id, title, prompt, workdir, resource, priority, created, account, startedAt, requestedAny, file });
    } catch { log('Cannot read job'); }
  }
  return list;
}

function reap() {
  for (const { file, ...job } of jobs(running)) {
    const exitFile = file.slice(0, -5) + '.exit';
    if (!fs.existsSync(exitFile)) continue;
    const exit = fs.readFileSync(exitFile, 'utf8').trim();
    if (!/^\d{1,3}$/.test(exit)) continue;
    if (['4', '5'].includes(exit) && providers.some(p => p.name === job.resource && p.source === 'credit')) {
      if (job.requestedAny === true) job.resource = 'any';
      delete job.requestedAny;
      delete job.startedAt;
      delete job.account;
      fs.writeFileSync(path.join(queue, path.basename(file)), JSON.stringify(job), { flag: 'wx' });
      fs.unlinkSync(exitFile);
      fs.unlinkSync(file);
      log('Requeued credit job exit=' + exit);
      continue;
    }
    job.exit = exit;
    job.finishedAt = new Date().toISOString();
    if (exit === '0' && /^[0-9a-f-]{36}$/.test(job.id)) {
      const result = path.join(outputDir, job.id + '.md');
      if (fs.existsSync(result) && fs.lstatSync(result).isFile() &&
          path.dirname(fs.realpathSync(result)) === fs.realpathSync(outputDir)) job.result = result;
    }
    writeJson(path.join(done, path.basename(file)), job);
    fs.unlinkSync(file);
    fs.unlinkSync(exitFile);
    log('Finished job exit=' + exit);
  }
}

function start({ file, ...job }, provider, account) {
  const base = path.join(running, path.basename(file));
  const stem = base.slice(0, -5);
  const id = /^[0-9a-f-]{36}$/.test(job.id) ? job.id : randomUUID();
  const record = { ...job, id, resource: provider.name, account, startedAt: new Date().toISOString() };
  if (provider.source === 'credit' && (!job.resource || job.resource === 'any')) record.requestedAny = true;
  fs.writeFileSync(base, JSON.stringify(record), { flag: 'wx' });
  fs.unlinkSync(file);
  const env = { ...cleanEnv(), BANJANG_CONFIG: configPath };
  if (provider.source === 'credit') Object.assign(env, creditEnv());
  const child = spawn(process.execPath, [path.join(root, 'quota', 'worker.mjs'), base], {
    env, detached: true, stdio: 'ignore', windowsHide: true
  });
  child.on('error', () => fs.writeFileSync(stem + '.exit', '127'));
  child.unref();
  log('Started job ' + id);
}

function dispatch(usage, dry) {
  const free = os.freemem() / 2 ** 30;
  if (free < cfg.minFreeMemGB) return [`Only ${round(free)} GB free. Dispatch paused.`];
  const active = jobs(running);
  const images = new Set(providers.map(p => p.process_name).filter(Boolean));
  const busy = new Set();
  const actions = [];
  for (const image of images) {
    const detected = processBusy(image);
    if (detected !== false) busy.add(image);
    if (detected === null) actions.push('Process probe unavailable for ' + image + '. Dispatch paused for this image.');
  }
  let external = 0;
  for (const p of providers) {
    external += p.accounts?.filter((_, i) => lockBusy(p, i + 1, active)).length ?? 0;
    if (p.process_name && active.some(j => j.resource === p.name)) busy.add(p.process_name);
  }
  const slots = (cfg.maxExternalJobs ?? 3) - external - busy.size;
  const counts = new Map(providers.map(p => [p.name, active.filter(j => j.resource === p.name).length]));
  const want = row => ['final', 'spare'].includes(row?.state);
  const priority = p => rank(best(usage.get(p.name)));
  const order = [...providers].sort((a, b) => priority(a) - priority(b));
  const pending = jobs(queue).sort((a, b) => (a.priority ?? 5) - (b.priority ?? 5)
    || a.created.localeCompare(b.created));
  for (const job of pending) {
    for (const p of order) {
      if (job.resource && job.resource !== 'any' && job.resource !== p.name) continue;
      if (p.process_name && busy.has(p.process_name)) continue;
      if ((!p.command && p.source !== 'credit') || p.enabled === false) continue;
      const rows = usage.get(p.name);
      let account;
      if (p.accounts) {
        const available = [...rows].sort(byDelta).find(row => want(row)
          && !lockBusy(p, rows.indexOf(row) + 1, active) && row.idleMin >= (cfg.reserveIdleMin ?? 20));
        if (!available || slots <= 0) continue;
        account = rows.indexOf(available) + 1;
      } else {
        if (!want(rows[0])) continue;
        if (p.source === 'credit') {
          if (counts.get(p.name) >= rows[0].callSlots) continue;
        } else if (p.source === 'statusline') {
          if (counts.get(p.name)) continue;
        } else if (slots <= 0 || counts.get(p.name)) continue;
      }
      actions.push(`Assign ${dry ? job.title : job.id} -> ${p.name}${account ? ' account ' + account : ''}`);
      if (dry) break;
      start(job, p, account);
      // Fill credit slots independently. Start at most one other job per tick.
      if (p.source !== 'credit') return actions;
      counts.set(p.name, counts.get(p.name) + 1);
      break;
    }
  }
  return actions;
}

function save(usage, recommendations, actions) {
  const rows = [...usage.values()].flat();
  const at = new Date(now).toISOString();
  const resources = Object.fromEntries(rows.map(row => [row.name, row]));
  writeJson(path.join(stateDir, 'ledger.json'), { at, resources, recommend: recommendations, actions });
  const r = Object.fromEntries(rows.map(s => [s.name, [s.used, s.target, s.state]]));
  fs.appendFileSync(path.join(stateDir, 'history.jsonl'), JSON.stringify({ at, r }) + '\n');
  const marks = { ahead: '^', spare: 'v', final: '!', wait: '||', unknown: '?' };
  fs.writeFileSync(path.join(stateDir, 'pace-line.txt'), 'Budget ' + rows.map(s =>
    `${s.name} ${s.used ?? '?'}/${s.target ?? '?'}${marks[s.state] ?? ''}`).join(' '));
  for (const p of providers.filter(p => p.accounts && p.order_file)) {
    const accounts = usage.get(p.name);
    const order = [...accounts].sort(byDelta).map(row => accounts.indexOf(row) + 1);
    fs.writeFileSync(resolvePath(p.order_file, stateDir), order.join(' '));
  }
  const lines = ['# Weekly quotas', '', 'Updated ' + at, '',
    '| Resource | Used | Target | Delta | State | Reset in | Per day |', '|---|---|---|---|---|---|---|'];
  for (const s of rows) lines.push(`| ${s.name} | ${s.used ?? '-'}% | ${s.target ?? '-'}% | ${s.delta ?? '-'} | ${s.state} | ${s.hoursLeft ?? '-'}h | ${s.perDay ?? '-'}% |`);
  for (const s of rows.filter(s => s.stopAtUSD != null)) {
    lines.push('', `${s.name} credit: spent $${s.spentUSD}, stop $${s.stopAtUSD} of $${s.usd}, remaining $${s.remainUSD}.`
      + (s.perDayUSD != null ? ` Daily pace $${s.perDayUSD}.` : '') + (s.note ? ' ' + s.note : ''));
  }
  lines.push('', '## Provider order by task', '');
  for (const [task, order] of Object.entries(recommendations))
    lines.push(`- ${task.replace(/^_/, '')}: ${Array.isArray(order) ? order.join(' -> ') : order}`);
  lines.push('', '## Queue', '', `- Pending ${jobs(queue).length}, running ${jobs(running).length}`,
    ...actions.map(action => '- ' + action), '');
  const report = lines.join('\n');
  fs.writeFileSync(path.join(stateDir, 'BUDGET.md'), report);
  return report;
}

function add() {
  const args = {};
  for (let i = 3; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  if (!args.title || !args.prompt || !args.workdir) {
    console.error('Required: --title TITLE --prompt FILE --workdir DIR');
    process.exit(2);
  }
  if (args.env !== undefined) {
    console.error('Job environment overrides are not supported.');
    process.exit(2);
  }
  const created = new Date().toISOString();
  const id = randomUUID();
  const slug = [...args.title.replace(/[^\p{L}\p{N}]+/gu, '_')].slice(0, 30).join('');
  fs.writeFileSync(path.join(queue, id + '-' + slug + '.json'), JSON.stringify({
    id, title: args.title, prompt: path.resolve(args.prompt), workdir: path.resolve(args.workdir),
    resource: args.resource || 'any', priority: Number(args.priority || 5), created
  }), { flag: 'wx' });
  console.log('Queued:', id);
}

const mode = process.argv[2] || 'run';
if (mode === 'add') add();
else {
  const usage = new Map(providers.map(p => [p.name, collect(p)]));
  reap();
  const actions = ['run', 'dry'].includes(mode) ? dispatch(usage, mode === 'dry') : [];
  const report = save(usage, recommend(usage), actions);
  if (mode !== 'run') process.stdout.write(report);
  else if (actions.length) log(actions.join(' / '));
}
