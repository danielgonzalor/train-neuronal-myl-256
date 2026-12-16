import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildLegalPvpDeck, createMatchV2, loadCatalog, loadPvpWhitelist, validatePvpDeck } from "./motor.mjs";

export const DEFAULT_RL_DECK_FILES = [
  "mazos-redes-neuronales/caballero_espada_sagrada.json",
  "mazos-redes-neuronales/eterno_dominios_de_ra.json",
  "mazos-redes-neuronales/faerie_espada_sagrada.json",
  "mazos-redes-neuronales/sacer_totem_dominios_de_ra.json",
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng(arr, rng) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function loadLegalRlDecks(catalog, files = DEFAULT_RL_DECK_FILES) {
  const decks = [];
  for (const file of files) {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const built = buildLegalPvpDeck(raw.entries, catalog);
    const check = validatePvpDeck(built.cardIds);
    if (!built.ok || !check.ok) {
      throw new Error(`Deck ${raw.id || file} failed PvP validation: blocked=${check.blockedIds.join(",")}`);
    }
    decks.push({ id: raw.id, name: raw.name, file, cardIds: built.cardIds, substitutions: built.substitutions });
  }
  return decks;
}

export function buildPvpInstances(p1CardIds, p2CardIds, seed) {
  const rng = mulberry32(seed);
  const p1 = shuffleWithRng(p1CardIds, rng);
  const p2 = shuffleWithRng(p2CardIds, rng);
  const instances = [];
  const deal = (ids, owner) => {
    ids.forEach((defId, idx) => {
      instances.push({
        id: `${owner}-${idx}`,
        defId,
        owner,
        controller: owner,
        zone: idx < 8 ? "hand" : "deck",
        ready: true,
      });
    });
  };
  deal(p1, "p1");
  deal(p2, "p2");
  return instances;
}

export const OBS_DIM = 262;
export const ACTION_DIM = 77;
export const CARD_SLOTS = 74;
const CERTIFIED_IDS = [...loadPvpWhitelist()].sort((a, b) => a - b);
export const VOCAB_SIZE = CERTIFIED_IDS.length + 1; // 0 reserved for <PAD>/unknown
const CARD_INDEX_MAP = new Map(CERTIFIED_IDS.map((id, idx) => [id, idx + 1]));
const PHASES = ["GROUPING", "VIGIL", "DECLARE_ATTACK", "DECLARE_BLOCK", "TALISMAN_WAR", "DAMAGE_ASSIGNMENT", "FINAL", "DRAW"];
const KINDS = ["Aliado", "Talisman", "Arma", "Totem", "Oro"];
const FIELD_ZONES = ["defense", "attack", "support"];

export function cardDefIdToIndex(defId) {
  return CARD_INDEX_MAP.get(defId) ?? 0;
}

function sortedZoneCards(cards, ownerOrCtrl, zoneSet, useController = false) {
  return cards
    .filter((c) => (useController ? c.controller === ownerOrCtrl : c.owner === ownerOrCtrl) && zoneSet.has(c.zone))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function encodeCardIndices(view) {
  const self = view.viewer;
  const opp = self === "p1" ? "p2" : "p1";
  const cards = view.state.cards || [];
  const out = new Array(CARD_SLOTS).fill(0);
  let k = 0;

  const hand = sortedZoneCards(cards, self, new Set(["hand"]), false).slice(0, 10);
  for (let i = 0; i < 10; i++) out[k++] = hand[i] ? cardDefIdToIndex(hand[i].defId) : 0;

  const fieldSet = new Set(FIELD_ZONES);
  for (const player of [self, opp]) {
    const side = sortedZoneCards(cards, player, fieldSet, true).slice(0, 16);
    for (let i = 0; i < 16; i++) out[k++] = side[i] ? cardDefIdToIndex(side[i].defId) : 0;
  }
  for (const player of [self, opp]) {
    const gy = sortedZoneCards(cards, player, new Set(["graveyard"]), false).slice(0, 16);
    for (let i = 0; i < 16; i++) out[k++] = gy[i] ? cardDefIdToIndex(gy[i].defId) : 0;
  }
  return out;
}

export function encodeObservation(view) {
  const s = view.state;
  const self = view.viewer;
  const opp = self === "p1" ? "p2" : "p1";
  const cards = s.cards || [];
  const out = new Array(OBS_DIM).fill(0);
  let k = 0;

  out[k++] = s.turn === self ? 1 : 0;
  out[k++] = Math.max(0, PHASES.indexOf(s.phase)) / PHASES.length;
  out[k++] = Math.min(1, (s.turnSeq ?? 0) / 20);
  out[k++] = Math.min(1, cards.filter((c) => c.controller === self && c.zone === "goldReserve").length / 10);
  out[k++] = Math.min(1, cards.filter((c) => c.controller === self && c.zone === "paidGold").length / 10);
  out[k++] = Math.min(1, (s.counts?.[self]?.deck ?? 0) / 50);
  out[k++] = Math.min(1, (s.counts?.[opp]?.deck ?? 0) / 50);
  out[k++] = Math.min(1, (s.counts?.[opp]?.hand ?? 0) / 10);

  const hand = sortedZoneCards(cards, self, new Set(["hand"]), false).slice(0, 10);
  for (let i = 0; i < 10; i++) {
    const c = hand[i];
    out[k++] = c ? cardDefIdToIndex(c.defId) / VOCAB_SIZE : 0;
    out[k++] = c ? Math.max(0, KINDS.indexOf(c.kind) + 1) / KINDS.length : 0;
    out[k++] = c?.zone === "hand" ? 1 : 0;
  }

  const fieldSet = new Set(FIELD_ZONES);
  const encodeFieldSide = (player) => {
    const side = sortedZoneCards(cards, player, fieldSet, true).slice(0, 16);
    const attachedHosts = new Set(cards.filter((c) => c.attachedTo).map((c) => c.attachedTo));
    for (let i = 0; i < 16; i++) {
      const c = side[i];
      out[k++] = c ? cardDefIdToIndex(c.defId) / VOCAB_SIZE : 0;
      out[k++] = c ? Math.max(0, FIELD_ZONES.indexOf(c.zone) + 1) / FIELD_ZONES.length : 0;
      out[k++] = c ? Math.max(0, KINDS.indexOf(c.kind) + 1) / KINDS.length : 0;
      out[k++] = c ? Math.min(1, (c.strength ?? 0) / 10) : 0;
      out[k++] = c?.ready ? 1 : 0;
      out[k++] = c && attachedHosts.has(c.id) ? 1 : 0;
    }
  };
  encodeFieldSide(self);
  encodeFieldSide(opp);

  const encodeGy = (player) => {
    const gy = sortedZoneCards(cards, player, new Set(["graveyard"]), false).slice(0, 16);
    for (let i = 0; i < 16; i++) out[k++] = gy[i] ? cardDefIdToIndex(gy[i].defId) / VOCAB_SIZE : 0;
  };
  encodeGy(self);
  encodeGy(opp);

  return out;
}

export function encodeActionMask(view) {
  const mask = new Array(ACTION_DIM).fill(0);
  const actions = new Array(ACTION_DIM).fill(null);
  const s = view.state;
  const self = view.viewer;
  const cards = s.cards || [];
  const handIds = sortedZoneCards(cards, self, new Set(["hand"]), false).map((c) => c.id);
  const fieldIds = sortedZoneCards(cards, self, new Set(FIELD_ZONES), true).map((c) => c.id);
  const chooses = [];
  const activates = [];
  const blocks = [];
  const overflow = [];

  for (const a of view.legal) {
    if (a.type === "ADVANCE") {
      mask[0] = 1;
      actions[0] = a;
    } else if (a.type === "PASS_WAR") {
      mask[1] = 1;
      actions[1] = a;
    } else if (a.type === "PLAY") {
      const idx = handIds.indexOf(a.card);
      if (idx >= 0 && idx < 10 && !mask[2 + idx]) {
        mask[2 + idx] = 1;
        actions[2 + idx] = a;
      } else overflow.push(a);
    } else if (a.type === "ATTACK") {
      const idx = fieldIds.indexOf(a.card);
      if (idx >= 0 && idx < 16 && !mask[12 + idx]) {
        mask[12 + idx] = 1;
        actions[12 + idx] = a;
      } else overflow.push(a);
    } else if (a.type === "BLOCK") {
      blocks.push(a);
    } else if (a.type === "CHOOSE") {
      chooses.push(a);
    } else if (a.type === "ACTIVATE") {
      activates.push(a);
    } else {
      overflow.push(a);
    }
  }
  blocks.slice(0, 16).forEach((a, i) => {
    mask[28 + i] = 1;
    actions[28 + i] = a;
  });
  chooses.slice(0, 16).forEach((a, i) => {
    mask[44 + i] = 1;
    actions[44 + i] = a;
  });
  activates.slice(0, 16).forEach((a, i) => {
    mask[60 + i] = 1;
    actions[60 + i] = a;
  });
  const rest = [...blocks.slice(16), ...chooses.slice(16), ...activates.slice(16), ...overflow];
  if (rest.length) {
    mask[76] = 1;
    actions[76] = rest[0];
  }
  return { mask, actions };
}

export function observeState(view) {
  const s = view.state;
  const self = view.viewer;
  const opp = self === "p1" ? "p2" : "p1";
  const cards = s.cards || [];
  return {
    turn: s.turn,
    phase: s.phase,
    turnSeq: s.turnSeq,
    winner: s.winner ?? null,
    selfHandCount: s.counts?.[self]?.hand ?? cards.filter((c) => c.owner === self && c.zone === "hand").length,
    selfDeckCount: s.counts?.[self]?.deck ?? 0,
    oppHandCount: s.counts?.[opp]?.hand ?? 0,
    oppDeckCount: s.counts?.[opp]?.deck ?? 0,
    selfFieldAllies: cards.filter((c) => c.controller === self && (c.zone === "defense" || c.zone === "attack") && c.kind === "Aliado").length,
    oppFieldAllies: cards.filter((c) => c.controller === opp && (c.zone === "defense" || c.zone === "attack") && c.kind === "Aliado").length,
    selfGoldCount: cards.filter((c) => c.controller === self && c.zone === "goldReserve").length,
    legalCount: view.legal.length,
  };
}

export function countCardsByOwner(view) {
  const counts = { p1: 0, p2: 0 };
  for (const c of view.state.cards) {
    if (c.owner === "p1" || c.owner === "p2") counts[c.owner]++;
  }
  if (view.state.counts) {
    counts.p1 += Number(view.state.counts.p1?.deck || 0);
    counts.p2 += Number(view.state.counts.p2?.deck || 0) + Number(view.state.counts.p2?.hand || 0);
  }
  return counts;
}

export function createPvpEnv(catalog, { p1DeckIds, p2DeckIds, seed = 1, maxTurns = 40, maxSteps = 600, shapingWeight = 0.02 }) {
  const v1Check = validatePvpDeck(p1DeckIds);
  const v2Check = validatePvpDeck(p2DeckIds);
  if (!v1Check.ok) throw new Error(`p1DeckIds not PvP certified: ${v1Check.blockedIds.join(",")}`);
  if (!v2Check.ok) throw new Error(`p2DeckIds not PvP certified: ${v2Check.blockedIds.join(",")}`);

  let match = null;
  let steps = 0;

  function activeActor() {
    const l1 = match.view("p1").legal;
    if (l1.length) return "p1";
    const l2 = match.view("p2").legal;
    if (l2.length) return "p2";
    return null;
  }

  function reset(nextSeed = seed) {
    steps = 0;
    const instances = buildPvpInstances(p1DeckIds, p2DeckIds, nextSeed);
    match = createMatchV2(catalog, { profile: "pvp", turn: "p1", phase: "VIGIL", seed: nextSeed, instances });
    const actor = activeActor() ?? "p1";
    const view = match.view(actor);
    return {
      actor,
      actingPlayer: actor,
      rewardActor: actor,
      reward: 0,
      view,
      observation: observeState(view),
      legal: view.legal,
      done: Boolean(view.state.winner),
      truncated: false,
      winner: view.state.winner ?? null,
      turnSeq: view.state.turnSeq ?? 0,
      steps: 0,
    };
  }

  function step(action) {
    const actor = activeActor();
    if (!actor) {
      const view = match.view("p1");
      return {
        actor: null,
        actingPlayer: null,
        rewardActor: "p1",
        reward: 0,
        view,
        observation: observeState(view),
        legal: [],
        done: true,
        truncated: false,
        winner: view.state.winner ?? null,
        turnSeq: view.state.turnSeq ?? 0,
        steps,
      };
    }
    const opp = actor === "p1" ? "p2" : "p1";
    const cur = match.view(actor);
    const prevSelfDeck = cur.state.counts?.[actor]?.deck ?? 0;
    const prevOppDeck = cur.state.counts?.[opp]?.deck ?? 0;

    const res = match.dispatch(actor, { expectedRevision: cur.revision, action });
    if (!res.ok) throw new Error(`Illegal RL action at step ${steps}: ${res.reason} ${JSON.stringify(action)}`);
    steps++;

    const afterActorView = match.view(actor);
    const nextSelfDeck = afterActorView.state.counts?.[actor]?.deck ?? 0;
    const nextOppDeck = afterActorView.state.counts?.[opp]?.deck ?? 0;
    const winner = afterActorView.state.winner ?? null;
    const terminal = winner ? (winner === actor ? 1.0 : -1.0) : 0.0;
    const shaping = shapingWeight * ((prevOppDeck - nextOppDeck) - (prevSelfDeck - nextSelfDeck));
    const reward = terminal + shaping;

    const nextActor = activeActor() ?? actor;
    const nextView = match.view(nextActor);
    const truncated = !winner && (nextView.state.turnSeq >= maxTurns || steps >= maxSteps);
    const done = Boolean(winner) || truncated;
    return {
      actor: nextActor,
      actingPlayer: nextActor,
      rewardActor: actor,
      reward,
      view: nextView,
      observation: observeState(nextView),
      legal: nextView.legal,
      done,
      truncated,
      winner,
      steps,
      turnSeq: nextView.state.turnSeq,
    };
  }

  return { reset, step, getView: (p = "p1") => match.view(p) };
}

export function selectPolicyAction(legal, rng) {
  const choose = legal.filter((a) => a.type === "CHOOSE");
  if (choose.length) return choose[Math.floor(rng() * choose.length)];
  const nonAdvance = legal.filter((a) => a.type !== "ADVANCE" && a.type !== "PASS_WAR");
  if (nonAdvance.length && rng() < 0.75) {
    return nonAdvance[Math.floor(rng() * nonAdvance.length)];
  }
  return legal[Math.floor(rng() * legal.length)];
}

export function runSelfPlayMatch(catalog, { p1DeckIds, p2DeckIds, seed = 1, maxTurns = 10, maxSteps = 160 }) {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const env = createPvpEnv(catalog, { p1DeckIds, p2DeckIds, seed, maxTurns, maxSteps });
  let cur = env.reset(seed);
  const initialCounts = countCardsByOwner(env.getView("p1"));

  while (!cur.done && cur.legal.length) {
    const action = selectPolicyAction(cur.legal, rng);
    cur = env.step(action);
    const p1v = env.getView("p1");
    const counts = countCardsByOwner(p1v);
    if (counts.p1 !== initialCounts.p1 || counts.p2 !== initialCounts.p2) {
      throw new Error(`Card conservation violated on seed ${seed}: got ${JSON.stringify(counts)} vs ${JSON.stringify(initialCounts)}`);
    }
  }

  const finalView = env.getView("p1");
  const finalHash = createHash("sha256").update(JSON.stringify(finalView.state)).digest("hex");
  return {
    seed,
    steps: cur.steps ?? 0,
    turns: finalView.state.turnSeq,
    winner: finalView.state.winner ?? null,
    truncated: Boolean(cur.truncated),
    finalHash,
    cardConservationOk: true,
  };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("pvp-rl-runner.mjs")) {
  const catalog = loadCatalog(JSON.parse(readFileSync("r4/data/cartas.canonicas.v2.json", "utf8")));
  const decks = loadLegalRlDecks(catalog);
  const res = runSelfPlayMatch(catalog, { p1DeckIds: decks[0].cardIds, p2DeckIds: decks[1].cardIds, seed: 42 });
  console.log(JSON.stringify({ decks: decks.map((d) => ({ id: d.id, count: d.cardIds.length })), sampleMatch: res }, null, 2));
}
