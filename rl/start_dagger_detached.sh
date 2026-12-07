#!/usr/bin/env bash
# Launch 6v6 DAgger dataset collection as a fully detached background daemon (Linux / C70 over SSH).
# Survives SSH disconnect via setsid + nohup + closed stdin.
set -euo pipefail

RL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$RL_DIR"

STUDENT_CKPT="${1:-checkpoints_30p_6v6_sports/bc_6v6.pt}"
TARGET_SAMPLES="${2:-80000}"
OUT="${3:-checkpoints_30p_6v6_sports/dagger_r1_6v6.npz}"
LOG="${4:-checkpoints_30p_6v6_sports/dagger_r1.log}"
PIDFILE="${5:-checkpoints_30p_6v6_sports/dagger_r1.pid}"
WORKERS="${WORKERS:-24}"
ENVS_PER_WORKER="${ENVS_PER_WORKER:-4}"
DAGGER_BETA="${DAGGER_BETA:-0.20}"

PY_BIN="$RL_DIR/.venv/bin/python"
if [ ! -x "$PY_BIN" ]; then
  PY_BIN="python3"
fi

mkdir -p "$(dirname "$LOG")"
setsid nohup "$PY_BIN" -u collect_dagger_data.py \
  --student-ckpt "$STUDENT_CKPT" \
  --target-samples "$TARGET_SAMPLES" \
  --workers "$WORKERS" \
  --envs-per-worker "$ENVS_PER_WORKER" \
  --dagger-beta "$DAGGER_BETA" \
  --out "$OUT" \
  </dev/null >>"$LOG" 2>&1 &

PID=$!
echo "$PID" > "$PIDFILE"
echo "Started detached DAgger collector (PID=$PID, log=$LOG, out=$OUT)"
echo "Monitor with: tail -f $LOG"
