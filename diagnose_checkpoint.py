"""Automated post-training diagnostic for MyL V7 (ActionPointerNetV7) checkpoints."""

from __future__ import annotations

import argparse
import json
import random
from collections import Counter
from pathlib import Path

import numpy as np
import torch

from model import ARCHETYPES_V7, ActionPointerNetV7, RedNeuronalCompetitivaV5, load_checkpoint
from train import MyLEnvV7, build_candidates, encode_belief_v7, encode_state_v7, load_catalog_and_decks


def eval_v7_vs_v6(model_v7: ActionPointerNetV7, opp_v6: RedNeuronalCompetitivaV5 | None, cards_db: dict, decks: list, n_games: int = 40) -> dict:
    rng = random.Random(2026)
    wins = 0
    gold_opp = 0
    gold_used = 0
    bloqueo_resp = 0
    probs_list: list[float] = []
    zone_counts: Counter = Counter()
    action_type_counts: Counter = Counter()
    t2_correct, t2_total = 0, 0

    model_v7.eval()
    for _ in range(n_games):
        env = MyLEnvV7(cards_db, decks, rng, logger=None, v006_opponent=opp_v6)
        for _ in range(90):
            st = env.state
            cands = build_candidates(st, cards_db)
            sv = torch.tensor(encode_state_v7(st, cards_db), dtype=torch.float32).unsqueeze(0)
            bv = torch.tensor(encode_belief_v7(st, cards_db), dtype=torch.float32).unsqueeze(0)
            cm = torch.tensor(np.array([c["features"] for c in cands]), dtype=torch.float32)

            with torch.no_grad():
                idx, prob, _, _, opp_logits, _ = model_v7.select_action(sv, bv, cm, deterministic=True)

            if st.get("turn") == 2 and not st.get("belief_logged_t2"):
                st["belief_logged_t2"] = True
                t2_total += 1
                if int(torch.argmax(opp_logits).item()) == int(st.get("opp_true_arch", 0)):
                    t2_correct += 1

            chosen = cands[idx]
            probs_list.append(prob)
            action_type_counts[chosen["action_type"]] += 1
            if chosen["action_type"] != "PASAR":
                zone_counts[chosen["zone_origin"]] += 1

            if any(c["action_type"] == "BAJAR_ORO" for c in cands):
                gold_opp += 1
                if chosen["action_type"] == "BAJAR_ORO":
                    gold_used += 1

            if st.get("phase") == "BLOQUEO" and chosen["action_type"] in ("BLOQUEAR", "ACTIVAR_CAMPO"):
                bloqueo_resp += 1

            _, _, done = env.step(chosen, action_prob=prob)
            if done:
                break

        if env.state.get("winner") == "propio":
            wins += 1

    return {
        "winrate_pct": (wins / max(1, n_games)) * 100.0,
        "t2_belief_pct": (t2_correct / max(1, t2_total)) * 100.0,
        "gold_rate_pct": (gold_used / max(1, gold_opp)) * 100.0,
        "gold_used": gold_used,
        "gold_opp": gold_opp,
        "bloqueo_responses": bloqueo_resp,
        "avg_action_prob": float(np.mean(probs_list)) if probs_list else 0.0,
        "zone_counts": dict(zone_counts),
        "action_type_counts": dict(action_type_counts),
    }


def summarize_events(events_path: Path, version: str) -> None:
    if not events_path.exists():
        return
    cards_played = Counter()
    abilities_act = Counter()
    zone_events = Counter()
    dest_cause = Counter()
    dest_phase = Counter()
    dest_turn = Counter()

    with events_path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            if ev.get("version") != version:
                continue
            et = ev.get("event_type")
            zo = ev.get("zone_origin")
            if zo:
                zone_events[zo] += 1
            if et == "card_played":
                cards_played[ev.get("card_name", "?")] += 1
            elif et == "ability_activated":
                abilities_act[ev.get("card_name", "?")] += 1
            elif et == "ally_destroyed":
                dest_cause[ev.get("cause", "?")] += 1
                dest_phase[ev.get("phase", "?")] += 1
                dest_turn[f"T{ev.get('turn', '?')}"] += 1

    print("\n=== TELEMETRÍA DE EVENTOS (logs/events.jsonl) ===")
    print("Uso acumulado por zona:", dict(zone_events))
    print("Top 10 Cartas Jugadas:")
    for name, cnt in cards_played.most_common(10):
        print(f"  - {name:30s}: {cnt}")
    print("Top 10 Habilidades Activadas:")
    for name, cnt in abilities_act.most_common(10):
        print(f"  - {name:30s}: {cnt}")
    print("Destrucción de Aliados por Causa:", dict(dest_cause))
    print("Destrucción de Aliados por Fase: ", dict(dest_phase))
    print("Destrucción de Aliados por Turno:", dict(sorted(dest_turn.items(), key=lambda x: int(x[0][1:]) if x[0][1:].isdigit() else 99)))


def diagnose(ckpt_path: Path, data_dir: Path, events_path: Path, n_games: int = 40) -> int:
    model, payload = load_checkpoint(ckpt_path, device="cpu")
    cards_db, decks = load_catalog_and_decks(data_dir)
    version = payload.get("version", "v0.0.7")

    opp_v6 = None
    v6_path = ckpt_path.parent.parent / "v0.0.6" / "latest.pt"
    if v6_path.exists():
        m6, _ = load_checkpoint(v6_path, device="cpu")
        if isinstance(m6, RedNeuronalCompetitivaV5):
            opp_v6 = m6

    assert isinstance(model, ActionPointerNetV7), "Checkpoint is not ActionPointerNetV7"
    res = eval_v7_vs_v6(model, opp_v6, cards_db, decks, n_games=n_games)

    print(f"=== DIAGNOSTICO CHECKPOINT: {ckpt_path} ===")
    print(f"Version: {version} | Epoch: {payload.get('epoch')} | Arch: ActionPointerNetV7")
    print(f"[a] WinRate v0.0.7/best.pt vs v0.0.6 ({n_games} partidas): {res['winrate_pct']:.1f}%")
    print(f"[b] Precisión OpponentBeliefHead al Turno 2: {res['t2_belief_pct']:.1f}%")
    print(f"[c] Tasa de Bajar Oro: {res['gold_used']}/{res['gold_opp']} ({res['gold_rate_pct']:.1f}%) | Objetivo > 80%")
    print(f"    Uso por zona (evaluación): {res['zone_counts']}")
    print(f"    Respuestas en BLOQUEO: {res['bloqueo_responses']}")
    print(f"    Probabilidad promedio del Pointer (action_prob): {res['avg_action_prob']:.3f}")
    print(f"    Conteo por tipo de acción: {res['action_type_counts']}")

    summarize_events(events_path, version)
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Diagnóstico MyL V7")
    parser.add_argument("--checkpoint", type=str, default="checkpoints/v0.0.7/best.pt")
    parser.add_argument("--data-dir", type=str, default="data")
    parser.add_argument("--events-path", type=str, default="logs/events.jsonl")
    parser.add_argument("--games", type=int, default=40)
    args = parser.parse_args()
    raise SystemExit(diagnose(Path(args.checkpoint), Path(args.data_dir), Path(args.events_path), n_games=args.games))


if __name__ == "__main__":
    main()
