import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { loadCatalog } from "./motor.mjs";
import { ACTION_DIM, CARD_SLOTS, OBS_DIM, VOCAB_SIZE, createPvpEnv, encodeActionMask, encodeCardIndices, encodeObservation, loadLegalRlDecks } from "./pvp-rl-runner.mjs";

const catalog = loadCatalog(JSON.parse(readFileSync("r4/data/cartas.canonicas.v2.json", "utf8")));
const defaultDecks = loadLegalRlDecks(catalog);
const envs = new Map();

function formatState(envId, stepRes) {
  const { mask, actions } = encodeActionMask(stepRes.view);
  return {
    envId,
    actor: stepRes.actor,
    actingPlayer: stepRes.actingPlayer ?? stepRes.actor,
    rewardActor: stepRes.rewardActor ?? stepRes.actor,
    reward: stepRes.reward ?? 0,
    turnSeq: stepRes.turnSeq ?? 0,
    done: stepRes.done,
    truncated: stepRes.truncated,
    winner: stepRes.winner ?? null,
    obs: encodeObservation(stepRes.view),
    cardIndices: encodeCardIndices(stepRes.view),
    mask,
    legalCount: stepRes.legal.length,
    _actions: actions,
  };
}

function handleReset(msg) {
  const envId = String(msg.envId ?? "default");
  const p1DeckIds = msg.p1DeckIds ?? defaultDecks[msg.p1DeckIndex ?? 0].cardIds;
  const p2DeckIds = msg.p2DeckIds ?? defaultDecks[msg.p2DeckIndex ?? 1].cardIds;
  const seed = Number(msg.seed ?? 1);
  const env = createPvpEnv(catalog, {
    p1DeckIds,
    p2DeckIds,
    seed,
    maxTurns: Number(msg.maxTurns ?? 40),
    maxSteps: Number(msg.maxSteps ?? 600),
    shapingWeight: msg.shapingWeight !== undefined ? Number(msg.shapingWeight) : 0.02,
  });
  const res = env.reset(seed);
  const formatted = formatState(envId, res);
  envs.set(envId, { env, actions: formatted._actions, mask: formatted.mask });
  const { _actions, ...publicState } = formatted;
  return { id: msg.id ?? null, ok: true, ...publicState };
}

function handleStep(msg) {
  const envId = String(msg.envId ?? "default");
  const entry = envs.get(envId);
  if (!entry) return { id: msg.id ?? null, ok: false, envId, error: "UNKNOWN_ENV" };
  let action = msg.action;
  if (!action) {
    const idx = msg.actionIdx ?? msg.actionIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= entry.mask.length || entry.mask[idx] !== 1) {
      return { id: msg.id ?? null, ok: false, envId, error: "ILLEGAL_ACTION_INDEX", actionIdx: idx };
    }
    action = entry.actions[idx];
  }
  const res = entry.env.step(action);
  const formatted = formatState(envId, res);
  entry.actions = formatted._actions;
  entry.mask = formatted.mask;
  const { _actions, ...publicState } = formatted;
  return { id: msg.id ?? null, ok: true, ...publicState };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: "INVALID_JSON", detail: String(err) }) + "\n");
    return;
  }
  try {
    if (msg.cmd === "info") {
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: true, vocabSize: VOCAB_SIZE, obsDim: OBS_DIM, actionDim: ACTION_DIM, cardSlots: CARD_SLOTS, deckCount: defaultDecks.length, decks: defaultDecks.map((d) => d.id) }) + "\n");
    } else if (msg.cmd === "reset") {
      process.stdout.write(JSON.stringify(handleReset(msg)) + "\n");
    } else if (msg.cmd === "step") {
      process.stdout.write(JSON.stringify(handleStep(msg)) + "\n");
    } else if (msg.cmd === "batch_step") {
      const results = (msg.steps || []).map((s) => handleStep(s));
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: true, results }) + "\n");
    } else if (msg.cmd === "close") {
      envs.delete(String(msg.envId ?? "default"));
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: true, closed: msg.envId ?? "default" }) + "\n");
    } else {
      process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: false, error: `UNKNOWN_CMD:${msg.cmd}` }) + "\n");
    }
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: msg.id ?? null, ok: false, error: String(err) }) + "\n");
  }
});
