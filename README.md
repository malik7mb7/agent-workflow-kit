# agent-workflow-kit

Plain Markdown files that let several AI coding agents share one project safely: a session handoff, a task board, a readable memory, requirements split into tasks, and a daily schedule.

```console
$ agent-workflow task next --agent codex-1 --claim
Claimed: T-0001  Set up the database schema  (doing, high, @codex-1)
File: agent-work/tasks/T-0001-set-up-the-database-schema.md
```

## Why agent-workflow-kit

When Claude Code, Codex, Cursor, Gemini CLI or Aider work on the same project, each one starts a session without knowing what the others did. This kit gives them one shared folder, `agent-work/`, and a small command, `agent-workflow`, that keeps it consistent.

- **The files work without the tool.** Every file is plain Markdown. A person or an agent can read and edit it in any text editor.
- **No lost updates.** Two agents can write at the same moment. Each change is made under a lock file and written with an atomic rename, so neither write is lost.
- **One owner per task.** When several agents claim the same task, exactly one wins. The others get exit code 4 or the next free task.
- **Secrets are refused.** API keys, tokens, private keys and passwords are not written to the shared files. The command stops with exit code 3 and never prints the value.
- **Requirements to tasks without a model.** `plan split` turns a Markdown list into task files by fixed rules. It needs no LLM and no API key, and running it twice adds nothing twice.
- **Small and offline.** One Node.js command with no dependencies and no network code.

## Requirements

- Node.js 22 or newer.
- Windows, macOS or Linux.
- All agents must see the same `agent-work/` folder on one file system.

> **Status:** version 0.1.0, not published to npm yet. Install it from a clone of this repository. The tests pass in CI on Ubuntu, Windows and macOS with Node.js 22 and 24.

## Install

```bash
git clone --branch v0.1.0 https://github.com/malik7mb7/agent-workflow-kit.git
cd agent-workflow-kit
npm link
agent-workflow --version
```

`npm link` puts the `agent-workflow` command on your `PATH`. If you prefer not to link it, run the file directly: `node path/to/agent-workflow-kit/bin/agent-workflow.mjs <command>`.

## Quick start

Run these commands in the root folder of your project. Give every command that changes a file your agent name with `--agent <name>`, or set the `AGENT_NAME` environment variable. Commands that change a file refuse to run without it.

**1. Create the shared folder** and add a short section to `AGENTS.md`:

```console
$ agent-workflow init --agents-md
Created:
  agent-work/README.md
  agent-work/HANDOFF.md
  agent-work/MEMORY.md
  agent-work/SCHEDULE.md
  agent-work/BOARD.md
AGENTS.md: section created.
```

**2. Add tasks:**

```console
$ agent-workflow task add "Set up the database schema" --priority high --agent claude-1
Added T-0001: Set up the database schema (agent-work/tasks/T-0001-set-up-the-database-schema.md)
$ agent-workflow task add "Build the orders API" --depends T-0001 --tags backend --agent claude-1
Added T-0002: Build the orders API (agent-work/tasks/T-0002-build-the-orders-api.md)
$ agent-workflow task add "Write the API docs" --priority low --agent claude-1
Added T-0003: Write the API docs (agent-work/tasks/T-0003-write-the-api-docs.md)
```

**3. Each agent takes the next task it may start.** T-0002 waits for T-0001, so the second agent gets T-0003:

```console
$ agent-workflow task next --agent codex-1 --claim
Claimed: T-0001  Set up the database schema  (doing, high, @codex-1)
File: agent-work/tasks/T-0001-set-up-the-database-schema.md
$ agent-workflow task next --agent cursor-1 --claim
Claimed: T-0003  Write the API docs  (doing, low, @cursor-1)
File: agent-work/tasks/T-0003-write-the-api-docs.md
```

**4. Save a lasting fact:**

```console
$ agent-workflow memory add "Run the tests with npm test." --topic Build --agent codex-1
Saved under "Build".
```

**5. Write a handoff at the end of the session:**

```console
$ agent-workflow handoff write --agent codex-1 --summary "Schema is done; orders API is next." --done "Created the orders and customers tables" --next "Build the orders API (T-0002)" --files db/schema.sql --tasks T-0001
Handoff written to agent-work/HANDOFF.md.
```

