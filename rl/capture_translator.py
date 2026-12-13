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
import math
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
import torch

from env import ObsBatch
from model import SeerEntityTransformer
from search_engine import SearchConfig, evaluate_obs_with_model, run_single_search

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

    def simulate_1ply(
        self,
        candidate_actions: list[int],
        *,
        seeds_per_pair: int = 2,
        battle: dict[str, Any] | None = None,
        side: str = "player",
        obs_mode: str = "live",
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "cmd": "simulate_1ply",
            "candidate_actions": [int(a) for a in candidate_actions],
            "seeds_per_pair": int(seeds_per_pair),
            "side": side,
            "obs_mode": obs_mode,
        }
        if battle is not None:
            payload["battle"] = battle
        return self._rpc(payload)

    def search_start(
        self,
        *,
        options: dict[str, Any] | None = None,
        battle: dict[str, Any] | None = None,
        side: str = "player",
        obs_mode: str = "live",
        root_probs_self: list[float] | None = None,
        root_val: float | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "cmd": "search_start",
            "options": options or {},
            "side": side,
            "obs_mode": obs_mode,
        }
        if battle is not None:
            payload["battle"] = battle
        if root_probs_self is not None:
            payload["root_probs_self"] = root_probs_self
        if root_val is not None:
            payload["root_val"] = float(root_val)
        return self._rpc(payload)

    def search_step(
        self,
        session_id: int,
        probs: list[list[float]],
        values: list[float],
    ) -> dict[str, Any]:
        return self._rpc({
            "cmd": "search_step",
            "session_id": int(session_id),
            "probs": probs,
            "values": values,
        })

    def search_cancel(self, session_id: int | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"cmd": "search_cancel"}
        if session_id is not None:
            payload["session_id"] = int(session_id)
        return self._rpc(payload)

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


def _normalize_rule_mode(mode: Any) -> str:
    m = str(mode or "sports").strip().lower()
    return "wild" if m == "wild" else "sports"


