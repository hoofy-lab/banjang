// Detached queue worker. Only the numeric exit marker crosses back to the scheduler.
import fs from 'node:fs';
import path from 'node:path';
import { config, root, outputDir, stateDir, providers, resolvePath, executable,
  cleanEnv, saveResult, creditAccounts } from './api.mjs';
import { runShell, selectShell } from './platform.mjs';

function run(job) {
  const provider = providers.find(p => p.name === job.resource);
  if (!provider || provider.enabled === false || !/^[0-9a-f-]{36}$/.test(job.id)) return 2;
  const output = path.join(outputDir, job.id + '.md');
  if (provider.source === 'credit')
    return creditAccounts.get(provider.name).runCredit(job.prompt, job.workdir, output, provider.perCallUSD, true);

  const env = cleanEnv();
  if (provider.model_env && provider.model) env[provider.model_env] = provider.model;
  const slash = value => process.platform === 'win32' ? value.replaceAll('\\', '/') : value;
  if (provider.accounts) {
    if (!provider.accounts[job.account - 1] || !provider.account_env) return 2;
    env[provider.account_env] = String(job.account);
    env.BANJANG_LOCK_DIR = slash(resolvePath(provider.lock_dir, stateDir));
    if (provider.order_file) env.BANJANG_ORDER_FILE = slash(resolvePath(provider.order_file, stateDir));
  }
  if (config.shell ?? config.bash_path) {
    const [exe, ...flags] = selectShell(config, process.platform);
    env.BANJANG_SHELL = JSON.stringify([executable(exe), ...flags]);
  }
  const result = runShell(config, executable, provider.command, {
    encoding: 'utf8', env, windowsHide: true, timeout: 3600e3,
    stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 2 ** 20
  }, { prompt: job.prompt, workdir: job.workdir, title: job.title, root, account: String(job.account ?? '') });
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
