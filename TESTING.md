# Verification and operating contracts

## Prerequisites

Run `node scripts/test-quota.mjs` from the distribution root with Node.js 18+. The public scanner needs Bash, GNU grep, sed and cut. Watch tests require Windows 10/11 with Windows PowerShell 5.1. The Win32 test needs a logged-in desktop that allows a hidden console and `Add-Type`. Production senders need a dedicated interactive console in the same desktop session at compatible privileges. Do not target a shared console or assume terminal proxies support console input.

## Verification commands

Tested with Windows PowerShell 5.1, Node.js 24.20.0 and Git Bash 5.3.15. Run sequentially so the scanner sees only distribution files. Verify that `bash --version` selects Git Bash. The scanner alone needs GNU grep, sed and cut.

```powershell
$ErrorActionPreference = 'Stop'
Get-ChildItem -Recurse -File -Filter '*.mjs' | ForEach-Object {
    node --check $_.FullName
    if ($LASTEXITCODE) { throw "Parse failed for $($_.Name)" }
}
Get-ChildItem -Recurse -File -Filter '*.ps1' | ForEach-Object {
    $tokens = $null
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
}
node scripts/test-quota.mjs
if ($LASTEXITCODE) { throw 'Quota tests failed' }
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-watch.ps1
if ($LASTEXITCODE) { throw 'Watch tests failed' }
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-console.ps1
if ($LASTEXITCODE) { throw 'Console tests failed' }
bash scripts/check-public.sh
if ($LASTEXITCODE) { throw 'Public scan failed' }
```

### Offline smoke test

The first block of `scripts/test-quota.mjs` automates the original smoke sequence. It creates a temporary directory inside the distribution, sets a child-only `BANJANG_CONFIG`, replaces providers with a synthetic TSV pool and one disabled credit entry, and sets the memory threshold to zero. The pool's command is `false`. The test runs `budget.mjs add --title test --prompt <file> --workdir <dir>`, `status`, `dry`, then `api.mjs check`. All fixtures clean up their own temporary files.

| Check | Observed result |
|---|---|
| Node syntax and PowerShell parser | Check all modules, example adapters and scripts with the commands above. |
| Offline smoke | First three commands exited 0. The sample showed 10% used, 57% target and spare. Dry printed `Assign test -> sample`. One pending job, none running. Disabled credit returned 4. |
| Queue and probes | Unicode, repeated titles, environment isolation, TSV filtering, model aliases, failed process inspection, active accounts and wrapper paths passed. Missing `output_dir`, `process_probe` and account `sessions_dir` used their defaults. Credit exits 4 and 5 returned jobs to pending. |
| Credentials and launch | Synthetic file, env and CLI credentials stayed isolated. Brace-containing secrets were redacted. Malformed tokens, duplicate names, shared ledger paths, raw diagnostics and extra status fields were rejected. A failed launch released its slot under an injected busy gate without charging. |
| Credit window and stop | The start boundary counted and expiry did not. A later start excluded old charges. Future windows and missing timestamps blocked calls. Three slots dropped to one below three call limits. A live reservation blocked another launch and a two-job queue dispatched one job. A simulated $1.25 charge against $1 blocked calls until reconciliation. Unknown cost incurred the limit. Damaged and uncommitted slots blocked spending. |
| Compatibility | The suite injects platform defaults, checks JSON and TSV window lengths, zero and multiple credit providers, independent stops and example configs. HTTP responses are mocked. |
| Watch mock | Fresh files with a previous ID failed the peer consent check. Reset, timeout with a late ready, tied waits and newer waits removed signals and request state. Retry delay, busy lock retry, marker selection, malformed sessions, dry run, both stops, sender failure, busy and unchanged targets, successful transition and log checks passed. |
| Win32 | Native stubs covered partial writes, pending input before text or Enter, a mismatched ready ID, a changed timestamp and a new veto before Enter. The real sender rejected OFF, opt-out and late wait files, then delivered text and Enter to an isolated hidden console. |
| Public scan | Exit 0 with no matches. `scripts/denylist.txt` contains placeholders. Keep personal denylist entries outside the release. |

No live provider, paid request, existing user console or scheduled task was used. Test real wrappers separately in a private installation.

## Provider setup

