import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const tcgRoot = process.env.TCG_GAME_MYL_DIR || "C:\\Users\\danie\\Documents\\TCG-GAME-MYL";
const motorMod = await import(pathToFileURL(`${tcgRoot}/motor-v2/motor.mjs`).href);
const rlMod = await import(pathToFileURL(`${tcgRoot}/motor-v2/pvp-rl-runner.mjs`).href);

const { loadCatalog } = motorMod;
const { VOCAB_SIZE, cardDefIdToIndex, createPvpEnv, loadLegalRlDecks, selectPolicyAction } = rlMod;

const catalog = loadCatalog(JSON.parse(readFileSync(`${tcgRoot}/r4/data/cartas.canonicas.v2.json`, "utf8")));
const defaultDecks = loadLegalRlDecks(catalog);
const defMap = new Map((catalog.cards || catalog).map((c) => [c.id, c]));
const nameToDefMap = new Map();
for (const c of (catalog.cards || catalog)) {
  const n = (c.identity?.name || "").trim().toLowerCase();
  if (n && !nameToDefMap.has(n)) nameToDefMap.set(n, c);
}
const envs = new Map();

function mapActionToCandidate(act, idx, view, actor) {
  const cards = view.state.cards || [];
  const byId = new Map(cards.map((c) => [c.id, c]));
  const phase = view.state.phase;
  const pending = view.state.pending || null;
  const pendingKind = pending?.kind || "";
  const pendingOpts = pending?.options || [];
  const optIdx = pendingOpts.findIndex((o) => o.value === act.value);
  const optObj = optIdx >= 0 ? pendingOpts[optIdx] : null;
  const optLabel = optObj?.label || (typeof act.value === "string" ? act.value : null);

  // Build lookup from viewedDeck / viewedHand if present
  const viewedDeckMap = new Map();
  for (const vc of (pending?.viewedDeck?.cards || [])) {
    if (vc.id) viewedDeckMap.set(vc.id, vc);
  }

  // Find source card when in a pending decision (pending zone or recent triggered/played event)
  const pendingZoneCard = cards.find((c) => c.zone === "pending" && c.owner === actor) || cards.find((c) => c.zone === "pending");
  let recentEvCard = null;
  const evs = view.events || [];
  for (let i = evs.length - 1; i >= 0; i--) {
    if (["ABILITY_TRIGGERED", "ABILITY_ACTIVATED", "CARD_PLAYED"].includes(evs[i].type) && evs[i].card) {
      recentEvCard = byId.get(evs[i].card) || null;
      if (recentEvCard) break;
    }
  }
  const sourceFallback = pendingZoneCard || recentEvCard || null;

  const valStr = typeof act.value === "string" ? act.value : "";
  const valNum = /^\d+$/.test(valStr) ? Number(valStr) : null;
  const srcCard = act.card ? byId.get(act.card) : (valStr ? byId.get(valStr) : null);
  const viewedDeckCard = valStr ? viewedDeckMap.get(valStr) : null;
  const labelDef = optLabel ? nameToDefMap.get(optLabel.trim().toLowerCase()) : null;

  let tgtCard = act.target ? byId.get(act.target) : null;
  let srcDef = srcCard
    ? defMap.get(srcCard.defId)
    : (act.defId ? defMap.get(act.defId)
      : (viewedDeckCard?.defId ? defMap.get(viewedDeckCard.defId)
        : (valNum !== null ? defMap.get(valNum) : null)));
  let tgtDef = tgtCard ? defMap.get(tgtCard.defId) : null;

  let actionType = "PASAR";
  let zoneOrigin = "sistema";
  let isConfirm = null;

  if (act.type === "ADVANCE" || act.type === "PASS_WAR") {
    actionType = "PASAR";
    zoneOrigin = "sistema";
  } else if (act.type === "PLAY") {
    const z = srcCard?.zone || "hand";
    if (srcCard?.kind === "Oro") {
      actionType = "BAJAR_ORO";
      zoneOrigin = "mano";
    } else if (z === "graveyard") {
      actionType = "USAR_CEMENTERIO";
      zoneOrigin = "cementerio";
    } else if (z === "banish") {
      actionType = "USAR_DESTIERRO";
      zoneOrigin = "destierro";
    } else if (srcCard?.kind === "Arma" && act.target) {
      actionType = "EQUIPAR";
      zoneOrigin = "mano";
    } else {
      actionType = "JUGAR_MANO";
      zoneOrigin = "mano";
    }
  } else if (act.type === "ACTIVATE") {
    const z = srcCard?.zone || "defense";
    actionType = z === "graveyard" ? "USAR_CEMENTERIO" : (z === "banish" ? "USAR_DESTIERRO" : "ACTIVAR_CAMPO");
    zoneOrigin = z === "graveyard" ? "cementerio" : (z === "banish" ? "destierro" : "campo");
  } else if (act.type === "ATTACK") {
    actionType = "ATACAR";
    zoneOrigin = "campo";
  } else if (act.type === "BLOCK") {
    actionType = "BLOQUEAR";
    zoneOrigin = "campo";
  } else if (act.type === "CHOOSE") {
    const isBinaryPass = ["pass", "decline", "skip", "done", "continue", "none"].includes(valStr) || Boolean(optLabel && /no encontrar|ninguna|cerrar/i.test(optLabel));
    const isBinaryAccept = ["accept", "pay", "shuffle", "prevent", "resolve"].includes(valStr);
    const isBinaryKind =
      pendingKind === "optional_trigger" ||
      pendingKind === "arturo_optional_shuffle" ||
      pendingKind === "counter_offer" ||
      pendingKind === "destruction_prevention" ||
      pendingKind === "kilgharrah_ability_response" ||
      pendingKind === "after_entry_lab_response" ||
      pendingKind.startsWith("hand_response_");

    if (pendingKind === "weapon_host") {
      actionType = "ELEGIR_PORTADOR";
      zoneOrigin = "campo";
      if (srcCard && !tgtCard) {
        tgtCard = srcCard;
        tgtDef = srcDef;
      }
    } else if (pendingKind === "hand_limit_discard" || pendingKind === "discard_cost" || pendingKind === "discard_effect" || phase === "DRAW") {
      actionType = "DESCARTAR_MANO";
      zoneOrigin = "mano";
    } else if (isBinaryKind || isBinaryPass || isBinaryAccept) {
      actionType = isBinaryPass ? "DECISION_RECHAZAR" : "DECISION_ACEPTAR";
      zoneOrigin = "sistema";
      isConfirm = !isBinaryPass;
      if (!srcDef && sourceFallback) {
        srcDef = defMap.get(sourceFallback.defId) || null;
      }
    } else if (pendingKind === "search_deck" || pendingKind.startsWith("look_top")) {
      actionType = "TUTOR_MAZO";
      zoneOrigin = "mazo_tutor";
      if (!srcDef && labelDef) srcDef = labelDef;
    } else if (
      pendingKind === "target" ||
      pendingKind === "cost_target" ||
      pendingKind === "cemetery_cost_first" ||
      pendingKind === "cemetery_cost_second" ||
      pendingKind === "effect_target_before_cost" ||
      pendingKind === "search_graveyard" ||
      pendingKind === "search_zone" ||
      (srcCard && ["defense", "attack", "support", "graveyard", "banish"].includes(srcCard.zone))
    ) {
      actionType = "ELEGIR_OBJETIVO";
      if (pendingKind === "search_graveyard" || pendingKind === "cemetery_cost_first" || pendingKind === "cemetery_cost_second" || srcCard?.zone === "graveyard") {
        zoneOrigin = "cementerio";
      } else if (srcCard?.zone === "banish") {
        zoneOrigin = "destierro";
      } else {
        zoneOrigin = "campo";
      }
      if (!srcDef && labelDef) srcDef = labelDef;
      if (srcCard && !tgtCard) {
        tgtCard = srcCard;
        tgtDef = srcDef;
      }
    } else {
      actionType = "ELEGIR_OPCION";
      zoneOrigin = "sistema";
      if (!srcDef && labelDef) srcDef = labelDef;
      if (!srcDef && sourceFallback) srcDef = defMap.get(sourceFallback.defId) || null;
    }
  }

  const resolvedSrc = srcCard || (isConfirm !== null ? sourceFallback : null);
  const defId = resolvedSrc?.defId ?? srcDef?.id ?? null;
  const tgtDefId = tgtCard?.defId ?? tgtDef?.id ?? null;
  const rulesText = (srcDef?.printed?.rulesText || "").toLowerCase();
  const cardName =
    srcCard?.name ||
    srcDef?.identity?.name ||
    (viewedDeckCard?.name) ||
    (sourceFallback && isConfirm !== null ? sourceFallback.name : null) ||
    null;

  return {
    index: idx,
    action_type: actionType,
    raw_type: act.type,
    pending_kind: pendingKind || null,
    zone_origin: zoneOrigin,
    card_id: defId,
    card_vocab_idx: defId ? cardDefIdToIndex(defId) : 0,
    card_name: cardName,
    card_kind: srcCard?.kind || srcDef?.identity?.cardType || null,
    cost: Number(srcDef?.printed?.cost ?? 0),
    strength: Number(srcCard?.strength ?? srcDef?.printed?.strength ?? 0),
    race: srcDef?.identity?.race || "",
    rules_text: rulesText.slice(0, 140),
    target_card_id: tgtDefId,
    target_vocab_idx: tgtDefId ? cardDefIdToIndex(tgtDefId) : 0,
    target_card_name: tgtCard?.name || tgtDef?.identity?.name || null,
    target_owner: tgtCard ? (tgtCard.owner === actor ? "propio" : "rival") : null,
    target_cost: Number(tgtDef?.printed?.cost ?? 0),
    target_strength: Number(tgtCard?.strength ?? tgtDef?.printed?.strength ?? 0),
    target_ready: Boolean(tgtCard?.ready),
    option_index: optIdx >= 0 ? optIdx : idx,
    option_count: pendingOpts.length || 1,
    option_label: optLabel,
    is_confirm: isConfirm,
  };
}

