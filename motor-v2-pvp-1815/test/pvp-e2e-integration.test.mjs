import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildLegalPvpDeck, createMatchV2, loadCatalog, loadPvpWhitelist, validatePvpDeck } from '../motor-v2/motor.mjs';

const catalog = loadCatalog(JSON.parse(readFileSync('r4/data/cartas.canonicas.v2.json', 'utf8')));
const whitelist = loadPvpWhitelist();
const certifiedCards = catalog.cards.filter((c) => whitelist.has(c.id));

const sha = (s) => createHash('sha256').update(s).digest('hex');

function countByOwner(view) {
  const counts = { p1: 0, p2: 0 };
  for (const c of view.state.cards) {
    if (c.owner === 'p1' || c.owner === 'p2') counts[c.owner]++;
  }
  if (view.state.counts) {
    counts.p1 += Number(view.state.counts.p1?.deck || 0);
    counts.p2 += Number(view.state.counts.p2?.deck || 0) + Number(view.state.counts.p2?.hand || 0);
  }
  return counts;
}

function assertNoNaN(state) {
  assert.ok(state && Array.isArray(state.cards), 'state.cards must exist');
  for (const c of state.cards) {
    if (c.strength !== undefined && c.strength !== null) {
      assert.ok(Number.isFinite(c.strength), `non-finite strength on ${c.id}`);
    }
    if (c.cost !== undefined && c.cost !== null) {
      assert.ok(Number.isFinite(c.cost), `non-finite cost on ${c.id}`);
    }
    assert.ok(typeof c.zone === 'string' && c.zone.length > 0, `invalid zone on ${c.id}`);
  }
}

test('PvP loader rejects decks containing any uncertified card (negative test)', () => {
  assert.ok(whitelist.size >= 1185, `Expected at least 1185 certified PvP cards, got ${whitelist.size}`);
  const uncertifiedId = 999999; // ID inexistente / fuera de whitelist (1815/1815 certificadas)
  assert.equal(whitelist.has(uncertifiedId), false);
  assert.throws(
    () =>
      createMatchV2(catalog, {
        profile: 'pvp',
        turn: 'p1',
        phase: 'VIGIL',
        seed: 999,
        instances: [
          { id: 'bad', defId: uncertifiedId, owner: 'p1', controller: 'p1', zone: 'hand', ready: true },
          { id: 'ok', defId: certifiedCards[0].id, owner: 'p2', controller: 'p2', zone: 'deck', ready: true },
        ],
      }),
    (err) => err.code === 'PVP_UNVERIFIED_CARD' && err.blockedIds.includes(uncertifiedId)
  );
});

test('PvP whitelist is portable via motor-v2/data/pvp-whitelist.json without .data/ certification directory', () => {
  const portable = loadPvpWhitelist({ certDir: new URL('./nonexistent-pvp-cert-dir/', import.meta.url) });
  assert.ok(portable.size >= 1185, `Expected portable whitelist >= 1185 IDs, got ${portable.size}`);
  assert.equal(portable.has(999999), false);
  assert.equal(portable.has(certifiedCards[0].id), true);
  const meta = JSON.parse(readFileSync('motor-v2/data/pvp-whitelist.json', 'utf8'));
  assert.equal(meta.count, portable.size);
  assert.equal(meta.canonicalSha256, sha(readFileSync('r4/data/cartas.canonicas.v2.json', 'utf8').replace(/\r\n/g, '\n')));
});

function buildCertifiedMatch(seed) {
  // Deterministic selection of certified Allies & spells per seed
  const allies = certifiedCards.filter((c) => c.identity.cardType === 'Aliado' && c.printed.cost <= 4);
  const pick = (offset) => allies[(seed * 7 + offset) % allies.length].id;

  const instances = [];
  for (const owner of ['p1', 'p2']) {
    const base = owner === 'p1' ? 0 : 13;
    for (let i = 0; i < 4; i++) {
      instances.push({ id: `${owner}_g${i}`, defId: -1, owner, controller: owner, zone: 'goldReserve', ready: true });
    }
    for (let i = 0; i < 4; i++) {
      instances.push({ id: `${owner}_h${i}`, defId: pick(base + i), owner, controller: owner, zone: 'hand', ready: true });
    }
    for (let i = 0; i < 12; i++) {
      instances.push({ id: `${owner}_d${i}`, defId: pick(base + 4 + i), owner, controller: owner, zone: 'deck', ready: true });
    }
  }
  return createMatchV2(catalog, { profile: 'pvp', turn: 'p1', phase: 'VIGIL', seed, instances });
}

