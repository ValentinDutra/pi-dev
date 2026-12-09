from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import generate_voice


def _completed(command: list[str], returncode: int = 0, stdout: str = "", stderr: str = "") -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args=command, returncode=returncode, stdout=stdout, stderr=stderr)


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

    def test_rejects_empty_list(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text("[]", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "non-empty"):
                generate_voice.load_lines(manifest_path)

    def test_rejects_invalid_clip_id(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps([{"id": "../escape", "text": "Valid text"}]),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "id"):
                generate_voice.load_lines(manifest_path)

    def test_rejects_duplicate_clip_id(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps(
                    [
                        {"id": "v1_01", "text": "First"},
                        {"id": "v1_01", "text": "Second"},
                    ]
                ),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "duplicate"):
                generate_voice.load_lines(manifest_path)

    def test_rejects_empty_text(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps([{"id": "v1_01", "text": "   "}]),
                encoding="utf-8",
            )

            with self.assertRaisesRegex(ValueError, "text"):
                generate_voice.load_lines(manifest_path)


class TestGenerateVoiceClips(unittest.TestCase):
    def test_synthesizes_normalizes_probes_cleans_mp3_and_writes_timings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            recorded_commands: list[list[str]] = []

            def fake_runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
                recorded_commands.append(list(command))
                executable = command[0]
                if executable == "uvx":
                    raw_mp3_path = Path(command[command.index("--write-media") + 1])
                    raw_mp3_path.write_bytes(b"fake-mp3")
                    return _completed(command)
                if executable == "ffmpeg":
                    wav_path = Path(command[-1])
                    wav_path.write_bytes(b"fake-wav")
                    return _completed(command)
                if executable == "ffprobe":
                    return _completed(command, stdout="3.45678\n")
                raise AssertionError(f"Unexpected command: {command}")

            lines = [generate_voice.VoiceLine(clip_id="v1_01", text="Vectors scale space.")]
            timed_lines = generate_voice.generate_voice_clips(
                lines,
                output_dir,
                voice="es-ES-AlvaroNeural",
                rate="-2%",
                runner=fake_runner,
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
            self.assertFalse((output_dir / "v1_01_raw.mp3").exists())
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

            def fake_runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
                recorded_commands.append(list(command))
                executable = command[0]
                if executable == "uvx":
                    Path(command[command.index("--write-media") + 1]).write_bytes(b"mp3")
                    return _completed(command)
                if executable == "ffmpeg":
                    Path(command[-1]).write_bytes(b"wav")
                    return _completed(command)
                if executable == "ffprobe":
                    duration = "2.1004\n" if command[-1].endswith("v1_01.wav") else "4.9996\n"
                    return _completed(command, stdout=duration)
                raise AssertionError(f"Unexpected command: {command}")

            lines = [
                generate_voice.VoiceLine(clip_id="v1_01", text="Cached line."),
                generate_voice.VoiceLine(clip_id="v1_02", text="Empty file must regenerate."),
            ]
            timed_lines = generate_voice.generate_voice_clips(
                lines,
                output_dir,
                runner=fake_runner,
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
            edge_tts_attempts = 0
            sleeps: list[float] = []

            def fake_runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
                nonlocal edge_tts_attempts
                executable = command[0]
                if executable == "uvx":
                    edge_tts_attempts += 1
                    if edge_tts_attempts < 3:
                        return _completed(command, returncode=1, stderr="transient 503")
                    Path(command[command.index("--write-media") + 1]).write_bytes(b"mp3")
                    return _completed(command)
                if executable == "ffmpeg":
                    Path(command[-1]).write_bytes(b"wav")
                    return _completed(command)
                if executable == "ffprobe":
                    return _completed(command, stdout="1.25\n")
                raise AssertionError(f"Unexpected command: {command}")

            timed_lines = generate_voice.generate_voice_clips(
                [generate_voice.VoiceLine(clip_id="v1_01", text="Retry me.")],
                output_dir,
                max_attempts=4,
                runner=fake_runner,
                sleep_fn=sleeps.append,
            )

            self.assertEqual(edge_tts_attempts, 3)
            self.assertEqual(sleeps, [2, 4])
            self.assertEqual(timed_lines[0].duration, 1.25)

    def test_raises_after_exhausting_max_attempts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            output_dir = Path(temporary_directory) / "voice"
            sleeps: list[float] = []

            def fake_runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
                return _completed(command, returncode=1, stderr="network down")

            with self.assertRaisesRegex(RuntimeError, "v1_01"):
                generate_voice.generate_voice_clips(
                    [generate_voice.VoiceLine(clip_id="v1_01", text="Will fail.")],
                    output_dir,
                    max_attempts=3,
                    runner=fake_runner,
                    sleep_fn=sleeps.append,
                )

            self.assertEqual(sleeps, [2, 4])

    def test_cli_main_parses_arguments_and_runs_pipeline(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            manifest_path = Path(temporary_directory) / "manifest.json"
            manifest_path.write_text(
                json.dumps([{"id": "v1_01", "text": "CLI line."}]),
                encoding="utf-8",
            )
            output_dir = Path(temporary_directory) / "out"

            def fake_runner(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
                if command[0] == "uvx":
                    Path(command[command.index("--write-media") + 1]).write_bytes(b"mp3")
                    return _completed(command)
                if command[0] == "ffmpeg":
                    Path(command[-1]).write_bytes(b"wav")
                    return _completed(command)
                if command[0] == "ffprobe":
                    return _completed(command, stdout="2.5\n")
                raise AssertionError(f"Unexpected command: {command}")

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
                runner=fake_runner,
                sleep_fn=lambda _: None,
            )

            self.assertEqual(exit_code, 0)
            timings_payload = json.loads((output_dir / "timings.json").read_text(encoding="utf-8"))
            self.assertEqual(timings_payload, [{"id": "v1_01", "duration": 2.5, "text": "CLI line."}])


if __name__ == "__main__":
    unittest.main()
