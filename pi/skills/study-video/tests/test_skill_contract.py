from __future__ import annotations

import re
import subprocess
import tempfile
import unittest
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[4]
INSTALL_SCRIPT = REPO_ROOT / "scripts" / "install-study-video.sh"
SKILL_FILE = SKILL_DIR / "SKILL.md"
VALID_SKILL_NAME_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MARKDOWN_LINK_PATTERN = re.compile(r"\[[^\]]+\]\(([^)]+)\)")


def _parse_frontmatter(content: str) -> dict[str, str]:
    lines = content.splitlines()
    if len(lines) < 3 or lines[0].strip() != "---":
        raise AssertionError("SKILL.md must start with YAML frontmatter delimited by '---'.")

    closing_index = None
    for index in range(1, len(lines)):
        if lines[index].strip() == "---":
            closing_index = index
            break
    if closing_index is None:
        raise AssertionError("SKILL.md YAML frontmatter is missing a closing '---' delimiter.")

    fields: dict[str, str] = {}
    for line in lines[1:closing_index]:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if ":" not in stripped:
            raise AssertionError(f"Malformed frontmatter line: {line!r}")
        key, raw_value = stripped.split(":", 1)
        value = raw_value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        fields[key.strip()] = value
    return fields


class TestSkillContract(unittest.TestCase):
    def test_skill_markdown_frontmatter_matches_pi_and_bb_contract(self) -> None:
        self.assertTrue(SKILL_FILE.is_file(), f"Missing {SKILL_FILE}")
        content = SKILL_FILE.read_text(encoding="utf-8")
        frontmatter = _parse_frontmatter(content)

        name = frontmatter.get("name", "")
        description = frontmatter.get("description", "")

        self.assertEqual(name, SKILL_DIR.name)
        self.assertLessEqual(len(name), 64)
        self.assertRegex(name, VALID_SKILL_NAME_PATTERN)
        self.assertTrue(description, "Frontmatter description must be non-empty.")
        self.assertLessEqual(len(description), 1024)

    def test_skill_markdown_is_under_four_kilobytes(self) -> None:
        self.assertTrue(SKILL_FILE.is_file(), f"Missing {SKILL_FILE}")
        size_in_bytes = SKILL_FILE.stat().st_size
        self.assertLess(size_in_bytes, 4096, f"SKILL.md is {size_in_bytes} bytes; must be < 4096 bytes.")

    def test_every_local_link_in_skill_markdown_resolves_to_existing_file(self) -> None:
        self.assertTrue(SKILL_FILE.is_file(), f"Missing {SKILL_FILE}")
        content = SKILL_FILE.read_text(encoding="utf-8")
        links = MARKDOWN_LINK_PATTERN.findall(content)
        local_links = [
            target.split("#", 1)[0]
            for target in links
            if not target.startswith(("http://", "https://", "mailto:", "#"))
        ]
        self.assertTrue(local_links, "SKILL.md should link to its local reference/script files.")
        for relative_target in local_links:
            resolved_path = (SKILL_DIR / relative_target).resolve()
            self.assertTrue(
                resolved_path.is_file(),
                f"Local link {relative_target!r} in SKILL.md does not exist at {resolved_path}.",
            )

    def test_installer_copies_skill_to_pi_and_bb_excluding_tests_and_pycache(self) -> None:
        self.assertTrue(INSTALL_SCRIPT.is_file(), f"Missing {INSTALL_SCRIPT}")
        with tempfile.TemporaryDirectory() as temporary_directory:
            pi_skills_dir = Path(temporary_directory) / "pi-skills"
            bb_skills_dir = Path(temporary_directory) / "bb-skills"
            stale_file = pi_skills_dir / "study-video" / "stale.txt"
            stale_file.parent.mkdir(parents=True)
            stale_file.write_text("remove me", encoding="utf-8")

            command = [
                str(INSTALL_SCRIPT),
                "--pi-dir",
                str(pi_skills_dir),
                "--bb-dir",
                str(bb_skills_dir),
            ]
            for _ in range(2):
                completed = subprocess.run(command, capture_output=True, text=True, check=False)
                self.assertEqual(
                    completed.returncode,
                    0,
                    f"Installer failed: {completed.stderr or completed.stdout}",
                )

            self.assertFalse(stale_file.exists(), "Installer should remove stale files on sync.")
            for destination_root in (pi_skills_dir, bb_skills_dir):
                installed_dir = destination_root / "study-video"
                self.assertTrue((installed_dir / "SKILL.md").is_file())
                self.assertTrue((installed_dir / "references" / "scene-template.md").is_file())
                self.assertTrue((installed_dir / "scripts" / "generate_voice.py").is_file())
                self.assertFalse((installed_dir / "tests").exists())
                self.assertFalse((installed_dir / "scripts" / "__pycache__").exists())


if __name__ == "__main__":
    unittest.main()
