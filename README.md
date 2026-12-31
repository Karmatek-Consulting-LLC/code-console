<p align="center">
  <img src="docs/icon.png" width="128" height="128" alt="Code Console icon">
</p>

<h1 align="center">Code Console</h1>

<p align="center">
  A desktop terminal built for running Claude Code.<br>
  Every session on your machine, the worktree and branch each one belongs to,<br>
  and a task board and plans to organize the work around them.
</p>

![The session list beside a conversation, with lamps showing which sessions are working and which need you](docs/sessions.png)

Claude Code is easy to start and hard to keep track of. A few days in, there
are sessions across several repositories and worktrees, some still working,
some waiting on an answer, most forgotten. Code Console puts them in one
window: what is running, what needs you, where each one lives, and what it was
for.

The screenshots use sample projects, not real work.

## A tour

### Sessions

Every Claude session, grouped by repository. A lamp shows live state: teal
while working, amber when a session is waiting on you, and those are pinned to
the top. Click a session to attach to it in a terminal, ⌘-click to give it its own
tab, Option-click to read
the conversation without starting anything.

Sessions run as Claude Code background sessions, so they outlive the app.
Close a tab or quit, and the work carries on.

### Tasks

![A four-column task board with a task open, showing its plan, notes and linked session](docs/tasks.png)

A task holds notes, a project, a plan and the sessions that worked on it.
Starting a session from a task links it automatically, and each card shows the
live state of its sessions.

### Worktrees

![Worktrees for each repository beside a shell opened in one of them](docs/worktrees.png)

Each repository's worktrees with branch, uncommitted changes and the sessions
that ran there. Start Claude or a shell in any of them, create a new one, or
remove one when the work is merged.

### Usage

![Plan-limit meters in the title bar, opened to show reset times and tokens by project and session](docs/usage.png)

How close you are to your plan's 5-hour and weekly limits, across every
session at once, plus where the tokens went.

### Plans

![A Markdown plan with a live preview, filed under its project](docs/plans.png)

Markdown files with a live preview, filed per project. Hand a plan to a new
session or turn it into a task. Plans written by Claude Code's plan mode are
listed too.

## Run it

```sh
pnpm install
pnpm build && pnpm start     # or `pnpm dev` for hot reload
```

Requires Node 22.18+ (the scripts run TypeScript directly), pnpm, git, and the
`claude` CLI on your login shell's PATH. Built and tested on macOS with Apple
Silicon; other platforms are untested.

## Install it as an app

```sh
pnpm package
ditto "dist/mac-arm64/Code Console.app" "/Applications/Code Console.app"
```

`pnpm package` builds an Apple Silicon `Code Console.app` in `dist/`. It is
signed ad hoc for use on this machine, not notarized for distribution. Quit the
running app before copying a new build over it; Claude sessions keep running.

The icon is `build/icon.png` (1024x1024). Replace that file to change it, or
edit and rerun `python3 scripts/make-icon.py`, then package again.

## Features in detail

- **Sessions.** Every transcript under `~/.claude/projects`, grouped by
  repository, with title, branch and last activity. A lamp shows live state:
  teal while working, amber when a session needs you, and those are pinned to
  the top. Click a session to open it in a terminal. That tab is temporary
  (italic title) and is replaced by the next session you click; typing in it
  keeps it. ⌘-click a session (or middle-click) to open it in a tab of its
  own, like a link in a browser. Option-click reads the conversation without
  starting anything.
- **Sessions outlive the app.** Claude sessions run as Claude Code background
  sessions, and a tab is only attached to one. Closing a tab or quitting the
  app leaves the session running; reopen it from the list. A session stops when
  Claude finishes, when you delete it, or with `claude stop <id>`. One
  exception keeps browsing cheap: a stopped session that was woken by a single
  click, and never used, goes back to sleep when its temporary tab closes.
- **Projects.** The picker in the title bar narrows everything (sessions,
  worktrees, tasks and plans) to one repository, or shows all of them. Tasks
  and plans created while a project is picked belong to it. The choice is
  remembered between launches.
- **Worktrees.** Each repository's worktrees with branch, uncommitted count,
  commits to push or pull, and the sessions that ran there. Start Claude or a
  shell in any of them, or create a new worktree and start a session in it.
