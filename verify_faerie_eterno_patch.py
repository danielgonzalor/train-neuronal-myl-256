"""6-match verification for Isengrim el Lobo, Bruja Anis, Diadema Feerica, and story formatting."""

from __future__ import annotations

import json
from pathlib import Path

from model import load_checkpoint
from motor_v2_env import MotorV2Env
from ssr_server import _enrich_replay_frames
from train import load_catalog_and_decks
from train_v8 import _run_motor_episode, compute_deck_threats


def main() -> None:
    cards_db, _ = load_catalog_and_decks(Path("data"))
    env = MotorV2Env()
    model, _ = load_checkpoint(Path("checkpoints/v0.0.11/best.pt"), device="cpu")
    model.eval()
    deck_threats = {i: compute_deck_threats(d["cardIds"], cards_db) for i, d in enumerate(env.decks)}

    # 6 matches: 4x faerie vs eterno (2 vs 1) + 2x faerie vs caballero (2 vs 0)
    pairs = [(2, 1), (2, 1), (2, 1), (2, 1), (2, 0), (2, 0)]
    isengrim_steps = []
    bruja_steps = []
    cem_steps = []
    attack_stories = []

    try:
        for i, (p1_i, p2_i) in enumerate(pairs, 1):
            res = _run_motor_episode(
                env, f"p6_{i}", model, None, cards_db, deck_threats,
                p1_i, p2_i, seed=900 + i, version="v0.0.11",
                game_id=f"patch_g{i}", deterministic=False, record_replay=True,
            )
            enriched = _enrich_replay_frames({"scenarioId": f"patch_g{i}", "frames": res["frames"]})
            if i == 1:
                Path("logs/replays/patch_verify_faerie_eterno.json").write_text(
                    json.dumps(enriched, indent=2, ensure_ascii=False), encoding="utf-8"
                )

            for step, fr in zip(res["traj"], enriched["frames"]):
                ch = step["cands"][step["act"]]
                dec = fr["decision"]
                pd = fr["play_detail"]
                story = fr.get("story", [])

                # 1. Zero TUTOR_MAZO with card_name null
                for c in step["cands"]:
                    if c["action_type"] == "TUTOR_MAZO":
                        assert c.get("card_name") and c.get("card_id"), f"TUTOR_MAZO null: {c}"

                # 2. Zero 'None declaró ataque'
                for line in story:
                    assert "None declaró ataque" not in line, f"Bad story line: {line}"
                    if "declaró ataque con" in line:
                        attack_stories.append(line)

                # Track Isengrim / TUTOR_MAZO
                if dec["action_type"] == "TUTOR_MAZO":
                    assert dec["reward_step"] >= 0.0, f"Tutor negative reward: {dec}"
                    assert pd["card_name"], f"play_detail.card_name empty: {pd}"
                    isengrim_steps.append((i, fr["revision"], dec["narrative"], dec["reward_step"]))

                # Track Bruja Anis draw activation
                if dec.get("card_name") == "Bruja Anis" and dec["action_type"] == "ACTIVAR_CAMPO":
                    assert dec["reward_step"] >= 0.0, f"Bruja Anis negative reward: {dec}"
                    bruja_steps.append((i, fr["revision"], dec["narrative"], dec["reward_step"]))

                # Track cementerio origin (Diadema Feerica / graveyard)
                if dec["zone_origin"] == "cementerio":
                    cem_steps.append((i, fr["revision"], dec["action_type"], dec.get("card_name"), dec["zone_origin"], dec["reward_step"]))
    finally:
        env.close()

    assert attack_stories, "No ATTACK_DECLARED story lines observed"
    print(f"ASSERTS OK | matches=6 tutors={len(isengrim_steps)} bruja_anis={len(bruja_steps)} cementerio={len(cem_steps)} attacks={len(attack_stories)}")
    print("Sample attack story:", attack_stories[0])
    if isengrim_steps:
        print("Sample TUTOR_MAZO:", isengrim_steps[0])
    if bruja_steps:
        print("Sample Bruja Anis:", bruja_steps[0])
    if cem_steps:
        print("Sample Cementerio:", cem_steps[0])


if __name__ == "__main__":
    main()
