"""MaskablePPO + PFSP League Self-Play trainer for Seer Fight Lab (1v1 through 6v6)."""
from __future__ import annotations

import argparse
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

from bp_engine import conflicts_with_selected
from env import ObsBatch, SeerVecEnv
from model import SeerEntityTransformer, export_onnx, load_checkpoint, load_state_dict_compat, save_checkpoint


class LeaguePool:
    """Prioritized Fictitious Self-Play (PFSP) pool of frozen historical policy snapshots."""

    def __init__(self, max_size: int = 16):
        self.max_size = max_size
        self.snapshots: list[dict] = []
        self.win_rates: list[float] = []

    def add(self, state_dict: dict) -> None:
        cpu_copy = {k: v.detach().cpu().clone() for k, v in state_dict.items()}
        self.snapshots.append(cpu_copy)
        self.win_rates.append(0.5)
        if len(self.snapshots) > self.max_size:
            self.snapshots.pop(0)
            self.win_rates.pop(0)

    def sample_index(self) -> int:
        weights = np.array([(1.0 - wr) ** 2 + 0.05 for wr in self.win_rates], dtype=np.float64)
        weights /= weights.sum()
        return int(np.random.choice(len(self.snapshots), p=weights))

    def update_wr(self, idx: int, wins: int, losses: int, draws: int) -> None:
        total = wins + losses + draws
        if total <= 0 or idx >= len(self.win_rates):
            return
        score = (wins + 0.5 * draws) / total
        self.win_rates[idx] = 0.7 * self.win_rates[idx] + 0.3 * score


def _sample_legal_team(rng: np.random.Generator, roster: list[dict], team_size: int, rule_mode: str = "sports") -> list[int]:
    max_l2 = 2 if rule_mode == "sports" else 99
    max_l3 = 3 if rule_mode == "sports" else 99
    pool = list(range(len(roster)))
    out: list[int] = []
    c2 = c3 = 0
    for _ in range(team_size):
        no_conflict = [i for i in pool if not conflicts_with_selected(i, out, roster)]
        elig = [
            i for i in no_conflict
            if not (roster[i].get("limit") == "限2" and c2 >= max_l2)
            and not (roster[i].get("limit") == "限3" and c3 >= max_l3)
        ]
        src = elig if elig else (no_conflict if no_conflict else pool)
        if not src:
            pick = int(rng.integers(0, len(roster)))
        else:
            pick = int(src[int(rng.integers(0, len(src)))])
            pool.remove(pick)
        if roster[pick].get("limit") == "限2":
            c2 += 1
        elif roster[pick].get("limit") == "限3":
            c3 += 1
        out.append(pick)
    return out


