"""FastAPI + Jinja2 + SSE live telemetry dashboard for MyL neural training."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.templating import Jinja2Templates

BASE_DIR = Path(__file__).resolve().parent
LOGS_DIR = BASE_DIR / "logs"
REPLAYS_DIR = LOGS_DIR / "replays"
REPLAYS_DB_PATH = LOGS_DIR / "replays.db"
CHECKPOINTS_DIR = BASE_DIR / "checkpoints"
TEMPLATES_DIR = BASE_DIR / "templates"

app = FastAPI(title="MyL 256 Neural Training SSR")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
templates = Jinja2Templates(directory=str(TEMPLATES_DIR))


def _init_replays_db() -> None:
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(REPLAYS_DB_PATH) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS uploaded_replays (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                scenario_id TEXT NOT NULL,
                source TEXT NOT NULL,
                version TEXT NOT NULL,
                created_at TEXT NOT NULL,
                frames_count INTEGER NOT NULL,
                payload_json TEXT NOT NULL
            )
            """
        )
        conn.commit()


_init_replays_db()


def _read_jsonl(path: Path, limit: int | None = None) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    if limit is not None and len(rows) > limit:
        return rows[-limit:]
    return rows


def build_summary() -> dict[str, Any]:
    epochs = _read_jsonl(LOGS_DIR / "epochs.jsonl")
    events = _read_jsonl(LOGS_DIR / "events.jsonl", limit=300)

    event_counts: dict[str, int] = {
        "card_played": 0,
        "ability_activated": 0,
        "ability_triggered": 0,
        "gold_decision": 0,
        "ally_destroyed": 0,
        "opponent_belief": 0,
    }
    zone_counts: dict[str, int] = {
        "mano": 0,
        "campo": 0,
        "cementerio": 0,
        "destierro": 0,
        "mazo_tutor": 0,
    }
    belief_total = 0
    belief_correct = 0
    for ev in events:
        etype = ev.get("event_type", "")
        event_counts[etype] = event_counts.get(etype, 0) + 1
        zo = ev.get("zone_origin")
        if zo in zone_counts:
            zone_counts[zo] += 1
        if etype == "opponent_belief":
            belief_total += 1
            if ev.get("opp_correct"):
                belief_correct += 1

    checkpoints: list[dict[str, Any]] = []
    if CHECKPOINTS_DIR.exists():
        for meta_file in sorted(CHECKPOINTS_DIR.glob("*.meta.json")):
            try:
                checkpoints.append(json.loads(meta_file.read_text(encoding="utf-8")))
            except Exception:
                continue

    best_v7_meta = None
    best_v7_path = CHECKPOINTS_DIR / "v0.0.7" / "best.meta.json"
    if best_v7_path.exists():
        try:
            best_v7_meta = json.loads(best_v7_path.read_text(encoding="utf-8"))
        except Exception:
            pass

    latest_epoch = epochs[-1] if epochs else None
    return {
        "total_epochs": len(epochs),
        "latest_epoch": latest_epoch,
        "epochs": epochs[-50:],
        "event_counts": event_counts,
        "zone_counts": zone_counts,
        "opp_belief_accuracy": round((belief_correct / belief_total) * 100.0, 2) if belief_total else 0.0,
        "best_v7_meta": best_v7_meta,
        "recent_events": list(reversed(events[-25:])),
        "checkpoints": checkpoints,
    }


@app.get("/", response_class=HTMLResponse)
async def index(request: Request) -> HTMLResponse:
    summary = build_summary()
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={"summary": summary},
    )


@app.get("/api/summary", response_class=JSONResponse)
async def api_summary() -> JSONResponse:
    return JSONResponse(content=build_summary())


def _card_label(card_map: dict[str, dict[str, Any]], card_id: str | None) -> str:
    if not card_id:
        return "carta oculta"
    c = card_map.get(card_id)
    if not c:
        return card_id
    name = c.get("name") or f"#{c.get('defId', card_id)}"
    return f'"{name}"'


