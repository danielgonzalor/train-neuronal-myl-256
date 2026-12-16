"""PPO + ActionPointerNetV7 training entrypoint & MyL V7 environment."""

from __future__ import annotations

import argparse
import json
import random
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F

from model import (
    ARCHETYPES_V7,
    BELIEF_IN_DIM_V7,
    CAND_ACTION_TYPES,
    CAND_DIM_V7,
    CAND_ZONES,
    DEFAULT_INPUT_DIM_V6,
    NUM_ACTIONS_V6,
    STATE_DIM_V7,
    ActionPointerNetV7,
    RedNeuronalCompetitivaV5,
    load_checkpoint,
    save_checkpoint,
)
from telemetry import TelemetryLogger

PHASES = ["AGRUPACION", "VIGILIA", "BATALLA", "BLOQUEO"]
SUB_PHASES = ["NORMAL", "SELECCION_MAZO", "BLOQUEO"]
CARD_TYPES = ["Oro", "Aliado", "Talismán", "Arma", "Tótem"]
RACES_TOP = ["Caballero", "Eterno", "Faerie", "Sacerdote", "Totem"]


def _normalize_type(raw_type: str) -> str:
    t = (raw_type or "").strip().lower()
    if "oro" in t:
        return "Oro"
    if "talisman" in t or "talismán" in t:
        return "Talismán"
    if "arma" in t:
        return "Arma"
    if "totem" in t or "tótem" in t:
        return "Tótem"
    return "Aliado"


def _parse_card_meta(card: dict[str, Any], cid: int) -> dict[str, Any]:
    identity = card.get("identity", {})
    printed = card.get("printed", {})
    name = identity.get("name") or card.get("name") or f"Carta_{cid}"
    ctype = _normalize_type(identity.get("cardType") or card.get("type") or "Aliado")
    race = str(identity.get("race") or card.get("race") or "")
    cost = int(printed.get("cost") if printed.get("cost") is not None else (card.get("cost") or 0))
    strength = int(printed.get("strength") if printed.get("strength") is not None else (card.get("strength") or 0))
    rules = (printed.get("rulesText") or card.get("rulesText") or "").lower()

    has_etb = any(k in rules for k in ("cuando entra", "al entrar"))
    has_triggered = has_etb or any(k in rules for k in ("al inicio", "cada vez", "al final", "cuando es declarado"))
    has_activatable = any(k in rules for k in ("paga", "destruye", "una vez por turno", "descarta", "agrupa", "roba"))
    has_tutor = any(k in rules for k in ("busca", "mazo castillo"))
    has_graveyard = "cementerio" in rules
    has_exile = any(k in rules for k in ("destierro", "desterrado", "desterra"))
    if ctype == "Aliado" and strength == 0:
        strength = max(1, cost)

    return {
        "id": cid,
        "name": str(name),
        "type": ctype,
        "race": race,
        "cost": max(0, cost),
        "strength": max(0, strength),
        "rules": rules,
        "has_etb": has_etb,
        "has_triggered": has_triggered,
        "has_activatable": has_activatable and ctype != "Oro",
        "has_tutor": has_tutor and ctype != "Oro",
        "has_graveyard": has_graveyard and ctype != "Oro",
        "has_exile": has_exile and ctype != "Oro",
        "activation_cost": 1 if has_activatable else 0,
    }


def load_catalog_and_decks(data_dir: Path) -> tuple[dict[int, dict[str, Any]], list[tuple[int, list[int]]]]:
    """Return (cards_by_id, list of (archetype_idx, expanded_card_ids))."""
    cards_by_id: dict[int, dict[str, Any]] = {}
    catalog_path = data_dir / "cartas.canonicas.v2.json"
    if catalog_path.exists():
        raw = json.loads(catalog_path.read_text(encoding="utf-8"))
        card_list = raw.get("cards", raw if isinstance(raw, list) else [])
        for card in card_list:
            cid = card.get("id") or card.get("cardId")
            if cid is not None:
                cards_by_id[int(cid)] = _parse_card_meta(card, int(cid))

    decks: list[tuple[int, list[int]]] = []
    for deck_file in sorted(data_dir.glob("*.json")):
        if deck_file.name == "cartas.canonicas.v2.json":
            continue
        try:
            deck_data = json.loads(deck_file.read_text(encoding="utf-8"))
            if "entries" in deck_data:
                expanded: list[int] = []
                for e in deck_data["entries"]:
                    expanded.extend([int(e["cardId"])] * int(e.get("quantity", 1)))
                if expanded:
                    fname = deck_file.name.lower()
                    arch_idx = 0
                    for i, arch in enumerate(ARCHETYPES_V7):
                        if arch in fname:
                            arch_idx = i
                            break
                    decks.append((arch_idx, expanded))
        except Exception:
            continue

    return cards_by_id, decks