**6. The next session reads it first:**

```console
$ agent-workflow handoff read
## 2026-12-11 09:30 UTC · codex-1

**Summary:** Schema is done; orders API is next.

**Done**

- Created the orders and customers tables

**Next**

- Build the orders API (T-0002)

**Files touched**

- `db/schema.sql`

**Tasks:** T-0001
```

`init` never overwrites a file that already exists. Without `--agents-md`, it prints the `AGENTS.md` section so you can add it yourself.

## Using it with your agents

`init --agents-md` adds this marked section to `AGENTS.md` (or creates the file). Running it again replaces only the part between the markers. If the markers are broken (one is missing, they are in the wrong order, or there are two sections), it changes nothing and asks you to fix them by hand, so it never deletes your own text.

```markdown
<!-- agent-workflow-kit:start -->
## Shared work between agents

Several agents work on this project. They share their work in `agent-work/`:

- Before you start: read the top entry of `agent-work/HANDOFF.md` and all of `agent-work/MEMORY.md`.
- Claim a task before you work on it (`agent-workflow task next --agent <your-name> --claim`). Never work on a task another agent owns.
- Before you stop: move your task on, and add a handoff entry (`agent-workflow handoff write`).
- Never write passwords, keys or tokens into these files.

The full rules are in `agent-work/README.md`.
<!-- agent-workflow-kit:end -->
```