def _format_frame_story(frame: dict[str, Any], prev_card_map: dict[str, dict[str, Any]]) -> list[str]:
    state = frame.get("state", {})
    curr_map = {c["id"]: c for c in state.get("cards", []) if "id" in c}
    merged_map = {**prev_card_map, **curr_map}
    turn_label = f"T{state.get('turnSeq', '?')} ({state.get('turn', '?')}) · {state.get('phase', '?')}/{state.get('step', '?')}"
    lines: list[str] = []

    for ev in frame.get("events", []):
        et = ev.get("type", "")
        if et == "PHASE_STARTED":
            lines.append(f"[{turn_label}] Inicia fase {ev.get('phase')} (turno {ev.get('turn')}).")
        elif et == "CARD_PLAYED":
            cname = f'"{ev["card_name"]}"' if ev.get("card_name") else _card_label(merged_map, ev.get("card"))
            actor = ev.get("actor") or ev.get("player") or merged_map.get(ev.get("card", ""), {}).get("owner") or state.get("turn") or "p1"
            extra = f" [{ev['action_type']}]" if ev.get("action_type") else ""
            lines.append(f"[{turn_label}] {actor} jugó {cname}{extra}.")
        elif et == "COST_PAID":
            lines.append(f"[{turn_label}] Coste pagado por {_card_label(merged_map, ev.get('source'))}.")
        elif et == "VIRTUAL_GOLD_GENERATED":
            lines.append(
                f"[{turn_label}] {ev.get('player') or state.get('turn') or 'p1'} generó +{ev.get('amount')} oro virtual "
                f"({_card_label(merged_map, ev.get('source'))})."
            )
        elif et == "ABILITY_ACTIVATED":
            cname = f'"{ev["card_name"]}"' if ev.get("card_name") else _card_label(merged_map, ev.get("card"))
            actor = ev.get("actor") or ev.get("player") or merged_map.get(ev.get("card", ""), {}).get("owner") or state.get("turn") or "p1"
            lines.append(f"[{turn_label}] {actor} activó habilidad de {cname}.")
        elif et == "ABILITY_TRIGGERED":
            cname = f'"{ev["card_name"]}"' if ev.get("card_name") else _card_label(merged_map, ev.get("card"))
            lines.append(
                f"[{turn_label}] Se disparó habilidad de {cname} "
                f"({ev.get('timing') or 'trigger'})."
            )
        elif et == "TARGET_SELECTED":
            src_name = ev.get("source_name") or _card_label(merged_map, ev.get("source"))
            tgt_name = ev.get("target_name") or _card_label(merged_map, ev.get("target"))
            lines.append(f"[{turn_label}] Target seleccionado por {src_name}: → {tgt_name}.")
        elif et == "ATTACK_DECLARED":
            cname = f'"{ev["card_name"]}"' if ev.get("card_name") else _card_label(merged_map, ev.get("card"))
            actor = ev.get("actor") or ev.get("player") or ev.get("owner") or merged_map.get(ev.get("card", ""), {}).get("owner") or state.get("turn") or "p1"
            lines.append(f"[{turn_label}] {actor} declaró ataque con {cname}.")
        elif et == "BLOCK_DECLARED":
            cname = f'"{ev["card_name"]}"' if ev.get("card_name") else _card_label(merged_map, ev.get("card"))
            tgt = _card_label(merged_map, ev.get("target")) if ev.get("target") else ""
            lines.append(f"[{turn_label}] {cname} bloqueó" + (f" a {tgt}." if tgt else "."))
        elif et == "WEAPON_EQUIPPED":
            lines.append(
                f"[{turn_label}] Arma {_card_label(merged_map, ev.get('card'))} equipada en "
                f"{_card_label(merged_map, ev.get('target'))}."
            )
        elif et == "ZONE_CHANGED":
            reason = f" ({ev['reason']})" if ev.get("reason") else ""
            lines.append(
                f"[{turn_label}] {_card_label(merged_map, ev.get('card'))} ({ev.get('owner')}): "
                f"{ev.get('from')} → {ev.get('to')}{reason}."
            )
        elif et == "HIDDEN_ZONE_CHANGE":
            lines.append(f"[{turn_label}] Carta oculta ({ev.get('owner')}): {ev.get('from')} → {ev.get('to')}.")
        elif et == "STRENGTH_MODIFIED":
            amt = ev.get("amount", 0)
            sign = "+" if isinstance(amt, (int, float)) and amt >= 0 else ""
            lines.append(f"[{turn_label}] {_card_label(merged_map, ev.get('card'))} fuerza {sign}{amt}.")
        elif et == "DAMAGE_ASSIGNED":
            lines.append(f"[{turn_label}] Daño al castillo de {ev.get('player')}: {ev.get('amount')}.")
        elif et == "GAME_ENDED":
            lines.append(f"[{turn_label}] Fin de partida: gana {ev.get('winner')} ({ev.get('reason', 'regla')}).")
        else:
            lines.append(f"[{turn_label}] {et}")

    if not lines:
        lines.append(f"[{turn_label}] Estado inicial del tablero.")
    return lines