- **Cleaning up.** Hover a session and press × (or use "Delete session" in
  its conversation) to move it to the Trash, optionally removing its worktree
  in the same step. "Remove" on a worktree deletes just the worktree. Both ask
  first and say what is lost: uncommitted changes need an explicit choice to
  discard, a branch is deleted only if fully merged, the main checkout is never
  removed, and a worktree is not removed while a session is still running there.
- **Tasks.** A four-column board. A task has notes, a project, an optional plan,
  and linked sessions. "Start Claude session" opens a session with the task as
  its first prompt and links it automatically. The board is a tab like any
  other: close it when it is in the way, and bring it back with ⌘B or the
  Tasks button in the title bar.
- **Plans.** Markdown files with a live preview, kept in one folder per
  project under `~/.code-console/plans`. A plan can be moved to another project
  from its editor.
  Hand one to a new session, or turn it into a task. Plans written by Claude
  Code's plan mode (`~/.claude/plans`) are listed read-only.
- **Usage.** The title bar shows how much of your plan's 5-hour and weekly
  limits is used, turning amber at 75% and red at 90%. Click it for when each
  window starts over, tokens by project, and the largest sessions. Each
  session's header shows its own total, subagents included. Plan limits need
  one line in your Claude Code status line script; see below.
- **Terminal.** Tabs, a two-pane split, 20,000 lines of scrollback, and
  Shift+Enter for a newline in Claude's prompt.

| Shortcut | Action |
| --- | --- |
| ⌘K | Search sessions, projects and plans, or run a command |
| ⌘T / ⇧⌘T | New Claude session / new shell, in the directory of the current tab |
| ⌘D | Split or unsplit the pane |
| ⌘W | Close tab |
| ⇧⌘] / ⇧⌘[ | Next / previous tab |
| ⌘B | Task board |
| ⌘\\ | Show or hide the sidebar |
| ⌘R | Refresh sessions and git status |

## Plan limits in the title bar

Claude Code reports plan-limit usage only to its
[status line](https://code.claude.com/docs/en/statusline) command, and only for
Pro, Max and Ultra subscriptions. To let Code Console see it, add this line to
your status line script, after the script has read its input into `$input`:

```sh
echo "$input" | jq -ce 'select(.rate_limits) | {rate_limits, at: now}' > ~/.code-console/usage.json.tmp 2>/dev/null && mv ~/.code-console/usage.json.tmp ~/.code-console/usage.json
```

It saves the two percentages and their reset times to
`~/.code-console/usage.json` each time the status line runs, which is whenever
a session you have open gets a reply. Nothing is sent anywhere, and the app
never reads Claude's credentials. Token counts need no setup: they come from
the session files.

## How it works

Code Console reads Claude Code's files and changes them in one case only:
deleting a session stops it if it is running, moves its transcript to the
Trash, and runs `claude rm` so Claude Code forgets it too. Sessions are started
with `claude --bg`, joined with `claude attach`, and stopped with `claude stop`.

| Source | Used for |
| --- | --- |
| `~/.claude/projects/*/*.jsonl` | Session history: title, prompts, directory, branch |
| `~/.claude/sessions/*.json` | Which sessions have a running process, and their status |
| `~/.claude/jobs/*/state.json` | Background sessions and what they are waiting on |
| `git worktree list`, `git status` | Worktrees, branches and change counts |
| `~/.code-console/usage.json` | Plan-limit usage, saved by your status line script |

Its own data lives in `~/.code-console`: `tasks.json`, `plans/<project>/*.md`
(each project folder holds a `.project` file naming the repository), and
`index-cache.json` (safe to delete; it is rebuilt). Transcripts are indexed
incrementally, so only new bytes are read as sessions grow.

These file formats are internal to Claude Code and can change between
versions. The readers are in `src/main/indexer.ts` and `src/main/live.ts`.

## Layout

```
src/main       Electron main process: indexer, live sessions, git, terminals, storage
src/preload    The narrow API exposed to the page
src/renderer   React UI
src/shared     Types shared by all three
scripts        Unit tests and a smoke test against your real ~/.claude
```

`pnpm test` runs the unit tests, `pnpm smoke` prints counts from your real
session history, and `pnpm typecheck` checks types.

## License

[MIT](LICENSE)
