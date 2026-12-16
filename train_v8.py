"""Nueva versión PPO + ActionPointerNet sobre Motor V2 real (NDJSON)."""

from __future__ import annotations

import copy
import json
import random
import time
import unicodedata
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F

from model import (
    ARCHETYPES_V7,
    BELIEF_IN_DIM_V8,
    CAND_ACTION_TYPES_V8,
    CAND_DIM_V8,
    CAND_ZONES_V8,
    CARD_EMB_DIM_V8,
    STATE_DIM_V8,
    THREAT_LABELS_V8,
    ActionPointerNetV8,
    load_checkpoint,
    save_checkpoint,
)
from motor_v2_env import MotorV2Env
from telemetry import TelemetryLogger

MOTOR_PHASES = [
    "GROUPING",
    "VIGIL",
    "DECLARE_ATTACK",
    "DECLARE_BLOCK",
    "TALISMAN_WAR",
    "DAMAGE_ASSIGNMENT",
    "FINAL",
    "DRAW",
]
CARD_KINDS = ["Aliado", "Talisman", "Arma", "Totem", "Oro"]
BELIEF_RACES = ["caballero", "eterno", "faerie", "sacerdote", "totem", "dragon", "sombra"]

DECK_ARCH_BY_ID = {
    "caballero_espada_sagrada": 0,
    "eterno_dominios_de_ra": 1,
    "faerie_espada_sagrada": 2,
    "sacer_totem_dominios_de_ra": 3,
}


def _strip_accents(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c)).lower()


