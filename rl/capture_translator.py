"""Capture-to-Model Translation Layer & Offline Replay Evaluator.

Bridges `seer-fight-record` `battle_*.json` (or live BattleTracker snapshots)
to `seer-fight-lab`'s RL `ObsBatch` format via `rl/translate.mjs`, adapting
feature dimensions cleanly across live (`24/90/34`), latest (`34/112/34`),
and legacy checkpoints.
"""
from __future__ import annotations

import argparse
import atexit
import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import torch

from env import ObsBatch
from model import SeerEntityTransformer

REPO_ROOT = Path(__file__).resolve().parents[1]
TRANSLATE_SCRIPT = REPO_ROOT / "rl" / "translate.mjs"


def adapt_obs_batch(
    obs_list: list[dict[str, Any]],
    global_dim: int,
    fighter_dim: int,
    action_dim: int = 34,
    history_len: int | None = None,
    history_dim: int | None = None,
) -> ObsBatch:
    """Convert raw `encodeObservation` dicts into an `ObsBatch` matching model input dims."""
    if not obs_list:
        raise ValueError("obs_list must be non-empty")
    B = len(obs_list)
    F = len(obs_list[0]["fighters"])
    A = len(obs_list[0]["actions"])
    g_raw = len(obs_list[0]["global"])
    f_raw = len(obs_list[0]["fighters"][0])
    a_raw = len(obs_list[0]["actions"][0])

    g_arr = np.zeros((B, global_dim), dtype=np.float32)
    f_arr = np.zeros((B, F, fighter_dim), dtype=np.float32)
    fid_arr = np.zeros((B, F), dtype=np.int64)
    a_arr = np.zeros((B, A, action_dim), dtype=np.float32)
    mid_arr = np.zeros((B, A), dtype=np.int64)
    m_arr = np.zeros((B, A), dtype=np.bool_)
    need_arr = np.ones((B,), dtype=np.bool_)

    g_copy = min(g_raw, global_dim)
    f_copy = min(f_raw, fighter_dim)
    a_copy = min(a_raw, action_dim)

    raw_has_hist = "history" in obs_list[0] and obs_list[0]["history"] is not None
    h_arr = None
    hid_arr = None
    if history_len and history_dim:
        h_arr = np.zeros((B, history_len, history_dim), dtype=np.float32)
        hid_arr = np.zeros((B, history_len, 4), dtype=np.int64)
    elif raw_has_hist:
        hl = len(obs_list[0]["history"])
        hd = len(obs_list[0]["history"][0]) if hl > 0 else 0
        if hl > 0 and hd > 0:
            h_arr = np.zeros((B, hl, hd), dtype=np.float32)
            hid_arr = np.zeros((B, hl, 4), dtype=np.int64)

    for b, obs in enumerate(obs_list):
        g_arr[b, :g_copy] = np.asarray(obs["global"][:g_copy], dtype=np.float32)
        f_mat = np.asarray(obs["fighters"], dtype=np.float32)
        f_arr[b, :, :f_copy] = f_mat[:, :f_copy]
        fid_arr[b] = np.asarray(obs["fighter_ids"], dtype=np.int64)
        a_mat = np.asarray(obs["actions"], dtype=np.float32)
        a_arr[b, :, :a_copy] = a_mat[:, :a_copy]
        mid_arr[b] = np.asarray(obs["move_ids"], dtype=np.int64)
        m_arr[b] = np.asarray(obs["mask"], dtype=np.bool_)
        need_arr[b] = bool(obs.get("need_action", True))
        if h_arr is not None and hid_arr is not None and obs.get("history") is not None:
            h_mat = np.asarray(obs["history"], dtype=np.float32)
            hid_mat = np.asarray(obs["history_ids"], dtype=np.int64)
            hl_c = min(h_mat.shape[0], h_arr.shape[1])
            hd_c = min(h_mat.shape[1], h_arr.shape[2])
            h_arr[b, :hl_c, :hd_c] = h_mat[:hl_c, :hd_c]
            hid_arr[b, :hl_c, :min(hid_mat.shape[1], 4)] = hid_mat[:hl_c, :min(hid_mat.shape[1], 4)]

    return ObsBatch(
        global_feat=g_arr,
        fighters=f_arr,
        fighter_ids=fid_arr,
        actions=a_arr,
        move_ids=mid_arr,
        mask=m_arr,
        need_action=need_arr,
        history=h_arr,
        history_ids=hid_arr,
    )


