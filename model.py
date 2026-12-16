"""Neural network architectures (Actor-Critic & ActionPointerNet) and versioned checkpointing for MyL."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import torch
import torch.nn as nn
from torch.distributions import Categorical

ARCHETYPES_V7: list[str] = ["caballero", "eterno", "faerie", "sacer_totem"]
STATE_DIM_V7 = 128
BELIEF_IN_DIM_V7 = 24
CAND_DIM_V7 = 36

CAND_ACTION_TYPES: list[str] = [
    "PASAR",
    "BAJAR_ORO",
    "JUGAR_MANO",
    "ACTIVAR_CAMPO",
    "USAR_CEMENTERIO",
    "USAR_DESTIERRO",
    "TUTOR_MAZO",
    "EQUIPAR",
    "ATACAR",
    "BLOQUEAR",
]
CAND_ZONES: list[str] = ["mano", "campo", "cementerio", "destierro", "mazo_tutor"]

ACTION_NAMES: dict[int, str] = {
    0: "Pasar",
    1: "Bajar Oro",
    2: "Jugar Carta",
    3: "Activar Habilidad",
    4: "Atacar",
    5: "Bloquear",
    6: "Equipar",
}
NUM_ACTIONS = len(ACTION_NAMES)
DEFAULT_INPUT_DIM = 128

ACTION_NAMES_V6: dict[int, str] = {
    0: "Pasar",
    1: "Bajar Oro",
    **{2 + s: f"Jugar Mano[{s}]" for s in range(5)},
    **{7 + s: f"Activar Aliado[{s}]" for s in range(5)},
    **{12 + s: f"Equipar Aliado[{s}]" for s in range(5)},
    **{17 + s: f"Atacar Aliado[{s}]" for s in range(5)},
    **{22 + s: f"Bloquear Aliado[{s}]" for s in range(5)},
}
NUM_ACTIONS_V6 = len(ACTION_NAMES_V6)
DEFAULT_INPUT_DIM_V6 = 148


class RedNeuronalCompetitivaV5(nn.Module):
    """Dense Actor-Critic MLP: input_dim -> [Linear -> LayerNorm -> GELU] x3 -> (policy_head, value_head)."""

    def __init__(
        self,
        input_dim: int = DEFAULT_INPUT_DIM,
        hidden_dim: int = 256,
        num_layers: int = 3,
        output_dim: int = NUM_ACTIONS,
    ) -> None:
        super().__init__()
        self.input_dim = input_dim
        self.hidden_dim = hidden_dim
        self.num_layers = num_layers
        self.output_dim = output_dim

        layers: list[nn.Module] = []
        in_features = input_dim
        for _ in range(num_layers):
            layers.append(nn.Linear(in_features, hidden_dim))
            layers.append(nn.LayerNorm(hidden_dim))
            layers.append(nn.GELU())
            in_features = hidden_dim

        self.backbone = nn.Sequential(*layers)
        self.policy_head = nn.Linear(hidden_dim, output_dim)
        self.value_head = nn.Linear(hidden_dim, 1)

    @staticmethod
    def apply_action_mask(logits: torch.Tensor, legal_mask: torch.Tensor | None) -> torch.Tensor:
        """Mask illegal actions with -1e9 before softmax/Categorical/argmax."""
        if legal_mask is None:
            return logits
        mask_bool = legal_mask.to(dtype=torch.bool, device=logits.device)
        return logits.masked_fill(~mask_bool, -1e9)

    def forward(
        self,
        x: torch.Tensor,
        legal_mask: torch.Tensor | None = None,
    ) -> torch.Tensor:
        """Return masked policy logits of shape (batch, output_dim)."""
        features = self.backbone(x)
        logits = self.policy_head(features)
        return self.apply_action_mask(logits, legal_mask)

    def forward_with_value(
        self,
        x: torch.Tensor,
        legal_mask: torch.Tensor | None = None,
    ) -> tuple[torch.Tensor, torch.Tensor]:
        """Return (masked_policy_logits, state_value)."""
        features = self.backbone(x)
        logits = self.apply_action_mask(self.policy_head(features), legal_mask)
        value = self.value_head(features).squeeze(-1)
        return logits, value

    def select_action(
        self,
        x: torch.Tensor,
        legal_mask: torch.Tensor | None = None,
        deterministic: bool = False,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Sample or pick argmax legal action; returns (action, log_prob, entropy, value)."""
        logits, value = self.forward_with_value(x, legal_mask=legal_mask)
        dist = Categorical(logits=logits)
        action = torch.argmax(logits, dim=-1) if deterministic else dist.sample()
        return action, dist.log_prob(action), dist.entropy(), value


