# Study Video Scene Template & Visual Contract

Copy-paste starting points for 3Blue1Brown-style HyperFrames explainer videos (1920×1080, 30 fps).

## Palette & Typography

| Role | Token | Value |
| --- | --- | --- |
| Background | `--bg-canvas` | `#0b1020` |
| Surface card | `--bg-surface` | `#121a30` |
| Grid lines | `--grid-line` | `#1b2540` |
| Primary ink | `--ink-primary` | `#eef2ff` |
| Secondary ink | `--ink-muted` | `#a9b7d6` |
| Primary accent (Blue) | `--accent-blue` | `#58c4dd` |
| Highlight (Yellow) | `--accent-yellow` | `#f7d060` |
| Positive / Result (Green) | `--accent-green` | `#83c167` |
| Warning / Contrast (Coral) | `--accent-coral` | `#fc6255` |
| Secondary accent (Purple) | `--accent-purple` | `#9a72ac` |

### Bundled HyperFrames Fonts & `>= 28px` Text Floor

Only use HyperFrames bundled fonts (resolved by name without extra downloads):
- **Display / math headers**: `'EB Garamond', serif` — `52px` to `64px`
- **Body / diagram labels / subtitles**: `'Inter', sans-serif` — subtitles `34px` to `38px`, diagram labels `30px` to `34px`
- **Code / equations / indices**: `'JetBrains Mono', monospace` — `28px` to `34px`

**Never go below `28px`** anywhere on a 1920×1080 canvas (including axis ticks, footnotes, and badge text).

## Root Composition (`index.html`)

- Set root `data-duration` to the sum of all scene durations computed from `assets/voice/timings.json`.
- Keep sequential scenes on `data-track-index="1"` (`data-track-kind="graphics"`) and sequential voice clips on `data-track-index="2"`.
- Every `<audio>` tag MUST have a unique `id` and relative `assets/...` path (no leading `/`, no `crossorigin`).

```html
<!doctype html>
<html
  lang="en"
  data-composition-variables='[
    {"id":"video_title","type":"string","label":"Video Title","default":"How Attention Weights Work"}
  ]'
>
  <head>
    <meta charset="utf-8" />
    <title>Study Video</title>
    <style>
      html,
      body {
        margin: 0;
        padding: 0;
        background: #0b1020;
        overflow: hidden;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="main"
      data-start="0"
      data-duration="12.0"
      data-width="1920"
      data-height="1080"
    >
      <!-- Scene hosts share track 1 (back-to-back, non-overlapping) -->
      <div
        id="scene-01"
        data-composition-id="scene-01"
        data-composition-src="compositions/scene-01.html"
        data-start="0"
        data-duration="12.0"
        data-track-index="1"
        data-track-kind="graphics"
        data-width="1920"
        data-height="1080"
      ></div>

      <!-- Voice clips share track 2; timestamps come from assets/voice/timings.json -->
      <audio
        id="voice-s1-01"
        class="clip"
        src="assets/voice/s1_01.wav"
        data-start="0.4"
        data-duration="5.2"
        data-track-index="2"
        data-volume="1"
      ></audio>
      <audio
        id="voice-s1-02"
        class="clip"
        src="assets/voice/s1_02.wav"
        data-start="6.0"
        data-duration="5.4"
        data-track-index="2"
        data-volume="1"
      ></audio>
    </div>

    <script>
      window.__timelines = window.__timelines || {};
      window.__timelines["main"] = gsap.timeline({ paused: true });
    </script>
  </body>
</html>
```

## Scene Skeleton (`compositions/scene-01.html`)

Contract reminders:
- Wrap all `<style>`, markup, and `<script>` inside `<template>`.
- Host `data-composition-id`, scene `#root[data-composition-id]`, and `window.__timelines["..."]` key MUST match exactly.
- Prefix element IDs with the scene id (`#s1-...`) so IDs stay globally unique.
- Always use `tl.fromTo(...)` (never `tl.from(...)`) so seeking backward stays deterministic.
- Never animate `display`, `visibility`, or `autoAlpha` on a `.clip`; animate a child element instead.