[AGENTS.md](https://agents.md/) is an open format for instructions to coding agents. Codex, Cursor, Gemini CLI, the GitHub Copilot coding agent, Aider, Zed, Windsurf and others read it. The full rules for agents are in `agent-work/README.md`, which `init` writes.

Give each agent its own name, for example `claude-1`, `codex-1` and `cursor-1`. A name uses letters, digits, dots, dashes or underscores, up to 40 characters.

### Using it with Claude Code

Claude Code uses `CLAUDE.md` as its project memory file. When a project has no `CLAUDE.md`, it reads `AGENTS.md` instead. See the [Claude Code memory documentation](https://code.claude.com/docs/en/memory).

- **No `CLAUDE.md` in the project:** Claude Code reads `AGENTS.md`. Nothing else is needed. Reading `AGENTS.md` directly needs Claude Code v2.1.277 or newer; on older versions, use the import below.
- **A `CLAUDE.md` already exists:** add this line to it. Claude Code then imports `AGENTS.md` with its `@path` import syntax:

  ```markdown
  @AGENTS.md
  ```

Do not copy the section into both files. One copy, imported where needed, stays correct.

## Usage

The examples below continue the quick start project. They were run with a fixed clock (`AGENT_WORKFLOW_NOW=2026-12-11T09:30:00Z`), so every timestamp is the same.

### Session handoff

`handoff write` adds an entry to the top of `agent-work/HANDOFF.md`. Only `--summary` is required. `--done`, `--next`, `--blocked` and `--files` can be repeated.

`handoff read` shows the newest entry. Use `--count 3` for more, `--all` for every entry, and `--from codex-1` for one agent's entries. When there are more than 20 entries, the oldest move to `agent-work/archive/HANDOFF-archive.md`.

### Task board

Each task is one file in `agent-work/tasks/`. `agent-work/BOARD.md` is generated from those files after every change.

A task is ready when its status is `todo`, nobody else owns it, and every task in `depends` is `done`. `task claim` and `task move <id> doing` refuse a task that still waits for another one (exit code 4) unless you add `--force`. `task next` picks the ready task with the highest priority, then the lowest id. An agent that already owns a task in `doing` gets that task back, with or without `--claim`, so each agent works on one task at a time.

Task file names come from the title and keep letters of any script, so an Arabic title gives an Arabic file name. A task with a status the tool does not know (for example a typo) is listed under **Other status** on the board, and `check` reports it.

Only the owner can move a task. Another agent gets exit code 4:

```console
$ agent-workflow task claim T-0001 --agent cursor-1
T-0001 is already claimed by codex-1.
```

Add notes while you work, and move the task when you finish:

```console
$ agent-workflow task note T-0001 "Using PostgreSQL 16." --agent codex-1
Note added to T-0001 (rev 3).
$ agent-workflow task move T-0001 done --agent codex-1 --expect-rev 3
Moved: T-0001  Set up the database schema  (done, high, @codex-1)
$ agent-workflow task list
T-0001  Set up the database schema  (done, high, @codex-1)
T-0002  Build the orders API  (todo, after T-0001)
T-0003  Write the API docs  (doing, low, @cursor-1)
```

The task file is plain Markdown:

```console
$ agent-workflow task show T-0001
# T-0001: Set up the database schema

status: done
owner: codex-1
priority: high
depends: -
tags: -
source: -
created: 2026-12-11T09:30:00Z
updated: 2026-12-11T09:30:00Z
rev: 4

## Notes

- 2026-12-11 09:30 UTC · codex-1: Using PostgreSQL 16.
```

An excerpt of `BOARD.md` at the same moment:

```markdown
## To do (1)

- [T-0002](tasks/T-0002-build-the-orders-api.md) Build the orders API · after T-0001 · #backend

## Doing (1)

- [T-0003](tasks/T-0003-write-the-api-docs.md) Write the API docs · @cursor-1 · low
```

Statuses are `todo`, `doing`, `blocked`, `review` and `done`. `task release` gives a task back. `--force` lets you take over or move a task that another agent owns. Use it only when that agent has stopped.

### Memory

`agent-work/MEMORY.md` holds short facts that every agent needs, one line each, grouped by topic. The command adds the date and the agent name. A fact that is already there is not added twice.

```console
$ agent-workflow memory add "The staging database is reset every night." --topic Database --agent claude-1
Saved under "Database".
$ agent-workflow memory search tests
Build: Run the tests with npm test.
$ agent-workflow memory list
Build: Run the tests with npm test.
Database: The staging database is reset every night.
```

The file itself:

```markdown
## Build

- Run the tests with npm test. _(2026-12-11, codex-1)_

## Database

- The staging database is reset every night. _(2026-12-11, claude-1)_
```

`memory remove --match <words>` deletes the one fact that contains those words. Keep the file short. Claude Code loads only the first 200 lines of its own memory file, and the command warns when `MEMORY.md` grows past 200 lines.

### Requirements to tasks

`plan split` reads a Markdown requirements file and makes one task for each top-level list item. It uses fixed rules, not a model:

| You write | You get |
|---|---|
| `## Checkout` | The items below it get the tag `checkout` |
| `- Cart page`, `1. Cart page` or `- [ ] Cart page` | One task |
| An indented list under an item | Acceptance notes on that task |
| `- [x] Done item` | Skipped. An `[after n]` that points at it counts as done. |
| `[high]` or `[low]` | The priority |
| `[after 2]` | Depends on item 2 under the same heading |
| `[after T-0004]` | Depends on an existing task |

A heading in any language becomes the tag (`## الدفع` gives `#الدفع`). Every `[after ...]` is checked before anything is written, and a dry run checks them too. A relative path is read from the current folder first, then from the project root. The whole split holds one lock, so two agents splitting the same file at once still add each item once. The lock's time is refreshed while it is held, so a long split is not taken for a left-behind lock, and the board is written once at the end. If a split stops half-way, run it again: it adds only what is missing.

Given this `requirements.md`:

```markdown
# Shop v1

## Checkout

- Cart page [high]
  - Shows items, quantities and the total
  - Works on mobile
- Payment with a card [after 1]
- [x] Choose the payment provider

## Accounts

1. Sign up and log in
2. Order history [after 1] [low]
```

Preview first with `--dry-run`, then split:

```console
$ agent-workflow plan split requirements.md --dry-run
-      would add Cart page  (#checkout, high, 2 note(s))
-      would add Payment with a card  (#checkout, after item 1)
-      would add Sign up and log in  (#accounts)
-      would add Order history  (#accounts, low, after item 1)
4 item(s): 4 would be added, 0 already on the board.
$ agent-workflow plan split requirements.md --agent claude-1
T-0004 added     Cart page  (#checkout, high, 2 note(s))
T-0005 added     Payment with a card  (#checkout, after T-0004)
T-0006 added     Sign up and log in  (#accounts)
T-0007 added     Order history  (#accounts, low, after T-0006)
4 item(s): 4 added, 0 already on the board.
```

Each task remembers its item in the `source:` field. Running the same command again adds nothing:

```console
$ agent-workflow plan split requirements.md --agent claude-1
T-0004 exists    Cart page  (#checkout, high, 2 note(s))
T-0005 exists    Payment with a card  (#checkout, after T-0004)
T-0006 exists    Sign up and log in  (#accounts)
T-0007 exists    Order history  (#accounts, low, after T-0006)
4 item(s): 0 added, 4 already on the board.
```

The nested list became acceptance notes:

```console
$ agent-workflow task show T-0004
# T-0004: Cart page

status: todo
owner: -
priority: high
depends: -
tags: checkout
source: requirements.md:5 #e2193c6d
created: 2026-12-11T09:30:00Z
updated: 2026-12-11T09:30:00Z
rev: 1

## Acceptance

- Shows items, quantities and the total
- Works on mobile
```

### Daily schedule

`agent-work/SCHEDULE.md` is a table of recurring work: time, days, agent, and what to do. Days are `daily`, `weekdays`, `weekends`, a list such as `mon,wed,fri`, or a range such as `sun-thu`. The default is `daily`.

```console
$ agent-workflow schedule add --time 09:00 --days weekdays --agent claude-1 "Read HANDOFF.md and take the next task"
Scheduled 09:00 for claude-1: Read HANDOFF.md and take the next task
$ agent-workflow schedule add --time 14:00 --days mon,wed,fri --agent codex-1 "Review open pull requests"
Scheduled 14:00 for codex-1: Review open pull requests
$ agent-workflow schedule add --time 18:00 --agent cursor-1 "Write the handoff for the day"
Scheduled 18:00 for cursor-1: Write the handoff for the day
```

`schedule today` shows the plan for one day and the state of the board. Without `--date`, it uses today's date. Use `--for <agent>` to see one agent's rows.

```console
$ agent-workflow schedule today --date 2026-12-11
Schedule for Friday 2026-12-11
  09:00  claude-1     Read HANDOFF.md and take the next task
  14:00  codex-1      Review open pull requests
  18:00  cursor-1     Write the handoff for the day
Tasks: 3 ready (T-0004, T-0002, T-0006), 1 in progress (T-0003 @cursor-1)
```

`schedule export` only prints lines for `crontab` or for Windows `schtasks`. It installs nothing. Review the lines, put your own command in `--command`, and install them yourself if you want them.

```console
$ agent-workflow schedule export
# claude-1: Read HANDOFF.md and take the next task
0 9 * * 1-5 YOUR-COMMAND
# codex-1: Review open pull requests
0 14 * * 1,3,5 YOUR-COMMAND
# cursor-1: Write the handoff for the day
0 18 * * * YOUR-COMMAND
```

For Windows, `schedule export --format schtasks` prints a `cmd.exe` script of `schtasks` commands. Run it in `cmd.exe`, not in PowerShell. The **What** text is only a `REM` comment line and is reduced to letters, digits, spaces and `. , _ : / -`, so it can never run as a command. Each task name gets the row number, so names are unique. A `--command` that contains a double quote is refused: put the command in a `.cmd` file and pass its path. In cron lines, `%` in `--command` is escaped as `\%`.

### Status and check

`status` gives a short overview:

```console
$ agent-workflow status
Tasks: 5 todo, 1 doing, 0 blocked, 0 review, 1 done; 3 ready to start
  T-0003 Write the API docs (@cursor-1)
Last handoff: 2026-12-11 09:30 UTC · codex-1
Memory: 2 facts
Today: 09:00 claude-1, 14:00 codex-1, 18:00 cursor-1
```

`check` looks through every file in `agent-work/` for secrets, format mistakes (unknown statuses, missing or circular dependencies, bad schedule rows) and old lock files. It also warns when `BOARD.md` is out of date. Run it after you edit the files by hand.

```console
$ agent-workflow check
OK: no secrets, no format problems.
```

`status`, `task list`, `task show`, `task next`, `plan split` and `schedule today` accept `--json` for scripts. Run `agent-workflow --help` for the full list of commands and options.

## Working at the same time

Several agents can run `agent-workflow` at the same moment on the same folder. These things are guaranteed:

- **No lost updates.** Every change reads, changes and writes the file while holding `<file>.lock`. The lock is created with exclusive create (`O_EXCL`). The new text goes to a temp file that is then renamed over the old one, so readers never see a half-written file.
- **Stale locks are removed safely.** A lock not refreshed for 15 seconds, or held by a process that no longer runs on the same machine, is removed by one waiting writer at a time. It is removed only if it has not changed since it was checked, so a lock that a live writer has just taken is never removed. A writer that waits more than 30 seconds stops with exit code 4.
- **Unique task ids.** Ids are reserved under one lock, so two agents adding tasks at once never get the same id.
- **One claim winner.** When several agents claim the same task, exactly one gets it. The others get exit code 4. `task next --claim` moves on to the next ready task instead.
- **Optimistic checks.** Every task has a `rev` number that goes up on each change. `--expect-rev <n>` on `task move` and `task note` fails with exit code 4 when someone changed the task since you read it:

  ```console
  $ agent-workflow task move T-0001 done --agent codex-1 --expect-rev 2
  T-0001 changed since you read it (rev 4, you expected 2). Read it again.
  ```

The test suite starts real parallel processes to check these points.

These things are **not** guaranteed:

- **Hand edits are not locked.** Editing a file in a text editor while an agent writes to it can lose one of the two changes. Edit by hand when no agent is writing, then run `check` and `board`.
- **One file system only.** Locks work only when every agent uses the same folder on the same file system. Copies of the folder on other machines, synced by git or a cloud drive, are not locked against each other. Merge conflicts in those files are yours to resolve.

## Secrets

Text written to the handoff, memory, tasks and schedule is checked before it is saved. When it looks like a secret, nothing is written, the command exits with code 3, and the message shows only the kind and position, never the value:

```console
$ agent-workflow memory add "The staging login is admin, password=Winter2026x" --topic Database --agent claude-1
Refused: memory:1:29 looks like a password value.
Nothing was written. Remove the secret, and keep secrets in a password manager or an untracked .env file.
$ agent-workflow memory add "The deploy key is in the team password manager." --topic Deploy --agent claude-1
Saved under "Deploy".
```

What it detects:

- Private key blocks (`-----BEGIN ... PRIVATE KEY-----`).
- AWS access keys, GitHub and GitLab tokens, Anthropic, OpenAI and Hugging Face tokens, Slack tokens and webhook URLs, Stripe keys (live and test), Google API keys, npm tokens and Azure storage keys.
- JSON Web Tokens, and `Authorization: Basic ...` or `Bearer ...` values.
- Passwords in URLs, such as `https://user:password@host`, and `mysql -p<password>`.
- Environment-style assignments such as `DB_PASS=...` and `PGPASSWORD=...`.
- Assignments such as `password=...`, `api_key: ...` and `"token": "..."`, also with a full-width colon and in Arabic (`كلمة المرور: ...`, `كلمة المرور هي ...`).

It tries not to refuse ordinary sentences. Placeholders such as `<your-key>`, `${TOKEN}` and `changeme`, code such as `config.apiKey` or `getPassword()`, paths, and plain words after `password:` ("password: required", "token: refresh-flow is now used") are allowed. After a colon in prose, a value is refused when it looks like a password: it has digits, capitals or symbols, or it is one long word at the end of the line.

`check` scans files that people or agents edited by hand in the same way. It reports the file, line and column, and exits with code 1 when it finds a problem:

```console
$ agent-workflow check
problem: agent-work/MEMORY.md:18:13 looks like a password value
1 problem(s) found.
```

`plan split` also checks the requirements file for secrets. It refuses to open files whose names look like secret files, such as `.env` and `.env.local`, `*.pem`, `*.key`, `id_rsa`, `.npmrc` and `credentials.json`:

```console
$ agent-workflow plan split .env
Refused: .env looks like a secrets file. It was not opened.
```

This is a safety net, not a full secret scanner. It uses fixed patterns, so it can miss secrets in other formats (for example a short password written as a plain word in the middle of a sentence) and can still flag text that is not a secret. Keep using a dedicated secret scanner in your repository. `plan split` also follows symbolic links and refuses a link whose target is a secrets file.

## File formats

Every file format is described in [docs/file-formats.md](docs/file-formats.md): the task file fields, the handoff entries, memory lines, the schedule table, the requirements rules and the locks. Use it to edit the files by hand or to write them from other tools.

```text
agent-work/
  README.md          The rules for agents and people (written once by init)
  HANDOFF.md         Session handoff, newest entry first
  MEMORY.md          Short facts, one line each, grouped by topic
  SCHEDULE.md        Recurring work as a table
  BOARD.md           Generated overview of the tasks (do not edit)
  tasks/
    T-0001-some-title.md
  archive/
    HANDOFF-archive.md   Older handoff entries (created when needed)
```

## How it compares

Other tools solve parts of the same problem. Each one is a good choice for some teams. The notes below were checked in December 2026.

| Tool | What it is | How agent-workflow-kit differs |
|---|---|---|
| Plain [AGENTS.md](https://agents.md/) | One Markdown file of instructions, read by many coding agents | AGENTS.md holds instructions only. This kit adds tasks, handoff, memory and a schedule, and links them from a short AGENTS.md section |
| [Claude Code memory](https://code.claude.com/docs/en/memory) | `CLAUDE.md` files and auto memory for Claude Code | That memory belongs to one tool on one machine. `MEMORY.md` here is shared by every agent |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) | Markdown task files, a terminal and web Kanban board, and an MCP server | Backlog.md has the richer board and interface. This kit is smaller and also covers handoff, memory, a schedule and secret checks |
| [Task Master](https://www.npmjs.com/package/task-master-ai) | Turns a PRD into `tasks.json` with dependencies, using an LLM | Task Master writes richer task plans but needs a model and API keys. `plan split` uses fixed rules, needs no key and writes Markdown |
| [beads](https://github.com/steveyegge/beads) | A git-backed issue graph for agents, with dependencies and `bd ready` | beads is built for larger issue graphs, and newer versions store data in a Dolt database. This kit keeps every task in a Markdown file you can edit by hand |
| [Cline Memory Bank](https://docs.cline.bot/features/memory-bank) | A convention of Markdown context files, such as `activeContext.md` and `progress.md` | The Memory Bank is a prompt convention with no tool and no locking. This kit adds a command that locks files and refuses secrets |

agent-workflow-kit does not replace these tools. You can use it next to AGENTS.md and Claude Code memory, which are complementary.

## Limits

- **No agent runs from this tool.** It does not start agents, call a model or install scheduled jobs. `schedule export` only prints lines.
- **`plan split` reads lists, not prose.** Paragraphs are ignored. Write each requirement as a list item. Files larger than 1 MB are refused.
- **One machine or one shared file system.** There is no sync between machines and no git integration.
- **Hand edits are not locked.** See [Working at the same time](#working-at-the-same-time).
- **The secret check is pattern based.** See [Secrets](#secrets).
- **No MCP server or web interface** in version 0.1.0.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | Failed. For example, `check` found a problem, `task next` found no ready task, or `memory search` found no match |
| 2 | Usage error: unknown command or option, missing `--agent`, or no `agent-work/` folder |
| 3 | Secret refused: the text looks like a secret, or `plan split` was given a secrets file. Nothing was written |
| 4 | Conflict or lock: the task belongs to another agent, `--expect-rev` did not match, or the file stayed locked |

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start, and see [CHANGELOG.md](CHANGELOG.md) for what changed.

```bash
npm test               # unit and parallel-process tests
npm run readme:check   # checks this README
```

The tests and the examples in this README use the `AGENT_WORKFLOW_NOW` environment variable to fix the clock. For security problems, follow [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

Made by [malik7mb7](https://malik7mb7.com/en/).