- Use the example as a schema. Put local config next to it as `banjang.config.json` or set `BANJANG_CONFIG`. Follow the [path table](README_DRAFT_NOTES.md#paths-and-defaults). Bare executable names use PATH. Use private state (default `~/.banjang/state`) and output (default `out` under state). Review old raw snapshots, output captures and queue records before migration. Replace old request templates and recreate pending requests using the session ID protocol.
- Choose `shell` to suit your commands. Non-credit `command` and `usage_command` run as trusted shell code. Install your own executable `ask-agy.sh` and `ask-codex.sh` on that PATH or replace the templates. They receive prompt filename and working directory as arguments. Leave `{prompt}`, `{workdir}`, `{title}`, `{root}` and `{account}` unquoted. Use provider-local login stores. Arbitrary job and provider environment maps are unsupported.
- Install the corresponding external CLIs (`agy`, `codex`, `claude` in the example) on the worker PATH or use explicit executable paths. The pool wrapper receives the model via `model_env` when configured. For every worker, emit one JSON object on stdout with a string `result`, optional `is_error` and, for credit, numeric `total_cost_usd`. Exit 0 for success. Banjang owns the output path. Do not redirect to files or echo result paths. Stderr and invalid responses are discarded.
- A usage probe emits [JSON or TSV](README.md#window-rules). `usage_filter` matches TSV pool names. Unknown usage cannot start a job. `process_probe` is an executable and argument array supporting `{image}`. Return tasklist CSV without headings or one image name per line. Failed, empty or malformed output blocks that image.
- Account homes contain `sessions_dir`. `lock_dir` and `order_file` resolve under state. Wrappers receive their absolute paths in `BANJANG_LOCK_DIR` and `BANJANG_ORDER_FILE`. The order file lists one-based account numbers by increasing usage delta. It is advisory. Honor the explicit `account_env` number. Atomically create `acct<N>` in the lock directory before work, fail if occupied, record the owner in `pid`, then remove your own lock on exit. Every wrapper must share this convention. A running job or existing lock excludes the account. Verify the owner has stopped before removing a stale lock.

## Prepaid credit and recovery

Credit is optional. Use unique `ledger_file` paths relative to state. Select `--provider NAME` for direct checks and runs when multiple credit entries exist. Set `expiresAt`, limits and an explicit `credential_source`. Use `file` for the exact `keyFile`, `env` for `key_env`, or `cli` for `auth_command` plus a full-token `token_pattern`. Use `none` for self-managed authentication only. There is no fallback. Otherwise set `credential_env` to the variable the provider expects. For the sample CLI login, install `ant` and select its token destination. Keep credentials out of prompts, titles, templates and config literals.

Use native executables or an explicit interpreter plus a trusted script for `runner` and `auth_command`. Windows batch shims are unsupported. Credit runs directly with the prompt on stdin. Configure the provider to isolate login and enforce `{limit}` for `{model}`. The direct command accepts `API_MAX_USD` as a call limit. Confirmed launch failures cost zero locally. After launch, missing or invalid usage is charged at the reserved limit.

Each new ledger row uses the reservation time in `at`. The active period includes `startedAt` and excludes `expiresAt`. Without a start it covers the last 30 days before expiry. Set both dates on a top-up. Missing or invalid row timestamps need repair. Below `apiMaxConcurrent` times the call limit, only one call can run. An overrun records the full amount and retains `unresolved` even when the result was saved successfully. Existing calls may still finish. Enforce a hard cap at the provider.

The following paths are for the legacy ledger. Other ledgers use `<ledger_file>.accounting` and `<ledger_file>.lock.N` beside the ledger. Reconcile the affected provider separately.

1. A reservation refused for lack of slots returns 5. Exit 4 covers eligibility, limits, contention or reconciliation. Queued credit workers use 4 and 5 only before launch, so the next scheduler tick can requeue them. A failed commit after launch returns 3 to the queue and 4 to the direct CLI. Check billing before retrying.
2. For persistent `api.accounting`, malformed or abandoned `api.lock.N`, or an `unresolved` amount, pause scheduling and all manual calls. Verify every owner and runner has stopped. Never remove a lock based on age alone.
3. Back up state. Compare `api-ledger.jsonl` with provider billing, including possible partial or already committed writes. Repair invalid rows and record missing charges exactly once. Keep the reservation blocked if billing is uncertain.
4. Only after reconciliation remove the affected slot directories and any abandoned accounting gate. Run `node quota/api.mjs status` and `node quota/api.mjs check` and verify totals before re-enabling dispatch.

## Watch contract

Watch logs and `OFF` resolve under state and the watch log directory respectively. The sender is relative to the distribution root. Each interactive session supplies `<pid>.json` with matching live PID, `kind`, `cwd`, `sessionId`, `status` and epoch-millisecond `statusUpdatedAt`. Use one console per project. Both paths check global and project stops before acting.

Write the current case-sensitive `{session_id}` alone in ready or on the first line of wait, with an optional reason on the next line. Use UTF-8. Automatic clearing needs a handoff and ready newer than the request, plus one minute idle. Peer clearing requires both files since process start, honors a pending request's later timestamp, checks idle twice five seconds apart and retries a busy lock until its deadline. Only a matching wait newer than the applicable cutoff vetoes a missing, older or tied ready. A reset, deferral or timeout removes the request and both signals. Deferral or timeout permits another request after 30 minutes or 20,000 more tokens.

Only exit 0 with `OK` confirms delivery. Failed clears retain ready and request state. A confirmed clear consumes them even if resume fails. After 12 seconds, resume requires the same live process and start time, same working directory, a different session ID and a fresh idle update. The sender checks the file snapshots, stops and pending console events immediately before text and again before Enter. These checks cannot detect input already consumed by the application or make a file check and a console write atomic. A failed sender returns nonzero. Inspect the input buffer before retrying a partial write.