```html
<template>
  <style>
    #root {
      position: absolute;
      inset: 0;
      font-family: "Inter", sans-serif;
      color: #eef2ff;
    }

    #s1-bg {
      position: absolute;
      inset: 0;
      background-color: #0b1020;
      background-image:
        linear-gradient(to right, rgba(27, 37, 64, 0.75) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(27, 37, 64, 0.75) 1px, transparent 1px);
      background-size: 64px 64px;
    }

    /* 80% title-safe zone: 192px horizontal margin, 108px vertical margin */
    #s1-header {
      position: absolute;
      top: 108px;
      left: 192px;
      right: 192px;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
    }

    #s1-title {
      margin: 0;
      font-family: "EB Garamond", serif;
      font-size: 56px;
      font-weight: 700;
      color: #eef2ff;
      letter-spacing: 0.01em;
    }

    #s1-badge {
      font-family: "JetBrains Mono", monospace;
      font-size: 28px;
      color: #58c4dd;
      background: rgba(88, 196, 221, 0.12);
      border: 2px solid rgba(88, 196, 221, 0.45);
      border-radius: 10px;
      padding: 6px 18px;
    }

    /* 90% action-safe stage centered between header and subtitles */
    #s1-stage {
      position: absolute;
      top: 190px;
      left: 96px;
      width: 1728px;
      height: 660px;
    }

    /* Synced subtitle bar inside 80% title-safe bottom area */
    #s1-subtitle-wrap {
      position: absolute;
      bottom: 108px;
      left: 192px;
      right: 192px;
      display: flex;
      justify-content: center;
      pointer-events: none;
    }

    .s1-subtitle-line {
      position: absolute;
      bottom: 0;
      opacity: 0;
      max-width: 1480px;
      padding: 14px 28px;
      border-radius: 12px;
      background: rgba(11, 16, 32, 0.88);
      border: 1px solid rgba(169, 183, 214, 0.25);
      font-family: "Inter", sans-serif;
      font-size: 34px;
      line-height: 1.3;
      text-align: center;
      color: #eef2ff;
    }
  </style>

  <div id="root" data-composition-id="scene-01" data-width="1920" data-height="1080">
    <div id="s1-bg"></div>

    <header id="s1-header">
      <h1 id="s1-title" data-var-text="video_title">How Attention Weights Work</h1>
      <span id="s1-badge">01 / INTUITION</span>
    </header>

    <svg id="s1-stage" viewBox="0 0 1728 660" xmlns="http://www.w3.org/2000/svg">
      <!-- Example diagram nodes sized with >= 24px horizontal text padding -->
      <g id="s1-node-input">
        <rect x="180" y="275" width="360" height="120" rx="16" fill="#121a30" stroke="#58c4dd" stroke-width="3" />
        <text x="360" y="335" fill="#eef2ff" font-family="Inter, sans-serif" font-size="32" font-weight="700" text-anchor="middle" dominant-baseline="central">
          Query Vector
        </text>
      </g>

      <line id="s1-arrow-line" x1="540" y1="335" x2="800" y2="335" stroke="#f7d060" stroke-width="4" stroke-dasharray="260" stroke-dashoffset="260" />

      <g id="s1-node-output">
        <rect x="810" y="275" width="440" height="120" rx="16" fill="#121a30" stroke="#83c167" stroke-width="3" />
        <text x="1030" y="335" fill="#eef2ff" font-family="Inter, sans-serif" font-size="32" font-weight="700" text-anchor="middle" dominant-baseline="central">
          Weighted Context
        </text>
      </g>
    </svg>

    <div id="s1-subtitle-wrap">
      <div id="s1-sub-01" class="s1-subtitle-line">
        Start with one concrete question: which words matter most right now?
      </div>
      <div id="s1-sub-02" class="s1-subtitle-line">
        The query compares itself against every key to produce a weighted context.
      </div>
    </div>
  </div>

  <script>
    const tl = gsap.timeline({ paused: true });

    // Beat 1: 0.4s -> 5.6s (matches voice-s1-01)
    tl.fromTo("#s1-header", { opacity: 0, y: -16 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 0.0);
    tl.fromTo("#s1-node-input", { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 0.4);
    tl.fromTo("#s1-sub-01", { opacity: 0 }, { opacity: 1, duration: 0.2 }, 0.4);
    tl.fromTo("#s1-sub-01", { opacity: 1 }, { opacity: 0, duration: 0.2, immediateRender: false }, 5.6);

    // Beat 2: 6.0s -> 11.4s (matches voice-s1-02)
    tl.fromTo("#s1-arrow-line", { strokeDashoffset: 260 }, { strokeDashoffset: 0, duration: 0.7, ease: "power2.out" }, 6.0);
    tl.fromTo("#s1-node-output", { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 6.4);
    tl.fromTo("#s1-sub-02", { opacity: 0 }, { opacity: 1, duration: 0.2 }, 6.0);
    tl.fromTo("#s1-sub-02", { opacity: 1 }, { opacity: 0, duration: 0.2, immediateRender: false }, 11.4);

    window.__timelines = window.__timelines || {};
    window.__timelines["scene-01"] = tl;
  </script>
</template>
```

## SVG Text-Width & Layout Checklist

Before running `render`, verify every SVG box and label against these rules:
1. **Box width formula**: `min_width = ceil(characters * fontSize * 0.62) + 48` (gives `>= 24px` padding on left and right). For uppercase or bold `Inter`/`JetBrains Mono`, use `0.68` instead of `0.62`.
2. **Center cleanly**: set `text-anchor="middle"` and `dominant-baseline="central"` at the exact `<rect>` midpoint `(x + width / 2, y + height / 2)`.
3. **Never clip text**: never rely on `<rect>` to truncate overflowing `<text>`; either widen the `<rect>` or split into two `<tspan>` lines with `dy="1.25em"`.
4. **Visible strokes**: use `stroke-width >= 3` for connectors and axes, `>= 2` for secondary dividers, so lines survive H.264 chroma subsampling cleanly.
5. **Visual verification**: snapshot at least one frame per beat (`npx hyperframes snapshot --at <sec>`) and inspect the PNG before rendering.

## Sequential Render & Ballast Rule

Rendering spins up Chromium and FFmpeg and spikes RAM:
1. Run `ballast_status` first; if memory headroom is tight, close preview servers, browsers, or idle dev processes before starting.
2. Run `npx hyperframes check --json` and confirm zero errors.
3. Render **one video at a time** sequentially (`npx hyperframes render --output out.mp4`). Never launch parallel `hyperframes render` jobs for a multi-part series.
4. After rendering, close any temporary preview server so RAM returns to idle immediately.
