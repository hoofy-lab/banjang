import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function availableMemory(platform = process.platform, read = fs.readFileSync, fallback = os.freemem) {
  if (platform === 'linux') {
    try {
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(read('/proc/meminfo', 'utf8'));
      if (match) return Number(match[1]) * 1024;
    } catch { /* procfs may be unavailable. */ }
  }
  return fallback();
}

export function defaultProbe(platform = process.platform) {
  return platform === 'win32' ? ['tasklist', '/NH', '/FO', 'CSV'] : ['ps', '-A', '-o', 'comm='];
}

export function probeBusy(stdout, image, platform = process.platform) {
  const names = stdout.trim().split(/\r?\n/).map(line => {
    const value = line.trim();
    if (value.startsWith('"')) return /^"([^"]+)",/.exec(value)?.[1]?.toLowerCase();
    if (platform !== 'win32') return path.posix.basename(value).toLowerCase();
    return /^[^\s"]+$/.test(value) ? value.toLowerCase() : null;
  });
  return names.some(n => !n) ? null : names.includes(image.toLowerCase());
}

// WSL bash can run commands but cannot use the Windows paths passed to workers.
export function hasWindowsBash(env, spawn = spawnSync) {
  const test = spawn('bash', ['--noprofile', '--norc', '-c', 'uname -s'],
    { env, windowsHide: true, timeout: 5000, encoding: 'utf8' });
  return test.status === 0 && /^(MINGW|MSYS|CYGWIN)/.test(test.stdout);
}

export function selectShell(config, platform, hasBash) {
  const selected = config.shell ?? config.bash_path;
  if (Array.isArray(selected)) return selected;
  const exe = selected || (platform === 'win32' ? (hasBash() ? 'bash' : 'cmd') : 'sh');
  if (isCmd(exe)) return [exe, '/d', '/v:off', '/s', '/c'];
  return /(?:^|[\\/])bash(?:\.exe)?$/i.test(exe) || (!config.shell && config.bash_path)
    ? [exe, '--noprofile', '--norc', '-c'] : [exe, '-c'];
}

const isCmd = exe => /(?:^|[\\/])cmd(?:\.exe)?$/i.test(exe);

// Windows argv parsing consumes pairs of backslashes before a closing quote.
export function cmdValue(key, value) {
  if (/["\r\n]/.test(value)) throw new Error('Unsafe cmd argument');
  return key === 'title' ? value.replace(/\\+$/, tail => tail + tail) : value.replace(/\\$/, '/');
}

// Pass job values separately from trusted shell code, including on cmd.exe.
export function runShell(config, executable, template, options, fields = {}) {
  const [exe, ...flags] = selectShell(config, process.platform, () => hasWindowsBash(options.env));
  const cmd = isCmd(exe);
  const keys = Object.keys(fields);
  const args = keys.map(key => process.platform === 'win32' && key !== 'title'
    ? fields[key].replaceAll('\\', '/') : fields[key]);
  const command = template.replace(/\{(\w+)\}/g, (match, key) => {
    if (!Object.hasOwn(fields, key)) return match;
    if (cmd) {
      const value = cmdValue(key, fields[key]);
      if (!value) return '""';
      options.env['BANJANG_ARG_' + key] = value;
      return '"%BANJANG_ARG_' + key + '%"';
    }
    return '"${' + (keys.indexOf(key) + 1) + '}"';
  });
  if (cmd) return spawnSync(executable(exe), [...flags, '"' + command + '"'],
    { ...options, windowsVerbatimArguments: true });
  return spawnSync(executable(exe), [...flags, command, 'banjang', ...args], options);
}
