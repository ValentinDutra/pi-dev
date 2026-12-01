---
name: implement
description: Start the implementer subagent on a plan in its own worktree, then run the reviewer and simplify-reviewer until every finding is fixed. Use for every code change once a plan exists. Triggers on implement, implement the plan, build it, start the implementer, /skill:implement [plan path].
---

# Implement

The main session orchestrates. It never edits code in the worktree; the implementer does.

## 1. Prepare the worktree

1. Find the plan: the argument, else ask which file in `~/.pi/agent/plans/<repo>/`. Read it. Its header names `Repo`, `Branch`, `Base`, and optionally `Milestone` and `Model`.
2. Get a worktree for `Branch` at `<repo parent>/<repo name>-<branch with / replaced by ->`, following the Git rules in `AGENTS.md`:
   - A worktree for the branch exists: reuse it.
   - The branch exists only on the remote: `git -C <repo> fetch origin <branch>`, then `git -C <repo> worktree add <path> <branch>`.
   - If `Base` is `main`, fast-forward `main` first and branch from it. If `Base` is a parent feature branch (stacked PR), branch directly from that local/fetched `Base` branch without touching `main`.
   - For Node/Next.js worktrees on macOS APFS, symlink `node_modules` for Vitest/`tsc`, or use a copy-on-write clone (`cp -Rc`) temporarily when running `next build` (Turbopack rejects symlinks pointing outside the project root).
   - If the repo has no `.bb-env-setup.sh` yet and worktrees need dependency/env setup, ask the user once if they want to add `.bb-env-setup.sh` for future threads (do not add it without asking).

## 2. Start the implementer

If the plan header has no `Started:` line, add `Started: <local time, YYYY-MM-DD HH:MM>` under `Base:`. `/skill:finish` logs the task's hours in Toggl from it. If the plan sets `Model: opus`, pass `model: "claude-bridge/claude-opus-5-5"` to the `subagent` call; otherwise omit `model` so `implementer.md`'s default applies.

```
subagent({
  name: "implementer",
  agent: "implementer",
  cwd: "<worktree>",
  task: "Plan: <plan path>\nWorktree: <worktree>\nBase branch: <base>\nImplement every task in the plan."
})
```

End the turn. The result arrives as a message with a `Session:` line; keep that path.

## 3. Start reviewers as soon as the implementer reports

- **Blocked:** show the implementer's question and stop.
- **Done:** spawn reviewers in parallel right away, before replying. Give them the requirements, not the implementer's report.
  - **Fast lane:** if the diff touches ≤2 files with a clear, bounded scope (e.g. small bugfix or helper), run only `reviewer` and skip `simplify-reviewer`.
  - **Full review:** otherwise run both `reviewer` and `simplify-reviewer` in parallel.

```
subagent({
  name: "reviewer",
  agent: "reviewer",
  cwd: "<worktree>",
  task: "Subject: the branch diff, `git diff <base>...HEAD`. Requirements: the Goal and Out of scope sections of <plan path>. The implementer already verified HEAD; run only targeted tests for findings."
})
subagent({
  name: "simplify-reviewer",
  agent: "simplify-reviewer",
  cwd: "<worktree>",
  task: "Subject: the branch diff, `git diff <base>...HEAD`. Requirements: the Goal and Out of scope sections of <plan path>."
})
```

## 4. Fix every finding, up to 3 rounds

1. When reviewers report, record the current `HEAD` commit (`<pre-fix>`) and resume the existing implementer (`subagent_resume` with the `Session:` path) so it keeps its warm context and prompt cache. If a finding contradicts a decision the user made, ask the user about that one instead of sending it. Spawn a fresh implementer only if the previous session is unavailable or compacted.

```
subagent_resume({
  sessionPath: "<Session path>",
  message: "Apply these review findings: <every finding with its proof, written out>. Run the verification commands, then commit."
})
```

2. When it reports:
   - If the previous round only had trivial/P2 findings and verification passed, stop and go to step 5.
   - Otherwise re-run **only** the reviewer(s) that reported findings, passing `git diff <pre-fix>..HEAD` instead of the full branch diff. Stop when no findings remain, or after the third fix, then go to step 5.
3. Show the user the commits, the verification results, and each round's findings with how they were fixed.

## 5. Close out

Run `/skill:create-pr` from the worktree, then `/skill:finish` in this session.
