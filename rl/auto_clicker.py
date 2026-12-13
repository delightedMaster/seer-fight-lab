"""Win32 Auto-Clicker & Calibration Engine for Seer Unity Official Client (`rl/auto_clicker.py`).

Zero third-party GUI dependencies (pure Win32 `ctypes` + stdlib). Designed to work
in closed loop with `seerlog.capture`'s localhost TCP stream:
  - `battle_snapshot` -> `LiveAdvisorEngine` -> Top-K action plan (`0..12`)
  - `SendInput` normalized client-rect clicks on `Seer.exe`
  - `c2s_action_ack` (`2405/2406/2407`) -> deterministic confirmation & retry stop,
    plus drift detection (e.g., if HP +250 / PP +20 potion slot shifted in bag).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import random
import threading
import time
from typing import Any, Callable

RL_DIR = Path(__file__).resolve().parent
DEFAULT_PROFILE_PATH = RL_DIR / ".autoclick_profile.json"

# Win32 constants
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
TOKEN_QUERY = 0x0008
TOKEN_ELEVATION = 20

INPUT_MOUSE = 0
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

SW_RESTORE = 9
DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = ctypes.c_void_p(-4)

# Ordered calibration points for Seer Unity official battle UI.
# `required=False` steps can be skipped during calibration (e.g. if single-click uses item).
CALIBRATION_STEPS: list[dict[str, Any]] = [
    {"key": "skill_0", "label": "普通技能 1", "group": "skill", "required": True,
     "hint": "将鼠标移到【第1个普通技能】按钮中央，按 Space 录入"},
    {"key": "skill_1", "label": "普通技能 2", "group": "skill", "required": True,
     "hint": "将鼠标移到【第2个普通技能】按钮中央，按 Space 录入"},
    {"key": "skill_2", "label": "普通技能 3", "group": "skill", "required": True,
     "hint": "将鼠标移到【第3个普通技能】按钮中央，按 Space 录入"},
    {"key": "skill_3", "label": "普通技能 4", "group": "skill", "required": True,
     "hint": "将鼠标移到【第4个普通技能】按钮中央，按 Space 录入"},
    {"key": "skill_4", "label": "第五技能", "group": "skill", "required": True,
     "hint": "将鼠标移到【第五技能】按钮中央，按 Space 录入"},
    {"key": "pet_btn", "label": "精灵按钮", "group": "switch", "required": True,
     "hint": "将鼠标移到底部【精灵】按钮中央（打开换宠栏），按 Space 录入"},
    {"key": "pet_slot_0", "label": "精灵槽 1", "group": "switch", "required": True,
     "hint": "打开换宠栏，移到【第1只精灵】点击位，按 Space 录入"},
    {"key": "pet_slot_1", "label": "精灵槽 2", "group": "switch", "required": True,
     "hint": "移到换宠栏【第2只精灵】点击位，按 Space 录入"},
    {"key": "pet_slot_2", "label": "精灵槽 3", "group": "switch", "required": True,
     "hint": "移到换宠栏【第3只精灵】点击位，按 Space 录入"},
    {"key": "pet_slot_3", "label": "精灵槽 4", "group": "switch", "required": True,
     "hint": "移到换宠栏【第4只精灵】点击位，按 Space 录入"},
    {"key": "pet_slot_4", "label": "精灵槽 5", "group": "switch", "required": True,
     "hint": "移到换宠栏【第5只精灵】点击位，按 Space 录入"},
    {"key": "pet_slot_5", "label": "精灵槽 6 (可选)", "group": "switch", "required": False,
     "hint": "移到换宠栏【第6只精灵】；若面板只显示5个替补，按 S 跳过"},
    {"key": "pet_confirm_btn", "label": "出战确认 (可选)", "group": "switch", "required": False,
     "hint": "若选宠后还要点【出战】确认则录入；单击即换宠按 S 跳过"},
    {"key": "item_btn", "label": "道具按钮 (可选)", "group": "item", "required": False,
     "hint": "移到底部【道具】按钮中央（自动吃药用）；暂不自动吃药按 S 跳过"},
    {"key": "item_hp_tab", "label": "体力药标签 (可选)", "group": "item", "required": False,
     "hint": "打开道具栏，移到【体力药剂】分类标签；默认就在体力页按 S 跳过"},
    {"key": "item_hp_slot", "label": "体力药 +250HP 位 (可选)", "group": "item", "required": False,
     "hint": "移到你想用的【+250体力药剂】按钮位（注意多药剂顺序），按 Space 录入"},
    {"key": "item_pp_tab", "label": "活力药标签 (可选)", "group": "item", "required": False,
     "hint": "移到道具栏【活力/PP药剂】分类标签；同页无需切换按 S 跳过"},
    {"key": "item_pp_slot", "label": "活力药 +20PP 位 (可选)", "group": "item", "required": False,
     "hint": "移到你想用的【+20PP活力药剂】按钮位（注意多药剂顺序），按 Space 录入"},
    {"key": "item_confirm_btn", "label": "使用药剂确认 (可选)", "group": "item", "required": False,
     "hint": "若选中药剂后还要点【使用】确认则录入；单击即吃药按 S 跳过"},
    {"key": "panel_close_btn", "label": "返回战斗/关闭 (可选)", "group": "misc", "required": False,
     "hint": "移到收起道具/精灵栏的【战斗/关闭】按钮（重试防卡面板）；可按 S 跳过"},
]

CALIBRATION_STEP_BY_KEY = {s["key"]: s for s in CALIBRATION_STEPS}


@dataclass
class SeerWindowInfo:
    hwnd: int
    pid: int
    title: str
    process_name: str
    window_rect: tuple[int, int, int, int]
    client_rect: tuple[int, int, int, int]  # screen coords (left, top, right, bottom)

    @property
    def client_width(self) -> int:
        return max(1, self.client_rect[2] - self.client_rect[0])

    @property
    def client_height(self) -> int:
        return max(1, self.client_rect[3] - self.client_rect[1])

    def to_screen(self, rx: float, ry: float) -> tuple[int, int]:
        x = int(round(self.client_rect[0] + rx * self.client_width))
        y = int(round(self.client_rect[1] + ry * self.client_height))
        return x, y

    def to_relative(self, sx: int, sy: int) -> tuple[float, float]:
        rx = (sx - self.client_rect[0]) / self.client_width
        ry = (sy - self.client_rect[1]) / self.client_height
        return rx, ry


@dataclass
class ClickStep:
    key: str
    rx: float
    ry: float
    wait_after_ms: int = 220
    rgb: list[int] | None = None
    gesture: str = "click"  # "click" | "double_click" | "drag_up"
    drag_dy_ratio: float = 0.18  # upward drag distance as fraction of Unity client height (~130px @720p, >88px limit)


@dataclass
class ClickPlan:
    action: int
    kind: str
    label: str
    expected_cmd: int
    steps: list[ClickStep] = field(default_factory=list)
    blocked_reason: str = ""
    meta: dict[str, Any] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return (not self.blocked_reason) and len(self.steps) > 0


# ---- Win32 low-level helpers ----------------------------------------------

if os.name == "nt":
    ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32

    class _MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wintypes.LONG),
            ("dy", wintypes.LONG),
            ("mouseData", wintypes.DWORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wintypes.WORD),
            ("wScan", wintypes.WORD),
            ("dwFlags", wintypes.DWORD),
            ("time", wintypes.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class _HARDWAREINPUT(ctypes.Structure):
        _fields_ = [
            ("uMsg", wintypes.DWORD),
            ("wParamL", wintypes.WORD),
            ("wParamH", wintypes.WORD),
        ]

    class _INPUT_UNION(ctypes.Union):
        _fields_ = [
            ("mi", _MOUSEINPUT),
            ("ki", _KEYBDINPUT),
            ("hi", _HARDWAREINPUT),
        ]

    class _INPUT(ctypes.Structure):
        _fields_ = [
            ("type", wintypes.DWORD),
            ("union", _INPUT_UNION),
        ]


def enable_dpi_awareness() -> None:
    """Enable Per-Monitor V2 DPI awareness so GetClientRect & SendInput coordinates match 1:1."""
    if os.name != "nt":
        return
    try:
        user32 = ctypes.windll.user32
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            if user32.SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2):
                return
        user32.SetProcessDPIAware()
    except Exception:
        pass


def is_current_process_admin() -> bool:
    if os.name != "nt":
        return False
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def is_process_elevated(pid: int) -> bool | None:
    """Best-effort check whether target PID runs elevated (None if inaccessible/denied)."""
    if os.name != "nt" or not pid:
        return None
    kernel32 = ctypes.windll.kernel32
    advapi32 = ctypes.windll.advapi32
    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not hproc:
        # Access denied on a non-admin caller usually means target is elevated.
        return True if not is_current_process_admin() else None
    htok = wintypes.HANDLE()
    try:
        if not advapi32.OpenProcessToken(hproc, TOKEN_QUERY, ctypes.byref(htok)):
            return True if not is_current_process_admin() else None
        elev = wintypes.DWORD(0)
        ret_len = wintypes.DWORD(0)
        ok = advapi32.GetTokenInformation(
            htok, TOKEN_ELEVATION, ctypes.byref(elev), ctypes.sizeof(elev), ctypes.byref(ret_len)
        )
        return bool(elev.value) if ok else None
    finally:
        if htok.value:
            kernel32.CloseHandle(htok)
        kernel32.CloseHandle(hproc)


def _get_process_name(pid: int) -> str:
    if os.name != "nt" or not pid:
        return ""
    kernel32 = ctypes.windll.kernel32
    hproc = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
    if not hproc:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(512)
        size = wintypes.DWORD(512)
        if kernel32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(size)):
            return Path(buf.value).name
        return ""
    except Exception:
        return ""
    finally:
        kernel32.CloseHandle(hproc)


def find_seer_window(exclude_title: str = "Seer AI 军师") -> SeerWindowInfo | None:
    """Locate the official Seer Unity client window (`Seer.exe` preferred, then title match)."""
    if os.name != "nt":
        return None
    user32 = ctypes.windll.user32
    candidates: list[tuple[int, SeerWindowInfo]] = []

    EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def _cb(hwnd: int, _lp: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        if user32.IsIconic(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        title = ""
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value
        if exclude_title and exclude_title in title:
            return True

        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        pname = _get_process_name(pid.value)
        pname_l = pname.lower()
        title_l = title.strip().lower()

        priority = -1
        if pname_l == "seer.exe":
            priority = 0
        elif "赛尔号" in title and pname_l not in ("seerlauncher.exe", "explorer.exe"):
            priority = 1
        elif title_l == "seer":
            priority = 2
        elif ("赛尔号" in title) or (title_l == "seerlauncher"):
            priority = 3
        if priority < 0:
            return True

        wrect = wintypes.RECT()
        crect = wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(wrect)):
            return True
        if not user32.GetClientRect(hwnd, ctypes.byref(crect)):
            return True
        cw = crect.right - crect.left
        ch = crect.bottom - crect.top
        if cw < 400 or ch < 300:
            return True
        pt_tl = wintypes.POINT(crect.left, crect.top)
        pt_br = wintypes.POINT(crect.right, crect.bottom)
        if not user32.ClientToScreen(hwnd, ctypes.byref(pt_tl)):
            return True
        if not user32.ClientToScreen(hwnd, ctypes.byref(pt_br)):
            return True
        info = SeerWindowInfo(
            hwnd=int(hwnd),
            pid=int(pid.value),
            title=title,
            process_name=pname,
            window_rect=(wrect.left, wrect.top, wrect.right, wrect.bottom),
            client_rect=(pt_tl.x, pt_tl.y, pt_br.x, pt_br.y),
        )
        candidates.append((priority, info))
        return True

    user32.EnumWindows(EnumWindowsProc(_cb), 0)
    if not candidates:
        return None
    candidates.sort(key=lambda pair: (pair[0], -(pair[1].client_width * pair[1].client_height)))
    return candidates[0][1]


def get_cursor_pos() -> tuple[int, int]:
    if os.name != "nt":
        return (0, 0)
    pt = wintypes.POINT()
    if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
        return (int(pt.x), int(pt.y))
    return (0, 0)


def get_pixel_rgb(x: int, y: int) -> tuple[int, int, int] | None:
    if os.name != "nt":
        return None
    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    hdc = user32.GetDC(0)
    if not hdc:
        return None
    try:
        cref = gdi32.GetPixel(hdc, int(x), int(y))
        if cref == 0xFFFFFFFF or cref < 0:
            return None
        r = cref & 0xFF
        g = (cref >> 8) & 0xFF
        b = (cref >> 16) & 0xFF
        return (int(r), int(g), int(b))
    finally:
        user32.ReleaseDC(0, hdc)


def _to_abs_virtual_coords(x: int, y: int) -> tuple[int, int]:
    user32 = ctypes.windll.user32
    vx = user32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    vy = user32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    vw = max(1, user32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    vh = max(1, user32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
    nx = int(round(((x - vx) * 65535.0) / max(1, vw - 1)))
    ny = int(round(((y - vy) * 65535.0) / max(1, vh - 1)))
    return max(0, min(65535, nx)), max(0, min(65535, ny))


def send_mouse_click(
    x: int,
    y: int,
    *,
    hwnd: int | None = None,
    jitter_px: int = 4,
    restore_cursor: bool = True,
    hold_ms: tuple[int, int] = (32, 62),
    gesture: str = "click",
    drag_dy_px: int = 135,
) -> bool:
    """Perform a foreground Win32 `SendInput` action at screen `(x, y)`.

    Supports:
      - `click`: single left click (skills, tab/panel buttons)
      - `double_click`: fast double click (~70ms gap, strictly < Unity's 0.2s threshold)
      - `drag_up`: press & smooth drag upward by `drag_dy_px` (> Unity's 75px item / 88px pet checkLimit)
    """
    if os.name != "nt":
        return False
    user32 = ctypes.windll.user32
    if hwnd:
        try:
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, SW_RESTORE)
            if user32.GetForegroundWindow() != hwnd:
                user32.SetForegroundWindow(hwnd)
                time.sleep(0.04)
        except Exception:
            pass

    orig_x, orig_y = get_cursor_pos()
    jx = random.randint(-jitter_px, jitter_px) if jitter_px > 0 else 0
    jy = random.randint(-jitter_px, jitter_px) if jitter_px > 0 else 0
    tx, ty = int(x) + jx, int(y) + jy
    ax, ay = _to_abs_virtual_coords(tx, ty)

    def _send(flags: int, dx: int = 0, dy: int = 0) -> bool:
        inp = _INPUT()
        inp.type = INPUT_MOUSE
        inp.union.mi = _MOUSEINPUT(dx=dx, dy=dy, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)
        return user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(_INPUT)) == 1

    move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    if not _send(move_flags, ax, ay):
        return False
    time.sleep(random.uniform(0.015, 0.032))

    if gesture == "drag_up":
        # Official Unity FightItemPanel/PetSelectPanel requires selecting the item first
        # (tap once -> _currentSelectedItem = item), then dragging upward (>75px / >88px).
        if not _send(MOUSEEVENTF_LEFTDOWN | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.028, 0.046))
        if not _send(MOUSEEVENTF_LEFTUP | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.13, 0.19))

        if not _send(MOUSEEVENTF_LEFTDOWN | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.025, 0.045))
        steps = 10
        dy_total = max(110, int(drag_dy_px))
        for i in range(1, steps + 1):
            frac = i / steps
            cur_x = tx + random.randint(-1, 1)
            cur_y = int(round(ty - dy_total * frac))
            cax, cay = _to_abs_virtual_coords(cur_x, cur_y)
            if not _send(move_flags, cax, cay):
                _send(MOUSEEVENTF_LEFTUP | move_flags, cax, cay)
                return False
            time.sleep(random.uniform(0.012, 0.020))
        end_ax, end_ay = _to_abs_virtual_coords(tx, ty - dy_total)
        time.sleep(random.uniform(0.018, 0.032))
        ok = _send(MOUSEEVENTF_LEFTUP | move_flags, end_ax, end_ay)
    elif gesture == "double_click":
        # Unity FightItemPanel/PetSelectPanel requires second tap within <= 0.20s
        if not _send(MOUSEEVENTF_LEFTDOWN | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.025, 0.042))
        if not _send(MOUSEEVENTF_LEFTUP | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.055, 0.085))
        if not _send(MOUSEEVENTF_LEFTDOWN | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(0.025, 0.042))
        ok = _send(MOUSEEVENTF_LEFTUP | move_flags, ax, ay)
    else:
        if not _send(MOUSEEVENTF_LEFTDOWN | move_flags, ax, ay):
            return False
        time.sleep(random.uniform(hold_ms[0] / 1000.0, hold_ms[1] / 1000.0))
        ok = _send(MOUSEEVENTF_LEFTUP | move_flags, ax, ay)

    if restore_cursor:
        time.sleep(0.02)
        user32.SetCursorPos(orig_x, orig_y)
    return ok


# ---- Calibration profile & pure sequence planner --------------------------

class AutoClickProfile:
    """Persistent normalized UI coordinate profile & auto-click settings."""

    DEFAULT_SETTINGS: dict[str, Any] = {
        "pet_panel_mode": "fixed6",   # "fixed6" (official Unity PetSelectPanel shows all 6 slots 0..5) or "bench5"
        "confirm_gesture": "drag_up", # Official Unity PetSelectPanel/FightItemPanel: "drag_up" (>88px/75px) or "double_click" (<=0.2s) or "click"
        "drag_dy_ratio": 0.18,        # Upward swipe distance as fraction of Unity client height (min 96px)
        "auto_use_items": True,       # If False or item slots uncalibrated, pause & prompt on item action
        "pause_on_oov": False,        # Pause auto-click when self/enemy monster is OOV
        "min_confidence": 0.0,        # Optional min Top-1 prob threshold in auto mode (0..1)
        "initial_delay_turn_s": 1.45, # Wait after s2c 2505 before first click attempt
        "initial_delay_fast_s": 0.65, # Wait after battle_begin / switch before first attempt
        "retry_interval_s": 0.85,     # Retry interval while animation is still playing (no c2s ack)
        "max_retries": 8,             # Max retries per turn (~8s coverage)
        "step_gap_ms": 230,           # Delay between multi-step clicks (e.g. 精灵 -> 宠位)
        "jitter_px": 4,               # Random click offset in pixels
        "restore_cursor": True,       # Restore mouse cursor after clicking
        "use_pixel_ready_check": True,# Wait briefly for skill_0 anchor pixel to match before clicking
        "pixel_tolerance": 42,        # Max per-channel RGB delta for anchor readiness
        "pixel_wait_max_s": 2.6,      # Max extra wait for pixel readiness before attempting click anyway
        "expected_hp_item_id": 0,     # Learned/pinned 250HP potion item_id for drift alert
        "expected_pp_item_id": 0,     # Learned/pinned 20PP potion item_id for drift alert
        "expected_hp_item_name": "",
        "expected_pp_item_name": "",
    }

    def __init__(self, path: str | Path = DEFAULT_PROFILE_PATH):
        self.path = Path(path)
        self.points: dict[str, dict[str, Any]] = {}
        self.settings: dict[str, Any] = dict(self.DEFAULT_SETTINGS)
        self.ref_size: tuple[int, int] | None = None
        self.load()

    def load(self) -> bool:
        if not self.path.exists():
            return False
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            pts = raw.get("points") or {}
            if isinstance(pts, dict):
                self.points = {k: v for k, v in pts.items() if isinstance(v, dict) and "rx" in v and "ry" in v}
            st = raw.get("settings") or {}
            if isinstance(st, dict):
                merged = dict(self.DEFAULT_SETTINGS)
                merged.update(st)
                self.settings = merged
            rs = raw.get("ref_size")
            if isinstance(rs, list) and len(rs) == 2:
                self.ref_size = (int(rs[0]), int(rs[1]))
            return True
        except Exception:
            return False

    def save(self) -> bool:
        payload = {
            "version": 1,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "ref_size": list(self.ref_size) if self.ref_size else None,
            "settings": self.settings,
            "points": self.points,
        }
        try:
            tmp = self.path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.path)
            return True
        except OSError:
            return False

    def set_point(
        self,
        key: str,
        rx: float,
        ry: float,
        rgb: tuple[int, int, int] | list[int] | None = None,
        ref_size: tuple[int, int] | None = None,
    ) -> None:
        entry: dict[str, Any] = {"rx": round(float(rx), 6), "ry": round(float(ry), 6)}
        if rgb is not None:
            entry["rgb"] = [int(rgb[0]), int(rgb[1]), int(rgb[2])]
        self.points[key] = entry
        if ref_size is not None:
            self.ref_size = (int(ref_size[0]), int(ref_size[1]))

    def remove_point(self, key: str) -> None:
        self.points.pop(key, None)

    def get_point(self, key: str) -> dict[str, Any] | None:
        return self.points.get(key)

    def has_skills(self) -> bool:
        return all(f"skill_{i}" in self.points for i in range(5))

    def has_switches(self) -> bool:
        need_slots = 5 if self.settings.get("pet_panel_mode") == "bench5" else 6
        return ("pet_btn" in self.points) and all(f"pet_slot_{i}" in self.points for i in range(need_slots))

    def has_hp_item(self) -> bool:
        return ("item_btn" in self.points) and ("item_hp_slot" in self.points)

    def has_pp_item(self) -> bool:
        return ("item_btn" in self.points) and ("item_pp_slot" in self.points)

    def summary_text(self) -> str:
        sk = sum(1 for i in range(5) if f"skill_{i}" in self.points)
        sw = sum(1 for i in range(6) if f"pet_slot_{i}" in self.points)
        hp_ok = "✓" if self.has_hp_item() else "×"
        pp_ok = "✓" if self.has_pp_item() else "×"
        pm = "5替补" if self.settings.get("pet_panel_mode") == "bench5" else "固定6位"
        gm = {"drag_up": "上滑", "double_click": "双击", "click": "单击"}.get(
            str(self.settings.get("confirm_gesture", "drag_up")), "上滑"
        )
        return f"技{sk}/5 宠{sw}/6({pm}/{gm}) 血药{hp_ok} 蓝药{pp_ok}"


def map_pet_slot_to_ui_index(slot: int, active_slot: int | None, pet_panel_mode: str) -> int | None:
    """Convert team slot `0..5` to UI pet-panel slot index."""
    if slot < 0 or slot > 5:
        return None
    if pet_panel_mode == "bench5":
        if active_slot is None:
            return slot if slot < 5 else None
        if slot == active_slot:
            return None
        return slot if slot < active_slot else slot - 1
    return slot


def plan_click_sequence(
    action: int,
    phase: str,
    profile: AutoClickProfile,
    *,
    active_slot: int | None = None,
    label: str = "",
    meta: dict[str, Any] | None = None,
) -> ClickPlan:
    """Pure planner: convert RL action index (`0..12`) + battle `phase` into ordered UI clicks."""
    step_gap = int(profile.settings.get("step_gap_ms", 230))
    confirm_gesture = str(profile.settings.get("confirm_gesture", "drag_up"))
    if confirm_gesture not in ("drag_up", "double_click", "click"):
        confirm_gesture = "drag_up"
    drag_ratio = float(profile.settings.get("drag_dy_ratio", 0.18))
    meta = dict(meta or {})

    def _mk_step(key: str, wait_ms: int = step_gap, gesture: str = "click") -> ClickStep | None:
        pt = profile.get_point(key)
        if not pt:
            return None
        return ClickStep(
            key=key,
            rx=float(pt["rx"]),
            ry=float(pt["ry"]),
            wait_after_ms=wait_ms,
            rgb=pt.get("rgb"),
            gesture=gesture,
            drag_dy_ratio=drag_ratio,
        )

    # 1. Skills (0..3 normal skills, 4 fifth skill) -> single click in SkillBtnView
    if 0 <= action <= 4:
        key = f"skill_{action}"
        st = _mk_step(key, wait_ms=80, gesture="click")
        if st is None:
            return ClickPlan(action, "skill", label, 2405, blocked_reason=f"未校准 {key}", meta=meta)
        return ClickPlan(action, "skill", label, 2405, steps=[st], meta=meta)

    # 2. Items (5 = HP +250, 6 = PP +20) -> FightItemPanel uses drag_up (>75px) or fast double_click (<=0.2s)
    if action in (5, 6):
        is_hp = action == 5
        potion_name = "+250体力药" if is_hp else "+20PP活力药"
        if not profile.settings.get("auto_use_items", True):
            return ClickPlan(action, "item", label, 2406, blocked_reason=f"药剂已设交人工，请手动吃{potion_name}", meta=meta)
        item_btn = _mk_step("item_btn", wait_ms=step_gap + 60, gesture="click")
        if item_btn is None:
            return ClickPlan(action, "item", label, 2406, blocked_reason=f"未校准道具按钮，请手动吃{potion_name}", meta=meta)
        tab_key = "item_hp_tab" if is_hp else "item_pp_tab"
        slot_key = "item_hp_slot" if is_hp else "item_pp_slot"
        confirm = _mk_step("item_confirm_btn", wait_ms=100, gesture="click")
        slot_gesture = "click" if confirm is not None else confirm_gesture
        slot_step = _mk_step(slot_key, wait_ms=step_gap, gesture=slot_gesture)
        if slot_step is None:
            return ClickPlan(action, "item", label, 2406, blocked_reason=f"未校准{potion_name}位，请手动点击", meta=meta)
        steps = [item_btn]
        tab_step = _mk_step(tab_key, wait_ms=step_gap, gesture="click")
        if tab_step is not None:
            steps.append(tab_step)
        steps.append(slot_step)
        if confirm is not None:
            steps.append(confirm)
        return ClickPlan(action, "item", label, 2406, steps=steps, meta=meta)

    # 3. Switch pet (7..12 -> team slot 0..5) -> PetSelectPanel uses drag_up (>88px) or fast double_click (<=0.2s)
    if 7 <= action <= 12:
        team_slot = action - 7
        pm = str(profile.settings.get("pet_panel_mode", "fixed6"))
        ui_slot = map_pet_slot_to_ui_index(team_slot, active_slot, pm)
        if ui_slot is None:
            return ClickPlan(action, "switch", label, 2407, blocked_reason=f"无效换宠槽位 slot={team_slot}", meta=meta)
        slot_key = f"pet_slot_{ui_slot}"
        confirm = _mk_step("pet_confirm_btn", wait_ms=100, gesture="click")
        slot_gesture = "click" if confirm is not None else confirm_gesture
        slot_step = _mk_step(slot_key, wait_ms=step_gap, gesture=slot_gesture)
        if slot_step is None:
            return ClickPlan(action, "switch", label, 2407, blocked_reason=f"未校准换宠位 {slot_key}", meta=meta)
        steps: list[ClickStep] = []
        # In forced switch (`phase == "switch"`), Unity auto-opens PetSelectPanel!
        # Only click `pet_btn` when voluntarily switching during `phase == "battle"`.
        if phase != "switch":
            pet_btn = _mk_step("pet_btn", wait_ms=step_gap + 60, gesture="click")
            if pet_btn is None:
                return ClickPlan(action, "switch", label, 2407, blocked_reason="未校准底部「精灵」按钮", meta=meta)
            steps.append(pet_btn)
        steps.append(slot_step)
        if confirm is not None:
            steps.append(confirm)
        return ClickPlan(action, "switch", label, 2407, steps=steps, meta=meta)

    return ClickPlan(action, "unknown", label, 0, blocked_reason=f"未知动作索引 {action}", meta=meta)


def _rgb_close(a: tuple[int, int, int] | None, b: list[int] | None, tol: int) -> bool:
    if a is None or not b or len(b) < 3:
        return True
    return max(abs(a[0] - b[0]), abs(a[1] - b[1]), abs(a[2] - b[2])) <= tol


# ---- Closed-loop AutoClickController --------------------------------------

class AutoClickController:
    """Thread-safe controller executing single-step or full-auto clicks with `c2s_action_ack` feedback."""

    MODES = ("manual", "step", "auto")

    def __init__(
        self,
        profile: AutoClickProfile | None = None,
        *,
        on_status: Callable[[str, str], None] | None = None,
        click_fn: Callable[..., bool] | None = None,
        window_fn: Callable[[], SeerWindowInfo | None] | None = None,
        pixel_fn: Callable[[int, int], tuple[int, int, int] | None] | None = None,
        cursor_fn: Callable[[], tuple[int, int]] | None = None,
    ):
        self.profile = profile or AutoClickProfile()
        self.on_status = on_status
        self._click_fn = click_fn or send_mouse_click
        self._window_fn = window_fn or find_seer_window
        self._pixel_fn = pixel_fn or get_pixel_rgb
        self._cursor_fn = cursor_fn or get_cursor_pos

        self.mode: str = "manual"
        self._lock = threading.RLock()
        self._latest_advice: dict[str, Any] | None = None
        self._acked_keys: set[tuple[Any, ...]] = set()
        self._active_key: tuple[Any, ...] | None = None
        self._active_plan: ClickPlan | None = None
        self._cancel_ev = threading.Event()
        self._ack_ev = threading.Event()
        self._job_seq = 0
        self.last_status_text = "手动"
        self.last_status_color = "#94a3b8"
        self.last_warning = ""
        self.stats = {"clicks": 0, "acks": 0, "retries": 0, "mismatches": 0}

    def _emit_status(self, text: str, color: str = "#94a3b8") -> None:
        self.last_status_text = text
        self.last_status_color = color
        if self.on_status is not None:
            try:
                self.on_status(text, color)
            except Exception:
                pass

    def decision_key(self, adv: dict[str, Any]) -> tuple[Any, ...]:
        ui = adv.get("ui") or {}
        sa = ui.get("self_active") or {}
        return (
            int(adv.get("battle_id") or 0),
            int(adv.get("round") or 0),
            str(adv.get("phase") or ""),
            int(ui.get("self_active_slot") if ui.get("self_active_slot") is not None else -1),
            str(sa.get("name") or ""),
        )

    def set_mode(self, mode: str) -> str:
        if mode not in self.MODES:
            mode = "manual"
        with self._lock:
            self.mode = mode
            if mode != "auto":
                self._cancel_active_locked()
            if mode == "manual":
                self._emit_status("手动", "#94a3b8")
            elif mode == "step":
                self._emit_status("单步就绪 (F10/点推荐)", "#38bdf8")
            else:
                uipi_warn = self.check_uipi_warning()
                if uipi_warn:
                    self._emit_status(uipi_warn, "#f87171")
                else:
                    self._emit_status("全自动待命 (F8急停)", "#4ade80")
                    if self._latest_advice is not None:
                        self._maybe_schedule_auto_locked(self._latest_advice)
        return self.mode

    def cycle_mode(self) -> str:
        idx = self.MODES.index(self.mode)
        return self.set_mode(self.MODES[(idx + 1) % len(self.MODES)])

    def emergency_stop(self, reason: str = "F8 急停 → 已切回手动") -> None:
        with self._lock:
            self.mode = "manual"
            self._cancel_active_locked()
        self._emit_status(reason, "#f87171")

    def check_uipi_warning(self) -> str:
        if os.name != "nt":
            return ""
        win = self._window_fn()
        if win is None:
            return ""
        if not is_current_process_admin():
            elev = is_process_elevated(win.pid)
            if elev is True:
                return "⚠ Seer.exe 为管理员权限，请以管理员运行悬浮窗"
        return ""

    def _cancel_active_locked(self) -> None:
        self._job_seq += 1
        self._cancel_ev.set()
        self._active_key = None
        self._active_plan = None

    def on_advice(self, adv: dict[str, Any]) -> None:
        with self._lock:
            self._latest_advice = adv
            phase = str(adv.get("phase") or "")
            if phase in ("ready", "over", "ejection"):
                self._cancel_active_locked()
                if phase == "over":
                    self._acked_keys.clear()
                    if self.mode == "auto":
                        self._emit_status("全自动 · 战斗结束", "#94a3b8")
                elif phase == "ejection":
                    if self.mode == "auto":
                        req_name = str((adv.get("req_switch_pet") or {}).get("name") or "").strip()
                        suffix = f" ({req_name})" if req_name else ""
                        self._emit_status(f"全自动 · 被驱逐，等待客户端切宠{suffix}", "#f59e0b")
                return
            if self.mode == "auto":
                self._maybe_schedule_auto_locked(adv)

    def _maybe_schedule_auto_locked(self, adv: dict[str, Any]) -> None:
        phase = str(adv.get("phase") or "")
        if phase not in ("battle", "switch"):
            return
        recs = adv.get("recommendations") or []
        if not recs:
            return
        key = self.decision_key(adv)
        if key in self._acked_keys or key == self._active_key:
            return
        ui = adv.get("ui") or {}
        if self.profile.settings.get("pause_on_oov") and (
            not ui.get("self_in_vocab", True) or not ui.get("enemy_in_vocab", True)
        ):
            self._emit_status("⚠ OOV 精灵，自动点击已暂停本回合", "#fbbf24")
            return
        top1 = recs[0]
        min_conf = float(self.profile.settings.get("min_confidence") or 0.0)
        if min_conf > 0 and float(top1.get("prob") or 0.0) < min_conf:
            self._emit_status(f"⚠ 置信度 {top1['prob']*100:.0f}%<{min_conf*100:.0f}%，暂停本回合", "#fbbf24")
            return
        trigger = str(adv.get("trigger") or "")
        base_delay = (
            float(self.profile.settings.get("initial_delay_fast_s", 0.65))
            if (phase == "switch" or trigger in ("battle_begin", "switch"))
            else float(self.profile.settings.get("initial_delay_turn_s", 1.45))
        )
        delay = max(0.15, base_delay + random.uniform(0.10, 0.38))
        self._launch_job_locked(adv, top1, key, initial_delay_s=delay, is_auto=True)

    def execute_rec_index(self, rec_index: int = 0) -> bool:
        """Execute recommendation #`rec_index` once (used by F10 or clicking a HUD rec row)."""
        with self._lock:
            adv = self._latest_advice
            if adv is None:
                self._emit_status("暂无可执行的战斗建议", "#fbbf24")
                return False
            phase = str(adv.get("phase") or "")
            if phase not in ("battle", "switch"):
                self._emit_status("当前不在出招/换宠阶段", "#fbbf24")
                return False
            recs = adv.get("recommendations") or []
            if rec_index < 0 or rec_index >= len(recs):
                self._emit_status("无效的推荐项", "#fbbf24")
                return False
            key = self.decision_key(adv)
            self._launch_job_locked(adv, recs[rec_index], key, initial_delay_s=0.05, is_auto=False)
            return True

    def _launch_job_locked(
        self,
        adv: dict[str, Any],
        rec: dict[str, Any],
        key: tuple[Any, ...],
        *,
        initial_delay_s: float,
        is_auto: bool,
    ) -> None:
        ui = adv.get("ui") or {}
        active_slot = ui.get("self_active_slot")
        plan = plan_click_sequence(
            int(rec["action"]),
            str(adv.get("phase") or "battle"),
            self.profile,
            active_slot=int(active_slot) if active_slot is not None else None,
            label=str(rec.get("label") or ""),
            meta=rec.get("meta") or {},
        )
        if not plan.ok:
            self.last_warning = plan.blocked_reason
            self._emit_status(f"⚠ {plan.blocked_reason}", "#fbbf24")
            return

        self._cancel_active_locked()
        seq = self._job_seq
        cancel_ev = threading.Event()
        ack_ev = threading.Event()
        self._cancel_ev = cancel_ev
        self._ack_ev = ack_ev
        self._active_key = key
        self._active_plan = plan

        threading.Thread(
            target=self._run_job,
            args=(seq, key, plan, initial_delay_s, is_auto, cancel_ev, ack_ev),
            daemon=True,
            name=f"seer-autoclick-{seq}",
        ).start()

    def on_c2s_ack(self, ack: dict[str, Any]) -> None:
        """Handle `c2s_action_ack` broadcast from `seerlog.capture` (`cmd 2405/2406/2407`)."""
        cmd = int(ack.get("cmd") or 0)
        if cmd not in (2405, 2406, 2407):
            return
        with self._lock:
            self.stats["acks"] += 1
            plan = self._active_plan
            key = self._active_key
            if key is not None:
                self._acked_keys.add(key)
            elif self._latest_advice is not None:
                self._acked_keys.add(self.decision_key(self._latest_advice))
            self._ack_ev.set()

            warn = self._inspect_ack_drift_locked(plan, ack)
            if warn:
                self.stats["mismatches"] += 1
                self.last_warning = warn
                self._emit_status(warn, "#fb923c")
            elif plan is not None:
                tag = ack.get("skill_name") or ack.get("item_name") or plan.label
                self._emit_status(f"✓ 已生效: {tag}", "#4ade80")
            self._active_key = None
            self._active_plan = None

    def _inspect_ack_drift_locked(self, plan: ClickPlan | None, ack: dict[str, Any]) -> str:
        """Detect skill-order mismatch or HP/PP potion-slot drift from real c2s packets."""
        if plan is None:
            return ""
        cmd = int(ack.get("cmd") or 0)
        if cmd == 2405 and plan.expected_cmd == 2405:
            exp_sid = int(plan.meta.get("skill_id") or 0)
            got_sid = int(ack.get("skill_id") or 0)
            if exp_sid and got_sid and exp_sid != got_sid:
                got_name = ack.get("skill_name") or str(got_sid)
                return f"⚠ 技能位可能错序: 实际出「{got_name}」≠ 预期「{plan.label}」"
        if cmd == 2407 and plan.expected_cmd == 2407:
            exp_ct = int(plan.meta.get("catch_time") or 0)
            got_ct = int(ack.get("catch_time") or 0)
            if exp_ct and got_ct and exp_ct != got_ct:
                return f"⚠ 换宠位可能错序: 请检查固定6位/5替补模式"
        if cmd == 2406 and plan.expected_cmd == 2406:
            got_iid = int(ack.get("item_id") or 0)
            got_name = str(ack.get("item_name") or f"ID:{got_iid}")
            if got_iid:
                is_hp = plan.action == 5
                id_key = "expected_hp_item_id" if is_hp else "expected_pp_item_id"
                name_key = "expected_hp_item_name" if is_hp else "expected_pp_item_name"
                prev_id = int(self.profile.settings.get(id_key) or 0)
                if prev_id == 0:
                    self.profile.settings[id_key] = got_iid
                    self.profile.settings[name_key] = got_name
                    self.profile.save()
                elif prev_id != got_iid:
                    prev_name = self.profile.settings.get(name_key) or str(prev_id)
                    return f"⚠ 药剂漂移: 实际吃了「{got_name}」≠ 原「{prev_name}」，请核对药位!"
        return ""

    def _wait_pixel_ready(
        self,
        win: SeerWindowInfo,
        plan: ClickPlan,
        cancel_ev: threading.Event,
        ack_ev: threading.Event,
    ) -> None:
        if not self.profile.settings.get("use_pixel_ready_check", True):
            return
        anchor = self.profile.get_point("skill_0")
        if not anchor or not anchor.get("rgb"):
            return
        if plan.kind == "switch" and len(plan.steps) == 1:
            # Forced switch: pet panel is shown instead of skill bar
            anchor = self.profile.get_point(plan.steps[0].key)
            if not anchor or not anchor.get("rgb"):
                return
        tol = int(self.profile.settings.get("pixel_tolerance", 42))
        deadline = time.monotonic() + float(self.profile.settings.get("pixel_wait_max_s", 2.6))
        sx, sy = win.to_screen(float(anchor["rx"]), float(anchor["ry"]))
        while time.monotonic() < deadline:
            if cancel_ev.is_set() or ack_ev.is_set():
                return
            rgb = self._pixel_fn(sx, sy)
            if _rgb_close(rgb, anchor.get("rgb"), tol):
                return
            time.sleep(0.15)

    def _check_human_moving(self, cancel_ev: threading.Event) -> bool:
        p1 = self._cursor_fn()
        if cancel_ev.wait(0.14):
            return True
        p2 = self._cursor_fn()
        return abs(p2[0] - p1[0]) + abs(p2[1] - p1[1]) > 45

    def _run_job(
        self,
        seq: int,
        key: tuple[Any, ...],
        plan: ClickPlan,
        initial_delay_s: float,
        is_auto: bool,
        cancel_ev: threading.Event,
        ack_ev: threading.Event,
    ) -> None:
        tag = "自动" if is_auto else "单步"
        self._emit_status(f"⏳ {tag}准备: {plan.label}", "#38bdf8")
        if initial_delay_s > 0 and cancel_ev.wait(initial_delay_s):
            return
        if ack_ev.is_set():
            return

        max_retries = int(self.profile.settings.get("max_retries", 8)) if is_auto else 2
        retry_interval = float(self.profile.settings.get("retry_interval_s", 0.85))
        jitter_px = int(self.profile.settings.get("jitter_px", 4))
        restore_cursor = bool(self.profile.settings.get("restore_cursor", True))

        for attempt in range(max_retries + 1):
            if cancel_ev.is_set() or ack_ev.is_set():
                return
            win = self._window_fn()
            if win is None:
                self._emit_status("⚠ 未找到 Seer.exe 窗口（最小化或未启动）", "#fbbf24")
                if cancel_ev.wait(retry_interval):
                    return
                continue

            if attempt == 0 and is_auto:
                self._wait_pixel_ready(win, plan, cancel_ev, ack_ev)
                if cancel_ev.is_set() or ack_ev.is_set():
                    return

            if is_auto and self._check_human_moving(cancel_ev):
                self._emit_status("✋ 检测到鼠标移动，礼让人工操作...", "#fbbf24")
                if cancel_ev.wait(0.7):
                    return
                continue

            self._emit_status(
                f"▶ {tag}点击({attempt+1}): {plan.label}",
                "#4ade80" if is_auto else "#38bdf8",
            )
            clicked_all = True
            for step in plan.steps:
                if cancel_ev.is_set() or ack_ev.is_set():
                    return
                sx, sy = win.to_screen(step.rx, step.ry)
                drag_px = max(110, int(round(win.client_height * step.drag_dy_ratio)))
                ok = self._click_fn(
                    sx,
                    sy,
                    hwnd=win.hwnd,
                    jitter_px=jitter_px,
                    restore_cursor=restore_cursor,
                    gesture=step.gesture,
                    drag_dy_px=drag_px,
                )
                with self._lock:
                    self.stats["clicks"] += 1
                if not ok:
                    clicked_all = False
                    break
                wait_s = max(0.04, step.wait_after_ms / 1000.0)
                if cancel_ev.wait(wait_s) or ack_ev.is_set():
                    return

            if not clicked_all:
                self._emit_status("⚠ SendInput 失败（请检查是否需要管理员权限）", "#f87171")
                return

            # Wait for closed-loop `c2s_action_ack` from seerlog.capture
            if ack_ev.wait(retry_interval):
                return
            if cancel_ev.is_set():
                return

            with self._lock:
                self.stats["retries"] += 1

            # If a multi-step drawer (item/switch) might be left open before retry, optionally close it
            if len(plan.steps) > 1:
                close_pt = self.profile.get_point("panel_close_btn")
                if close_pt and not cancel_ev.is_set() and not ack_ev.is_set():
                    cx, cy = win.to_screen(float(close_pt["rx"]), float(close_pt["ry"]))
                    self._click_fn(cx, cy, hwnd=win.hwnd, jitter_px=2, restore_cursor=restore_cursor)
                    if cancel_ev.wait(0.18) or ack_ev.is_set():
                        return

        # Exhausted retries without seeing c2s_action_ack
        if not cancel_ev.is_set() and not ack_ev.is_set():
            self._emit_status(f"⚠ 超时未收到回执: {plan.label}（请手动确认）", "#fb923c")

    def close(self) -> None:
        with self._lock:
            self._cancel_active_locked()
