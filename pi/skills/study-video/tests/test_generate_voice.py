from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import generate_voice


def _completed(
    command: list[str],
    returncode: int = 0,
    stdout: str = "",
    stderr: str = "",
) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args=command, returncode=returncode, stdout=stdout, stderr=stderr)


def _make_runner(
    *,
    recorded_commands: list[list[str]] | None = None,
    durations: dict[str, str] | None = None,
    default_duration: str = "2.5\n",
    edge_tts_failures: int = 0,
    fail_ffmpeg: bool = False,
    wav_bytes: bytes = b"fake-wav",
) -> Callable[..., subprocess.CompletedProcess[str]]:
    remaining_edge_failures = edge_tts_failures
    duration_map = durations or {}

    def runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        nonlocal remaining_edge_failures
        if recorded_commands is not None:
            recorded_commands.append(list(command))
        executable = command[0]
        if executable == "uvx":
            if remaining_edge_failures > 0:
                remaining_edge_failures -= 1
                return _completed(command, returncode=1, stderr="transient 503")
            raw_mp3_path = Path(command[command.index("--write-media") + 1])
            raw_mp3_path.write_bytes(b"fake-mp3")
            return _completed(command)
        if executable == "ffmpeg":
            output_path = Path(command[-1])
            output_path.write_bytes(wav_bytes)
            if fail_ffmpeg:
                return _completed(command, returncode=1, stderr="ffmpeg encode error")
            return _completed(command)
        if executable == "ffprobe":
            probed_name = Path(command[-1]).name
            return _completed(command, stdout=duration_map.get(probed_name, default_duration))
        raise AssertionError(f"Unexpected command: {command}")

    return runner


class TestLoadLines(unittest.TestCase):
    def test_loads_valid_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps(
                    [
                        {"id": "v1_01", "text": "Hello world."},
                        {"id": "v1-02", "text": "  Second line.  "},
                    ]
                ),
                encoding="utf-8",
            )

            lines = generate_voice.load_lines(manifest_path)

            self.assertEqual(
                lines,
                [
                    generate_voice.VoiceLine(clip_id="v1_01", text="Hello world."),
                    generate_voice.VoiceLine(clip_id="v1-02", text="Second line."),
                ],
            )

    def test_rejects_invalid_manifests(self) -> None:
        cases = [
            ("empty list", [], "non-empty"),
            ("invalid id", [{"id": "../escape", "text": "Valid text"}], "id"),
            (
                "duplicate id",
                [{"id": "v1_01", "text": "First"}, {"id": "v1_01", "text": "Second"}],
                "duplicate",
            ),
            ("empty text", [{"id": "v1_01", "text": "   "}], "text"),
        ]
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            for label, payload, expected_error in cases:
                with self.subTest(case=label):
                    manifest_path.write_text(json.dumps(payload), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, expected_error):
                        generate_voice.load_lines(manifest_path)


