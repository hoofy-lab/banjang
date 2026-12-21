// Detached queue worker. Only the numeric exit marker crosses back to the scheduler.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config, root, outputDir, stateDir, providers, resolvePath, executable,
  cleanEnv, saveResult, runCredit } from './api.mjs';

function run(job) {
  const provider = providers.find(p => p.name === job.resource);
  if (!provider || provider.enabled === false || !/^[0-9a-f-]{36}$/.test(job.id)) return 2;
  const output = path.join(outputDir, job.id + '.md');
  if (provider.source === 'credit') return runCredit(job.prompt, job.workdir, output, provider.perCallUSD, true);

  const env = cleanEnv();
  if (provider.model_env && provider.model) env[provider.model_env] = provider.model;
  const slash = value => value.replaceAll('\\', '/');
  if (provider.accounts) {
    if (!provider.accounts[job.account - 1] || !provider.account_env) return 2;
    env[provider.account_env] = String(job.account);
    env.BANJANG_LOCK_DIR = slash(resolvePath(provider.lock_dir, stateDir));
    env.BANJANG_ORDER_FILE = slash(resolvePath(provider.order_file, stateDir));
  }
  const args = [slash(job.prompt), slash(job.workdir), job.title, slash(root), String(job.account ?? '')];
  const fields = { prompt: 1, workdir: 2, title: 3, root: 4, account: 5 };
  const command = provider.command.replace(/\{(\w+)\}/g, (match, key) =>
    Object.hasOwn(fields, key) ? '"$' + fields[key] + '"' : match);
  const result = spawnSync(executable(config.bash_path || 'bash'),
    ['--noprofile', '--norc', '-c', command, 'banjang', ...args], {
      encoding: 'utf8', env, windowsHide: true, timeout: 3600e3,
      stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 2 ** 20
    });
  if (result.error || result.status !== 0) return result.status || 3;
  return saveResult(JSON.parse(result.stdout), output) ? 0 : 3;
}

const file = process.argv[2];
const marker = file.slice(0, -5) + '.exit';
let code = 3;
try { code = run(JSON.parse(fs.readFileSync(file, 'utf8'))); }
catch { /* Discard provider and parser diagnostics. */ }
fs.writeFileSync(marker + '.tmp', String(code), { flag: 'wx' });
fs.renameSync(marker + '.tmp', marker);
process.exitCode = code;