def _build_play_detail(frame: dict[str, Any], card_map: dict[str, dict[str, Any]]) -> dict[str, Any]:
    dec = frame.get("decision")
    if dec:
        played_list = dec.get("played", [])
        ab_obj = dec.get("activated") or {}
        tgt_obj = dec.get("target_selection") or {}
        resolved_cname = (
            dec.get("card_name")
            or (played_list[0].get("name") if played_list else None)
            or ab_obj.get("card")
            or tgt_obj.get("source")
        )
        return {
            "action_type": dec.get("action_type"),
            "card_name": resolved_cname,
            "option_label": dec.get("option_label"),
            "pending_kind": dec.get("pending_kind"),
            "policy_confidence": dec.get("policy_confidence"),
            "reward_step": dec.get("reward_step"),
            "hand": dec.get("hand_snapshot", []),
            "played": played_list,
            "activated": dec.get("activated"),
            "target_selection": dec.get("target_selection"),
            "rejected_candidates": dec.get("rejected_candidates", []),
            "narrative": dec.get("narrative", ""),
            "diff_from_prev": frame.get("diff_from_prev"),
        }
    state_cards = frame.get("state", {}).get("cards", [])
    hand = [{"name": c.get("name", f"#{c.get('defId')}"), "kind": c.get("kind", "")} for c in state_cards if c.get("zone") == "hand"]
    played, activated, target_sel = [], None, None
    for ev in frame.get("events", []):
        et = ev.get("type")
        if et == "CARD_PLAYED":
            c = card_map.get(ev.get("card", ""), {})
            played.append({"name": c.get("name", ev.get("card", "?")), "kind": c.get("kind", "")})
        elif et in ("ABILITY_ACTIVATED", "ABILITY_TRIGGERED"):
            c = card_map.get(ev.get("card", ""), {})
            activated = {"card": c.get("name", ev.get("card", "?")), "mode": "activated" if et == "ABILITY_ACTIVATED" else "triggered", "ability": ev.get("ability", et)}
        elif et in ("BLOCK_DECLARED", "WEAPON_EQUIPPED", "TARGET_SELECTED"):
            src = card_map.get(ev.get("card", ev.get("source", "")), {}).get("name", ev.get("source_name", "?"))
            tgt = card_map.get(ev.get("target", ""), {}).get("name", ev.get("target_name", "?"))
            target_sel = {"source": src, "ability": et, "target": tgt}
    return {
        "action_type": None,
        "policy_confidence": None,
        "reward_step": None,
        "hand": hand,
        "played": played,
        "activated": activated,
        "target_selection": target_sel,
        "rejected_candidates": [],
        "narrative": "",
        "diff_from_prev": frame.get("diff_from_prev"),
    }