class TestGenerateVoiceClips(unittest.TestCase):
    def test_synthesizes_normalizes_probes_cleans_mp3_and_writes_timings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            recorded_commands: list[list[str]] = []

            lines = [generate_voice.VoiceLine(clip_id="v1_01", text="Vectors scale space.")]
            timed_lines = generate_voice.generate_voice_clips(
                lines,
                output_dir,
                voice="es-ES-AlvaroNeural",
                rate="-2%",
                runner=_make_runner(recorded_commands=recorded_commands, default_duration="3.45678\n"),
                sleep_fn=lambda _: None,
            )

            self.assertEqual(
                timed_lines,
                [generate_voice.TimedLine(clip_id="v1_01", duration=3.457, text="Vectors scale space.")],
            )
            self.assertEqual([command[0] for command in recorded_commands], ["uvx", "ffmpeg", "ffprobe"])
            self.assertEqual(
                recorded_commands[0],
                [
                    "uvx",
                    "edge-tts",
                    "--voice",
                    "es-ES-AlvaroNeural",
                    "--rate=-2%",
                    "--text",
                    "Vectors scale space.",
                    "--write-media",
                    str(output_dir / "v1_01_raw.mp3"),
                ],
            )
            self.assertIn(
                "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-50dB,loudnorm=I=-16:TP=-1.5:LRA=11",
                recorded_commands[1],
            )
            self.assertIn("44100", recorded_commands[1])
            self.assertIn("1", recorded_commands[1])
            self.assertEqual(recorded_commands[1][-1], str(output_dir / "v1_01.tmp.wav"))
            self.assertFalse((output_dir / "v1_01_raw.mp3").exists())
            self.assertFalse((output_dir / "v1_01.tmp.wav").exists())
            self.assertTrue((output_dir / "v1_01.wav").exists())

            timings_payload = json.loads((output_dir / "timings.json").read_text(encoding="utf-8"))
            self.assertEqual(
                timings_payload,
                [{"id": "v1_01", "duration": 3.457, "text": "Vectors scale space."}],
            )

    def test_resumes_by_skipping_existing_non_empty_wav_and_resynthesizing_empty_wav(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            output_dir.mkdir(parents=True)
            (output_dir / "v1_01.wav").write_bytes(b"already-rendered-audio")
            (output_dir / "v1_02.wav").write_bytes(b"")
            recorded_commands: list[list[str]] = []

            lines = [
                generate_voice.VoiceLine(clip_id="v1_01", text="Cached line."),
                generate_voice.VoiceLine(clip_id="v1_02", text="Empty file must regenerate."),
            ]
            timed_lines = generate_voice.generate_voice_clips(
                lines,
                output_dir,
                runner=_make_runner(
                    recorded_commands=recorded_commands,
                    durations={"v1_01.wav": "2.1004\n", "v1_02.wav": "4.9996\n"},
                ),
                sleep_fn=lambda _: None,
            )

            self.assertEqual(
                [command[0] for command in recorded_commands],
                ["ffprobe", "uvx", "ffmpeg", "ffprobe"],
            )
            self.assertEqual(
                timed_lines,
                [
                    generate_voice.TimedLine(clip_id="v1_01", duration=2.1, text="Cached line."),
                    generate_voice.TimedLine(clip_id="v1_02", duration=5.0, text="Empty file must regenerate."),
                ],
            )

    def test_retries_edge_tts_with_linear_backoff_and_succeeds(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            recorded_commands: list[list[str]] = []
            sleeps: list[float] = []

            timed_lines = generate_voice.generate_voice_clips(
                [generate_voice.VoiceLine(clip_id="v1_01", text="Retry me.")],
                output_dir,
                max_attempts=4,
                runner=_make_runner(
                    recorded_commands=recorded_commands,
                    edge_tts_failures=2,
                    default_duration="1.25\n",
                ),
                sleep_fn=sleeps.append,
            )

            edge_tts_calls = [command for command in recorded_commands if command[0] == "uvx"]
            self.assertEqual(len(edge_tts_calls), 3)
            self.assertEqual(sleeps, [2, 4])
            self.assertEqual(timed_lines[0].duration, 1.25)

    def test_raises_after_exhausting_max_attempts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            sleeps: list[float] = []

            with self.assertRaisesRegex(RuntimeError, "v1_01"):
                generate_voice.generate_voice_clips(
                    [generate_voice.VoiceLine(clip_id="v1_01", text="Will fail.")],
                    output_dir,
                    max_attempts=3,
                    runner=_make_runner(edge_tts_failures=5),
                    sleep_fn=sleeps.append,
                )

            self.assertEqual(sleeps, [2, 4])

    def test_force_regenerates_existing_wav_atomically_and_cleans_tmp_on_ffmpeg_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps([{"id": "v1_01", "text": "Updated narration."}]),
                encoding="utf-8",
            )
            output_dir = Path(temporary_directory) / "voice"
            output_dir.mkdir(parents=True)
            wav_path = output_dir / "v1_01.wav"
            wav_path.write_bytes(b"old-audio")

            recorded_commands: list[list[str]] = []
            exit_code = generate_voice.main(
                ["--lines", str(manifest_path), "--out-dir", str(output_dir), "--force"],
                runner=_make_runner(recorded_commands=recorded_commands, wav_bytes=b"new-audio"),
                sleep_fn=lambda _: None,
            )

            self.assertEqual(exit_code, 0)
            self.assertEqual([command[0] for command in recorded_commands], ["uvx", "ffmpeg", "ffprobe"])
            self.assertEqual(wav_path.read_bytes(), b"new-audio")
            self.assertFalse((output_dir / "v1_01.tmp.wav").exists())

            with self.assertRaisesRegex(RuntimeError, "ffmpeg"):
                generate_voice.generate_voice_clips(
                    [generate_voice.VoiceLine(clip_id="v1_01", text="Will fail in ffmpeg.")],
                    output_dir,
                    force=True,
                    runner=_make_runner(fail_ffmpeg=True, wav_bytes=b"partial-corrupt"),
                    sleep_fn=lambda _: None,
                )

            self.assertFalse((output_dir / "v1_01.tmp.wav").exists())
            self.assertEqual(wav_path.read_bytes(), b"new-audio")

    def test_cli_main_parses_arguments_and_runs_pipeline(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps([{"id": "v1_01", "text": "CLI line."}]),
                encoding="utf-8",
            )
            output_dir = Path(temporary_directory) / "out"

            exit_code = generate_voice.main(
                [
                    "--lines",
                    str(manifest_path),
                    "--out-dir",
                    str(output_dir),
                    "--voice",
                    "en-US-AndrewMultilingualNeural",
                    "--rate",
                    "-4%",
                ],
                runner=_make_runner(default_duration="2.5\n"),
                sleep_fn=lambda _: None,
            )

            self.assertEqual(exit_code, 0)
            timings_payload = json.loads((output_dir / "timings.json").read_text(encoding="utf-8"))
            self.assertEqual(timings_payload, [{"id": "v1_01", "duration": 2.5, "text": "CLI line."}])


if __name__ == "__main__":
    unittest.main()
