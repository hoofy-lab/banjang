# banjang 1.1.2

Spread coding jobs across AI tools using the time and quota left in each window. Optionally spend prepaid credit or ask idle Claude Code sessions for a handoff before clearing them.

Unofficial community project. No affiliation with Anthropic or other providers.

## Compatibility

| Feature | Windows | macOS | Linux | AI tools |
|---|---|---|---|---|
| Job routing | Yes | Yes | Yes | Claude Code, Codex CLI, Gemini CLI, Ollama, aider or a command wrapper |
| Quota pacing | Yes | Yes | Yes | Claude status line, Codex logs, any JSON or TSV probe |
| Credit stop | Yes | Yes | Yes | Budget-aware CLI or HTTP runners, including Anthropic and OpenAI examples |
| Auto-`/clear` | Yes | No | No | Claude Code only |

**Auto-`/clear` (`watch/`) stays Windows + Claude Code only in v1.1.** Quota and routing use Node.js 18+ built-ins. Install and sign in to the CLIs you select. banjang installs no packages or scheduled tasks and leaves client settings alone.

## Quick start

Copy one [example](examples/) to `banjang.config.json` or point `BANJANG_CONFIG` at it. From the repo root, with Ollama running, a local model installed and a prompt in `prompt.md`, try these commands in PowerShell or a POSIX shell.

```sh
cp examples/ollama.json banjang.config.json
node quota/budget.mjs status
node quota/budget.mjs add --title review --prompt prompt.md --workdir .
node quota/budget.mjs dry
```

`status` and `dry` collect usage, reap workers and update reports. `dry` previews assignments without consuming slots. **`node quota/budget.mjs run` dispatches work**, as does omitting the mode. Repeat on a schedule you control. Check `BUDGET.md`, `budget.log` and `backlog/done` under state for progress and results.

| Config | Setup |
|---|---|
| [Claude only](examples/claude-only.json) | Connect Claude Code's status line to `node quota/statusline.mjs` using the full script path. |
| [Claude + Codex](examples/claude+codex.json) | Also populate the default Codex account's session logs. |
| [Gemini CLI](examples/gemini-cli.json) and [aider](examples/aider.json) | Adjust the daily allowance. These probes count jobs started here since midnight UTC, including failures. External usage is invisible. |
| [Ollama](examples/ollama.json) | Choose an installed model. `source: "unmetered"` skips quota checks for local work. |
| [OpenAI API credit](examples/openai-api-credit.json) | Verify rate ceilings, set dates and credentials, then opt in. |
| [Full config](banjang.config.example.json) | Includes watch settings, an Anthropic runner and external `ask-*.sh` wrappers you must supply or replace. |

## Plug in your own AI in 5 minutes

1. Save this as `usage.mjs` in the repo root. Put today's `used` count, positive `limit` and next `reset` in `usage.json` beside it, or replace the file read with your own data source.

```js
import fs from 'node:fs';
const { used, limit, reset } = JSON.parse(fs.readFileSync(new URL('./usage.json', import.meta.url), 'utf8'));
console.log(JSON.stringify({ windows: [
  { kind: 'daily', used_percent: Math.min(100, 100 * used / limit), resets_at: reset }
] }));
```

2. Add this pool to `providers`. Replace `my-cli` with your command. The bundled text adapter feeds it the prompt on stdin in the job directory and wraps stdout as `{"result":"..."}`.

```json
{
  "name": "mine",
  "usage_format": "json",
  "usage_command": "node {root}usage.mjs",
  "command": "node {root}examples/cli.mjs {workdir} {prompt} text \"my-cli\""
}
```

3. Run `node quota/budget.mjs status`. The report shows the limiting window and, when present, the five-hour window's remaining percentage and time to reset. `ledger.json` includes every window. Preview a queued job with `dry`.

### Window rules

- Each JSON window needs a `kind` of `5h`, `daily`, `weekly`, `monthly` or `custom`, numeric `used_percent` from 0 to 100 and `resets_at` as ISO-8601 or Unix **seconds**. `window_minutes` overrides the duration and is required for `custom`. Monthly defaults to 30 days. Supply the actual length for calendar cycles.
- TSV is the default. Print tab-separated pool, window, **remaining** percent and reset. Use `Five Hour`, `Weekly`, `Daily`, `Monthly` or minutes such as `90m`. `usage_filter` is a case-insensitive pool regex. Failed or invalid probes yield `unknown` and block dispatch.
- TSV rows with blank remaining values are skipped. Labels containing `Five Hour` or `Weekly` still work. For those windows, a missing or relative reset defaults to five hours or one week from the probe.
- Target usage is the elapsed percentage of each window. The strictest state wins, from `wait` through `ahead`, `on-track`, `spare` and `final`. Ties use the largest used-minus-target gap. A full window or less than `fiveHourStopRemaining` (10%) left in a five-hour window triggers `wait`. `band` defaults to 8 percentage points. The final period defaults to `finalHours` (30), scaled proportionally for windows shorter than a week.