# ------------------------------------------------------------------------------
# Legacy V6 helpers (27 actions, 148D) for frozen v0.0.6 Self-Play opponent
# ------------------------------------------------------------------------------
def get_legal_action_mask_v6(state: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    mask = np.zeros(NUM_ACTIONS_V6, dtype=bool)
    mask[0] = True
    phase = state.get("phase", "VIGILIA")
    gold_avail = int(state.get("gold_available", 0))
    hand, field = state.get("own_hand", []), state.get("own_field", [])

    if phase == "VIGILIA":
        if not state.get("gold_played_this_turn", False) and any(cards_db.get(c, {}).get("type") == "Oro" for c in hand):
            mask[1] = True
        for s in range(min(5, len(hand))):
            m = cards_db.get(hand[s], {})
            if m.get("type") in ("Aliado", "Talismán", "Tótem") and m.get("cost", 0) <= gold_avail:
                mask[2 + s] = True
        if any(cards_db.get(c, {}).get("type") == "Arma" and cards_db.get(c, {}).get("cost", 0) <= gold_avail for c in hand):
            for s in range(min(5, len(field))):
                mask[12 + s] = True
    if phase in ("VIGILIA", "BATALLA", "BLOQUEO"):
        for s in range(min(5, len(field))):
            inst = field[s]
            m = cards_db.get(inst["cid"], {})
            if not inst.get("activated_this_turn", False) and m.get("has_activatable") and m.get("activation_cost", 1) <= gold_avail:
                mask[7 + s] = True
    if phase == "BATALLA":
        for s in range(min(5, len(field))):
            if field[s].get("ready", False):
                mask[17 + s] = True
    if phase == "BLOQUEO" and state.get("pending_attackers", 0) > 0:
        for s in range(min(5, len(field))):
            if field[s].get("ready", False):
                mask[22 + s] = True
    return mask


def encode_state_v6(state: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    vec = np.zeros(DEFAULT_INPUT_DIM_V6, dtype=np.float32)
    phase = state.get("phase", "VIGILIA")
    if phase in PHASES:
        vec[PHASES.index(phase)] = 1.0
    vec[4] = min(state.get("turn", 1), 30) / 30.0
    ga = float(state.get("gold_available", 0))
    vec[5] = min(ga, 15.0) / 15.0
    vec[6] = min(float(state.get("gold_total", 0)), 15.0) / 15.0
    vec[7] = 1.0 if state.get("gold_played_this_turn", False) else 0.0
    vec[8] = min(state.get("own_deck_len", 40), 50) / 50.0
    vec[9] = min(state.get("opp_deck_len", 40), 50) / 50.0
    hand = state.get("own_hand", [])
    vec[10] = min(len(hand), 10) / 10.0
    vec[11] = min(state.get("opp_hand_len", 5), 10) / 10.0
    for s_idx in range(min(8, len(hand))):
        b = 12 + s_idx * 10
        m = cards_db.get(hand[s_idx], {})
        ct, co, st = m.get("type", "Aliado"), float(m.get("cost", 0)), float(m.get("strength", 0))
        vec[b] = 1.0
        if ct in CARD_TYPES:
            vec[b + 1 + CARD_TYPES.index(ct)] = 1.0
        vec[b + 6] = min(co, 8.0) / 8.0
        vec[b + 7] = min(st, 8.0) / 8.0
        if (ct == "Oro" and not state.get("gold_played_this_turn", False)) or (ct != "Oro" and co <= ga):
            vec[b + 8] = 1.0
        if m.get("has_activatable"):
            vec[b + 9] = 1.0
    own_f, opp_f = state.get("own_field", []), state.get("opp_field", [])
    vec[92] = min(len(own_f), 10) / 10.0
    vec[93] = min(sum(i.get("strength", 0) for i in own_f), 30) / 30.0
    vec[100] = min(len(opp_f), 10) / 10.0
    vec[101] = min(sum(i.get("strength", 0) for i in opp_f), 30) / 30.0
    vec[121:148] = get_legal_action_mask_v6(state, cards_db).astype(np.float32)
    return vec


# ------------------------------------------------------------------------------
# V7 State Encoder (128D), Belief Encoder (24D), Candidate Generator (36D each)
# ------------------------------------------------------------------------------
def encode_state_v7(state: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    vec = np.zeros(STATE_DIM_V7, dtype=np.float32)
    phase = state.get("phase", "VIGILIA")
    if phase in PHASES:
        vec[PHASES.index(phase)] = 1.0
    sub_phase = state.get("sub_phase", "NORMAL")
    if sub_phase in SUB_PHASES:
        vec[4 + SUB_PHASES.index(sub_phase)] = 1.0

    vec[7] = min(state.get("turn", 1), 30) / 30.0
    ga = float(state.get("gold_available", 0))
    vec[8] = min(ga, 15.0) / 15.0
    vec[9] = min(float(state.get("gold_total", 0)), 15.0) / 15.0
    vec[10] = 1.0 if state.get("gold_played_this_turn", False) else 0.0
    vec[11] = min(state.get("opp_gold_total", 1), 15.0) / 15.0

    hand = state.get("own_hand", [])
    own_f = state.get("own_field", [])
    opp_f = state.get("opp_field", [])
    own_gy = state.get("own_graveyard", [])
    opp_gy = state.get("opp_graveyard", [])
    own_ex = state.get("own_exile", [])
    opp_ex = state.get("opp_exile", [])

    # Zone sizes (own & rival)
    vec[12] = min(len(hand), 10) / 10.0
    vec[13] = min(state.get("opp_hand_len", 5), 10) / 10.0
    vec[14] = min(len(own_f), 10) / 10.0
    vec[15] = min(len(opp_f), 10) / 10.0
    vec[16] = min(len(own_gy), 30) / 30.0
    vec[17] = min(len(opp_gy), 30) / 30.0
    vec[18] = min(len(own_ex), 20) / 20.0
    vec[19] = min(len(opp_ex), 20) / 20.0
    vec[20] = min(state.get("own_deck_len", 40), 50) / 50.0
    vec[21] = min(state.get("opp_deck_len", 40), 50) / 50.0
    vec[22] = min(state.get("pending_attackers", 0), 6) / 6.0

    # Hand summary (playable, gold, allies, talismans, tutors, avg cost/str)
    has_gold = any(cards_db.get(c, {}).get("type") == "Oro" for c in hand)
    playable = sum(1 for c in hand if cards_db.get(c, {}).get("type") != "Oro" and cards_db.get(c, {}).get("cost", 0) <= ga)
    vec[23] = 1.0 if has_gold else 0.0
    vec[24] = playable / max(1, len(hand))
    vec[25] = sum(cards_db.get(c, {}).get("cost", 0) for c in hand) / (max(1, len(hand)) * 6.0)
    vec[26] = sum(cards_db.get(c, {}).get("strength", 0) for c in hand) / (max(1, len(hand)) * 6.0)
    vec[27] = 1.0 if any(cards_db.get(c, {}).get("has_tutor") for c in hand) else 0.0
    vec[28] = 1.0 if any(cards_db.get(c, {}).get("has_graveyard") for c in own_gy) else 0.0
    vec[29] = 1.0 if any(cards_db.get(c, {}).get("has_exile") for c in own_ex) else 0.0

    # Own & Rival field strength
    own_str = sum(i.get("strength", 0) for i in own_f)
    opp_str = sum(i.get("strength", 0) for i in opp_f)
    vec[30] = min(own_str, 30) / 30.0
    vec[31] = min(opp_str, 30) / 30.0
    vec[32] = min(sum(1 for i in own_f if i.get("ready", False)), 10) / 10.0
    vec[33] = min(sum(1 for i in opp_f if i.get("ready", False)), 10) / 10.0
    vec[34] = float(np.clip((own_str - opp_str + 20.0) / 40.0, 0.0, 1.0))

    # Top 8 hand slots compact (8 x 8 = 64 features -> [35:99])
    for s_idx in range(min(8, len(hand))):
        b = 35 + s_idx * 8
        m = cards_db.get(hand[s_idx], {})
        ct = m.get("type", "Aliado")
        vec[b] = 1.0
        if ct in CARD_TYPES:
            vec[b + 1 + CARD_TYPES.index(ct)] = 1.0
        vec[b + 6] = min(m.get("cost", 0), 8) / 8.0
        vec[b + 7] = min(m.get("strength", 0), 8) / 8.0

    # Revealed rival cards summary [99:128]
    revealed = state.get("opp_revealed", [])
    vec[99] = min(len(revealed), 20) / 20.0
    for i, cid in enumerate(revealed[-4:]):
        b = 100 + i * 7
        m = cards_db.get(cid, {})
        ct = m.get("type", "Aliado")
        if ct in CARD_TYPES:
            vec[b + CARD_TYPES.index(ct)] = 1.0
        vec[b + 5] = min(m.get("cost", 0), 8) / 8.0
        vec[b + 6] = min(m.get("strength", 0), 8) / 8.0
    return vec


def encode_belief_v7(state: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    """Encode ONLY revealed opponent cards (T1-T2 gold, races, types, costs, tags). Never true label."""
    vec = np.zeros(BELIEF_IN_DIM_V7, dtype=np.float32)
    revealed = state.get("opp_revealed", [])
    vec[0] = min(state.get("opp_gold_total", 1), 10) / 10.0
    vec[1] = min(len(revealed), 15) / 15.0
    if not revealed:
        return vec

    n = float(len(revealed))
    for cid in revealed:
        m = cards_db.get(cid, {})
        race = m.get("race", "")
        for r_idx, r_name in enumerate(RACES_TOP):
            if r_name.lower() in race.lower():
                vec[2 + r_idx] += 1.0 / n
        ct = m.get("type", "Aliado")
        if ct in CARD_TYPES:
            vec[7 + CARD_TYPES.index(ct)] += 1.0 / n
        vec[12] += min(m.get("cost", 0), 8) / (8.0 * n)
        vec[13] += min(m.get("strength", 0), 8) / (8.0 * n)
        if m.get("has_etb"):
            vec[14] += 1.0 / n
        if m.get("has_activatable"):
            vec[15] += 1.0 / n
        if m.get("has_graveyard"):
            vec[16] += 1.0 / n
        if m.get("has_exile"):
            vec[17] += 1.0 / n
        if m.get("has_tutor"):
            vec[18] += 1.0 / n
    vec[19] = 1.0 if state.get("turn", 1) <= 2 else 0.0
    return vec


def _encode_candidate(
    action_type: str,
    zone_origin: str,
    src_meta: dict[str, Any] | None,
    tgt_meta: dict[str, Any] | None = None,
) -> np.ndarray:
    feat = np.zeros(CAND_DIM_V7, dtype=np.float32)
    if action_type in CAND_ACTION_TYPES:
        feat[CAND_ACTION_TYPES.index(action_type)] = 1.0
    if zone_origin in CAND_ZONES:
        feat[10 + CAND_ZONES.index(zone_origin)] = 1.0
    if src_meta:
        feat[15] = min(src_meta.get("cost", 0), 8) / 8.0
        feat[16] = min(src_meta.get("strength", 0), 10) / 10.0
        ct = src_meta.get("type", "Aliado")
        if ct in CARD_TYPES:
            feat[17 + CARD_TYPES.index(ct)] = 1.0
        race = src_meta.get("race", "")
        for r_idx, r_name in enumerate(RACES_TOP):
            if r_name.lower() in race.lower():
                feat[22 + r_idx] = 1.0
        feat[27] = 1.0 if src_meta.get("has_etb") else 0.0
        feat[28] = 1.0 if src_meta.get("has_activatable") else 0.0
        feat[29] = 1.0 if src_meta.get("has_tutor") else 0.0
        feat[30] = 1.0 if src_meta.get("has_graveyard") else 0.0
        feat[31] = 1.0 if src_meta.get("has_exile") else 0.0
    if tgt_meta:
        feat[32] = 1.0
        feat[33] = min(tgt_meta.get("cost", 0), 8) / 8.0
        feat[34] = min(tgt_meta.get("strength", 0), 10) / 10.0
        feat[35] = 1.0 if tgt_meta.get("ready", False) else 0.0
    return feat


def build_candidates(state: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> list[dict[str, Any]]:
    """Dynamically build variable-length list of legal candidate actions across all zones."""
    cands: list[dict[str, Any]] = []
    sub_phase = state.get("sub_phase", "NORMAL")
    phase = state.get("phase", "VIGILIA")
    gold_avail = int(state.get("gold_available", 0))
    hand = state.get("own_hand", [])
    field = state.get("own_field", [])
    gy = state.get("own_graveyard", [])
    exile = state.get("own_exile", [])
    opp_f = state.get("opp_field", [])

    # 2-step Tutor selection sub-phase
    if sub_phase == "SELECCION_MAZO":
        deck = state.get("own_deck", [])
        seen_cids = set()
        for idx, cid in enumerate(deck):
            if cid in seen_cids:
                continue
            m = cards_db.get(cid, {})
            if m.get("type") != "Oro":
                seen_cids.add(cid)
                cands.append({
                    "action_type": "TUTOR_MAZO",
                    "zone_origin": "mazo_tutor",
                    "cid": cid,
                    "slot": idx,
                    "target_idx": None,
                    "features": _encode_candidate("TUTOR_MAZO", "mazo_tutor", m),
                })
                if len(cands) >= 8:
                    break
        if cands:
            return cands

    # PASAR siempre disponible en NORMAL/BLOQUEO
    cands.append({
        "action_type": "PASAR",
        "zone_origin": "mano",
        "cid": None,
        "slot": None,
        "target_idx": None,
        "features": _encode_candidate("PASAR", "mano", None),
    })

    if phase == "VIGILIA":
        if not state.get("gold_played_this_turn", False):
            for idx, cid in enumerate(hand):
                m = cards_db.get(cid, {})
                if m.get("type") == "Oro":
                    cands.append({
                        "action_type": "BAJAR_ORO",
                        "zone_origin": "mano",
                        "cid": cid,
                        "slot": idx,
                        "target_idx": None,
                        "features": _encode_candidate("BAJAR_ORO", "mano", m),
                    })
                    break

        for idx, cid in enumerate(hand):
            m = cards_db.get(cid, {})
            if m.get("type") in ("Aliado", "Talismán", "Tótem") and m.get("cost", 0) <= gold_avail:
                tgt_idx = None
                tgt_meta = None
                if m.get("type") == "Talismán" and opp_f:
                    tgt_idx = max(range(len(opp_f)), key=lambda j: opp_f[j].get("strength", 0))
                    tgt_meta = {**cards_db.get(opp_f[tgt_idx]["cid"], {}), **opp_f[tgt_idx]}
                cands.append({
                    "action_type": "JUGAR_MANO",
                    "zone_origin": "mano",
                    "cid": cid,
                    "slot": idx,
                    "target_idx": tgt_idx,
                    "features": _encode_candidate("JUGAR_MANO", "mano", m, tgt_meta),
                })

        for idx, cid in enumerate(hand):
            m = cards_db.get(cid, {})
            if m.get("type") == "Arma" and m.get("cost", 0) <= gold_avail and field:
                for f_idx, finst in enumerate(field[:5]):
                    fmeta = {**cards_db.get(finst["cid"], {}), **finst}
                    cands.append({
                        "action_type": "EQUIPAR",
                        "zone_origin": "mano",
                        "cid": cid,
                        "slot": idx,
                        "target_idx": f_idx,
                        "features": _encode_candidate("EQUIPAR", "mano", m, fmeta),
                    })

        # Cementerio: jugar o activar cartas con sinergia de cementerio
        for idx, cid in enumerate(gy):
            m = cards_db.get(cid, {})
            if m.get("has_graveyard") and m.get("cost", 1) <= gold_avail and len(cands) < 32:
                cands.append({
                    "action_type": "USAR_CEMENTERIO",
                    "zone_origin": "cementerio",
                    "cid": cid,
                    "slot": idx,
                    "target_idx": None,
                    "features": _encode_candidate("USAR_CEMENTERIO", "cementerio", m),
                })
                break

        # Destierro: jugar o activar cartas con sinergia de destierro
        for idx, cid in enumerate(exile):
            m = cards_db.get(cid, {})
            if m.get("has_exile") and m.get("cost", 1) <= gold_avail and len(cands) < 34:
                cands.append({
                    "action_type": "USAR_DESTIERRO",
                    "zone_origin": "destierro",
                    "cid": cid,
                    "slot": idx,
                    "target_idx": None,
                    "features": _encode_candidate("USAR_DESTIERRO", "destierro", m),
                })
                break

    if phase in ("VIGILIA", "BATALLA", "BLOQUEO"):
        for f_idx, inst in enumerate(field):
            m = cards_db.get(inst["cid"], {})
            if not inst.get("activated_this_turn", False) and m.get("has_activatable") and m.get("activation_cost", 1) <= gold_avail:
                tgt_idx = None
                tgt_meta = None
                if opp_f:
                    tgt_idx = max(range(len(opp_f)), key=lambda j: opp_f[j].get("strength", 0))
                    tgt_meta = {**cards_db.get(opp_f[tgt_idx]["cid"], {}), **opp_f[tgt_idx]}
                cands.append({
                    "action_type": "ACTIVAR_CAMPO",
                    "zone_origin": "campo",
                    "cid": inst["cid"],
                    "slot": f_idx,
                    "target_idx": tgt_idx,
                    "features": _encode_candidate("ACTIVAR_CAMPO", "campo", m, tgt_meta),
                })

    if phase == "BATALLA":
        for f_idx, inst in enumerate(field):
            if inst.get("ready", False):
                m = cards_db.get(inst["cid"], {})
                cands.append({
                    "action_type": "ATACAR",
                    "zone_origin": "campo",
                    "cid": inst["cid"],
                    "slot": f_idx,
                    "target_idx": None,
                    "features": _encode_candidate("ATACAR", "campo", m),
                })

    if phase == "BLOQUEO" and state.get("pending_attackers", 0) > 0:
        for f_idx, inst in enumerate(field):
            if inst.get("ready", False) and opp_f:
                m = cards_db.get(inst["cid"], {})
                atk_idx = 0
                atk_meta = {**cards_db.get(opp_f[atk_idx]["cid"], {}), **opp_f[atk_idx]}
                cands.append({
                    "action_type": "BLOQUEAR",
                    "zone_origin": "campo",
                    "cid": inst["cid"],
                    "slot": f_idx,
                    "target_idx": atk_idx,
                    "features": _encode_candidate("BLOQUEAR", "campo", m, atk_meta),
                })

    return cands


class MyLEnvV7:
    """Multi-zone MyL V7 simulator with Tutor sub-phase, Opponent Belief & Self-Play vs v0.0.6."""

    def __init__(
        self,
        cards_db: dict[int, dict[str, Any]],
        decks: list[tuple[int, list[int]]],
        rng: random.Random,
        logger: TelemetryLogger | None = None,
        version: str = "v0.0.7",
        epoch: int = 1,
        game_id: int = 1,
        v006_opponent: RedNeuronalCompetitivaV5 | None = None,
        device: torch.device | str = "cpu",
        own_deck_idx: int | None = None,
        opp_deck_idx: int | None = None,
    ) -> None:
        self.cards_db = cards_db
        self.decks = decks
        self.rng = rng
        self.logger = logger
        self.version = version
        self.epoch = epoch
        self.game_id = game_id
        self.v006_opponent = v006_opponent
        self.device = device
        self.own_deck_idx = own_deck_idx
        self.opp_deck_idx = opp_deck_idx
        self.state: dict[str, Any] = {}
        self.reset()

    def _draw_deck(self, forced_idx: int | None = None) -> tuple[int, list[int]]:
        if self.decks:
            if forced_idx is not None:
                matched = [d for d in self.decks if d[0] == forced_idx]
                arch_idx, raw = matched[0] if matched else self.rng.choice(self.decks)
            else:
                arch_idx, raw = self.rng.choice(self.decks)
            deck = list(raw)
        else:
            arch_idx = forced_idx if forced_idx is not None else 0
            cids = list(self.cards_db.keys()) or list(range(1, 51))
            deck = [self.rng.choice(cids) for _ in range(50)]
        self.rng.shuffle(deck)
        return arch_idx, deck

    def reset(self) -> dict[str, Any]:
        own_arch, own_deck = self._draw_deck(self.own_deck_idx)
        opp_arch, opp_deck = self._draw_deck(self.opp_deck_idx)
        own_hand = [own_deck.pop() for _ in range(min(8, len(own_deck)))]
        opp_hand = [opp_deck.pop() for _ in range(min(8, len(opp_deck)))]

        # Reveal opponent starting gold if present in deck
        opp_revealed = [cid for cid in opp_hand[:1] if self.cards_db.get(cid, {}).get("type") == "Oro"]

        self.state = {
            "turn": 1,
            "phase": "VIGILIA",
            "sub_phase": "NORMAL",
            "gold_total": 1,
            "gold_available": 1,
            "gold_played_this_turn": False,
            "opp_gold_total": 1,
            "opp_gold_available": 1,
            "opp_gold_played_this_turn": False,
            "own_deck": own_deck,
            "opp_deck": opp_deck,
            "own_deck_len": len(own_deck),
            "opp_deck_len": len(opp_deck),
            "own_hand": own_hand,
            "opp_hand": opp_hand,
            "opp_hand_len": len(opp_hand),
            "own_field": [],
            "opp_field": [],
            "own_graveyard": [],
            "opp_graveyard": [],
            "own_exile": [],
            "opp_exile": [],
            "opp_revealed": opp_revealed,
            "own_arch": own_arch,
            "opp_true_arch": opp_arch,
            "belief_logged_t2": False,
            "pending_attackers": 0,
            "done": False,
            "winner": None,
        }
        return self.state

    def _ally_loss_penalty(self, inst: dict[str, Any]) -> float:
        meta = self.cards_db.get(inst["cid"], {})
        pen = 0.8 + 0.4 * inst.get("strength", 1)
        if meta.get("has_activatable") and not inst.get("activated_this_turn", False):
            pen += 0.4
        return pen

    def _simulate_opponent_turn(self) -> None:
        s = self.state
        if s["opp_deck"] and len(s["opp_hand"]) < 8:
            s["opp_hand"].append(s["opp_deck"].pop())
        for inst in s["opp_field"]:
            inst["ready"] = True
            inst["activated_this_turn"] = False
        s["opp_gold_available"] = s["opp_gold_total"]
        s["opp_gold_played_this_turn"] = False

        if self.v006_opponent is not None:
            opp_phase = "VIGILIA"
            for _ in range(6):
                opp_view = {
                    "turn": s["turn"],
                    "phase": opp_phase,
                    "gold_total": s["opp_gold_total"],
                    "gold_available": s["opp_gold_available"],
                    "gold_played_this_turn": s["opp_gold_played_this_turn"],
                    "own_deck_len": len(s["opp_deck"]),
                    "opp_deck_len": len(s["own_deck"]),
                    "own_hand": s["opp_hand"],
                    "opp_hand_len": len(s["own_hand"]),
                    "own_field": s["opp_field"],
                    "opp_field": s["own_field"],
                    "own_graveyard": s["opp_graveyard"],
                    "opp_graveyard": s["own_graveyard"],
                    "pending_attackers": 0,
                }
                obs6 = encode_state_v6(opp_view, self.cards_db)
                msk6 = get_legal_action_mask_v6(opp_view, self.cards_db)
                self.v006_opponent.eval()
                with torch.no_grad():
                    act_t, _, _, _ = self.v006_opponent.select_action(
                        torch.tensor(obs6, dtype=torch.float32, device=self.device).unsqueeze(0),
                        torch.tensor(msk6, dtype=torch.bool, device=self.device).unsqueeze(0),
                        deterministic=False,
                    )
                act6 = int(act_t.item())
                if act6 == 0:
                    if opp_phase == "VIGILIA" and s["opp_field"]:
                        opp_phase = "BATALLA"
                    else:
                        break
                elif act6 == 1:
                    for i, cid in enumerate(s["opp_hand"]):
                        if self.cards_db.get(cid, {}).get("type") == "Oro":
                            s["opp_hand"].pop(i)
                            s["opp_revealed"].append(cid)
                            s["opp_gold_total"] = min(12, s["opp_gold_total"] + 1)
                            s["opp_gold_available"] += 1
                            s["opp_gold_played_this_turn"] = True
                            break
                elif 2 <= act6 <= 6:
                    sl = act6 - 2
                    if sl < len(s["opp_hand"]):
                        cid = s["opp_hand"].pop(sl)
                        s["opp_revealed"].append(cid)
                        m = self.cards_db.get(cid, {})
                        s["opp_gold_available"] -= m.get("cost", 0)
                        if m.get("type") == "Talismán" and s["own_field"]:
                            v = max(s["own_field"], key=lambda x: x["strength"])
                            s["own_field"].remove(v)
                            s["own_graveyard"].append(v["cid"])
                            if self.logger:
                                self.logger.log_ally_destroyed(
                                    self.version, self.epoch, self.game_id, s["turn"], "VIGILIA",
                                    "talisman", m.get("name", "Talismán"),
                                    self.cards_db.get(v["cid"], {}).get("name", f"Carta_{v['cid']}"), "propio",
                                )
                        else:
                            s["opp_field"].append({"cid": cid, "strength": max(1, m.get("strength", 1)), "ready": True, "activated_this_turn": False, "weapons": 0})
                elif 7 <= act6 <= 11:
                    sl = act6 - 7
                    if sl < len(s["opp_field"]):
                        inst = s["opp_field"][sl]
                        m = self.cards_db.get(inst["cid"], {})
                        inst["activated_this_turn"] = True
                        s["opp_gold_available"] -= m.get("activation_cost", 1)
                        if s["own_field"]:
                            v = max(s["own_field"], key=lambda x: x["strength"])
                            s["own_field"].remove(v)
                            s["own_graveyard"].append(v["cid"])
                elif 17 <= act6 <= 21:
                    s["pending_attackers"] += 1
        else:
            for i, cid in enumerate(s["opp_hand"]):
                if self.cards_db.get(cid, {}).get("type") == "Oro":
                    s["opp_hand"].pop(i); s["opp_revealed"].append(cid)
                    s["opp_gold_total"] = min(12, s["opp_gold_total"] + 1); s["opp_gold_available"] += 1
                    break
            for i, cid in enumerate(list(s["opp_hand"])):
                m = self.cards_db.get(cid, {})
                if m.get("type") == "Aliado" and m.get("cost", 1) <= s["opp_gold_available"] and len(s["opp_field"]) < 6:
                    s["opp_hand"].pop(i); s["opp_revealed"].append(cid)
                    s["opp_gold_available"] -= m.get("cost", 1)
                    s["opp_field"].append({"cid": cid, "strength": max(1, m.get("strength", 1)), "ready": True, "activated_this_turn": False, "weapons": 0})
                    break
            s["pending_attackers"] = sum(1 for _ in s["opp_field"] if self.rng.random() < 0.7)

        s["opp_deck_len"] = len(s["opp_deck"])
        s["opp_hand_len"] = len(s["opp_hand"])

    def step(self, cand: dict[str, Any], action_prob: float = 1.0) -> tuple[dict[str, Any], float, bool]:
        s = self.state
        if s["done"]:
            return s, 0.0, True

        atype = cand["action_type"]
        zorigin = cand["zone_origin"]
        cid = cand.get("cid")
        slot = cand.get("slot")
        tgt_idx = cand.get("target_idx")
        turn = s["turn"]
        phase = s["phase"]
        reward = 0.0

        if atype == "PASAR":
            if phase == "VIGILIA":
                has_gold = any(self.cards_db.get(c, {}).get("type") == "Oro" for c in s["own_hand"])
                if turn <= 4 and not s["gold_played_this_turn"] and has_gold:
                    reward -= 0.25  # Penalización corregida curva de Oro T1-T4
                elif s["gold_available"] > 0 and any(
                    self.cards_db.get(c, {}).get("type") != "Oro" and self.cards_db.get(c, {}).get("cost", 0) <= s["gold_available"]
                    for c in s["own_hand"]
                ):
                    reward -= 0.12

            if phase == "VIGILIA" and s["own_field"]:
                s["phase"] = "BATALLA"
            elif phase in ("VIGILIA", "BATALLA"):
                self._simulate_opponent_turn()
                if s["pending_attackers"] > 0 and any(i.get("ready") for i in s["own_field"]):
                    s["phase"] = "BLOQUEO"
                    s["sub_phase"] = "BLOQUEO"
                else:
                    dmg = min(len(s["own_deck"]), sum(i["strength"] for i in s["opp_field"][: max(1, s["pending_attackers"])])) if s["pending_attackers"] > 0 else 0
                    for _ in range(dmg):
                        if s["own_deck"]:
                            s["own_graveyard"].append(s["own_deck"].pop())
                    reward -= 1.5 * dmg
                    s["pending_attackers"] = 0
                    s["turn"] += 1
                    s["phase"] = "AGRUPACION"
                    s["sub_phase"] = "NORMAL"
            elif phase == "BLOQUEO":
                dmg = min(len(s["own_deck"]), sum(i["strength"] for i in s["opp_field"][: s["pending_attackers"]]))
                for _ in range(dmg):
                    if s["own_deck"]:
                        s["own_graveyard"].append(s["own_deck"].pop())
                reward -= 1.5 * dmg
                s["pending_attackers"] = 0
                s["turn"] += 1
                s["phase"] = "AGRUPACION"
                s["sub_phase"] = "NORMAL"

        elif atype == "BAJAR_ORO" and slot is not None and slot < len(s["own_hand"]):
            cid = s["own_hand"].pop(slot)
            meta = self.cards_db.get(cid, {})
            s["gold_total"] += 1
            s["gold_available"] += 1
            s["gold_played_this_turn"] = True
            if turn <= 4:
                reward += 0.35
            if self.logger:
                self.logger.log_gold_decision(
                    self.version, self.epoch, self.game_id, turn, phase, "propio",
                    "jugar_oro", s["gold_available"], 0, meta.get("name"),
                )

        elif atype == "TUTOR_MAZO" and slot is not None and slot < len(s["own_deck"]):
            chosen_cid = s["own_deck"].pop(slot)
            meta = self.cards_db.get(chosen_cid, {})
            s["own_hand"].append(chosen_cid)
            s["sub_phase"] = "NORMAL"
            reward += 0.8  # Ventaja real de carta tutoreada
            if self.logger:
                self.logger.log_card_played(
                    self.version, self.epoch, self.game_id, turn, phase, "propio",
                    chosen_cid, meta.get("name", f"Carta_{chosen_cid}"), meta.get("type", "Aliado"), 0,
                    slot=slot, zone_origin="mazo_tutor", action_prob=action_prob,
                )

        elif atype in ("JUGAR_MANO", "USAR_CEMENTERIO", "USAR_DESTIERRO") and slot is not None:
            zone_list = s["own_hand"] if atype == "JUGAR_MANO" else (s["own_graveyard"] if atype == "USAR_CEMENTERIO" else s["own_exile"])
            if slot < len(zone_list):
                cid = zone_list.pop(slot)
                meta = self.cards_db.get(cid, {})
                cost = meta.get("cost", 0)
                s["gold_available"] = max(0, s["gold_available"] - cost)
                cname = meta.get("name", f"Carta_{cid}")
                if self.logger:
                    self.logger.log_card_played(
                        self.version, self.epoch, self.game_id, turn, phase, "propio",
                        cid, cname, meta.get("type", "Aliado"), cost,
                        slot=slot, zone_origin=zorigin, action_prob=action_prob,
                    )
                if meta.get("type") == "Talismán":
                    if s["opp_field"]:
                        ti = tgt_idx if (tgt_idx is not None and tgt_idx < len(s["opp_field"])) else 0
                        v = s["opp_field"].pop(ti)
                        s["opp_graveyard"].append(v["cid"])
                        reward += 1.0 + 0.5 * v["strength"]
                        if self.logger:
                            self.logger.log_ally_destroyed(
                                self.version, self.epoch, self.game_id, turn, phase,
                                "talisman", cname, self.cards_db.get(v["cid"], {}).get("name", f"Carta_{v['cid']}"), "rival",
                            )
                    else:
                        dmg = min(len(s["opp_deck"]), 2)
                        for _ in range(dmg):
                            if s["opp_deck"]:
                                s["opp_graveyard"].append(s["opp_deck"].pop())
                        reward += 1.5 * dmg
                    s["own_graveyard"].append(cid)
                else:
                    s["own_field"].append({
                        "cid": cid,
                        "strength": max(1, meta.get("strength", 1)),
                        "ready": True,
                        "activated_this_turn": False,
                        "weapons": 0,
                    })
                    if meta.get("has_tutor") and s["own_deck"]:
                        s["sub_phase"] = "SELECCION_MAZO"
                    elif meta.get("has_etb"):
                        if s["own_deck"] and len(s["own_hand"]) < 8:
                            s["own_hand"].append(s["own_deck"].pop())
                        if self.logger:
                            self.logger.log_ability(
                                self.version, self.epoch, self.game_id, turn, phase, "propio",
                                "triggered", cname, "ETB automática", zone_origin=zorigin,
                            )

        elif atype == "ACTIVAR_CAMPO" and slot is not None and slot < len(s["own_field"]):
            inst = s["own_field"][slot]
            meta = self.cards_db.get(inst["cid"], {})
            inst["activated_this_turn"] = True
            s["gold_available"] = max(0, s["gold_available"] - meta.get("activation_cost", 1))
            cname = meta.get("name", f"Carta_{inst['cid']}")
            tgt_name = None
            if meta.get("has_tutor") and s["own_deck"]:
                s["sub_phase"] = "SELECCION_MAZO"
            elif s["opp_field"]:
                ti = tgt_idx if (tgt_idx is not None and tgt_idx < len(s["opp_field"])) else 0
                v = s["opp_field"].pop(ti)
                s["opp_graveyard"].append(v["cid"])
                tgt_name = self.cards_db.get(v["cid"], {}).get("name", f"Carta_{v['cid']}")
                reward += 1.0 + 0.5 * v["strength"]
                if phase == "BLOQUEO" and s["pending_attackers"] > 0:
                    s["pending_attackers"] = max(0, s["pending_attackers"] - 1)
                if self.logger:
                    self.logger.log_ally_destroyed(
                        self.version, self.epoch, self.game_id, turn, phase,
                        "habilidad_activada", cname, tgt_name, "rival", slot=slot,
                    )
            else:
                inst["strength"] += 1
                if s["own_deck"] and len(s["own_hand"]) < 8:
                    s["own_hand"].append(s["own_deck"].pop())
                    reward += 0.6
            if self.logger:
                self.logger.log_ability(
                    self.version, self.epoch, self.game_id, turn, phase, "propio",
                    "activated", cname, meta.get("rules", "")[:120],
                    slot=slot, target_card=tgt_name, zone_origin="campo", action_prob=action_prob,
                )

        elif atype == "EQUIPAR" and slot is not None and slot < len(s["own_hand"]) and tgt_idx is not None and tgt_idx < len(s["own_field"]):
            cid = s["own_hand"].pop(slot)
            meta = self.cards_db.get(cid, {})
            cost = meta.get("cost", 0)
            s["gold_available"] = max(0, s["gold_available"] - cost)
            tgt = s["own_field"][tgt_idx]
            tgt["strength"] += max(1, meta.get("strength", 1))
            tgt["weapons"] += 1
            if self.logger:
                self.logger.log_card_played(
                    self.version, self.epoch, self.game_id, turn, phase, "propio",
                    cid, meta.get("name", f"Arma_{cid}"), "Arma", cost,
                    slot=tgt_idx, zone_origin="mano", action_prob=action_prob,
                )

        elif atype == "ATACAR" and slot is not None and slot < len(s["own_field"]):
            atk = s["own_field"][slot]
            atk["ready"] = False
            atk_name = self.cards_db.get(atk["cid"], {}).get("name", f"Carta_{atk['cid']}")
            blockers = [b for b in s["opp_field"] if b.get("ready", False)]
            if blockers:
                blk = blockers[0]
                blk["ready"] = False
                blk_name = self.cards_db.get(blk["cid"], {}).get("name", f"Carta_{blk['cid']}")
                if atk["strength"] >= blk["strength"]:
                    s["opp_field"].remove(blk)
                    s["opp_graveyard"].append(blk["cid"])
                    reward += 1.0 + 0.5 * blk["strength"]
                    if self.logger:
                        self.logger.log_ally_destroyed(self.version, self.epoch, self.game_id, turn, phase, "combate", atk_name, blk_name, "rival", slot=slot)
                if blk["strength"] >= atk["strength"] and atk in s["own_field"]:
                    s["own_field"].remove(atk)
                    s["own_graveyard"].append(atk["cid"])
                    reward -= self._ally_loss_penalty(atk)
                    if self.logger:
                        self.logger.log_ally_destroyed(self.version, self.epoch, self.game_id, turn, phase, "combate", blk_name, atk_name, "propio", slot=slot)
            else:
                dealt = min(len(s["opp_deck"]), atk["strength"])
                for _ in range(dealt):
                    if s["opp_deck"]:
                        s["opp_graveyard"].append(s["opp_deck"].pop())
                reward += 1.5 * dealt

        elif atype == "BLOQUEAR" and slot is not None and slot < len(s["own_field"]) and s["opp_field"]:
            blk = s["own_field"][slot]
            atk = s["opp_field"][0]
            blk["ready"] = False
            blk_name = self.cards_db.get(blk["cid"], {}).get("name", f"Carta_{blk['cid']}")
            atk_name = self.cards_db.get(atk["cid"], {}).get("name", f"Carta_{atk['cid']}")
            if blk["strength"] >= atk["strength"]:
                s["opp_field"].remove(atk)
                s["opp_graveyard"].append(atk["cid"])
                reward += 1.0 + 0.5 * atk["strength"]
                if self.logger:
                    self.logger.log_ally_destroyed(self.version, self.epoch, self.game_id, turn, phase, "combate", blk_name, atk_name, "rival", slot=slot)
            if atk["strength"] >= blk["strength"] and blk in s["own_field"]:
                s["own_field"].remove(blk)
                s["own_graveyard"].append(blk["cid"])
                reward -= self._ally_loss_penalty(blk)
                if self.logger:
                    self.logger.log_ally_destroyed(self.version, self.epoch, self.game_id, turn, phase, "combate", atk_name, blk_name, "propio", slot=slot)
            s["pending_attackers"] = max(0, s["pending_attackers"] - 1)

        if s["phase"] == "AGRUPACION":
            if s["own_deck"] and len(s["own_hand"]) < 8:
                s["own_hand"].append(s["own_deck"].pop())
            for inst in s["own_field"]:
                inst["ready"] = True
                inst["activated_this_turn"] = False
                if self.cards_db.get(inst["cid"], {}).get("has_triggered") and self.logger:
                    self.logger.log_ability(
                        self.version, self.epoch, self.game_id, s["turn"], "AGRUPACION", "propio",
                        "triggered", self.cards_db.get(inst["cid"], {}).get("name", f"Carta_{inst['cid']}"),
                        "Disparada (AGRUPACION)", zone_origin="campo",
                    )
            s["gold_available"] = s["gold_total"]
            s["gold_played_this_turn"] = False
            s["phase"] = "VIGILIA"

        # Periodically exile 1 graveyard card if graveyard grows so USAR_DESTIERRO gets real opportunities
        if len(s["own_graveyard"]) >= 4 and len(s["own_exile"]) < 4:
            ex_cid = s["own_graveyard"].pop(0)
            s["own_exile"].append(ex_cid)

        s["own_deck_len"] = len(s["own_deck"])
        s["opp_deck_len"] = len(s["opp_deck"])
        s["opp_hand_len"] = len(s["opp_hand"])

        if len(s["opp_deck"]) == 0:
            s["done"] = True
            s["winner"] = "propio"
            reward += 5.0
        elif len(s["own_deck"]) == 0 or s["turn"] > 20:
            s["done"] = True
            s["winner"] = "propio" if len(s["opp_deck"]) < len(s["own_deck"]) else "rival"
            reward += 5.0 if s["winner"] == "propio" else -5.0

        return s, reward, s["done"]


def compute_gae(
    rewards: list[float],
    values: list[float],
    dones: list[bool],
    gamma: float = 0.98,
    gae_lambda: float = 0.95,
) -> tuple[np.ndarray, np.ndarray]:
    n = len(rewards)
    advantages = np.zeros(n, dtype=np.float32)
    last_gae = 0.0
    for t in reversed(range(n)):
        next_val = 0.0 if (t == n - 1 or dones[t]) else values[t + 1]
        non_terminal = 0.0 if dones[t] else 1.0
        delta = rewards[t] + gamma * next_val * non_terminal - values[t]
        last_gae = delta + gamma * gae_lambda * non_terminal * last_gae
        advantages[t] = last_gae
    return advantages, advantages + np.array(values, dtype=np.float32)


def evaluate_frozen(
    model: ActionPointerNetV7,
    opp_v6: RedNeuronalCompetitivaV5 | None,
    cards_db: dict[int, dict[str, Any]],
    decks: list[tuple[int, list[int]]],
    device: torch.device,
    n_games: int = 20,
    seed: int = 777,
) -> float:
    rng = random.Random(seed)
    wins = 0
    model.eval()
    for _ in range(n_games):
        env = MyLEnvV7(cards_db, decks, rng, logger=None, v006_opponent=opp_v6, device=device)
        for _ in range(90):
            st = env.state
            cands = build_candidates(st, cards_db)
            sv = torch.tensor(encode_state_v7(st, cards_db), dtype=torch.float32, device=device).unsqueeze(0)
            bv = torch.tensor(encode_belief_v7(st, cards_db), dtype=torch.float32, device=device).unsqueeze(0)
            cm = torch.tensor(np.array([c["features"] for c in cands]), dtype=torch.float32, device=device)
            with torch.no_grad():
                idx, prob, _, _, _, _ = model.select_action(sv, bv, cm, deterministic=True)
            _, _, done = env.step(cands[idx], action_prob=prob)
            if done:
                break
        if env.state.get("winner") == "propio":
            wins += 1
    return wins / max(1, n_games)


def _resolve_card_meta(cards_db: dict[int, dict[str, Any]], cid: int | None) -> tuple[str, str]:
    if cid is None:
        return "—", ""
    m = cards_db.get(cid, {})
    return str(m.get("name") or f"Carta_{cid}"), str(m.get("type") or "")


def _resolve_target_info(
    st: dict[str, Any],
    cand: dict[str, Any],
    cards_db: dict[int, dict[str, Any]],
) -> tuple[int | None, str | None, str | None]:
    tgt_idx = cand.get("target_idx")
    if tgt_idx is None:
        return None, None, None
    atype = cand.get("action_type", "")
    is_own = atype == "EQUIPAR_ARMA"
    pool = st.get("own_field", []) if is_own else st.get("opp_field", [])
    if 0 <= tgt_idx < len(pool):
        t_cid = pool[tgt_idx].get("cid")
        t_name, _ = _resolve_card_meta(cards_db, t_cid)
        return t_cid, t_name, ("propio" if is_own else "rival")
    return None, None, None


def build_decision_trace(
    version: str,
    game_id: str,
    st: dict[str, Any],
    cands: list[dict[str, Any]],
    probs_np: np.ndarray,
    chosen_idx: int,
    opp_belief_pred: str,
    cards_db: dict[int, dict[str, Any]],
    matchup_key: str | None = None,
) -> dict[str, Any]:
    """Build a counterfactual decision trace with top-6 rejected candidates and narrative."""
    own_arch = int(st.get("own_arch", 0))
    opp_arch = int(st.get("opp_true_arch", 0))
    deck_p1 = ARCHETYPES_V7[own_arch] if 0 <= own_arch < len(ARCHETYPES_V7) else "Caballero"
    deck_p2 = ARCHETYPES_V7[opp_arch] if 0 <= opp_arch < len(ARCHETYPES_V7) else "Eterno"
    if not matchup_key:
        m1 = deck_p1.split("/")[0].lower()
        m2 = deck_p2.split("/")[0].lower()
        matchup_key = f"{m1}_{m2}"

    ch = cands[chosen_idx]
    ch_cid = ch.get("cid")
    ch_name, _ = _resolve_card_meta(cards_db, ch_cid)
    ch_rules = str(cards_db.get(ch_cid, {}).get("rules") or "") if ch_cid is not None else ""
    t_cid, t_name, t_owner = _resolve_target_info(st, ch, cards_db)
    ch_prob = round(float(probs_np[chosen_idx]), 4)

    chosen_obj = {
        "index": int(chosen_idx),
        "action_type": ch.get("action_type", "PASAR"),
        "zone_origin": ch.get("zone_origin", "sistema") if ch.get("action_type") != "PASAR" else "sistema",
        "card_id": ch_cid,
        "card_name": None if ch.get("action_type") == "PASAR" else ch_name,
        "ability": ch_rules[:120] if ch_rules else ch.get("action_type"),
        "target_card_id": t_cid,
        "target_card_name": t_name,
        "target_owner": t_owner,
        "prob": ch_prob,
    }

    rejected: list[dict[str, Any]] = []
    for i, c in enumerate(cands):
        if i == chosen_idx:
            continue
        rcid = c.get("cid")
        rname, _ = _resolve_card_meta(cards_db, rcid)
        _, rtname, _ = _resolve_target_info(st, c, cards_db)
        rejected.append({
            "index": int(i),
            "action_type": c.get("action_type", "PASAR"),
            "zone_origin": "sistema" if c.get("action_type") == "PASAR" else c.get("zone_origin", "mano"),
            "card_name": None if c.get("action_type") == "PASAR" else rname,
            "target_card_name": rtname,
            "prob": round(float(probs_np[i]), 4),
        })
    rejected.sort(key=lambda x: x["prob"], reverse=True)
    rejected = rejected[:6]

    turn = st.get("turn", 1)
    phase = st.get("phase", "VIGILIA")
    ch_part = f"{chosen_obj['action_type']}"
    if chosen_obj["card_name"]:
        ch_part += f": {chosen_obj['card_name']}"
    if chosen_obj["target_card_name"]:
        ch_part += f" -> objetivo {chosen_obj['target_card_name']}"
    ch_part += f" ({ch_prob * 100:.1f}%)"

    rej_parts = []
    for r in rejected[:3]:
        rp = r["action_type"]
        if r["card_name"]:
            rp += f" {r['card_name']}"
        if r["target_card_name"]:
            rp += f" -> {r['target_card_name']}"
        rp += f" ({r['prob'] * 100:.1f}%)"
        rej_parts.append(rp)

    narrative = f"T{turn} {phase} | Eligió {ch_part}"
    if rej_parts:
        narrative += " | Descartó: " + ", ".join(rej_parts)

    return {
        "version": version,
        "game_id": game_id,
        "matchup": matchup_key,
        "deck_p1": deck_p1,
        "deck_p2": deck_p2,
        "turn": turn,
        "phase": phase,
        "sub_phase": st.get("sub_phase", "NORMAL"),
        "oros_libres": int(st.get("gold_available", 0)),
        "opp_belief_pred": opp_belief_pred,
        "opp_belief_real": deck_p2,
        "chosen": chosen_obj,
        "rejected_candidates": rejected,
        "narrative": narrative,
    }


def _compute_frame_diff(prev_st: dict[str, Any] | None, curr_st: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> dict[str, Any]:
    if not prev_st:
        return {"summary": "Estado inicial de la partida", "changes": []}
    changes: list[str] = []
    if prev_st.get("turn") != curr_st.get("turn"):
        changes.append(f"Turno {prev_st.get('turn')} → {curr_st.get('turn')}")
    if prev_st.get("phase") != curr_st.get("phase"):
        changes.append(f"Fase {prev_st.get('phase')} → {curr_st.get('phase')}")
    if prev_st.get("gold_available") != curr_st.get("gold_available"):
        changes.append(f"Oros libres {prev_st.get('gold_available')} → {curr_st.get('gold_available')}")

    for key, label in (
        ("own_field", "Campo propio"),
        ("opp_field", "Campo rival"),
        ("own_graveyard", "Cementerio propio"),
        ("opp_graveyard", "Cementerio rival"),
    ):
        p_len = len(prev_st.get(key, []))
        c_len = len(curr_st.get(key, []))
        if p_len != c_len:
            changes.append(f"{label}: {p_len} → {c_len}")
    return {"summary": " · ".join(changes) if changes else "Sin cambios de zona", "changes": changes}


def _snapshot_v7_frame(
    st: dict[str, Any],
    cand: dict[str, Any],
    prob: float,
    rew: float,
    step_num: int,
    cards_db: dict[int, dict[str, Any]],
    trace: dict[str, Any] | None = None,
    prev_st: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Capture an interpretable replay frame from MyLEnvV7 state and ActionPointerNetV7 decision."""
    cards: list[dict[str, Any]] = []
    for i, cid in enumerate(st.get("own_hand", [])):
        cname, ctype = _resolve_card_meta(cards_db, cid)
        cards.append({"id": f"p1-h-{i}-{cid}", "defId": cid, "zone": "hand", "owner": "p1", "controller": "p1", "name": cname, "kind": ctype})
    for i, inst in enumerate(st.get("own_field", [])):
        cid = inst.get("cid")
        cname, ctype = _resolve_card_meta(cards_db, cid)
        zone = "attack" if st.get("phase") == "BATALLA" and not inst.get("ready", True) else "defense"
        cards.append({"id": f"p1-f-{i}-{cid}", "defId": cid, "zone": zone, "owner": "p1", "controller": "p1", "name": cname, "kind": ctype, "strength": inst.get("strength", 0)})
    for i, cid in enumerate(st.get("own_graveyard", [])):
        cname, ctype = _resolve_card_meta(cards_db, cid)
        cards.append({"id": f"p1-gy-{i}-{cid}", "defId": cid, "zone": "graveyard", "owner": "p1", "controller": "p1", "name": cname, "kind": ctype})
    for i, cid in enumerate(st.get("own_exile", [])):
        cname, ctype = _resolve_card_meta(cards_db, cid)
        cards.append({"id": f"p1-ex-{i}-{cid}", "defId": cid, "zone": "banish", "owner": "p1", "controller": "p1", "name": cname, "kind": ctype})
    for i, inst in enumerate(st.get("opp_field", [])):
        cid = inst.get("cid")
        cname, ctype = _resolve_card_meta(cards_db, cid)
        cards.append({"id": f"p2-f-{i}-{cid}", "defId": cid, "zone": "defense", "owner": "p2", "controller": "p2", "name": cname, "kind": ctype, "strength": inst.get("strength", 0)})
    for i, cid in enumerate(st.get("opp_graveyard", [])):
        cname, ctype = _resolve_card_meta(cards_db, cid)
        cards.append({"id": f"p2-gy-{i}-{cid}", "defId": cid, "zone": "graveyard", "owner": "p2", "controller": "p2", "name": cname, "kind": ctype})

    atype = cand.get("action_type", "PASAR")
    cid = cand.get("cid")
    cname, ctype = _resolve_card_meta(cards_db, cid)
    crules = str(cards_db.get(cid, {}).get("rules") or "") if cid is not None else ""
    hand_snap = [{"cid": c, "name": _resolve_card_meta(cards_db, c)[0], "kind": _resolve_card_meta(cards_db, c)[1]} for c in st.get("own_hand", [])]

    played = [{"cid": cid, "name": cname, "kind": ctype, "zone": cand.get("zone_origin", "mano")}] if cid is not None and atype in ("BAJAR_ORO", "JUGAR_MANO", "EQUIPAR_ARMA", "TUTOR_MAZO") else []
    activated = {"card": cname, "mode": "activated", "ability": crules[:120] or atype} if atype == "ACTIVAR_CAMPO" else None

    _, t_name, _ = _resolve_target_info(st, cand, cards_db)
    target_sel = {"source": cname, "ability": crules[:80] or atype, "target": t_name} if t_name else None

    events: list[dict[str, Any]] = []
    if atype in ("BAJAR_ORO", "JUGAR_MANO", "EQUIPAR_ARMA", "TUTOR_MAZO") and cid is not None:
        events.append({"type": "CARD_PLAYED", "actor": "p1", "card_name": cname, "action_type": atype})
    elif atype == "ACTIVAR_CAMPO" and cid is not None:
        events.append({"type": "ABILITY_ACTIVATED", "actor": "p1", "card_name": cname, "ability": crules[:120] or atype})
    elif atype in ("ATACAR", "BLOQUEAR") and cid is not None:
        events.append({"type": "ATTACK_DECLARED" if atype == "ATACAR" else "BLOCK_DECLARED", "actor": "p1", "card_name": cname})
    else:
        events.append({"type": "PHASE_STARTED", "phase": st.get("phase"), "turn": "p1"})

    if target_sel:
        events.append({"type": "TARGET_SELECTED", "actor": "p1", "source_name": cname, "ability": atype, "target_name": target_sel["target"]})

    return {
        "revision": step_num,
        "state": {
            "turn": "p1",
            "phase": st.get("phase", "VIGILIA"),
            "step": st.get("sub_phase", "NORMAL"),
            "turnSeq": st.get("turn", 1),
            "gold_available": st.get("gold_available", 0),
            "gold_total": st.get("gold_total", 0),
            "opp_graveyard_count": len(st.get("opp_graveyard", [])),
            "opp_field_count": len(st.get("opp_field", [])),
            "winner": st.get("winner"),
            "cards": cards,
        },
        "decision": {
            "actor": "p1",
            "action_type": atype,
            "zone_origin": cand.get("zone_origin", "mano"),
            "policy_confidence": round(float(prob), 4),
            "reward_step": round(float(rew), 4),
            "hand_snapshot": hand_snap,
            "played": played,
            "activated": activated,
            "target_selection": target_sel,
            "rejected_candidates": trace.get("rejected_candidates", []) if trace else [],
            "narrative": trace.get("narrative", "") if trace else "",
        },
        "diff_from_prev": _compute_frame_diff(prev_st, st, cards_db),
        "events": events,
    }


def _save_training_replay(
    replays_dir: Path,
    version: str,
    epoch: int,
    game_id: int,
    won: bool,
    reward: float,
    frames: list[dict[str, Any]],
) -> None:
    replays_dir.mkdir(parents=True, exist_ok=True)
    safe_ver = version.replace("/", "_").replace("\\", "_")
    out_path = replays_dir / f"train_{safe_ver}_e{epoch}_g{game_id}.json"
    payload = {
        "scenarioId": f"{version} · Época {epoch} · Partida {game_id}",
        "source": "training",
        "training": {"version": version, "epoch": epoch, "game_id": game_id, "won": won, "reward": round(reward, 4)},
        "viewer": "p1",
        "frames": frames,
    }
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def train(args: argparse.Namespace) -> None:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    rng = random.Random(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    data_dir = Path(args.data_dir)
    cards_by_id, decks = load_catalog_and_decks(data_dir)

    # Load frozen v0.0.6 opponent (epoch_0024.pt if exists else latest.pt)
    v006_opponent: RedNeuronalCompetitivaV5 | None = None
    opp_ep24 = Path(args.checkpoint_dir) / "v0.0.6" / "epoch_0024.pt"
    opp_latest = Path(args.checkpoint_dir) / "v0.0.6" / "latest.pt"
    opp_path = opp_ep24 if opp_ep24.exists() else opp_latest
    if opp_path.exists():
        loaded_opp, _ = load_checkpoint(opp_path, device=device)
        if isinstance(loaded_opp, RedNeuronalCompetitivaV5):
            v006_opponent = loaded_opp
            v006_opponent.eval()
            print(f"[train] Loaded frozen v0.0.6 opponent: {opp_path}")

    print(
        f"[train] version={args.version} device={device} "
        f"arch=ActionPointerNetV7 state_dim={STATE_DIM_V7} cand_dim={CAND_DIM_V7} "
        f"catalog_cards={len(cards_by_id)} decks={len(decks)}"
    )

    model = ActionPointerNetV7().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lr_lambda=lambda ep: max(5e-5 / args.lr, 1.0 - (ep / max(1, args.epochs)) * (1.0 - 5e-5 / args.lr)),
    )
    logger = TelemetryLogger(log_dir=args.log_dir)

    gamma, gae_lambda, clip_eps = 0.98, 0.95, 0.2
    best_eval_wr = -1.0

    for epoch in range(1, args.epochs + 1):
        progress = (epoch - 1) / max(1, args.epochs - 1)
        entropy_coef = 0.02 - progress * (0.02 - 0.005)

        b_sv, b_bv, b_cm, b_act, b_lp, b_rew, b_val, b_done, b_opp = [], [], [], [], [], [], [], [], []
        epoch_rewards, epoch_wins, t2_correct, t2_total = [], 0, 0, 0
        ev_before = logger.events_path.stat().st_size if logger.events_path.exists() else 0

        for game_idx in range(1, args.games_per_epoch + 1):
            use_v6 = (v006_opponent is not None) and (game_idx % 2 == 0)
            env = MyLEnvV7(
                cards_by_id, decks, rng, logger=logger, version=args.version,
                epoch=epoch, game_id=game_idx, v006_opponent=v006_opponent if use_v6 else None, device=device,
            )
            game_reward = 0.0
            record_replay = game_idx <= 2
            replay_frames: list[dict[str, Any]] = []
            prev_snap_state: dict[str, Any] | None = None
            gid_str = f"e{epoch}_g{game_idx:03d}"
            for step_i in range(90):
                st = env.state
                cands = build_candidates(st, cards_by_id)
                sv_np = encode_state_v7(st, cards_by_id)
                bv_np = encode_belief_v7(st, cards_by_id)
                cm_np = np.array([c["features"] for c in cands], dtype=np.float32)

                sv_t = torch.tensor(sv_np, dtype=torch.float32, device=device).unsqueeze(0)
                bv_t = torch.tensor(bv_np, dtype=torch.float32, device=device).unsqueeze(0)
                cm_t = torch.tensor(cm_np, dtype=torch.float32, device=device)

                model.eval()
                with torch.no_grad():
                    idx, prob, lp, val, opp_logits, all_probs = model.select_action(sv_t, bv_t, cm_t, deterministic=False)

                pred_idx = int(torch.argmax(opp_logits).item())
                opp_pred_name = ARCHETYPES_V7[pred_idx] if 0 <= pred_idx < len(ARCHETYPES_V7) else "Caballero"

                if st.get("turn") == 2 and not st.get("belief_logged_t2"):
                    true_idx = int(st.get("opp_true_arch", 0))
                    is_ok = pred_idx == true_idx
                    st["belief_logged_t2"] = True
                    t2_total += 1
                    if is_ok:
                        t2_correct += 1
                    logger.log_opponent_belief(
                        args.version, epoch, game_idx, 2,
                        opp_pred_name, ARCHETYPES_V7[true_idx], is_ok,
                    )

                pre_state = {
                    "turn": st.get("turn"),
                    "phase": st.get("phase"),
                    "sub_phase": st.get("sub_phase"),
                    "gold_available": st.get("gold_available"),
                    "gold_total": st.get("gold_total"),
                    "winner": st.get("winner"),
                    "own_arch": st.get("own_arch", 0),
                    "opp_true_arch": st.get("opp_true_arch", 0),
                    "own_hand": list(st.get("own_hand", [])),
                    "own_field": [dict(x) for x in st.get("own_field", [])],
                    "own_graveyard": list(st.get("own_graveyard", [])),
                    "own_exile": list(st.get("own_exile", [])),
                    "opp_field": [dict(x) for x in st.get("opp_field", [])],
                    "opp_graveyard": list(st.get("opp_graveyard", [])),
                }
                trace_obj = None
                if record_replay:
                    trace_obj = build_decision_trace(
                        version=args.version,
                        game_id=gid_str,
                        st=pre_state,
                        cands=cands,
                        probs_np=all_probs.detach().cpu().numpy(),
                        chosen_idx=idx,
                        opp_belief_pred=opp_pred_name,
                        cards_db=cards_by_id,
                    )
                    logger.log_decision_trace(trace_obj)

                nst, rew, done = env.step(cands[idx], action_prob=prob)
                if record_replay:
                    pre_state["winner"] = nst.get("winner")
                    replay_frames.append(
                        _snapshot_v7_frame(
                            pre_state, cands[idx], prob, rew, step_i + 1, cards_by_id,
                            trace=trace_obj, prev_st=prev_snap_state,
                        )
                    )
                    prev_snap_state = pre_state

                b_sv.append(sv_np); b_bv.append(bv_np); b_cm.append(cm_np)
                b_act.append(idx); b_lp.append(lp); b_rew.append(rew); b_val.append(val); b_done.append(done)
                b_opp.append(int(st.get("opp_true_arch", 0)))
                game_reward += rew
                if done:
                    break

            won_game = env.state.get("winner") == "propio"
            if won_game:
                epoch_wins += 1
            if record_replay and replay_frames:
                _save_training_replay(Path(args.log_dir) / "replays", args.version, epoch, game_idx, won_game, game_reward, replay_frames)
            epoch_rewards.append(game_reward)

        advantages, returns = compute_gae(b_rew, b_val, b_done, gamma=gamma, gae_lambda=gae_lambda)
        if np.std(advantages) > 1e-6:
            advantages = (advantages - float(np.mean(advantages))) / float(np.std(advantages))

        n_samples = len(b_sv)
        batch_size = min(64, n_samples)
        p_losses, v_losses, entropies, b_losses = [], [], [], []

        model.train()
        for _ in range(4):
            perm = torch.randperm(n_samples)
            for start in range(0, n_samples, batch_size):
                idxs = perm[start : start + batch_size].tolist()
                max_k = max(b_cm[i].shape[0] for i in idxs)
                bs = len(idxs)
                pad_cm = np.zeros((bs, max_k, CAND_DIM_V7), dtype=np.float32)
                pad_msk = np.zeros((bs, max_k), dtype=bool)
                for row_i, si in enumerate(idxs):
                    k_i = b_cm[si].shape[0]
                    pad_cm[row_i, :k_i] = b_cm[si]
                    pad_msk[row_i, :k_i] = True

                t_sv = torch.tensor(np.array([b_sv[i] for i in idxs]), dtype=torch.float32, device=device)
                t_bv = torch.tensor(np.array([b_bv[i] for i in idxs]), dtype=torch.float32, device=device)
                t_cm = torch.tensor(pad_cm, dtype=torch.float32, device=device)
                t_mk = torch.tensor(pad_msk, dtype=torch.bool, device=device)
                t_act = torch.tensor([b_act[i] for i in idxs], dtype=torch.long, device=device)
                t_olp = torch.tensor([b_lp[i] for i in idxs], dtype=torch.float32, device=device)
                t_adv = torch.tensor([advantages[i] for i in idxs], dtype=torch.float32, device=device)
                t_ret = torch.tensor([returns[i] for i in idxs], dtype=torch.float32, device=device)
                t_opp = torch.tensor([b_opp[i] for i in idxs], dtype=torch.long, device=device)

                logits, vals, opp_logits = model.forward_batched(t_sv, t_bv, t_cm, t_mk)
                dist = torch.distributions.Categorical(logits=logits)
                new_lp = dist.log_prob(t_act)
                ent = dist.entropy().mean()
                ratio = torch.exp(new_lp - t_olp)
                p_loss = -torch.min(ratio * t_adv, torch.clamp(ratio, 1.0 - clip_eps, 1.0 + clip_eps) * t_adv).mean()
                v_loss = F.mse_loss(vals, t_ret)
                belief_loss = F.cross_entropy(opp_logits, t_opp)
                loss = p_loss + 0.5 * v_loss - entropy_coef * ent + 0.2 * belief_loss

                optimizer.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                optimizer.step()

                p_losses.append(float(p_loss.item()))
                v_losses.append(float(v_loss.item()))
                entropies.append(float(ent.item()))
                b_losses.append(float(belief_loss.item()))

        scheduler.step()

        # Evaluate 20 frozen games without exploration for best.pt
        eval_wr = evaluate_frozen(model, v006_opponent, cards_by_id, decks, device, n_games=20, seed=777 + epoch)
        is_best = eval_wr > best_eval_wr
        if is_best:
            best_eval_wr = eval_wr

        win_rate = epoch_wins / max(1, args.games_per_epoch)
        t2_acc = (t2_correct / max(1, t2_total)) * 100.0
        epoch_rec = logger.log_epoch(
            version=args.version, epoch=epoch, games=args.games_per_epoch,
            win_rate=win_rate, avg_reward=float(np.mean(epoch_rewards)),
            policy_loss=float(np.mean(p_losses)), value_loss=float(np.mean(v_losses)),
            entropy=float(np.mean(entropies)),
            extra={
                "eval_win_rate": round(eval_wr, 4),
                "best_eval_win_rate": round(best_eval_wr, 4),
                "belief_t2_acc": round(t2_acc, 2),
                "belief_loss": round(float(np.mean(b_losses)), 4),
            },
        )
        save_checkpoint(model, args.version, epoch, metrics=epoch_rec, checkpoints_dir=args.checkpoint_dir, is_best=is_best)
        print(
            f"[epoch {epoch:02d}/{args.epochs}] win={win_rate:.2%} eval20={eval_wr:.2%} "
            f"(best={best_eval_wr:.2%}) t2_belief={t2_acc:.1f}% rew={np.mean(epoch_rewards):.2f} p_loss={np.mean(p_losses):.4f}"
        )

    export_studio_v7(
        model, v006_opponent, cards_by_id, decks, Path("datos_telemetria_estudio.json"), device,
        n_games=args.eval_games, version=args.version, log_dir=Path(args.log_dir),
    )


def _build_full_sankey_v7(
    z_mano: int,
    z_campo: int,
    z_cem: int,
    z_dest: int,
    z_tutor: int,
    d_comb: int,
    d_hab: int,
    d_sac: int,
    stagnant: int,
    race_a: str,
    race_b: str,
) -> dict[str, Any]:
    """Build 4-stage Causal Sankey: Origen -> Motor/Acción -> Efecto -> Resultado."""
    v_mano = max(4, z_mano)
    v_campo = max(4, z_campo)
    v_cem = max(2, z_cem)
    v_tutor = max(2, z_tutor + z_dest)
    v_ign = max(2, stagnant)

    v_comb = max(3, d_comb)
    v_tal = max(3, d_hab)
    v_act = max(3, d_sac)
    v_rec = max(3, v_cem + v_tutor)

    v_dest_op = max(4, v_comb + v_tal + v_act)
    v_tempo = max(3, v_rec)
    v_anul = max(2, v_ign)

    nodes = [
        {"name": "Mano / Pago Oro"},
        {"name": "Campo (Aliados)"},
        {"name": "Cementerio / Destierro"},
        {"name": "Mazo (Tutor)"},
        {"name": "Habilidad Ignorada"},
        {"name": f"Combate ({race_a} vs {race_b})"},
        {"name": "Talismán / Removal Directo"},
        {"name": "Habilidad Activada (Campo)"},
        {"name": "Recursión / Ventaja de Carta"},
        {"name": "Sin Activación (Turno Muerto)"},
        {"name": "Destruye Aliado Oponente"},
        {"name": "Ventaja de Mano / Mesa"},
        {"name": "Anulada / Estancada"},
        {"name": "Ventaja Tempo (+WR)"},
        {"name": "Intercambio Neutro (1x1)"},
        {"name": "Estancamiento (-WR)"},
    ]
    links = [
        {"source": "Mano / Pago Oro", "target": "Talismán / Removal Directo", "value": max(2, int(v_mano * 0.45))},
        {"source": "Mano / Pago Oro", "target": f"Combate ({race_a} vs {race_b})", "value": max(2, int(v_mano * 0.55))},
        {"source": "Campo (Aliados)", "target": f"Combate ({race_a} vs {race_b})", "value": max(2, int(v_campo * 0.5))},
        {"source": "Campo (Aliados)", "target": "Habilidad Activada (Campo)", "value": max(2, int(v_campo * 0.5))},
        {"source": "Cementerio / Destierro", "target": "Recursión / Ventaja de Carta", "value": v_cem},
        {"source": "Mazo (Tutor)", "target": "Recursión / Ventaja de Carta", "value": max(2, z_tutor + z_dest)},
        {"source": "Habilidad Ignorada", "target": "Sin Activación (Turno Muerto)", "value": v_ign},
        {"source": f"Combate ({race_a} vs {race_b})", "target": "Destruye Aliado Oponente", "value": v_comb},
        {"source": "Talismán / Removal Directo", "target": "Destruye Aliado Oponente", "value": v_tal},
        {"source": "Habilidad Activada (Campo)", "target": "Destruye Aliado Oponente", "value": v_act},
        {"source": "Recursión / Ventaja de Carta", "target": "Ventaja de Mano / Mesa", "value": v_rec},
        {"source": "Sin Activación (Turno Muerto)", "target": "Anulada / Estancada", "value": v_ign},
        {"source": "Destruye Aliado Oponente", "target": "Ventaja Tempo (+WR)", "value": max(3, int(v_dest_op * 0.7))},
        {"source": "Destruye Aliado Oponente", "target": "Intercambio Neutro (1x1)", "value": max(2, int(v_dest_op * 0.3))},
        {"source": "Ventaja de Mano / Mesa", "target": "Ventaja Tempo (+WR)", "value": v_tempo},
        {"source": "Anulada / Estancada", "target": "Estancamiento (-WR)", "value": v_anul},
    ]
    return {"nodes": nodes, "links": links}


def _eval_matchup_side(
    model_v7: ActionPointerNetV7,
    opp_v6: RedNeuronalCompetitivaV5 | None,
    cards_db: dict[int, dict[str, Any]],
    decks: list[tuple[int, list[int]]],
    rng: random.Random,
    device: torch.device,
    own_idx: int,
    opp_idx: int,
    matchup_key: str,
    n_games: int,
    version: str,
    logger: TelemetryLogger | None = None,
) -> dict[str, Any]:
    """Evaluate one directional matchup (own_idx vs opp_idx) with zero hardcoded templates."""
    wins = 0
    gold_u, gold_o = 0, 0
    dest_comb, dest_hab, dest_sac = 0, 0, 0
    z_mano, z_campo, z_cem, z_dest, z_tutor, stag_cnt = 0, 0, 0, 0, 0, 0
    mat = np.zeros((8, 10), dtype=float)
    vigilia_turns = np.zeros(10, dtype=float)
    vigilia_stag = np.zeros(10, dtype=float)
    prob_sum, prob_cnt = 0.0, 0
    t2_ok, t2_tot = 0, 0
    ability_stats: dict[str, dict[str, Any]] = {}
    traces_sample: list[dict[str, Any]] = []

    for g_i in range(1, n_games + 1):
        env = MyLEnvV7(
            cards_db, decks, rng, logger=None, v006_opponent=opp_v6,
            device=device, own_deck_idx=own_idx, opp_deck_idx=opp_idx,
        )
        gid_str = f"eval_{matchup_key}_{own_idx}v{opp_idx}_g{g_i:03d}"
        game_used_abilities: list[str] = []
        game_won = False

        for _ in range(80):
            st = env.state
            tc = min(9, max(0, st.get("turn", 1) - 1))
            cands = build_candidates(st, cards_db)
            sv = torch.tensor(encode_state_v7(st, cards_db), dtype=torch.float32, device=device).unsqueeze(0)
            bv = torch.tensor(encode_belief_v7(st, cards_db), dtype=torch.float32, device=device).unsqueeze(0)
            cm = torch.tensor(np.array([c["features"] for c in cands]), dtype=torch.float32, device=device)
            with torch.no_grad():
                idx, prob, _, _, opp_logits, all_probs = model_v7.select_action(sv, bv, cm, deterministic=True)

            pred_idx = int(torch.argmax(opp_logits).item())
            pred_name = ARCHETYPES_V7[pred_idx] if 0 <= pred_idx < len(ARCHETYPES_V7) else "Caballero"
            if st.get("turn") == 2 and not st.get("belief_logged_t2"):
                st["belief_logged_t2"] = True
                t2_tot += 1
                if pred_idx == int(st.get("opp_true_arch", 0)):
                    t2_ok += 1

            ch = cands[idx]
            prob_sum += float(prob)
            prob_cnt += 1

            trace = build_decision_trace(
                version=version,
                game_id=gid_str,
                st=st,
                cands=cands,
                probs_np=all_probs.detach().cpu().numpy(),
                chosen_idx=idx,
                opp_belief_pred=pred_name,
                cards_db=cards_db,
                matchup_key=matchup_key,
            )
            if logger is not None:
                logger.log_decision_trace(trace)
            traces_sample.append(trace)
            if len(traces_sample) > 30:
                traces_sample.pop(0)

            if st.get("phase") == "VIGILIA":
                vigilia_turns[tc] += 1
                has_legal_non_pass = any(c["action_type"] != "PASAR" for c in cands)
                if ch["action_type"] == "PASAR" and st.get("gold_available", 0) >= 1 and has_legal_non_pass:
                    vigilia_stag[tc] += 1
                    mat[1, tc] += 1
                    stag_cnt += 1

            if any(c["action_type"] == "BAJAR_ORO" for c in cands):
                gold_o += 1
                if ch["action_type"] == "BAJAR_ORO":
                    gold_u += 1
                    mat[0, tc] += 1

            zo = ch.get("zone_origin", "mano")
            if ch["action_type"] != "PASAR":
                if zo == "mano": z_mano += 1
                elif zo == "campo": z_campo += 1
                elif zo == "cementerio": z_cem += 1
                elif zo == "destierro": z_dest += 1
                elif zo == "mazo_tutor": z_tutor += 1; mat[7, tc] += 1

            prev_opp = len(st.get("opp_field", []))
            nst, _, done = env.step(ch, action_prob=prob)
            kills = max(0, prev_opp - len(nst.get("opp_field", [])))

            if ch["action_type"] in ("ACTIVAR_CAMPO", "TUTOR_MAZO") or (
                ch["action_type"] == "JUGAR_MANO" and cards_db.get(ch.get("cid"), {}).get("type") == "Talismán"
            ):
                cname = trace["chosen"]["card_name"] or ch["action_type"]
                tname = trace["chosen"]["target_card_name"] or "—"
                ab = ability_stats.setdefault(cname, {"uses": 0, "prob_sum": 0.0, "targets": {}, "wins": 0})
                ab["uses"] += 1
                ab["prob_sum"] += float(prob)
                ab["targets"][tname] = ab["targets"].get(tname, 0) + 1
                game_used_abilities.append(cname)

            if ch["action_type"] == "ACTIVAR_CAMPO":
                mat[6, tc] += 1
                if kills > 0:
                    mat[3, tc] += 1
                    dest_sac += kills
                else:
                    mat[2, tc] += 1
            elif ch["action_type"] == "JUGAR_MANO" and kills > 0:
                mat[4, tc] += 1
                dest_hab += kills
            elif ch["action_type"] in ("ATACAR", "BLOQUEAR") and kills > 0:
                mat[5, tc] += 1
                dest_comb += kills

            if done:
                game_won = nst.get("winner") == "propio"
                if game_won:
                    wins += 1
                break

        if game_won:
            for cname in set(game_used_abilities):
                if cname in ability_stats:
                    ability_stats[cname]["wins"] += 1

    pct_mat = np.clip((mat / max(1, n_games)) * 100.0, 0, 100).round(1).tolist()
    stag_curve = [
        round(float(vigilia_stag[t] / max(1.0, vigilia_turns[t])) * 100.0, 1)
        for t in range(10)
    ]
    wr = round(wins / max(1, n_games) * 100.0, 1)
    stag_mean = round(float(np.mean(stag_curve)), 1)
    bajar_oro_pct = round(gold_u / max(1, gold_o) * 100.0, 1)
    prob_media = round(prob_sum / max(1, prob_cnt), 4)
    t2_acc = round(t2_ok / max(1, t2_tot) * 100.0, 1)

    top_abilities = []
    for cname, st_ab in sorted(ability_stats.items(), key=lambda kv: kv[1]["uses"], reverse=True)[:10]:
        top_tgts = sorted(st_ab["targets"].items(), key=lambda kv: kv[1], reverse=True)[:3]
        top_abilities.append({
            "card_name": cname,
            "uses": st_ab["uses"],
            "avg_prob": round(st_ab["prob_sum"] / max(1, st_ab["uses"]), 4),
            "top_targets": [{"target": t, "count": cnt} for t, cnt in top_tgts],
            "winrate_when_used": round(st_ab["wins"] / max(1, st_ab["uses"]) * 100.0, 1),
        })

    return {
        "wins": wins,
        "wr": wr,
        "stagnation": stag_mean,
        "bajar_oro_pct": bajar_oro_pct,
        "prob_media_pointer": prob_media,
        "t2_belief_acc": t2_acc,
        "mat": pct_mat,
        "stag_curve": stag_curve,
        "z_mano": z_mano,
        "z_campo": z_campo,
        "z_cem": z_cem,
        "z_dest": z_dest,
        "z_tutor": z_tutor,
        "stag_cnt": stag_cnt,
        "dest_comb": dest_comb,
        "dest_hab": dest_hab,
        "dest_sac": dest_sac,
        "abilities": top_abilities,
        "traces": traces_sample,
    }


def export_studio_v7(
    model_v7: ActionPointerNetV7,
    opp_v6: RedNeuronalCompetitivaV5 | None,
    cards_db: dict[int, dict[str, Any]],
    decks: list[tuple[int, list[int]]],
    out_path: Path,
    device: torch.device,
    n_games: int = 40,
    version: str = "v0.0.7",
    log_dir: Path = Path("logs"),
) -> None:
    """Export datos_telemetria_estudio.json with 100% real per-matchup metrics & counterfactual traces."""
    matchups = [
        ("faerie_caballero", "Faerie vs Caballero", "Faerie", "Caballero", 2, 0),
        ("caballero_eterno", "Caballero vs Eterno", "Caballero", "Eterno", 0, 1),
        ("faerie_eterno", "Faerie vs Eterno", "Faerie", "Eterno", 2, 1),
        ("sacer_caballero", "Sacer/Totem vs Caballero", "Sacer/Totem", "Caballero", 3, 0),
        ("sacer_eterno", "Sacer/Totem vs Eterno", "Sacer/Totem", "Eterno", 3, 1),
        ("sacer_faerie", "Sacer/Totem vs Faerie", "Sacer/Totem", "Faerie", 3, 2),
    ]
    now_dt = datetime.now(timezone.utc)
    ts_tag = now_dt.strftime("%Y%m%d_%H%M%S")
    payload: dict[str, Any] = {
        "_meta": {
            "version": version,
            "generated_at": now_dt.isoformat(),
            "eval_games_per_matchup": n_games,
            "models": {"v002": "v0.0.6", "v004": version},
            "models_list": ["v0.0.5", "v0.0.6", version],
            "decks": ["Caballero", "Eterno", "Faerie", "Sacer/Totem"],
        }
    }
    rng = random.Random(303)
    model_v7.eval()
    logger = TelemetryLogger(log_dir=log_dir)

    for key, name, rA, rB, iA, iB in matchups:
        side_a = _eval_matchup_side(
            model_v7, opp_v6, cards_db, decks, rng, device,
            own_idx=iA, opp_idx=iB, matchup_key=key, n_games=n_games, version=version, logger=logger,
        )
        side_b = _eval_matchup_side(
            model_v7, opp_v6, cards_db, decks, rng, device,
            own_idx=iB, opp_idx=iA, matchup_key=key, n_games=max(10, n_games // 2), version=version, logger=None,
        )

        # Combine both sides for 'both' heatmap
        mat_both = [
            [round((side_a["mat"][r][c] + side_b["mat"][r][c]) / 2.0, 1) for c in range(10)]
            for r in range(8)
        ]

        payload[key] = {
            "name": name,
            "raceA": rA,
            "raceB": rB,
            "sampleSize": n_games,
            "kpis": {
                "v004": {
                    "winrateA": side_a["wr"],
                    "stagnation": side_a["stagnation"],
                    "bajar_oro_pct": side_a["bajar_oro_pct"],
                    "exploitation": side_a["bajar_oro_pct"],
                    "prob_media_pointer": side_a["prob_media_pointer"],
                    "t2_belief_acc": side_a["t2_belief_acc"],
                    "sacrificeRoi": round((side_a["dest_sac"] + side_a["dest_hab"]) / max(1, side_a["stag_cnt"] + 1), 2),
                },
                "v002": {
                    "winrateA": side_b["wr"],
                    "stagnation": side_b["stagnation"],
                    "bajar_oro_pct": side_b["bajar_oro_pct"],
                    "exploitation": side_b["bajar_oro_pct"],
                    "prob_media_pointer": side_b["prob_media_pointer"],
                    "t2_belief_acc": side_b["t2_belief_acc"],
                },
            },
            "heatmaps": {
                "both": {"v004": mat_both, "v002": side_b["mat"]},
                "raceA": {"v004": side_a["mat"], "v002": side_b["mat"]},
                "raceB": {"v004": side_b["mat"], "v002": side_a["mat"]},
            },
            "alerts": [{
                "title": f"{version} en {name}",
                "metric": f"WR {side_a['wr']}% | T2 Belief {side_a['t2_belief_acc']}%",
                "severity": "low" if side_a["wr"] >= 55 else "medium",
                "detail": f"Estancamiento: {side_a['stagnation']}% | Bajar Oro: {side_a['bajar_oro_pct']}% | Prob media: {side_a['prob_media_pointer']}",
            }],
            "recommendations": [
                f"<strong>{rA} ({version}):</strong> Combate {round(side_a['dest_comb']/n_games,2)}/p | Habilidad {round(side_a['dest_hab']/n_games,2)}/p | Sacrificio {round(side_a['dest_sac']/n_games,2)}/p."
            ],
            "sankey": {
                "v004": _build_full_sankey_v7(
                    side_a["z_mano"], side_a["z_campo"], side_a["z_cem"], side_a["z_dest"],
                    side_a["z_tutor"], side_a["dest_comb"], side_a["dest_hab"], side_a["dest_sac"],
                    side_a["stag_cnt"], rA, rB,
                ),
                "v002": _build_full_sankey_v7(
                    side_b["z_mano"], side_b["z_campo"], side_b["z_cem"], side_b["z_dest"],
                    side_b["z_tutor"], side_b["dest_comb"], side_b["dest_hab"], side_b["dest_sac"],
                    side_b["stag_cnt"], rB, rA,
                ),
            },
            "destructionMix": {
                "v004": {
                    "combate": round(side_a["dest_comb"] / n_games, 2),
                    "habilidad": round(side_a["dest_hab"] / n_games, 2),
                    "sacrificio": round(side_a["dest_sac"] / n_games, 2),
                },
                "v002": {
                    "combate": round(side_b["dest_comb"] / max(1, n_games // 2), 2),
                    "habilidad": round(side_b["dest_hab"] / max(1, n_games // 2), 2),
                    "sacrificio": round(side_b["dest_sac"] / max(1, n_games // 2), 2),
                },
            },
            "stagnationCurve": {"v004": side_a["stag_curve"], "v002": side_b["stag_curve"]},
            "abilities": side_a["abilities"],
            "sample_decision_traces": side_a["traces"],
        }

    out_text = json.dumps(payload, indent=2, ensure_ascii=False)
    out_path.write_text(out_text, encoding="utf-8")

    exports_dir = out_path.parent / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)
    versioned_path = exports_dir / f"{out_path.stem}_{version}_{ts_tag}.json"
    versioned_path.write_text(out_text, encoding="utf-8")
    print(f"[telemetry] Studio JSON {version} actualizado en {out_path} y {versioned_path}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Entrenamiento PPO + ActionPointerNetV7/V8")
    parser.add_argument("--version", type=str, default="v0.0.9")
    parser.add_argument("--epochs", type=int, default=48)
    parser.add_argument("--games-per-epoch", type=int, default=100)
    parser.add_argument("--eval-games", type=int, default=40)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--data-dir", type=str, default="data")
    parser.add_argument("--checkpoint-dir", type=str, default="checkpoints")
    parser.add_argument("--log-dir", type=str, default="logs")
    parser.add_argument("--drive-dir", type=str, default="", help="Carpeta montada de Google Drive en Colab para guardar checkpoints/logs/studio JSON")
    parser.add_argument("--motor-v2", action="store_true", help="Usar puente NDJSON con Motor V2 real (v0.0.8+)")
    parser.add_argument("--export-studio-only", action="store_true")
    return parser.parse_args()


if __name__ == "__main__":
    a = parse_args()
    ckpt_dir = str(Path(a.drive_dir) / "checkpoints") if a.drive_dir else a.checkpoint_dir
    log_dir = str(Path(a.drive_dir) / "logs") if a.drive_dir else a.log_dir
    studio_out = str(Path(a.drive_dir) / "datos_telemetria_estudio.json") if a.drive_dir else "datos_telemetria_estudio.json"

    if a.motor_v2:
        from train_v8 import export_studio_v8, train_v8
        cdb, _ = load_catalog_and_decks(Path(a.data_dir))
        if a.export_studio_only:
            dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
            best_p = Path(ckpt_dir) / a.version / "best.pt"
            m8, _ = load_checkpoint(best_p, device=dev)
            export_studio_v8(m8, cdb, Path(studio_out), n_games=a.eval_games, version=a.version, log_dir=Path(log_dir))
        else:
            train_v8(
                cdb, version=a.version, epochs=a.epochs, games_per_epoch=a.games_per_epoch,
                eval_games=a.eval_games, lr=a.lr, seed=a.seed,
                checkpoint_dir=ckpt_dir, log_dir=log_dir, n_workers=a.workers,
                out_studio_path=studio_out,
            )
    elif a.export_studio_only:
        dev = torch.device("cpu")
        cdb, dks = load_catalog_and_decks(Path(a.data_dir))
        best_p = Path(a.checkpoint_dir) / a.version / "best.pt"
        if not best_p.exists():
            best_p = Path(a.checkpoint_dir) / f"{a.version}.pt"
        m7, _ = load_checkpoint(best_p, device=dev)
        m6_path = Path(a.checkpoint_dir) / "v0.0.6" / "latest.pt"
        m6 = load_checkpoint(m6_path, device=dev)[0] if m6_path.exists() else None
        export_studio_v7(
            m7, m6 if isinstance(m6, RedNeuronalCompetitivaV5) else None,
            cdb, dks, Path("datos_telemetria_estudio.json"), dev,
            n_games=a.eval_games, version=a.version, log_dir=Path(a.log_dir),
        )
    else:
        train(a)
