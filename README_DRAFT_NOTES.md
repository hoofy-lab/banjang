# banjang 1.1.0 configuration reference

Banjang monitors provider quotas, queues local jobs and can ask an interactive agent to write a handoff before clearing its session. The quota scheduler and the console watchers run separately. No task is installed automatically.

## First run on Windows

Use Windows 10/11, Windows PowerShell 5.1 and Node.js 18+. Copy `banjang.config.example.json` to a private `banjang.config.json` beside it. Alternatively set `BANJANG_CONFIG` to the config filename. Install and authenticate your providers and replace the example wrappers with trusted local commands. See [TESTING.md](TESTING.md) for the offline checks, wrapper contract and recovery steps.

1. **Select the shell for your templates.** Windows falls back to `cmd /c` when Bash resolves to WSL. Set `shell` or legacy `bash_path` to the Git Bash executable if your templates require Bash. Only the public scanner needs GNU grep, sed and cut.
2. **Check the executable type.** npm may install `claude` or `ant` as `.cmd` shims. Direct `runner` and `auth_command` arrays need a native executable or an interpreter such as `["node", "<absolute-path-to-cli.js>", ...]`. Use the real CLI arguments in place of the ellipsis.
3. **Use unique provider names and ledger paths.** Credit providers are optional. Check output permissions and process detection. Failed process probes block affected jobs.
4. **Check usage before expecting a job.** Metered providers start as `unknown` until a probe, account log or status hook supplies usage. Disabled credit stays disabled. Only `spare` or `final` providers can start queued jobs. `run` is normally silent. Check `BUDGET.md` and `budget.log` under state, then run `status` to collect completed jobs.
5. **Use a dedicated interactive console per project.** Two live sessions in the same working directory can silently block clearing. Run the scheduled watcher only while logged on, as the same user on the same desktop at matching elevation. Services, logged-off tasks and terminal proxies may fail. Use `powershell -NoProfile -ExecutionPolicy Bypass -File` for reviewed scripts where policy permits. If Windows blocks a downloaded script, verify it before using `Unblock-File -LiteralPath <script>`.

## Commands

Run from the distribution root. For a first queue check, use a private prompt file and a provider you have configured.

```powershell
node quota/budget.mjs add --title test --prompt prompt.md --workdir . --resource sample --priority 5
node quota/budget.mjs status
node quota/budget.mjs dry
```

- `budget.mjs add` requires `--title`, `--prompt` and `--workdir`. Optional `--resource` is an exact provider name or `any` (default). `--priority` defaults to 5, with lower numbers first and older jobs first on ties. `--env` is rejected. Adding only queues the job.
- `node quota/budget.mjs run` is the default mode and the only one that dispatches. It can fill credit slots and starts at most one non-credit job per tick. `status` and `dry` print the report. All three collect usage, reap finished jobs, requeue refused credit jobs and update reports, history, pace and account order files. `dry` lists possible assignments without consuming slots, so it can show more jobs than one run would start.
- `quota/worker.mjs <running-job.json>` is internal. It runs one job, saves a filtered result and writes a numeric exit marker for the next tick. Pending, running and completed jobs live under `backlog`, `backlog/running` and `backlog/done` in state.
- `node quota/api.mjs status` prints credit JSON. With multiple credit providers add `--provider NAME` to select one. `check [usd]` tests eligibility without reserving. `run <prompt> [workdir]` makes a direct, potentially paid call, defaulting to the current directory. `API_MAX_USD` overrides the direct run limit only. Direct calls also enforce the credit window and stop, independently of queue pacing.
- `node quota/statusline.mjs` takes client JSON on stdin, prints a model and pace line, and caches numeric `rate_limits.five_hour` and `rate_limits.seven_day` fields (`used_percentage` and epoch-second `resets_at`).
- `watch/auto-clear.ps1 [-DryRun] [-Threshold 140000] [-IdleMin 3] [-TimeoutMin 40]` requests a handoff at the token and idle thresholds. Later ticks can send the clear command and resume prompt. `-DryRun` logs decisions without sending, saving a request or advancing through clear and resume. Use the mock test for the whole sequence.
- `watch/clear-peer.ps1 -TargetPid <pid> [-WaitMin 15]` waits for consent, sends the clear command and attempts resume. It has no dry run and sends no initial request. Exit 1 means blocked, 2 means timeout and 3 means delivery or transition did not complete.
- `watch/send-console-keys.ps1 -ConsolePid <pid> -Text <text> [-NoEnter]` runs in its own process. The watchers pass `-OffPath`, `-OptOutPath` and the pairs `-SessionPath/-SessionTicks`, `-ReadyPath/-ReadyTicks`, `-WaitPath/-WaitTicks` and `-HandoffPath/-HandoffTicks`. Ticks are UTC last-write ticks, with zero for absence. `-ReadySession` requires the matching ID for a clear. Omitted guard paths provide no file protection on a manual invocation. Enter is sent by default.