function playFullPvpMatch(seed) {
  const m = buildCertifiedMatch(seed);
  assert.equal(m.view('p1').profile, 'pvp');
  const initialCounts = countByOwner(m.view('p1'));
  const MAX_STEPS = 120;
  let steps = 0;

  while (steps < MAX_STEPS) {
    const v1 = m.view('p1');
    const v2 = m.view('p2');
    assertNoNaN(v1.state);
    assert.deepEqual(countByOwner(v1), initialCounts, `Card conservation broken at step ${steps} (seed ${seed})`);

    if (v1.state.winner) break;
    const actor = v1.legal.length ? 'p1' : v2.legal.length ? 'p2' : null;
    if (!actor) break;
    const view = actor === 'p1' ? v1 : v2;
    const legal = view.legal;

    const action =
      legal.find((a) => a.type === 'CHOOSE') ||
      legal.find((a) => a.type === 'PLAY') ||
      legal.find((a) => a.type === 'ATTACK') ||
      legal.find((a) => a.type === 'BLOCK') ||
      legal.find((a) => a.type === 'ADVANCE' || a.type === 'PASS_WAR') ||
      legal[0];

    const res = m.dispatch(actor, { expectedRevision: view.revision, action });
    assert.equal(res.ok, true, `Legal action rejected at step ${steps}: ${JSON.stringify(action)}`);
    steps++;
    if (m.view('p1').state.turnSeq >= 6 && !m.view('p1').state.pending && !m.view('p2').state.pending) break;
  }

  assert.ok(steps < MAX_STEPS, `Exceeded MAX_STEPS (${MAX_STEPS}) on seed ${seed}`);
  const finalView = m.view('p1');
  assertNoNaN(finalView.state);
  assert.deepEqual(countByOwner(finalView), initialCounts, `Final card conservation broken (seed ${seed})`);
  return { steps, turns: finalView.state.turnSeq, winner: finalView.state.winner, hash: sha(JSON.stringify(finalView.state)) };
}

test('PvP E2E: 30 full multi-turn matches with fixed seeds pass all 4 invariants deterministically', () => {
  for (let i = 0; i < 30; i++) {
    const seed = 1001 + i;
    const run1 = playFullPvpMatch(seed);
    const run2 = playFullPvpMatch(seed);
    assert.equal(run1.hash, run2.hash, `Determinism failed on seed ${seed}`);
    assert.ok(run1.steps > 0, `Match on seed ${seed} executed 0 steps`);
  }
});

test('validatePvpDeck accepts certified decks and reports blockedIds for uncertified decks', () => {
  const validDeck = certifiedCards.slice(0, 5).map((c) => c.id);
  const okRes = validatePvpDeck(validDeck);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.total, 5);
  assert.equal(okRes.certifiedCount, 5);
  assert.deepEqual(okRes.blockedIds, []);

  const badDeck = [...validDeck, 999999, 999998, 999999];
  const badRes = validatePvpDeck(badDeck);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.total, 8);
  assert.equal(badRes.certifiedCount, 5);
  assert.equal(badRes.blockedCount, 3);
  assert.deepEqual(badRes.blockedIds, [999999, 999998]);
});

test('buildLegalPvpDeck converts all 4 mazos-redes-neuronales decks to 100% certified PvP decks', () => {
  for (const file of [
    'mazos-redes-neuronales/caballero_espada_sagrada.json',
    'mazos-redes-neuronales/eterno_dominios_de_ra.json',
    'mazos-redes-neuronales/faerie_espada_sagrada.json',
    'mazos-redes-neuronales/sacer_totem_dominios_de_ra.json',
  ]) {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const built = buildLegalPvpDeck(raw.entries, catalog);
    assert.equal(built.ok, true, `${file} must produce a 100% legal PvP deck`);
    assert.equal(built.validation.ok, true);
    assert.equal(built.cardIds.length, raw.entries.reduce((s, e) => s + e.quantity, 0));
  }
});