def _make_eval_specs(roster: list[dict], team_size: int, episodes: int, rule_mode: str = "sports", seed: int = 2026) -> tuple[list | None, list | None]:
    n_roster = len(roster)
    if team_size <= 1:
        pairs = [[i % n_roster, (i // n_roster) % n_roster] for i in range(episodes)]
        return pairs, None
    rng = np.random.default_rng(seed)
    teams = [[_sample_legal_team(rng, roster, team_size, rule_mode), _sample_legal_team(rng, roster, team_size, rule_mode)] for _ in range(episodes)]
    return None, teams


@torch.no_grad()
def evaluate_vs_bot(
    model: SeerEntityTransformer,
    env: SeerVecEnv,
    device: torch.device,
    bot_name: str,
    episodes: int = 64,
) -> dict[str, float]:
    model.eval()
    pairs, teams = _make_eval_specs(env.roster, env.team_size, episodes, rule_mode=env.rule_mode)
    max_steps = 12 if env.team_size <= 1 else env.team_size * 24 + 20
    wins = losses = draws = 0
    idx = 0
    while idx < episodes:
        active = min(env.num_envs, episodes - idx)
        seeds = [10000 + idx + k for k in range(env.num_envs)]
        if teams is not None:
            batch_teams = teams[idx : idx + active]
            while len(batch_teams) < env.num_envs:
                batch_teams.append(batch_teams[0])
            obs0, _ = env.reset(teams=batch_teams, seeds=seeds)
        else:
            assert pairs is not None
            batch_pairs = pairs[idx : idx + active]
            while len(batch_pairs) < env.num_envs:
                batch_pairs.append([0, 0])
            obs0, _ = env.reset(pairs=batch_pairs, seeds=seeds)

        done_mask = np.zeros(active, dtype=bool)
        for _ in range(max_steps):
            if done_mask.all():
                break
            act0, _, _, _ = model.act(obs0, device, deterministic=True, use_amp=(device.type == "cuda"), return_probs=False)
            obs0, _, _, _, dones, outcomes = env.step(
                act0.cpu().numpy(), bot1=bot_name, shaping=0.0, auto_reset=False
            )
            for k in range(active):
                if not done_mask[k] and dones[k]:
                    done_mask[k] = True
                    if outcomes[k] == "A":
                        wins += 1
                    elif outcomes[k] == "B":
                        losses += 1
                    else:
                        draws += 1
        # Any battle hitting max_steps counts as draw
        for k in range(active):
            if not done_mask[k]:
                draws += 1
        idx += active
    total = max(1, wins + losses + draws)
    model.train()
    return {
        "win_rate": wins / total,
        "loss_rate": losses / total,
        "draw_rate": draws / total,
        "score": (wins + 0.5 * draws) / total,
        "games": total,
    }


def concat_obs(obs_list: list[ObsBatch]) -> ObsBatch:
    return ObsBatch(
        global_feat=np.concatenate([o.global_feat for o in obs_list], axis=0),
        fighters=np.concatenate([o.fighters for o in obs_list], axis=0),
        fighter_ids=np.concatenate([o.fighter_ids for o in obs_list], axis=0),
        actions=np.concatenate([o.actions for o in obs_list], axis=0),
        move_ids=np.concatenate([o.move_ids for o in obs_list], axis=0),
        mask=np.concatenate([o.mask for o in obs_list], axis=0),
        need_action=np.concatenate([o.need_action for o in obs_list], axis=0),
    )


def _pick_curriculum_action(c_obs: ObsBatch, k: int, bname: str) -> int:
    mask_k = c_obs.mask[k]
    legal = np.flatnonzero(mask_k)
    if len(legal) == 0:
        return 5
    is_switch_phase = c_obs.global_feat[k, 11] > 0.5
    if bname == "random":
        if is_switch_phase:
            return int(np.random.choice(legal))
        skills = legal[legal < 5]
        switches = legal[legal >= 7]
        r = np.random.rand()
        if len(skills) > 0 and r < 0.78:
            return int(np.random.choice(skills))
        if len(switches) > 0 and r < 0.90:
            return int(np.random.choice(switches))
        return int(np.random.choice(legal))

    # Fast AlphaDefect-feature heuristic/greedy bot (handles both skills and switches!)
    scores = np.full(mask_k.shape[0], -1e9, dtype=np.float32)
    for a_i in legal:
        f = c_obs.actions[k, a_i]
        if a_i < 5:
            scores[a_i] = f[15] * 2.0 + f[18] * 3.0 + f[29] * 0.6 + f[30] * 0.6 + f[31] * 0.5 + f[25] * 0.3
        elif a_i == 5:
            scores[a_i] = 0.8 if f[16] > 0.5 else -0.5
        elif a_i == 6:
            scores[a_i] = 0.9 if f[15] > 0.5 else -1.0
        else:
            # Switch candidate: offense factor f[13], defense vuln f[14], hp f[7], OHKO f[17], safe f[18]
            base_sw = (f[13] - 0.7 * f[14]) * 4.0 + 0.6 * f[7] + 1.5 * f[17] + 0.5 * f[18]
            scores[a_i] = base_sw if is_switch_phase else (base_sw - 1.6)
    return int(np.argmax(scores))


def _pick_curriculum_actions_batch(c_obs: ObsBatch, curr_bots: list[str]) -> np.ndarray:
    """Vectorized NumPy curriculum opponent policy (random / greedy / heuristic)."""
    n = len(curr_bots)
    if n == 0:
        return np.empty((0,), dtype=np.int64)
    A = c_obs.mask.shape[1]
    out = np.empty((n,), dtype=np.int64)
    # Fast vectorized greedy/heuristic scores for all envs at once
    f = c_obs.actions  # [n, A, 34]
    scores = np.full((n, A), -1e9, dtype=np.float32)
    is_sw = c_obs.global_feat[:, 11] > 0.5  # [n]
    # Skills 0..4
    s_end = min(5, A)
    scores[:, :s_end] = (
        f[:, :s_end, 15] * 2.0
        + f[:, :s_end, 18] * 3.0
        + f[:, :s_end, 29] * 0.6
        + f[:, :s_end, 30] * 0.6
        + f[:, :s_end, 31] * 0.5
        + f[:, :s_end, 25] * 0.3
    )
    if A > 5:
        scores[:, 5] = np.where(f[:, 5, 16] > 0.5, 0.8, -0.5)
    if A > 6:
        scores[:, 6] = np.where(f[:, 6, 15] > 0.5, 0.9, -1.0)
    if A > 7:
        base_sw = (
            (f[:, 7:, 13] - 0.7 * f[:, 7:, 14]) * 4.0
            + 0.6 * f[:, 7:, 7]
            + 1.5 * f[:, 7:, 17]
            + 0.5 * f[:, 7:, 18]
        )
        scores[:, 7:] = np.where(is_sw[:, None], base_sw, base_sw - 1.6)
    scores = np.where(c_obs.mask, scores, -1e9)
    greedy_acts = np.argmax(scores, axis=1)
    has_legal = c_obs.mask.any(axis=1)
    out[:] = np.where(has_legal, greedy_acts, 5)

    for k, bname in enumerate(curr_bots):
        if bname == "random":
            out[k] = _pick_curriculum_action(c_obs, k, "random")
    return out


def train(args: argparse.Namespace) -> None:
    device = torch.device("cuda" if torch.cuda.is_available() and not args.cpu else "cpu")
    use_amp = False
    if device.type == "cuda":
        torch.set_float32_matmul_precision("high")
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
        use_amp = (not args.no_amp) and torch.cuda.is_bf16_supported()
    print(
        f"[seer-rl] device={device}"
        + (f" ({torch.cuda.get_device_name(0)}, amp_bf16={use_amp}, tf32=True)" if device.type == "cuda" else "")
    )

    ckpt_dir = Path(args.save_dir)
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    team_size = args.team_size
    rollout_steps = args.rollout_steps if args.rollout_steps is not None else (64 if team_size > 1 else 32)
    gamma = args.gamma if args.gamma is not None else (0.995 if team_size > 1 else 0.99)
    gae_lambda = args.gae_lambda if args.gae_lambda is not None else (0.97 if team_size > 1 else 0.95)
    shaping_start = args.shaping if args.shaping is not None else (0.6 if team_size > 1 else 0.3)
    shaping_end_frac = max(0.0, min(1.0, args.shaping_end_frac))
    eval_episodes = args.eval_episodes if args.eval_episodes > 0 else (98 if team_size == 1 else 48)

    with (
        SeerVecEnv(
            num_workers=args.workers,
            envs_per_worker=args.envs_per_worker,
            team_size=team_size,
            rule_mode=args.rule_mode,
            build_mode=args.build_mode,
            build_profile=args.build_profile,
            obs_mode=args.obs_mode,
        ) as env,
        SeerVecEnv(
            num_workers=min(8, args.workers),
            envs_per_worker=8,
            team_size=team_size,
            rule_mode=args.rule_mode,
            build_mode=args.build_mode,
            build_profile=args.build_profile,
            obs_mode=args.obs_mode,
        ) as eval_env,
    ):
        print(f"[seer-rl] mode={team_size}v{team_size} | roster={len(env.roster)} pets: {[r['name'] for r in env.roster]}")
        print(
            f"[seer-rl] total_envs={env.num_envs} ({args.workers} workers x {args.envs_per_worker} envs) | "
            f"dims={env.dims} | rollout={rollout_steps} gamma={gamma} gae={gae_lambda} "
            f"pbrs={shaping_start}->0.0@{int(shaping_end_frac*100)}%"
        )

        dims = env.dims
        model = SeerEntityTransformer(
            global_dim=dims["global"],
            fighter_dim=dims["fighter"],
            action_dim=dims["action"],
            monster_vocab_size=env.monster_vocab_size,
            move_vocab_size=env.move_vocab_size,
            d_model=args.d_model,
            nhead=4,
            num_layers=args.layers,
            dim_feedforward=args.d_model * 2,
        ).to(device)
        opp_model = SeerEntityTransformer(**model.config).to(device)
        opp_model.eval()

        n_params = sum(p.numel() for p in model.parameters())
        print(f"[seer-rl] Entity Transformer params: {n_params:,}")

        start_update = 1
        best_score = -1.0
        total_steps = 0
        anchor_model = None
        if args.resume:
            res_model, res_meta = load_checkpoint(args.resume, device)
            adapted = load_state_dict_compat(model, res_model.state_dict(), src_meta=res_meta, dst_meta=env.info)
            if adapted:
                print(f"[seer-rl] Adapted checkpoint tensors: {', '.join(adapted)}", flush=True)
            if args.kl_coef > 0.0:
                anchor_model = SeerEntityTransformer(**model.config).to(device)
                anchor_model.load_state_dict({k: v.detach().clone() for k, v in model.state_dict().items()})
                anchor_model.eval()
                for p_anc in anchor_model.parameters():
                    p_anc.requires_grad_(False)
            if not args.reset_update:
                start_update = int(res_meta.get("update", 0)) + 1
                total_steps = int(res_meta.get("total_steps", 0))
                ev_prev = res_meta.get("eval", {})
                if ev_prev:
                    if args.eval_teacher > 0 and "teacher" in ev_prev:
                        best_score = (
                            0.45 * ev_prev.get("teacher", {}).get("score", 0.0)
                            + 0.35 * ev_prev.get("heuristic", {}).get("score", 0.0)
                            + 0.15 * ev_prev.get("greedy", {}).get("score", 0.0)
                            + 0.05 * ev_prev.get("random", {}).get("score", 0.0)
                        )
                    else:
                        best_score = (
                            0.5 * ev_prev.get("heuristic", {}).get("score", 0.0)
                            + 0.35 * ev_prev.get("greedy", {}).get("score", 0.0)
                            + 0.15 * ev_prev.get("random", {}).get("score", 0.0)
                        )
            print(
                f"[seer-rl] Resumed from {args.resume} at update={start_update - 1} "
                f"(steps={total_steps:,}, prev_best={best_score*100:.1f}%, kl_coef={args.kl_coef})",
                flush=True,
            )

        try:
            optimizer = torch.optim.AdamW(
                model.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4, fused=(device.type == "cuda")
            )
        except TypeError:
            optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, eps=1e-5, weight_decay=1e-4)
        league = LeaguePool(max_size=16)
        league.add(model.state_dict())

        obs0, obs1 = env.reset()
        B = env.num_envs
        epw = args.envs_per_worker
        n_t_pw = max(0, min(epw, args.teacher_per_worker))
        n_td1_pw = max(0, min(epw - n_t_pw, args.teacher_d1_per_worker))
        n_pk_pw = max(0, min(epw - n_t_pw - n_td1_pw, args.peak_script_per_worker))
        use_node_teacher = (n_t_pw + n_td1_pw + n_pk_pw) > 0

        sp_indices: list[int] = []
        pfsp_indices: list[int] = []
        fast_curr_indices: list[int] = []
        fast_curr_bots: list[str] = []
        node_bot1: list[str] = ["random"] * B
        node_bot_mask = np.zeros(B, dtype=np.bool_)

        if use_node_teacher:
            # Stripe teacher / teacher_d1 / peak_script evenly across EVERY worker to eliminate stragglers!
            rem_pw = epw - n_t_pw - n_td1_pw - n_pk_pw
            sp_pw = max(1, int(round(rem_pw * 0.62))) if rem_pw >= 2 else rem_pw
            pfsp_pw = max(0, int(round(rem_pw * 0.30)))
            if sp_pw + pfsp_pw > rem_pw:
                pfsp_pw = max(0, rem_pw - sp_pw)
            for w in range(args.workers):
                base = w * epw
                pos = 0
                for _ in range(sp_pw):
                    sp_indices.append(base + pos)
                    pos += 1
                for _ in range(pfsp_pw):
                    pfsp_indices.append(base + pos)
                    pos += 1
                for _ in range(n_t_pw):
                    idx = base + pos
                    node_bot1[idx] = "teacher"
                    node_bot_mask[idx] = True
                    pos += 1
                for _ in range(n_td1_pw):
                    idx = base + pos
                    node_bot1[idx] = "teacher_d1"
                    node_bot_mask[idx] = True
                    pos += 1
                for _ in range(n_pk_pw):
                    idx = base + pos
                    node_bot1[idx] = "peak_script"
                    node_bot_mask[idx] = True
                    pos += 1
                while pos < epw:
                    idx = base + pos
                    bname = "heuristic" if (w + pos) % 3 == 0 else ("peak_script" if (w + pos) % 3 == 1 else "greedy")
                    if bname == "peak_script":
                        node_bot1[idx] = "peak_script"
                        node_bot_mask[idx] = True
                    else:
                        fast_curr_indices.append(idx)
                        fast_curr_bots.append(bname)
                    pos += 1
            print(
                f"[seer-rl] Striped opponent mix ({B} envs): "
                f"SP={len(sp_indices)} ({len(sp_indices)/B*100:.1f}%), "
                f"PFSP={len(pfsp_indices)} ({len(pfsp_indices)/B*100:.1f}%), "
                f"teacher={n_t_pw*args.workers} ({n_t_pw*args.workers/B*100:.1f}%), "
                f"teacher_d1={n_td1_pw*args.workers} ({n_td1_pw*args.workers/B*100:.1f}%), "
                f"node_other={int(node_bot_mask.sum()) - (n_t_pw+n_td1_pw)*args.workers}, "
                f"fast_curr={len(fast_curr_indices)}",
                flush=True,
            )
        else:
            n_sp_leg = int(B * 0.50)
            n_pfsp_end_leg = int(B * 0.80)
            sp_indices = list(range(0, n_sp_leg))
            pfsp_indices = list(range(n_sp_leg, n_pfsp_end_leg))
            fast_curr_indices = list(range(n_pfsp_end_leg, B))
            fast_curr_bots = [
                "heuristic" if i % 3 == 0 else ("greedy" if i % 3 == 1 else "random")
                for i in range(len(fast_curr_indices))
            ]

        sp_idx_arr = np.asarray(sp_indices, dtype=np.intp)
        pfsp_idx_arr = np.asarray(pfsp_indices, dtype=np.intp)
        fast_curr_idx_arr = np.asarray(fast_curr_indices, dtype=np.intp)
        n_sp = len(sp_indices)
        has_node_bots = bool(node_bot_mask.any())

        t_start = time.perf_counter()
        session_steps = 0

        for update in range(start_update, args.updates + 1):
            progress = (update - 1) / max(1, args.updates)
            frac = 1.0 - progress
            lr_now = args.lr * (0.2 + 0.8 * frac)
            ent_coef = args.ent_coef * (0.3 + 0.7 * frac)
            if shaping_end_frac > 0.0 and progress < shaping_end_frac:
                shaping_now = shaping_start * (1.0 - progress / shaping_end_frac)
            else:
                shaping_now = 0.0
            for pg in optimizer.param_groups:
                pg["lr"] = lr_now

            snap_idx = league.sample_index()
            opp_model.load_state_dict(league.snapshots[snap_idx])
            pfsp_w = pfsp_l = pfsp_d = 0

            T = rollout_steps
            buf_obs: list[ObsBatch] = []
            buf_act_t = torch.empty((T, B + n_sp), dtype=torch.long, device=device)
            buf_logp_t = torch.empty((T, B + n_sp), dtype=torch.float32, device=device)
            buf_val_t = torch.empty((T, B + n_sp), dtype=torch.float32, device=device)
            buf_rew = np.zeros((T, B + n_sp), dtype=np.float32)
            buf_done = np.zeros((T, B + n_sp), dtype=np.float32)
            buf_decided = np.zeros((T, B + n_sp), dtype=np.float32)

            model.eval()
            for t in range(T):
                step_obs = concat_obs([obs0, obs1.select(sp_idx_arr)]) if n_sp > 0 else obs0
                buf_obs.append(step_obs)
                buf_decided[t] = step_obs.need_action.astype(np.float32)

                act_all, logp_all, val_all, _ = model.act(
                    step_obs, device, deterministic=False, use_amp=use_amp, return_probs=False
                )
                buf_act_t[t] = act_all
                buf_logp_t[t] = logp_all
                buf_val_t[t] = val_all

                pfsp_act_t = None
                if len(pfsp_idx_arr) > 0:
                    pfsp_obs = obs1.select(pfsp_idx_arr)
                    pfsp_act_t, _, _, _ = opp_model.act(
                        pfsp_obs, device, deterministic=False, use_amp=use_amp, return_probs=False
                    )

                act_np = act_all.cpu().numpy()
                actions0 = act_np[:B]
                actions1_arr = np.zeros(B, dtype=np.int64)
                if n_sp > 0:
                    actions1_arr[sp_idx_arr] = act_np[B:]
                if pfsp_act_t is not None:
                    actions1_arr[pfsp_idx_arr] = pfsp_act_t.cpu().numpy()

                if len(fast_curr_idx_arr) > 0:
                    c_obs = obs1.select(fast_curr_idx_arr)
                    actions1_arr[fast_curr_idx_arr] = _pick_curriculum_actions_batch(c_obs, fast_curr_bots)

                if has_node_bots:
                    actions1_send: np.ndarray | list[int | None] = [
                        None if node_bot_mask[i] else int(actions1_arr[i]) for i in range(B)
                    ]
                    obs0, obs1, r0, r1, dones, outcomes = env.step(
                        actions0, actions1=actions1_send, bot1=node_bot1, shaping=shaping_now, gamma=gamma
                    )
                else:
                    obs0, obs1, r0, r1, dones, outcomes = env.step(
                        actions0, actions1=actions1_arr, shaping=shaping_now, gamma=gamma
                    )
                buf_rew[t, :B] = r0
                buf_done[t, :B] = dones.astype(np.float32)
                if n_sp > 0:
                    buf_rew[t, B:] = r1[sp_idx_arr]
                    buf_done[t, B:] = dones[sp_idx_arr].astype(np.float32)

                for k in pfsp_indices:
                    if dones[k]:
                        if outcomes[k] == "A":
                            pfsp_w += 1
                        elif outcomes[k] == "B":
                            pfsp_l += 1
                        else:
                            pfsp_d += 1

            total_steps += T * B
            session_steps += T * B
            league.update_wr(snap_idx, pfsp_w, pfsp_l, pfsp_d)

            next_obs = concat_obs([obs0, obs1.select(sp_idx_arr)]) if n_sp > 0 else obs0
            with torch.no_grad():
                _, _, next_val_t, _ = model.act(
                    next_obs, device, deterministic=True, use_amp=use_amp, return_probs=False
                )
                next_val = next_val_t.cpu().numpy()
            buf_val = buf_val_t.cpu().numpy()

            adv = np.zeros_like(buf_rew)
            last_gae = np.zeros(B + n_sp, dtype=np.float32)
            for t in reversed(range(T)):
                non_term = 1.0 - buf_done[t]
                nv = next_val if t == T - 1 else buf_val[t + 1]
                delta = buf_rew[t] + gamma * nv * non_term - buf_val[t]
                last_gae = delta + gamma * gae_lambda * non_term * last_gae
                adv[t] = last_gae
            returns = adv + buf_val

            flat_obs = concat_obs(buf_obs)
            N = T * (B + n_sp)
            flat_act = buf_act_t.reshape(N)
            flat_logp = buf_logp_t.reshape(N)
            flat_adv = torch.from_numpy(adv.reshape(N)).to(device=device, dtype=torch.float32, non_blocking=(device.type == "cuda"))
            flat_ret = torch.from_numpy(returns.reshape(N)).to(device=device, dtype=torch.float32, non_blocking=(device.type == "cuda"))
            flat_decided = torch.from_numpy(buf_decided.reshape(N)).to(device=device, dtype=torch.float32, non_blocking=(device.type == "cuda"))

            # Normalize advantages over actual decision steps only
            valid = flat_decided > 0.5
            if valid.any():
                adv_mean = flat_adv[valid].mean()
                adv_std = flat_adv[valid].std().clamp_min(1e-6)
                flat_adv = (flat_adv - adv_mean) / adv_std

            all_tensors = model.obs_to_tensors(flat_obs, device)

            model.train()
            vf_loss_sum = torch.zeros((), device=device)
            ent_sum = torch.zeros((), device=device)
            mb_count = 0
            for _epoch in range(args.ppo_epochs):
                perm = torch.randperm(N, device=device)
                for start in range(0, N, args.minibatch):
                    mb = perm[start : start + args.minibatch]
                    mb_tensors = tuple(x[mb] for x in all_tensors)
                    mb_dec = flat_decided[mb]
                    denom = mb_dec.sum().clamp_min(1.0)

                    new_logp, entropy, new_val = model.evaluate_actions(mb_tensors, flat_act[mb], use_amp=use_amp)
                    ratio = (new_logp - flat_logp[mb]).exp()
                    mb_adv = flat_adv[mb]
                    surr1 = ratio * mb_adv
                    surr2 = ratio.clamp(1.0 - args.clip_eps, 1.0 + args.clip_eps) * mb_adv
                    pg_loss = -(torch.min(surr1, surr2) * mb_dec).sum() / denom
                    vf_loss = 0.5 * ((new_val - flat_ret[mb]) ** 2).mean()
                    ent = (entropy * mb_dec).sum() / denom
                    loss = pg_loss + args.vf_coef * vf_loss - ent_coef * ent
                    if anchor_model is not None and args.kl_coef > 0.0:
                        with torch.no_grad():
                            anc_logits, _ = anchor_model(*mb_tensors)
                            anc_logp = torch.log_softmax(anc_logits, dim=-1)
                            anc_p = anc_logp.exp()
                        cur_logits, _ = model(*mb_tensors)
                        cur_logp = torch.log_softmax(cur_logits, dim=-1)
                        kl_per_step = (anc_p * (anc_logp.clamp(min=-30.0) - cur_logp.clamp(min=-30.0))).sum(dim=-1)
                        kl_loss = (kl_per_step * mb_dec).sum() / denom
                        loss = loss + args.kl_coef * kl_loss

                    optimizer.zero_grad(set_to_none=True)
                    loss.backward()
                    nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                    optimizer.step()
                    vf_loss_sum += vf_loss.detach()
                    ent_sum += ent.detach()
                    mb_count += 1
            mean_vf = (vf_loss_sum / max(1, mb_count)).item()
            mean_ent = (ent_sum / max(1, mb_count)).item()

            if update % args.snapshot_interval == 0:
                league.add(model.state_dict())

            if update % args.eval_interval == 0 or update == start_update or update == args.updates:
                elapsed = time.perf_counter() - t_start
                sps = session_steps / max(1e-6, elapsed)
                ev_rand = evaluate_vs_bot(model, eval_env, device, "random", episodes=eval_episodes)
                ev_greed = evaluate_vs_bot(model, eval_env, device, "greedy", episodes=eval_episodes)
                ev_heur = evaluate_vs_bot(model, eval_env, device, "heuristic", episodes=eval_episodes)
                eval_dict = {"random": ev_rand, "greedy": ev_greed, "heuristic": ev_heur}
                teacher_str = ""
                if args.eval_teacher > 0:
                    ev_teach = evaluate_vs_bot(model, eval_env, device, "teacher", episodes=args.eval_teacher)
                    eval_dict["teacher"] = ev_teach
                    teacher_str = (
                        f" vsTeach={ev_teach['score']*100:5.1f}% "
                        f"(W{ev_teach['win_rate']*100:.0f}/D{ev_teach['draw_rate']*100:.0f}/L{ev_teach['loss_rate']*100:.0f})"
                    )
                    combo = (
                        0.45 * ev_teach["score"]
                        + 0.35 * ev_heur["score"]
                        + 0.15 * ev_greed["score"]
                        + 0.05 * ev_rand["score"]
                    )
                else:
                    combo = 0.5 * ev_heur["score"] + 0.35 * ev_greed["score"] + 0.15 * ev_rand["score"]
                print(
                    f"upd {update:3d}/{args.updates} | steps={total_steps:7d} ({sps:5.0f}/s) | "
                    f"vsRand={ev_rand['score']*100:5.1f}% vsGreedy={ev_greed['score']*100:5.1f}% "
                    f"vsHeur={ev_heur['score']*100:5.1f}% (W{ev_heur['win_rate']*100:.0f}/D{ev_heur['draw_rate']*100:.0f}/L{ev_heur['loss_rate']*100:.0f})"
                    f"{teacher_str} | shp={shaping_now:.2f} ent={mean_ent:.2f} vf={mean_vf:.3f}",
                    flush=True,
                )
                meta = {
                    "update": update,
                    "total_steps": total_steps,
                    "team_size": team_size,
                    "roster": env.roster,
                    "monster_vocab": env.info["monster_vocab"],
                    "move_vocab": env.info["move_vocab"],
                    "eval": eval_dict,
                }
                suffix = f"_{team_size}v{team_size}" if team_size > 1 else ""
                save_checkpoint(ckpt_dir / f"latest{suffix}.pt", model, meta)
                if args.save_milestone_every > 0 and update % args.save_milestone_every == 0:
                    save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)
                if combo > best_score:
                    best_score = combo
                    save_checkpoint(ckpt_dir / f"best{suffix}.pt", model, meta)
                    try:
                        export_onnx(model, ckpt_dir / f"policy{suffix}.onnx", team_size=team_size)
                    except Exception as exc:
                        print(f"[seer-rl] Skipping ONNX export ({type(exc).__name__}: {exc})", flush=True)
            elif args.save_milestone_every > 0 and update % args.save_milestone_every == 0:
                suffix = f"_{team_size}v{team_size}" if team_size > 1 else ""
                meta = {
                    "update": update,
                    "total_steps": total_steps,
                    "team_size": team_size,
                    "roster": env.roster,
                    "monster_vocab": env.info["monster_vocab"],
                    "move_vocab": env.info["move_vocab"],
                }
                save_checkpoint(ckpt_dir / f"upd{update:04d}{suffix}.pt", model, meta)

        print(f"[seer-rl] Done ({team_size}v{team_size})! Best composite score={best_score*100:.1f}%, saved to {ckpt_dir}")


def main() -> None:
    p = argparse.ArgumentParser(description="Train Seer 1v1-6v6 RL Entity Transformer via MaskablePPO + PFSP")
    p.add_argument("--team-size", type=int, default=1, help="Monsters per team (1 for 1v1, 3 for 3v3, 6 for 6v6)")
    p.add_argument("--rule-mode", type=str, default="sports", choices=["sports", "wild"], help="sports (限2<=2, 限3<=3) or wild")
    p.add_argument("--build-mode", type=str, default="random", choices=["fixed", "random"], help="fixed Peak preset or random/co-evolution build sampling")
    p.add_argument("--build-profile", type=str, default=None, help="Optional JSON path with outer co-evolution build weights")
    p.add_argument("--obs-mode", type=str, default="live", choices=["live", "full"], help="Observation visibility: live (real PvP Fog-of-War) or full")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--envs-per-worker", type=int, default=16)
    p.add_argument("--rollout-steps", type=int, default=None, help="Rollout length (default: 64 for team battles, 32 for 1v1)")
    p.add_argument("--updates", type=int, default=60)
    p.add_argument("--ppo-epochs", type=int, default=4)
    p.add_argument("--minibatch", type=int, default=256)
    p.add_argument("--d-model", type=int, default=128)
    p.add_argument("--layers", type=int, default=4)
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--gamma", type=float, default=None, help="Discount factor (default: 0.995 for team battles, 0.99 for 1v1)")
    p.add_argument("--gae-lambda", type=float, default=None, help="GAE lambda (default: 0.97 for team battles, 0.95 for 1v1)")
    p.add_argument("--clip-eps", type=float, default=0.2)
    p.add_argument("--vf-coef", type=float, default=0.5)
    p.add_argument("--ent-coef", type=float, default=0.02)
    p.add_argument("--shaping", type=float, default=None, help="Initial PBRS shaping weight (default: 0.6 for team battles, 0.3 for 1v1)")
    p.add_argument("--shaping-end-frac", type=float, default=0.6, help="Fraction of updates over which PBRS weight linearly anneals to 0.0")
    p.add_argument("--snapshot-interval", type=int, default=5)
    p.add_argument("--eval-interval", type=int, default=5)
    p.add_argument("--save-milestone-every", type=int, default=0, help="Save updXXXX_6v6.pt snapshot every N updates (0=off)")
    p.add_argument("--eval-episodes", type=int, default=0)
    p.add_argument("--save-dir", type=str, default="checkpoints")
    p.add_argument("--resume", type=str, default=None, help="Path to checkpoint .pt to resume training from")
    p.add_argument("--reset-update", action="store_true", help="Reset update counter to 1 when resuming from a checkpoint")
    p.add_argument("--teacher-per-worker", type=int, default=0, help="Envs per worker vs 2-ply Nash teacher (striped evenly)")
    p.add_argument("--teacher-d1-per-worker", type=int, default=0, help="Envs per worker vs 1-ply Nash teacher_d1 (striped evenly)")
    p.add_argument("--peak-script-per-worker", type=int, default=0, help="Envs per worker vs 30-pet Peak script bot")
    p.add_argument("--eval-teacher", type=int, default=0, help="Episodes vs full 2-ply teacher at each eval checkpoint")
    p.add_argument("--kl-coef", type=float, default=0.0, help="Optional KL anchor weight to the resumed checkpoint policy")
    p.add_argument("--no-amp", action="store_true", help="Disable CUDA BF16 mixed-precision autocast")
    p.add_argument("--cpu", action="store_true")
    train(p.parse_args())


if __name__ == "__main__":
    main()