def _compute_live_stats(
    frame: dict[str, Any],
    prev_cards_played: int,
) -> tuple[dict[str, Any], int]:
    st = frame.get("state", {})
    cards = st.get("cards", [])
    dec = frame.get("decision") or {}
    atype = dec.get("action_type")

    p1_played_delta = 1 if atype in ("BAJAR_ORO", "JUGAR_MANO", "EQUIPAR", "TUTOR_MAZO", "USAR_CEMENTERIO", "USAR_DESTIERRO") else 0
    if not dec:
        p1_played_delta = sum(1 for ev in frame.get("events", []) if ev.get("type") == "CARD_PLAYED" and ev.get("actor") == "p1")
    cards_played = prev_cards_played + p1_played_delta

    p1_hand = sum(1 for c in cards if (c.get("owner") == "p1") and c.get("zone") == "hand")
    p2_hand = st.get("opp_hand_len")
    if p2_hand is None:
        p2_hand = sum(1 for c in cards if (c.get("owner") == "p2") and c.get("zone") == "hand")
        if p2_hand == 0:
            p2_hand = 5

    p1_field_cards = [c for c in cards if (c.get("controller") or c.get("owner")) == "p1" and c.get("zone") in ("defense", "attack", "support")]
    p2_field_cards = [c for c in cards if (c.get("controller") or c.get("owner")) == "p2" and c.get("zone") in ("defense", "attack", "support")]
    p1_def = sum(1 for c in p1_field_cards if c.get("zone") == "defense")
    p2_def = sum(1 for c in p2_field_cards if c.get("zone") == "defense")
    p1_str = sum(float(c.get("strength") or 0) for c in p1_field_cards)
    p2_str = sum(float(c.get("strength") or 0) for c in p2_field_cards)

    p1_gold = st.get("gold_total")
    if p1_gold is None:
        p1_gold = sum(1 for c in cards if (c.get("controller") or c.get("owner")) == "p1" and c.get("zone") in ("goldReserve", "paidGold"))
    p2_gold = st.get("opp_gold_total")
    if p2_gold is None:
        p2_gold = sum(1 for c in cards if (c.get("controller") or c.get("owner")) == "p2" and c.get("zone") in ("goldReserve", "paidGold"))
        if p2_gold == 0:
            p2_gold = max(1, int(st.get("turnSeq", 1)) // 2)

    p1_visible = sum(1 for c in cards if c.get("owner") == "p1")
    p2_visible = sum(1 for c in cards if c.get("owner") == "p2")
    p1_deck = st.get("self_deck_len")
    if p1_deck is None:
        p1_deck = max(0, 50 - p1_visible)
    p2_deck = st.get("opp_deck_len")
    if p2_deck is None:
        p2_deck = max(0, 50 - p2_visible - int(p2_hand))

    adv_score = (
        1.5 * (len(p1_field_cards) - len(p2_field_cards))
        + 0.4 * (p1_str - p2_str)
        + 0.6 * (p1_hand - int(p2_hand))
        + 0.8 * (int(p1_gold) - int(p2_gold))
        + 0.25 * (int(p1_deck) - int(p2_deck))
    )
    import math
    adv_pct = round(100.0 / (1.0 + math.exp(-0.22 * adv_score)), 1)

    return {
        "turnSeq": int(st.get("turnSeq", 1)),
        "p1_gold": int(p1_gold),
        "p2_gold": int(p2_gold),
        "cards_played": int(cards_played),
        "p1_deck": int(p1_deck),
        "p2_deck": int(p2_deck),
        "p1_hand": int(p1_hand),
        "p2_hand": int(p2_hand),
        "p1_field": len(p1_field_cards),
        "p2_field": len(p2_field_cards),
        "p1_defense": p1_def,
        "p2_defense": p2_def,
        "p1_strength": int(p1_str),
        "p2_strength": int(p2_str),
        "advantage_score": round(adv_score, 2),
        "advantage_pct": adv_pct,
    }, cards_played


def _enrich_replay_frames(data: dict[str, Any]) -> dict[str, Any]:
    prev_map: dict[str, dict[str, Any]] = {}
    enriched_frames: list[dict[str, Any]] = []
    cards_played_cum = 0
    for frame in data.get("frames", []):
        story = _format_frame_story(frame, prev_map)
        curr_map = {c["id"]: c for c in frame.get("state", {}).get("cards", []) if "id" in c}
        merged_map = {**prev_map, **curr_map}
        play_detail = _build_play_detail(frame, merged_map)
        live_stats, cards_played_cum = _compute_live_stats(frame, cards_played_cum)
        prev_map = merged_map
        enriched_frames.append({**frame, "story": story, "play_detail": play_detail, "live_stats": live_stats})
    data["frames"] = enriched_frames
    return data


def _load_replay_raw(replay_id: str) -> dict[str, Any] | None:
    safe_id = Path(replay_id).name
    with sqlite3.connect(REPLAYS_DB_PATH) as conn:
        row = conn.execute("SELECT payload_json FROM uploaded_replays WHERE id = ?", (safe_id,)).fetchone()
        if row:
            return json.loads(row[0])
    path = REPLAYS_DIR / f"{safe_id}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return None


@app.get("/api/replays", response_class=JSONResponse)
async def api_list_replays() -> JSONResponse:
    items: list[dict[str, Any]] = []
    with sqlite3.connect(REPLAYS_DB_PATH) as conn:
        rows = conn.execute(
            "SELECT id, scenario_id, source, version, created_at, frames_count FROM uploaded_replays ORDER BY created_at DESC"
        ).fetchall()
        for r in rows:
            items.append({
                "id": r[0],
                "scenarioId": r[1],
                "source": r[2],
                "training": {"version": r[3], "created_at": r[4]},
                "frames_count": r[5],
            })

    if REPLAYS_DIR.exists():
        for f in sorted(REPLAYS_DIR.glob("*.json")):
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
                scen = data.get("scenarioId", f.stem)
                deck_pair = scen.split("·")[-1].strip() if "·" in scen else scen
                items.append(
                    {
                        "id": f.stem,
                        "scenarioId": scen,
                        "deck_pair": deck_pair,
                        "source": data.get("source", "motor-v2"),
                        "training": data.get("training"),
                        "frames_count": len(data.get("frames", [])),
                    }
                )
            except Exception:
                continue
    order = {"sqlite": 0, "training": 1, "motor-v2": 2}
    items.sort(key=lambda x: (order.get(x["source"], 9), x["id"]))
    return JSONResponse(content={"replays": items})


@app.post("/api/replays/upload", response_class=JSONResponse)
async def api_upload_replay(file: UploadFile = File(...)) -> JSONResponse:
    raw_bytes = await file.read()
    try:
        data = json.loads(raw_bytes.decode("utf-8"))
    except Exception as exc:
        return JSONResponse(status_code=400, content={"error": f"JSON inválido: {exc}"})

    now_dt = datetime.now(timezone.utc)
    ts_tag = now_dt.strftime("%Y%m%d_%H%M%S")
    stem = Path(file.filename or "replay").stem.replace(" ", "_")
    version = (
        data.get("_meta", {}).get("version")
        or data.get("training", {}).get("version")
        or "custom"
    )
    replay_id = f"db_{stem}_{version}_{ts_tag}"
    scenario_id = data.get("scenarioId") or f"{stem} ({version})"
    frames_count = len(data.get("frames", []))

    with sqlite3.connect(REPLAYS_DB_PATH) as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO uploaded_replays
            (id, filename, scenario_id, source, version, created_at, frames_count, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                replay_id,
                file.filename or f"{stem}.json",
                scenario_id,
                "sqlite",
                version,
                now_dt.isoformat(),
                frames_count,
                json.dumps(data, ensure_ascii=False),
            ),
        )
        conn.commit()
    return JSONResponse(content={"status": "ok", "id": replay_id, "scenarioId": scenario_id, "frames_count": frames_count})