# Backward-compatible alias
RedNeuronalCompetitiva = RedNeuronalCompetitivaV5


class ActionPointerNetV7(nn.Module):
    """PPO Actor-Critic Pointer Network over variable-length legal candidate actions."""

    def __init__(
        self,
        state_dim: int = STATE_DIM_V7,
        belief_in_dim: int = BELIEF_IN_DIM_V7,
        cand_dim: int = CAND_DIM_V7,
        hidden_dim: int = 256,
        belief_dim: int = 64,
        cand_emb_dim: int = 128,
        num_archetypes: int = len(ARCHETYPES_V7),
    ) -> None:
        super().__init__()
        self.state_dim = state_dim
        self.belief_in_dim = belief_in_dim
        self.cand_dim = cand_dim
        self.hidden_dim = hidden_dim
        self.belief_dim = belief_dim
        self.cand_emb_dim = cand_emb_dim
        self.num_archetypes = num_archetypes
        # Compatibility attributes for checkpoint metadata
        self.input_dim = state_dim
        self.num_layers = 2
        self.output_dim = len(CAND_ACTION_TYPES)

        self.state_encoder = nn.Sequential(
            nn.Linear(state_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
        )

        self.belief_encoder = nn.Sequential(
            nn.Linear(belief_in_dim, belief_dim),
            nn.LayerNorm(belief_dim),
            nn.GELU(),
        )
        self.opp_classifier = nn.Linear(belief_dim, num_archetypes)

        self.candidate_encoder = nn.Sequential(
            nn.Linear(cand_dim, cand_emb_dim),
            nn.LayerNorm(cand_emb_dim),
            nn.GELU(),
            nn.Linear(cand_emb_dim, cand_emb_dim),
            nn.LayerNorm(cand_emb_dim),
            nn.GELU(),
        )

        scorer_in = hidden_dim + belief_dim + cand_emb_dim
        self.pointer_scorer = nn.Sequential(
            nn.Linear(scorer_in, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 1),
        )

        self.value_head = nn.Sequential(
            nn.Linear(hidden_dim + belief_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 1),
        )

    def encode_context(
        self,
        state_vec: torch.Tensor,
        belief_vec: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """Return (state_ctx, belief_emb, opp_logits)."""
        state_ctx = self.state_encoder(state_vec)
        belief_emb = self.belief_encoder(belief_vec)
        opp_logits = self.opp_classifier(belief_emb)
        return state_ctx, belief_emb, opp_logits

    def forward_batched(
        self,
        state_vec: torch.Tensor,
        belief_vec: torch.Tensor,
        cand_mat: torch.Tensor,
        cand_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """
        Batched pointer forward pass.
        state_vec: (B, state_dim), belief_vec: (B, belief_in_dim)
        cand_mat: (B, K_max, cand_dim), cand_mask: (B, K_max) bool
        Returns: (masked_logits (B, K_max), value (B,), opp_logits (B, num_archetypes))
        """
        state_ctx, belief_emb, opp_logits = self.encode_context(state_vec, belief_vec)
        ctx = torch.cat([state_ctx, belief_emb], dim=-1)  # (B, hidden + belief)
        value = self.value_head(ctx).squeeze(-1)

        bsz, k_max, _ = cand_mat.shape
        cand_emb = self.candidate_encoder(cand_mat.view(bsz * k_max, self.cand_dim)).view(bsz, k_max, self.cand_emb_dim)
        ctx_exp = ctx.unsqueeze(1).expand(bsz, k_max, -1)
        pair = torch.cat([ctx_exp, cand_emb], dim=-1)
        scores = self.pointer_scorer(pair.view(bsz * k_max, -1)).view(bsz, k_max)
        scores = scores.masked_fill(~cand_mask.to(dtype=torch.bool, device=scores.device), -1e9)
        return scores, value, opp_logits

    def select_action(
        self,
        state_vec: torch.Tensor,
        belief_vec: torch.Tensor,
        cand_mat: torch.Tensor,
        deterministic: bool = False,
    ) -> tuple[int, float, float, float, torch.Tensor, torch.Tensor]:
        """Single-step selection for (1, state_dim), (1, belief_in_dim), (K, cand_dim)."""
        k_len = cand_mat.shape[0]
        mask = torch.ones((1, k_len), dtype=torch.bool, device=cand_mat.device)
        logits, value, opp_logits = self.forward_batched(state_vec, belief_vec, cand_mat.unsqueeze(0), mask)
        dist = Categorical(logits=logits.squeeze(0))
        act_t = torch.argmax(logits.squeeze(0), dim=-1) if deterministic else dist.sample()
        act_idx = int(act_t.item())
        probs = dist.probs
        return (
            act_idx,
            float(probs[act_idx].item()),
            float(dist.log_prob(act_t).item()),
            float(value.squeeze(0).item()),
            opp_logits.squeeze(0),
            probs,
        )


CAND_ACTION_TYPES_V8 = [
    "PASAR",
    "BAJAR_ORO",
    "JUGAR_MANO",
    "ACTIVAR_CAMPO",
    "USAR_CEMENTERIO",
    "USAR_DESTIERRO",
    "TUTOR_MAZO",
    "EQUIPAR",
    "ATACAR",
    "BLOQUEAR",
    "RESPUESTA_BLOQUEO",
    "DESCARTAR_MANO",
    "ELEGIR_PORTADOR",
    "DECISION_ACEPTAR",
    "DECISION_RECHAZAR",
    "ELEGIR_OBJETIVO",
    "ELEGIR_OPCION",
]
CAND_ZONES_V8 = ["mano", "campo", "cementerio", "destierro", "mazo_tutor", "sistema"]
THREAT_LABELS_V8 = ["masivo", "reventar_oros", "robo_combo", "aggro_presion"]
STATE_DIM_V8 = 128
BELIEF_IN_DIM_V8 = 32
CAND_DIM_V8 = 49
CARD_EMB_DIM_V8 = 32


class ActionPointerNetV8(nn.Module):
    """Nueva versión PPO Actor-Critic Pointer Network con Card Embeddings, OpponentBeliefHead y OpponentThreatHead."""

    def __init__(
        self,
        vocab_size: int = 1816,
        state_dim: int = STATE_DIM_V8,
        belief_in_dim: int = BELIEF_IN_DIM_V8,
        cand_dim: int = CAND_DIM_V8,
        card_emb_dim: int = CARD_EMB_DIM_V8,
        hidden_dim: int = 256,
        belief_dim: int = 64,
        cand_emb_dim: int = 128,
        num_archetypes: int = len(ARCHETYPES_V7),
        num_threats: int = len(THREAT_LABELS_V8),
    ) -> None:
        super().__init__()
        self.vocab_size = vocab_size
        self.state_dim = state_dim
        self.belief_in_dim = belief_in_dim
        self.cand_dim = cand_dim
        self.card_emb_dim = card_emb_dim
        self.hidden_dim = hidden_dim
        self.belief_dim = belief_dim
        self.cand_emb_dim = cand_emb_dim
        self.num_archetypes = num_archetypes
        self.num_threats = num_threats
        self.input_dim = state_dim
        self.num_layers = 2
        self.output_dim = len(CAND_ACTION_TYPES_V8)

        self.card_emb = nn.Embedding(vocab_size, card_emb_dim, padding_idx=0)

        # state_vec (128) + pooled hand_emb (32) + field_emb (32) + opp_rev_emb (32)
        self.state_encoder = nn.Sequential(
            nn.Linear(state_dim + card_emb_dim * 3, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
            nn.Linear(hidden_dim, hidden_dim),
            nn.LayerNorm(hidden_dim),
            nn.GELU(),
        )

        # belief_vec (32) + pooled opp_rev_emb (32)
        self.belief_encoder = nn.Sequential(
            nn.Linear(belief_in_dim + card_emb_dim, belief_dim),
            nn.LayerNorm(belief_dim),
            nn.GELU(),
            nn.Linear(belief_dim, belief_dim),
            nn.LayerNorm(belief_dim),
            nn.GELU(),
        )
        self.opp_classifier = nn.Linear(belief_dim, num_archetypes)
        self.threat_head = nn.Linear(belief_dim, num_threats)

        # cand_feats (40) + src_card_emb (32) + tgt_card_emb (32)
        self.candidate_encoder = nn.Sequential(
            nn.Linear(cand_dim + card_emb_dim * 2, cand_emb_dim),
            nn.LayerNorm(cand_emb_dim),
            nn.GELU(),
            nn.Linear(cand_emb_dim, cand_emb_dim),
            nn.LayerNorm(cand_emb_dim),
            nn.GELU(),
        )

        ctx_dim = hidden_dim + belief_dim + num_threats
        self.pointer_scorer = nn.Sequential(
            nn.Linear(ctx_dim + cand_emb_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 1),
        )
        self.value_head = nn.Sequential(
            nn.Linear(ctx_dim, 128),
            nn.LayerNorm(128),
            nn.GELU(),
            nn.Linear(128, 1),
        )

    def _pool_ids(self, ids: torch.Tensor) -> torch.Tensor:
        """Mean-pool non-zero card embeddings along dim=-1: (B, L) -> (B, card_emb_dim)."""
        emb = self.card_emb(ids.clamp(0, self.vocab_size - 1))
        mask = (ids > 0).unsqueeze(-1).float()
        denom = mask.sum(dim=1).clamp(min=1.0)
        return (emb * mask).sum(dim=1) / denom

    def forward_batched(
        self,
        state_vec: torch.Tensor,
        belief_vec: torch.Tensor,
        hand_ids: torch.Tensor,
        field_ids: torch.Tensor,
        opp_rev_ids: torch.Tensor,
        cand_mat: torch.Tensor,
        cand_src_ids: torch.Tensor,
        cand_tgt_ids: torch.Tensor,
        cand_mask: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        hand_emb = self._pool_ids(hand_ids)
        field_emb = self._pool_ids(field_ids)
        opp_rev_emb = self._pool_ids(opp_rev_ids)

        state_ctx = self.state_encoder(torch.cat([state_vec, hand_emb, field_emb, opp_rev_emb], dim=-1))
        belief_emb = self.belief_encoder(torch.cat([belief_vec, opp_rev_emb], dim=-1))
        opp_logits = self.opp_classifier(belief_emb)
        threat_logits = self.threat_head(belief_emb)
        threat_probs = torch.sigmoid(threat_logits)

        ctx = torch.cat([state_ctx, belief_emb, threat_probs], dim=-1)
        value = self.value_head(ctx).squeeze(-1)

        bsz, k_max, _ = cand_mat.shape
        src_emb = self.card_emb(cand_src_ids.clamp(0, self.vocab_size - 1))
        tgt_emb = self.card_emb(cand_tgt_ids.clamp(0, self.vocab_size - 1))
        cand_in = torch.cat([cand_mat, src_emb, tgt_emb], dim=-1)
        cand_emb = self.candidate_encoder(cand_in.view(bsz * k_max, -1)).view(bsz, k_max, self.cand_emb_dim)

        ctx_exp = ctx.unsqueeze(1).expand(bsz, k_max, -1)
        pair = torch.cat([ctx_exp, cand_emb], dim=-1)
        scores = self.pointer_scorer(pair.view(bsz * k_max, -1)).view(bsz, k_max)
        scores = scores.masked_fill(~cand_mask.to(dtype=torch.bool, device=scores.device), -1e9)
        return scores, value, opp_logits, threat_logits

    def select_action(
        self,
        state_vec: torch.Tensor,
        belief_vec: torch.Tensor,
        hand_ids: torch.Tensor,
        field_ids: torch.Tensor,
        opp_rev_ids: torch.Tensor,
        cand_mat: torch.Tensor,
        cand_src_ids: torch.Tensor,
        cand_tgt_ids: torch.Tensor,
        deterministic: bool = False,
    ) -> tuple[int, float, float, float, torch.Tensor, torch.Tensor, torch.Tensor]:
        k_len = cand_mat.shape[0]
        mask = torch.ones((1, k_len), dtype=torch.bool, device=cand_mat.device)
        logits, value, opp_logits, threat_logits = self.forward_batched(
            state_vec,
            belief_vec,
            hand_ids,
            field_ids,
            opp_rev_ids,
            cand_mat.unsqueeze(0),
            cand_src_ids.unsqueeze(0),
            cand_tgt_ids.unsqueeze(0),
            mask,
        )
        dist = Categorical(logits=logits.squeeze(0))
        act_t = torch.argmax(logits.squeeze(0), dim=-1) if deterministic else dist.sample()
        act_idx = int(act_t.item())
        probs = dist.probs
        return (
            act_idx,
            float(probs[act_idx].item()),
            float(dist.log_prob(act_t).item()),
            float(value.squeeze(0).item()),
            opp_logits.squeeze(0),
            torch.sigmoid(threat_logits.squeeze(0)),
            probs,
        )


def save_checkpoint(
    model: nn.Module,
    version: str,
    epoch: int,
    metrics: dict[str, Any] | None = None,
    checkpoints_dir: str | Path = "checkpoints",
    is_best: bool = False,
) -> tuple[Path, Path]:
    """Save versioned .pt weights and meta.json metadata (both root and checkpoints/<version>/latest.pt)."""
    ckpt_dir = Path(checkpoints_dir)
    ckpt_dir.mkdir(parents=True, exist_ok=True)

    safe_version = version.replace("/", "_").replace("\\", "_")
    pt_path = ckpt_dir / f"{safe_version}.pt"
    meta_path = ckpt_dir / f"{safe_version}.meta.json"

    version_dir = ckpt_dir / safe_version
    version_dir.mkdir(parents=True, exist_ok=True)

    if isinstance(model, ActionPointerNetV8):
        arch = {
            "vocab_size": model.vocab_size,
            "state_dim": model.state_dim,
            "belief_in_dim": model.belief_in_dim,
            "cand_dim": model.cand_dim,
            "card_emb_dim": model.card_emb_dim,
            "hidden_dim": model.hidden_dim,
            "belief_dim": model.belief_dim,
            "cand_emb_dim": model.cand_emb_dim,
            "num_archetypes": model.num_archetypes,
            "num_threats": model.num_threats,
        }
        model_class = "ActionPointerNetV8"
        action_names_map: dict[int, str] = {i: n for i, n in enumerate(CAND_ACTION_TYPES_V8)}
    elif isinstance(model, ActionPointerNetV7):
        arch = {
            "state_dim": model.state_dim,
            "belief_in_dim": model.belief_in_dim,
            "cand_dim": model.cand_dim,
            "hidden_dim": model.hidden_dim,
            "belief_dim": model.belief_dim,
            "cand_emb_dim": model.cand_emb_dim,
            "num_archetypes": model.num_archetypes,
        }
        model_class = "ActionPointerNetV7"
        action_names_map = {i: n for i, n in enumerate(CAND_ACTION_TYPES)}
    else:
        arch = {
            "input_dim": model.input_dim,
            "hidden_dim": model.hidden_dim,
            "num_layers": model.num_layers,
            "output_dim": model.output_dim,
        }
        model_class = "RedNeuronalCompetitivaV5"
        action_names_map = ACTION_NAMES_V6 if model.output_dim == NUM_ACTIONS_V6 else ACTION_NAMES

    payload = {
        "version": version,
        "epoch": epoch,
        "model_class": model_class,
        "activation": "gelu",
        "action_names": action_names_map,
        "architecture": arch,
        "state_dict": model.state_dict(),
    }
    torch.save(payload, pt_path)
    torch.save(payload, version_dir / "latest.pt")
    torch.save(payload, ckpt_dir / "latest.pt")
    if is_best:
        torch.save(payload, version_dir / "best.pt")

    meta = {
        "version": version,
        "epoch": epoch,
        "model_class": model_class,
        "activation": "gelu",
        "architecture": arch,
        "metrics": metrics or {},
        "pt_file": pt_path.name,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    meta_text = json.dumps(meta, indent=2, ensure_ascii=False)
    meta_path.write_text(meta_text, encoding="utf-8")
    (version_dir / "latest.meta.json").write_text(meta_text, encoding="utf-8")
    (ckpt_dir / "latest.meta.json").write_text(meta_text, encoding="utf-8")
    if is_best:
        (version_dir / "best.meta.json").write_text(meta_text, encoding="utf-8")
    return pt_path, meta_path


def load_checkpoint(
    pt_path: str | Path,
    device: str | torch.device = "cpu",
) -> tuple[nn.Module, dict[str, Any]]:
    """Load a model checkpoint from a .pt file."""
    payload = torch.load(pt_path, map_location=device, weights_only=False)
    arch = payload.get("architecture", {})
    if payload.get("model_class") == "ActionPointerNetV8" or "vocab_size" in arch:
        model: nn.Module = ActionPointerNetV8(
            vocab_size=arch.get("vocab_size", 1816),
            state_dim=arch.get("state_dim", STATE_DIM_V8),
            belief_in_dim=arch.get("belief_in_dim", BELIEF_IN_DIM_V8),
            cand_dim=arch.get("cand_dim", CAND_DIM_V8),
            card_emb_dim=arch.get("card_emb_dim", CARD_EMB_DIM_V8),
            hidden_dim=arch.get("hidden_dim", 256),
            belief_dim=arch.get("belief_dim", 64),
            cand_emb_dim=arch.get("cand_emb_dim", 128),
            num_archetypes=arch.get("num_archetypes", len(ARCHETYPES_V7)),
            num_threats=arch.get("num_threats", len(THREAT_LABELS_V8)),
        )
    elif payload.get("model_class") == "ActionPointerNetV7" or "cand_dim" in arch:
        model = ActionPointerNetV7(
            state_dim=arch.get("state_dim", STATE_DIM_V7),
            belief_in_dim=arch.get("belief_in_dim", BELIEF_IN_DIM_V7),
            cand_dim=arch.get("cand_dim", CAND_DIM_V7),
            hidden_dim=arch.get("hidden_dim", 256),
            belief_dim=arch.get("belief_dim", 64),
            cand_emb_dim=arch.get("cand_emb_dim", 128),
            num_archetypes=arch.get("num_archetypes", len(ARCHETYPES_V7)),
        )
    else:
        model = RedNeuronalCompetitivaV5(
            input_dim=arch.get("input_dim", DEFAULT_INPUT_DIM),
            hidden_dim=arch.get("hidden_dim", 256),
            num_layers=arch.get("num_layers", 3),
            output_dim=arch.get("output_dim", NUM_ACTIONS),
        )
    state_dict = payload.get("state_dict") or payload.get("model_state_dict") or payload
    model.load_state_dict(state_dict)
    model.to(device)
    return model, payload
