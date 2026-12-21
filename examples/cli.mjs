// Normalize the final answer, keeping CLI diagnostics and intermediate events private.
import fs from 'node:fs';
import path from 'node:path';
import { runShell } from '../quota/platform.mjs';

const [, , cwd, prompt, tool, template] = process.argv;
const commands = {
  claude: 'claude -p --output-format json',
  codex: 'codex exec --json -',
  gemini: 'gemini -p "Follow the instructions from standard input." --output-format json',
  text: template?.replaceAll('@prompt', '{prompt}')
};

function answer(text) {
  if (tool === 'text') return text;
  if (tool === 'codex') {
    const events = text.trim().split(/\r?\n/).map(line => JSON.parse(line));
    return events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').at(-1)?.item.text;
  }
  const response = JSON.parse(text);
  if (!response.is_error && !response.error) return tool === 'gemini' ? response.response : response.result;
}

let lock;
try {
  if (tool === 'codex') {
    if (process.env.CODEX_ACCOUNT !== '1') throw new Error('Expected the default account');
    const base = process.env.BANJANG_LOCK_DIR;
    fs.mkdirSync(base, { recursive: true });
    const dir = path.join(base, 'acct1');
    fs.mkdirSync(dir);
    lock = dir;
    fs.writeFileSync(path.join(dir, 'pid'), String(process.pid));
  }
  const command = commands[tool];
  const shell = process.env.BANJANG_SHELL && JSON.parse(process.env.BANJANG_SHELL);
  const result = runShell({ shell }, exe => exe, command, {
    cwd, env: { ...process.env }, encoding: 'utf8', windowsHide: true,
    input: command.includes('{prompt}') ? '' : fs.readFileSync(prompt, 'utf8'),
    maxBuffer: 64 * 2 ** 20
  }, { prompt });
  if (result.error || result.status !== 0) throw new Error('CLI failed');
  const body = answer(result.stdout);
  if (typeof body !== 'string' || !body.trim()) throw new Error('Missing answer');
  console.log(JSON.stringify({ result: body }));
} catch {
  process.exitCode = 3;
} finally {
  if (lock) fs.rmSync(lock, { recursive: true });
}