@app.get("/api/replays/{replay_id}", response_class=JSONResponse)
async def api_get_replay(replay_id: str) -> JSONResponse:
    data = _load_replay_raw(replay_id)
    if data is None:
        return JSONResponse(status_code=404, content={"error": "Replay no encontrado"})
    return JSONResponse(content=_enrich_replay_frames(data))


@app.get("/api/replays/{replay_id}/download")
async def api_download_replay(replay_id: str) -> Response:
    data = _load_replay_raw(replay_id)
    if data is None:
        return JSONResponse(status_code=404, content={"error": "Replay no encontrado"})
    version = data.get("training", {}).get("version") or data.get("_meta", {}).get("version") or "nueva_version"
    ts_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    safe_id = Path(replay_id).name
    dl_name = f"{safe_id}_{version}_{ts_tag}.json"
    return Response(
        content=json.dumps(data, indent=2, ensure_ascii=False),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{dl_name}"'},
    )


@app.get("/api/studio/download")
async def api_download_studio() -> Response:
    studio_path = BASE_DIR / "datos_telemetria_estudio.json"
    if not studio_path.exists():
        return JSONResponse(status_code=404, content={"error": "datos_telemetria_estudio.json no encontrado"})
    data = json.loads(studio_path.read_text(encoding="utf-8"))
    version = data.get("_meta", {}).get("version") or "nueva_version"
    ts_tag = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    dl_name = f"datos_telemetria_estudio_{version}_{ts_tag}.json"
    return Response(
        content=json.dumps(data, indent=2, ensure_ascii=False),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{dl_name}"'},
    )