class LiveAdvisorEngine:
    """Reusable stateful engine: live battle snapshot -> Top-K recommendations + win prob.

    Supports hot-swapping between dedicated ``sports`` and ``wild`` checkpoints while
    sharing a single persistent ``translate.mjs`` worker.
    """

    def __init__(
        self,
        ckpt_path: str | Path,
        side: str = "player",
        obs_mode: str = "live",
        device: str = "cpu",
        oov_rerank: bool = True,
        oov_seeds_per_pair: int = 2,
        wild_ckpt_path: str | Path | None = None,
        rule_mode: str = "sports",
        search_config: SearchConfig | None = None,
        search_mode: str | None = None,
    ):
        self.side = side
        self.obs_mode = obs_mode
        self.device = torch.device(device)
        self.oov_rerank = bool(oov_rerank)
        self.oov_seeds_per_pair = max(1, int(oov_seeds_per_pair))
        self._lock = threading.RLock()
        if search_config is not None:
            self.search_config: SearchConfig = search_config
        elif search_mode is not None:
            self.search_config = SearchConfig.from_preset(search_mode)
        else:
            self.search_config = SearchConfig(mode="off")

        sports_path = Path(ckpt_path)
        sports_model, sports_meta = load_pt_policy(sports_path, device=device)
        self._models: dict[str, tuple[SeerEntityTransformer, dict[str, Any], dict[str, Any], Path]] = {
            "sports": (sports_model, sports_meta, sports_model.config, sports_path),
        }
        if wild_ckpt_path:
            w_path = Path(wild_ckpt_path)
            if w_path.exists():
                if w_path.resolve() == sports_path.resolve():
                    self._models["wild"] = self._models["sports"]
                else:
                    w_model, w_meta = load_pt_policy(w_path, device=device)
                    self._models["wild"] = (w_model, w_meta, w_model.config, w_path)

        self.active_rule_mode: str = "sports"
        self.model, self.meta, self.cfg, self.ckpt_path = self._models["sports"]
        self.translator = CaptureTranslator(
            monster_vocab=self.meta.get("monster_vocab"),
            move_vocab=self.meta.get("move_vocab"),
        )
        self.set_rule_mode(rule_mode)

    @property
    def has_wild_model(self) -> bool:
        return "wild" in self._models

    def set_search_config(self, cfg: SearchConfig | str) -> SearchConfig:
        """Hot-update inference search preset/config at runtime (thread-safe)."""
        new_cfg = SearchConfig.from_preset(cfg) if isinstance(cfg, str) else cfg
        with self._lock:
            self.search_config = new_cfg
        return new_cfg

    def set_rule_mode(self, rule_mode: Any) -> str:
        """Switch active policy checkpoint between 'sports' and 'wild' (zero respawn)."""
        with self._lock:
            target = _normalize_rule_mode(rule_mode)
            if target not in self._models:
                target = "sports"
            if target == self.active_rule_mode:
                return self.active_rule_mode
            prev_meta = self.meta
            model, meta, cfg, path = self._models[target]
            self.model = model
            self.meta = meta
            self.cfg = cfg
            self.ckpt_path = path
            self.active_rule_mode = target
            if (
                meta.get("monster_vocab") != prev_meta.get("monster_vocab")
                or meta.get("move_vocab") != prev_meta.get("move_vocab")
            ):
                self.translator.set_vocab(
                    meta.get("monster_vocab"),
                    meta.get("move_vocab"),
                )
            return self.active_rule_mode

    def model_summary(self) -> dict[str, Any]:
        models_info = {
            mode: {
                "ckpt": str(path),
                "update": meta.get("update"),
                "total_steps": meta.get("total_steps"),
                "team_size": meta.get("team_size"),
            }
            for mode, (_, meta, _, path) in self._models.items()
        }
        return {
            "rule_mode": self.active_rule_mode,
            "ckpt": str(self.ckpt_path),
            "update": self.meta.get("update"),
            "total_steps": self.meta.get("total_steps"),
            "team_size": self.meta.get("team_size"),
            "dual_model": self.has_wild_model,
            "models": models_info,
        }

    def _select_oov_candidates(
        self,
        ranked: list[int],
        phase: str,
        action_meta: list[dict[str, Any]],
        max_cands: int = 6,
    ) -> list[int]:
        if phase == "switch":
            return ranked[:max_cands]
        cands: list[int] = list(ranked[:4])
        # Ensure we also probe at least one switch and one skill/item if omitted from neural Top-4
        if not any(a >= 7 for a in cands):
            sw = next((a for a in ranked if a >= 7), None)
            if sw is not None:
                cands.append(sw)
        if not any(a < 5 for a in cands):
            sk = next((a for a in ranked if a < 5), None)
            if sk is not None:
                cands.append(sk)
        # If any skill is at 0/1 PP, ensure PP potion (action 6) is probed when legal
        low_pp = any(
            m.get("kind") == "skill" and int(m.get("skill_id") or 0) > 0 and int(m.get("pp") or 0) <= 1
            for m in action_meta[:5]
        )
        if low_pp and 6 in ranked and 6 not in cands:
            cands.append(6)
        for a in ranked:
            if len(cands) >= max_cands:
                break
            if a not in cands:
                cands.append(a)
        return cands[:max_cands]

    @torch.no_grad()
    def _apply_oov_1ply_rerank(
        self,
        t_res: dict[str, Any],
        probs: np.ndarray,
        ranked: list[int],
        base_win_prob: float,
        top_k: int,
    ) -> tuple[list[dict[str, Any]], float, dict[str, Any]] | None:
        t0 = time.perf_counter()
        phase = t_res["phase"]
        labels = t_res["labels"]
        action_meta = t_res.get("action_meta") or []
        ui = t_res.get("ui") or {}
        cands = self._select_oov_candidates(ranked, phase, action_meta, max_cands=6)
        if len(cands) <= 1:
            return None

        sim_res = self.translator.simulate_1ply(
            cands,
            seeds_per_pair=self.oov_seeds_per_pair,
            side=self.side,
            obs_mode=self.obs_mode,
        )
        rollouts = sim_res.get("rollouts") or []
        if not rollouts:
            return None

        # Evaluate all non-terminal next-turn observations in ONE batched neural forward pass
        obs_indices: list[int] = []
        obs_list: list[dict[str, Any]] = []
        for idx, r in enumerate(rollouts):
            if (not r.get("terminal")) and r.get("obs") is not None:
                obs_indices.append(idx)
                obs_list.append(r["obs"])

        v_by_idx: dict[int, float] = {}
        if obs_list:
            next_batch = adapt_obs_batch(
                obs_list,
                global_dim=self.cfg["global_dim"],
                fighter_dim=self.cfg["fighter_dim"],
                action_dim=self.cfg["action_dim"],
                history_len=self.cfg.get("history_len") if self.cfg.get("use_history") else None,
                history_dim=self.cfg.get("history_dim") if self.cfg.get("use_history") else None,
            )
            next_tensors = self.model.obs_to_tensors(next_batch, self.device)
            _, next_vals = self.model(*next_tensors)
            v_np = next_vals.cpu().numpy()
            for j, r_idx in enumerate(obs_indices):
                v_by_idx[r_idx] = float(v_np[j])

        # Group simulated outcomes by (my_action, opp_action) -> average over RNG seeds
        pair_vals: dict[int, dict[int, list[float]]] = {}
        for idx, r in enumerate(rollouts):
            a = int(r["action"])
            opp_a = int(r["opp_action"])
            if r.get("terminal"):
                w = r.get("winner")
                v = 1.0 if w == "self" else (-1.0 if w == "enemy" else 0.0)
            else:
                v = v_by_idx.get(idx, 2.0 * base_win_prob - 1.0)
                if r.get("self_ko"):
                    v -= 0.18
                if r.get("foe_ko"):
                    v += 0.18
                if r.get("self_zero_pp"):
                    v -= 0.12
                v += 0.06 * (float(r.get("self_hp_frac", 0.5)) - float(r.get("foe_hp_frac", 0.5)))
                v = float(np.clip(v, -1.0, 1.0))
            q = (v + 1.0) * 0.5
            pair_vals.setdefault(a, {}).setdefault(opp_a, []).append(q)

        q_eval: dict[int, float] = {}
        for a in cands:
            by_opp = pair_vals.get(a)
            if not by_opp:
                continue
            opp_means = [float(np.mean(vs)) for vs in by_opp.values()]
            # Soft-minimax: heavily weight opponent's strongest counter-response (70% worst + 30% mean)
            q_eval[a] = 0.70 * min(opp_means) + 0.30 * float(np.mean(opp_means))

        if not q_eval:
            return None

        # Combine 1-ply simulator Q-value with neural policy prior
        eval_actions = [a for a in cands if a in q_eval]
        scores = np.array(
            [(q_eval[a] / 0.06) + 0.25 * math.log(max(float(probs[a]), 1e-4)) for a in eval_actions],
            dtype=np.float64,
        )
        scores -= scores.max()
        w_probs = np.exp(scores)
        w_probs /= max(1e-12, float(w_probs.sum()))

        order = np.argsort(-w_probs)
        recs: list[dict[str, Any]] = []
        for oi in order[:top_k]:
            a = eval_actions[int(oi)]
            kind = "skill" if a < 5 else ("item" if a in (5, 6) else "switch")
            meta = action_meta[a] if a < len(action_meta) else {}
            recs.append({
                "action": a,
                "kind": kind,
                "label": labels[a] if a < len(labels) else f"ACT_{a}",
                "prob": float(w_probs[int(oi)]),
                "raw_prob": float(probs[a]),
                "sim_q": round(q_eval[a], 4),
                "meta": meta,
            })

        best_q = max(q_eval.values())
        blended_wp = float(np.clip(0.50 * base_win_prob + 0.50 * best_q, 0.0, 1.0))
        targets = []
        if not ui.get("enemy_in_vocab", True) and ui.get("enemy_sim_ready"):
            targets.append((ui.get("enemy_active") or {}).get("name") or "敌方OOV")
        if not ui.get("self_in_vocab", True) and ui.get("self_sim_ready"):
            targets.append((ui.get("self_active") or {}).get("name") or "我方OOV")

        raw_a = ranked[0]
        rerank_info = {
            "applied": True,
            "targets": targets,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
            "num_rollouts": len(rollouts),
            "raw_top1": {
                "action": raw_a,
                "label": labels[raw_a] if raw_a < len(labels) else f"ACT_{raw_a}",
                "prob": round(float(probs[raw_a]), 4),
            },
            "reranked_top1": {
                "action": recs[0]["action"],
                "label": recs[0]["label"],
                "prob": round(float(recs[0]["prob"]), 4),
                "sim_q": recs[0].get("sim_q"),
            },
            "changed_top1": bool(recs[0]["action"] != raw_a),
            "sim_q": {str(a): round(q_eval[a], 4) for a in eval_actions},
        }
        return recs, blended_wp, rerank_info

    @torch.no_grad()
    def _apply_online_search(
        self,
        t_res: dict[str, Any],
        probs: np.ndarray,
        val: float,
        ranked: list[int],
        top_k: int,
        *,
        search_cfg: SearchConfig,
        bp_opp_pool: list[int] | None = None,
    ) -> tuple[list[dict[str, Any]], float, dict[str, Any]] | None:
        if len(ranked) <= 1:
            return None
        ui = t_res.get("ui") or {}
        self_ready = bool(ui.get("self_sim_ready", True))
        enemy_ready = bool(ui.get("enemy_sim_ready", True))
        # Trust gating: down-weight simulator search smoothly if active pets are not sim-ready
        if self_ready and enemy_ready:
            sim_trust = 1.0
        elif self_ready or enemy_ready:
            sim_trust = 0.45
        else:
            return None

        js_opts = search_cfg.to_js_options(sim_trust=sim_trust, bp_opp_pool=bp_opp_pool)
        res = run_single_search(
            start_fn=lambda: self.translator.search_start(
                options=js_opts,
                side=self.side,
                obs_mode=self.obs_mode,
                root_probs_self=[float(x) for x in probs],
                root_val=float(val),
            ),
            step_fn=lambda sid, p, v: self.translator.search_step(sid, p, v),
            eval_fn=lambda obs_l: evaluate_obs_with_model(self.model, obs_l, self.device),
            cancel_fn=lambda sid: self.translator.search_cancel(sid),
            time_budget_ms=search_cfg.time_budget_ms,
        )
        if not res.get("applied"):
            return None

        search_probs = np.asarray(res.get("probs") or probs, dtype=np.float64)
        labels = t_res["labels"]
        action_meta = t_res.get("action_meta") or []
        q_vals = res.get("q_values") or {}
        cand_a = [int(a) for a in (res.get("cand_a") or ranked)]
        order = sorted(cand_a, key=lambda a: float(search_probs[a]), reverse=True)
        recs: list[dict[str, Any]] = []
        for a in order[:top_k]:
            kind = "skill" if a < 5 else ("item" if a in (5, 6) else "switch")
            meta = action_meta[a] if a < len(action_meta) else {}
            recs.append({
                "action": a,
                "kind": kind,
                "label": labels[a] if a < len(labels) else f"ACT_{a}",
                "prob": float(search_probs[a]),
                "raw_prob": float(probs[a]),
                "sim_q": q_vals.get(str(a)),
                "meta": meta,
            })

        blended_wp = float(res.get("win_prob", np.clip((val + 1.0) * 0.5, 0.0, 1.0)))
        search_info = {
            "applied": True,
            "mode": search_cfg.mode,
            "changed_top1": bool(res.get("changed_top1", False)),
            "raw_top1": int(res.get("raw_top1", ranked[0])),
            "chosen_action": int(res.get("action", recs[0]["action"])),
            "raw_win_prob": res.get("raw_win_prob"),
            "search_win_prob": res.get("search_win_prob"),
            "principal_variation": res.get("principal_variation") or [],
            "q_values": q_vals,
            "stats": res.get("stats") or {},
        }
        return recs, blended_wp, search_info

    @torch.no_grad()
    def advise_fast(
        self,
        battle: dict[str, Any],
        top_k: int = 4,
        rule_mode: str | None = None,
        allow_oov_rerank: bool = True,
    ) -> tuple[dict[str, Any], dict[str, Any] | None]:
        """Stage-1 instant (~7ms) neural inference.

        Returns `(advice_dict, search_ctx)`. When `search_ctx` is non-None, the caller may
        immediately invoke `refine_with_search(search_ctx, ...)` to upgrade `advice_dict`
        with online tree search without re-encoding the snapshot or rerunning root NN.
        """
        with self._lock:
            req_mode = rule_mode if rule_mode is not None else battle.get("rule_mode")
            if req_mode is not None and str(req_mode).strip():
                self.set_rule_mode(req_mode)
            t_res = self.translator.encode_live(battle, side=self.side, obs_mode=self.obs_mode)
            out: dict[str, Any] = {
                "battle_id": t_res["battle_id"],
                "round": t_res["round"],
                "trigger": t_res["trigger"],
                "phase": t_res["phase"],
                "req_switch_pet": t_res.get("req_switch_pet"),
                "result": t_res.get("result"),
                "rule_mode": self.active_rule_mode,
                "ui": t_res["ui"],
                "win_prob": None,
                "recommendations": [],
                "oov_rerank": {"applied": False},
                "search": {"applied": False},
            }
            obs = t_res.get("obs")
            if obs is None or t_res["phase"] not in ("battle", "switch"):
                return out, None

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
            base_wp = float(np.clip((val + 1.0) / 2.0, 0.0, 1.0))
            out["win_prob"] = base_wp

            labels = t_res["labels"]
            action_meta = t_res.get("action_meta") or []
            mask = batch.mask[0]
            ranked = [int(a) for a in np.argsort(-probs) if mask[a]]

            if allow_oov_rerank:
                ui = t_res.get("ui") or {}
                enemy_oov_ready = (not ui.get("enemy_in_vocab", True)) and bool(ui.get("enemy_sim_ready", False))
                self_oov_ready = (not ui.get("self_in_vocab", True)) and bool(ui.get("self_sim_ready", False))
                if self.oov_rerank and (enemy_oov_ready or self_oov_ready) and len(ranked) > 1:
                    try:
                        rr = self._apply_oov_1ply_rerank(t_res, probs, ranked, base_wp, top_k=top_k)
                        if rr is not None:
                            out["recommendations"], out["win_prob"], out["oov_rerank"] = rr
                            return out, None
                    except Exception as exc:
                        out["oov_rerank"] = {"applied": False, "error": str(exc)}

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
            search_ctx = {
                "base_out": out,
                "t_res": t_res,
                "probs": probs,
                "val": val,
                "base_wp": base_wp,
                "ranked": ranked,
                "top_k": top_k,
            }
            return out, search_ctx

    @torch.no_grad()
    def refine_with_search(
        self,
        search_ctx: dict[str, Any],
        *,
        search_config: SearchConfig | None = None,
        bp_opp_pool: list[int] | None = None,
    ) -> dict[str, Any]:
        """Stage-2 online tree search refinement using an already-encoded `search_ctx`."""
        with self._lock:
            base_out = dict(search_ctx["base_out"])
            t_res = search_ctx["t_res"]
            probs = search_ctx["probs"]
            val = float(search_ctx["val"])
            base_wp = float(search_ctx["base_wp"])
            ranked = list(search_ctx["ranked"])
            top_k = int(search_ctx["top_k"])
            eff_search = search_config if search_config is not None else self.search_config

            if eff_search.enabled and len(ranked) > 1:
                try:
                    sr = self._apply_online_search(
                        t_res, probs, val, ranked, top_k=top_k,
                        search_cfg=eff_search, bp_opp_pool=bp_opp_pool,
                    )
                    if sr is not None:
                        base_out["recommendations"], base_out["win_prob"], base_out["search"] = sr
                        return base_out
                except Exception as exc:
                    base_out["search"] = {"applied": False, "error": str(exc)}

            # Fallback to OOV 1-ply rerank if search was disabled or skipped
            ui = t_res.get("ui") or {}
            enemy_oov_ready = (not ui.get("enemy_in_vocab", True)) and bool(ui.get("enemy_sim_ready", False))
            self_oov_ready = (not ui.get("self_in_vocab", True)) and bool(ui.get("self_sim_ready", False))
            if self.oov_rerank and (enemy_oov_ready or self_oov_ready) and len(ranked) > 1:
                try:
                    rr = self._apply_oov_1ply_rerank(t_res, probs, ranked, base_wp, top_k=top_k)
                    if rr is not None:
                        base_out["recommendations"], base_out["win_prob"], base_out["oov_rerank"] = rr
                except Exception as exc:
                    base_out["oov_rerank"] = {"applied": False, "error": str(exc)}
            return base_out

    @torch.no_grad()
    def advise_snapshot(
        self,
        battle: dict[str, Any],
        top_k: int = 4,
        rule_mode: str | None = None,
        search_config: SearchConfig | None = None,
        bp_opp_pool: list[int] | None = None,
    ) -> dict[str, Any]:
        """Synchronous one-call advisor (ideal for offline packet senders / batch eval)."""
        with self._lock:
            eff_search = search_config if search_config is not None else self.search_config
            use_search = eff_search.enabled
            out, s_ctx = self.advise_fast(
                battle,
                top_k=top_k,
                rule_mode=rule_mode,
                allow_oov_rerank=(not use_search),
            )
            if use_search and s_ctx is not None:
                return self.refine_with_search(
                    s_ctx,
                    search_config=eff_search,
                    bp_opp_pool=bp_opp_pool,
                )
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
    v6_default = REPO_ROOT / "rl" / "checkpoints_v6_67p" / "sports" / "champion_6v6.pt"
    v5r_default = REPO_ROOT / "rl" / "checkpoints_v5_refresh_300upd" / "champion_6v6.pt"
    v5_default = REPO_ROOT / "rl" / "checkpoints_45p_6v6_v5_dualpool" / "champion_6v6.pt"
    v4_default = REPO_ROOT / "rl" / "checkpoints_37p_6v6_v4_h6" / "upd0950_6v6.pt"
    v3_default = REPO_ROOT / "rl" / "checkpoints_30p_6v6_v3_live" / "champion_6v6.pt"
    default_ckpt = next((p for p in (v6_default, v5r_default, v5_default, v4_default) if p.exists()), v3_default)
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