function summarizeView(envId, stepRes) {
  const view = stepRes.view;
  const s = view.state;
  const actor = stepRes.actor || view.viewer || "p1";
  const opp = actor === "p1" ? "p2" : "p1";
  const cards = s.cards || [];

  const toCardInfo = (c) => {
    const d = defMap.get(c.defId);
    return {
      id: c.id,
      defId: c.defId,
      vocab_idx: cardDefIdToIndex(c.defId),
      name: c.name || d?.identity?.name || `#${c.defId}`,
      kind: c.kind || d?.identity?.cardType || "Aliado",
      race: d?.identity?.race || "",
      cost: Number(d?.printed?.cost ?? 0),
      strength: Number(c.strength ?? d?.printed?.strength ?? 0),
      zone: c.zone,
      owner: c.owner,
      controller: c.controller,
      ready: Boolean(c.ready),
    };
  };

  const selfHand = cards.filter((c) => c.owner === actor && c.zone === "hand").map(toCardInfo);
  const selfField = cards.filter((c) => c.controller === actor && ["defense", "attack", "support"].includes(c.zone)).map(toCardInfo);
  const oppField = cards.filter((c) => c.controller === opp && ["defense", "attack", "support"].includes(c.zone)).map(toCardInfo);
  const selfGy = cards.filter((c) => c.owner === actor && c.zone === "graveyard").map(toCardInfo);
  const oppGy = cards.filter((c) => c.owner === opp && c.zone === "graveyard").map(toCardInfo);
  const selfExile = cards.filter((c) => c.owner === actor && c.zone === "banish").map(toCardInfo);
  const oppExile = cards.filter((c) => c.owner === opp && c.zone === "banish").map(toCardInfo);
  const goldReserve = cards.filter((c) => c.controller === actor && c.zone === "goldReserve");
  const paidGold = cards.filter((c) => c.controller === actor && c.zone === "paidGold");
  const oppGold = cards.filter((c) => c.controller === opp && (c.zone === "goldReserve" || c.zone === "paidGold"));

  // Revealed rival cards = field + graveyard + banish + oppGold (zero leakage of opp hand/deck)
  const oppRevealed = [...oppField, ...oppGy, ...oppExile, ...oppGold.map(toCardInfo)];

  const legal = view.legal || [];
  const candidates = legal.map((act, idx) => mapActionToCandidate(act, idx, view, actor));

  return {
    envId,
    actor,
    actingPlayer: stepRes.actingPlayer ?? actor,
    rewardActor: stepRes.rewardActor ?? actor,
    reward: stepRes.reward ?? 0,
    turnSeq: s.turnSeq ?? 1,
    phase: s.phase,
    step: s.step,
    pending_kind: s.pending?.kind || null,
    done: Boolean(stepRes.done),
    truncated: Boolean(stepRes.truncated),
    winner: stepRes.winner ?? null,
    gold_available: goldReserve.length,
    gold_total: goldReserve.length + paidGold.length,
    opp_gold_total: oppGold.length,
    self_deck_len: s.counts?.[actor]?.deck ?? 0,
    opp_deck_len: s.counts?.[opp]?.deck ?? 0,
    opp_hand_len: s.counts?.[opp]?.hand ?? 0,
    self_hand: selfHand,
    self_field: selfField,
    opp_field: oppField,
    self_graveyard: selfGy,
    opp_graveyard: oppGy,
    self_exile: selfExile,
    opp_exile: oppExile,
    opp_revealed: oppRevealed,
    candidates,
    events: (view.events || []).slice(-12),
  };
}

