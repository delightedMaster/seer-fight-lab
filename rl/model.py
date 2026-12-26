"""Entity Transformer Policy-Value Network (AlphaDefect + Pokémon Metamon style).

Scales seamlessly from 1v1 (2 fighter tokens + 7 action tokens) to 6v6 (12 fighter tokens + 12 action tokens)
without changing model architecture or heads.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any
import importlib.util
import os

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as nnF
from torch.distributions import Categorical

from env import ObsBatch


def can_torch_compile(device: torch.device) -> bool:
    """Return True when CUDA Triton/Inductor torch.compile is usable on this host."""
    if device.type != "cuda" or not hasattr(torch, "compile"):
        return False
    if importlib.util.find_spec("triton") is None:
        return False
    os.environ.setdefault("TRITON_DEFAULT_FP_FUSION", "1")
    return True


class SeerEntityTransformer(nn.Module):
    def __init__(
        self,
        global_dim: int = 42,
        fighter_dim: int = 171,
        action_dim: int = 34,
        monster_vocab_size: int = 64,
        move_vocab_size: int = 256,
        d_model: int = 128,
        nhead: int = 4,
        num_layers: int = 4,
        dim_feedforward: int | None = None,
        dropout: float = 0.0,
        use_slot_emb: bool = True,
        max_slots: int = 6,
        use_history: bool = True,
        history_len: int = 6,
        history_dim: int = 20,
        use_v8_heads: bool = False,
    ):
        super().__init__()
        if dim_feedforward is None:
            dim_feedforward = d_model * 4
        self.dropout = float(dropout)
        self.use_slot_emb = bool(use_slot_emb)
        self.max_slots = int(max_slots)
        self.use_history = bool(use_history)
        self.history_len = int(history_len)
        self.history_dim = int(history_dim)
        self.use_v8_heads = bool(use_v8_heads)
        self.config = dict(
            global_dim=global_dim,
            fighter_dim=fighter_dim,
            action_dim=action_dim,
            monster_vocab_size=monster_vocab_size,
            move_vocab_size=move_vocab_size,
            d_model=d_model,
            nhead=nhead,
            num_layers=num_layers,
            dim_feedforward=dim_feedforward,
            dropout=self.dropout,
            use_slot_emb=self.use_slot_emb,
            max_slots=self.max_slots,
            use_history=self.use_history,
            history_len=self.history_len,
            history_dim=self.history_dim,
            use_v8_heads=self.use_v8_heads,
        )
        self.global_proj = nn.Sequential(nn.Linear(global_dim, d_model), nn.LayerNorm(d_model), nn.GELU())
        self.fighter_proj = nn.Sequential(nn.Linear(fighter_dim, d_model), nn.LayerNorm(d_model), nn.GELU())
        self.action_proj = nn.Sequential(nn.Linear(action_dim, d_model), nn.LayerNorm(d_model), nn.GELU())

        self.monster_emb = nn.Embedding(monster_vocab_size, d_model, padding_idx=0)
        self.move_emb = nn.Embedding(move_vocab_size, d_model, padding_idx=0)
        # 0 = global, 1 = self fighter, 2 = foe fighter, 3 = action candidate
        self.type_emb = nn.Embedding(4, d_model)
        # BP team slot position embedding (1号位..6号位 -> indices 0..max_slots-1, shared by fighters & switch actions)
        if self.use_slot_emb:
            self.slot_emb = nn.Embedding(self.max_slots, d_model)
            nn.init.normal_(self.slot_emb.weight, mean=0.0, std=0.02)
        else:
            self.slot_emb = None
        # Recent-turn History Token encoder (H=6 turns of actions/moves/damage/switches, reusing monster_emb & move_emb)
        if self.use_history:
            self.history_proj = nn.Sequential(nn.Linear(self.history_dim, d_model), nn.LayerNorm(d_model), nn.GELU())
            self.hist_id_proj = nn.Linear(d_model * 4, d_model)
            self.hist_pos_emb = nn.Embedding(self.history_len, d_model)
            self.hist_type_emb = nn.Parameter(torch.zeros(1, 1, d_model))
            nn.init.normal_(self.hist_pos_emb.weight, mean=0.0, std=0.02)
            nn.init.normal_(self.hist_type_emb, mean=0.0, std=0.02)
        else:
            self.history_proj = None
            self.hist_id_proj = None
            self.hist_pos_emb = None
            self.hist_type_emb = None

        enc_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=dim_feedforward,
            dropout=self.dropout,
            activation="gelu",
            batch_first=True,
            norm_first=True,
        )
        self.encoder = nn.TransformerEncoder(enc_layer, num_layers=num_layers, enable_nested_tensor=False)
        self.final_norm = nn.LayerNorm(d_model)

        # Candidate Scoring Policy Head: scores each legal action token relative to global context
        self.policy_head = nn.Sequential(
            nn.Linear(d_model * 2, d_model),
            nn.GELU(),
            nn.Linear(d_model, 1),
        )
        if self.use_v8_heads:
            # V8 MCTS-First multi-head suite (Lc0 WDL/MLH + KataGo Uncertainty/Margin + Aux Action Q-Head)
            # Scalar value returned by forward()/forward_value() is P_win - P_loss in [-1, 1] for 100% compatibility.
            self.value_head = None
            h_aux = max(64, d_model // 2)
            self.wdl_head = nn.Sequential(
                nn.Linear(d_model, d_model),
                nn.GELU(),
                nn.Linear(d_model, 3),  # [P_loss, P_draw, P_win] logits
            )
            self.margin_head = nn.Sequential(
                nn.Linear(d_model, h_aux),
                nn.GELU(),
                nn.Linear(h_aux, 1),  # tanh -> terminal alive+HP margin in [-1, 1]
            )
            self.uncertainty_head = nn.Sequential(
                nn.Linear(d_model, h_aux),
                nn.GELU(),
                nn.Linear(h_aux, 1),  # sigmoid -> expected Brier variance ((v - y)/2)^2 in [0, 1]
            )
            self.mlh_head = nn.Sequential(
                nn.Linear(d_model, h_aux),
                nn.GELU(),
                nn.Linear(h_aux, 1),  # sigmoid -> normalized remaining turns in [0, 1]
            )
            self.aux_q_head = nn.Sequential(
                nn.Linear(d_model * 2, d_model),
                nn.GELU(),
                nn.Linear(d_model, 1),  # tanh -> per-action search value Q_a in [-1, 1]
            )
        else:
            self.value_head = nn.Sequential(
                nn.Linear(d_model, d_model),
                nn.GELU(),
                nn.Linear(d_model, 1),
            )
            self.wdl_head = None
            self.margin_head = None
            self.uncertainty_head = None
            self.mlh_head = None
            self.aux_q_head = None
        self.register_buffer("_slot_idx_buf", torch.arange(self.max_slots, dtype=torch.long), persistent=False)
        self.register_buffer(
            "_f_slot_idx_buf",
            torch.cat([torch.arange(self.max_slots, dtype=torch.long), torch.arange(self.max_slots, dtype=torch.long)], dim=0),
            persistent=False,
        )
        self.register_buffer("_hist_pos_buf", torch.arange(self.history_len, dtype=torch.long), persistent=False)
        self._compiled_forward: Any = None
        self._compiled_forward_value: Any = None
        self._compile_batch_sizes: set[int] | None = None
        self._compile_cudagraphs: bool = False

        self._init_weights()

    def enable_compile(
        self,
        *,
        mode: str = "default",
        static_batch_sizes: tuple[int, ...] | list[int] | set[int] | None = None,
        value_only: bool = False,
    ) -> bool:
        """Enable torch.compile (Inductor/Triton) for static batch sizes without mutating state_dict keys.

        Restricting dispatch to fixed `static_batch_sizes` keeps Inductor's optimal static Triton tiling
        (avoiding dynamic-shape slowdowns and tail-minibatch recompilations) while falling back cleanly to
        eager for any variable-size tail chunk.
        """
        dev = next(self.parameters()).device
        if not can_torch_compile(dev):
            return False
        try:
            if value_only:
                self._compiled_forward_value = torch.compile(self._forward_value_eager, mode=mode, dynamic=False)
            else:
                self._compiled_forward = torch.compile(self._forward_eager, mode=mode, dynamic=False)
            self._compile_batch_sizes = (
                {int(b) for b in static_batch_sizes if int(b) > 0}
                if static_batch_sizes is not None
                else None
            )
            self._compile_cudagraphs = (mode == "reduce-overhead")
            return True
        except Exception:
            self.disable_compile()
            return False

    def disable_compile(self) -> None:
        self._compiled_forward = None
        self._compiled_forward_value = None
        self._compile_batch_sizes = None
        self._compile_cudagraphs = False

    def _should_use_compiled(self, fn: Any, batch_size: int) -> bool:
        if fn is None or torch.onnx.is_in_onnx_export():
            return False
        if self._compile_batch_sizes is not None and batch_size not in self._compile_batch_sizes:
            return False
        return True

    def _get_hist_pos_idx(self, n: int, device: torch.device) -> torch.Tensor:
        if n <= self.history_len and self._hist_pos_buf.device == device:
            return self._hist_pos_buf[:n]
        return torch.arange(n, device=device, dtype=torch.long).clamp(0, self.history_len - 1)

    def _get_slot_idx(self, half: int, f_len: int, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
        if half == self.max_slots and f_len == 2 * self.max_slots and self._slot_idx_buf.device == device:
            return self._slot_idx_buf, self._f_slot_idx_buf
        if half <= self.max_slots and self._slot_idx_buf.device == device:
            slot_idx = self._slot_idx_buf[:half]
            return slot_idx, torch.cat([slot_idx, slot_idx], dim=0)[:f_len]
        slot_idx = torch.arange(half, device=device, dtype=torch.long).clamp(0, self.max_slots - 1)
        return slot_idx, torch.cat([slot_idx, slot_idx], dim=0)[:f_len]

    def _init_weights(self) -> None:
        for m in self.modules():
            if isinstance(m, nn.Linear):
                nn.init.orthogonal_(m.weight, gain=1.0)
                if m.bias is not None:
                    nn.init.zeros_(m.bias)
        nn.init.orthogonal_(self.policy_head[-1].weight, gain=0.01)
        if self.value_head is not None:
            nn.init.orthogonal_(self.value_head[-1].weight, gain=1.0)
        if self.use_v8_heads:
            assert self.wdl_head is not None and self.margin_head is not None
            assert self.uncertainty_head is not None and self.mlh_head is not None and self.aux_q_head is not None
            nn.init.orthogonal_(self.wdl_head[-1].weight, gain=0.1)
            nn.init.orthogonal_(self.margin_head[-1].weight, gain=0.1)
            nn.init.orthogonal_(self.uncertainty_head[-1].weight, gain=0.1)
            if self.uncertainty_head[-1].bias is not None:
                nn.init.constant_(self.uncertainty_head[-1].bias, -1.5)  # initial sigmoid ~0.18
            nn.init.orthogonal_(self.mlh_head[-1].weight, gain=0.1)
            nn.init.orthogonal_(self.aux_q_head[-1].weight, gain=0.1)

    def _encode_tokens(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, int, int, int]:
        B, F, _ = fighters.shape
        A = actions.shape[1]
        device = global_feat.device

        # Map out-of-range IDs defensively to 0 (unknown/padding) so older checkpoints stay safe on expanded rosters
        v_m = self.monster_emb.num_embeddings
        v_mv = self.move_emb.num_embeddings
        safe_fids = torch.where((fighter_ids >= 0) & (fighter_ids < v_m), fighter_ids, 0)
        safe_mids = torch.where((move_ids >= 0) & (move_ids < v_mv), move_ids, 0)

        te = self.type_emb.weight
        g_tok = self.global_proj(global_feat).unsqueeze(1) + te[0].view(1, 1, -1)
        # fighters[:, :, 0] == 1.0 indicates self side -> type 1, foe side -> type 2
        is_self = (fighters[:, :, 0] > 0.5).unsqueeze(-1)
        f_type_vec = torch.where(is_self, te[1].view(1, 1, -1), te[2].view(1, 1, -1))
        f_tok = self.fighter_proj(fighters) + self.monster_emb(safe_fids) + f_type_vec

        a_tok = (
            self.action_proj(actions)
            + self.move_emb(safe_mids)
            + te[3].view(1, 1, -1)
        )

        half = max(1, F // 2)
        n_sw = min(max(0, A - 7), half)
        if self.slot_emb is not None:
            # Tag both sides' fighter tokens with their BP slot position (0..K-1)
            slot_idx, f_slot_idx = self._get_slot_idx(half, F, device)
            f_tok = f_tok + self.slot_emb(f_slot_idx).unsqueeze(0)
            # Explicitly bind switch candidate action 7+k to self slot k (slot_emb + candidate monster_emb)
            if n_sw > 0:
                sw_slot_idx = slot_idx[:n_sw]
                sw_bonus = self.slot_emb(sw_slot_idx).unsqueeze(0) + self.monster_emb(safe_fids[:, :n_sw])
                a_tok = a_tok + nnF.pad(sw_bonus, (0, 0, 7, A - 7 - n_sw))

        if self.use_history and self.history_proj is not None:
            if history is None:
                history = torch.zeros(B, self.history_len, self.history_dim, device=device, dtype=global_feat.dtype)
            if history_ids is None:
                history_ids = torch.zeros(B, self.history_len, 4, device=device, dtype=torch.long)
            H = history.shape[1]
            h_pids = history_ids[:, :, :2]
            h_mids = history_ids[:, :, 2:4]
            h_pids = torch.where((h_pids >= 0) & (h_pids < v_m), h_pids, 0)
            h_mids = torch.where((h_mids >= 0) & (h_mids < v_mv), h_mids, 0)
            h_id_vec = self.hist_id_proj(
                torch.cat(
                    [
                        self.monster_emb(h_pids).flatten(2),
                        self.move_emb(h_mids).flatten(2),
                    ],
                    dim=-1,
                )
            )
            h_pos_idx = self._get_hist_pos_idx(H, device)
            h_tok = self.history_proj(history) + h_id_vec + self.hist_pos_emb(h_pos_idx).unsqueeze(0) + self.hist_type_emb
            # Zero-mask padded history turns (valid == 0 on early turns) cleanly without NaN risk
            h_valid = (history[:, :, 0:1] > 0.5).to(h_tok.dtype)
            h_tok = h_tok * h_valid
            tokens = torch.cat([g_tok, f_tok, a_tok, h_tok], dim=1)  # [B, 1+F+A+H, d_model]
        else:
            tokens = torch.cat([g_tok, f_tok, a_tok], dim=1)  # [B, 1+F+A, d_model]

        if self.dropout > 0.0 and self.training:
            tokens = nnF.dropout(tokens, p=self.dropout, training=True)
        return tokens, F, A, n_sw

    def _compute_value_from_g(self, g_out: torch.Tensor) -> torch.Tensor:
        if self.use_v8_heads:
            assert self.wdl_head is not None
            wdl_probs = nnF.softmax(self.wdl_head(g_out).float(), dim=-1)
            return wdl_probs[:, 2] - wdl_probs[:, 0]
        assert self.value_head is not None
        return self.value_head(g_out).squeeze(-1).float()

    def _encode_backbone(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor, int]:
        tokens, F, A, n_sw = self._encode_tokens(
            global_feat, fighters, fighter_ids, actions, move_ids, history, history_ids
        )
        h = self.final_norm(self.encoder(tokens))

        g_out = h[:, 0, :]                  # [B, d_model]
        f_out = h[:, 1 : 1 + F, :]          # [B, F, d_model]
        a_out = h[:, 1 + F : 1 + F + A, :]  # [B, A, d_model]
        if self.slot_emb is not None and n_sw > 0:
            # Feed contextualized self-slot fighter representation directly into switch action 7+k
            a_out = a_out + nnF.pad(f_out[:, :n_sw, :], (0, 0, 7, A - 7 - n_sw))
        if self.dropout > 0.0 and self.training:
            g_out = nnF.dropout(g_out, p=self.dropout, training=True)
            a_out = nnF.dropout(a_out, p=self.dropout, training=True)
        return g_out, a_out, A

    def _forward_eager(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        g_out, a_out, A = self._encode_backbone(
            global_feat, fighters, fighter_ids, actions, move_ids, history, history_ids
        )
        g_expand = g_out.unsqueeze(1).expand(-1, A, -1)
        logits = self.policy_head(torch.cat([a_out, g_expand], dim=-1)).squeeze(-1).float()  # [B, A]
        masked_logits = logits.masked_fill(~mask, -1e9)
        value = self._compute_value_from_g(g_out)  # [B]
        return masked_logits, value

    def forward_v8(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> dict[str, torch.Tensor]:
        """Full V8 multi-head forward pass returning logits, value, and auxiliary heads."""
        g_out, a_out, A = self._encode_backbone(
            global_feat, fighters, fighter_ids, actions, move_ids, history, history_ids
        )
        g_expand = g_out.unsqueeze(1).expand(-1, A, -1)
        ag = torch.cat([a_out, g_expand], dim=-1)
        logits = self.policy_head(ag).squeeze(-1).float()
        masked_logits = logits.masked_fill(~mask, -1e9)
        if not self.use_v8_heads:
            assert self.value_head is not None
            return {
                "logits": masked_logits,
                "value": self.value_head(g_out).squeeze(-1).float(),
            }
        assert self.wdl_head is not None and self.margin_head is not None
        assert self.uncertainty_head is not None and self.mlh_head is not None and self.aux_q_head is not None
        wdl_logits = self.wdl_head(g_out).float()
        wdl_probs = nnF.softmax(wdl_logits, dim=-1)
        value = wdl_probs[:, 2] - wdl_probs[:, 0]
        margin = torch.tanh(self.margin_head(g_out).squeeze(-1).float())
        uncertainty = torch.sigmoid(self.uncertainty_head(g_out).squeeze(-1).float())
        moves_left = torch.sigmoid(self.mlh_head(g_out).squeeze(-1).float())
        q_pred = torch.tanh(self.aux_q_head(ag).squeeze(-1).float())
        return {
            "logits": masked_logits,
            "value": value,
            "wdl_logits": wdl_logits,
            "wdl_probs": wdl_probs,
            "margin": margin,
            "uncertainty": uncertainty,
            "moves_left": moves_left,
            "q_pred": q_pred,
        }

    def _forward_value_eager(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> torch.Tensor:
        """Value-only forward pass (skips policy_head & non-global final_norm; mathematically identical to forward()[1])."""
        tokens, _, _, _ = self._encode_tokens(
            global_feat, fighters, fighter_ids, actions, move_ids, history, history_ids
        )
        h = self.encoder(tokens)
        g_out = self.final_norm(h[:, 0, :])
        if self.dropout > 0.0 and self.training:
            g_out = nnF.dropout(g_out, p=self.dropout, training=True)
        return self._compute_value_from_g(g_out)

    def forward(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        if self._compiled_forward is not None and self._should_use_compiled(
            self._compiled_forward, int(global_feat.shape[0])
        ):
            if self._compile_cudagraphs:
                torch.compiler.cudagraph_mark_step_begin()
            out = self._compiled_forward(
                global_feat, fighters, fighter_ids, actions, move_ids, mask, history, history_ids
            )
            return (out[0].clone(), out[1].clone()) if self._compile_cudagraphs else out
        return self._forward_eager(
            global_feat, fighters, fighter_ids, actions, move_ids, mask, history, history_ids
        )

    def forward_value(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
        history: torch.Tensor | None = None,
        history_ids: torch.Tensor | None = None,
    ) -> torch.Tensor:
        if self._compiled_forward_value is not None and self._should_use_compiled(
            self._compiled_forward_value, int(global_feat.shape[0])
        ):
            if self._compile_cudagraphs:
                torch.compiler.cudagraph_mark_step_begin()
            out = self._compiled_forward_value(
                global_feat, fighters, fighter_ids, actions, move_ids, mask, history, history_ids
            )
            return out.clone() if self._compile_cudagraphs else out
        return self._forward_value_eager(
            global_feat, fighters, fighter_ids, actions, move_ids, mask, history, history_ids
        )

    def obs_to_tensors(
        self,
        obs: ObsBatch,
        device: torch.device,
        *,
        pin_memory: bool = False,
        keep_fp16: bool = False,
    ) -> tuple[torch.Tensor, ...]:
        nb = device.type == "cuda"
        use_pin = bool(pin_memory and nb)

        def _h2d(arr: np.ndarray, dtype: torch.dtype) -> torch.Tensor:
            t = torch.from_numpy(arr)
            if use_pin and not t.is_pinned():
                t = t.pin_memory()
            if t.dtype == dtype:
                return t.to(device=device, non_blocking=nb)
            if nb and t.is_floating_point() and dtype.is_floating_point:
                g = t.to(device=device, non_blocking=True)
                return g if (keep_fp16 and t.dtype == torch.float16) else g.to(dtype=dtype)
            return t.to(dtype=dtype).to(device=device, non_blocking=nb)

        g_np = obs.global_feat
        g_exp = int(self.config["global_dim"])
        if g_np.shape[-1] != g_exp:
            if g_np.shape[-1] > g_exp:
                g_np = g_np[..., :g_exp]
            else:
                pad = np.zeros((*g_np.shape[:-1], g_exp), dtype=np.float32)
                pad[..., : g_np.shape[-1]] = g_np
                g_np = pad
        f_np = obs.fighters
        f_exp = int(self.config["fighter_dim"])
        if f_np.shape[-1] != f_exp:
            if f_np.shape[-1] > f_exp:
                f_np = f_np[..., :f_exp]
            else:
                pad = np.zeros((*f_np.shape[:-1], f_exp), dtype=np.float32)
                pad[..., : f_np.shape[-1]] = f_np
                f_np = pad
        base = (
            _h2d(g_np, torch.float32),
            _h2d(f_np, torch.float32),
            _h2d(obs.fighter_ids, torch.long),
            _h2d(obs.actions, torch.float32),
            _h2d(obs.move_ids, torch.long),
            _h2d(obs.mask, torch.bool),
        )
        if not self.use_history:
            return base
        B = obs.global_feat.shape[0]
        if obs.history is not None and obs.history_ids is not None:
            h_t = _h2d(obs.history, torch.float32)
            hid_t = _h2d(obs.history_ids, torch.long)
        else:
            h_t = torch.zeros(B, self.history_len, self.history_dim, device=device, dtype=torch.float32)
            hid_t = torch.zeros(B, self.history_len, 4, device=device, dtype=torch.long)
        return base + (h_t, hid_t)

    def alloc_obs_buffers(
        self,
        n: int,
        device: torch.device,
        *,
        num_fighters: int,
        num_actions: int,
        obs_dtype: torch.dtype = torch.float32,
    ) -> tuple[torch.Tensor, ...]:
        """Pre-allocate persistent rollout observation tensors directly on `device`."""
        cfg = self.config
        base: tuple[torch.Tensor, ...] = (
            torch.empty((n, int(cfg["global_dim"])), dtype=obs_dtype, device=device),
            torch.empty((n, int(num_fighters), int(cfg["fighter_dim"])), dtype=obs_dtype, device=device),
            torch.empty((n, int(num_fighters)), dtype=torch.long, device=device),
            torch.empty((n, int(num_actions), int(cfg["action_dim"])), dtype=obs_dtype, device=device),
            torch.empty((n, int(num_actions)), dtype=torch.long, device=device),
            torch.empty((n, int(num_actions)), dtype=torch.bool, device=device),
        )
        if not self.use_history:
            return base
        return base + (
            torch.empty((n, self.history_len, self.history_dim), dtype=obs_dtype, device=device),
            torch.empty((n, self.history_len, 4), dtype=torch.long, device=device),
        )

    def copy_obs_into(
        self,
        obs: ObsBatch,
        dst: tuple[torch.Tensor, ...],
        start: int,
        device: torch.device,
    ) -> tuple[torch.Tensor, ...]:
        """Copy an `ObsBatch` directly into a slice of pre-allocated device buffers and return the views."""
        nb = device.type == "cuda"
        B = int(obs.global_feat.shape[0])
        end = start + B

        def _copy(dst_t: torch.Tensor, arr: np.ndarray, dtype: torch.dtype) -> torch.Tensor:
            view = dst_t[start:end]
            src = torch.from_numpy(arr)
            if src.dtype != view.dtype:
                # Only cast on CPU when dtype differs; when fp16->fp16 or fp32->fp32, zero CPU copy!
                if src.dtype != dtype:
                    src = src.to(dtype=dtype)
            view.copy_(src, non_blocking=nb)
            return view

        f_dt = dst[0].dtype
        g_np = obs.global_feat
        g_exp = int(self.config["global_dim"])
        if g_np.shape[-1] != g_exp:
            if g_np.shape[-1] > g_exp:
                g_np = np.ascontiguousarray(g_np[..., :g_exp])
            else:
                pad = np.zeros((*g_np.shape[:-1], g_exp), dtype=g_np.dtype)
                pad[..., : g_np.shape[-1]] = g_np
                g_np = pad
        f_np = obs.fighters
        f_exp = int(self.config["fighter_dim"])
        if f_np.shape[-1] != f_exp:
            if f_np.shape[-1] > f_exp:
                f_np = np.ascontiguousarray(f_np[..., :f_exp])
            else:
                pad = np.zeros((*f_np.shape[:-1], f_exp), dtype=f_np.dtype)
                pad[..., : f_np.shape[-1]] = f_np
                f_np = pad

        views: list[torch.Tensor] = [
            _copy(dst[0], g_np, f_dt),
            _copy(dst[1], f_np, f_dt),
            _copy(dst[2], obs.fighter_ids, torch.long),
            _copy(dst[3], obs.actions, f_dt),
            _copy(dst[4], obs.move_ids, torch.long),
            _copy(dst[5], obs.mask, torch.bool),
        ]
        if self.use_history:
            if obs.history is not None and obs.history_ids is not None:
                views.append(_copy(dst[6], obs.history, f_dt))
                views.append(_copy(dst[7], obs.history_ids, torch.long))
            else:
                h_v = dst[6][start:end]
                hid_v = dst[7][start:end]
                h_v.zero_()
                hid_v.zero_()
                views.extend([h_v, hid_v])
        return tuple(views)

    def copy_obs_pair_into(
        self,
        obs0: ObsBatch,
        obs1: ObsBatch | None,
        sp_idx_arr: np.ndarray | None,
        dst: tuple[torch.Tensor, ...],
        start: int,
        device: torch.device,
    ) -> tuple[torch.Tensor, ...]:
        """Zero-concat copy of `obs0` and optional `obs1[sp_idx_arr]` directly into `dst[start:start+B+n_sp]`."""
        B0 = int(obs0.global_feat.shape[0])
        self.copy_obs_into(obs0, dst, start, device)
        n_sp = int(len(sp_idx_arr)) if (obs1 is not None and sp_idx_arr is not None) else 0
        if n_sp > 0:
            assert obs1 is not None and sp_idx_arr is not None
            self.copy_obs_into(obs1.select(sp_idx_arr), dst, start + B0, device)
        end = start + B0 + n_sp
        return tuple(t[start:end] for t in dst)

    @torch.no_grad()
    def act_tensors(
        self,
        tensors: tuple[torch.Tensor, ...],
        *,
        deterministic: bool = False,
        use_amp: bool = False,
        return_probs: bool = True,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor | None]:
        if use_amp and tensors[0].device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, value = self.forward(*tensors)
        else:
            logits, value = self.forward(*tensors)
        dist = Categorical(logits=logits, validate_args=False)
        action = logits.argmax(dim=-1) if deterministic else dist.sample()
        log_prob = dist.log_prob(action)
        probs = dist.probs if return_probs else None
        return action, log_prob, value, probs

    @torch.no_grad()
    def act(
        self,
        obs: ObsBatch,
        device: torch.device,
        deterministic: bool = False,
        use_amp: bool = False,
        return_probs: bool = True,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor | None]:
        tensors = self.obs_to_tensors(obs, device, keep_fp16=(use_amp and device.type == "cuda"))
        return self.act_tensors(
            tensors, deterministic=deterministic, use_amp=use_amp, return_probs=return_probs
        )

    @torch.no_grad()
    def act_only_tensors(
        self,
        tensors: tuple[torch.Tensor, ...],
        *,
        deterministic: bool = False,
        use_amp: bool = False,
    ) -> torch.Tensor:
        if use_amp and tensors[0].device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, _ = self.forward(*tensors)
        else:
            logits, _ = self.forward(*tensors)
        if deterministic:
            return logits.argmax(dim=-1)
        return Categorical(logits=logits, validate_args=False).sample()

    @torch.no_grad()
    def act_only(
        self,
        obs: ObsBatch,
        device: torch.device,
        deterministic: bool = False,
        use_amp: bool = False,
    ) -> torch.Tensor:
        """Fast action-only forward pass (skips log_prob & probs for opponent/eval policies)."""
        tensors = self.obs_to_tensors(obs, device, keep_fp16=(use_amp and device.type == "cuda"))
        return self.act_only_tensors(tensors, deterministic=deterministic, use_amp=use_amp)

    @torch.no_grad()
    def value_only_tensors(
        self,
        tensors: tuple[torch.Tensor, ...],
        *,
        use_amp: bool = False,
    ) -> torch.Tensor:
        if use_amp and tensors[0].device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                return self.forward_value(*tensors)
        return self.forward_value(*tensors)

    @torch.no_grad()
    def value_only(
        self,
        obs: ObsBatch,
        device: torch.device,
        use_amp: bool = False,
    ) -> torch.Tensor:
        """Fast value-only forward pass (skips policy_head & Categorical for Privileged Critic)."""
        tensors = self.obs_to_tensors(obs, device, keep_fp16=(use_amp and device.type == "cuda"))
        return self.value_only_tensors(tensors, use_amp=use_amp)

    def evaluate_actions(
        self,
        tensors: tuple[torch.Tensor, ...],
        actions: torch.Tensor,
        use_amp: bool = False,
        return_logits: bool = False,
        return_log_probs: bool = False,
    ) -> tuple[torch.Tensor, ...]:
        if use_amp and tensors[0].device.type == "cuda":
            with torch.amp.autocast("cuda", dtype=torch.bfloat16):
                logits, value = self.forward(*tensors)
        else:
            logits, value = self.forward(*tensors)
        dist = Categorical(logits=logits, validate_args=False)
        if return_log_probs:
            return dist.log_prob(actions), dist.entropy(), value, dist.logits
        if return_logits:
            return dist.log_prob(actions), dist.entropy(), value, logits
        return dist.log_prob(actions), dist.entropy(), value


def export_onnx(model: SeerEntityTransformer, out_path: Path, team_size: int = 1) -> None:
    model_cpu = SeerEntityTransformer(**model.config)
    model_cpu.load_state_dict({k: v.detach().cpu() for k, v in model.state_dict().items()})
    model_cpu.eval()
    cfg = model.config
    n_f = 2 * max(1, team_size)
    n_a = 7 + team_size if team_size > 1 else 7
    dummy: tuple[torch.Tensor, ...] = (
        torch.zeros(1, cfg["global_dim"], dtype=torch.float32),
        torch.zeros(1, n_f, cfg["fighter_dim"], dtype=torch.float32),
        torch.zeros(1, n_f, dtype=torch.long),
        torch.zeros(1, n_a, cfg["action_dim"], dtype=torch.float32),
        torch.zeros(1, n_a, dtype=torch.long),
        torch.ones(1, n_a, dtype=torch.bool),
    )
    input_names = ["global_feat", "fighters", "fighter_ids", "actions", "move_ids", "mask"]
    dynamic_axes: dict[str, dict[int, str]] = {
        "global_feat": {0: "batch"},
        "fighters": {0: "batch", 1: "num_fighters"},
        "fighter_ids": {0: "batch", 1: "num_fighters"},
        "actions": {0: "batch", 1: "num_actions"},
        "move_ids": {0: "batch", 1: "num_actions"},
        "mask": {0: "batch", 1: "num_actions"},
        "logits": {0: "batch", 1: "num_actions"},
        "value": {0: "batch"},
    }
    if model_cpu.use_history:
        dummy = dummy + (
            torch.zeros(1, model_cpu.history_len, model_cpu.history_dim, dtype=torch.float32),
            torch.zeros(1, model_cpu.history_len, 4, dtype=torch.long),
        )
        input_names.extend(["history", "history_ids"])
        dynamic_axes["history"] = {0: "batch", 1: "history_len"}
        dynamic_axes["history_ids"] = {0: "batch", 1: "history_len"}
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model_cpu,
        dummy,
        str(out_path),
        input_names=input_names,
        output_names=["logits", "value"],
        dynamic_axes=dynamic_axes,
        opset_version=17,
        dynamo=False,
    )


def save_checkpoint(
    path: Path,
    model: SeerEntityTransformer,
    meta: dict[str, Any],
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"config": model.config, "state_dict": model.state_dict(), "meta": meta}, path)


def load_checkpoint(path: Path, device: torch.device) -> tuple[SeerEntityTransformer, dict[str, Any]]:
    ckpt = torch.load(path, map_location=device, weights_only=False)
    cfg = dict(ckpt["config"])
    sd = ckpt["state_dict"]
    # Backward compatibility: legacy checkpoints trained before BP slot_emb / history / V8 heads existed
    if "use_slot_emb" not in cfg and "slot_emb.weight" not in sd:
        cfg["use_slot_emb"] = False
    if "use_history" not in cfg and "history_proj.0.weight" not in sd:
        cfg["use_history"] = False
    if "use_v8_heads" not in cfg:
        cfg["use_v8_heads"] = ("wdl_head.0.weight" in sd)
    model = SeerEntityTransformer(**cfg).to(device)
    model.load_state_dict(sd)
    model.eval()
    return model, ckpt.get("meta", {})


def load_state_dict_compat(
    model: SeerEntityTransformer,
    src_state: dict[str, torch.Tensor],
    src_meta: dict[str, Any] | None = None,
    dst_meta: dict[str, Any] | None = None,
) -> list[str]:
    """Load weights into `model`, adapting expanded input feature columns or monster/move vocab tables.

    When both `src_meta` and `dst_meta` supply `monster_vocab` / `move_vocab` maps (raw ID -> embedding index),
    embedding rows are copied by raw game ID so inserting new species/moves preserves exact trained embeddings.
    """
    dst_state = model.state_dict()
    adapted: list[str] = []
    merged: dict[str, torch.Tensor] = {}
    vocab_key_by_weight = {
        "monster_emb.weight": "monster_vocab",
        "move_emb.weight": "move_vocab",
    }
    for k, dst_t in dst_state.items():
        if k not in src_state:
            merged[k] = dst_t
            adapted.append(f"{k} (init)")
            continue
        src_t = src_state[k].to(dst_t.device, dtype=dst_t.dtype)
        vocab_key = vocab_key_by_weight.get(k)
        src_vocab = (src_meta or {}).get(vocab_key) if vocab_key else None
        dst_vocab = (dst_meta or {}).get(vocab_key) if vocab_key else None
        if (
            vocab_key
            and isinstance(src_vocab, dict)
            and isinstance(dst_vocab, dict)
            and src_t.ndim == 2
            and src_t.shape[1] == dst_t.shape[1]
            and (src_t.shape[0] != dst_t.shape[0] or src_vocab != dst_vocab)
        ):
            buf = dst_t.clone()
            buf[0] = src_t[0]  # preserve padding/unknown row 0
            src_by_id = {str(raw_id): int(idx) for raw_id, idx in src_vocab.items()}
            copied = 0
            for raw_id, dst_idx in dst_vocab.items():
                di = int(dst_idx)
                si = src_by_id.get(str(raw_id))
                if si is not None and 0 <= si < src_t.shape[0] and 0 <= di < dst_t.shape[0]:
                    buf[di] = src_t[si]
                    copied += 1
            merged[k] = buf
            adapted.append(f"{k} ({src_t.shape[0]}->{dst_t.shape[0]}, remapped {copied})")
        elif src_t.shape == dst_t.shape:
            merged[k] = src_t
        elif (
            k in ("fighter_proj.0.weight", "global_proj.0.weight", "action_proj.0.weight")
            and src_t.ndim == 2
            and src_t.shape[0] == dst_t.shape[0]
            and src_t.shape[1] < dst_t.shape[1]
        ):
            buf = torch.zeros_like(dst_t)
            buf[:, : src_t.shape[1]] = src_t
            merged[k] = buf
            adapted.append(f"{k} ({src_t.shape[1]}->{dst_t.shape[1]})")
        elif (
            k in ("monster_emb.weight", "move_emb.weight")
            and src_t.ndim == 2
            and src_t.shape[1] == dst_t.shape[1]
            and src_t.shape[0] < dst_t.shape[0]
        ):
            buf = dst_t.clone()
            buf[: src_t.shape[0], :] = src_t
            merged[k] = buf
            adapted.append(f"{k} ({src_t.shape[0]}->{dst_t.shape[0]})")
        else:
            raise RuntimeError(f"Incompatible checkpoint tensor shape for {k}: {tuple(src_t.shape)} vs {tuple(dst_t.shape)}")
    model.load_state_dict(merged)
    return adapted
