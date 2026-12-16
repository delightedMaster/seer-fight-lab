"""Shared checkpoint & runtime path resolution for Seer AI advisors.

Decouples headless inference services (`advisor_server.py`, `capture_translator.py`)
from the Tkinter GUI module (`overlay_advisor.py`).
"""
from __future__ import annotations

from pathlib import Path

RL_DIR = Path(__file__).resolve().parent

POS_CONFIG_PATH = RL_DIR / ".overlay_pos.json"
FLAG_LOG_PATH = RL_DIR / "flagged_reviews.jsonl"
DEFAULT_SAVE_DIR = RL_DIR / "live_battles"

V6_DIR = RL_DIR / "checkpoints_v6_67p"
V6_SPORTS_CHAMPION_CKPT = V6_DIR / "sports" / "champion_6v6.pt"
V6_WILD_CHAMPION_CKPT = V6_DIR / "wild" / "champion_6v6.pt"

V5_REFRESH_DIR = RL_DIR / "checkpoints_v5_refresh_300upd"
V5_REFRESH_CHAMPION_CKPT = V5_REFRESH_DIR / "champion_6v6.pt"
V5_REFRESH_BEST_CKPT = V5_REFRESH_DIR / "best_6v6.pt"
V5_REFRESH_LATEST_CKPT = V5_REFRESH_DIR / "latest_6v6.pt"

V5_DIR = RL_DIR / "checkpoints_45p_6v6_v5_dualpool"
V5_CHAMPION_CKPT = V5_DIR / "champion_6v6.pt"
V5_BEST_CKPT = V5_DIR / "best_6v6.pt"
V5_LATEST_CKPT = V5_DIR / "latest_6v6.pt"

V4_DIR = RL_DIR / "checkpoints_37p_6v6_v4_h6"
V4_CHAMPION_CKPT = V4_DIR / "champion_6v6.pt"
V4_UPD950_CKPT = V4_DIR / "upd0950_6v6.pt"
V4_LATEST_CKPT = V4_DIR / "latest_6v6.pt"

V3_CHAMPION_CKPT = RL_DIR / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
LEGACY_LIVE_CKPT = RL_DIR / "checkpoints_30p_6v6_live" / "best_6v6.pt"

DEFAULT_CKPT_CANDIDATES: tuple[Path, ...] = (
    V6_SPORTS_CHAMPION_CKPT,
    V5_REFRESH_CHAMPION_CKPT,
    V5_REFRESH_BEST_CKPT,
    V5_REFRESH_LATEST_CKPT,
    V5_CHAMPION_CKPT,
    V5_BEST_CKPT,
    V5_LATEST_CKPT,
    V4_CHAMPION_CKPT,
    V4_UPD950_CKPT,
    V4_LATEST_CKPT,
    V3_CHAMPION_CKPT,
    LEGACY_LIVE_CKPT,
)


def resolve_default_ckpt() -> Path:
    for cand in DEFAULT_CKPT_CANDIDATES:
        if cand.exists():
            return cand
    return V6_SPORTS_CHAMPION_CKPT


def resolve_default_wild_ckpt() -> Path | None:
    if V6_WILD_CHAMPION_CKPT.exists():
        return V6_WILD_CHAMPION_CKPT
    return None


DEFAULT_CKPT = resolve_default_ckpt()
DEFAULT_WILD_CKPT = resolve_default_wild_ckpt()
