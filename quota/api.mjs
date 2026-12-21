#!/usr/bin/env node
// Shared configuration and prepaid credit runner. Only the runner receives credentials.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export function resolvePath(value, base = configDir) {
  return path.resolve(base, value.replace(/^~(?=[\\/]|$)/, () => os.homedir()));
}
export const configPath = resolvePath(process.env.BANJANG_CONFIG || path.join(root, 'banjang.config.json'), process.cwd());
const configDir = path.dirname(configPath);
export function executable(value) {
  return /[\\/]/.test(value) ? resolvePath(value) : value;
}
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    console.error('Cannot read banjang.config.json. Check BANJANG_CONFIG and JSON syntax.');
    process.exit(2);
  }
}
export const config = loadConfig();
export const stateDir = resolvePath(config.state_dir || '~/.banjang/state');
export const outputDir = config.output_dir ? resolvePath(config.output_dir) : path.join(stateDir, 'out');
export const providers = config.providers ?? [];
const credits = providers.filter(p => p.source === 'credit');
function configError(message) {
  console.error(message);
  process.exit(2);
}
if (providers.some(p => typeof p.name !== 'string' || !p.name.trim()) ||
    new Set(providers.map(p => p.name)).size !== providers.length)
  configError('Configure unique, nonempty provider names.');

const maximum = config.apiMaxConcurrent ?? 1;

// No shell startup hooks, arbitrary job variables or ambient provider credentials.
const systemNames = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH']);
export function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => systemNames.has(name.toUpperCase())));
}

function validName(name) {
  return typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name) &&
    !systemNames.has(name.toUpperCase()) && !/^(NODE_|BASH_ENV$|ENV$|BANJANG_CONFIG$)/i.test(name);
}

// Only a direct Node credit worker can receive an explicitly selected input variable.
export function creditEnv(credit) {
  const name = credit.key_env;
  if (credit.credential_source === 'env' && validName(name) && process.env[name])
    return { [name]: process.env[name] };
  return {};
}

function credentials(credit) {
  if (credit.credential_source === 'none') return {};
  if (!validName(credit.credential_env)) return null;
  try {
    let value;
    switch (credit.credential_source) {
      case 'file':
        value = fs.readFileSync(resolvePath(credit.keyFile), 'utf8').trim();
        break;
      case 'env':
        value = creditEnv(credit)[credit.key_env]?.trim();
        break;
      case 'cli': {
        const [exe, ...args] = credit.auth_command;
        const result = spawnSync(executable(exe), args, {
          encoding: 'utf8', env: cleanEnv(), windowsHide: true, timeout: 60000
        });
        if (result.error || result.status !== 0 || !credit.token_pattern) return null;
        value = result.stdout.trim();
        if (!new RegExp('^(?:' + credit.token_pattern + ')$').test(value)) return null;
        break;
      }
      default: return null;
    }
    if (!value || value.length > 8192 || /[\s\x00-\x1f]/.test(value)) return null;
    return { [credit.credential_env]: value };
  } catch { return null; }
}