## Paths and defaults

Relative paths use the following bases. A leading `~` in a configured data path expands to the current user's home. Bare executables use PATH. Command arguments and shell code are passed to their executables without automatic path resolution.

| Base | Paths |
|---|---|
| Launch directory | Relative `BANJANG_CONFIG`, queue and direct-call prompt and work directory arguments |
| Distribution root | Default `banjang.config.json` and relative `autoclear.sender` |
| Config directory | `state_dir`, explicit `output_dir`, `keyFile`, `accounts[]`, `autoclear.sessions_dir`, `autoclear.projects_dir` and executable names containing a slash or backslash in `shell`, `bash_path`, `process_probe`, `runner`, `auth_command` or `autoclear.powershell_path` |
| State directory | Default output folder, provider `ledger_file`, `lock_dir` and `order_file`, `autoclear.log_dir` |
| Each account home | Provider `sessions_dir` |
| Watch log directory | `autoclear.off_file`, request records and retry flags |
| Session working directory | `ready_file`, `wait_file`, `optout_file`, `handoff_file` and each `handoff_rules` marker and path |

The example supplies deployment choices. Only the defaults below are built in. Other optional keys have no effect when absent.

| Top-level key | Default and meaning |
|---|---|
| `app_name` | No built-in label. Set it for messages using `{app_name}`. |
| `state_dir`, `output_dir` | `~/.banjang/state` and `out` under state. The example explicitly selects `~/.banjang/out`. |
| `shell`, `bash_path`, `process_probe` | Windows defaults to Bash if available, otherwise cmd, with `tasklist /NH /FO CSV`. Other systems use `sh -c` and `ps -A -o comm=`. `shell` takes precedence over `bash_path`. |
| `band`, `finalHours` | 8 percentage points around elapsed-window pace and 30 hours. Shorter windows scale this period by their length relative to a week. Credit uses twice `finalHours`. Final mode requires over 5% remaining for normal quotas or more than one default call left for credit. |
| `fiveHourStopRemaining` | 10 percent. Below this remaining percentage, an active short window puts a provider on hold. |
| `maxExternalJobs`, `minFreeMemGB` | 3 external slots. The example requires 2.5 GiB. Linux prefers `MemAvailable`. On macOS, omit the threshold or set it to 0 to avoid pauses due to cached pages. |
| `reserveIdleMin`, `apiMaxConcurrent` | 20 minutes of account inactivity and 1 concurrent credit call. The example sets concurrency to 3. |
| `providers` | Array of uniquely named entries, including any number of prepaid providers. |
| `routing`, `model_aliases` | Empty mappings when omitted. Task names map to recommendation lists. Aliases map to provider names and share quota. Queue resources use provider names. |

## Provider settings

Each entry needs a unique `name`. Use `source` of `credit`, `unmetered` or `statusline`, or omit it for a command probe or an `accounts` provider. Other source strings fall through to command probing unless accounts are configured. Keep sources separate. Non-credit dispatch is enabled unless `enabled` is false. Credit requires explicit `enabled: true`. Disabling dispatch does not disable non-credit usage collection.

