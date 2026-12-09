#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_SOURCE="$REPO_ROOT/pi/skills/study-video"
PI_SKILLS_DIR="$HOME/.pi/agent/skills"
BB_SKILLS_DIR="$HOME/.bb/skills"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pi-dir) PI_SKILLS_DIR="${2:?--pi-dir requires a path}"; shift 2 ;;
    --bb-dir) BB_SKILLS_DIR="${2:?--bb-dir requires a path}"; shift 2 ;;
    -h|--help) echo "Usage: $0 [--pi-dir <path>] [--bb-dir <path>]"; exit 0 ;;
    *) echo "Error: unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [ ! -d "$SKILL_SOURCE" ]; then
  echo "Error: skill source directory not found: $SKILL_SOURCE" >&2
  exit 1
fi

install_to() {
  local destination_root="$1"
  local destination_dir="$destination_root/study-video"
  mkdir -p "$destination_dir"
  rsync -a --delete --delete-excluded \
    --exclude='tests' \
    --exclude='tests/**' \
    --exclude='__pycache__' \
    --exclude='__pycache__/**' \
    --exclude='*.pyc' \
    --exclude='.DS_Store' \
    "$SKILL_SOURCE/" "$destination_dir/"
  echo "Installed study-video to $destination_dir"
}

install_to "$PI_SKILLS_DIR"
install_to "$BB_SKILLS_DIR"
