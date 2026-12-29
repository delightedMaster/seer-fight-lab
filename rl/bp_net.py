"""6v6 BP Set-Transformer Value Network (`rl/bp_net.py`).

Replaces pairwise 1v1 matchup-matrix heuristics with a permutation-invariant,
strictly antisymmetric neural 6v6 team & lead win-probability evaluator:

    P_win(TeamA, TeamB, rule_mode) = sigmoid(Score(E(TeamA), E(TeamB)))
    where Score(z_A, z_B) = -Score(z_B, z_A)  (exact zero-sum symmetry).

Key design properties:
  1. Factored Team Set-Transformer encoder: encodes any K-monster team (3v3..6v6)
     into a 128-d synergy embedding ONCE, so evaluating an entire C(9,6)=84 x 84
     Pick-6 payoff matrix (7,056 team pairs) takes <2ms on GPU / ~8ms on CPU.
  2. Dual-mode (Lead-agnostic for Ban-3/Pick-6 + Lead-conditioned for exact
     6x6 Lead Nash selection) via an explicit `is_lead` token feature.
  3. OOV-resilient: combines learned monster-ID embeddings (index 0 = OOV/PAD)
     with continuous 7-day Peak ladder meta features (`meta_wr`, `ban_share`,
     `限2/限3` restriction tier) trained with random ID-dropout so unseen
     OOV monsters are scored smoothly rather than ignored.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Sequence

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

BP_FEAT_DIM = 8
DEFAULT_BP_NET_PATH = Path(__file__).resolve().parent / "checkpoints_v8" / "bp_net_6v6.pt"


def build_monster_feature_row(
    *,
    in_vocab: bool,
    meta_wr: float = 0.50,
    ban_share: float = 0.25,
    limit: str | None = None,
    is_lead: bool = False,
    rule_mode: str = "sports",
    valid: bool = True,
    pure_selfplay: bool = False,
) -> list[float]:
    if not valid:
        return [0.0] * BP_FEAT_DIM
    is_wild = 1.0 if str(rule_mode).lower() == "wild" else 0.0
    if pure_selfplay:
        return [
            1.0,
            1.0 if in_vocab else 0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            1.0 if is_lead else 0.0,
            is_wild,
        ]
    wr_c = max(-1.5, min(1.5, (float(meta_wr) - 0.50) * 4.0))
    ban_c = max(-1.0, min(1.5, (float(ban_share) - 0.25) * 2.0))
    is_l2 = 1.0 if limit == "限2" else 0.0
    is_l3 = 1.0 if limit == "限3" else 0.0
    return [
        1.0,
        1.0 if in_vocab else 0.0,
        wr_c,
        ban_c,
        is_l2,
        is_l3,
        1.0 if is_lead else 0.0,
        is_wild,
    ]


class BPSetTransformer(nn.Module):
    """Permutation-invariant Set-Transformer + strictly antisymmetric pairwise head.

    When `main_effect_residual=True`, decomposes the team win-logit into:
        logit(A, B) = (main(A) - main(B)) + res_antisym(r_A, r_B)
    where `main(T)` is a strictly additive per-monster strength sum (immune to OOD
    combinatorial spikes), `r_T` uses mean+attention pooling (no adversarial max-pool),
    and the residual synergy/counter logit is L2-regularized during training.
    """

    def __init__(
        self,
        vocab_size: int,
        feat_dim: int = BP_FEAT_DIM,
        d_model: int = 128,
        nhead: int = 4,
        num_layers: int = 2,
        ff_dim: int = 256,
        dropout: float = 0.12,
        main_effect_residual: bool = False,
    ):
        super().__init__()
        self.vocab_size = int(vocab_size)
        self.feat_dim = int(feat_dim)
        self.d_model = int(d_model)
        self.nhead = int(nhead)
        self.num_layers = int(num_layers)
        self.ff_dim = int(ff_dim)
        self.main_effect_residual = bool(main_effect_residual)

        self.mon_emb = nn.Embedding(self.vocab_size + 1, d_model, padding_idx=0)
        self.feat_proj = nn.Sequential(
            nn.Linear(feat_dim, d_model),
            nn.GELU(),
            nn.Linear(d_model, d_model),
        )
        self.mode_emb = nn.Embedding(2, d_model)
        self.in_norm = nn.LayerNorm(d_model)

        enc_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=ff_dim,
            dropout=dropout,
            activation="gelu",
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(enc_layer, num_layers=num_layers, enable_nested_tensor=False)
        self.enc_norm = nn.LayerNorm(d_model)

        self.attn_score = nn.Linear(d_model, 1)

        if self.main_effect_residual:
            res_dim = d_model - 1
            self.res_dim = res_dim
            # Additive per-monster main-effect strength (+ optional lead bonus + OOV feature fallback)
            self.main_id_weight = nn.Embedding(self.vocab_size + 1, 1, padding_idx=0)
            self.main_lead_weight = nn.Embedding(self.vocab_size + 1, 1, padding_idx=0)
            self.main_feat_linear = nn.Linear(feat_dim, 1, bias=False)
            nn.init.zeros_(self.main_id_weight.weight)
            nn.init.zeros_(self.main_lead_weight.weight)
            nn.init.zeros_(self.main_feat_linear.weight)

            # Mean + attention pool only (drops max-pool to prevent OOD coordinate-ascent spikes)
            self.pool_proj = nn.Sequential(
                nn.Linear(d_model * 2, res_dim),
                nn.LayerNorm(res_dim),
                nn.Tanh(),
            )
            self.skew_weight = nn.Parameter(torch.empty(res_dim, res_dim))
            nn.init.normal_(self.skew_weight, std=0.25 / math.sqrt(res_dim))
            self.pair_mlp = nn.Sequential(
                nn.Linear(res_dim * 4, d_model // 2),
                nn.GELU(),
                nn.Dropout(dropout),
                nn.Linear(d_model // 2, 1),
            )
            self.res_logit_scale = nn.Parameter(torch.tensor(0.35))
        else:
            self.res_dim = d_model
            self.pool_proj = nn.Sequential(
                nn.Linear(d_model * 3, d_model),
                nn.LayerNorm(d_model),
                nn.GELU(),
            )
            # Strictly skew-symmetric bilinear counter matrix S = 0.5 * (W - W^T)
            self.skew_weight = nn.Parameter(torch.empty(d_model, d_model))
            nn.init.normal_(self.skew_weight, std=1.0 / math.sqrt(d_model))

            # Antisymmetric pairwise MLP: 0.5 * (f(a,b) - f(b,a))
            self.pair_mlp = nn.Sequential(
                nn.Linear(d_model * 4, d_model),
                nn.GELU(),
                nn.Dropout(dropout),
                nn.Linear(d_model, d_model // 2),
                nn.GELU(),
                nn.Linear(d_model // 2, 1),
            )

    def encode_teams(
        self,
        team_ids: torch.Tensor,
        team_feats: torch.Tensor,
        rule_mode: torch.Tensor,
    ) -> torch.Tensor:
        """Encode (B, K) team IDs + (B, K, F) features into (B, D) team embeddings."""
        valid = team_feats[..., 0] > 0.5  # (B, K)
        # Ensure at least one valid token to avoid NaN in attention
        all_pad = ~valid.any(dim=-1)
        if bool(all_pad.any()):
            valid = valid.clone()
            valid[all_pad, 0] = True

        clamped_ids = team_ids.clamp(0, self.vocab_size)
        x = self.mon_emb(clamped_ids) + self.feat_proj(team_feats)
        x = x + self.mode_emb(rule_mode.clamp(0, 1)).unsqueeze(1)
        x = self.in_norm(x)

        pad_mask = ~valid
        h = self.enc_norm(self.encoder(x, src_key_padding_mask=pad_mask))

        # Masked mean pool
        vf = valid.float().unsqueeze(-1)  # (B, K, 1)
        h_mean = (h * vf).sum(dim=1) / vf.sum(dim=1).clamp(min=1.0)

        # Masked learned attention pool
        attn_logits = self.attn_score(h).squeeze(-1).masked_fill(pad_mask, -1e4)
        attn_w = F.softmax(attn_logits, dim=-1).unsqueeze(-1)
        h_attn = (h * attn_w).sum(dim=1)

        if self.main_effect_residual:
            is_lead = team_feats[..., 6:7]  # (B, K, 1)
            tok_main = (
                self.main_id_weight(clamped_ids)
                + self.main_lead_weight(clamped_ids) * is_lead
                + self.main_feat_linear(team_feats)
            )
            main_sum = (tok_main * vf).sum(dim=1)  # (B, 1)
            res_emb = self.pool_proj(torch.cat([h_mean, h_attn], dim=-1))  # (B, D-1)
            return torch.cat([main_sum, res_emb], dim=-1)

        # Legacy mode: mean + max + attn pool
        h_masked_max = h.masked_fill(pad_mask.unsqueeze(-1), -1e4)
        h_max = h_masked_max.max(dim=1).values
        return self.pool_proj(torch.cat([h_mean, h_max, h_attn], dim=-1))

    def score_embeddings_decomposed(self, z_a: torch.Tensor, z_b: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        """Return `(main_logit, residual_logit)` both strictly antisymmetric."""
        if self.main_effect_residual:
            main_diff = z_a[:, 0] - z_b[:, 0]
            ra, rb = z_a[:, 1:], z_b[:, 1:]
            skew = 0.5 * (self.skew_weight - self.skew_weight.T)
            bi = ((ra @ skew) * rb).sum(dim=-1)
            prod = ra * rb
            diff = ra - rb
            f_ab = self.pair_mlp(torch.cat([ra, rb, diff, prod], dim=-1)).squeeze(-1)
            f_ba = self.pair_mlp(torch.cat([rb, ra, -diff, prod], dim=-1)).squeeze(-1)
            res = self.res_logit_scale * (0.5 * (f_ab - f_ba) + bi)
            return main_diff, res
        skew = 0.5 * (self.skew_weight - self.skew_weight.T)
        bi = ((z_a @ skew) * z_b).sum(dim=-1)
        prod = z_a * z_b
        diff = z_a - z_b
        f_ab = self.pair_mlp(torch.cat([z_a, z_b, diff, prod], dim=-1)).squeeze(-1)
        f_ba = self.pair_mlp(torch.cat([z_b, z_a, -diff, prod], dim=-1)).squeeze(-1)
        return torch.zeros_like(bi), 0.5 * (f_ab - f_ba) + bi

    def score_embeddings(self, z_a: torch.Tensor, z_b: torch.Tensor) -> torch.Tensor:
        """Strictly antisymmetric win-logit for paired team embeddings (B, D) vs (B, D)."""
        main_diff, res = self.score_embeddings_decomposed(z_a, z_b)
        return main_diff + res

    def score_matrix(self, z_a: torch.Tensor, z_b: torch.Tensor) -> torch.Tensor:
        """Vectorized antisymmetric win-probability matrix (Ra, Rb) for all pairs (z_a[i], z_b[j])."""
        Ra = z_a.shape[0]
        Rb = z_b.shape[0]
        if self.main_effect_residual:
            main_mat = z_a[:, 0:1] - z_b[:, 0:1].T  # (Ra, Rb)
            ra, rb = z_a[:, 1:], z_b[:, 1:]
            D = ra.shape[1]
            skew = 0.5 * (self.skew_weight - self.skew_weight.T)
            bi = (ra @ skew) @ rb.T
            za_exp = ra.unsqueeze(1).expand(Ra, Rb, D).reshape(Ra * Rb, D)
            zb_exp = rb.unsqueeze(0).expand(Ra, Rb, D).reshape(Ra * Rb, D)
            prod = za_exp * zb_exp
            diff = za_exp - zb_exp
            f_ab = self.pair_mlp(torch.cat([za_exp, zb_exp, diff, prod], dim=-1)).view(Ra, Rb)
            f_ba = self.pair_mlp(torch.cat([zb_exp, za_exp, -diff, prod], dim=-1)).view(Ra, Rb)
            logits = main_mat + self.res_logit_scale * (0.5 * (f_ab - f_ba) + bi)
            return torch.sigmoid(logits)

        D = z_a.shape[1]
        skew = 0.5 * (self.skew_weight - self.skew_weight.T)
        bi = (z_a @ skew) @ z_b.T  # (Ra, Rb)

        # Broadcast pairwise features in chunks if Ra*Rb is large
        za_exp = z_a.unsqueeze(1).expand(Ra, Rb, D).reshape(Ra * Rb, D)
        zb_exp = z_b.unsqueeze(0).expand(Ra, Rb, D).reshape(Ra * Rb, D)
        prod = za_exp * zb_exp
        diff = za_exp - zb_exp

        # First linear layer can be factored or batched directly; 7056 x 512 takes <1ms on GPU
        f_ab = self.pair_mlp(torch.cat([za_exp, zb_exp, diff, prod], dim=-1)).view(Ra, Rb)
        f_ba = self.pair_mlp(torch.cat([zb_exp, za_exp, -diff, prod], dim=-1)).view(Ra, Rb)
        logits = 0.5 * (f_ab - f_ba) + bi
        return torch.sigmoid(logits)

    def forward(
        self,
        a_ids: torch.Tensor,
        a_feats: torch.Tensor,
        b_ids: torch.Tensor,
        b_feats: torch.Tensor,
        rule_mode: torch.Tensor,
    ) -> torch.Tensor:
        z_a = self.encode_teams(a_ids, a_feats, rule_mode)
        z_b = self.encode_teams(b_ids, b_feats, rule_mode)
        return self.score_embeddings(z_a, z_b)


class BPNetEvaluator:
    """Fast inference wrapper around a trained `BPSetTransformer` checkpoint."""

    def __init__(self, ckpt_path: str | Path, device: str | torch.device | None = None):
        self.ckpt_path = Path(ckpt_path)
        if device is None:
            # Keep lightweight 433k-param BPSetTransformer on CPU by default so it stays
            # 100% isolated from the battle model's CUDA context and runs in ~15-50ms.
            self.device = torch.device("cpu")
        else:
            self.device = torch.device(device)

        blob = torch.load(self.ckpt_path, map_location="cpu", weights_only=False)
        cfg = blob.get("config") or {}
        self.meta: dict[str, Any] = blob.get("meta") or {}
        raw_vocab = blob.get("id_to_vocab") or {}
        self.id_to_vocab: dict[int, int] = {int(k): int(v) for k, v in raw_vocab.items()}
        self.vocab_size = int(cfg.get("vocab_size", max(self.id_to_vocab.values(), default=1)))
        self.pure_selfplay: bool = bool(cfg.get("pure_selfplay", False))

        self.model = BPSetTransformer(
            vocab_size=self.vocab_size,
            feat_dim=int(cfg.get("feat_dim", BP_FEAT_DIM)),
            d_model=int(cfg.get("d_model", 128)),
            nhead=int(cfg.get("nhead", 4)),
            num_layers=int(cfg.get("num_layers", 2)),
            ff_dim=int(cfg.get("ff_dim", 256)),
            dropout=0.0,
            main_effect_residual=bool(cfg.get("main_effect_residual", False)),
        )
        self.model.load_state_dict(blob["state_dict"], strict=True)
        self.model.to(self.device)
        self.model.eval()

    def build_roster_tensors(
        self,
        roster: list[dict[str, Any]],
        meta_by_id: dict[int, dict[str, Any]] | None,
        rule_mode: str = "sports",
    ) -> tuple[np.ndarray, np.ndarray, int]:
        """Precompute per-roster-slot `(vocab_ids (N,), base_feats (N, 8), mode_int)`."""
        n = len(roster)
        mode_int = 1 if str(rule_mode).lower() == "wild" else 0
        ids = np.zeros((n,), dtype=np.int64)
        feats = np.zeros((n, BP_FEAT_DIM), dtype=np.float32)
        m_map = meta_by_id or {}

        for i, entry in enumerate(roster):
            pid = int(entry.get("id") or 0)
            v_idx = self.id_to_vocab.get(pid, 0)
            ids[i] = v_idx
            mi = m_map.get(pid) or {}
            wr = float(mi.get("winRate", 50.0)) / 100.0 if "winRate" in mi else float(entry.get("meta_wr", 50.0)) / 100.0
            picks = int(mi.get("picks", 0))
            bans = int(mi.get("bans", 0))
            ban_share = (bans / max(1, picks + bans)) if (picks + bans) > 0 else 0.25
            lim = entry.get("limit") if entry.get("limit") is not None else mi.get("limit")
            feats[i] = build_monster_feature_row(
                in_vocab=(v_idx > 0),
                meta_wr=wr,
                ban_share=ban_share,
                limit=lim,
                is_lead=False,
                rule_mode=rule_mode,
                valid=True,
                pure_selfplay=self.pure_selfplay,
            )
        return ids, feats, mode_int

    @torch.inference_mode()
    def encode_team_indices(
        self,
        teams: np.ndarray,
        roster_ids: np.ndarray,
        roster_feats: np.ndarray,
        mode_int: int,
        lead_slots: np.ndarray | None = None,
    ) -> torch.Tensor:
        """Encode `(R, K)` roster-index arrays into `(R, D)` team embeddings on device."""
        t_arr = np.asarray(teams, dtype=np.int64)
        if t_arr.ndim == 1:
            t_arr = t_arr[None, :]
        R, K = t_arr.shape
        ids_np = roster_ids[t_arr]  # (R, K)
        feats_np = roster_feats[t_arr].copy()  # (R, K, F)
        if lead_slots is not None:
            ls = np.asarray(lead_slots, dtype=np.int64)
            feats_np[np.arange(R), ls, 6] = 1.0

        ids_t = torch.from_numpy(ids_np).to(self.device, non_blocking=True)
        feats_t = torch.from_numpy(feats_np).to(self.device, non_blocking=True)
        mode_t = torch.full((R,), int(mode_int), dtype=torch.long, device=self.device)
        return self.model.encode_teams(ids_t, feats_t, mode_t)

    @torch.inference_mode()
    def eval_pick_matrix(
        self,
        teams_a: np.ndarray,
        teams_b: np.ndarray,
        roster_ids: np.ndarray,
        roster_feats: np.ndarray,
        mode_int: int,
        emb_cache: dict[tuple[int, ...], torch.Tensor] | None = None,
    ) -> np.ndarray:
        """Evaluate all `(Ra, Rb)` team pairs -> `(Ra, Rb)` float64 win probabilities."""
        z_a = self._encode_with_cache(teams_a, roster_ids, roster_feats, mode_int, emb_cache)
        z_b = self._encode_with_cache(teams_b, roster_ids, roster_feats, mode_int, emb_cache)
        probs = self.model.score_matrix(z_a, z_b)
        return probs.detach().cpu().numpy().astype(np.float64)

    def _encode_with_cache(
        self,
        teams: np.ndarray,
        roster_ids: np.ndarray,
        roster_feats: np.ndarray,
        mode_int: int,
        emb_cache: dict[tuple[int, ...], torch.Tensor] | None,
    ) -> torch.Tensor:
        if emb_cache is None:
            return self.encode_team_indices(teams, roster_ids, roster_feats, mode_int)
        t_arr = np.asarray(teams, dtype=np.int64)
        if t_arr.ndim == 1:
            t_arr = t_arr[None, :]
        keys = [tuple(sorted(row.tolist())) for row in t_arr]
        miss_pos: list[int] = []
        miss_rows: list[np.ndarray] = []
        miss_keys: list[tuple[int, ...]] = []
        seen_miss: set[tuple[int, ...]] = set()
        for pos, k in enumerate(keys):
            if k not in emb_cache and k not in seen_miss:
                seen_miss.add(k)
                miss_pos.append(pos)
                miss_rows.append(t_arr[pos])
                miss_keys.append(k)
        if miss_rows:
            z_new = self.encode_team_indices(np.stack(miss_rows, axis=0), roster_ids, roster_feats, mode_int)
            for idx_m, k in enumerate(miss_keys):
                emb_cache[k] = z_new[idx_m]
        return torch.stack([emb_cache[k] for k in keys], dim=0)

    @torch.inference_mode()
    def eval_lead_matrix(
        self,
        team_a: Sequence[int],
        team_b: Sequence[int],
        roster_ids: np.ndarray,
        roster_feats: np.ndarray,
        mode_int: int,
    ) -> np.ndarray:
        """Evaluate exact `(Ka, Kb)` lead-vs-lead win probability matrix for fixed teams A vs B."""
        ka = len(team_a)
        kb = len(team_b)
        ta = np.repeat(np.asarray(team_a, dtype=np.int64)[None, :], ka, axis=0)
        tb = np.repeat(np.asarray(team_b, dtype=np.int64)[None, :], kb, axis=0)
        z_a = self.encode_team_indices(ta, roster_ids, roster_feats, mode_int, lead_slots=np.arange(ka))
        z_b = self.encode_team_indices(tb, roster_ids, roster_feats, mode_int, lead_slots=np.arange(kb))
        probs = self.model.score_matrix(z_a, z_b)
        return probs.detach().cpu().numpy().astype(np.float64)


def load_default_bp_net(path: str | Path | None = None, device: str | torch.device | None = None) -> BPNetEvaluator | None:
    p = Path(path) if path else DEFAULT_BP_NET_PATH
    if not p.exists():
        return None
    return BPNetEvaluator(p, device=device)
