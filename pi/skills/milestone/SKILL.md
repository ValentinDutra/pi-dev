---
name: milestone
description: Plan, track, and orchestrate a multi-task milestone across parallel and stacked branches. Use when breaking a larger milestone into multiple tasks with shared contracts and subagents. Triggers on milestone, /skill:milestone, start milestone, milestone status.
---

# Milestone

Orchestrate a multi-task milestone without losing per-task precision. **Grilling and planning stay per task** — this skill holds only the task map, dependencies, shared contracts, and live status.

## 1. Create or open the milestone file

Store at `~/.pi/agent/plans/<repo name>/milestone-<slug>.md`:

```markdown
# Milestone: <Title>

Repo: <absolute path of the main checkout>
Base: main

## Shared contracts (Task 0)
- Branch: `feat/<slug>-contracts` (base: `main`) — types, interfaces, schemas, or migrations shared across parallel tasks. Omit Task 0 if tasks touch completely disjoint areas.

## Tasks
| ID | Task | Depends on | Base branch | Branch | Model | Status | PR |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T0 | Shared contracts | — | `main` | `feat/<slug>-contracts` | fable | todo | — |
| T1 | <task> | T0 | `feat/<slug>-contracts` | `feat/<slug>-t1` | fable | todo | — |
| T2 | <task> | T0 | `feat/<slug>-contracts` | `feat/<slug>-t2` | opus | todo | — |
```

Statuses: `todo`, `grilling`, `planned`, `implementing`, `review`, `pr-open`, `merged`.

## 2. Branching strategy (shallow DAG, not deep linear stacks)

1. Land **Task 0 (Shared contracts)** first as its own small PR targeting `main`.
2. Branch **independent tasks in parallel** off Task 0's branch (`Base: feat/<slug>-contracts`), so they share exact types and don't block each other.
3. Stack a task on another feature branch (`Base: feat/<slug>-t1`) **only** when it genuinely depends on T1's code.
4. Open each PR targeting its `Base:` branch (`gh pr create --draft --base <base> --assignee @me`). After Task 0 merges to `main`, retarget/rebase its children onto `main`.

## 3. Per-task execution loop

1. For each ready task (dependencies done or PR open), run `/skill:grilling` → `/skill:plan` (include `Milestone: <milestone path>`, `Base: <base branch>`, and optional `Model: opus` only for complex algorithmic/cross-module tasks).
2. Dispatch independent planned tasks in parallel with `/skill:implement`.
3. Close completed tasks individually or in batch via `/skill:finish`.

## 4. Status block on every orchestrator turn

While a milestone is active, open each orchestrator reply with a compact status table (max 5 active rows: `ID · Task · Status · PR / Next`) so state is never lost across parallel subagents.
