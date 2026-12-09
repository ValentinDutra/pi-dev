#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_SOURCE="$REPO_ROOT/pi/skills/study-video"
PI_SKILLS_DIR="$HOME/.pi/agent/skills"
BB_SKILLS_DIR="$HOME/.bb/skills"

usage() {
  cat <<'EOF'
Usage: ./scripts/install-study-video.sh [--pi-dir <path>] [--bb-dir <path>]

Installs the study-video skill to Pi (~/.pi/agent/skills/study-video) and BB
(~/.bb/skills/study-video), excluding tests/, __pycache__/, and .DS_Store.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --pi-dir)
      if [ "$#" -lt 2 ]; then
        echo "Error: --pi-dir requires a path argument" >&2
        exit 1
      fi
      PI_SKILLS_DIR="$2"
      shift 2
      ;;
    --pi-dir=*)
      PI_SKILLS_DIR="${1#*=}"
      shift
      ;;
    --bb-dir)
      if [ "$#" -lt 2 ]; then
        echo "Error: --bb-dir requires a path argument" >&2
        exit 1
      fi
      BB_SKILLS_DIR="$2"
      shift 2
      ;;
    --bb-dir=*)
      BB_SKILLS_DIR="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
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