def compute_deck_threats(card_ids: list[int], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    """Auto-label 4 tactical threat flags [masivo, reventar_oros, robo_combo, aggro_presion] from rival deck."""
    masivo, rev_oros, robo_combo, aggro = 0, 0, 0, 0
    ally_low_cost = 0
    for cid in card_ids:
        m = cards_db.get(cid, {})
        rules = _strip_accents(m.get("rules", ""))
        cost = int(m.get("cost", 0))
        strength = int(m.get("strength", 0))
        ctype = _strip_accents(m.get("type", ""))
        if any(k in rules for k in ("todos los aliados", "destruye todos", "cada aliado", "masivo")):
            masivo += 1
        if ("oro" in rules and any(k in rules for k in ("destruye", "baraja", "destierra", "descarta"))) or "oro" in rules and "oponente" in rules:
            rev_oros += 1
        if any(k in rules for k in ("roba", "busca", "mazo castillo", "cementerio a tu mano")):
            robo_combo += 1
        if ctype == "aliado" and cost <= 2 and strength >= 2:
            ally_low_cost += 1
        if any(k in rules for k in ("furia", "imbloqueable", "ataque")):
            aggro += 1
    return np.array(
        [
            1.0 if masivo >= 2 else 0.0,
            1.0 if rev_oros >= 2 else 0.0,
            1.0 if robo_combo >= 6 else 0.0,
            1.0 if (ally_low_cost >= 8 or aggro >= 5) else 0.0,
        ],
        dtype=np.float32,
    )


def encode_state_v8(st: dict[str, Any]) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Encode 128D state vector + padded vocab ID arrays (hand=10, field=12, opp_rev=16). Zero leakage."""
    vec = np.zeros(STATE_DIM_V8, dtype=np.float32)
    phase = st.get("phase", "VIGIL")
    if phase in MOTOR_PHASES:
        vec[MOTOR_PHASES.index(phase)] = 1.0
    vec[8] = min(st.get("turnSeq", 1), 35) / 35.0
    ga = float(st.get("gold_available", 0))
    gt = float(st.get("gold_total", 0))
    vec[9] = min(ga, 15.0) / 15.0
    vec[10] = min(gt, 15.0) / 15.0
    vec[11] = min(float(st.get("opp_gold_total", 0)), 15.0) / 15.0

    hand = st.get("self_hand", [])
    own_f = st.get("self_field", [])
    opp_f = st.get("opp_field", [])
    own_gy = st.get("self_graveyard", [])
    opp_gy = st.get("opp_graveyard", [])
    own_ex = st.get("self_exile", [])
    opp_ex = st.get("opp_exile", [])

    vec[12] = min(len(hand), 12) / 12.0
    vec[13] = min(st.get("opp_hand_len", 5), 12) / 12.0
    vec[14] = min(len(own_f), 12) / 12.0
    vec[15] = min(len(opp_f), 12) / 12.0
    vec[16] = min(len(own_gy), 35) / 35.0
    vec[17] = min(len(opp_gy), 35) / 35.0
    vec[18] = min(len(own_ex), 20) / 20.0
    vec[19] = min(len(opp_ex), 20) / 20.0
    vec[20] = min(st.get("self_deck_len", 40), 50) / 50.0
    vec[21] = min(st.get("opp_deck_len", 40), 50) / 50.0

    has_gold_hand = any(c.get("kind") == "Oro" for c in hand)
    playable_hand = sum(1 for c in hand if c.get("kind") != "Oro" and c.get("cost", 0) <= ga)
    vec[22] = 1.0 if has_gold_hand else 0.0
    vec[23] = playable_hand / max(1, len(hand))
    own_str = sum(c.get("strength", 0) for c in own_f)
    opp_str = sum(c.get("strength", 0) for c in opp_f)
    vec[24] = min(own_str, 35) / 35.0
    vec[25] = min(opp_str, 35) / 35.0
    vec[26] = float(np.clip((own_str - opp_str + 20.0) / 40.0, 0.0, 1.0))
    vec[27] = min(sum(1 for c in own_f if c.get("ready")), 12) / 12.0
    vec[28] = min(sum(1 for c in opp_f if c.get("ready")), 12) / 12.0
    vec[29] = min(len(st.get("candidates", [])), 40) / 40.0

    # Top 8 hand slots [30:94]
    for i, c in enumerate(hand[:8]):
        b = 30 + i * 8
        vec[b] = 1.0
        k = c.get("kind", "Aliado")
        if k in CARD_KINDS:
            vec[b + 1 + CARD_KINDS.index(k)] = 1.0
        vec[b + 6] = min(c.get("cost", 0), 8) / 8.0
        vec[b + 7] = min(c.get("strength", 0), 8) / 8.0

    # Last 4 revealed opp cards [94:126]
    opp_rev = st.get("opp_revealed", [])
    vec[126] = min(len(opp_rev), 25) / 25.0
    for i, c in enumerate(opp_rev[-4:]):
        b = 94 + i * 8
        vec[b] = 1.0
        k = c.get("kind", "Aliado")
        if k in CARD_KINDS:
            vec[b + 1 + CARD_KINDS.index(k)] = 1.0
        vec[b + 6] = min(c.get("cost", 0), 8) / 8.0
        vec[b + 7] = min(c.get("strength", 0), 8) / 8.0

    hand_ids = np.zeros(10, dtype=np.int64)
    for i, c in enumerate(hand[:10]):
        hand_ids[i] = int(c.get("vocab_idx", 0))

    field_ids = np.zeros(12, dtype=np.int64)
    for i, c in enumerate(own_f[:12]):
        field_ids[i] = int(c.get("vocab_idx", 0))

    opp_rev_ids = np.zeros(16, dtype=np.int64)
    for i, c in enumerate(opp_rev[-16:]):
        opp_rev_ids[i] = int(c.get("vocab_idx", 0))

    return vec, hand_ids, field_ids, opp_rev_ids


def encode_belief_v8(st: dict[str, Any], cards_db: dict[int, dict[str, Any]]) -> np.ndarray:
    """Explicitly encode accumulated revealed rival races, card types, costs and rules tags. Zero leakage."""
    vec = np.zeros(BELIEF_IN_DIM_V8, dtype=np.float32)
    opp_rev = st.get("opp_revealed", [])
    vec[0] = min(float(st.get("opp_gold_total", 0)), 10.0) / 10.0
    vec[1] = min(len(opp_rev), 20.0) / 20.0
    vec[2] = 1.0 if st.get("turnSeq", 1) <= 2 else 0.0
    if not opp_rev:
        return vec

    n = float(len(opp_rev))
    for c in opp_rev:
        cid = c.get("defId")
        m = cards_db.get(cid, {}) if cid else {}
        race = _strip_accents(c.get("race") or m.get("race") or "")
        for r_i, r_name in enumerate(BELIEF_RACES):
            if r_name in race:
                vec[3 + r_i] += 1.0 / n
        k = c.get("kind", "Aliado")
        if k in CARD_KINDS:
            vec[10 + CARD_KINDS.index(k)] += 1.0 / n
        vec[15] += min(float(c.get("cost", 0)), 8.0) / (8.0 * n)
        vec[16] += min(float(c.get("strength", 0)), 8.0) / (8.0 * n)
        rules = _strip_accents(m.get("rules", ""))
        for t_i, kw in enumerate(("destruye", "oro", "roba", "busca", "cementerio", "destierro", "anula", "furia")):
            if kw in rules:
                vec[17 + t_i] += 1.0 / n
    return vec


def encode_candidate_v8(cand: dict[str, Any]) -> tuple[np.ndarray, int, int]:
    feat = np.zeros(CAND_DIM_V8, dtype=np.float32)
    at = cand.get("action_type", "PASAR")
    if at in CAND_ACTION_TYPES_V8:
        feat[CAND_ACTION_TYPES_V8.index(at)] = 1.0
    zo = cand.get("zone_origin", "sistema")
    if zo in CAND_ZONES_V8:
        feat[17 + CAND_ZONES_V8.index(zo)] = 1.0
    feat[23] = min(float(cand.get("cost", 0)), 8.0) / 8.0
    feat[24] = min(float(cand.get("strength", 0)), 10.0) / 10.0
    ck = cand.get("card_kind") or ""
    if ck in CARD_KINDS:
        feat[25 + CARD_KINDS.index(ck)] = 1.0
    race = _strip_accents(cand.get("race", ""))
    for r_i, r_name in enumerate(BELIEF_RACES[:6]):
        if r_name in race:
            feat[30 + r_i] = 1.0
    rules = cand.get("rules_text", "")
    for t_i, kw in enumerate(("destruye", "roba", "busca", "cementerio", "oro")):
        if kw in rules:
            feat[36 + t_i] = 1.0
    if cand.get("target_card_id") is not None:
        feat[41] = 1.0
        feat[42] = min(float(cand.get("target_cost", 0)), 8.0) / 8.0
        feat[43] = min(float(cand.get("target_strength", 0)), 10.0) / 10.0
        feat[44] = 1.0 if cand.get("target_ready") else 0.0
        feat[45] = 1.0 if cand.get("target_owner") == "rival" else 0.0

    opt_cnt = max(1, int(cand.get("option_count", 1)))
    opt_idx = int(cand.get("option_index", cand.get("index", 0)))
    feat[46] = float(opt_idx) / float(max(1, opt_cnt - 1)) if opt_cnt > 1 else min(1.0, float(cand.get("index", 0)) / 32.0)
    is_conf = cand.get("is_confirm")
    feat[47] = 1.0 if is_conf is True else (-1.0 if is_conf is False else 0.0)
    lbl = cand.get("option_label") or cand.get("card_name") or ""
    feat[48] = ((zlib.crc32(lbl.encode("utf-8")) % 997) + 1) / 998.0 if lbl else ((int(cand.get("index", 0)) + 1) / 64.0)
    return feat, int(cand.get("card_vocab_idx", 0)), int(cand.get("target_vocab_idx", 0))


def compute_tactical_reward_v8(
    prev_st: dict[str, Any],
    next_st: dict[str, Any],
    cand: dict[str, Any],
    threat_probs: np.ndarray,
    actor: str,
) -> float:
    """Primer Bloque tactical rewards: strict Gold priority, contextual hand penalty & real Motor V2 outcome."""
    rew = 0.0
    turn = int(prev_st.get("turnSeq", 1))
    phase = prev_st.get("phase", "VIGIL")
    atype = cand.get("action_type", "PASAR")
    cands = prev_st.get("candidates", [])
    is_forced = len(cands) <= 1
    p_masivo, p_rev_oros, p_robo_combo, p_aggro = [float(x) for x in threat_probs]

    own_allies = sum(1 for c in prev_st.get("self_field", []) if c.get("kind") == "Aliado")

    if is_forced:
        if next_st.get("done"):
            winner = next_st.get("winner")
            if winner == actor:
                return 10.0
            if winner == "draw":
                return 0.0
            if winner is not None:
                return -10.0
        return 0.0

    # 1. Strict Gold Priority
    if atype == "BAJAR_ORO":
        rew += 0.60 if turn <= 4 else 0.35
        if p_rev_oros > 0.5:
            rew += 0.50
    elif atype == "JUGAR_MANO" and cand.get("card_kind") in ("Aliado", "Totem") and own_allies < 3:
        # Board development bonus when presence is low (< 3 allies)
        rew += 0.45
    elif atype == "DESCARTAR_MANO":
        # Strong penalty for hitting 8-card hand_limit_discard
        rew -= 0.60
    elif atype == "PASAR" and phase == "VIGIL" and len(cands) >= 2:
        if any(c.get("action_type") == "BAJAR_ORO" for c in cands):
            rew -= 0.80

        # 2. Contextual penalty for unplayed playable cards in hand
        ga = int(prev_st.get("gold_available", 0))
        hand = prev_st.get("self_hand", [])
        playable = [c for c in hand if c.get("kind") != "Oro" and int(c.get("cost", 0)) <= ga]
        if playable and ga > 0:
            has_block_resp = any(
                c.get("kind") == "Talisman" and int(c.get("cost", 0)) <= ga
                for c in hand
            )
            exempt = (len(hand) < 7) and (
                (p_masivo > 0.5 and own_allies >= 3) or (has_block_resp and ga >= 1)
            )
            if not exempt:
                per_card = -0.30 if (p_robo_combo > 0.5 or p_aggro > 0.5) else -0.20
                rew += per_card * min(3, len(playable))

    # 3. Block/Response bonus
    if atype in ("BLOQUEAR", "RESPUESTA_BLOQUEO"):
        rew += 0.30

    # 4. Real castle damage from events (never penalize deck -> hand draw/tutor)
    events = next_st.get("events", [])
    opp_dmg, self_dmg = 0, 0
    extra_draw_or_tutor = 0
    for ev in events:
        et = ev.get("type")
        if et == "DAMAGE_ASSIGNED":
            amt = int(ev.get("amount") or 0)
            if ev.get("player") == actor:
                self_dmg += amt
            else:
                opp_dmg += amt
        elif et == "ZONE_CHANGED" and ev.get("from") == "deck":
            to_z = ev.get("to")
            reason = ev.get("reason", "")
            if to_z in ("graveyard", "banish") and reason != "combat_damage":
                if ev.get("owner") == actor:
                    self_dmg += 1
                else:
                    opp_dmg += 1
            elif to_z == "hand" and ev.get("owner") == actor and reason != "final_draw":
                extra_draw_or_tutor += 1

    if opp_dmg > 0:
        rew += 0.15 * min(15, opp_dmg)
    if self_dmg > 0:
        rew -= 0.12 * min(15, self_dmg)

    # Micro-reward (+0.10) for extra draw or tutor by ability while hand <= 8,
    # or auto-overdraw penalty (-0.20 per card above 8) when drawing with >= 7 cards
    prev_hand_len = len(prev_st.get("self_hand", []))
    next_hand_len = len(next_st.get("self_hand", []))
    if extra_draw_or_tutor > 0 or atype == "TUTOR_MAZO":
        if prev_hand_len >= 7 and next_hand_len > 8:
            rew -= 0.20 * (next_hand_len - 8)
        elif next_hand_len <= 8:
            rew += 0.10

    # Early gold-base burn penalty (-0.35) if p1 sacrifices/banishes own gold leaving <=1 before T7 or 0 any turn
    prev_gold_tot = int(prev_st.get("gold_total", 0))
    next_gold_tot = int(next_st.get("gold_total", 0))
    if next_gold_tot < prev_gold_tot and ((turn <= 7 and next_gold_tot <= 1) or next_gold_tot == 0):
        rew -= 0.35

    opp_field_delta = len(prev_st.get("opp_field", [])) - len(next_st.get("opp_field", []))
    self_field_delta = len(prev_st.get("self_field", [])) - len(next_st.get("self_field", []))
    if opp_field_delta > 0:
        rew += 0.35 * opp_field_delta
    if self_field_delta > 0 and atype != "ACTIVAR_CAMPO":
        rew -= 0.20 * self_field_delta

    # 5. Terminal Motor V2 outcome (+10 win / 0 draw / -10 loss)
    if next_st.get("done"):
        winner = next_st.get("winner")
        if winner == actor:
            rew += 10.0
        elif winner == "draw":
            rew += 0.0
        elif winner is not None:
            rew -= 10.0

    return float(rew)


def build_trace_v8(
    version: str,
    game_id: str,
    st: dict[str, Any],
    cands: list[dict[str, Any]],
    probs_np: np.ndarray,
    chosen_idx: int,
    opp_belief_pred: str,
    opp_belief_real: str,
    matchup_key: str,
    deck_p1: str,
    deck_p2: str,
) -> dict[str, Any]:
    ch = cands[chosen_idx]
    ch_prob = round(float(probs_np[chosen_idx]), 4)
    chosen_obj = {
        "index": int(chosen_idx),
        "action_type": ch["action_type"],
        "zone_origin": ch["zone_origin"],
        "card_id": ch.get("card_id"),
        "card_name": ch.get("card_name"),
        "ability": ch.get("rules_text") or ch["action_type"],
        "target_card_id": ch.get("target_card_id"),
        "target_card_name": ch.get("target_card_name"),
        "target_owner": ch.get("target_owner"),
        "prob": ch_prob,
    }
    rejected = []
    for i, c in enumerate(cands):
        if i == chosen_idx:
            continue
        rejected.append({
            "index": int(i),
            "action_type": c["action_type"],
            "zone_origin": c["zone_origin"],
            "card_name": c.get("card_name"),
            "target_card_name": c.get("target_card_name"),
            "prob": round(float(probs_np[i]), 4),
        })
    rejected.sort(key=lambda x: x["prob"], reverse=True)
    rejected = rejected[:6]

    turn = st.get("turnSeq", 1)
    phase = st.get("phase", "VIGIL")
    ch_part = ch["action_type"]
    if ch.get("card_name"):
        ch_part += f": {ch['card_name']}"
    if ch.get("target_card_name"):
        ch_part += f" -> objetivo {ch['target_card_name']}"
    ch_part += f" ({ch_prob * 100:.1f}%)"

    rej_parts = []
    for r in rejected[:3]:
        rp = r["action_type"]
        if r.get("card_name"):
            rp += f" {r['card_name']}"
        if r.get("target_card_name"):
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
        "sub_phase": st.get("step", "MAIN"),
        "oros_libres": int(st.get("gold_available", 0)),
        "opp_belief_pred": opp_belief_pred,
        "opp_belief_real": opp_belief_real,
        "chosen": chosen_obj,
        "rejected_candidates": rejected,
        "narrative": narrative,
    }


def _snapshot_motor_frame(
    st: dict[str, Any],
    cand: dict[str, Any],
    prob: float,
    rew: float,
    step_num: int,
    trace: dict[str, Any],
    prev_st: dict[str, Any] | None,
) -> dict[str, Any]:
    cards: list[dict[str, Any]] = []
    for c in st.get("self_hand", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": "hand", "owner": "p1", "controller": "p1", "name": c["name"], "kind": c["kind"]})
    for c in st.get("self_field", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": c["zone"], "owner": "p1", "controller": "p1", "name": c["name"], "kind": c["kind"], "strength": c["strength"]})
    for c in st.get("self_graveyard", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": "graveyard", "owner": "p1", "controller": "p1", "name": c["name"], "kind": c["kind"]})
    for c in st.get("self_exile", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": "banish", "owner": "p1", "controller": "p1", "name": c["name"], "kind": c["kind"]})
    for c in st.get("opp_field", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": c["zone"], "owner": "p2", "controller": "p2", "name": c["name"], "kind": c["kind"], "strength": c["strength"]})
    for c in st.get("opp_graveyard", []):
        cards.append({"id": c["id"], "defId": c["defId"], "zone": "graveyard", "owner": "p2", "controller": "p2", "name": c["name"], "kind": c["kind"]})

    changes = []
    if prev_st:
        if prev_st.get("turnSeq") != st.get("turnSeq"):
            changes.append(f"Turno {prev_st.get('turnSeq')} → {st.get('turnSeq')}")
        if prev_st.get("phase") != st.get("phase"):
            changes.append(f"Fase {prev_st.get('phase')} → {st.get('phase')}")
        if len(prev_st.get("self_field", [])) != len(st.get("self_field", [])):
            changes.append(f"Campo p1: {len(prev_st.get('self_field', []))} → {len(st.get('self_field', []))}")
        if len(prev_st.get("opp_field", [])) != len(st.get("opp_field", [])):
            changes.append(f"Campo p2: {len(prev_st.get('opp_field', []))} → {len(st.get('opp_field', []))}")

    atype = cand["action_type"]
    cname = cand.get("card_name")
    opt_lbl = cand.get("option_label")
    played = [{"cid": cand.get("card_id"), "name": cname, "kind": cand.get("card_kind"), "zone": cand["zone_origin"]}] if cname and atype in ("BAJAR_ORO", "JUGAR_MANO", "EQUIPAR", "TUTOR_MAZO", "USAR_CEMENTERIO", "USAR_DESTIERRO", "DESCARTAR_MANO") else []
    activated = {"card": cname or opt_lbl or atype, "mode": "activated", "ability": cand.get("rules_text") or opt_lbl or atype} if atype in ("ACTIVAR_CAMPO", "RESPUESTA_BLOQUEO", "DECISION_ACEPTAR", "DECISION_RECHAZAR", "ELEGIR_OPCION") else None
    tgt = {"source": cname or opt_lbl or atype, "ability": atype, "target": cand["target_card_name"] or opt_lbl} if (cand.get("target_card_name") or atype in ("ELEGIR_PORTADOR", "ELEGIR_OBJETIVO")) else None

    return {
        "revision": step_num,
        "state": {
            "turn": "p1",
            "phase": st.get("phase", "VIGIL"),
            "step": st.get("step", "MAIN"),
            "turnSeq": st.get("turnSeq", 1),
            "gold_available": st.get("gold_available", 0),
            "gold_total": st.get("gold_total", 0),
            "opp_gold_total": st.get("opp_gold_total", 0),
            "self_deck_len": st.get("self_deck_len", 40),
            "opp_deck_len": st.get("opp_deck_len", 40),
            "opp_hand_len": st.get("opp_hand_len", 5),
            "opp_graveyard_count": len(st.get("opp_graveyard", [])),
            "opp_field_count": len(st.get("opp_field", [])),
            "winner": st.get("winner"),
            "cards": cards,
        },
        "decision": {
            "actor": "p1",
            "action_type": atype,
            "card_name": cname,
            "option_label": opt_lbl,
            "pending_kind": cand.get("pending_kind"),
            "zone_origin": cand["zone_origin"],
            "policy_confidence": round(float(prob), 4),
            "reward_step": round(float(rew), 4),
            "hand_snapshot": [{"cid": c["defId"], "name": c["name"], "kind": c["kind"]} for c in st.get("self_hand", [])],
            "played": played,
            "activated": activated,
            "target_selection": tgt,
            "rejected_candidates": trace["rejected_candidates"],
            "narrative": trace["narrative"],
        },
        "diff_from_prev": {"summary": " · ".join(changes) if changes else "Sin cambios de zona", "changes": changes},
        "events": st.get("events", []),
    }


def _compute_gae(rewards: list[float], values: list[float], dones: list[bool], gamma: float = 0.98, gae_lambda: float = 0.95) -> tuple[np.ndarray, np.ndarray]:
    n = len(rewards)
    adv = np.zeros(n, dtype=np.float32)
    last_gae = 0.0
    for t in reversed(range(n)):
        next_val = 0.0 if dones[t] or t == n - 1 else values[t + 1]
        next_non_term = 0.0 if dones[t] else 1.0
        delta = rewards[t] + gamma * next_val * next_non_term - values[t]
        last_gae = delta + gamma * gae_lambda * next_non_term * last_gae
        adv[t] = last_gae
    return adv, adv + np.array(values, dtype=np.float32)


def _run_motor_episode(
    env: MotorV2Env,
    env_id: str,
    model: ActionPointerNetV8,
    opp_model: ActionPointerNetV8 | None,
    cards_db: dict[int, dict[str, Any]],
    deck_threats: dict[int, np.ndarray],
    p1_idx: int,
    p2_idx: int,
    seed: int,
    version: str,
    game_id: str,
    deterministic: bool = False,
    record_replay: bool = False,
) -> dict[str, Any]:
    st = env.reset(env_id=env_id, p1_deck_idx=p1_idx, p2_deck_idx=p2_idx, seed=seed)
    traj: list[dict[str, Any]] = []
    traces: list[dict[str, Any]] = []
    frames: list[dict[str, Any]] = []
    prev_st: dict[str, Any] | None = None
    t2_logged = False
    t2_ok = False
    total_rew = 0.0
    step_i = 0

    deck_p1 = ARCHETYPES_V7[p1_idx]
    deck_p2 = ARCHETYPES_V7[p2_idx]
    m_key = f"{deck_p1.split('/')[0].lower()}_{deck_p2.split('/')[0].lower()}"
    opp_threat_target = deck_threats[p2_idx]
    dev = next(model.parameters()).device

    while not st["done"] and st.get("candidates"):
        actor = st.get("actor", "p1")
        cands = st["candidates"]

        if actor == "p2":
            if opp_model is not None:
                opp_dev = next(opp_model.parameters()).device
                sv, hi, fi, ori = encode_state_v8(st)
                bv = encode_belief_v8(st, cards_db)
                cm_list = [encode_candidate_v8(c) for c in cands]
                cm = np.array([x[0] for x in cm_list], dtype=np.float32)
                s_ids = np.array([x[1] for x in cm_list], dtype=np.int64)
                t_ids = np.array([x[2] for x in cm_list], dtype=np.int64)
                with torch.no_grad():
                    o_idx, _, _, _, _, _, _ = opp_model.select_action(
                        torch.from_numpy(sv).unsqueeze(0).to(opp_dev),
                        torch.from_numpy(bv).unsqueeze(0).to(opp_dev),
                        torch.from_numpy(hi).unsqueeze(0).to(opp_dev),
                        torch.from_numpy(fi).unsqueeze(0).to(opp_dev),
                        torch.from_numpy(ori).unsqueeze(0).to(opp_dev),
                        torch.from_numpy(cm).to(opp_dev),
                        torch.from_numpy(s_ids).to(opp_dev),
                        torch.from_numpy(t_ids).to(opp_dev),
                        deterministic=False,
                    )
                st = env.step(env_id=env_id, action_idx=o_idx, use_bot=False)
            else:
                st = env.step(env_id=env_id, use_bot=True)
            continue

        # p1 decision
        sv, hi, fi, ori = encode_state_v8(st)
        bv = encode_belief_v8(st, cards_db)
        cm_list = [encode_candidate_v8(c) for c in cands]
        cm = np.array([x[0] for x in cm_list], dtype=np.float32)
        s_ids = np.array([x[1] for x in cm_list], dtype=np.int64)
        t_ids = np.array([x[2] for x in cm_list], dtype=np.int64)

        with torch.no_grad():
            idx, prob, lp, val, opp_logits, threat_probs, all_probs = model.select_action(
                torch.from_numpy(sv).unsqueeze(0).to(dev),
                torch.from_numpy(bv).unsqueeze(0).to(dev),
                torch.from_numpy(hi).unsqueeze(0).to(dev),
                torch.from_numpy(fi).unsqueeze(0).to(dev),
                torch.from_numpy(ori).unsqueeze(0).to(dev),
                torch.from_numpy(cm).to(dev),
                torch.from_numpy(s_ids).to(dev),
                torch.from_numpy(t_ids).to(dev),
                deterministic=deterministic,
            )

        pred_arch = int(torch.argmax(opp_logits).item())
        pred_name = ARCHETYPES_V7[pred_arch]
        if st.get("turnSeq", 1) in (2, 3) and not t2_logged:
            t2_logged = True
            t2_ok = pred_arch == p2_idx

        trace = build_trace_v8(
            version, game_id, st, cands, all_probs.detach().cpu().numpy(), idx, pred_name, deck_p2, m_key, deck_p1, deck_p2
        )
        traces.append(trace)

        next_st = env.step(env_id=env_id, action_idx=idx, use_bot=False)
        rew = compute_tactical_reward_v8(st, next_st, cands[idx], threat_probs.detach().cpu().numpy(), actor="p1")
        total_rew += rew

        if record_replay:
            frames.append(_snapshot_motor_frame(st, cands[idx], prob, rew, step_i + 1, trace, prev_st))
            prev_st = st

        traj.append({
            "sv": sv, "bv": bv, "hi": hi, "fi": fi, "ori": ori,
            "cm": cm, "s_ids": s_ids, "t_ids": t_ids,
            "act": idx, "lp": lp, "rew": rew, "val": val,
            "done": bool(next_st["done"]),
            "decision_mask": len(cands) > 1,
            "opp_arch": p2_idx,
            "opp_threat": opp_threat_target,
            "cands": cands,
            "st": st,
            "next_st": next_st,
            "prob": prob,
            "trace": trace,
        })
        st = next_st
        step_i += 1

    return {
        "won": st.get("winner") == "p1",
        "reward": total_rew,
        "traj": traj,
        "traces": traces,
        "frames": frames,
        "t2_logged": t2_logged,
        "t2_ok": t2_ok,
        "p1_idx": p1_idx,
        "p2_idx": p2_idx,
    }


def train_v8(
    cards_db: dict[int, dict[str, Any]],
    version: str = "v0.0.10",
    epochs: int = 48,
    games_per_epoch: int = 100,
    eval_games: int = 40,
    lr: float = 3e-4,
    seed: int = 42,
    checkpoint_dir: str = "checkpoints",
    log_dir: str = "logs",
    n_workers: int = 4,
    out_studio_path: str = "datos_telemetria_estudio.json",
) -> None:
    rng = random.Random(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    workers = [MotorV2Env() for _ in range(n_workers)]
    vocab_size = workers[0].vocab_size
    deck_threats = {
        i: compute_deck_threats(d["cardIds"], cards_db)
        for i, d in enumerate(workers[0].decks)
    }
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "cpu"
    print(f"[train_v8] Motor V2 NDJSON ready | device={device} ({gpu_name}) workers={n_workers} vocab_size={vocab_size} decks={[d['id'] for d in workers[0].decks]}")

    model = ActionPointerNetV8(vocab_size=vocab_size).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lr_lambda=lambda ep: max(5e-5 / lr, 1.0 - (ep / max(1, epochs)) * (1.0 - 5e-5 / lr)),
    )
    logger = TelemetryLogger(log_dir=log_dir)
    frozen_pool: list[ActionPointerNetV8] = []
    best_wr = -1.0
    gamma, gae_lambda, clip_eps = 0.98, 0.95, 0.2

    try:
        for epoch in range(1, epochs + 1):
            t_ep = time.perf_counter()
            progress = (epoch - 1) / max(1, epochs - 1)
            entropy_coef = 0.02 - progress * (0.02 - 0.005)
            model.eval()

            def _run_one(g_idx: int) -> dict[str, Any]:
                w = workers[g_idx % n_workers]
                p1_i = (g_idx + epoch) % 4
                p2_i = (p1_i + 1 + (g_idx % 3)) % 4
                opp_m = rng.choice(frozen_pool) if (frozen_pool and g_idx % 2 == 0) else None
                eid = f"e{epoch}_g{g_idx}"
                try:
                    return _run_motor_episode(
                        w, eid, model, opp_m, cards_db, deck_threats,
                        p1_i, p2_i, seed=epoch * 1000 + g_idx, version=version,
                        game_id=f"e{epoch}_g{g_idx:03d}", deterministic=False, record_replay=(g_idx <= 2),
                    )
                finally:
                    try:
                        w._rpc({"cmd": "close", "envId": eid})
                    except Exception:
                        pass

            with ThreadPoolExecutor(max_workers=n_workers) as pool:
                ep_results = list(pool.map(_run_one, range(1, games_per_epoch + 1)))

            b_sv, b_bv, b_hi, b_fi, b_ori = [], [], [], [], []
            b_cm, b_si, b_ti, b_act, b_lp, b_adv, b_ret, b_opp, b_thr, b_dm = [], [], [], [], [], [], [], [], [], []
            ep_wins, ep_rews, t2_tot, t2_ok = 0, [], 0, 0

            for g_idx, res in enumerate(ep_results, 1):
                if res["won"]:
                    ep_wins += 1
                ep_rews.append(res["reward"])
                if res["t2_logged"]:
                    t2_tot += 1
                    if res["t2_ok"]:
                        t2_ok += 1
                if g_idx <= 2 and res["frames"]:
                    replays_dir = Path(log_dir) / "replays"
                    replays_dir.mkdir(parents=True, exist_ok=True)
                    p1_n, p2_n = ARCHETYPES_V7[res["p1_idx"]], ARCHETYPES_V7[res["p2_idx"]]
                    out_p = replays_dir / f"train_{version}_e{epoch}_g{g_idx}.json"
                    out_p.write_text(json.dumps({
                        "scenarioId": f"{version} · Época {epoch} · {p1_n} vs {p2_n}",
                        "source": "training",
                        "training": {"version": version, "epoch": epoch, "game_id": g_idx, "won": res["won"], "reward": round(res["reward"], 4)},
                        "viewer": "p1",
                        "frames": res["frames"],
                    }, indent=2, ensure_ascii=False), encoding="utf-8")
                    for tr in res["traces"]:
                        logger.log_decision_trace(tr)

                trj = res["traj"]
                if not trj:
                    continue
                adv, ret = _compute_gae([x["rew"] for x in trj], [x["val"] for x in trj], [x["done"] for x in trj], gamma, gae_lambda)
                for i, x in enumerate(trj):
                    b_sv.append(x["sv"]); b_bv.append(x["bv"]); b_hi.append(x["hi"]); b_fi.append(x["fi"]); b_ori.append(x["ori"])
                    b_cm.append(x["cm"]); b_si.append(x["s_ids"]); b_ti.append(x["t_ids"])
                    b_act.append(x["act"]); b_lp.append(x["lp"])
                    b_adv.append(float(adv[i])); b_ret.append(float(ret[i]))
                    b_opp.append(x["opp_arch"]); b_thr.append(x["opp_threat"])
                    b_dm.append(x.get("decision_mask", True))

            adv_arr = np.array(b_adv, dtype=np.float32)
            if np.std(adv_arr) > 1e-6:
                adv_arr = (adv_arr - float(np.mean(adv_arr))) / float(np.std(adv_arr))

            # Class-balanced weights for OpponentBeliefHead
            counts = np.bincount(np.array(b_opp, dtype=np.int64), minlength=len(ARCHETYPES_V7)).astype(np.float32)
            cls_w = np.where(counts > 0, len(b_opp) / (len(ARCHETYPES_V7) * np.maximum(1.0, counts)), 1.0)
            cls_w_t = torch.tensor(cls_w, dtype=torch.float32, device=device)

            n_samples = len(b_sv)
            batch_size = min(64, max(1, n_samples))
            model.train()
            p_losses, v_losses, b_losses, t_losses = [], [], [], []

            for _ in range(3):
                perm = torch.randperm(n_samples)
                for start in range(0, n_samples, batch_size):
                    idxs = perm[start : start + batch_size].tolist()
                    bs = len(idxs)
                    max_k = max(b_cm[i].shape[0] for i in idxs)
                    pad_cm = np.zeros((bs, max_k, CAND_DIM_V8), dtype=np.float32)
                    pad_si = np.zeros((bs, max_k), dtype=np.int64)
                    pad_ti = np.zeros((bs, max_k), dtype=np.int64)
                    pad_mk = np.zeros((bs, max_k), dtype=bool)
                    for r_i, si in enumerate(idxs):
                        k_i = b_cm[si].shape[0]
                        pad_cm[r_i, :k_i] = b_cm[si]
                        pad_si[r_i, :k_i] = b_si[si]
                        pad_ti[r_i, :k_i] = b_ti[si]
                        pad_mk[r_i, :k_i] = True

                    logits, vals, opp_logits, thr_logits = model.forward_batched(
                        torch.tensor(np.array([b_sv[i] for i in idxs]), dtype=torch.float32, device=device),
                        torch.tensor(np.array([b_bv[i] for i in idxs]), dtype=torch.float32, device=device),
                        torch.tensor(np.array([b_hi[i] for i in idxs]), dtype=torch.long, device=device),
                        torch.tensor(np.array([b_fi[i] for i in idxs]), dtype=torch.long, device=device),
                        torch.tensor(np.array([b_ori[i] for i in idxs]), dtype=torch.long, device=device),
                        torch.tensor(pad_cm, dtype=torch.float32, device=device),
                        torch.tensor(pad_si, dtype=torch.long, device=device),
                        torch.tensor(pad_ti, dtype=torch.long, device=device),
                        torch.tensor(pad_mk, dtype=torch.bool, device=device),
                    )
                    t_act = torch.tensor([b_act[i] for i in idxs], dtype=torch.long, device=device)
                    t_olp = torch.tensor([b_lp[i] for i in idxs], dtype=torch.float32, device=device)
                    t_adv = torch.tensor([adv_arr[i] for i in idxs], dtype=torch.float32, device=device)
                    t_ret = torch.tensor([b_ret[i] for i in idxs], dtype=torch.float32, device=device)
                    t_opp = torch.tensor([b_opp[i] for i in idxs], dtype=torch.long, device=device)
                    t_thr = torch.tensor(np.array([b_thr[i] for i in idxs]), dtype=torch.float32, device=device)
                    t_dm = torch.tensor([1.0 if b_dm[i] else 0.0 for i in idxs], dtype=torch.float32, device=device)
                    dm_denom = t_dm.sum().clamp(min=1.0)

                    dist = torch.distributions.Categorical(logits=logits)
                    new_lp = dist.log_prob(t_act)
                    ratio = torch.exp(new_lp - t_olp)
                    surr1 = ratio * t_adv
                    surr2 = torch.clamp(ratio, 1.0 - clip_eps, 1.0 + clip_eps) * t_adv
                    p_loss = -(torch.min(surr1, surr2) * t_dm).sum() / dm_denom
                    v_loss = F.mse_loss(vals, t_ret)
                    ent = (dist.entropy() * t_dm).sum() / dm_denom
                    belief_loss = F.cross_entropy(opp_logits, t_opp, weight=cls_w_t)
                    threat_loss = F.binary_cross_entropy_with_logits(thr_logits, t_thr)

                    loss = p_loss + 0.5 * v_loss - entropy_coef * ent + 0.40 * belief_loss + 0.20 * threat_loss
                    optimizer.zero_grad()
                    loss.backward()
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
                    optimizer.step()

                    p_losses.append(float(p_loss.item()))
                    v_losses.append(float(v_loss.item()))
                    b_losses.append(float(belief_loss.item()))
                    t_losses.append(float(threat_loss.item()))

            scheduler.step()
            wr = ep_wins / max(1, games_per_epoch)
            is_best = wr >= best_wr
            if is_best:
                best_wr = wr

            if epoch % 4 == 0:
                snap = copy.deepcopy(model)
                snap.eval()
                frozen_pool.append(snap)
                if len(frozen_pool) > 3:
                    frozen_pool.pop(0)

            rec = logger.log_epoch(
                version=version, epoch=epoch, games=games_per_epoch, win_rate=wr,
                avg_reward=float(np.mean(ep_rews)), policy_loss=float(np.mean(p_losses)),
                value_loss=float(np.mean(v_losses)), entropy=entropy_coef,
                extra={
                    "belief_loss": round(float(np.mean(b_losses)), 4),
                    "threat_loss": round(float(np.mean(t_losses)), 4),
                    "t2_belief_acc": round(t2_ok / max(1, t2_tot) * 100.0, 1),
                    "elapsed_s": round(time.perf_counter() - t_ep, 2),
                },
            )
            save_checkpoint(model, version, epoch, metrics=rec, checkpoints_dir=checkpoint_dir, is_best=is_best)
            print(
                f"[epoch {epoch:02d}/{epochs}] wr={wr:.1%} rew={rec['avg_reward']:.2f} "
                f"b_loss={rec['belief_loss']:.3f} t_loss={rec['threat_loss']:.3f} "
                f"t2_bel={rec['t2_belief_acc']:.1f}% ({rec['elapsed_s']}s)"
            )

        best_p = Path(checkpoint_dir) / version / "best.pt"
        best_model, _ = load_checkpoint(best_p, device=device)
        export_studio_v8(best_model, cards_db, Path(out_studio_path), eval_games, version, Path(log_dir), workers)
    finally:
        for w in workers:
            w.close()


def _eval_matchup_v8(
    model: ActionPointerNetV8,
    workers: list[MotorV2Env],
    cards_db: dict[int, dict[str, Any]],
    deck_threats: dict[int, np.ndarray],
    own_idx: int,
    opp_idx: int,
    matchup_key: str,
    n_games: int,
    version: str,
    logger: TelemetryLogger | None,
) -> dict[str, Any]:
    def _run_g(g_i: int) -> dict[str, Any]:
        w = workers[g_i % len(workers)]
        eid = f"ev_{matchup_key}_{own_idx}v{opp_idx}_{g_i}"
        try:
            return _run_motor_episode(
                w, eid, model, None, cards_db, deck_threats,
                own_idx, opp_idx, seed=5000 + own_idx * 100 + opp_idx * 10 + g_i,
                version=version, game_id=f"eval_{matchup_key}_{own_idx}v{opp_idx}_g{g_i:03d}",
                deterministic=True, record_replay=False,
            )
        finally:
            try:
                w._rpc({"cmd": "close", "envId": eid})
            except Exception:
                pass

    with ThreadPoolExecutor(max_workers=len(workers)) as pool:
        results = list(pool.map(_run_g, range(1, n_games + 1)))

    wins, gold_u, gold_o, stag_cnt = 0, 0, 0, 0
    dest_comb, dest_hab, dest_sac = 0, 0, 0
    z_mano, z_campo, z_cem, z_dest, z_tutor = 0, 0, 0, 0, 0
    prob_sum, prob_cnt, t2_ok, t2_tot = 0.0, 0, 0, 0
    mat = np.zeros((8, 10), dtype=float)
    vig_turns = np.zeros(10, dtype=float)
    vig_stag = np.zeros(10, dtype=float)
    ability_stats: dict[str, dict[str, Any]] = {}
    traces_sample: list[dict[str, Any]] = []

    for res in results:
        if res["won"]:
            wins += 1
        if res["t2_logged"]:
            t2_tot += 1
            if res["t2_ok"]:
                t2_ok += 1
        used_abs: list[str] = []

        for step in res["traj"]:
            st = step["st"]
            nst = step["next_st"]
            ch = step["cands"][step["act"]]
            prob = step["prob"]
            tr = step["trace"]
            tc = min(9, max(0, int(st.get("turnSeq", 1)) - 1))

            prob_sum += prob
            prob_cnt += 1
            if logger is not None:
                logger.log_decision_trace(tr)
            traces_sample.append(tr)
            if len(traces_sample) > 30:
                traces_sample.pop(0)

            if st.get("phase") == "VIGIL":
                vig_turns[tc] += 1
                if ch["action_type"] == "PASAR" and int(st.get("gold_available", 0)) >= 1 and len(step["cands"]) > 1:
                    vig_stag[tc] += 1
                    mat[1, tc] += 1
                    stag_cnt += 1

            if any(c["action_type"] == "BAJAR_ORO" for c in step["cands"]):
                gold_o += 1
                if ch["action_type"] == "BAJAR_ORO":
                    gold_u += 1
                    mat[0, tc] += 1

            zo = ch["zone_origin"]
            if ch["action_type"] != "PASAR":
                if zo == "mano": z_mano += 1
                elif zo == "campo": z_campo += 1
                elif zo == "cementerio": z_cem += 1
                elif zo == "destierro": z_dest += 1
                elif zo == "mazo_tutor": z_tutor += 1; mat[7, tc] += 1

            kills = max(0, len(st.get("opp_field", [])) - len(nst.get("opp_field", [])))
            if ch["action_type"] in ("ACTIVAR_CAMPO", "TUTOR_MAZO", "RESPUESTA_BLOQUEO", "USAR_CEMENTERIO"):
                cname = ch.get("card_name") or ch["action_type"]
                tname = ch.get("target_card_name") or "—"
                ab = ability_stats.setdefault(cname, {"uses": 0, "prob_sum": 0.0, "targets": {}, "wins": 0})
                ab["uses"] += 1
                ab["prob_sum"] += prob
                ab["targets"][tname] = ab["targets"].get(tname, 0) + 1
                used_abs.append(cname)

            if ch["action_type"] in ("ACTIVAR_CAMPO", "RESPUESTA_BLOQUEO"):
                mat[6, tc] += 1
                if kills > 0: mat[3, tc] += 1; dest_sac += kills
                else: mat[2, tc] += 1
            elif ch["action_type"] == "JUGAR_MANO" and kills > 0:
                mat[4, tc] += 1; dest_hab += kills
            elif ch["action_type"] in ("ATACAR", "BLOQUEAR") and kills > 0:
                mat[5, tc] += 1; dest_comb += kills

        if res["won"]:
            for cname in set(used_abs):
                if cname in ability_stats:
                    ability_stats[cname]["wins"] += 1

    pct_mat = np.clip((mat / max(1, n_games)) * 100.0, 0, 100).round(1).tolist()
    stag_curve = [round(float(vig_stag[t] / max(1.0, vig_turns[t])) * 100.0, 1) for t in range(10)]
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
        "wr": round(wins / max(1, n_games) * 100.0, 1),
        "stagnation": round(float(np.mean(stag_curve)), 1),
        "bajar_oro_pct": round(gold_u / max(1, gold_o) * 100.0, 1),
        "prob_media_pointer": round(prob_sum / max(1, prob_cnt), 4),
        "t2_belief_acc": round(t2_ok / max(1, t2_tot) * 100.0, 1),
        "mat": pct_mat,
        "stag_curve": stag_curve,
        "z_mano": z_mano, "z_campo": z_campo, "z_cem": z_cem, "z_dest": z_dest, "z_tutor": z_tutor, "stag_cnt": stag_cnt,
        "dest_comb": dest_comb, "dest_hab": dest_hab, "dest_sac": dest_sac,
        "abilities": top_abilities,
        "traces": traces_sample,
    }


def export_studio_v8(
    model: ActionPointerNetV8,
    cards_db: dict[int, dict[str, Any]],
    out_path: Path,
    n_games: int = 40,
    version: str = "nueva_version",
    log_dir: Path = Path("logs"),
    workers: list[MotorV2Env] | None = None,
) -> None:
    own_workers = False
    if workers is None:
        workers = [MotorV2Env() for _ in range(4)]
        own_workers = True

    deck_threats = {i: compute_deck_threats(d["cardIds"], cards_db) for i, d in enumerate(workers[0].decks)}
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
            "motor": "Motor V2 NDJSON",
            "generated_at": now_dt.isoformat(),
            "eval_games_per_matchup": n_games,
            "models": {"v002": "version_a", "v004": version},
            "models_list": ["version_a", version],
            "decks": ["Caballero", "Eterno", "Faerie", "Sacer/Totem"],
        }
    }
    logger = TelemetryLogger(log_dir=log_dir)
    model.eval()

    try:
        for key, name, rA, rB, iA, iB in matchups:
            sa = _eval_matchup_v8(model, workers, cards_db, deck_threats, iA, iB, key, n_games, version, logger)
            sb = _eval_matchup_v8(model, workers, cards_db, deck_threats, iB, iA, key, max(10, n_games // 2), version, None)
            mat_both = [[round((sa["mat"][r][c] + sb["mat"][r][c]) / 2.0, 1) for c in range(10)] for r in range(8)]
            payload[key] = {
                "name": name, "raceA": rA, "raceB": rB, "sampleSize": n_games,
                "kpis": {
                    "v004": {
                        "winrateA": sa["wr"], "stagnation": sa["stagnation"],
                        "bajar_oro_pct": sa["bajar_oro_pct"], "exploitation": sa["bajar_oro_pct"],
                        "prob_media_pointer": sa["prob_media_pointer"], "t2_belief_acc": sa["t2_belief_acc"],
                    },
                    "v002": {
                        "winrateA": sb["wr"], "stagnation": sb["stagnation"],
                        "bajar_oro_pct": sb["bajar_oro_pct"], "exploitation": sb["bajar_oro_pct"],
                        "prob_media_pointer": sb["prob_media_pointer"], "t2_belief_acc": sb["t2_belief_acc"],
                    },
                },
                "heatmaps": {"both": {"v004": mat_both, "v002": sb["mat"]}, "raceA": {"v004": sa["mat"], "v002": sb["mat"]}, "raceB": {"v004": sb["mat"], "v002": sa["mat"]}},
                "destructionMix": {
                    "v004": {"combate": round(sa["dest_comb"] / n_games, 2), "habilidad": round(sa["dest_hab"] / n_games, 2), "sacrificio": round(sa["dest_sac"] / n_games, 2)},
                    "v002": {"combate": round(sb["dest_comb"] / max(1, n_games // 2), 2), "habilidad": round(sb["dest_hab"] / max(1, n_games // 2), 2), "sacrificio": round(sb["dest_sac"] / max(1, n_games // 2), 2)},
                },
                "stagnationCurve": {"v004": sa["stag_curve"], "v002": sb["stag_curve"]},
                "abilities": sa["abilities"],
                "sample_decision_traces": sa["traces"],
            }
    finally:
        if own_workers:
            for w in workers:
                w.close()

    out_text = json.dumps(payload, indent=2, ensure_ascii=False)
    out_path.write_text(out_text, encoding="utf-8")
    exp_dir = out_path.parent / "exports"
    exp_dir.mkdir(parents=True, exist_ok=True)
    ver_p = exp_dir / f"{out_path.stem}_{version}_{ts_tag}.json"
    ver_p.write_text(out_text, encoding="utf-8")
    print(f"[telemetry] Studio JSON {version} exportado en {out_path} y {ver_p}")