function handleReset(msg) {
  const envId = String(msg.envId ?? "default");
  const p1Idx = Number(msg.p1DeckIndex ?? 0);
  const p2Idx = Number(msg.p2DeckIndex ?? 1);
  const p1Deck = defaultDecks[p1Idx] || defaultDecks[0];
  const p2Deck = defaultDecks[p2Idx] || defaultDecks[1];
  const seed = Number(msg.seed ?? 1);
  const env = createPvpEnv(catalog, {
    p1DeckIds: p1Deck.cardIds,
    p2DeckIds: p2Deck.cardIds,
    seed,
    maxTurns: Number(msg.maxTurns ?? 35),
    maxSteps: Number(msg.maxSteps ?? 450),
    shapingWeight: 0.0,
  });
  const res = env.reset(seed);
  envs.set(envId, { env, p1Idx, p2Idx, lastLegal: res.legal });
  const out = summarizeView(envId, res);
  out.p1_deck_id = p1Deck.id;
  out.p2_deck_id = p2Deck.id;
  return { id: msg.id ?? null, ok: true, ...out };
}

function handleStep(msg) {
  const envId = String(msg.envId ?? "default");
  const entry = envs.get(envId);
  if (!entry) return { id: msg.id ?? null, ok: false, error: "UNKNOWN_ENV" };
  let res;
  if (msg.useBot) {
    const act = selectPolicyAction(entry.lastLegal, Math.random);
    res = entry.env.step(act);
  } else {
    const idx = Number(msg.actionIdx ?? 0);
    const act = entry.lastLegal[idx];
    if (!act) return { id: msg.id ?? null, ok: false, error: `ILLEGAL_ACTION_IDX:${idx}` };
    res = entry.env.step(act);
  }
  entry.lastLegal = res.legal || [];
  const out = summarizeView(envId, res);
  out.p1_deck_id = defaultDecks[entry.p1Idx]?.id;
  out.p2_deck_id = defaultDecks[entry.p2Idx]?.id;
  return { id: msg.id ?? null, ok: true, ...out };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: "INVALID_JSON" }) + "\n");
    return;
  }
  try {
    if (msg.cmd === "info") {
      process.stdout.write(JSON.stringify({
        id: msg.id ?? null,
        ok: true,
        vocabSize: VOCAB_SIZE,
        decks: defaultDecks.map((d, idx) => ({ index: idx, id: d.id, name: d.name, cardIds: d.cardIds })),
      }) + "\n");
    } else if (msg.cmd === "reset") {
      process.stdout.write(JSON.stringify(handleReset(msg)) + "\n");
    } else if (msg.cmd === "step") {
      process.stdout.write(JSON.stringify(handleStep(msg)) + "\n");
    } else if (msg.cmd === "close") {
      envs.delete(String(msg.envId ?? "default"));
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: true }) + "\n");
    } else {
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: false, error: `UNKNOWN_CMD:${msg.cmd}` }) + "\n");
    }
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: false, error: String(err) }) + "\n");
  }
});