- **Commands.** Non-credit jobs need `command`. Only `command` and `usage_command` are trusted shell code. Leave `{prompt}`, `{workdir}`, `{title}`, `{root}` and `{account}` unquoted in `command`. They expand to quoted positional arguments for the prompt filename, working directory, title, distribution root and one-based account number (empty without accounts). Change directory in the command if needed. Set both `model_env` and `model` to export a model to the wrapper.
- **Usage.** Use `usage_command` with `usage_format` of `tsv` (default) or `json`. See [window rules](README.md#window-rules). `usage_filter` selects TSV pools. `process_name` enables a process check. `statusline` reads the Claude cache. `unmetered` explicitly bypasses quota checks.
- **Accounts.** Supply `accounts` as home paths. `sessions_dir` defaults to `sessions` in each home. The reader looks for primary and secondary rate limits in recent JSONL logs. Supply `lock_dir` and `account_env` for dispatch. The wrapper receives `BANJANG_LOCK_DIR` and the selected number in the variable named by `account_env`. Honor the number and acquire the corresponding `acct<N>` lock. Set `order_file` to receive the advisory order file path in `BANJANG_ORDER_FILE`.
- **Advice.** Optional `advice.save` applies to ahead or waiting providers, `advice.spare` to spare or final providers and `advice.normal` to other states. Supply all three if using advice.
- **Output.** A successful job must emit one JSON object with a string `result`, optionally `is_error`. Credit runners should report numeric `total_cost_usd`. Only filtered successful results are saved.

Node launches children with only `PATH`, `PATHEXT`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `TEMP`, `TMP`, `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `HOMEDRIVE` and `HOMEPATH` from the ambient environment. Proxy variables and unrelated credentials are dropped. Workers also receive `BANJANG_CONFIG` and, for explicit credit env mode, the selected input. Provider-specific variables above and the runner credential below are added only where needed.

## Prepaid credit

Keep each credit entry disabled until configured. New multi-provider setups default to `credit-<encoded name>.jsonl` under state. A single `api` pool defaults to `api-ledger.jsonl`. Pin that file to its original owner before adding providers to a legacy setup. Set a positive `stopAtUSD` and `perCallUSD`, plus `expiresAt` and preferably `startedAt` as ISO timestamps with time zones. Omitted or empty `startedAt` means 30 days before expiry. `usd` is the displayed original balance. Each ledger row counts from the inclusive start up to the exclusive expiry, using the reservation time for new calls. Set a fresh start on top-up. Invalid rows block spending.

Choose `credential_source` explicitly. Use `file` with `keyFile`, `env` with `key_env` or `cli` with an `auth_command` array and full-token `token_pattern` regex. Use `none` only for runners managing their own authentication. There is no fallback. For the other sources supply `credential_env` for the runner's destination variable. The `runner` array takes an executable and arguments with `{limit}`, `{root}` and `{model}` substitutions. Set `model` when referenced. The prompt arrives on stdin.

When the remaining stop allowance falls below `apiMaxConcurrent` times the call limit, only one call may run at a time. A confirmed launch failure costs zero locally. Missing or invalid usage after launch costs the reservation locally. A reported overrun records the actual charge and blocks new calls until reconciliation. Already running calls can still incur charges. Set a provider-side cap and follow [the recovery procedure](TESTING.md#prepaid-credit-and-recovery) before removing any reservation.

## Watch configuration and consent

Keep the `autoclear` settings from the example unless replacing them. Supply `sessions_dir`, `projects_dir`, `log_dir`, `sender`, `powershell_path`, `ready_file`, `wait_file`, `off_file`, `optout_file`, `handoff_file`, `clear_command`, `request_message` and `resume_message`. These have no built-in defaults. `peer_resume_message` falls back to `resume_message`. Optional `handoff_rules` select the first existing `marker` file's `path`, otherwise `handoff_file` applies. `scheduler_task_name` and `_scheduler_note` are external metadata only.

Messages are prompts typed into the agent console. Supported substitutions are `{app_name}`, `{handoff}`, `{ready}`, `{wait}`, `{clear}`, `{session_id}` and `{context_k}` (rounded thousands of tokens in a request, empty on resume). `clear_command` is sent literally. Update old request templates to include `{session_id}`. Both watchers honor the global stop file (example `OFF`) and project opt-out (example `.claude/no-auto-clear`).

1. Finish work safely and update the selected handoff. Remove wait, write the exact current session ID alone to ready in UTF-8 **last**, then stop working. If unsafe, remove ready and put the current ID on the first line of wait and an optional reason on the next line. IDs are case-sensitive. Old untagged signals cannot authorize a clear.
2. Automatic clearing requires a handoff and ready newer than the request and at least one idle minute. Only a matching wait newer than the request counts. It wins a tie or supersedes an older ready. A later ready can supersede wait. Reset, deferral and timeout remove both signals and the request. After deferral or timeout, another automatic request needs 30 minutes or 20,000 more tokens.
3. A peer requires current-session consent and a handoff newer than process start and any matching request. It checks idle twice five seconds apart and retries a busy send lock until the deadline. It can act without an automatic request.
4. The sender checks file changes, stop files and pending console input before both text and Enter. A confirmed clear consumes ready and the request. After 12 seconds, resume needs a different session ID, a fresh idle update, the same live process and directory, and no new veto. Inspect the console before retrying any partial send or skipped resume. The input queue cannot reveal text the application already consumed.

Keep config, wrappers, prompts, state, signal directories, credentials and results private and trusted. Filters cannot recognize every secret.
