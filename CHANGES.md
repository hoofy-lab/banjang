# Public copy

The public distribution uses English text and example values. Private installation details, personal identifiers, scheduling notes and credit balances were removed.

| Original | Public copy | Changes |
|---|---|---|
| `quota/config.json` | `banjang.config.example.json` | Shared settings, neutral paths, example providers, routing and disabled credit. |
| `quota/budget.mjs` | `quota/budget.mjs`, `quota/worker.mjs` | Configured quota sources, provider names, account paths, probes, queue and isolated dispatch. |
| `quota/api.mjs` | `quota/api.mjs` | Shared config discovery, configurable prepaid authentication, runner, limits and private state. |
| `quota/statusline-budget.mjs` | `quota/statusline.mjs` | Numeric quota cache and English pace line. |
| `watch/auto-clear.ps1` | `watch/auto-clear.ps1` | Configured session, transcript, handoff, signal, sender and message settings. |
| `watch/clear-peer.ps1` | `watch/clear-peer.ps1` | Shared watch safeguards and configurable peer resume message. |
| `watch/send-console-keys.ps1` | `watch/send-console-keys.ps1` | English diagnostics, placeholder PID and verified input writes. |

## Review round 1

IDs follow the order within each severity in the original review. Each row covers one finding.

### High

- H01 **fixed** Explicit file, env or CLI selection prevents ambient credential precedence and fallback.
- H02 **fixed** Only supported job fields are serialized. Arbitrary job environment overrides are rejected and provider environment maps are ignored.
- H03 **fixed** Workers discard diagnostics, accept structured results and return numeric exit markers. Completion uses a validated, locally generated result path.
- H04 **fixed** An allowlist limits inherited variables. All providers share result filtering for common secret formats and known credential variants.
- H05 **fixed** A direct Node worker calls the credit runner without an orchestration shell. Only explicit env mode forwards its named input to that worker.
- H06 **fixed** The status hook stores only validated quota percentages and reset times with a capture timestamp.
- H07 **fixed** Peer and automatic sends honor global OFF and project opt-out before waiting or sending.
- H08 **fixed** Failed senders return nonzero. Failed clears retain ready and request state. Successful clears cannot be replayed to retry a resume.
- H09 **fixed** The newest applicable signal wins. Wait vetoes ties. Ambiguous shared projects and future signals block clearing.
- H10 **fixed** Resume rechecks process start, PID, interactive kind, directory, session change, fresh idle status and stop files.
- H11 **fixed** An exclusive accounting gate serializes reservations and commits. A failed ledger write leaves unresolved state that blocks further spending.
- H12 **fixed** Exclusive queue creation combines a random UUID with a Unicode letter and number slug.

### Medium

- M01 **fixed** CLI credentials must match the configured full token pattern and contain no whitespace.
- M02 **fixed** The input name, destination variable, authentication executable and arguments are configurable.
- M03 **fixed** Configuration requires exactly one credit provider and unique provider names.
- M04 **fixed** Weekly and credit pacing use the original elapsed-window percentage and full limits.
- M05 **fixed** Command usage probes accept filtered TSV only.
- M06 **fixed** Active jobs and wrapper locks exclude accounts. Workers pass resolved lock and order paths. The wrapper contract is in TESTING.md.
- M07 **fixed** Accounting distinguishes busy slots, short-lived contention and damaged reservations. TESTING.md covers safe recovery.
- M08 **fixed** Confirmed launch failure releases the reservation without a charge. Unknown usage after launch incurs the limit. Supported executables are documented.
- M09 **fixed** Ordered marker rules select the handoff path before the first handoff exists.
- M10 **fixed** Per-session error handling isolates invalid state, retry markers and disappearing files.
- M11 **fixed** Watch logs contain event metadata only, including in dry runs. Wait text, session names, messages and sender output are excluded.
- M12 **fixed** Both Win32 record counts are checked. Incomplete text suppresses Enter.
- M13 **fixed** A configurable process-list probe reports unavailable detection and blocks affected dispatch.
- M14 **documented** TESTING.md identifies external CLIs, wrapper locations, Bash arguments, result format and account coordination.
- M15 **fixed** Configurable lightweight, standard and advanced aliases retain distinct recommendations while sharing provider usage.
- M16 **documented** Both guides list Windows, PowerShell, Node, Git Bash and interactive console requirements.

