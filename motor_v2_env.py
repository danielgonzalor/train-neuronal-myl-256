"""Persistent NDJSON bridge to Motor V2 (pvp-rl-runner.mjs) for ActionPointerNetV8."""

from __future__ import annotations

import json
import os
import subprocess
import threading
from pathlib import Path
from typing import Any

_LOCAL_MOTOR_PKG = Path(__file__).resolve().parent / "motor-v2-pvp-1815"
DEFAULT_TCG_ROOT = _LOCAL_MOTOR_PKG if _LOCAL_MOTOR_PKG.exists() else Path(r"C:\Users\danie\Documents\TCG-GAME-MYL")
WORKER_SCRIPT = Path(__file__).resolve().parent / "motor_v2_pointer_worker.mjs"


class MotorV2Env:
    """Maintains a persistent Node.js subprocess communicating via NDJSON."""

    def __init__(
        self,
        tcg_root: str | Path = DEFAULT_TCG_ROOT,
        max_turns: int = 35,
        max_steps: int = 450,
    ) -> None:
        self.tcg_root = Path(tcg_root)
        self.max_turns = max_turns
        self.max_steps = max_steps
        env = os.environ.copy()
        env["TCG_GAME_MYL_DIR"] = str(self.tcg_root)

        self.proc = subprocess.Popen(
            ["node", "--experimental-strip-types", str(WORKER_SCRIPT)],
            cwd=str(self.tcg_root),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            env=env,
        )
        self._req_id = 0
        self._lock = threading.Lock()
        info = self._rpc({"cmd": "info"})
        self.vocab_size: int = int(info["vocabSize"])
        self.decks: list[dict[str, Any]] = info["decks"]

    def _rpc(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if self.proc.poll() is not None:
                err = self.proc.stderr.read() if self.proc.stderr else ""
                raise RuntimeError(f"Motor V2 worker exited ({self.proc.returncode}): {err}")
            self._req_id += 1
            payload["id"] = self._req_id
            assert self.proc.stdin is not None and self.proc.stdout is not None
            self.proc.stdin.write(json.dumps(payload) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
            if not line:
                err = self.proc.stderr.read() if self.proc.stderr else ""
                raise RuntimeError(f"Empty response from Motor V2 worker: {err}")
            resp = json.loads(line)
            if not resp.get("ok"):
                raise RuntimeError(f"Motor V2 RPC error: {resp.get('error')}")
            return resp

    def reset(self, env_id: str = "default", p1_deck_idx: int = 0, p2_deck_idx: int = 1, seed: int = 1) -> dict[str, Any]:
        return self._rpc({
            "cmd": "reset",
            "envId": env_id,
            "p1DeckIndex": p1_deck_idx,
            "p2DeckIndex": p2_deck_idx,
            "seed": seed,
            "maxTurns": self.max_turns,
            "maxSteps": self.max_steps,
        })

    def step(self, env_id: str = "default", action_idx: int = 0, use_bot: bool = False) -> dict[str, Any]:
        return self._rpc({
            "cmd": "step",
            "envId": env_id,
            "actionIdx": int(action_idx),
            "useBot": bool(use_bot),
        })

    def close(self) -> None:
        if self.proc.poll() is None:
            try:
                if self.proc.stdin:
                    self.proc.stdin.close()
                self.proc.wait(timeout=3)
            except Exception:
                self.proc.kill()
