"""Real-time Seer Battle AI Overlay HUD (`rl/overlay_advisor.py`).

Connects to `local-snapshot-stream`'s localhost TCP snapshot stream (default
127.0.0.1:17788), runs `LiveAdvisorEngine` via `rl/translate.mjs`, and displays
top move/switch recommendations, win probability, enemy resistances, and buffs in
a compact non-focus-stealing topmost overlay.
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import queue
import socket
import sys
import threading
import time
import tkinter as tk
from typing import Any, Callable

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from auto_clicker import (
    CALIBRATION_STEPS,
    AutoClickController,
    AutoClickProfile,
    DEFAULT_PROFILE_PATH,
    enable_dpi_awareness,
    find_seer_window,
    get_cursor_pos,
    get_pixel_rgb,
    send_mouse_click,
)
from bp_engine import LiveBPAdvisor
from capture_translator import LiveAdvisorEngine
from search_engine import SearchConfig

WINDOW_TITLE = "Seer AI 军师"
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


def _resolve_default_ckpt() -> Path:
    for cand in (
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
    ):
        if cand.exists():
            return cand
    return V6_SPORTS_CHAMPION_CKPT


def _resolve_default_wild_ckpt() -> Path | None:
    if V6_WILD_CHAMPION_CKPT.exists():
        return V6_WILD_CHAMPION_CKPT
    return None


DEFAULT_CKPT = _resolve_default_ckpt()
DEFAULT_WILD_CKPT = _resolve_default_wild_ckpt()

# Win32 constants for topmost non-activating click-through overlay
GWL_EXSTYLE = -20
WS_EX_LAYERED = 0x00080000
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOACTIVATE = 0x0010
VK_F6 = 0x75
VK_F7 = 0x76
VK_F8 = 0x77
VK_F9 = 0x78
VK_F10 = 0x79
VK_ESCAPE = 0x1B


def _find_seer_window_rect() -> tuple[int, int, int, int] | None:
    """Locate a visible Seer game window rect `(left, top, right, bottom)` on Windows."""
    win = find_seer_window(exclude_title=WINDOW_TITLE)
    return win.window_rect if win is not None else None


class _LiveTcpClient(threading.Thread):
    """Background reconnect loop reading NDJSON battle snapshots from `local-snapshot-stream`."""

    def __init__(self, host: str, port: int, out_q: queue.Queue):
        super().__init__(daemon=True, name="seer-hud-tcp")
        self.host = host
        self.port = port
        self.out_q = out_q
        self._stop = False
        self._sock: socket.socket | None = None
        self._send_lock = threading.Lock()

    def send_command(self, payload: dict[str, Any]) -> bool:
        data = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        with self._send_lock:
            if self._sock is None:
                return False
            try:
                self._sock.sendall(data)
                return True
            except OSError:
                return False

    def stop(self) -> None:
        self._stop = True
        with self._send_lock:
            if self._sock is not None:
                try:
                    self._sock.close()
                except OSError:
                    pass
                self._sock = None

    def run(self) -> None:
        while not self._stop:
            try:
                sock = socket.create_connection((self.host, self.port), timeout=2.0)
                sock.settimeout(None)
                with self._send_lock:
                    self._sock = sock
                self.out_q.put({"_hud_event": "connected"})
                buf = b""
                while not self._stop:
                    chunk = sock.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
                    while b"\n" in buf:
                        line, buf = buf.split(b"\n", 1)
                        text = line.decode("utf-8", "replace").strip()
                        if text:
                            try:
                                self.out_q.put(json.loads(text))
                            except json.JSONDecodeError:
                                pass
            except OSError:
                pass
            finally:
                with self._send_lock:
                    if self._sock is not None:
                        try:
                            self._sock.close()
                        except OSError:
                            pass
                        self._sock = None
                if not self._stop:
                    self.out_q.put({"_hud_event": "disconnected"})
                    time.sleep(1.5)


class LiveBattleRecorder:
    """Atomically persists every live battle snapshot + turn-by-turn AI advice.

    Saved files stay 100% compatible with `seer-fight-record`'s `battle_*.json`
    format (playable via `--replay` and `capture_translator.py --battle`), with
    an extra `_advisor_log` section recording model advice and flagged turns.
    """

    def __init__(
        self,
        save_dir: str | Path | None,
        ckpt_path: str | Path,
        model_dims: tuple[int, int, int],
        obs_mode: str = "live",
        enabled: bool = True,
    ):
        self.enabled = bool(enabled and save_dir)
        self.save_dir = Path(save_dir) if save_dir else None
        self.ckpt_path = Path(ckpt_path)
        self.model_dims = tuple(int(x) for x in model_dims)
        self.obs_mode = obs_mode

        self._active_key: tuple[int, str] | None = None
        self._active_path: Path | None = None
        self._active_battle: dict[str, Any] | None = None
        self._active_turns_count = 0
        self._advice_history: list[dict[str, Any]] = []
        self._advice_seen_keys: set[tuple[Any, ...]] = set()
        self._flagged_turns: list[dict[str, Any]] = []
        self._finalized = False
        self._finalized_reason = ""
        self.saved_files: list[Path] = []
        self.last_error: str = ""

    @property
    def saved_count(self) -> int:
        return len(self.saved_files)

    @property
    def current_path(self) -> Path | None:
        return self._active_path

    def _battle_key(self, battle: dict[str, Any]) -> tuple[int, str]:
        return (int(battle.get("battle_id") or 0), str(battle.get("started_at") or ""))

    def _is_new_battle(self, battle: dict[str, Any], trigger: str) -> bool:
        if self._active_battle is None:
            return True
        key = self._battle_key(battle)
        turns_len = len(battle.get("turns") or [])
        has_result = battle.get("result") is not None
        if self._finalized:
            # Re-delivery of the same already-finished battle (e.g. reconnect replay)
            if key == self._active_key and (trigger == "battle_end" or has_result):
                return False
            return True
        if key != self._active_key and (key[1] or key[0]):
            return True
        if trigger == "battle_start" and (self._active_turns_count > 0 or turns_len == 0 and len(self._advice_history) > 0):
            return True
        if turns_len < self._active_turns_count:
            return True
        return False

    def _allocate_path(self, battle: dict[str, Any]) -> Path:
        assert self.save_dir is not None
        self.save_dir.mkdir(parents=True, exist_ok=True)
        bid = battle.get("battle_id") or "pc"
        ts_raw = (
            str(battle.get("started_at") or "")
            .replace("-", "")
            .replace(":", "")
            .replace(" ", "T")
        )
        if not ts_raw:
            ts_raw = time.strftime("%Y%m%dT%H%M%S")
        stem = f"battle_{ts_raw}_id{bid}"
        cand = self.save_dir / f"{stem}.json"
        idx = 2
        while cand.exists():
            cand = self.save_dir / f"{stem}_{idx}.json"
            idx += 1
        return cand

    def _start_new_battle(self, battle: dict[str, Any]) -> None:
        if self._active_battle is not None and not self._finalized:
            self._finalized = True
            self._finalized_reason = "next_battle_started"
            self._write_atomic()
        self._active_key = self._battle_key(battle)
        self._active_path = self._allocate_path(battle)
        self._active_battle = None
        self._active_turns_count = 0
        self._advice_history = []
        self._advice_seen_keys = set()
        self._flagged_turns = []
        self._finalized = False
        self._finalized_reason = ""

    def _write_atomic(self) -> Path | None:
        if not self.enabled or self._active_battle is None or self._active_path is None:
            return None
        payload = {k: v for k, v in self._active_battle.items() if k != "_live"}
        payload["_advisor_log"] = {
            "checkpoint": str(self.ckpt_path),
            "checkpoint_name": f"{self.ckpt_path.parent.name}/{self.ckpt_path.name}",
            "model_dims": list(self.model_dims),
            "obs_mode": self.obs_mode,
            "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "finalized": self._finalized,
            "finalized_reason": self._finalized_reason,
            "advice_history": self._advice_history,
            "flagged_turns": self._flagged_turns,
        }
        tmp_path = self._active_path.with_suffix(".json.tmp")
        text = json.dumps(payload, ensure_ascii=False, indent=1)
        last_err: Exception | None = None
        for attempt in range(4):
            try:
                tmp_path.write_text(text, encoding="utf-8")
                os.replace(tmp_path, self._active_path)
                if self._active_path not in self.saved_files:
                    self.saved_files.append(self._active_path)
                self.last_error = ""
                return self._active_path
            except OSError as exc:
                last_err = exc
                time.sleep(0.03 * (attempt + 1))
        self.last_error = str(last_err) if last_err else "write_failed"
        return None

    def record_snapshot(
        self,
        battle: dict[str, Any],
        advice: dict[str, Any] | None = None,
    ) -> Path | None:
        if not self.enabled or not isinstance(battle, dict):
            return None
        trigger = str((battle.get("_live") or {}).get("trigger") or (advice or {}).get("trigger") or "")
        if self._is_new_battle(battle, trigger):
            self._start_new_battle(battle)

        self._active_battle = battle
        self._active_turns_count = len(battle.get("turns") or [])

        if advice is not None:
            recs = advice.get("recommendations") or []
            top1_act = recs[0]["action"] if recs else None
            dedup_key = (
                int(advice.get("round") or 0),
                str(advice.get("phase") or ""),
                str(advice.get("trigger") or trigger),
                self._active_turns_count,
                top1_act,
            )
            if dedup_key not in self._advice_seen_keys:
                self._advice_seen_keys.add(dedup_key)
                ui = advice.get("ui") or {}
                sa = ui.get("self_active") or {}
                ea = ui.get("enemy_active") or {}
                entry = {
                    "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
                    "round": int(advice.get("round") or 0),
                    "phase": str(advice.get("phase") or ""),
                    "trigger": str(advice.get("trigger") or trigger),
                    "win_prob": advice.get("win_prob"),
                    "self_active": sa.get("name") if sa else None,
                    "enemy_active": ea.get("name") if ea else None,
                    "self_in_vocab": bool(ui.get("self_in_vocab", False)),
                    "enemy_in_vocab": bool(ui.get("enemy_in_vocab", False)),
                    "recommendations": recs,
                }
                rr = advice.get("oov_rerank")
                if isinstance(rr, dict) and rr.get("applied"):
                    entry["oov_rerank"] = rr
                self._advice_history.append(entry)

        if trigger == "battle_end" or battle.get("result") is not None:
            self._finalized = True
            self._finalized_reason = "battle_end"

        return self._write_atomic()

    def record_flag(self, turn: int, note: str = "hud_flag") -> None:
        if not self.enabled or self._active_battle is None:
            return
        self._flagged_turns.append({
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "turn": int(turn),
            "note": note,
        })
        self._write_atomic()

    def flush(self, reason: str = "hud_closed") -> Path | None:
        if not self.enabled or self._active_battle is None:
            return None
        if not self._finalized:
            self._finalized = True
            self._finalized_reason = reason
        return self._write_atomic()


class CalibrationWizard:
    """Interactive button calibration & auto-click settings popup for Seer Unity client."""

    def __init__(self, parent: tk.Tk, profile: AutoClickProfile, on_saved: Callable[[], None]):
        self.parent = parent
        self.profile = profile
        self.on_saved = on_saved
        self.step_idx = 0
        self._closed = False
        self._key_down: dict[int, bool] = {}

        self.win = tk.Toplevel(parent)
        self.win.title("自动点击校准与设置 - Seer Unity")
        self.win.configure(bg="#11161f")
        self.win.attributes("-topmost", True)
        self.win.resizable(False, False)
        self.win.protocol("WM_DELETE_WINDOW", self.close)

        self._build_ui()
        self._refresh_step()
        self._poll()

    def _build_ui(self) -> None:
        bg = "#11161f"
        card = "#192230"
        fg = "#eef3fb"
        muted = "#94a3b8"

        outer = tk.Frame(self.win, bg=bg, padx=12, pady=10)
        outer.pack(fill="both", expand=True)

        tk.Label(
            outer,
            text="Seer Unity 按钮校准向导（在游戏内悬停目标按钮后按 F7 录入）",
            bg=bg, fg="#38bdf8", font=("Microsoft YaHei UI", 10, "bold"), anchor="w",
        ).pack(fill="x", pady=(0, 6))

        # Step selector + current guide card
        box = tk.Frame(outer, bg=card, padx=10, pady=8)
        box.pack(fill="x", pady=(0, 8))

        self.step_title_lbl = tk.Label(
            box, text="", bg=card, fg="#ffffff",
            font=("Microsoft YaHei UI", 10, "bold"), anchor="w",
        )
        self.step_title_lbl.pack(fill="x")

        self.step_hint_lbl = tk.Label(
            box, text="", bg=card, fg="#fde68a",
            font=("Microsoft YaHei UI", 9), anchor="w", justify="left", wraplength=440,
        )
        self.step_hint_lbl.pack(fill="x", pady=(3, 4))

        self.live_pos_lbl = tk.Label(
            box, text="光标: 等待检测 Seer.exe 窗口...", bg=card, fg=muted,
            font=("Consolas", 8), anchor="w",
        )
        self.live_pos_lbl.pack(fill="x")

        self.saved_pos_lbl = tk.Label(
            box, text="已存点位: 无", bg=card, fg="#4ade80",
            font=("Consolas", 8), anchor="w",
        )
        self.saved_pos_lbl.pack(fill="x", pady=(2, 0))

        # Action buttons row
        btn_row = tk.Frame(outer, bg=bg)
        btn_row.pack(fill="x", pady=(0, 8))
        bcfg = dict(relief="flat", bd=0, padx=8, pady=4, font=("Microsoft YaHei UI", 8, "bold"), cursor="hand2")
        tk.Button(btn_row, text="← 上一项", bg="#334155", fg=fg, command=self._prev_step, **bcfg).pack(side="left", padx=(0, 4))
        tk.Button(btn_row, text="录入当前光标 [F7]", bg="#2563eb", fg="#ffffff", command=self._capture_current, **bcfg).pack(side="left", padx=(0, 4))
        tk.Button(btn_row, text="跳过/清除 [F6]", bg="#475569", fg=fg, command=self._skip_current, **bcfg).pack(side="left", padx=(0, 4))
        tk.Button(btn_row, text="测试点击", bg="#0d9488", fg="#ffffff", command=self._test_current, **bcfg).pack(side="left", padx=(0, 4))
        tk.Button(btn_row, text="下一项 →", bg="#334155", fg=fg, command=self._next_step, **bcfg).pack(side="right")

        # Point list overview (jump to any step directly)
        list_frame = tk.Frame(outer, bg=card, padx=6, pady=6)
        list_frame.pack(fill="x", pady=(0, 8))
        self.listbox = tk.Listbox(
            list_frame, height=9, width=62, bg="#0f172a", fg="#e2e8f0",
            selectbackground="#2563eb", selectforeground="#ffffff",
            font=("Consolas", 8), relief="flat", bd=0, activestyle="none",
        )
        sb = tk.Scrollbar(list_frame, orient="vertical", command=self.listbox.yview)
        self.listbox.configure(yscrollcommand=sb.set)
        self.listbox.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.listbox.bind("<<ListboxSelect>>", self._on_list_select)

        # Settings panel (pet panel layout, items +250HP/+20PP, OOV)
        cfg_box = tk.Frame(outer, bg=card, padx=10, pady=8)
        cfg_box.pack(fill="x", pady=(0, 8))

        self.pet_mode_var = tk.StringVar(value=str(self.profile.settings.get("pet_panel_mode", "fixed6")))
        r1 = tk.Frame(cfg_box, bg=card)
        r1.pack(fill="x", pady=(0, 4))
        tk.Label(r1, text="换宠栏布局:", bg=card, fg=fg, font=("Microsoft YaHei UI", 8, "bold")).pack(side="left", padx=(0, 6))
        tk.Radiobutton(
            r1, text="固定6格 (官方Unity)", variable=self.pet_mode_var, value="fixed6",
            bg=card, fg="#e2e8f0", selectcolor="#1e293b", activebackground=card, activeforeground="#fff",
            font=("Microsoft YaHei UI", 8), command=self._save_settings,
        ).pack(side="left", padx=(0, 8))
        tk.Radiobutton(
            r1, text="仅5替补", variable=self.pet_mode_var, value="bench5",
            bg=card, fg="#e2e8f0", selectcolor="#1e293b", activebackground=card, activeforeground="#fff",
            font=("Microsoft YaHei UI", 8), command=self._save_settings,
        ).pack(side="left")

        self.gesture_var = tk.StringVar(value=str(self.profile.settings.get("confirm_gesture", "drag_up")))
        r1b = tk.Frame(cfg_box, bg=card)
        r1b.pack(fill="x", pady=(0, 4))
        tk.Label(r1b, text="切宠/吃药手势:", bg=card, fg=fg, font=("Microsoft YaHei UI", 8, "bold")).pack(side="left", padx=(0, 6))
        for glabel, gval in (("点一下再上滑 (推荐)", "drag_up"), ("快速双击 (≤0.2s)", "double_click"), ("单击", "click")):
            tk.Radiobutton(
                r1b, text=glabel, variable=self.gesture_var, value=gval,
                bg=card, fg="#e2e8f0", selectcolor="#1e293b", activebackground=card, activeforeground="#fff",
                font=("Microsoft YaHei UI", 8), command=self._save_settings,
            ).pack(side="left", padx=(0, 6))

        self.auto_items_var = tk.BooleanVar(value=bool(self.profile.settings.get("auto_use_items", True)))
        self.pause_oov_var = tk.BooleanVar(value=bool(self.profile.settings.get("pause_on_oov", False)))
        self.pixel_chk_var = tk.BooleanVar(value=bool(self.profile.settings.get("use_pixel_ready_check", True)))

        r2 = tk.Frame(cfg_box, bg=card)
        r2.pack(fill="x", pady=(0, 4))
        for text, var in (
            ("自动吃校准药剂(+250HP/+20PP)", self.auto_items_var),
            ("OOV暂停自动", self.pause_oov_var),
            ("像素就绪检测", self.pixel_chk_var),
        ):
            tk.Checkbutton(
                r2, text=text, variable=var, bg=card, fg="#cbd5e1", selectcolor="#1e293b",
                activebackground=card, activeforeground="#fff", font=("Microsoft YaHei UI", 8),
                command=self._save_settings,
            ).pack(side="left", padx=(0, 8))

        r3 = tk.Frame(cfg_box, bg=card)
        r3.pack(fill="x")
        self.item_lock_lbl = tk.Label(r3, text="", bg=card, fg=muted, font=("Microsoft YaHei UI", 8), anchor="w")
        self.item_lock_lbl.pack(side="left", fill="x", expand=True)
        tk.Button(
            r3, text="重置药剂漂移锁", bg="#475569", fg=fg, relief="flat", bd=0, padx=6, pady=2,
            font=("Microsoft YaHei UI", 8), cursor="hand2", command=self._reset_item_locks,
        ).pack(side="right")

        # Bottom summary & close
        foot = tk.Frame(outer, bg=bg)
        foot.pack(fill="x")
        self.summary_lbl = tk.Label(foot, text="", bg=bg, fg="#4ade80", font=("Microsoft YaHei UI", 8), anchor="w")
        self.summary_lbl.pack(side="left", fill="x", expand=True)
        tk.Button(
            foot, text="保存并关闭 [Esc]", bg="#16a34a", fg="#ffffff", relief="flat", bd=0,
            padx=10, pady=4, font=("Microsoft YaHei UI", 8, "bold"), cursor="hand2", command=self.close,
        ).pack(side="right")

    def _refresh_list(self) -> None:
        self.listbox.delete(0, tk.END)
        for i, st in enumerate(CALIBRATION_STEPS):
            pt = self.profile.get_point(st["key"])
            mark = "✓" if pt else ("*" if st["required"] else "·")
            coord = f"({pt['rx']:.3f}, {pt['ry']:.3f})" if pt else "(未录入)"
            self.listbox.insert(tk.END, f" {mark} {i+1:02d}. {st['label']:<18s} {coord}")
        self.listbox.selection_clear(0, tk.END)
        self.listbox.selection_set(self.step_idx)
        self.listbox.see(self.step_idx)

    def _refresh_step(self) -> None:
        st = CALIBRATION_STEPS[self.step_idx]
        req_tag = " [必选]" if st["required"] else " [可选]"
        self.step_title_lbl.config(text=f"步骤 {self.step_idx + 1}/{len(CALIBRATION_STEPS)}: {st['label']}{req_tag}")
        self.step_hint_lbl.config(text=st["hint"])
        pt = self.profile.get_point(st["key"])
        if pt:
            rgb_s = f" RGB={pt['rgb']}" if pt.get("rgb") else ""
            self.saved_pos_lbl.config(text=f"已存点位: rx={pt['rx']:.4f}, ry={pt['ry']:.4f}{rgb_s}", fg="#4ade80")
        else:
            self.saved_pos_lbl.config(text="已存点位: 未录入", fg="#94a3b8")

        hp_id = self.profile.settings.get("expected_hp_item_id") or 0
        pp_id = self.profile.settings.get("expected_pp_item_id") or 0
        hp_n = self.profile.settings.get("expected_hp_item_name") or (str(hp_id) if hp_id else "未锁定")
        pp_n = self.profile.settings.get("expected_pp_item_name") or (str(pp_id) if pp_id else "未锁定")
        self.item_lock_lbl.config(text=f"药剂防漂移锁: 血药={hp_n} | 蓝药={pp_n}")
        self.summary_lbl.config(text=self.profile.summary_text())
        self._refresh_list()

    def _on_list_select(self, _event) -> None:
        sel = self.listbox.curselection()
        if sel:
            self.step_idx = int(sel[0])
            self._refresh_step()

    def _save_settings(self) -> None:
        self.profile.settings["pet_panel_mode"] = self.pet_mode_var.get()
        self.profile.settings["confirm_gesture"] = self.gesture_var.get()
        self.profile.settings["auto_use_items"] = bool(self.auto_items_var.get())
        self.profile.settings["pause_on_oov"] = bool(self.pause_oov_var.get())
        self.profile.settings["use_pixel_ready_check"] = bool(self.pixel_chk_var.get())
        self.profile.save()
        self.summary_lbl.config(text=self.profile.summary_text())
        self.on_saved()

    def _reset_item_locks(self) -> None:
        self.profile.settings["expected_hp_item_id"] = 0
        self.profile.settings["expected_pp_item_id"] = 0
        self.profile.settings["expected_hp_item_name"] = ""
        self.profile.settings["expected_pp_item_name"] = ""
        self.profile.save()
        self._refresh_step()
        self.on_saved()

    def _capture_current(self) -> None:
        win = find_seer_window(exclude_title=WINDOW_TITLE)
        if win is None:
            self.live_pos_lbl.config(text="× 未检测到可见的 Seer.exe 窗口，请先打开游戏窗口!", fg="#f87171")
            return
        cx, cy = get_cursor_pos()
        rx, ry = win.to_relative(cx, cy)
        if not (0.0 <= rx <= 1.0 and 0.0 <= ry <= 1.0):
            self.live_pos_lbl.config(
                text=f"× 光标 ({cx},{cy}) 不在游戏客户区内 (rx={rx:.3f}, ry={ry:.3f})!",
                fg="#f87171",
            )
            return
        rgb = get_pixel_rgb(cx, cy)
        st = CALIBRATION_STEPS[self.step_idx]
        self.profile.set_point(st["key"], rx, ry, rgb=rgb, ref_size=(win.client_width, win.client_height))
        self.profile.save()
        self.on_saved()
        if self.step_idx < len(CALIBRATION_STEPS) - 1:
            self.step_idx += 1
        self._refresh_step()

    def _skip_current(self) -> None:
        st = CALIBRATION_STEPS[self.step_idx]
        self.profile.remove_point(st["key"])
        self.profile.save()
        self.on_saved()
        if self.step_idx < len(CALIBRATION_STEPS) - 1:
            self.step_idx += 1
        self._refresh_step()

    def _test_current(self) -> None:
        st = CALIBRATION_STEPS[self.step_idx]
        pt = self.profile.get_point(st["key"])
        if not pt:
            self.live_pos_lbl.config(text="× 当前步骤尚未录入坐标", fg="#fbbf24")
            return
        win = find_seer_window(exclude_title=WINDOW_TITLE)
        if win is None:
            self.live_pos_lbl.config(text="× 未找到 Seer.exe 窗口", fg="#f87171")
            return
        sx, sy = win.to_screen(float(pt["rx"]), float(pt["ry"]))
        key = st["key"]
        is_slot = key.startswith("pet_slot_") or key in ("item_hp_slot", "item_pp_slot")
        gesture = str(self.profile.settings.get("confirm_gesture", "drag_up")) if is_slot else "click"
        drag_px = max(110, int(round(win.client_height * float(self.profile.settings.get("drag_dy_ratio", 0.18)))))
        ok = send_mouse_click(sx, sy, hwnd=win.hwnd, jitter_px=0, restore_cursor=True, gesture=gesture, drag_dy_px=drag_px)
        self.live_pos_lbl.config(
            text=f"{'✓ 已测试(' + gesture + ')' if ok else '× SendInput 失败(检查管理员权限)'} ({sx},{sy})",
            fg="#4ade80" if ok else "#f87171",
        )

    def _prev_step(self) -> None:
        if self.step_idx > 0:
            self.step_idx -= 1
            self._refresh_step()

    def _next_step(self) -> None:
        if self.step_idx < len(CALIBRATION_STEPS) - 1:
            self.step_idx += 1
            self._refresh_step()

    def _poll_key_edge(self, vk: int) -> bool:
        if os.name != "nt":
            return False
        down = bool(ctypes.windll.user32.GetAsyncKeyState(vk) & 0x8000)
        was = self._key_down.get(vk, False)
        self._key_down[vk] = down
        return down and not was

    def _poll(self) -> None:
        if self._closed:
            return
        try:
            win = find_seer_window(exclude_title=WINDOW_TITLE)
            if win is not None:
                cx, cy = get_cursor_pos()
                rx, ry = win.to_relative(cx, cy)
                inside = 0.0 <= rx <= 1.0 and 0.0 <= ry <= 1.0
                rgb = get_pixel_rgb(cx, cy) if inside else None
                self.live_pos_lbl.config(
                    text=f"窗口:{win.process_name or win.title} {win.client_width}x{win.client_height} | rx={rx:.3f} ry={ry:.3f} RGB={rgb}",
                    fg="#38bdf8" if inside else "#94a3b8",
                )
            else:
                self.live_pos_lbl.config(text="未检测到可见的 Seer.exe 窗口", fg="#fbbf24")

            if self._poll_key_edge(VK_F7):
                self._capture_current()
            elif self._poll_key_edge(VK_F6):
                self._skip_current()
            elif self._poll_key_edge(VK_ESCAPE):
                self.close()
                return
        except Exception:
            pass
        if not self._closed:
            self.win.after(90, self._poll)

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self.profile.save()
        self.on_saved()
        try:
            self.win.destroy()
        except Exception:
            pass


class _AdvisorWorker(threading.Thread):
    """Dedicated background inference & online-search worker so Tk UI never blocks.

    For each incoming battle snapshot:
      1. Runs Stage-1 instant neural inference (~7ms) and pushes `stage='nn'` immediately.
      2. If online search is enabled and no newer snapshot/cancel arrived, runs Stage-2
         tree search reusing the already-encoded state and pushes `stage='search'`.
    """

    def __init__(self, engine: LiveAdvisorEngine, out_q: queue.Queue):
        super().__init__(daemon=True, name="seer-hud-advisor")
        self.engine = engine
        self.out_q = out_q
        self._job_q: queue.Queue = queue.Queue()
        self._lock = threading.Lock()
        self._gen = 0
        self._stop = False

    def submit(self, snap: dict[str, Any], bp_opp_pool: list[int] | None = None) -> int:
        with self._lock:
            self._gen += 1
            gen = self._gen
        self._job_q.put((gen, snap, list(bp_opp_pool) if bp_opp_pool else None))
        return gen

    def cancel_pending(self) -> None:
        with self._lock:
            self._gen += 1

    def current_gen(self) -> int:
        with self._lock:
            return self._gen

    def stop(self) -> None:
        self._stop = True
        self.cancel_pending()
        self._job_q.put(None)

    def run(self) -> None:
        while not self._stop:
            try:
                item = self._job_q.get(timeout=0.2)
            except queue.Empty:
                continue
            if item is None or self._stop:
                break

            # Drain bursty snapshots so we only search on the latest state while still
            # forwarding intermediate snapshots for battle recording.
            batch = [item]
            while True:
                try:
                    nxt = self._job_q.get_nowait()
                    if nxt is None:
                        self._stop = True
                        break
                    batch.append(nxt)
                except queue.Empty:
                    break

            for idx, (gen, snap, bp_pool) in enumerate(batch):
                is_latest_in_batch = idx == len(batch) - 1
                cfg = self.engine.search_config
                want_search = is_latest_in_batch and cfg.enabled
                try:
                    adv_fast, s_ctx = self.engine.advise_fast(
                        snap,
                        allow_oov_rerank=(not want_search),
                    )
                except Exception as exc:
                    self.out_q.put({
                        "_hud_event": "advice_error",
                        "gen": gen,
                        "snap": snap,
                        "error": str(exc),
                    })
                    continue

                will_search = (
                    want_search
                    and s_ctx is not None
                    and len(s_ctx.get("ranked") or []) > 1
                    and self.current_gen() == gen
                )
                self.out_q.put({
                    "_hud_event": "advice_ready",
                    "gen": gen,
                    "stage": "nn",
                    "is_final": not will_search,
                    "searching": will_search,
                    "search_mode": cfg.resolved_preset if will_search else "off",
                    "snap": snap,
                    "advice": adv_fast,
                })

                if will_search and not self._stop and self.current_gen() == gen:
                    try:
                        adv_final = self.engine.refine_with_search(
                            s_ctx,
                            search_config=cfg,
                            bp_opp_pool=bp_pool,
                        )
                    except Exception:
                        adv_final = adv_fast
                    if self.current_gen() == gen and not self._stop:
                        self.out_q.put({
                            "_hud_event": "advice_ready",
                            "gen": gen,
                            "stage": "search",
                            "is_final": True,
                            "searching": False,
                            "search_mode": cfg.resolved_preset,
                            "snap": snap,
                            "advice": adv_final,
                        })


class OverlayHUD:
    """Compact non-activating desktop overlay for Seer AI move recommendations."""

    WIDTH = 324

    def __init__(
        self,
        engine: LiveAdvisorEngine,
        host: str = "127.0.0.1",
        port: int = 17788,
        replay_path: str | None = None,
        replay_interval: float = 1.2,
        recorder: LiveBattleRecorder | None = None,
        profile_path: str | Path = DEFAULT_PROFILE_PATH,
        bp_advisor: LiveBPAdvisor | None = None,
        enable_bp: bool = True,
    ):
        enable_dpi_awareness()
        self.engine = engine
        self.bp_advisor = bp_advisor if bp_advisor is not None else (LiveBPAdvisor() if enable_bp else None)
        self.host = host
        self.port = port
        self.replay_path = replay_path
        self.replay_interval = replay_interval
        self.recorder = recorder
        self.in_q: queue.Queue = queue.Queue()
        self.tcp_client: _LiveTcpClient | None = None
        self._stop = False
        self._cal_wizard: CalibrationWizard | None = None

        self.click_profile = AutoClickProfile(profile_path)
        self.auto_clicker = AutoClickController(
            self.click_profile,
            on_status=lambda text, color: self.in_q.put({"_hud_event": "clicker_status", "text": text, "color": color}),
        )

        # UI state
        self.collapsed = False
        self.topmost = True
        self.alpha_idx = 0
        self.alphas = (0.90, 0.58)
        self.click_through = False
        self._hotkey_down: dict[int, bool] = {}
        self._drag_origin: tuple[int, int] | None = None
        self.current_round = 0
        self.current_battle_id = 0
        self.latest_advice: dict[str, Any] | None = None
        self.latest_snapshot: dict[str, Any] | None = None
        self._bp_opp_pool: list[int] | None = None
        self._bp_pool_battle_id: int | None = None
        self._last_rendered_gen = 0
        self._search_presets = ("1ply_wide", "mcts_fast", "mcts", "mcts_deep", "off")
        self.in_bp_mode = False
        self.latest_bp_advice: dict[str, Any] | None = None
        self.advisor_worker = _AdvisorWorker(self.engine, self.in_q)
        self.advisor_worker.start()

        self.root = tk.Tk()
        self.root.title(WINDOW_TITLE)
        self.root.overrideredirect(True)
        self.root.configure(bg="#11161f")
        self.root.attributes("-topmost", True)
        self.root.attributes("-alpha", self.alphas[0])

        self._build_ui()
        self._load_initial_position()
        self.root.update_idletasks()
        self._apply_win32_styles()

        if self.replay_path:
            threading.Thread(target=self._run_replay_worker, daemon=True).start()
        else:
            self.tcp_client = _LiveTcpClient(self.host, self.port, self.in_q)
            self.tcp_client.start()

        self.root.after(60, self._poll_queue)
        self.root.after(120, self._poll_hotkey)

    def _build_ui(self) -> None:
        bg = "#11161f"
        card = "#192230"
        hdr_bg = "#202b3c"
        fg = "#eef3fb"
        muted = "#94a3b8"

        self.outer = tk.Frame(self.root, bg="#334155", padx=1, pady=1)
        self.outer.pack(fill="both", expand=True)
        self.panel = tk.Frame(self.outer, bg=bg)
        self.panel.pack(fill="both", expand=True)

        # 1. Header / drag bar
        self.hdr = tk.Frame(self.panel, bg=hdr_bg, height=28, cursor="fleur")
        self.hdr.pack(fill="x")
        self.hdr.pack_propagate(False)

        self.status_lbl = tk.Label(
            self.hdr, text="○ 等待抓包", bg=hdr_bg, fg="#fbbf24",
            font=("Microsoft YaHei UI", 9, "bold"), anchor="w",
        )
        self.status_lbl.pack(side="left", padx=(6, 4), fill="x", expand=True)

        for w in (self.hdr, self.status_lbl):
            w.bind("<ButtonPress-1>", self._start_drag)
            w.bind("<B1-Motion>", self._on_drag)
            w.bind("<ButtonRelease-1>", self._end_drag)

        btn_cfg = dict(bg=hdr_bg, fg=fg, relief="flat", bd=0, padx=4, pady=0,
                       activebackground="#334155", activeforeground="#ffffff",
                       font=("Microsoft YaHei UI", 8), cursor="hand2")
        self.flag_btn = tk.Button(self.hdr, text="★标错", command=self._on_flag_turn, **btn_cfg)
        self.flag_btn.pack(side="right", padx=1)
        self.snap_btn = tk.Button(self.hdr, text="贴", command=lambda: self._snap_to_seer(save=True), **btn_cfg)
        self.snap_btn.pack(side="right", padx=1)
        self.alpha_btn = tk.Button(self.hdr, text="透", command=self._toggle_alpha, **btn_cfg)
        self.alpha_btn.pack(side="right", padx=1)
        self.ct_btn = tk.Button(self.hdr, text="穿", command=self._toggle_click_through, **btn_cfg)
        self.ct_btn.pack(side="right", padx=1)
        self.top_btn = tk.Button(self.hdr, text="顶", command=self._toggle_topmost, **btn_cfg)
        self.top_btn.pack(side="right", padx=1)
        self.fold_btn = tk.Button(self.hdr, text="—", command=self._toggle_collapse, **btn_cfg)
        self.fold_btn.pack(side="right", padx=(1, 3))

        # Slim collapsed strip (hidden initially)
        self.slim_lbl = tk.Label(
            self.panel, text="等待战斗... [F9穿透]", bg=bg, fg=fg,
            font=("Microsoft YaHei UI", 9, "bold"), anchor="w", padx=8, pady=5,
        )

        # 2. Expanded body
        self.body = tk.Frame(self.panel, bg=bg, padx=8, pady=6)
        self.body.pack(fill="both", expand=True)

        # Win-rate + OOV row
        wr_row = tk.Frame(self.body, bg=bg)
        wr_row.pack(fill="x", pady=(0, 3))
        self.win_lbl = tk.Label(wr_row, text="胜率 --", bg=bg, fg="#38bdf8",
                                font=("Microsoft YaHei UI", 10, "bold"), anchor="w")
        self.win_lbl.pack(side="left")
        self.oov_lbl = tk.Label(wr_row, text="", bg="#475569", fg="#fde68a",
                                font=("Microsoft YaHei UI", 8), padx=4)
        self.win_bar = tk.Canvas(self.body, height=6, bg="#263143", highlightthickness=0)
        self.win_bar.pack(fill="x", pady=(0, 6))

        # Top recommendations card
        self.rec_frame = tk.Frame(self.body, bg=card, padx=6, pady=5)
        self.rec_frame.pack(fill="x", pady=(0, 6))
        self.rec_rows: list[tuple[tk.Label, tk.Label, tk.Label]] = []
        for idx in range(4):
            row = tk.Frame(self.rec_frame, bg=card, cursor="hand2")
            row.pack(fill="x", pady=1)
            tag = tk.Label(row, text="", width=3, bg="#334155", fg="#e2e8f0",
                           font=("Microsoft YaHei UI", 8, "bold"), cursor="hand2")
            tag.pack(side="left", padx=(0, 5))
            name_lbl = tk.Label(row, text="-" if idx == 0 else "", bg=card,
                                fg="#ffffff" if idx == 0 else "#cbd5e1",
                                font=("Microsoft YaHei UI", 9, "bold" if idx == 0 else "normal"),
                                anchor="w", cursor="hand2")
            name_lbl.pack(side="left", fill="x", expand=True)
            prob_lbl = tk.Label(row, text="", bg=card,
                                fg="#4ade80" if idx == 0 else "#94a3b8",
                                font=("Consolas", 9, "bold" if idx == 0 else "normal"),
                                anchor="e", cursor="hand2")
            prob_lbl.pack(side="right")
            for w in (row, tag, name_lbl, prob_lbl):
                w.bind("<Button-1>", lambda _e, i=idx: self._on_click_rec_row(i))
            self.rec_rows.append((tag, name_lbl, prob_lbl))
        self.pv_lbl = tk.Label(
            self.rec_frame, text="", bg=card, fg="#7dd3fc",
            font=("Microsoft YaHei UI", 7), anchor="w", justify="left", wraplength=292,
        )

        # 2.5 Auto-click & online-search control bar
        self.ac_frame = tk.Frame(self.body, bg=card, padx=6, pady=4)
        self.ac_frame.pack(fill="x", pady=(0, 6))
        ac_top = tk.Frame(self.ac_frame, bg=card)
        ac_top.pack(fill="x")
        self.ac_mode_btn = tk.Button(
            ac_top, text="模式:手动", bg="#334155", fg="#e2e8f0",
            relief="flat", bd=0, padx=6, pady=1, cursor="hand2",
            activebackground="#475569", activeforeground="#ffffff",
            font=("Microsoft YaHei UI", 8, "bold"), command=self._on_cycle_ac_mode,
        )
        self.ac_mode_btn.pack(side="left", padx=(0, 4))
        self.search_btn = tk.Button(
            ac_top, text="", bg="#0e7490", fg="#e0f2fe",
            relief="flat", bd=0, padx=5, pady=1, cursor="hand2",
            activebackground="#0284c7", activeforeground="#ffffff",
            font=("Microsoft YaHei UI", 8, "bold"), command=self._on_cycle_search_mode,
        )
        self.search_btn.pack(side="left", padx=(0, 4))
        self._refresh_search_button()
        self.ac_cal_btn = tk.Button(
            ac_top, text="校准", bg="#1e3a5f", fg="#93c5fd",
            relief="flat", bd=0, padx=5, pady=1, cursor="hand2",
            activebackground="#2563eb", activeforeground="#ffffff",
            font=("Microsoft YaHei UI", 8), command=self._open_calibration_wizard,
        )
        self.ac_cal_btn.pack(side="left", padx=(0, 4))
        self.ac_step_btn = tk.Button(
            ac_top, text="Top1[F10]", bg="#1e293b", fg="#38bdf8",
            relief="flat", bd=0, padx=5, pady=1, cursor="hand2",
            activebackground="#334155", activeforeground="#ffffff",
            font=("Microsoft YaHei UI", 8), command=self._on_step_execute,
        )
        self.ac_step_btn.pack(side="right")
        self.ac_status_lbl = tk.Label(
            self.ac_frame,
            text=f"校准: {self.click_profile.summary_text()}",
            bg=card, fg="#94a3b8", font=("Microsoft YaHei UI", 7),
            anchor="w", justify="left", wraplength=292,
        )
        self.ac_status_lbl.pack(fill="x", pady=(3, 0))

        # 3. Intel summary section
        self.intel_frame = tk.Frame(self.body, bg=card, padx=6, pady=5)
        self.intel_frame.pack(fill="x")
        self.enemy_lbl = tk.Label(
            self.intel_frame, text="对手: 等待入场...", bg=card, fg=fg,
            font=("Microsoft YaHei UI", 8, "bold"), anchor="w", justify="left", wraplength=286,
        )
        self.enemy_lbl.pack(fill="x")
        self.res_lbl = tk.Label(
            self.intel_frame, text="", bg=card, fg="#cbd5e1",
            font=("Microsoft YaHei UI", 8), anchor="w", justify="left", wraplength=286,
        )
        self.res_lbl.pack(fill="x", pady=(1, 0))
        self.buff_lbl = tk.Label(
            self.intel_frame, text="", bg=card, fg=muted,
            font=("Microsoft YaHei UI", 8), anchor="w", justify="left", wraplength=286,
        )
        self.buff_lbl.pack(fill="x", pady=(2, 0))
        self.roster_lbl = tk.Label(
            self.intel_frame, text="", bg=card, fg="#94a3b8",
            font=("Microsoft YaHei UI", 8), anchor="w", justify="left", wraplength=286,
        )
        self.roster_lbl.pack(fill="x", pady=(3, 0))

        self.footer_lbl = tk.Label(
            self.panel, text=self._footer_text(), bg=bg, fg="#64748b",
            font=("Microsoft YaHei UI", 7), anchor="e", padx=8, pady=2,
        )
        self.footer_lbl.pack(fill="x")

    def _model_tag(self) -> str:
        ckpt = self.engine.ckpt_path
        dims = (
            self.engine.cfg.get("global_dim", 0),
            self.engine.cfg.get("fighter_dim", 0),
        )
        upd = self.engine.meta.get("update")
        upd_tag = f" u{upd}" if upd is not None and f"{upd}" not in ckpt.stem else ""
        h_tag = f" H{self.engine.cfg.get('history_len', 0)}" if self.engine.cfg.get("use_history") else ""
        return f"{ckpt.stem}{upd_tag}({dims[0]}/{dims[1]}{h_tag})"

    def _footer_text(self) -> str:
        if self.click_through:
            return "[穿透中: 按 F9 恢复点击]"
        rec_tag = ""
        if self.recorder is not None and self.recorder.enabled:
            if self.recorder.last_error:
                rec_tag = " | 存盘异常"
            else:
                rec_tag = f" | 已存{self.recorder.saved_count}场"
        return f"{self._model_tag()}{rec_tag} | F8停 F9穿 F10点"

    # ---- Win32 behavior & positioning ------------------------------------
    def _hwnd(self) -> int:
        try:
            return ctypes.windll.user32.GetParent(self.root.winfo_id()) or self.root.winfo_id()
        except Exception:
            return 0

    def _apply_win32_styles(self) -> None:
        if os.name != "nt":
            return
        hwnd = self._hwnd()
        if not hwnd:
            return
        user32 = ctypes.windll.user32
        ex = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        ex |= WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
        if self.click_through:
            ex |= WS_EX_TRANSPARENT
        else:
            ex &= ~WS_EX_TRANSPARENT
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex)
        z = HWND_TOPMOST if self.topmost else HWND_NOTOPMOST
        user32.SetWindowPos(hwnd, z, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)

    def _load_initial_position(self) -> None:
        if POS_CONFIG_PATH.exists():
            try:
                pos = json.loads(POS_CONFIG_PATH.read_text(encoding="utf-8"))
                self.root.geometry(f"{self.WIDTH}x{self.root.winfo_reqheight()}+{int(pos['x'])}+{int(pos['y'])}")
                return
            except Exception:
                pass
        self._snap_to_seer(save=False)

    def _snap_to_seer(self, save: bool = True) -> None:
        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        rect = _find_seer_window_rect()
        if rect:
            left, top, right, bottom = rect
            if right + 8 + self.WIDTH <= sw - 8:
                x, y = right + 8, max(16, min(sh - 340, top + 36))
            else:
                x, y = max(16, right - self.WIDTH - 16), max(16, min(sh - 340, top + 168))
        else:
            x, y = max(16, sw - self.WIDTH - 24), 120
        self.root.geometry(f"+{x}+{y}")
        if save:
            try:
                POS_CONFIG_PATH.write_text(json.dumps({"x": x, "y": y}), encoding="utf-8")
            except OSError:
                pass

    def _start_drag(self, event) -> None:
        self._drag_origin = (event.x_root - self.root.winfo_x(), event.y_root - self.root.winfo_y())

    def _on_drag(self, event) -> None:
        if self._drag_origin is None:
            return
        dx, dy = self._drag_origin
        self.root.geometry(f"+{event.x_root - dx}+{event.y_root - dy}")

    def _end_drag(self, _event) -> None:
        self._drag_origin = None
        try:
            POS_CONFIG_PATH.write_text(
                json.dumps({"x": self.root.winfo_x(), "y": self.root.winfo_y()}),
                encoding="utf-8",
            )
        except OSError:
            pass

    def _toggle_alpha(self) -> None:
        self.alpha_idx = (self.alpha_idx + 1) % len(self.alphas)
        self.root.attributes("-alpha", self.alphas[self.alpha_idx])

    def _toggle_topmost(self) -> None:
        self.topmost = not self.topmost
        self.root.attributes("-topmost", self.topmost)
        self.top_btn.config(fg="#38bdf8" if self.topmost else "#64748b")
        self._apply_win32_styles()

    def _toggle_click_through(self) -> None:
        self.click_through = not self.click_through
        self.ct_btn.config(fg="#fbbf24" if self.click_through else "#eef3fb")
        self.footer_lbl.config(
            text=self._footer_text(),
            fg="#fbbf24" if self.click_through else "#64748b",
        )
        self._apply_win32_styles()

    def _toggle_collapse(self) -> None:
        self.collapsed = not self.collapsed
        if self.collapsed:
            self.body.pack_forget()
            self.footer_lbl.pack_forget()
            self.slim_lbl.pack(fill="x")
            self.fold_btn.config(text="□")
        else:
            self.slim_lbl.pack_forget()
            self.body.pack(fill="both", expand=True)
            self.footer_lbl.pack(fill="x")
            self.fold_btn.config(text="—")
        self.root.geometry(f"{self.WIDTH}x{self.root.winfo_reqheight()}")

    def _on_flag_turn(self) -> None:
        turn = self.current_round
        sent = False
        if self.tcp_client is not None:
            sent = self.tcp_client.send_command({"cmd": "flag_turn", "turn": turn, "note": "hud_flag"})
        try:
            rec = {"ts": time.time(), "battle_id": self.current_battle_id, "turn": turn, "synced": sent}
            with open(FLAG_LOG_PATH, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        except OSError:
            pass
        if self.recorder is not None:
            self.recorder.record_flag(turn, note="hud_flag")
        self.flag_btn.config(text="★已标", fg="#f87171")
        self.root.after(1200, lambda: self.flag_btn.config(text="★标错", fg="#eef3fb"))

    def _refresh_search_button(self) -> None:
        m = self.engine.search_config.resolved_preset
        if m == "mcts_deep":
            self.search_btn.config(text="搜:MCTS极深", bg="#581c87", fg="#ffffff")
        elif m == "mcts":
            self.search_btn.config(text="搜:MCTS深", bg="#6d28d9", fg="#ffffff")
        elif m == "mcts_fast":
            self.search_btn.config(text="搜:MCTS快", bg="#0284c7", fg="#ffffff")
        elif m in ("1ply_wide", "1ply"):
            self.search_btn.config(text="搜:1ply广" if m == "1ply_wide" else "搜:1ply", bg="#0e7490", fg="#e0f2fe")
        elif m != "off":
            self.search_btn.config(text=f"搜:{m}", bg="#6d28d9", fg="#ffffff")
        else:
            self.search_btn.config(text="搜:关", bg="#334155", fg="#cbd5e1")

    def _on_cycle_search_mode(self) -> None:
        cur = self.engine.search_config.resolved_preset
        order = self._search_presets
        nxt = order[(order.index(cur) + 1) % len(order)] if cur in order else order[0]
        self.engine.set_search_config(nxt)
        self._refresh_search_button()
        # Immediately re-evaluate current snapshot under the new search mode
        if self.latest_snapshot is not None and not self.in_bp_mode:
            pool = self._bp_opp_pool if self.engine.search_config.mode != "off" else None
            self.advisor_worker.submit(self.latest_snapshot, bp_opp_pool=pool)

    def _refresh_ac_mode_button(self) -> None:
        m = self.auto_clicker.mode
        if m == "auto":
            self.ac_mode_btn.config(text="模式:全自动", bg="#15803d", fg="#ffffff")
        elif m == "step":
            self.ac_mode_btn.config(text="模式:单步", bg="#1d4ed8", fg="#ffffff")
        else:
            self.ac_mode_btn.config(text="模式:手动", bg="#334155", fg="#e2e8f0")

    def _on_cycle_ac_mode(self) -> None:
        if self.replay_path:
            self.ac_status_lbl.config(text="离线回放模式下禁止自动点击", fg="#fbbf24")
            return
        self.auto_clicker.cycle_mode()
        self._refresh_ac_mode_button()

    def _on_step_execute(self) -> None:
        if self.replay_path:
            self.ac_status_lbl.config(text="离线回放模式下禁止点击", fg="#fbbf24")
            return
        if self.in_bp_mode:
            self.ac_status_lbl.config(text="BP禁选阶段暂不支持自动点击，请按建议手动点选", fg="#fbbf24")
            return
        self.auto_clicker.execute_rec_index(0)

    def _on_click_rec_row(self, idx: int) -> None:
        if self.replay_path or self.in_bp_mode:
            return
        if self.auto_clicker.mode == "manual":
            self.ac_status_lbl.config(text="当前为手动模式；切到「单步」或按 F10 执行点击", fg="#fbbf24")
            return
        self.auto_clicker.execute_rec_index(idx)

    def _open_calibration_wizard(self) -> None:
        if self._cal_wizard is not None and not self._cal_wizard._closed:
            try:
                self._cal_wizard.win.lift()
                return
            except Exception:
                pass
        if self.auto_clicker.mode == "auto":
            self.auto_clicker.set_mode("manual")
            self._refresh_ac_mode_button()
        self._cal_wizard = CalibrationWizard(
            self.root,
            self.click_profile,
            on_saved=lambda: self.ac_status_lbl.config(
                text=f"校准: {self.click_profile.summary_text()}", fg="#4ade80"
            ),
        )

    def _poll_key_edge(self, vk: int) -> bool:
        down = bool(ctypes.windll.user32.GetAsyncKeyState(vk) & 0x8000)
        was = self._hotkey_down.get(vk, False)
        self._hotkey_down[vk] = down
        return down and not was

    def _poll_hotkey(self) -> None:
        if os.name == "nt":
            try:
                if self._poll_key_edge(VK_F8):
                    self.auto_clicker.emergency_stop()
                    self._refresh_ac_mode_button()
                if self._poll_key_edge(VK_F9):
                    self._toggle_click_through()
                if self._poll_key_edge(VK_F10) and not self.replay_path and not self.in_bp_mode:
                    self.auto_clicker.execute_rec_index(0)
            except Exception:
                pass
        if not self._stop:
            self.root.after(100, self._poll_hotkey)

    # ---- Snapshot processing & rendering ---------------------------------
    def _run_replay_worker(self) -> None:
        battle = json.loads(Path(self.replay_path).read_text(encoding="utf-8"))
        # Step progressively: ready -> begin -> turns[0..k] -> end
        turns_all = battle.get("turns", [])
        base = {k: v for k, v in battle.items() if k not in ("turns", "result")}
        snapshots = [
            {**base, "turns": [], "events": [e for e in battle.get("events", []) if e.get("type") == "battle_start"], "_live": {"trigger": "battle_start"}},
            {**base, "turns": [], "events": [e for e in battle.get("events", []) if e.get("type") in ("battle_start", "battle_begin")], "_live": {"trigger": "battle_begin"}},
        ]
        for i in range(len(turns_all)):
            snapshots.append({
                **base,
                "turns": turns_all[: i + 1],
                "_live": {"trigger": "turn_end", "turn": turns_all[i].get("turn", i + 1)},
            })
        snapshots.append({**battle, "_live": {"trigger": "battle_end"}})
        self.in_q.put({"_hud_event": "replay_start"})
        for snap in snapshots:
            if self._stop:
                break
            self.in_q.put({"type": "battle_snapshot", "battle": snap})
            time.sleep(self.replay_interval)

    def _poll_queue(self) -> None:
        snapshots: list[dict[str, Any]] = []
        bp_snapshots: list[dict[str, Any]] = []
        advice_events: list[dict[str, Any]] = []
        last_kind: str = ""
        while True:
            try:
                msg = self.in_q.get_nowait()
            except queue.Empty:
                break
            if msg.get("_hud_event") == "connected":
                self.status_lbl.config(text="● 已连抓包 | 等待BP/进战", fg="#4ade80")
            elif msg.get("_hud_event") == "disconnected":
                self.status_lbl.config(text="○ 未连抓包 (重连中...)", fg="#fbbf24")
            elif msg.get("_hud_event") == "replay_start":
                self.status_lbl.config(text="◆ 离线战报回放模式", fg="#38bdf8")
            elif msg.get("_hud_event") == "clicker_status":
                self.ac_status_lbl.config(text=str(msg.get("text") or ""), fg=str(msg.get("color") or "#94a3b8"))
                self._refresh_ac_mode_button()
            elif msg.get("_hud_event") in ("advice_ready", "advice_error"):
                advice_events.append(msg)
            elif msg.get("type") == "c2s_action_ack":
                self.advisor_worker.cancel_pending()
                self.auto_clicker.on_c2s_ack(msg)
            elif msg.get("type") == "bp_snapshot" and msg.get("bp"):
                bp_snapshots.append(msg["bp"])
                last_kind = "bp"
            elif msg.get("type") == "battle_snapshot" and msg.get("battle"):
                snapshots.append(msg["battle"])
                last_kind = "battle"

        # Silently sync sports/wild rule_mode from captured BP packets (45137 mode=2/3)
        # onto the dual-model battle engine before scoring any subsequent battle snapshots.
        if bp_snapshots:
            bp_rule = bp_snapshots[-1].get("rule_mode")
            if bp_rule in ("sports", "wild"):
                try:
                    self.engine.set_rule_mode(bp_rule)
                except Exception:
                    pass

        for snap in snapshots:
            bid = int(snap.get("battle_id") or 0)
            if self._bp_pool_battle_id is None and bid:
                self._bp_pool_battle_id = bid
            elif bid and self._bp_pool_battle_id is not None and bid != self._bp_pool_battle_id:
                # New battle started without an intervening BP snapshot: drop previous match's BP pool
                self._bp_opp_pool = None
                self._bp_pool_battle_id = bid
            self.latest_snapshot = snap
            eff_pool = self._bp_opp_pool if self.engine.search_config.mode != "off" else None
            self.advisor_worker.submit(snap, bp_opp_pool=eff_pool)

        latest_adv_event: dict[str, Any] | None = None
        for ev in advice_events:
            if ev.get("_hud_event") == "advice_error":
                self.status_lbl.config(text=f"× 解析异常: {str(ev.get('error', ''))[:28]}", fg="#f87171")
                if self.recorder is not None:
                    self.recorder.record_snapshot(ev["snap"], None)
                continue
            gen = int(ev.get("gen") or 0)
            if ev.get("is_final") and self.recorder is not None:
                self.recorder.record_snapshot(ev["snap"], ev["advice"])
            if gen >= self._last_rendered_gen:
                self._last_rendered_gen = gen
                latest_adv_event = ev

        if last_kind == "bp" and bp_snapshots and self.bp_advisor is not None:
            try:
                bp_adv = self.bp_advisor.advise(bp_snapshots[-1])
                self._sync_bp_opp_pool(bp_adv)
                self._render_bp_advice(bp_adv)
            except Exception as e:
                self.status_lbl.config(text=f"× BP解析异常: {str(e)[:24]}", fg="#f87171")
        elif latest_adv_event is not None:
            self.in_bp_mode = False
            adv = latest_adv_event["advice"]
            self._render_advice(
                adv,
                searching=bool(latest_adv_event.get("searching", False)),
                search_mode=str(latest_adv_event.get("search_mode") or "off"),
            )
            if latest_adv_event.get("is_final") and not self.replay_path:
                self.auto_clicker.on_advice(adv)
        elif bp_snapshots and self.bp_advisor is not None:
            try:
                bp_adv = self.bp_advisor.advise(bp_snapshots[-1])
                self._sync_bp_opp_pool(bp_adv)
                self._render_bp_advice(bp_adv)
            except Exception as e:
                self.status_lbl.config(text=f"× BP解析异常: {str(e)[:24]}", fg="#f87171")

        if not self._stop:
            self.root.after(60, self._poll_queue)

    def _sync_bp_opp_pool(self, bp_adv: dict[str, Any]) -> None:
        self._bp_pool_battle_id = None
        pool = bp_adv.get("opp_pool_summary") or []
        ids = [
            int(p["pet_id"])
            for p in pool
            if p.get("pet_id") and not p.get("banned")
        ]
        if ids:
            self._bp_opp_pool = ids

    def _set_rec_row(self, idx: int, tag_text: str, tag_bg: str, label_text: str, right_text: str = "") -> None:
        if 0 <= idx < len(self.rec_rows):
            tag, nl, pl = self.rec_rows[idx]
            tag.config(text=tag_text, bg=tag_bg)
            nl.config(text=label_text)
            pl.config(text=right_text)

    def _render_bp_advice(self, bp: dict[str, Any]) -> None:
        self.in_bp_mode = True
        self.latest_bp_advice = bp
        phase = str(bp.get("phase") or "ban")
        fmt_name = str(bp.get("format_name") or "6v6")
        ban_cnt = int(bp.get("ban_count") or 3)
        pick_cnt = int(bp.get("pick_count") or 6)
        backup_cnt = max(1, pick_cnt - 1)

        if phase == "matched":
            self.status_lbl.config(text=f"● BP({fmt_name}) · 匹配成功,读取背包", fg="#38bdf8")
        elif phase == "ban":
            if bp.get("actual_opp_bans"):
                self.status_lbl.config(text=f"● BP({fmt_name}) · 敌已禁我! 请Ban{ban_cnt}", fg="#fb923c")
            else:
                self.status_lbl.config(text=f"● BP({fmt_name}) · 请Ban对面{ban_cnt}宠", fg="#f472b6")
        elif phase == "wait_opp_ban":
            self.status_lbl.config(text=f"● BP({fmt_name}) · 已提交Ban,等对手", fg="#38bdf8")
        elif phase == "starter":
            self.status_lbl.config(text=f"● BP({fmt_name}) · 请选首发 (1号位)", fg="#fbbf24")
        elif phase == "lineup":
            self.status_lbl.config(text=f"● BP({fmt_name}) · 请选后备{backup_cnt}宠", fg="#4ade80")
        elif phase == "locked":
            self.status_lbl.config(text=f"● BP({fmt_name}) · 阵容已锁,等进战", fg="#38bdf8")
        else:
            self.status_lbl.config(text=f"● BP({fmt_name}) · 准备中", fg="#38bdf8")

        wp = bp.get("nash_win_prob")
        self.win_bar.delete("all")
        w = max(240, self.win_bar.winfo_width())
        if wp is not None:
            self.win_lbl.config(text=f"BP预计胜率 {wp * 100:.1f}%")
            bar_color = "#22c55e" if wp >= 0.55 else ("#eab308" if wp >= 0.45 else "#ef4444")
            self.win_bar.create_rectangle(0, 0, int(w * wp), 6, fill=bar_color, outline="")
        else:
            self.win_lbl.config(text="BP胜率 计算中...")

        oov = bp.get("oov_counts") or {}
        ms = int(round(float(bp.get("elapsed_ms") or 0.0)))
        unk = int(oov.get("opp_unknown", 0)) + int(oov.get("self_unknown", 0))
        meta = int(oov.get("opp_meta", 0)) + int(oov.get("self_meta", 0))
        if unk > 0:
            self.oov_lbl.config(text=f"BP·含{unk}未知 {ms}ms", bg="#475569", fg="#fde68a")
        elif meta > 0:
            self.oov_lbl.config(text=f"BP·矩阵+天梯 {ms}ms", bg="#0e7490", fg="#e0f2fe")
        else:
            self.oov_lbl.config(text=f"BP·{bp.get('base_roster_size', 37)}宠矩阵 {ms}ms", bg="#0f766e", fg="#ccfbf1")
        self.oov_lbl.pack(side="right")

        for i in range(4):
            self._set_rec_row(i, "", "#192230", "", "")

        if not bp.get("ready"):
            msg = "等待读取双方12宠背包..."
            if bp.get("my_bag_count", 0) == 0:
                msg = "未缓存我方背包(开局43706后自动更新)"
            self._set_rec_row(0, "BP", "#334155", msg, "")
            self.enemy_lbl.config(text=f"我方背包:{bp.get('my_bag_count', 0)} | 敌方精灵池:{bp.get('opp_pool_count', 0)}")
            self.res_lbl.config(text="")
            self.buff_lbl.config(text="")
            self.roster_lbl.config(text="")
            self.slim_lbl.config(text=f"BP({fmt_name}) · {msg}")
        elif phase in ("matched", "ban", "wait_opp_ban"):
            bans = bp.get("recommended_bans") or []
            ban_str = " · ".join(f"#{p['slot']}{p['short']}" for p in bans)
            wp_str = f"{wp * 100:4.1f}%" if wp is not None else ""
            if phase == "wait_opp_ban" and bp.get("actual_my_bans"):
                my_b = " · ".join(p["short"] for p in bp["actual_my_bans"])
                self._set_rec_row(0, "禁", "#2563eb", f"已Ban: {my_b}", wp_str)
            else:
                self._set_rec_row(0, "禁", "#dc2626", f"★ Ban: {ban_str}", wp_str)

            alts = bp.get("alt_ban_combos") or []
            if len(alts) >= 2 and phase != "wait_opp_ban":
                alt_s = " · ".join(p["short"] for p in alts[1]["pets"])
                self._set_rec_row(1, "备", "#475569", f"备选: {alt_s}", f"{alts[1]['ev_win_prob'] * 100:4.1f}%")
            else:
                lineup = bp.get("recommended_lineup") or []
                if lineup:
                    self._set_rec_row(1, "预", "#7c3aed", "预演6宠: " + "·".join(p["short"] for p in lineup[:5]), "")

            if bp.get("actual_opp_bans"):
                ob = " · ".join(p["short"] for p in bp["actual_opp_bans"])
                self._set_rec_row(2, "防", "#d97706", f"敌已Ban我: {ob}", "")
            elif bp.get("opp_ban_risk"):
                rk = " · ".join(p["short"] for p in bp["opp_ban_risk"])
                self._set_rec_row(2, "防", "#92400e", f"防敌Ban我: {rk}", "")

            sts = bp.get("recommended_starters") or []
            if sts:
                st0 = sts[0]
                rsn = f" [{st0['lead_reason']}]" if st0.get("lead_reason") else ""
                self._set_rec_row(3, "首", "#0d9488", f"预演首发: {st0['short']}{rsn}", "")

            self.slim_lbl.config(text=f"BP·Ban({wp_str}): {ban_str}")

        elif phase == "starter":
            sts = bp.get("recommended_starters") or []
            wp_str = f"{wp * 100:4.1f}%" if wp is not None else ""
            if sts:
                st0 = sts[0]
                rsn = f" [{st0['lead_reason']}]" if st0.get("lead_reason") else ""
                self._set_rec_row(0, "首", "#16a34a", f"★ 首发: {st0['short']}{rsn}", wp_str)
            if len(sts) >= 2:
                alt_sts = " / ".join(
                    f"{p['short']}{'[' + p['lead_reason'] + ']' if p.get('lead_reason') else ''}"
                    for p in sts[1:3]
                )
                self._set_rec_row(1, "备", "#0d9488", f"备选首发: {alt_sts}", "")
            bks = bp.get("recommended_backups") or []
            if bks:
                self._set_rec_row(2, "选", "#7c3aed", "后备: " + " · ".join(p["short"] for p in bks), "")
            drops = bp.get("bench_drop") or []
            if drops:
                self._set_rec_row(3, "弃", "#475569", "不选: " + " · ".join(p["short"] for p in drops), "")
            self.slim_lbl.config(text=f"BP·首发({wp_str}): ★ {sts[0]['short'] if sts else '-'} | 弃:{'/'.join(p['short'] for p in drops)}")

        elif phase == "lineup":
            wp_str = f"{wp * 100:4.1f}%" if wp is not None else ""
            lk = bp.get("locked_starter")
            bks = bp.get("recommended_backups") or []
            drops = bp.get("bench_drop") or []
            self._set_rec_row(0, "锁", "#2563eb", f"已锁首发: {lk['short'] if lk else '-'}", wp_str)
            if bks:
                split_n = min(3, len(bks))
                self._set_rec_row(1, "选", "#16a34a", "★ 选后备: " + " · ".join(p["short"] for p in bks[:split_n]), "")
                if len(bks) > split_n:
                    self._set_rec_row(2, "选", "#15803d", "★ 选后备: " + " · ".join(p["short"] for p in bks[split_n:]), "")
            if drops:
                self._set_rec_row(3, "弃", "#475569", "不选: " + " · ".join(p["short"] for p in drops), "")
            self.slim_lbl.config(text=f"BP·后备({wp_str}): {'/'.join(p['short'] for p in bks)} | 弃:{'/'.join(p['short'] for p in drops)}")

        elif phase == "locked":
            wp_str = f"{wp * 100:4.1f}%" if wp is not None else ""
            lk = bp.get("locked_starter")
            bks = bp.get("recommended_backups") or []
            ol = bp.get("opp_likely_lead")
            ot = bp.get("opp_likely_team") or []
            self._set_rec_row(0, "锁", "#2563eb", f"首发: {lk['short'] if lk else '-'}", wp_str)
            if bks:
                self._set_rec_row(1, "阵", "#7c3aed", "后备: " + " · ".join(p["short"] for p in bks), "")
            if ol:
                self._set_rec_row(2, "敌", "#dc2626", f"预测敌首发: {ol['short']}", "")
            if ot:
                self._set_rec_row(3, "敌", "#475569", "敌常选: " + " · ".join(p["short"] for p in ot[:5]), "")
            self.slim_lbl.config(text=f"BP·已锁({wp_str}): 首发 {lk['short'] if lk else '-'} vs {ol['short'] if ol else '?'}")

        if bp.get("ready"):
            pool = bp.get("opp_pool_summary") or []
            rem_cnt = sum(1 for p in pool if not p.get("banned"))
            self.enemy_lbl.config(text=f"敌精灵池 ({rem_cnt}/{len(pool)} 可选)")
            ol = bp.get("opp_likely_lead")
            ot = bp.get("opp_likely_team") or []
            tip = bp.get("positional_tip") or ""
            tip_part = f" | 提示:{tip}" if tip else ""
            if ol:
                self.res_lbl.config(text=f"预测敌首发: {ol['short']}{tip_part}")
            elif tip:
                self.res_lbl.config(text=f"站位提示: {tip}")
            else:
                self.res_lbl.config(text="")

            if ot:
                self.buff_lbl.config(text="敌大概率出战: " + " · ".join(p["short"] for p in ot))
            else:
                self.buff_lbl.config(text="")

            pills = []
            for p in pool:
                mark = "×" if p.get("banned") else ("?" if p.get("source") == "unknown" else "")
                pills.append(f"#{p['slot']}{mark}{p['short']}")
            self.roster_lbl.config(text=" ".join(pills))

        self.footer_lbl.config(
            text=self._footer_text(),
            fg="#fbbf24" if self.click_through else "#64748b",
        )
        if not self.collapsed:
            self.root.geometry(f"{self.WIDTH}x{self.root.winfo_reqheight()}")

    def _render_advice(
        self,
        adv: dict[str, Any],
        *,
        searching: bool = False,
        search_mode: str = "off",
    ) -> None:
        self.latest_advice = adv
        self.current_round = int(adv.get("round", 0) or 0)
        self.current_battle_id = int(adv.get("battle_id", 0) or 0)
        phase = adv.get("phase", "ready")
        ui = adv.get("ui", {})

        if phase == "switch":
            self.status_lbl.config(text=f"● R{self.current_round} · 请强制切宠!", fg="#fb923c")
        elif phase == "ejection":
            req_sw = adv.get("req_switch_pet") or {}
            req_name = str(req_sw.get("name") or "").strip()
            suffix = f" ({req_name})" if req_name else ""
            self.status_lbl.config(text=f"● R{self.current_round} · 被驱逐，等待客户端切宠{suffix}", fg="#f59e0b")
        elif phase == "battle":
            self.status_lbl.config(text=f"● R{self.current_round} · 正常出招", fg="#4ade80")
        elif phase == "over":
            winner = (adv.get("result") or {}).get("winner", "")
            self.status_lbl.config(text=f"● 战斗结束 ({winner})", fg="#94a3b8")
        else:
            self.status_lbl.config(text="● 已进战准备 | 等登场", fg="#38bdf8")

        wp = adv.get("win_prob")
        self.win_bar.delete("all")
        w = max(240, self.win_bar.winfo_width())
        if wp is not None:
            self.win_lbl.config(text=f"我方预计胜率 {wp * 100:.1f}%")
            bar_color = "#22c55e" if wp >= 0.55 else ("#eab308" if wp >= 0.42 else "#ef4444")
            self.win_bar.create_rectangle(0, 0, int(w * wp), 6, fill=bar_color, outline="")
        else:
            self.win_lbl.config(text="胜率 --")

        sr = adv.get("search") or {}
        rr = adv.get("oov_rerank") or {}
        pv_list = sr.get("principal_variation") or []
        if phase in ("battle", "switch") and searching:
            self.oov_lbl.config(text=f"⏳{search_mode}思考中...", bg="#1e3a5f", fg="#93c5fd")
            self.oov_lbl.pack(side="right")
        elif phase in ("battle", "switch") and sr.get("applied"):
            st = sr.get("stats") or {}
            ms = int(round(float(st.get("total_ms") or st.get("elapsed_ms") or 0.0)))
            mode_tag = sr.get("mode", "search")
            mark = "改" if sr.get("changed_top1") else "核"
            bg_c = "#7c3aed" if sr.get("changed_top1") else "#0e7490"
            self.oov_lbl.config(text=f"🔍{mode_tag}{mark} {ms}ms", bg=bg_c, fg="#f0f9ff")
            self.oov_lbl.pack(side="right")
        elif phase in ("battle", "switch") and rr.get("applied"):
            ms = int(round(float(rr.get("elapsed_ms") or 0.0)))
            mark = "改" if rr.get("changed_top1") else "核"
            self.oov_lbl.config(text=f"🔍模拟{mark} {ms}ms", bg="#0e7490", fg="#e0f2fe")
            self.oov_lbl.pack(side="right")
        elif phase in ("battle", "switch") and (not ui.get("self_in_vocab") or not ui.get("enemy_in_vocab")):
            miss = []
            if not ui.get("self_in_vocab"):
                miss.append("我方")
            if not ui.get("enemy_in_vocab"):
                miss.append("敌方")
            self.oov_lbl.config(text=f"OOV({'+'.join(miss)}·未实装)", bg="#475569", fg="#fde68a")
            self.oov_lbl.pack(side="right")
        else:
            self.oov_lbl.pack_forget()

        if phase in ("battle", "switch") and sr.get("applied") and pv_list:
            self.pv_lbl.config(text="推演: " + " → ".join(pv_list))
            self.pv_lbl.pack(fill="x", pady=(3, 0))
        else:
            self.pv_lbl.pack_forget()

        recs = adv.get("recommendations", [])
        kind_badge = {"skill": ("技", "#2563eb"), "switch": ("切", "#7c3aed"), "item": ("药", "#0d9488")}
        for idx, (tag, nl, pl) in enumerate(self.rec_rows):
            if phase == "ejection" and idx == 0:
                req_sw = adv.get("req_switch_pet") or {}
                req_name = str(req_sw.get("name") or "指定精灵").strip()
                tag.config(text="驱", bg="#d97706")
                nl.config(text=f"强制切宠 → {req_name}（客户端自动发包）")
                pl.config(text="等待")
            elif idx < len(recs):
                r = recs[idx]
                kt, kc = kind_badge.get(r["kind"], ("·", "#475569"))
                tag.config(text=kt, bg=kc)
                nl.config(text=f"{'★ ' if idx == 0 else ''}{r['label']}")
                pl.config(text=f"{r['prob'] * 100:5.1f}%")
            else:
                tag.config(text="", bg="#192230")
                nl.config(text="")
                pl.config(text="")

        ea = ui.get("enemy_active")
        sa = ui.get("self_active")
        if ea:
            suit = f" [{ea['suit']}]" if ea.get("suit") else ""
            sh = f" 盾{ea['shield']}" if ea.get("shield") else ""
            br = f" 罩{ea['barrier']}" if ea.get("barrier") else ""
            self.enemy_lbl.config(text=f"敌: {ea['name']} {ea['hp']}/{ea['max_hp']}{sh}{br}{suit}")
            res = ea.get("resistance") or {}
            if res.get("enabled"):
                ctl_str = " · ".join(res.get("ctl", []))
                self.res_lbl.config(text=f"抗性: {res['hurt']} | {ctl_str}")
            else:
                self.res_lbl.config(text="抗性: 未开启/未披露")
            e_fx = (ea.get("stages") or []) + (ea.get("statuses") or []) + (ea.get("signs") or [])
            s_fx = (sa.get("stages") or []) + (sa.get("statuses") or []) + (sa.get("signs") or []) if sa else []
            s_head = f"我: {sa['name']} {sa['hp']}/{sa['max_hp']}" if sa else "我: -"
            self.buff_lbl.config(
                text=f"敌状态: {' '.join(e_fx) if e_fx else '无'}\n{s_head} | {' '.join(s_fx) if s_fx else '无'}"
            )
        else:
            self.enemy_lbl.config(text="对手: 等待开局登场...")
            self.res_lbl.config(text="")
            self.buff_lbl.config(text="")

        slots = ui.get("enemy_slots") or []
        if slots:
            pills = []
            for sl in slots:
                if not sl["revealed"]:
                    pills.append("[?]" if sl["alive"] else "[×]")
                else:
                    pct = int(round(100 * sl["hp"] / max(1, sl["max_hp"]))) if sl["alive"] else 0
                    star = "*" if sl["active"] else ""
                    pills.append(f"[{star}{sl['name'][:4]} {pct}%]")
            self.roster_lbl.config(text="敌队: " + " ".join(pills))
        else:
            self.roster_lbl.config(text="")

        if phase == "ejection":
            req_name = str((adv.get("req_switch_pet") or {}).get("name") or "").strip()
            self.slim_lbl.config(text=f"R{self.current_round} | 被驱逐 → 等待客户端切宠{f'({req_name})' if req_name else ''}")
        elif recs and wp is not None:
            self.slim_lbl.config(text=f"R{self.current_round} | 胜率{wp*100:.0f}% | ★ {recs[0]['label']} ({recs[0]['prob']*100:.0f}%)")

        self.footer_lbl.config(
            text=self._footer_text(),
            fg="#fbbf24" if self.click_through else "#64748b",
        )

        if not self.collapsed:
            self.root.geometry(f"{self.WIDTH}x{self.root.winfo_reqheight()}")

    def run(self) -> None:
        try:
            self.root.mainloop()
        finally:
            self._stop = True
            self.advisor_worker.stop()
            self.auto_clicker.close()
            if self._cal_wizard is not None:
                self._cal_wizard.close()
            if self.tcp_client is not None:
                self.tcp_client.stop()
            if self.recorder is not None:
                self.recorder.flush(reason="hud_closed")
            self.engine.close()


def run_headless_smoke(
    battle_path: str,
    ckpt_path: str,
    obs_mode: str = "live",
    save_dir: str | Path | None = None,
    search_config: SearchConfig | None = None,
) -> list[dict[str, Any]]:
    """Simulate real-time `battle_start -> turn 1..N -> battle_end` without GUI."""
    battle = json.loads(Path(battle_path).read_text(encoding="utf-8"))
    turns_all = battle.get("turns", [])
    base = {k: v for k, v in battle.items() if k not in ("turns", "result")}
    out = []
    with LiveAdvisorEngine(ckpt_path, side="player", obs_mode=obs_mode, search_config=search_config) as eng:
        rec = LiveBattleRecorder(
            save_dir=save_dir,
            ckpt_path=ckpt_path,
            model_dims=(eng.cfg["global_dim"], eng.cfg["fighter_dim"], eng.cfg["action_dim"]),
            obs_mode=obs_mode,
            enabled=bool(save_dir),
        )
        snaps = [
            {
                **base, "turns": [],
                "events": [e for e in battle.get("events", []) if e.get("type") == "battle_start"],
                "_live": {"trigger": "battle_start"},
            },
            {
                **base, "turns": [],
                "events": [e for e in battle.get("events", []) if e.get("type") in ("battle_start", "battle_begin")],
                "_live": {"trigger": "battle_begin"},
            },
        ]
        for i in range(len(turns_all)):
            snaps.append({
                **base, "turns": turns_all[: i + 1],
                "_live": {"trigger": "turn_end", "turn": turns_all[i].get("turn", i + 1)},
            })
        snaps.append({**battle, "_live": {"trigger": "battle_end"}})
        for snap in snaps:
            adv = eng.advise_snapshot(snap)
            out.append(adv)
            rec.record_snapshot(snap, adv)
        rec.flush(reason="smoke_done")
    return out


def main() -> None:
    p = argparse.ArgumentParser(description="Seer AI Desktop Overlay HUD")
    p.add_argument("--ckpt", default=str(DEFAULT_CKPT))
    p.add_argument(
        "--wild-ckpt",
        default=str(DEFAULT_WILD_CKPT) if DEFAULT_WILD_CKPT else "",
        help="Optional dedicated Wild-mode checkpoint (auto-switched silently via 45137 rule_mode)",
    )
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=17788)
    p.add_argument("--side", default="player", choices=["player", "enemy"])
    p.add_argument("--obs-mode", default="live", choices=["live", "full"])
    p.add_argument("--save-dir", default=str(DEFAULT_SAVE_DIR), help="Directory to persist live battle + AI advice JSONs")
    p.add_argument("--no-save", action="store_true", help="Disable live battle record saving")
    p.add_argument("--save-replay", action="store_true", help="Also save battle record in --replay mode")
    p.add_argument("--profile", default=str(DEFAULT_PROFILE_PATH), help="Auto-clicker calibration profile JSON")
    p.add_argument("--replay", default="", help="Replay a battle_*.json step-by-step on the HUD")
    p.add_argument("--interval", type=float, default=1.2, help="Seconds per turn in --replay mode")
    p.add_argument("--no-oov-rerank", action="store_true", help="Disable 1-ply simulator lookahead rerank on OOV monsters")
    p.add_argument(
        "--search",
        default="mcts_fast",
        choices=["off", "1ply_wide", "mcts_fast", "mcts", "1ply", "1ply_w4", "2ply_fast", "2ply", "2ply_wide", "mcts_deep"],
        help="Online tree search preset (default: mcts_fast, ~0.50s CPU, +177 Elo; toggleable live on HUD)",
    )
    p.add_argument("--search-worlds", type=int, default=0, help="Override number of FOW worlds (0 = preset default)")
    p.add_argument("--search-budget-ms", type=float, default=0.0, help="Override search hard timeout ms (0 = preset default)")
    p.add_argument("--bp-matrix", default="", help="Optional matchup matrix JSON for live Peak BP advisor")
    p.add_argument("--bp-rule", default="sports", choices=["sports", "wild"], help="Peak BP rule mode for ladder priors")
    p.add_argument("--no-bp", action="store_true", help="Disable live Peak BP Ban/Pick/Lead HUD mode")
    p.add_argument("--headless-smoke", default="", help="Verify live engine on a battle JSON without UI")
    args = p.parse_args()

    search_cfg = SearchConfig.from_preset(
        args.search,
        num_worlds=(args.search_worlds if args.search_worlds > 0 else None),
        time_budget_ms=(args.search_budget_ms if args.search_budget_ms > 0 else None),
    )

    if args.headless_smoke:
        smoke_save = None if args.no_save else (args.save_dir if args.save_replay else None)
        res = run_headless_smoke(
            args.headless_smoke,
            args.ckpt,
            obs_mode=args.obs_mode,
            save_dir=smoke_save,
            search_config=search_cfg,
        )
        print(f"Headless live snapshots processed: {len(res)} (search={search_cfg.resolved_preset}, W={search_cfg.num_worlds})")
        for r in res[:6]:
            top1 = r["recommendations"][0] if r["recommendations"] else None
            ea = r["ui"].get("enemy_active")
            sr = r.get("search") or {}
            sr_tag = f" [search:{sr.get('mode')} {(sr.get('stats') or {}).get('total_ms', 0):.0f}ms]" if sr.get("applied") else ""
            print(f"  R{r['round']:2d} [{r['trigger']:12s} {r['phase']:6s}] V={r['win_prob']} top1={top1} foe={ea['name'] if ea else None}{sr_tag}")
        return

    engine = LiveAdvisorEngine(
        args.ckpt,
        side=args.side,
        obs_mode=args.obs_mode,
        oov_rerank=(not args.no_oov_rerank),
        wild_ckpt_path=(args.wild_ckpt or None),
        rule_mode=args.bp_rule,
        search_config=search_cfg,
    )
    save_enabled = (not args.no_save) and (not args.replay or args.save_replay)
    recorder = LiveBattleRecorder(
        save_dir=args.save_dir,
        ckpt_path=args.ckpt,
        model_dims=(engine.cfg["global_dim"], engine.cfg["fighter_dim"], engine.cfg["action_dim"]),
        obs_mode=args.obs_mode,
        enabled=save_enabled,
    )
    bp_advisor = None if args.no_bp else LiveBPAdvisor(
        matrix_path=(args.bp_matrix or None),
        rule_mode=args.bp_rule,
    )
    summary = engine.model_summary()
    sp_upd = summary["models"].get("sports", {}).get("update")
    wd_info = summary["models"].get("wild")
    dual_txt = f" + wild={Path(wd_info['ckpt']).parent.name}/{Path(wd_info['ckpt']).name}(u{wd_info.get('update')})" if wd_info else ""
    print(
        f"[Seer AI 军师] 模型=sports:{Path(args.ckpt).parent.name}/{Path(args.ckpt).name}(u{sp_upd}){dual_txt} "
        f"dims=({engine.cfg['global_dim']}/{engine.cfg['fighter_dim']}/{engine.cfg['action_dim']}) "
        f"vocab={len(engine.meta.get('monster_vocab', {}))}宠/{len(engine.meta.get('move_vocab', {}))}技 "
        f"obs_mode={args.obs_mode} search={search_cfg.resolved_preset}(W={search_cfg.num_worlds}) oov_rerank={'ON' if engine.oov_rerank else 'OFF'} "
        f"bp={'ON(' + str(bp_advisor.base_roster_size) + 'p)' if bp_advisor else 'OFF'}"
    )
    if save_enabled:
        print(f"[Seer AI 军师] 对局自动保存目录: {Path(args.save_dir).resolve()}")
    else:
        print("[Seer AI 军师] 对局自动保存已关闭 (离线回放或 --no-save)")

    hud = OverlayHUD(
        engine,
        host=args.host,
        port=args.port,
        replay_path=args.replay or None,
        replay_interval=args.interval,
        recorder=recorder,
        profile_path=args.profile,
        bp_advisor=bp_advisor,
        enable_bp=(not args.no_bp),
    )
    hud.run()


if __name__ == "__main__":
    main()