class CaptureTranslator:
    """Persistent Node.js worker wrapping `rl/translate.mjs --stdio`."""

    def __init__(
        self,
        monster_vocab: dict[str, int] | None = None,
        move_vocab: dict[str, int] | None = None,
    ):
        self._proc = subprocess.Popen(
            ["node", str(TRANSLATE_SCRIPT), "--stdio"],
            cwd=str(REPO_ROOT),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        atexit.register(self.close)
        self._rpc({"cmd": "ping"})
        if monster_vocab is not None or move_vocab is not None:
            self.set_vocab(monster_vocab, move_vocab)

    def _rpc(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self._proc.poll() is not None or not self._proc.stdin or not self._proc.stdout:
            raise RuntimeError("translate.mjs worker is closed")
        self._proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            raise RuntimeError("EOF from translate.mjs worker")
        resp = json.loads(line)
        if not resp.get("ok"):
            raise RuntimeError(f"translate.mjs error: {resp.get('error')}")
        return resp

    def set_vocab(
        self,
        monster_vocab: dict[str, int] | None,
        move_vocab: dict[str, int] | None,
    ) -> None:
        self._rpc({
            "cmd": "set_vocab",
            "monster_vocab": monster_vocab,
            "move_vocab": move_vocab,
        })

    def encode_battle(
        self,
        battle: dict[str, Any],
        side: str = "player",
        obs_mode: str = "live",
    ) -> dict[str, Any]:
        return self._rpc({
            "cmd": "encode_battle",
            "battle": battle,
            "side": side,
            "obs_mode": obs_mode,
        })

    def encode_live(
        self,
        battle: dict[str, Any],
        side: str = "player",
        obs_mode: str = "live",
    ) -> dict[str, Any]:
        return self._rpc({
            "cmd": "encode_live",
            "battle": battle,
            "side": side,
            "obs_mode": obs_mode,
        })

    def close(self) -> None:
        if getattr(self, "_proc", None) is not None and self._proc.poll() is None:
            try:
                if self._proc.stdin:
                    self._proc.stdin.close()
                self._proc.terminate()
                self._proc.wait(timeout=2)
            except Exception:
                pass

    def __enter__(self) -> "CaptureTranslator":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


def load_pt_policy(
    ckpt_path: str | Path,
    device: str = "cpu",
) -> tuple[SeerEntityTransformer, dict[str, Any]]:
    from model import load_checkpoint

    return load_checkpoint(Path(ckpt_path), torch.device(device))


class LiveAdvisorEngine:
    """Reusable stateful engine: live battle snapshot -> Top-K recommendations + win prob."""

    def __init__(
        self,
        ckpt_path: str | Path,
        side: str = "player",
        obs_mode: str = "live",
        device: str = "cpu",
    ):
        self.ckpt_path = Path(ckpt_path)
        self.side = side
        self.obs_mode = obs_mode
        self.device = torch.device(device)
        self.model, self.meta = load_pt_policy(self.ckpt_path, device=device)
        self.cfg = self.model.config
        self.translator = CaptureTranslator(
            monster_vocab=self.meta.get("monster_vocab"),
            move_vocab=self.meta.get("move_vocab"),
        )

    @torch.no_grad()
    def advise_snapshot(self, battle: dict[str, Any], top_k: int = 4) -> dict[str, Any]:
        t_res = self.translator.encode_live(battle, side=self.side, obs_mode=self.obs_mode)
        out: dict[str, Any] = {
            "battle_id": t_res["battle_id"],
            "round": t_res["round"],
            "trigger": t_res["trigger"],
            "phase": t_res["phase"],
            "result": t_res.get("result"),
            "ui": t_res["ui"],
            "win_prob": None,
            "recommendations": [],
        }
        obs = t_res.get("obs")
        if obs is not None and t_res["phase"] in ("battle", "switch"):
            batch = adapt_obs_batch(
                [obs],
                global_dim=self.cfg["global_dim"],
                fighter_dim=self.cfg["fighter_dim"],
                action_dim=self.cfg["action_dim"],
                history_len=self.cfg.get("history_len") if self.cfg.get("use_history") else None,
                history_dim=self.cfg.get("history_dim") if self.cfg.get("use_history") else None,
            )
            tensors = self.model.obs_to_tensors(batch, self.device)
            logits, values = self.model(*tensors)
            probs = torch.softmax(logits[0], dim=-1).cpu().numpy()
            val = float(values[0].cpu().item())
            out["win_prob"] = float(np.clip((val + 1.0) / 2.0, 0.0, 1.0))

            labels = t_res["labels"]
            action_meta = t_res.get("action_meta") or []
            mask = batch.mask[0]
            ranked = [int(a) for a in np.argsort(-probs) if mask[a]]
            recs = []
            for a in ranked[:top_k]:
                kind = "skill" if a < 5 else ("item" if a in (5, 6) else "switch")
                meta = action_meta[a] if a < len(action_meta) else {}
                recs.append({
                    "action": a,
                    "kind": kind,
                    "label": labels[a] if a < len(labels) else f"ACT_{a}",
                    "prob": float(probs[a]),
                    "meta": meta,
                })
            out["recommendations"] = recs
        return out

    def close(self) -> None:
        self.translator.close()

    def __enter__(self) -> "LiveAdvisorEngine":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


@torch.no_grad()
def evaluate_battle_with_checkpoint(
    battle_path: str | Path,
    ckpt_path: str | Path,
    side: str = "player",
    obs_mode: str = "live",
    out_npz: str | Path | None = None,
) -> dict[str, Any]:
    battle = json.loads(Path(battle_path).read_text(encoding="utf-8"))
    model, meta = load_pt_policy(ckpt_path, device="cpu")
    cfg = model.config

    with CaptureTranslator(
        monster_vocab=meta.get("monster_vocab"),
        move_vocab=meta.get("move_vocab"),
    ) as tr:
        res = tr.encode_battle(battle, side=side, obs_mode=obs_mode)

    steps = res["steps"]
    batch = adapt_obs_batch(
        [s["obs"] for s in steps],
        global_dim=cfg["global_dim"],
        fighter_dim=cfg["fighter_dim"],
        action_dim=cfg["action_dim"],
        history_len=cfg.get("history_len") if cfg.get("use_history") else None,
        history_dim=cfg.get("history_dim") if cfg.get("use_history") else None,
    )
    tensors = model.obs_to_tensors(batch, torch.device("cpu"))
    logits, values = model(*tensors)
    probs = torch.softmax(logits, dim=-1).cpu().numpy()
    win_probs = np.clip((values.cpu().numpy() + 1.0) / 2.0, 0.0, 1.0)

    mv_vocab = meta.get("monster_vocab") or {}
    p_pets = battle.get("players", {}).get("player", {}).get("pets", [])
    e_pets = battle.get("players", {}).get("enemy", {}).get("pets", [])
    in_vocab = {
        "player": {p["pet_id"]: (str(p["pet_id"]) in mv_vocab or p["pet_id"] in mv_vocab) for p in p_pets},
        "enemy": {p["pet_id"]: (str(p["pet_id"]) in mv_vocab or p["pet_id"] in mv_vocab) for p in e_pets},
    }

    records = []
    top1_match = 0
    top3_match = 0
    decided = 0
    for i, s in enumerate(steps):
        p = probs[i]
        mask = batch.mask[i]
        ranked = [int(a) for a in np.argsort(-p) if mask[a]]
        taken = s.get("taken_action")
        if taken is not None and 0 <= taken < len(mask) and mask[taken]:
            decided += 1
            if ranked and ranked[0] == taken:
                top1_match += 1
            if taken in ranked[:3]:
                top3_match += 1
        records.append({
            "round": s["round"],
            "phase": s["phase"],
            "win_prob": float(win_probs[i]),
            "taken_action": taken,
            "taken_label": s.get("taken_label"),
            "top3": [{"action": a, "label": s["labels"][a], "prob": float(p[a])} for a in ranked[:3]],
            "revealed_count": sum(1 for x in s["revealed_slots"] if x),
        })

    if out_npz:
        taken_arr = np.asarray([-1 if s.get("taken_action") is None else s["taken_action"] for s in steps], dtype=np.int64)
        winner = (battle.get("result") or {}).get("winner")
        win_label = 1.0 if winner == side else (-1.0 if winner in ("player", "enemy") else 0.0)
        np.savez_compressed(
            str(out_npz),
            global_feat=batch.global_feat,
            fighters=batch.fighters,
            fighter_ids=batch.fighter_ids,
            actions=batch.actions,
            move_ids=batch.move_ids,
            mask=batch.mask,
            taken_action=taken_arr,
            win_label=np.full((len(steps),), win_label, dtype=np.float32),
        )

    return {
        "battle_id": res["battle_id"],
        "team_size": res["team_size"],
        "obs_mode": obs_mode,
        "checkpoint": str(ckpt_path),
        "model_dims": (cfg["global_dim"], cfg["fighter_dim"], cfg["action_dim"]),
        "num_steps": len(steps),
        "decided_steps": decided,
        "top1_match": top1_match,
        "top3_match": top3_match,
        "in_vocab": in_vocab,
        "steps": records,
    }


def main() -> None:
    p = argparse.ArgumentParser(description="Translate captured battle JSON to RL observations and score actions")
    p.add_argument("--battle", required=True, help="Path to battle_*.json from seer-fight-record")
    v4_default = REPO_ROOT / "rl" / "checkpoints_37p_6v6_v4_h6" / "upd0950_6v6.pt"
    v3_default = REPO_ROOT / "rl" / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
    default_ckpt = v4_default if v4_default.exists() else v3_default
    p.add_argument("--ckpt", default=str(default_ckpt))
    p.add_argument("--side", default="player", choices=["player", "enemy"])
    p.add_argument("--obs-mode", default="live", choices=["live", "full"])
    p.add_argument("--out-npz", default="")
    p.add_argument("--show-turns", type=int, default=12)
    args = p.parse_args()

    report = evaluate_battle_with_checkpoint(
        args.battle,
        args.ckpt,
        side=args.side,
        obs_mode=args.obs_mode,
        out_npz=args.out_npz or None,
    )
    print(f"Model dims: {report['model_dims']} | obs_mode={report['obs_mode']} | steps={report['num_steps']}")
    print(f"In-vocab player: {report['in_vocab']['player']}")
    print(f"In-vocab enemy : {report['in_vocab']['enemy']}")
    if report["decided_steps"]:
        d = report["decided_steps"]
        print(f"Agreement with player: Top-1={report['top1_match']}/{d} ({report['top1_match']/d:.1%}), Top-3={report['top3_match']}/{d} ({report['top3_match']/d:.1%})")
    for r in report["steps"][:args.show_turns]:
        top_str = " | ".join(f"{x['label']} {x['prob']*100:.1f}%" for x in r["top3"])
        print(f"R{r['round']:2d} [{r['phase']:6s} rev={r['revealed_count']}] V={r['win_prob']*100:4.1f}% | actual={r['taken_label']} | AI: {top_str}")


if __name__ == "__main__":
    main()