// Only structured, successful responses have a publishable body. Never persist diagnostics.
export function saveResult(response, output, auth = {}) {
  if (response?.is_error || typeof response?.result !== 'string') return false;
  let body = response.result;
  for (const value of Object.values(auth)) {
    const bytes = Buffer.from(value);
    for (const form of [value, encodeURIComponent(value), bytes.toString('base64'),
      bytes.toString('base64url'), bytes.toString('hex')]) {
      const normalized = form.replace(/[-_./\s]+/g, '');
      const escaped = [...(normalized.length >= 6 ? normalized : form)].map(c => c.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'));
      body = body.replace(new RegExp(escaped.join('[\\s_./-]*'), 'gi'), '[redacted]');
    }
  }
  body = body.replace(/(?:bearer\s+|(?:api[-_ ]?key|password|passwd|secret|token|credential|authorization)["']?\s*[:=]\s*)[^\r\n]+/gi, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ)[\w.+/=-]{6,}/gi, '[redacted]');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(output, body, { flag: 'wx' });
  return true;
}

// v0.1 used this ledger for every single-provider installation, regardless of name.
const legacyLedger = path.join(stateDir, 'api-ledger.jsonl');
const ledgerKey = file => file.toLowerCase();
const implicit = credits.filter(p => !p.ledger_file);
const claimsLegacy = credits.some(p => p.ledger_file &&
  ledgerKey(resolvePath(p.ledger_file, stateDir)) === ledgerKey(legacyLedger));
const stateFiles = implicit.length && fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : [];
const unassignedLegacy = !claimsLegacy &&
  stateFiles.some(n => /^api(?:-ledger\.jsonl$|\.accounting$|\.lock\.)/i.test(n));
if (unassignedLegacy && implicit.length > 1)
  configError('Set ledger_file on the original provider to api-ledger.jsonl before adding providers.');

function ledgerFor(credit) {
  if (credit.ledger_file) return resolvePath(credit.ledger_file, stateDir);
  const file = 'credit-' + encodeURIComponent(credit.name) + '.jsonl';
  const hasNamed = stateFiles.some(n => n === file || n === file + '.accounting' || n.startsWith(file + '.lock.'));
  if (unassignedLegacy && hasNamed)
    configError('Both legacy and named credit state exist. Set ledger_file explicitly.');
  // Fresh multi-provider setups must not create an ambiguous legacy ledger.
  if (unassignedLegacy || (credits.length === 1 && credit.name === 'api' && !hasNamed)) return legacyLedger;
  return path.join(stateDir, file);
}

function createAccount(credit, ledger) {
  const directory = path.dirname(ledger);
  const prefix = ledgerKey(ledger) === ledgerKey(legacyLedger) ? 'api' : path.basename(ledger);
  const gate = path.join(directory, prefix + '.accounting');
  const lockPrefix = prefix + '.lock.';

  function creditWindow() {
    const end = Date.parse(credit.expiresAt);
    const start = credit.startedAt ? Date.parse(credit.startedAt) : end - 30 * 86400e3;
    return { start, end };
  }

  function spent() {
    const { start, end } = creditWindow();
    try {
      const lines = fs.readFileSync(ledger, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.reduce((sum, line) => {
        const { at, usd } = JSON.parse(line);
        const time = typeof at === 'string' ? Date.parse(at) : NaN;
        if (!Number.isFinite(time) || !Number.isFinite(usd) || usd < 0) return NaN;
        return time >= start && time < end ? sum + usd : sum;
      }, 0);
    } catch (error) {
      return error.code === 'ENOENT' ? 0 : NaN;
    }
  }

  function status(auth = credit.enabled === true && credentials(credit), limit = credit.perCallUSD) {
    const used = spent();
    const out = {
      name: credit.name, usd: credit.usd, spentUSD: +used.toFixed(2),
      stopAtUSD: credit.stopAtUSD, remainUSD: +(credit.stopAtUSD - used).toFixed(2)
    };
    const disabled = note => ({ ...out, state: 'disabled', note });
    if (credit.enabled !== true) return disabled('Credit runner disabled');
    if (!Array.isArray(credit.runner) || !credit.runner.length || !credit.runner.every(arg => typeof arg === 'string'))
      return disabled('Invalid runner');
    if (!auth) return disabled('No valid credentials available');
    if (!Number.isSafeInteger(maximum) || maximum < 1) return disabled('Invalid slot count');
    try {
      const { names, reserved, largest } = accounting(reservations);
      if (names.length >= callSlots(used, Math.max(largest, limit)) ||
          (reserved > 0 && used + reserved + limit > credit.stopAtUSD))
        return disabled('Credit reserved by active calls');
    } catch (e) { return disabled(e.code === 'EBUSY' ? 'Accounting busy, retry later' : 'Credit reservations need reconciliation'); }
    if (!Number.isFinite(used)) return disabled('Cannot read credit ledger');
    if (![credit.stopAtUSD, credit.perCallUSD].every(n => Number.isFinite(n) && n > 0))
      return disabled('Invalid credit limits');
    const { start, end } = creditWindow();
    if (!(start < end)) return disabled('Set a valid credit window');
    const now = Date.now();
    if (now < start) return disabled('Credit window has not started');
    if (now >= end) return { ...out, state: 'expired' };
    if (used + limit > credit.stopAtUSD) return { ...out, state: 'exhausted' };
    const elapsed = Math.max(0, (now - start) / (end - start));
    const usedPct = Math.round(used / credit.stopAtUSD * 100);
    const target = Math.round(elapsed * 100);
    const delta = usedPct - target;
    const hoursLeft = +((end - now) / 3600e3).toFixed(1);
    const band = config.band ?? 8;
    let state = 'on-track';
    if (hoursLeft <= (config.finalHours ?? 30) * 2 && out.remainUSD > credit.perCallUSD) state = 'final';
    else if (delta > band) state = 'ahead';
    else if (delta < -band) state = 'spare';
    const perDayUSD = +(out.remainUSD / Math.max((end - now) / 86400e3, 0.04)).toFixed(2);
    return { ...out, callSlots: callSlots(used, limit), used: usedPct, target, delta, hoursLeft, resetsAt: new Date(end).toISOString(),
      perDay: +(perDayUSD / credit.stopAtUSD * 100).toFixed(1), perDayUSD, state };
  }

  function check(limit, current = status(undefined, limit)) {
    if (['disabled', 'expired', 'exhausted'].includes(current.state))
      return [false, `Credit unavailable: ${current.note || current.state}`];
    if (!Number.isFinite(limit) || limit <= 0 || !(spent() + limit <= credit.stopAtUSD))
      return [false, 'Invalid call limit or credit stop would be exceeded'];
    return [true, `Spent $${current.spentUSD}, stop $${credit.stopAtUSD}, call limit $${limit}`];
  }

  // Serialize only reservation changes and ledger commits, never paid execution.
  function accounting(action) {
    fs.mkdirSync(directory, { recursive: true });
    for (let i = 0; ; i++) {
      try { fs.mkdirSync(gate); break; }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (i >= 40) throw Object.assign(new Error('Accounting busy'), { code: 'EBUSY' });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    try { return action(); }
    finally { fs.rmdirSync(gate); }
  }

  function callSlots(used, limit) {
    return credit.stopAtUSD - used < maximum * limit ? 1 : maximum;
  }

  function reservations() {
    let reserved = 0, largest = 0;
    // Include older slots even if the configured concurrency was reduced.
    const names = fs.readdirSync(directory).filter(n => n.toLowerCase().startsWith(lockPrefix.toLowerCase()));
    for (const name of names) {
      const dir = path.join(directory, name);
      const amount = Number(fs.readFileSync(path.join(dir, 'usd'), 'utf8'));
      const owner = Number(fs.readFileSync(path.join(dir, 'owner'), 'utf8'));
      if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(owner) || owner <= 0)
        throw new Error('Damaged credit reservation');
      process.kill(owner, 0);
      reserved += amount;
      largest = Math.max(largest, amount);
    }
    return { names, reserved, largest };
  }

  function reserve(limit) {
    return accounting(() => {
      const { names, reserved, largest } = reservations();
      const used = spent();
      const { start, end } = creditWindow();
      const now = Date.now();
      if (!(now >= start && now < end)) return { error: 'Outside credit window', code: 4 };
      if (names.length >= callSlots(used, Math.max(largest, limit)))
        return { error: 'No credit slots available', code: 5 };
      if (!(used + reserved + limit <= credit.stopAtUSD))
        return { error: 'Pending calls would exceed the credit stop', code: 4 };
      let number = 1;
      while (names.includes(lockPrefix + number)) number++;
      const slot = path.join(directory, lockPrefix + number);
      fs.mkdirSync(slot);
      fs.writeFileSync(path.join(slot, 'usd'), String(limit));
      fs.writeFileSync(path.join(slot, 'owner'), String(process.pid));
      return { slot, at: new Date(now).toISOString() };
    });
  }

  function settle(slot, entry, limit) {
    accounting(() => {
      // A failed commit or an overrun leaves the original limit for reconciliation.
      fs.renameSync(path.join(slot, 'usd'), path.join(slot, 'unresolved'));
      const fd = fs.openSync(ledger, 'a');
      try {
        fs.writeFileSync(fd, JSON.stringify(entry) + '\n');
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      if (entry.usd <= limit) fs.rmSync(slot, { recursive: true });
    });
  }

  function runCredit(prompt, workdir, output, limit = credit.perCallUSD, queued = false) {
    const auth = credit.enabled === true && credentials(credit);
    const [ok, message] = check(limit, status(auth, limit));
    if (!ok) { console.error(message); return 4; }
    const input = fs.readFileSync(prompt, 'utf8');
    fs.mkdirSync(outputDir, { recursive: true });
    const model = credit.model ?? '';
    const fields = { model, limit: String(limit), root };
    const [exe, ...args] = credit.runner.map(arg =>
      arg.replace(/\{(model|limit|root)\}/g, (_, key) => fields[key]));
    let reservation;
    try { reservation = reserve(limit); }
    catch (e) {
      console.error(e.code === 'EBUSY' ? 'Accounting busy, retry later' : 'Reconcile credit reservations');
      return 4;
    }
    if (reservation.error) { console.error(reservation.error); return reservation.code; }
    const { slot } = reservation;
    const result = spawnSync(executable(exe), args, {
      cwd: workdir, env: { ...cleanEnv(), ...auth }, input, encoding: 'utf8',
      maxBuffer: 64 * 2 ** 20, windowsHide: true, timeout: 3600e3
    });
    if (result.error && !result.pid && ['ENOENT', 'EACCES', 'EPERM', 'ENOEXEC', 'EINVAL', 'ENOTDIR', 'E2BIG']
      .includes(result.error.code)) {
      // Withdraw only our uncharged slot atomically, even if the gate is busy.
      // A concurrent reader either counts it or fails closed while reading it.
      const cancelled = path.join(directory, 'cancelled-' + randomUUID());
      fs.renameSync(slot, cancelled);
      fs.rmSync(cancelled, { recursive: true });
      console.error('Runner could not start. No charge recorded.');
      return 3;
    }
    let response;
    try { response = JSON.parse(result.stdout); } catch {}
    const cost = response?.total_cost_usd;
    const estimated = !Number.isFinite(cost) || cost < 0;
    const usd = estimated ? limit : cost;
    try {
      settle(slot, { at: reservation.at, usd, estimated, model,
        out: path.basename(output), exit: result.status }, limit);
      if (usd > limit) console.error('Call exceeded its reservation. Reconcile before retrying.');
    } catch {
      console.error('Accounting failed. Reconcile the retained reservation before retrying.');
      // Never requeue a possibly charged call as a pre-launch refusal.
      return queued ? 3 : 4;
    }
    if (result.error || result.status !== 0 || !saveResult(response, output, auth)) return 3;
    console.log(output);
    return 0;
  }

  return { status, check, runCredit };
}

export const creditAccounts = new Map();
const ledgers = new Set();
for (const credit of credits) {
  const ledger = ledgerFor(credit);
  const key = ledgerKey(ledger);
  if (ledgers.has(key)) configError('Credit providers must use separate ledgers.');
  ledgers.add(key);
  creditAccounts.set(credit.name, createAccount(credit, ledger));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const index = args.indexOf('--provider');
  const selected = index === -1 ? undefined : args.splice(index, 2)[1];
  const [mode, first, dir] = args;
  const credit = index === -1 && credits.length === 1 ? credits[0] : credits.find(p => p.name === selected);
  const account = creditAccounts.get(credit?.name);
  try {
    if (mode === 'status' && index === -1 && !account) {
      console.log(JSON.stringify([...creditAccounts.values()].map(a => a.status()), null, 2));
    } else if (!credits.length && index === -1 && ['check', 'run'].includes(mode)) {
      console.log('Credit unavailable: no credit providers configured');
      process.exitCode = 4;
    } else if (!account) {
      console.error('Select a configured credit provider with --provider NAME.');
      process.exitCode = 2;
    } else if (mode === 'status') console.log(JSON.stringify(account.status(), null, 2));
    else if (mode === 'check') {
      const [ok, message] = account.check(Number(first || credit.perCallUSD));
      console.log(message);
      process.exitCode = ok ? 0 : 4;
    } else if (mode === 'run' && first) {
      process.exitCode = account.runCredit(path.resolve(first), path.resolve(dir || '.'),
        path.join(outputDir, 'api-' + randomUUID() + '.md'), Number(process.env.API_MAX_USD || credit.perCallUSD));
    } else {
      console.error('Usage: api.mjs [--provider NAME] status | check [usd] | run <prompt> [workdir]');
      process.exitCode = 2;
    }
  } catch {
    console.error('Credit runner failed. Check configuration, input and state files.');
    process.exitCode = 3;
  }
}
