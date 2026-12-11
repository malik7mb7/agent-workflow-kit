# Changelog

All notable changes to agent-workflow-kit are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-11

### Added

- `agent-work/` folder of plain Markdown files: handoff, task board, memory, schedule, and the rules for agents.
- `agent-workflow` command (Node.js 22+, no dependencies): `init`, `status`, `check`, `handoff`, `task`, `board`, `memory`, `plan split`, `schedule`.
- File locks and atomic writes, so agents working at the same time never lose each other's changes.
- Secret detection: handoff, memory, task and schedule text with keys, tokens or passwords is refused.
- Optional section for `AGENTS.md` (`init --agents-md`).
- `init --agents-md` refuses an `AGENTS.md` with broken markers instead of replacing text.
- `plan split` runs under one lock, checks every `[after ...]` first, keeps Arabic and other scripts in tags and file names, and can be run again to finish a split that stopped.
- `schedule export --format schtasks` prints a `cmd.exe` script in which the schedule text cannot run as a command.
- Hand-written task text, CRLF line endings and a BOM are kept when the command changes a file.
- `task move <id> doing` refuses a task whose dependencies are not done, like `task claim` (`--force` still works).
- In `plan split`, an `[after n]` that points at a checked item counts as done, a relative path is read from the current folder first, the lock is kept fresh during a long split, and the board is written once at the end.
- The CI workflow also runs on macOS. The README shows how to clone the tagged version.
