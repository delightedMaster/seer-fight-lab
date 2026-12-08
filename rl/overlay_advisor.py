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
from typing import Any

RL_DIR = Path(__file__).resolve().parent
if str(RL_DIR) not in sys.path:
    sys.path.insert(0, str(RL_DIR))

from capture_translator import LiveAdvisorEngine

WINDOW_TITLE = "Seer AI 军师"
POS_CONFIG_PATH = RL_DIR / ".overlay_pos.json"
FLAG_LOG_PATH = RL_DIR / "flagged_reviews.jsonl"
DEFAULT_SAVE_DIR = RL_DIR / "live_battles"
V3_CHAMPION_CKPT = RL_DIR / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
LEGACY_LIVE_CKPT = RL_DIR / "checkpoints_30p_6v6_live" / "best_6v6.pt"
DEFAULT_CKPT = V3_CHAMPION_CKPT if V3_CHAMPION_CKPT.exists() else LEGACY_LIVE_CKPT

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
VK_F9 = 0x78


def _find_seer_window_rect() -> tuple[int, int, int, int] | None:
    """Locate a visible Seer game window rect `(left, top, right, bottom)` on Windows."""
    if os.name != "nt":
        return None
    user32 = ctypes.windll.user32
    found: list[tuple[int, int, int, int]] = []

    EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _cb(hwnd: int, _lp: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value
        if WINDOW_TITLE in title:
            return True
        if ("赛尔号" in title) or (title.strip().lower() in ("seer", "seerlauncher")):
            rect = wintypes.RECT()
            if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                if rect.right - rect.left >= 400 and rect.bottom - rect.top >= 300:
                    found.append((rect.left, rect.top, rect.right, rect.bottom))
                    return False
        return True

    user32.EnumWindows(EnumWindowsProc(_cb), 0)
    return found[0] if found else None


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
                self._advice_history.append({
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
                })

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


class OverlayHUD:
    """Compact non-activating desktop overlay for Seer AI move recommendations."""

    WIDTH = 316

    def __init__(
        self,
        engine: LiveAdvisorEngine,
        host: str = "127.0.0.1",
        port: int = 17788,
        replay_path: str | None = None,
        replay_interval: float = 1.2,
        recorder: LiveBattleRecorder | None = None,
    ):
        self.engine = engine
        self.host = host
        self.port = port
        self.replay_path = replay_path
        self.replay_interval = replay_interval
        self.recorder = recorder
        self.in_q: queue.Queue = queue.Queue()
        self.tcp_client: _LiveTcpClient | None = None
        self._stop = False

        # UI state
        self.collapsed = False
        self.topmost = True
        self.alpha_idx = 0
        self.alphas = (0.90, 0.58)
        self.click_through = False
        self._f9_was_down = False
        self._drag_origin: tuple[int, int] | None = None
        self.current_round = 0
        self.current_battle_id = 0
        self.latest_advice: dict[str, Any] | None = None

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
            row = tk.Frame(self.rec_frame, bg=card)
            row.pack(fill="x", pady=1)
            tag = tk.Label(row, text="", width=3, bg="#334155", fg="#e2e8f0",
                           font=("Microsoft YaHei UI", 8, "bold"))
            tag.pack(side="left", padx=(0, 5))
            name_lbl = tk.Label(row, text="-" if idx == 0 else "", bg=card,
                                fg="#ffffff" if idx == 0 else "#cbd5e1",
                                font=("Microsoft YaHei UI", 9, "bold" if idx == 0 else "normal"),
                                anchor="w")
            name_lbl.pack(side="left", fill="x", expand=True)
            prob_lbl = tk.Label(row, text="", bg=card,
                                fg="#4ade80" if idx == 0 else "#94a3b8",
                                font=("Consolas", 9, "bold" if idx == 0 else "normal"),
                                anchor="e")
            prob_lbl.pack(side="right")
            self.rec_rows.append((tag, name_lbl, prob_lbl))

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
        return f"{ckpt.stem}({dims[0]}/{dims[1]})"

    def _footer_text(self) -> str:
        if self.click_through:
            return "[穿透中: 按 F9 恢复点击]"
        rec_tag = ""
        if self.recorder is not None and self.recorder.enabled:
            if self.recorder.last_error:
                rec_tag = " | 存盘异常"
            else:
                rec_tag = f" | 已存{self.recorder.saved_count}场"
        return f"{self._model_tag()}{rec_tag} | F9穿透"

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

    def _poll_hotkey(self) -> None:
        if os.name == "nt":
            try:
                down = bool(ctypes.windll.user32.GetAsyncKeyState(VK_F9) & 0x8000)
                if down and not self._f9_was_down:
                    self._toggle_click_through()
                self._f9_was_down = down
            except Exception:
                pass
        if not self._stop:
            self.root.after(120, self._poll_hotkey)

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
        while True:
            try:
                msg = self.in_q.get_nowait()
            except queue.Empty:
                break
            if msg.get("_hud_event") == "connected":
                self.status_lbl.config(text="● 已连抓包 | 等待进战", fg="#4ade80")
            elif msg.get("_hud_event") == "disconnected":
                self.status_lbl.config(text="○ 未连抓包 (重连中...)", fg="#fbbf24")
            elif msg.get("_hud_event") == "replay_start":
                self.status_lbl.config(text="◆ 离线战报回放模式", fg="#38bdf8")
            elif msg.get("type") == "battle_snapshot" and msg.get("battle"):
                snapshots.append(msg["battle"])

        latest_advice: dict[str, Any] | None = None
        for snap in snapshots:
            try:
                advice = self.engine.advise_snapshot(snap)
                latest_advice = advice
                if self.recorder is not None:
                    self.recorder.record_snapshot(snap, advice)
            except Exception as e:
                self.status_lbl.config(text=f"× 解析异常: {str(e)[:28]}", fg="#f87171")
                if self.recorder is not None:
                    self.recorder.record_snapshot(snap, None)

        if latest_advice is not None:
            self._render_advice(latest_advice)

        if not self._stop:
            self.root.after(60, self._poll_queue)

    def _render_advice(self, adv: dict[str, Any]) -> None:
        self.latest_advice = adv
        self.current_round = int(adv.get("round", 0) or 0)
        self.current_battle_id = int(adv.get("battle_id", 0) or 0)
        phase = adv.get("phase", "ready")
        ui = adv.get("ui", {})

        if phase == "switch":
            self.status_lbl.config(text=f"● R{self.current_round} · 请强制切宠!", fg="#fb923c")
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

        if phase in ("battle", "switch") and (not ui.get("self_in_vocab") or not ui.get("enemy_in_vocab")):
            miss = []
            if not ui.get("self_in_vocab"):
                miss.append("我方")
            if not ui.get("enemy_in_vocab"):
                miss.append("敌方")
            self.oov_lbl.config(text=f"OOV({'+'.join(miss)})")
            self.oov_lbl.pack(side="right")
        else:
            self.oov_lbl.pack_forget()

        recs = adv.get("recommendations", [])
        kind_badge = {"skill": ("技", "#2563eb"), "switch": ("切", "#7c3aed"), "item": ("药", "#0d9488")}
        for idx, (tag, nl, pl) in enumerate(self.rec_rows):
            if idx < len(recs):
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

        if recs and wp is not None:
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
) -> list[dict[str, Any]]:
    """Simulate real-time `battle_start -> turn 1..N -> battle_end` without GUI."""
    battle = json.loads(Path(battle_path).read_text(encoding="utf-8"))
    turns_all = battle.get("turns", [])
    base = {k: v for k, v in battle.items() if k not in ("turns", "result")}
    out = []
    with LiveAdvisorEngine(ckpt_path, side="player", obs_mode=obs_mode) as eng:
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
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=17788)
    p.add_argument("--side", default="player", choices=["player", "enemy"])
    p.add_argument("--obs-mode", default="live", choices=["live", "full"])
    p.add_argument("--save-dir", default=str(DEFAULT_SAVE_DIR), help="Directory to persist live battle + AI advice JSONs")
    p.add_argument("--no-save", action="store_true", help="Disable live battle record saving")
    p.add_argument("--save-replay", action="store_true", help="Also save battle record in --replay mode")
    p.add_argument("--replay", default="", help="Replay a battle_*.json step-by-step on the HUD")
    p.add_argument("--interval", type=float, default=1.2, help="Seconds per turn in --replay mode")
    p.add_argument("--headless-smoke", default="", help="Verify live engine on a battle JSON without UI")
    args = p.parse_args()

    if args.headless_smoke:
        smoke_save = None if args.no_save else (args.save_dir if args.save_replay else None)
        res = run_headless_smoke(args.headless_smoke, args.ckpt, obs_mode=args.obs_mode, save_dir=smoke_save)
        print(f"Headless live snapshots processed: {len(res)}")
        for r in res[:6]:
            top1 = r["recommendations"][0] if r["recommendations"] else None
            ea = r["ui"].get("enemy_active")
            print(f"  R{r['round']:2d} [{r['trigger']:12s} {r['phase']:6s}] V={r['win_prob']} top1={top1} foe={ea['name'] if ea else None}")
        return

    engine = LiveAdvisorEngine(args.ckpt, side=args.side, obs_mode=args.obs_mode)
    save_enabled = (not args.no_save) and (not args.replay or args.save_replay)
    recorder = LiveBattleRecorder(
        save_dir=args.save_dir,
        ckpt_path=args.ckpt,
        model_dims=(engine.cfg["global_dim"], engine.cfg["fighter_dim"], engine.cfg["action_dim"]),
        obs_mode=args.obs_mode,
        enabled=save_enabled,
    )
    print(
        f"[Seer AI 军师] 模型={Path(args.ckpt).parent.name}/{Path(args.ckpt).name} "
        f"dims=({engine.cfg['global_dim']}/{engine.cfg['fighter_dim']}/{engine.cfg['action_dim']}) "
        f"vocab={len(engine.meta.get('monster_vocab', {}))}宠/{len(engine.meta.get('move_vocab', {}))}技 "
        f"obs_mode={args.obs_mode}"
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
    )
    hud.run()


if __name__ == "__main__":
    main()
