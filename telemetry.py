"""Hot JSONL telemetry logger for MyL neural training."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class TelemetryLogger:
    """Writes live training epochs and granular game events to JSONL files."""

    def __init__(self, log_dir: str | Path = "logs") -> None:
        self.log_dir = Path(log_dir)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.epochs_path = self.log_dir / "epochs.jsonl"
        self.events_path = self.log_dir / "events.jsonl"
        self.decision_traces_path = self.log_dir / "decision_traces.jsonl"

    @staticmethod
    def _now_iso() -> str:
        return datetime.now(timezone.utc).isoformat()

    def _append_jsonl(self, path: Path, record: dict[str, Any]) -> None:
        line = json.dumps(record, ensure_ascii=False)
        with path.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
            fh.flush()

    def log_epoch(
        self,
        version: str,
        epoch: int,
        games: int,
        win_rate: float,
        avg_reward: float,
        policy_loss: float,
        value_loss: float = 0.0,
        entropy: float = 0.0,
        extra: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Record an epoch summary to logs/epochs.jsonl."""
        record: dict[str, Any] = {
            "timestamp": self._now_iso(),
            "version": version,
            "epoch": epoch,
            "games": games,
            "win_rate": round(win_rate, 4),
            "avg_reward": round(avg_reward, 4),
            "policy_loss": round(policy_loss, 6),
            "value_loss": round(value_loss, 6),
            "entropy": round(entropy, 6),
        }
        if extra:
            record.update(extra)
        self._append_jsonl(self.epochs_path, record)
        return record

    def log_card_played(
        self,
        version: str,
        epoch: int,
        game_id: int,
        turn: int,
        phase: str,
        owner: str,
        card_id: int | str,
        card_name: str,
        card_type: str = "Aliado",
        cost: int = 0,
        slot: int | None = None,
        zone_origin: str | None = None,
        action_prob: float | None = None,
    ) -> None:
        payload: dict[str, Any] = {
            "timestamp": self._now_iso(),
            "event_type": "card_played",
            "version": version,
            "epoch": epoch,
            "game_id": game_id,
            "turn": turn,
            "phase": phase,
            "owner": owner,
            "card_id": card_id,
            "card_name": card_name,
            "card_type": card_type,
            "cost": cost,
        }
        if slot is not None:
            payload["slot"] = slot
        if zone_origin is not None:
            payload["zone_origin"] = zone_origin
        if action_prob is not None:
            payload["action_prob"] = round(float(action_prob), 4)
        self._append_jsonl(self.events_path, payload)

    def log_ability(
        self,
        version: str,
        epoch: int,
        game_id: int,
        turn: int,
        phase: str,
        owner: str,
        mode: str,
        card_name: str,
        ability_text: str = "",
        slot: int | None = None,
        target_card: str | None = None,
        zone_origin: str | None = None,
        action_prob: float | None = None,
    ) -> None:
        """Log ability usage: mode should be 'activated' or 'triggered'."""
        event_type = "ability_activated" if mode == "activated" else "ability_triggered"
        payload: dict[str, Any] = {
            "timestamp": self._now_iso(),
            "event_type": event_type,
            "mode": mode,
            "version": version,
            "epoch": epoch,
            "game_id": game_id,
            "turn": turn,
            "phase": phase,
            "owner": owner,
            "card_name": card_name,
            "ability_text": ability_text,
        }
        if slot is not None:
            payload["slot"] = slot
        if target_card is not None:
            payload["target_card"] = target_card
        if zone_origin is not None:
            payload["zone_origin"] = zone_origin
        if action_prob is not None:
            payload["action_prob"] = round(float(action_prob), 4)
        self._append_jsonl(self.events_path, payload)

    def log_opponent_belief(
        self,
        version: str,
        epoch: int,
        game_id: int,
        turn: int,
        opp_pred: str,
        opp_true: str,
        opp_correct: bool,
    ) -> None:
        """Log opponent archetype prediction at Turn 2."""
        self._append_jsonl(
            self.events_path,
            {
                "timestamp": self._now_iso(),
                "event_type": "opponent_belief",
                "version": version,
                "epoch": epoch,
                "game_id": game_id,
                "turn": turn,
                "opp_pred": opp_pred,
                "opp_true": opp_true,
                "opp_correct": opp_correct,
            },
        )

    def log_gold_decision(
        self,
        version: str,
        epoch: int,
        game_id: int,
        turn: int,
        phase: str,
        owner: str,
        decision: str,
        gold_available: int,
        gold_spent: int = 0,
        card_name: str | None = None,
    ) -> None:
        """Log gold-related decisions (play gold, pay cost, reserve, etc.)."""
        self._append_jsonl(
            self.events_path,
            {
                "timestamp": self._now_iso(),
                "event_type": "gold_decision",
                "version": version,
                "epoch": epoch,
                "game_id": game_id,
                "turn": turn,
                "phase": phase,
                "owner": owner,
                "decision": decision,
                "gold_available": gold_available,
                "gold_spent": gold_spent,
                "card_name": card_name,
            },
        )

    def log_ally_destroyed(
        self,
        version: str,
        epoch: int,
        game_id: int,
        turn: int,
        phase: str,
        cause: str,
        source_card: str,
        destroyed_ally: str,
        owner: str,
        slot: int | None = None,
    ) -> None:
        """Log ally destruction with cause, source card, destroyed ally, owner (propio/rival), phase, and turn."""
        payload: dict[str, Any] = {
            "timestamp": self._now_iso(),
            "event_type": "ally_destroyed",
            "version": version,
            "epoch": epoch,
            "game_id": game_id,
            "turn": turn,
            "phase": phase,
            "cause": cause,
            "source_card": source_card,
            "destroyed_ally": destroyed_ally,
            "owner": owner,
        }
        if slot is not None:
            payload["slot"] = slot
        self._append_jsonl(self.events_path, payload)

    def log_decision_trace(self, trace: dict[str, Any]) -> None:
        """Append a full counterfactual decision trace to logs/decision_traces.jsonl."""
        self._append_jsonl(self.decision_traces_path, trace)
