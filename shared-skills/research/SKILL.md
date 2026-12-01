---
name: research
description: Investigate a question against high-trust primary sources and capture the findings as a Markdown file in the repo. Use when the user wants a topic researched, docs or API facts gathered, or reading legwork delegated to a background agent.
---

Spin up a **background agent** to do the research, so you keep working while it reads.

## Search provider priority

- **Antigravity (`agy`):** use built-in `search_web` (Google Search grounding via Google Pro).
- **Pi:** use `agy_search` first (Google Search grounding via local `agy` CLI + Google Pro), falling back to `web_search` (`exa` → `duckduckgo` → `keenable`) if `agy_search` is unavailable.

## Job

1. Investigate the question against **primary sources** (official docs, source code, specs, first-party APIs), not a secondary write-up of them. Follow every claim back to the source that owns it.
2. Write the findings to a single Markdown file, citing each claim's source.
3. Save it where the repo already keeps such notes; match the existing convention, and if there is none, put it somewhere sensible and say where.