@app.get("/api/decision-traces", response_class=JSONResponse)
async def api_decision_traces(matchup: str = "", game_id: str = "", limit: int = 60) -> JSONResponse:
    rows = _read_jsonl(LOGS_DIR / "decision_traces.jsonl")
    matchups = sorted({r.get("matchup", "") for r in rows if r.get("matchup")})
    filtered = [
        r for r in rows
        if (not matchup or r.get("matchup") == matchup)
        and (not game_id or r.get("game_id") == game_id)
    ]
    game_ids = sorted({r.get("game_id", "") for r in filtered if r.get("game_id")})
    return JSONResponse(content={
        "matchups": matchups,
        "game_ids": game_ids[-50:],
        "traces": filtered[-limit:],
    })


@app.get("/replay", response_class=HTMLResponse)
async def replay_page(request: Request) -> HTMLResponse:
    return templates.TemplateResponse(request=request, name="replay.html", context={})


@app.get("/stream")
async def stream(request: Request) -> StreamingResponse:
    async def event_generator():
        last_signature = ""
        while True:
            if await request.is_disconnected():
                break
            ep_path = LOGS_DIR / "epochs.jsonl"
            ev_path = LOGS_DIR / "events.jsonl"
            sig = (
                f"{ep_path.stat().st_mtime_ns if ep_path.exists() else 0}:"
                f"{ep_path.stat().st_size if ep_path.exists() else 0}:"
                f"{ev_path.stat().st_mtime_ns if ev_path.exists() else 0}:"
                f"{ev_path.stat().st_size if ev_path.exists() else 0}"
            )
            if sig != last_signature:
                last_signature = sig
                payload = json.dumps(build_summary(), ensure_ascii=False)
                yield f"data: {payload}\n\n"
            else:
                yield ": heartbeat\n\n"
            await asyncio.sleep(0.5)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("ssr_server:app", host="127.0.0.1", port=8000, reload=False)
