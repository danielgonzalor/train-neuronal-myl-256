"""Verification script for v0.0.11 surgical fixes over 8 real Motor V2 matches."""

from __future__ import annotations

import numpy as np
import torch

from model import ActionPointerNetV8
from motor_v2_env import MotorV2Env
from train import load_catalog_and_decks
from train_v8 import (
    compute_deck_threats,
    compute_tactical_reward_v8,
    encode_belief_v8,
    encode_candidate_v8,
    encode_state_v8,
)
from pathlib import Path


def main() -> None:
    cards_db, _ = load_catalog_and_decks(Path("data"))
    env = MotorV2Env()
    model = ActionPointerNetV8(vocab_size=env.vocab_size)
    model.eval()

    total_decisions = 0
    forced_checked = 0
    tutor_checked = 0
    weapon_host_checked = 0
    binary_checked = 0
    collisions: list[str] = []

    matchup_pairs = [(0, 1), (0, 2), (1, 2), (1, 3), (2, 0), (2, 3), (3, 0), (3, 1)]
    try:
        for g_idx, (p1_i, p2_i) in enumerate(matchup_pairs, 1):
            st = env.reset(env_id=f"ver_{g_idx}", p1_deck_idx=p1_i, p2_deck_idx=p2_i, seed=800 + g_idx)
            while not st["done"] and st.get("candidates"):
                actor = st.get("actor", "p1")
                cands = st["candidates"]
                if actor == "p2":
                    st = env.step(env_id=f"ver_{g_idx}", use_bot=True)
                    continue

                total_decisions += 1
                feats_list = [encode_candidate_v8(c) for c in cands]

                # 1. Check zero feature collisions when len(candidates) >= 2
                if len(cands) >= 2:
                    seen: dict[bytes, dict] = {}
                    for c, (f, sv_id, tv_id) in zip(cands, feats_list):
                        key = f.tobytes() + int(sv_id).to_bytes(4, "little") + int(tv_id).to_bytes(4, "little")
                        if key in seen:
                            collisions.append(
                                f"T{st.get('turnSeq')} {st.get('phase')} pending={st.get('pending_kind')}: "
                                f"{seen[key]} vs {c}"
                            )
                        else:
                            seen[key] = c

                # 2. Check zero TUTOR_MAZO with card_name=None and zero weapon_host as TUTOR_MAZO
                for c in cands:
                    if c["action_type"] == "TUTOR_MAZO":
                        tutor_checked += 1
                        assert c.get("card_name"), f"TUTOR_MAZO con card_name null: {c}"
                    if c.get("pending_kind") == "weapon_host":
                        weapon_host_checked += 1
                        assert c["action_type"] == "ELEGIR_PORTADOR", f"weapon_host mal etiquetado: {c}"
                    if c["action_type"] in ("DECISION_ACEPTAR", "DECISION_RECHAZAR"):
                        binary_checked += 1

                # Select action with model
                sv, hi, fi, ori = encode_state_v8(st)
                bv = encode_belief_v8(st, cards_db)
                cm = np.array([x[0] for x in feats_list], dtype=np.float32)
                s_ids = np.array([x[1] for x in feats_list], dtype=np.int64)
                t_ids = np.array([x[2] for x in feats_list], dtype=np.int64)
                with torch.no_grad():
                    idx, _, _, _, _, threat_probs, _ = model.select_action(
                        torch.from_numpy(sv).unsqueeze(0),
                        torch.from_numpy(bv).unsqueeze(0),
                        torch.from_numpy(hi).unsqueeze(0),
                        torch.from_numpy(fi).unsqueeze(0),
                        torch.from_numpy(ori).unsqueeze(0),
                        torch.from_numpy(cm),
                        torch.from_numpy(s_ids),
                        torch.from_numpy(t_ids),
                        deterministic=False,
                    )

                next_st = env.step(env_id=f"ver_{g_idx}", action_idx=idx, use_bot=False)
                rew = compute_tactical_reward_v8(st, next_st, cands[idx], threat_probs.numpy(), actor="p1")

                # 3. Check zero reward_step < 0 on forced PASAR in DECLARE_BLOCK / FINAL
                if len(cands) == 1 and cands[0]["action_type"] == "PASAR" and st.get("phase") in ("DECLARE_BLOCK", "FINAL"):
                    forced_checked += 1
                    if not next_st.get("done"):
                        assert rew >= 0.0, f"reward_step < 0 en paso forzado {st.get('phase')}: {rew}"

                st = next_st
    finally:
        env.close()

    assert not collisions, f"Colisiones detectadas ({len(collisions)}):\n" + "\n".join(collisions[:5])
    print(
        f"verify_v11_fixes OK | matches=8 decisions={total_decisions} "
        f"collisions=0 forced_checked={forced_checked} tutor_checked={tutor_checked} "
        f"weapon_host_checked={weapon_host_checked} binary_checked={binary_checked}"
    )


if __name__ == "__main__":
    main()