### Low

- L01 **fixed** Both example account homes use neutral directories.
- L02 **fixed** Removed the unused priority list and labeled the external scheduler task metadata.
- L03 **rejected-with-reason** The request to configure every internal filename and diagnostic exceeds this round's scope. Shared state filenames and CLI diagnostics stay stable. Deployment paths, provider commands, authentication arguments and watch templates are configurable.
- L04 **fixed** Opaque IDs replace runtime PIDs in logs and result filenames. Private process coordination still uses live PIDs.
- L05 **fixed** Drive detection accepts either case. The placeholder denylist ships under scripts.
- L06 **fixed** This summary describes provider names only. The shipped `.gitignore` covers local config, state, secrets, backups and Python caches.
- L07 **fixed** Reproducible offline fixtures cover signal conflicts, failed delivery, credential isolation, collisions, damaged reservations, ledger failure and Win32 input.

## Review round 2

### Security review

| Finding | Disposition | Change |
|---|---|---|
| H01 Stale peer consent | Fixed | Both watchers match ready and wait to the case-sensitive session ID. The example request supplies `{session_id}`. Reset, timeout and deferral remove both signals and the request. Timeout takes precedence over late approval. |
| M01 Spending past the stop | Fixed | The runner commits the full overrun and keeps the slot unresolved pending reconciliation. Dispatch and reservation checks limit concurrency to one below the cost of a full set of calls. |
| M02 Old credit charges | Fixed | Spending counts ledger timestamps from window start through the instant before expiry. New rows use reservation time. Malformed rows block calls. |
| M03 Console race | Fixed | Watchers pass session, handoff, signal and stop paths to the sender. It checks the file snapshots, ready ID for clears and pending input before writing text and before Enter. |
| L01 Ready cleanup | Fixed | After confirmed delivery a single rename consumes ready. Request cleanup runs in `finally`. |
| L02 Peer lock contention | Fixed | The peer retries a busy console lock until the deadline and rechecks the target. |
| L03 Launch failure under contention | Fixed | A confirmed failed launch atomically withdraws its uncharged slot without acquiring the accounting gate again. |
| L04 Refused credit jobs | Fixed | Credit worker exits 4 and 5 return unlaunched jobs to pending with their original resource choice. Failed commits after launch cannot trigger this retry. |
| L05 Redaction | Fixed | Credential regex escaping includes both braces. |
| L06 Interrupted tests | Fixed | All three test directory patterns are ignored. |

### README review

| Finding | Disposition | Change |
|---|---|---|
| Paths and missing settings | Fixed and documented | Added the path-base table, defaults for output, tasklist and account session logs, and an explicit error for missing watch `sessions_dir`. Listed required account coordination keys. |
| Configuration and environment | Documented | Covered the mandatory single credit entry, source selection, enabled states, advice, routing, defaults versus example values, placeholders, direct limits, wrapper variables and child environment filtering. |
| Queue behavior and pacing | Documented | Listed all flags, usage prerequisites, state updates, dry assignment limits, silent dispatch, credit's doubled final window and troubleshooting files. |
| Watch behavior | Documented | Listed parameters, actual sends, dry-run limits, shared project blocking, signal precedence, retries, cleanup, message substitutions, sender guards and resume checks. |
| First run on Windows | Documented | Covered Git Bash versus WSL, scanner-only GNU tools, native executables versus npm shims, required configuration, idle queues and interactive scheduler privileges and script policy. Distinguished Bash code from console prompts. |
| Verification | Fixed and documented | Expanded all three regression suites and updated TESTING.md with checks, outcomes and reconciliation instructions. |

### Post-review note

- TESTING.md prerequisites: GNU grep, sed and cut are scanner-only (aligned with the round 2 checks section).
- `bash_path` stays `"bash"` in the example because the public scanner forbids drive paths; README tells Windows users to set the full Git Bash path.
- clear-peer lock retry sleeps 5 seconds per attempt (line 19), so a busy lock does not spin.
