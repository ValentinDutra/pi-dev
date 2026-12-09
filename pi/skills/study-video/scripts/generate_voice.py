#!/usr/bin/env python3
"""Generate normalized narration WAV clips and timings.json via edge-tts and ffmpeg."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

VALID_CLIP_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
DEFAULT_VOICE = "en-US-AndrewMultilingualNeural"
DEFAULT_RATE = "-4%"
DEFAULT_MAX_ATTEMPTS = 4
AUDIO_FILTER_CHAIN = (
    "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-50dB,"
    "loudnorm=I=-16:TP=-1.5:LRA=11"
)


@dataclass(frozen=True)
class VoiceLine:
    clip_id: str
    text: str


@dataclass(frozen=True)
class TimedLine:
    clip_id: str
    duration: float
    text: str


def load_lines(manifest_path: Path) -> list[VoiceLine]:
    raw_payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(raw_payload, list) or not raw_payload:
        raise ValueError("Manifest must be a non-empty JSON list of {id, text} entries.")

    seen_ids: set[str] = set()
    lines: list[VoiceLine] = []
    for index, entry in enumerate(raw_payload):
        if not isinstance(entry, dict):
            raise ValueError(f"Manifest entry at index {index} must be a JSON object.")

        clip_id = entry.get("id")
        if not isinstance(clip_id, str) or not VALID_CLIP_ID_PATTERN.match(clip_id):
            raise ValueError(
                f"Invalid clip id at index {index}: {clip_id!r}. Must match ^[A-Za-z0-9_-]+$."
            )
        if clip_id in seen_ids:
            raise ValueError(f"Manifest contains duplicate clip id: {clip_id!r}.")
        seen_ids.add(clip_id)

        raw_text = entry.get("text")
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise ValueError(f"Clip {clip_id!r} must have non-empty text.")

        lines.append(VoiceLine(clip_id=clip_id, text=raw_text.strip()))

    return lines


def _synthesize_mp3(
    line: VoiceLine,
    raw_mp3_path: Path,
    *,
    voice: str,
    rate: str,
    max_attempts: int,
    runner: Callable[..., subprocess.CompletedProcess[str]],
    sleep_fn: Callable[[float], None],
) -> None:
    # edge-tts parses negative rates like -4% as flags unless passed with '='.
    command = [
        "uvx",
        "edge-tts",
        "--voice",
        voice,
        f"--rate={rate}",
        "--text",
        line.text,
        "--write-media",
        str(raw_mp3_path),
    ]
    last_error = ""
    for attempt in range(1, max_attempts + 1):
        completed = runner(command, capture_output=True, text=True, check=False)
        if completed.returncode == 0 and raw_mp3_path.is_file() and raw_mp3_path.stat().st_size > 0:
            return
        last_error = (completed.stderr or completed.stdout or f"exit code {completed.returncode}").strip()
        if attempt < max_attempts:
            sleep_fn(2 * attempt)

    raw_mp3_path.unlink(missing_ok=True)
    raise RuntimeError(
        f"edge-tts failed for clip {line.clip_id!r} after {max_attempts} attempts: {last_error}"
    )


def _normalize_to_wav(
    raw_mp3_path: Path,
    wav_path: Path,
    *,
    clip_id: str,
    runner: Callable[..., subprocess.CompletedProcess[str]],
) -> None:
    temporary_wav_path = wav_path.with_name(f"{clip_id}.tmp.wav")
    command = [
        "ffmpeg",
        "-y",
        "-i",
        str(raw_mp3_path),
        "-af",
        AUDIO_FILTER_CHAIN,
        "-ar",
        "44100",
        "-ac",
        "1",
        str(temporary_wav_path),
    ]
    try:
        completed = runner(command, capture_output=True, text=True, check=False)
        if completed.returncode != 0:
            error_detail = (completed.stderr or completed.stdout or f"exit code {completed.returncode}").strip()
            raise RuntimeError(f"ffmpeg failed for clip {clip_id!r}: {error_detail}")
        os.replace(temporary_wav_path, wav_path)
    finally:
        raw_mp3_path.unlink(missing_ok=True)
        temporary_wav_path.unlink(missing_ok=True)


def _probe_duration(
    wav_path: Path,
    *,
    clip_id: str,
    runner: Callable[..., subprocess.CompletedProcess[str]],
) -> float:
    command = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(wav_path),
    ]
    completed = runner(command, capture_output=True, text=True, check=False)
    if completed.returncode != 0:
        error_detail = (completed.stderr or completed.stdout or f"exit code {completed.returncode}").strip()
        raise RuntimeError(f"ffprobe failed for clip {clip_id!r}: {error_detail}")

    try:
        duration_seconds = float(completed.stdout.strip())
    except ValueError as error:
        raise RuntimeError(
            f"ffprobe returned non-numeric duration for clip {clip_id!r}: {completed.stdout!r}"
        ) from error
    return round(duration_seconds, 3)


def generate_voice_clips(
    lines: Sequence[VoiceLine],
    out_dir: Path,
    *,
    voice: str = DEFAULT_VOICE,
    rate: str = DEFAULT_RATE,
    max_attempts: int = DEFAULT_MAX_ATTEMPTS,
    force: bool = False,
    runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> list[TimedLine]:
    if max_attempts < 1:
        raise ValueError("max_attempts must be at least 1.")

    out_dir.mkdir(parents=True, exist_ok=True)
    timed_lines: list[TimedLine] = []

    for line in lines:
        wav_path = out_dir / f"{line.clip_id}.wav"
        has_existing_clip = not force and wav_path.is_file() and wav_path.stat().st_size > 0
        if not has_existing_clip:
            raw_mp3_path = out_dir / f"{line.clip_id}_raw.mp3"
            _synthesize_mp3(
                line,
                raw_mp3_path,
                voice=voice,
                rate=rate,
                max_attempts=max_attempts,
                runner=runner,
                sleep_fn=sleep_fn,
            )
            _normalize_to_wav(raw_mp3_path, wav_path, clip_id=line.clip_id, runner=runner)

        duration = _probe_duration(wav_path, clip_id=line.clip_id, runner=runner)
        timed_lines.append(TimedLine(clip_id=line.clip_id, duration=duration, text=line.text))

    timings_path = out_dir / "timings.json"
    timings_payload = [
        {"id": timed_line.clip_id, "duration": timed_line.duration, "text": timed_line.text}
        for timed_line in timed_lines
    ]
    timings_path.write_text(
        json.dumps(timings_payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return timed_lines


def _normalize_negative_rate_args(argv: Sequence[str]) -> list[str]:
    # Python's argparse rejects '--rate -4%' as an unknown option because '-4%' starts with '-'.
    normalized: list[str] = []
    index = 0
    while index < len(argv):
        argument = argv[index]
        if argument == "--rate" and index + 1 < len(argv) and argv[index + 1].startswith("-"):
            normalized.append(f"--rate={argv[index + 1]}")
            index += 2
            continue
        normalized.append(argument)
        index += 1
    return normalized


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate normalized WAV narration clips and timings.json via edge-tts and ffmpeg."
    )
    parser.add_argument("--lines", type=Path, required=True, help="Path to manifest JSON file.")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for WAV clips and timings.json.")
    parser.add_argument("--voice", default=DEFAULT_VOICE, help="Edge TTS voice name (default: %(default)s).")
    parser.add_argument("--rate", default=DEFAULT_RATE, help="Edge TTS speaking rate (default: %(default)s).")
    parser.add_argument("--force", action="store_true", help="Regenerate existing non-empty WAV clips.")
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    arguments = build_argument_parser().parse_args(_normalize_negative_rate_args(raw_argv))
    lines = load_lines(arguments.lines)
    generate_voice_clips(
        lines,
        arguments.out_dir,
        voice=arguments.voice,
        rate=arguments.rate,
        force=arguments.force,
        runner=runner,
        sleep_fn=sleep_fn,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
