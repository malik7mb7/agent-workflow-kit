# File formats

Every file in `agent-work/` is plain Markdown. You can read and edit all of them in any text editor, with or without the `agent-workflow` command. This page describes each format so that people, agents and other tools can write files the command understands.

## Folder layout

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

## Task file (`tasks/T-0001-*.md`)

```markdown
# T-0001: Build the API

status: doing
owner: claude-1
priority: high
depends: -
tags: backend
source: requirements.md:7 #3f2a9c10
created: 2026-12-11T09:30:00Z
updated: 2026-12-11T10:05:00Z
rev: 3

## Notes

- 2026-12-11 10:05 UTC · claude-1: Using REST, not GraphQL.
```

| Field | Values | Notes |
|---|---|---|
| first line | `# T-0001: Title` | The id must match the start of the file name |
| `status` | `todo`, `doing`, `blocked`, `review`, `done` | Missing means `todo` |
| `owner` | an agent name, or `-` | Only the owner may move the task |
| `priority` | `high`, `normal`, `low` | Missing means `normal` |
| `depends` | task ids separated by commas, or `-` | A task is ready when all of these are `done` |
| `tags` | words separated by commas, or `-` | |
| `source` | `file:line #fingerprint`, or `-` | Set by `plan split`; stops the same item being added twice |
| `rev` | a number | Goes up by one on every change made by the command |

Only the first line is required. The fields are the `key: value` lines right below the title, and the block must start with a known field (such as `status:`). Unknown fields in that block are kept. Everything after the fields (notes, acceptance criteria, links) is free Markdown and is kept exactly as written; the command only appends notes. A text line like `Context: see the issue` directly under the title is free text, not a field.

The file name is `T-0001-` plus a short form of the title. Letters of any script are kept, so an Arabic title gives an Arabic file name. The id in the first line must match the id in the file name; `check` reports a mismatch and the command refuses to change such a file.

A task with an unknown status is shown under **Other status** on the board.

## HANDOFF.md

Entries follow the marker line `<!-- entries: newest first -->`. Each entry starts with a level-2 heading that ends with `· <agent>`:

```markdown
## 2026-12-11 15:00 UTC · codex-1

**Summary:** The API is done.

**Done**

- Added the orders endpoint

**Next**

- Write the docs

**Tasks:** T-0001
```

When there are more than 20 entries, the oldest move to `archive/HANDOFF-archive.md`.

## MEMORY.md

One fact per line, as a list item, under a level-2 topic heading. The date and agent in italics are added by the command and are optional when you write by hand.

```markdown
## Build

- Run tests with npm test. _(2026-12-11, claude-1)_
```

Claude Code loads only the first 200 lines of its own memory file at the start of a session. Keep this file under that size too; `check` warns when it grows past it.

## SCHEDULE.md

A Markdown table with four columns. Time is 24-hour local time. Days are `daily`, `weekdays`, `weekends`, a list (`mon,wed,fri`) or a range (`sun-thu`, `fri-sun`). Write a `|` inside a cell as `\|`.

```markdown
| Time | Days | Agent | What |
|---|---|---|---|
| 09:00 | weekdays | claude-1 | Read HANDOFF.md and take the next task |
```

## Requirements file (input of `plan split`)

| You write | You get |
|---|---|
| `## Checkout` | Following items get the tag `checkout` |
| `- Cart page` or `1. Cart page` or `- [ ] Cart page` | One task |
| Indented list items under an item | Acceptance notes on that task |
| `- [x] Done item` | Skipped |
| `[high]` or `[low]` in the item | The priority |
| `[after 2]` | Depends on item 2 under the same heading |
| `[after T-0004]` | Depends on an existing task |
| Fenced code blocks | Skipped |

`[after 2]` counts items under the same heading, by position in the file, so two headings with the same name are kept apart.

## Locks

While the command changes a file, it holds `<file>.lock` next to it. Locks last milliseconds. A lock older than 15 seconds, or held by a process that no longer runs on the same machine, is removed by one waiting writer, which holds `<file>.lock.break` while it does so and removes the lock only if it has not changed. A writer waits up to 30 seconds. `check` reports old locks and temp files left by an interrupted write.

## Line endings

Files that use CRLF line endings or start with a BOM keep them when the command changes them.
