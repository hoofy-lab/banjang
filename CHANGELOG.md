# Changelog

## 1.1.2 (2026-12-22)

- The status line, `BUDGET.md` and the pace line now show the five-hour and weekly windows as the percentage **left** (for example `5h 68% left 0h50m`) instead of the percentage used. Pacing, targets and the `Used` column are unchanged.

## 1.1.1 (2026-12-21)

- `BUDGET.md` and the status line now show each pool's five-hour window usage and time until it resets, even when a weekly or daily window is the limiting one.

## 1.1.0 (2026-12-21)

- Run quota checks and queue workers on Windows, macOS and Linux with Node.js 18+. Select a shell or keep an existing `bash_path`.
- Read JSON or TSV probes and pace five-hour, daily, weekly, monthly and custom windows. The most restrictive window controls dispatch, including for Claude and Codex.
- Configure zero or more prepaid providers with separate runners, credentials, ledgers and reservations. Use `--provider NAME` to select one for direct calls.
- Route local jobs with `source: "unmetered"`. Added six [example configs](examples/) and offline adapter tests.
- Block ambiguous legacy credit migrations and report fully booked credit slots as unavailable. Before adding providers to a legacy installation, set `"ledger_file": "api-ledger.jsonl"` on the original provider and keep its state directory and credit dates unchanged.
- Skip WSL during Windows Bash detection, honor the configured shell in CLI examples and preserve arguments ending in backslashes under cmd.
- Accept legacy TSV labels and resets, skip incomplete Codex usage records and allow account workers to omit `order_file`.
- Recognize process names with spaces on macOS and Linux and use Linux available memory for dispatch checks.
- Auto-`/clear` remains exclusive to Windows and Claude Code.
