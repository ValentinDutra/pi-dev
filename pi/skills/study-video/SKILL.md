---
name: study-video
description: Create 3Blue1Brown-style narrated study and explainer videos using HyperFrames (HTML/SVG/GSAP) and Edge Neural TTS in B2 English or Spanish. Use when turning a topic, article, URL, or Gmail email into a study video or series in videos-estudio. Triggers on study video, 3Blue1Brown, video explicativo, email explainer, B2 English video, Spanish explainer, videos-estudio, narrated explainer.
---

# Study Video

Build narrated 3Blue1Brown-style explainer videos (1920×1080, 30 fps) with HyperFrames and free Edge Neural TTS.

## 1. Clarify Upfront

If unspecified, ask once in one short message:
- **Source**: topic, article/URL, or Gmail message (fetch Gmail via `personal-agent`).
- **Language & voice**: B2 English (`en-US-AndrewMultilingualNeural`, `--rate -4%`) or Spanish (`es-ES-AlvaroNeural` / `es-MX-JorgeNeural`, `--rate -4%`).
- **Scope & folder**: single video or series, target length (default 2–4 min), output folder (default `videos-estudio/<slug>`).

## 2. Audio-First Pipeline (Never Guess Speech Duration)

Generate and measure voice audio before writing scene timelines:

1. Outline 4–7 visual beats (intuition → mechanism → example → takeaway) and save short narration lines to `assets/voice/manifest.json` (`[{"id": "s1_01", "text": "..."}]`).
2. Run [scripts/generate_voice.py](scripts/generate_voice.py) (`uvx edge-tts`, `-16 LUFS` loudnorm + leading silence trim via `ffmpeg`, duration probe via `ffprobe`):
   ```bash
   python3 <skill-dir>/scripts/generate_voice.py \
     --lines assets/voice/manifest.json \
     --out-dir assets/voice \
     --voice en-US-AndrewMultilingualNeural \
     --rate -4%
   ```
   Re-running skips existing non-empty `.wav` clips and refreshes `assets/voice/timings.json`; pass `--force` to regenerate clips after editing narration text.
3. Compute every scene's `data-start`, `data-duration` (clip sum + `0.4s` pauses), `<audio>` offsets, and GSAP cues directly from `timings.json`.

## 3. Visual Contract

Read [references/scene-template.md](references/scene-template.md) before authoring HTML:
- **Palette**: `#0b1020` midnight grid canvas, `#eef2ff` ink, accents `#58c4dd`, `#f7d060`, `#83c167`, `#fc6255`, `#9a72ac`.
- **Bundled fonts only**: `EB Garamond`, `Inter`, `JetBrains Mono`.
- **Hard `>= 28px` text floor** across every label, axis tick, badge, and subtitle on 1920×1080.
- **Safe zones**: graphics inside 90% action-safe; headers and synced bottom subtitles inside 80% title-safe.
- **HyperFrames rules**: one scene per `compositions/<id>.html` inside `<template>`, GSAP `fromTo` only (never `from`), unique `id` on every `<audio>`, `window.__timelines["<id>"] = tl`.

## 4. Build, Check, Snapshot & Sequential Render

1. Scaffold: `npx hyperframes init <dir> --skip-skills --skill=hyperframes`.
2. Author `index.html` and `compositions/*.html` from [references/scene-template.md](references/scene-template.md).
3. Validate: `npx hyperframes check --json` — fix every error and weigh warnings.
4. Inspect key beats: `npx hyperframes snapshot --at <sec>` to catch clipped SVG labels or overlap.
5. **Ballast-safe render**: check `ballast_status`, close preview servers/browsers, and render **one video sequentially** (`npx hyperframes render --output out.mp4`) — never parallel Chrome/FFmpeg renders.

## References

| File | Purpose |
| --- | --- |
| [references/scene-template.md](references/scene-template.md) | `index.html`, `<template>` scene skeleton, palette, SVG width rules, render checklist |
| [scripts/generate_voice.py](scripts/generate_voice.py) | Edge TTS + `-16 LUFS` WAV normalization + `timings.json` CLI |
