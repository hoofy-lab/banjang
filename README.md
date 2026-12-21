# banjang

Windows tools that spread your weekly AI-tool allowances evenly and clear idle Claude Code sessions cooperatively.

![Windows](https://img.shields.io/badge/platform-Windows-0078D6) ![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-339933) ![PowerShell 5.1](https://img.shields.io/badge/PowerShell-5.1-5391FE) ![License: MIT](https://img.shields.io/badge/license-MIT-blue)

> **Unofficial community tool. Not affiliated with, endorsed by or sponsored by Anthropic.** "Claude Code" is named only to describe what banjang works with.

> **What running it changes.** banjang has no installer. It does not edit Claude Code settings and does not register scheduled tasks; you decide whether to wire the status line and which scheduler runs the scripts. When you run it, it writes private state and results under `~/.banjang/` by default (`state_dir`, `output_dir`). Queued jobs run the external CLIs you configured, which spend those tools' allowances. The watch scripts type text into a console window.

banjang has two parts:

- **quota** compares each provider's weekly usage with the time elapsed in its window and recommends where the next job should go. An optional queue holds jobs until a provider has room.
- **watch** asks an idle Claude Code session to write a handoff note, then sends `/clear` only after the session confirms it is safe, and nudges it to resume.

## Install in 3 lines

```powershell
git clone https://github.com/hoofy-lab/banjang.git
cd banjang
Copy-Item banjang.config.example.json banjang.config.json
```

Edit `banjang.config.json` (it is git-ignored; set `bash_path` to your Git Bash executable, see [Common pitfalls](#common-pitfalls)), then try it without dispatching anything:

```powershell
node quota/budget.mjs status
node quota/budget.mjs dry
powershell -NoProfile -ExecutionPolicy Bypass -File watch/auto-clear.ps1 -DryRun
```

Only `node quota/budget.mjs run` (also the default with no argument) dispatches jobs. `status` and `dry` still collect usage, reap finished jobs and rewrite the state and report files; `dry` lists possible assignments without using slots, so it can show more jobs than one `run` would start. See [Prerequisites](#prerequisites) first: the example config references external tools you must install and sign in to yourself.

## Features

### quota

- **Pace per provider.** Weekly and credit pacing use the elapsed-window percentage and the full limits. A provider's state is `ahead`, `on-track`, `spare`, `final`, `wait` or `unknown`. Optional `advice.save` (ahead or waiting), `advice.spare` (spare or final) and `advice.normal` (everything else) are shown per provider; supply all three if you use advice. `band` (default 8) is the tolerance in percentage points and `finalHours` (default 30) the final window before reset; prepaid credit uses twice `finalHours`.
- **Short-window hold.** `fiveHourStopRemaining` (default 10) puts a provider on hold when less than that percentage remains in an active five-hour window.
- **Routing.** `routing` lists providers in order per task type (`research`, `code`, `draft`, `review`, `visual`, `explore`, `design` in the example). `model_aliases` (`light`, `standard`, `advanced`) keep distinct recommendations while sharing one provider's usage.
- **Queue.** `node quota/budget.mjs add --title <title> --prompt <file> --workdir <dir>` queues a job (`--title`, `--prompt` and `--workdir` are required). Optional `--resource` is an exact provider name or `any` (default); `--priority` defaults to 5, lower numbers first, older jobs first on ties. `--env` is rejected, and adding only queues. `quota/worker.mjs` is internal: it runs one queued job, saves a filtered result and writes a numeric exit marker for the next tick. Jobs live under `backlog`, `backlog/running` and `backlog/done` in the state directory.
- **Dispatch limits.** `maxExternalJobs` (default 3), `minFreeMemGB` (no floor when omitted) and `reserveIdleMin` (default 20) bound dispatch. `run` starts at most one non-credit job per tick. Only providers in the `spare` or `final` state can start queued jobs. A process probe that cannot tell whether a tool is running blocks dispatch for it. Unknown usage cannot start a job.
- **Account coordination.** Providers with several account homes are selected through `account_env`; wrappers share a lock directory and an advisory order file (contract in [TESTING.md](TESTING.md)). Account providers need `lock_dir`, `order_file` and `account_env` to be dispatched; their `sessions_dir` defaults to `sessions` inside each account home.
- **Prepaid credit (off by default, but exactly one credit entry is required).** A reserved-spend ledger, `stopAtUSD`, `perCallUSD`, a credit window (`startedAt`/`expiresAt`) and an explicit credential source. `node quota/api.mjs status` prints credit JSON; `check [usd]` tests eligibility without reserving; `run <prompt> [workdir]` makes a direct, potentially paid call (limit `perCallUSD`, or `API_MAX_USD` if set). Direct calls obey the credit window and stop independently of queue pacing. `apiMaxConcurrent` defaults to 1 (the example sets 3).
- **Status line.** `quota/statusline.mjs` reads Claude Code status JSON on stdin, caches only validated quota percentages and reset times, and prints a line such as `<model> | 5h <n>% | week <n>%` plus the pace line when one exists.

### watch

- **`watch/auto-clear.ps1`** requests a handoff from idle sessions over a token threshold, and on later ticks also sends the clear command and the resume prompt. Parameters: `-DryRun`, `-Threshold` (default 140000), `-IdleMin` (3), `-TimeoutMin` (40).
  Two idle checks: idle 3 min (`-IdleMin`) → request handoff; matching `ready` signal + idle 1 min → send `/clear`. A request with no decision expires after `-TimeoutMin`. `-DryRun` logs decisions only: it sends nothing, saves no request and does not advance through clear and resume, so it cannot exercise that sequence (use the mock test in [TESTING.md](TESTING.md)).
- **`watch/clear-peer.ps1`** waits until a specific `-TargetPid` has given consent for the current session, then sends the clear command and attempts resume. `-WaitMin` defaults to 15. It has **no dry run** and sends no initial request. Exit 1 = blocked, 2 = timeout, 3 = delivery or transition did not complete.
- **`watch/send-console-keys.ps1`** writes text (and Enter unless `-NoEnter`) to the console of `-ConsolePid`, in its own process. The watchers also pass guard parameters (`-OffPath`, `-OptOutPath`, the `-SessionPath`, `-ReadyPath`, `-WaitPath` and `-HandoffPath` paths with matching `...Ticks` values, and `-ReadySession` for a clear) so the sender can recheck them just before typing. Both Win32 record counts are checked; incomplete text suppresses Enter. Omitted guard paths give no file protection on a manual invocation.
- **Resume checks.** After a confirmed clear, resume waits 12 seconds, then requires the same live process and start time, the same working directory, a new session ID and a fresh idle update, with no new veto.
- **Stop switches.** A global `OFF` file and a per-project `.claude/no-auto-clear` file stop both watchers.
- **Metadata-only logs.** Watch logs hold event metadata only, also in dry runs.

## Prerequisites

- Windows 10 or 11, Windows PowerShell 5.1, Node.js 18+ and Git Bash. Git Bash runs the `command` and `usage_command` strings; set `bash_path` to its full path, because the default `bash` may resolve to WSL. GNU grep, sed and cut are needed only for `scripts/check-public.sh` (the public-content scan in TESTING.md), not at runtime.
- For console input: a logged-in desktop, a dedicated interactive console in the same desktop session at compatible privileges, one console per project. A service, a shared console or a terminal proxy may not work.
- The providers you use, installed and signed in. The example config references `agy`, `codex`, `claude` and, for prepaid credit, `ant`. It also expects your own executable `ask-agy.sh` and `ask-codex.sh` wrappers (or replace the command templates). banjang does not ship them. Each worker must print one JSON object on stdout with a string `result`; see [TESTING.md](TESTING.md) for the wrapper, usage-probe and account-lock interfaces.
- Local config: copy `banjang.config.example.json` to `banjang.config.json` beside it, or point `BANJANG_CONFIG` at your file.

## Common pitfalls

Five things first-time Windows users hit:

1. **`bash` may be WSL.** The default `bash` can resolve to WSL instead of Git Bash. Set `bash_path` to the full Git Bash executable path, especially for scheduled jobs.
2. **npm `.cmd` shims do not work.** `claude` or `ant` installed by npm may be `.cmd` shims. Direct `runner` and `auth_command` arrays need a native executable or an interpreter such as `["node", "<absolute-path-to-cli.js>", ...]` (use the real CLI arguments in place of the ellipsis).
3. **Exactly one credit provider is mandatory, even if disabled.** All four Node modules, including the status line, exit with code 2 when there is no credit provider, more than one, or duplicate provider names. Also check that the output folder is writable (the fallback is `out` under the state directory) and that process detection works: the default probe is Windows `tasklist`, and a failed probe blocks jobs for that process image.
4. **Nothing seems to happen after `add` and `run`.** Non-credit providers start as `unknown` until a probe, account log or status hook supplies usage, and only `spare` or `final` providers start queued jobs. `run` is normally silent. Check `BUDGET.md` and `budget.log` in the state directory, then run `status` to collect finished jobs.
5. **Use one dedicated interactive console per project.** Two live sessions in the same working directory silently block clearing. Run the watcher only while you are logged on, as the same user on the same desktop at matching elevation; services, logged-off tasks and terminal proxies may fail. Use `powershell -NoProfile -ExecutionPolicy Bypass -File` for scripts you have reviewed, where policy permits. If Windows blocks a downloaded script, verify it before running `Unblock-File -LiteralPath <script>`.

## Configuration

One file, `banjang.config.json`. A leading `~` in a path expands to your home directory. Bare executable names are found on PATH. Command arguments and Bash code are passed to their executables without automatic path resolution. Relative paths use these bases:

| Base | Paths |
|---|---|
| Launch directory | A relative `BANJANG_CONFIG`; prompt and work-directory arguments to queue and direct-call commands |
| Distribution root | Default `banjang.config.json`; a relative `autoclear.sender` |
| Config directory | `state_dir`, an explicit `output_dir`, `keyFile`, `accounts[]`, `autoclear.sessions_dir`, `autoclear.projects_dir`, and executable names containing a slash or backslash in `bash_path`, `process_probe`, `runner`, `auth_command` or `autoclear.powershell_path` |
| State directory | Default output folder, provider `lock_dir` and `order_file`, `autoclear.log_dir` |
| Each account home | Provider `sessions_dir` |
| Watch log directory | `autoclear.off_file`, request records and retry flags |
| Session working directory | `ready_file`, `wait_file`, `optout_file`, `handoff_file` and each `handoff_rules` marker and path |

The example config supplies deployment choices; only the defaults below are built in. Other optional keys have no effect when absent.

| Key | Default and meaning |
|---|---|
| `app_name` | No built-in label. Set it for messages that use `{app_name}`. |
| `state_dir`, `output_dir` | `~/.banjang/state`, and `out` under the state directory. The example selects `~/.banjang/out` explicitly. |
| `bash_path`, `process_probe` | `bash`, and `["tasklist", "/NH", "/FO", "CSV"]`. The probe accepts `{image}` for the process name and must return heading-free tasklist CSV or one image name per line. |
| `band`, `finalHours` | 8 percentage points around the elapsed-window pace, and 30 hours. Credit uses twice `finalHours`. |
| `fiveHourStopRemaining` | 10 percent. |
| `maxExternalJobs`, `minFreeMemGB` | 3 slots; no free-memory floor when omitted (the example requires 2.5 GiB). |
| `reserveIdleMin`, `apiMaxConcurrent` | 20 minutes of account inactivity; 1 concurrent credit call (the example sets 3). |
| `providers` | **Required** array of uniquely named entries, including exactly one with `source: "credit"`. |
| `routing`, `model_aliases` | Empty when omitted. Task names map to ordered recommendation lists; aliases map to provider names and share that provider's quota. Queue resources use provider names. |

Provider and credit settings:

| Keys | Purpose |
|---|---|
| `providers[]` | Unique `name`; `source` is `credit` or `statusline`, or omitted for a command probe or an `accounts` provider. Non-credit dispatch is enabled unless `enabled` is `false`; credit needs explicit `enabled: true`. Non-credit jobs need `command`. |
| `command`, `usage_command`, `usage_filter`, `process_name`, `model_env`, `model` | `command` and `usage_command` are trusted Bash code. Leave `{prompt}`, `{workdir}`, `{title}`, `{root}` and `{account}` unquoted in `command`; they expand to quoted arguments (account is empty without accounts). A usage probe emits tab-separated pool, `Weekly` or `Five Hour`, remaining percent and ISO reset time; `usage_filter` is a case-insensitive pool regex (all pools by default). `process_name` enables the process check. Set both `model_env` and `model` to export a model name to the wrapper. |
| `accounts`, `sessions_dir`, `account_env`, `lock_dir`, `order_file` | Account homes, activity logs, selection variable and wrapper coordination. Wrappers receive `BANJANG_LOCK_DIR`, `BANJANG_ORDER_FILE` and the account number in the variable named by `account_env`. |
| `credential_source`, `keyFile`, `key_env`, `auth_command`, `token_pattern`, `credential_env` | Choose `file`, `env` or `cli` authentication explicitly (no fallback) and the runner's destination variable. |
| `runner`, `usd`, `stopAtUSD`, `perCallUSD`, `startedAt`, `expiresAt` | Direct executable array (`{limit}` and `{model}` are substituted; the prompt arrives on stdin), displayed balance, spending limits and credit window. Set `expiresAt` and preferably `startedAt` as ISO timestamps with time zones; an empty `startedAt` means 30 days before expiry. Set a fresh start on top-up. |
| `autoclear` | Session, transcript, log and sender paths, handoff rules, signal names and message templates. `scheduler_task_name` and `_scheduler_note` are external metadata only; banjang installs no task. |

Inside `autoclear` the example sets `sessions_dir`, `projects_dir`, `log_dir`, `sender`, `powershell_path`, `ready_file`, `wait_file`, `optout_file`, `off_file`, `clear_command`, `request_message`, `resume_message`, `peer_resume_message`, `handoff_rules` and `handoff_file`. None of these has a built-in default, except that `peer_resume_message` falls back to `resume_message`. Message templates are prompts typed into the agent console, not Bash. They support `{app_name}`, `{handoff}`, `{ready}`, `{wait}`, `{clear}`, `{session_id}` and `{context_k}` (thousands of tokens in a request, empty on resume); `clear_command` is sent literally. Request templates must include `{session_id}`.

Child processes started by banjang inherit only `PATH`, `PATHEXT`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `TEMP`, `TMP`, `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `HOMEDRIVE` and `HOMEPATH`; proxy variables and unrelated credentials are dropped.

## Signal-file contract

banjang and the session agree through small files.

| File (default) | Meaning |
|---|---|
| `OFF` (`off_file`, in the watch log directory) | Stops both watchers everywhere. |
| `.claude/no-auto-clear` (`optout_file`, in the project) | Opts one project out. |
| `handoff_file` (`.claude/handoff.md`) | Where the session records progress, remaining work, risks, active job IDs and log locations. The first matching `marker` in `handoff_rules` selects a different path. |
| `.claude/clear-ready` (`ready_file`) | The session writes its **current session ID alone** here (UTF-8), **last**, then stops working. |
| `.claude/clear-wait` (`wait_file`) | If stopping is unsafe, the session removes ready, writes its current session ID on the **first line** here and an optional reason on the next line, then keeps working. |

**Session ID match.** The ID must be the exact current session ID (case-sensitive). `{session_id}` in the request message supplies it. A ready or wait file with a different ID, or an old untagged signal, cannot authorize or veto a clear. After `/clear` the session gets a new ID, so signals left by an earlier session no longer count. If you upgrade, update old request templates to include `{session_id}` and recreate pending requests.

Rules:

1. After a request, the session finishes its work safely, updates the handoff, removes any wait file and writes the ready file last, then stops.
2. Automatic clearing needs a handoff and a matching ready file newer than the request, plus at least one idle minute. Only a matching wait newer than the request counts, and it wins a tie. A later matching ready supersedes an older wait. Ambiguous shared projects and future-dated signals block clearing. A peer (`clear-peer.ps1`) needs a matching ready file and a handoff newer than the process start (or than a matching pending request), and checks idle twice, five seconds apart.
3. Only a confirmed clear delivery (exit 0 with `OK`) consumes ready, by a single rename, and the request. A failed clear keeps ready and the request state; a confirmed clear is consumed even if resume then fails.
4. Resume needs a new idle session ID in the same process and directory. After any partial write or skipped resume, inspect the console before retrying; the input queue cannot reveal text the application already consumed.
5. A reset, deferral or timeout removes the request and both signal files; a timeout takes precedence over a late approval. After a deferral or timeout, another request is allowed after 30 minutes or 20,000 more tokens.

## Security and limitations

- **Config and wrappers execute code.** `command` and `usage_command` run as trusted Bash code, and wrapper scripts, `runner` and `auth_command` run with your rights (`runner` and `auth_command` start directly, not through Bash). Message templates are not run as code, but they are typed into the agent console as prompts. Trust only your local config, wrappers, clients and signal directories.
- **Watchers run scripts with `-ExecutionPolicy Bypass`.** `auto-clear.ps1` starts the sender with it. Review the scripts before running them.
- **Keep private:** prompts, state, results and credentials. Credentials never belong in prompts, titles, templates or config literals.
- **Prepaid credit:** use exactly one credit provider, select its credential explicitly (`file`, `env` or `cli`; there is no fallback) and set a hard spending cap on the provider side too. A call can overrun its reservation: the full overrun is recorded and calls stay blocked until you reconcile, but calls already running can still incur charges. When the remaining allowance falls below `apiMaxConcurrent` times the call limit, only one call runs at a time. Only ledger rows inside the credit window count, and malformed rows block spending. Result filters cannot recognize every secret.
- **Accounting failures:** after a damaged reservation or ledger error, reconcile against provider billing before retrying. See [TESTING.md](TESTING.md#prepaid-credit-and-recovery).
- **Sending keystrokes is inherently racy.** Console input can fail or land partly. The sender rechecks file snapshots, stop files, the ready session ID (for a clear) and pending console input before the text and again before Enter, but it cannot make a file check and a console write atomic or detect input the application already consumed. Windows batch shims are unsupported for `runner` and `auth_command`.
- **What was tested:** syntax checks, an offline quota smoke test, watch and Win32-console tests with synthetic fixtures, and a public-content scan (TESTING.md). No live provider, paid request, existing user console or scheduled task was used. Test your real wrappers in a private installation.
- **Not enforced:** pacing is advice and dispatch control; banjang cannot enforce a provider's real quota.
- Per-file internal names and diagnostics are fixed; only deployment paths, provider commands, authentication arguments and watch templates are configurable.

## Support

banjang is free and MIT-licensed. If it saves you time, you can support its upkeep through [GitHub Sponsors](https://github.com/sponsors/hoofy-lab). Sponsorship is optional and does not buy priority support or features.

## License

MIT. See [LICENSE](LICENSE).

<!--
==========================================================================
30-second demo script (production notes; delete before publishing if desired)
==========================================================================
All screen output below is ILLUSTRATIVE. Commands come from the README and
TESTING.md; output shapes are not recorded from a real run and must be
replaced with what a recorded demo actually prints. Show "Illustrative data"
on screen the whole time. Use a clean demo machine: a demo banjang.config.json
with a synthetic TSV usage pool (as in scripts/test-quota.mjs) and no real
providers, user names, paths or session IDs on screen. Install before filming.

0-10 s  Type:  node quota/budget.mjs status
        Show:  a pace report for one demo provider, e.g. "10% used, 57% target,
               spare" (numbers from the offline smoke test in TESTING.md).
               Caption: "Used vs. time elapsed in the weekly window".

10-20 s Type:  node quota/budget.mjs add --title test --prompt prompt.md --workdir .
               then:  node quota/budget.mjs dry
        Show:  "Queued: <id>" and then a line like "Assign test -> sample".
               Caption: "dry = show the plan, dispatch nothing".

20-30 s Type:  powershell -NoProfile -ExecutionPolicy Bypass -File watch/auto-clear.ps1 -DryRun
        Show:  a dry-run pass over a mock session list with no key sent
               (exact text to be recorded). Caption: "Dry run: nothing is
               typed into any window". End on the signal files
               .claude/clear-ready and .claude/clear-wait in a folder view.
==========================================================================
-->