## Routing and configuration

- Give providers unique names. `routing` maps tasks to ordered recommendations. `model_aliases` maps labels to providers sharing a quota. Queue jobs use `--resource NAME` or `any` (default) and `--priority N` (default 5, lower first). Only `spare` or `final` pools dispatch. Each tick can fill credit slots and start one other job.
- `shell` selects an executable or argument array such as `["sh","-c"]` for probes, workers and the bundled CLI adapter. Windows accepts Git Bash, MSYS or Cygwin Bash and falls back to `cmd /c` if Bash is missing or resolves to WSL. macOS and Linux use `sh -c`. Legacy `bash_path` still works. Match command syntax to your shell.
- `minFreeMemGB` pauses dispatch below the configured GiB threshold. Linux uses `MemAvailable` when available. On macOS, free memory can exclude reclaimable cache. Omit the setting or use `0` on macOS when adapting the full example.
- `process_name` checks for a busy tool. `process_probe` defaults to `tasklist /NH /FO CSV` on Windows and `ps -A -o comm=` elsewhere. Overrides are executable arrays with optional `{image}`. Failed probes block affected jobs.
- `command` and `usage_command` are trusted shell code. Leave placeholders unquoted. Jobs support `{prompt}` (file), `{workdir}`, `{title}`, `{account}` and `{root}`. Probes support `{root}` and `{state}`. Wrappers must exit 0 and print one JSON object with a string `result`. Child environments drop unrelated credentials and proxies.
- `state_dir` defaults to `~/.banjang/state` and `output_dir` to `out` under state. Keep prompts, state, results and credentials private. See [configuration details](README_DRAFT_NOTES.md) and [account locks](TESTING.md#provider-setup).

## Optional prepaid credit

Omit credit entries to turn spending off. Each `source: "credit"` needs `enabled: true`, its own `runner`, `usd` balance, `stopAtUSD`, `perCallUSD` and `expiresAt`. Set `startedAt` on top-up or it defaults to 30 days before expiry. Use ISO timestamps with time zones. Give providers distinct `ledger_file` paths under state. If upgrading from a single legacy pool, set `"ledger_file": "api-ledger.jsonl"` on the original pool before adding others, regardless of its name.

```sh
node quota/api.mjs status
node quota/api.mjs check --provider openai
node quota/api.mjs run prompt.md . --provider openai
```

`status` returns one object for a single provider or an array otherwise. `check [usd]` reserves nothing. **`run` can incur charges.** Select `--provider NAME` for checks and runs with multiple providers. `API_MAX_USD` overrides the direct call limit. Direct calls enforce the stop and dates independently of pacing.

The runner is a direct executable array with `{model}`, `{limit}` and `{root}` substitutions. It reads stdin and returns `result` and numeric `total_cost_usd`. Choose `credential_source` explicitly (`file`, `env`, `cli` or `none` for self-managed authentication). Never put secrets in templates.

banjang refuses reservations that would take committed plus pending charges past the stop. Missing cost consumes the reservation. An overrun records the full charge and blocks further calls pending [reconciliation](TESTING.md#prepaid-credit-and-recovery). **Enforce the cap at the provider too.** An external runner can exceed its reservation and in-flight requests may still incur charges.

## Windows watch

Use Windows PowerShell 5.1 and one dedicated interactive console per project. Review the scripts and the full config's `autoclear` settings first.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File watch/auto-clear.ps1 -DryRun
```

A dry run logs decisions and sends nothing. Live runs ask for a handoff and require a fresh `.claude/clear-ready` containing the current session ID alone. A matching `.claude/clear-wait` can defer clearing. `OFF` in the watch log directory or `.claude/no-auto-clear` in the project stops both watchers. Keystroke delivery can race with user input. Read the [watch contract](TESTING.md#watch-contract) before enabling it.

[Offline tests](TESTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE) · [Support development](https://github.com/sponsors/hoofy-lab)
