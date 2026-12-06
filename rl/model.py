"""Entity Transformer Policy-Value Network (AlphaDefect + Pokémon Metamon style).

Scales seamlessly from 1v1 (2 fighter tokens + 7 action tokens) to 6v6 (12 fighter tokens + 12 action tokens)
without changing model architecture or heads.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import torch
import torch.nn as nn
from torch.distributions import Categorical

from env import ObsBatch


class SeerEntityTransformer(nn.Module):
    def __init__(
        self,
        global_dim: int = 14,
        fighter_dim: int = 64,
        action_dim: int = 34,
        monster_vocab_size: int = 32,
        move_vocab_size: int = 128,
        d_model: int = 128,
        nhead: int = 4,
        num_layers: int = 4,
        dim_feedforward: int = 256,
    ):
        super().__init__()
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
        )
        self.global_proj = nn.Sequential(nn.Linear(global_dim, d_model), nn.LayerNorm(d_model), nn.GELU())
        self.fighter_proj = nn.Sequential(nn.Linear(fighter_dim, d_model), nn.LayerNorm(d_model), nn.GELU())
        self.action_proj = nn.Sequential(nn.Linear(action_dim, d_model), nn.LayerNorm(d_model), nn.GELU())

        self.monster_emb = nn.Embedding(monster_vocab_size, d_model, padding_idx=0)
        self.move_emb = nn.Embedding(move_vocab_size, d_model, padding_idx=0)
        # 0 = global, 1 = self fighter, 2 = foe fighter, 3 = action candidate
        self.type_emb = nn.Embedding(4, d_model)

        enc_layer = nn.TransformerEncoderLayer(
            d_model=d_model,
            nhead=nhead,
            dim_feedforward=dim_feedforward,
            dropout=0.0,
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
        self.value_head = nn.Sequential(
            nn.Linear(d_model, d_model),
            nn.GELU(),
            nn.Linear(d_model, 1),
        )

        self._init_weights()

    def _init_weights(self) -> None:
        for m in self.modules():
            if isinstance(m, nn.Linear):
                nn.init.orthogonal_(m.weight, gain=1.0)
                if m.bias is not None:
                    nn.init.zeros_(m.bias)
        nn.init.orthogonal_(self.policy_head[-1].weight, gain=0.01)
        nn.init.orthogonal_(self.value_head[-1].weight, gain=1.0)

    def forward(
        self,
        global_feat: torch.Tensor,
        fighters: torch.Tensor,
        fighter_ids: torch.Tensor,
        actions: torch.Tensor,
        move_ids: torch.Tensor,
        mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        B, F, _ = fighters.shape
        A = actions.shape[1]
        device = global_feat.device

        # Clamp IDs defensively so newly added monsters still embed safely as 0 (unknown)
        safe_fids = fighter_ids.clamp(0, self.monster_emb.num_embeddings - 1)
        safe_mids = move_ids.clamp(0, self.move_emb.num_embeddings - 1)

        g_tok = self.global_proj(global_feat).unsqueeze(1) + self.type_emb(
            torch.zeros((B, 1), dtype=torch.long, device=device)
        )
        # fighters[:, :, 0] == 1.0 indicates self side -> type 1, foe side -> type 2
        f_types = torch.where(fighters[:, :, 0] > 0.5, 1, 2).long()
        f_tok = self.fighter_proj(fighters) + self.monster_emb(safe_fids) + self.type_emb(f_types)

        a_tok = (
            self.action_proj(actions)
            + self.move_emb(safe_mids)
            + self.type_emb(torch.full((B, A), 3, dtype=torch.long, device=device))
        )

        tokens = torch.cat([g_tok, f_tok, a_tok], dim=1)  # [B, 1+F+A, d_model]
        h = self.final_norm(self.encoder(tokens))

        g_out = h[:, 0, :]            # [B, d_model]
        a_out = h[:, 1 + F:, :]       # [B, A, d_model]

        g_expand = g_out.unsqueeze(1).expand(-1, A, -1)
        logits = self.policy_head(torch.cat([a_out, g_expand], dim=-1)).squeeze(-1)  # [B, A]
        masked_logits = logits.masked_fill(~mask, -1e9)
        value = self.value_head(g_out).squeeze(-1)  # [B]
        return masked_logits, value

    def obs_to_tensors(self, obs: ObsBatch, device: torch.device) -> tuple[torch.Tensor, ...]:
        return (
            torch.as_tensor(obs.global_feat, dtype=torch.float32, device=device),
            torch.as_tensor(obs.fighters, dtype=torch.float32, device=device),
            torch.as_tensor(obs.fighter_ids, dtype=torch.long, device=device),
            torch.as_tensor(obs.actions, dtype=torch.float32, device=device),
            torch.as_tensor(obs.move_ids, dtype=torch.long, device=device),
            torch.as_tensor(obs.mask, dtype=torch.bool, device=device),
        )

    @torch.no_grad()
    def act(
        self, obs: ObsBatch, device: torch.device, deterministic: bool = False
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        logits, value = self.forward(*self.obs_to_tensors(obs, device))
        dist = Categorical(logits=logits)
        action = logits.argmax(dim=-1) if deterministic else dist.sample()
        log_prob = dist.log_prob(action)
        probs = dist.probs
        return action, log_prob, value, probs

    def evaluate_actions(
        self, tensors: tuple[torch.Tensor, ...], actions: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        logits, value = self.forward(*tensors)
        dist = Categorical(logits=logits)
        return dist.log_prob(actions), dist.entropy(), value


def export_onnx(model: SeerEntityTransformer, out_path: Path, team_size: int = 1) -> None:
    model_cpu = SeerEntityTransformer(**model.config)
    model_cpu.load_state_dict({k: v.detach().cpu() for k, v in model.state_dict().items()})
    model_cpu.eval()
    cfg = model.config
    n_f = 2 * max(1, team_size)
    n_a = 7 + team_size if team_size > 1 else 7
    dummy = (
        torch.zeros(1, cfg["global_dim"], dtype=torch.float32),
        torch.zeros(1, n_f, cfg["fighter_dim"], dtype=torch.float32),
        torch.zeros(1, n_f, dtype=torch.long),
        torch.zeros(1, n_a, cfg["action_dim"], dtype=torch.float32),
        torch.zeros(1, n_a, dtype=torch.long),
        torch.ones(1, n_a, dtype=torch.bool),
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model_cpu,
        dummy,
        str(out_path),
        input_names=["global_feat", "fighters", "fighter_ids", "actions", "move_ids", "mask"],
        output_names=["logits", "value"],
        dynamic_axes={
            "global_feat": {0: "batch"},
            "fighters": {0: "batch", 1: "num_fighters"},
            "fighter_ids": {0: "batch", 1: "num_fighters"},
            "actions": {0: "batch", 1: "num_actions"},
            "move_ids": {0: "batch", 1: "num_actions"},
            "mask": {0: "batch", 1: "num_actions"},
            "logits": {0: "batch", 1: "num_actions"},
            "value": {0: "batch"},
        },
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
    model = SeerEntityTransformer(**ckpt["config"]).to(device)
    model.load_state_dict(ckpt["state_dict"])
    model.eval()
    return model, ckpt.get("meta", {})
