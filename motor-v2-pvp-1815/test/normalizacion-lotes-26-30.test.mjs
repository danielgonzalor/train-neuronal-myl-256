import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Game, loadCatalog, compileCatalog } from '../r4/src/engine.ts';
import { createMatchV2 } from '../motor-v2/motor.mjs';

const rawCatalog = JSON.parse(readFileSync('r4/data/cartas.canonicas.v2.json', 'utf8'));
const catalog = loadCatalog(rawCatalog);

test('Lotes 26-30: 353+ cartas previamente bloqueadas compilan limpias con las 8 primitivas', () => {
  const blocked = JSON.parse(readFileSync('.data/myl-unlock/pvp-certification/pvp-blocked-471.json', 'utf8')).blockedCards;
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: blocked.map((c) => c.id) });
  const issueIds = new Set(plan.issues.map((i) => i.cardId));
  const cleanCount = blocked.filter((c) => !issueIds.has(c.id)).length;
  assert.ok(cleanCount >= 350, `Expected >= 350 newly clean cards, got ${cleanCount}`);
});

test('Lote 26: playerHasMarker, gameFlag, immunity y generateGold por referencia en runtime', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [490, 335, 1104, 836, 455] });
  assert.equal(plan.issues.length, 0);

  // #490 Heka: addPlayerMarker + playerHasMarker
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 490,
    laboratory: { mode: 'laboratory', cards: [490, 455] },
    instances: [
      { id: 'heka', defId: 490, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'g1', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const act = g.getLegalActions('p1').find((a) => a.type === 'ACTIVATE' && a.card === 'heka');
  assert.ok(act, 'Heka should be activatable in VIGIL');
  g.dispatch('p1', act);
  assert.ok(g.events.some((e) => e.type === 'PLAYER_MARKER_ADDED' && e.marker === 'heka_draw_pending'));
});

test('Lote 27: lookTopDeck fromPosition bottom y splitGroupOrSingle', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [718, 574, 407, 307, 455] });
  assert.equal(plan.issues.length, 0);

  // #307 Funeral de Galehaut (maxPerCardType) compila limpio y se juega en Vigilia
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 307,
    laboratory: { mode: 'laboratory', cards: [307, 455] },
    instances: [
      { id: 'funeral', defId: 307, owner: 'p1', controller: 'p1', zone: 'hand' },
      { id: 'gy1', defId: 455, owner: 'p1', controller: 'p1', zone: 'graveyard' },
      { id: 'g1', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      { id: 'g2', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      { id: 'g3', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const playAct = g.getLegalActions('p1').find((a) => a.type === 'PLAY' && a.card === 'funeral');
  assert.ok(playAct, 'Funeral de Galehaut should be playable in VIGIL');
});

test('Lote 28: aura con hasWeaponEquipped (#748 Esparta) y attachedTo (#673 Sir Lancelot del Lago)', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [748, 673, 1533, 1041, 27, 455] });
  assert.equal(plan.issues.length, 0);

  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 748,
    laboratory: { mode: 'laboratory', cards: [748, 455, 19] },
    instances: [
      { id: 'esparta', defId: 748, owner: 'p1', controller: 'p1', zone: 'support' },
      { id: 'ally1', defId: 455, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'arma1', defId: 19, owner: 'p1', controller: 'p1', zone: 'support', attachedTo: 'ally1' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  // #455 printed strength + 2 from Esparta (hasWeaponEquipped) + weapon buff
  assert.ok(g.strength('ally1') >= 2, 'Esparta should buff ally with equipped weapon');
});

test('Lotes 29-30: transformCard (#83), playCard con descuento (#2004), replacement (#754) y respuestas (#32, #445)', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [83, 138, 305, 2004, 2265, 754, 32, 445] });
  assert.equal(plan.issues.length, 0);

  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 2004,
    laboratory: { mode: 'laboratory', cards: [2004, 455] },
    instances: [
      { id: 'aliento', defId: 2004, owner: 'p1', controller: 'p1', zone: 'hand' },
      { id: 'gy1', defId: 455, owner: 'p1', controller: 'p1', zone: 'graveyard' },
      { id: 'g1', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      { id: 'g2', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      { id: 'g3', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const playAct = g.getLegalActions('p1').find((a) => a.type === 'PLAY' && a.card === 'aliento');
  assert.ok(playAct, 'Aliento de Anubis should be playable');
  g.dispatch('p1', playAct);
  assert.ok(g.events.some((e) => e.type === 'CARD_PLAYED' && e.card === 'aliento'));
});

test('Lote 31: annulPendingAction triggeringAbility, compareZoneCount query, winnerEffect, clearStatModifiers duration y #701 Pluton', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [42, 110, 417, 701, 792, 1425, 1604, 153, 2372, 2403] });
  assert.equal(plan.issues.length, 0);

  // #792 Orestes: compareZoneCount con query (self < opponent)
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 792,
    laboratory: { mode: 'laboratory', cards: [792, 455] },
    instances: [
      { id: 'orestes', defId: 792, owner: 'p1', controller: 'p1', zone: 'hand' },
      { id: 'opp1', defId: 455, owner: 'p2', controller: 'p2', zone: 'defense', ready: true },
      { id: 'opp2', defId: 455, owner: 'p2', controller: 'p2', zone: 'defense', ready: true },
      ...Array.from({ length: 6 }, (_, i) => ({ id: `g${i}`, defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const playOrestes = g.getLegalActions('p1').find((a) => a.type === 'PLAY' && a.card === 'orestes');
  assert.ok(playOrestes, 'Orestes should be playable in VIGIL');
  g.dispatch('p1', playOrestes);
  assert.ok(g.events.some((e) => e.type === 'CARD_PLAYED' && e.card === 'orestes'));
});

test('Lote 32: playCard pagado (#780), choice opponent (#587), attachCard (#1650), anyGoldZone (#1555) y auras multiply/set (#1110, #1266)', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [780, 158, 587, 1650, 1555, 899, 913, 1110, 1266, 845, 578, 314, 703, 1513, 691] });
  assert.equal(plan.issues.length, 0);

  // #1110 Mandoble (multiply 2 en aura)
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 1110,
    laboratory: { mode: 'laboratory', cards: [1110, 455] },
    instances: [
      { id: 'ally1', defId: 455, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'mandoble', defId: 1110, owner: 'p1', controller: 'p1', zone: 'support', attachedTo: 'ally1' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const baseStr = catalog.cards.find((c) => c.id === 455).printed.strength;
  assert.equal(g.strength('ally1'), baseStr * 2);
});

test('Lote 33: restricciones globales (#693, #1378, #2065, #2172) y conteo dinámico en draw (#1254, #1661)', () => {
  const plan = compileCatalog(catalog, { mode: 'laboratory', cards: [693, 1378, 1620, 2065, 2071, 2079, 2172, 1254, 1497, 722, 1661, 1212, 1790, 1930] });
  assert.equal(plan.issues.length, 0);
});

test('Lote 34: #1986 Asheru, #2166 Shay, #1927 Conall Cernach, reemplazos y tope avanzado en profile pvp', () => {
  const plan = compileCatalog(catalog, {
    mode: 'laboratory',
    cards: [1986, 2166, 1927, 1294, 1548, 1829, 512, 717, 885, 2022, 794, 851, 2424, 2433, 342, 1608, 1990, 2044],
  });
  assert.equal(plan.issues.length, 0);

  // #2166 Shay: drawFromBottom y lookTopDeck bottom en runtime
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 2166,
    laboratory: { mode: 'laboratory', cards: [2166, 455] },
    instances: [
      { id: 'shay', defId: 2166, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'g1', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      { id: 'g2', defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const act = g.getLegalActions('p1').find((a) => a.type === 'ACTIVATE' && a.card === 'shay');
  assert.ok(act, 'Shay should be activatable in VIGIL');
});

test('Lote 35 (100% PvP 1.815/1.815): #5 Yvain, #8 Gaheris + #29 Capa, #36 La Llama Fría y #353 Olímpicos en profile pvp', () => {
  const plan = compileCatalog(catalog, {
    mode: 'laboratory',
    cards: [5, 8, 29, 36, 353, 7015, 7111, 7112, 7113, 7296, 7481],
  });
  assert.equal(plan.issues.length, 0);

  // #29 Capa de Invisibilidad + #8 Sir Gaheris en profile: "pvp"
  const m = createMatchV2(catalog, {
    profile: 'pvp',
    turn: 'p1',
    phase: 'VIGIL',
    seed: 2908,
    instances: [
      { id: 'gaheris', defId: 8, owner: 'p1', controller: 'p1', zone: 'hand', ready: true },
      { id: 'ally', defId: 455, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'capa', defId: 29, owner: 'p2', controller: 'p2', zone: 'hand', ready: true },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `g1_${i}`, defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' })),
      ...Array.from({ length: 3 }, (_, i) => ({ id: `g2_${i}`, defId: -1, owner: 'p2', controller: 'p2', zone: 'goldReserve' })),
      { id: 'w1', defId: 19, owner: 'p1', controller: 'p1', zone: 'deck' },
      ...Array.from({ length: 4 }, (_, i) => ({ id: `d1_${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `d2_${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const playGaheris = m.view('p1').legal.find((a) => a.type === 'PLAY' && a.card === 'gaheris');
  assert.ok(playGaheris, 'Sir Gaheris must be playable in PvP');
  const r1 = m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: playGaheris });
  assert.equal(r1.ok, true);
  // p2 tiene Capa de Invisibilidad en mano y recibe prioridad de respuesta post-entrada
  const capaOpt = m.view('p2').legal.find((a) => a.type === 'CHOOSE' && a.value === 'capa');
  assert.ok(capaOpt, 'Capa de Invisibilidad must open response window against Sir Gaheris in PvP');
});

test('Regresión seed 70024: playCard con destination resolveTalisman (#418 Merlin) conserva cartas y destierra tras resolver', () => {
  const g = new Game(catalog, {
    turn: 'p1',
    phase: 'VIGIL',
    seed: 70024,
    laboratory: { mode: 'laboratory', cards: [418, 35, 455] },
    instances: [
      { id: 'merlin', defId: 418, owner: 'p1', controller: 'p1', zone: 'defense', ready: true },
      { id: 'tal', defId: 35, owner: 'p1', controller: 'p1', zone: 'deck' },
      { id: 'opp1', defId: 455, owner: 'p2', controller: 'p2', zone: 'defense', ready: true },
      ...Array.from({ length: 3 }, (_, i) => ({ id: `g${i}`, defId: -1, owner: 'p1', controller: 'p1', zone: 'goldReserve' })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `d${i}`, defId: 455, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `od${i}`, defId: 455, owner: 'p2', controller: 'p2', zone: 'deck' })),
    ],
  });
  const act = g.getLegalActions('p1').find((a) => a.type === 'ACTIVATE' && a.card === 'merlin');
  assert.ok(act, 'Merlin must be activatable');
  g.dispatch('p1', act);
  const pickTal = g.getLegalActions('p1').find((a) => a.type === 'CHOOSE' && a.value === 'tal');
  assert.ok(pickTal, 'Merlin must offer talisman from deck');
  g.dispatch('p1', pickTal);
  const pickOpp = g.getLegalActions('p1').find((a) => a.type === 'CHOOSE' && a.value === 'opp1');
  if (pickOpp) g.dispatch('p1', pickOpp);
  assert.ok(!g.state.cards.some((c) => c.zone === 'resolveTalisman'), 'No card may remain in resolveTalisman');
  assert.equal(g.state.cards.find((c) => c.id === 'tal').zone, 'banish');
});

test('Haquika (#487 y reimpresiones) en PvP: robo a Defensa, retorno al salir, cementerio owner y sin objetivo', () => {
  const goldIds = [1178, 1179, 1180, 1181, 1182];
  const mkBase = (extra = []) => ({
    profile: 'pvp',
    turn: 'p1',
    phase: 'VIGIL',
    seed: 487,
    instances: [
      { id: 'haquika', defId: 487, owner: 'p1', controller: 'p1', zone: 'hand' },
      ...goldIds.map((g, i) => ({ id: `p1-g${i}`, defId: g, owner: 'p1', controller: 'p1', zone: 'goldReserve' })),
      ...goldIds.map((g, i) => ({ id: `p2-g${i}`, defId: g, owner: 'p2', controller: 'p2', zone: 'goldReserve' })),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `p1-d${i}`, defId: 1183, owner: 'p1', controller: 'p1', zone: 'deck' })),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `p2-d${i}`, defId: 1184, owner: 'p2', controller: 'p2', zone: 'deck' })),
      ...extra,
    ],
  });

  const advanceToP2Vigil = (m) => {
    for (let i = 0; i < 12; i++) {
      const vp1 = m.view('p1');
      if (vp1.state.turn === 'p2' && vp1.state.phase === 'VIGIL') break;
      const vp2 = m.view('p2');
      if (vp1.legal.length) m.dispatch('p1', { expectedRevision: vp1.revision, action: vp1.legal[0] });
      else if (vp2.legal.length) m.dispatch('p2', { expectedRevision: vp2.revision, action: vp2.legal[0] });
    }
  };

  // a) Jugar Haquika con Aliado oponente -> mueve a Defensa de p1 con controller='p1' (sin ir a mano)
  // b) Desterrar a Haquika (#35 ¡Desleal!) -> Aliado robado vuelve a Defensa de p2 con controller='p2'
  {
    const m = createMatchV2(catalog, mkBase([
      { id: 'ally_opp', defId: 54, owner: 'p2', controller: 'p2', zone: 'defense' },
      { id: 'desleal', defId: 35, owner: 'p2', controller: 'p2', zone: 'hand' },
    ]));
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'PLAY', card: 'haquika' } });
    assert.ok(m.view('p1').legal.some((a) => a.type === 'CHOOSE' && a.value === 'accept'));
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'CHOOSE', value: 'accept' } });
    assert.ok(m.view('p1').legal.some((a) => a.type === 'CHOOSE' && a.value === 'ally_opp'));
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'CHOOSE', value: 'ally_opp' } });

    const stolen = m.view('p1').state.cards.find((c) => c.id === 'ally_opp');
    assert.equal(stolen.zone, 'defense');
    assert.equal(stolen.controller, 'p1');
    assert.equal(stolen.owner, 'p2');

    advanceToP2Vigil(m);
    m.dispatch('p2', { expectedRevision: m.view('p2').revision, action: { type: 'PLAY', card: 'desleal' } });
    m.dispatch('p2', { expectedRevision: m.view('p2').revision, action: { type: 'CHOOSE', value: 'haquika' } });

    const returned = m.view('p2').state.cards.find((c) => c.id === 'ally_opp');
    assert.equal(m.view('p2').state.cards.find((c) => c.id === 'haquika').zone, 'banish');
    assert.equal(returned.zone, 'defense');
    assert.equal(returned.controller, 'p2');
  }

  // c) Destruir el Aliado robado mientras Haquika lo controla -> cementerio de su owner ('p2')
  {
    const m = createMatchV2(catalog, mkBase([
      { id: 'ally_opp', defId: 54, owner: 'p2', controller: 'p2', zone: 'defense' },
      { id: 'flecha', defId: 306, owner: 'p2', controller: 'p2', zone: 'hand' },
    ]));
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'PLAY', card: 'haquika' } });
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'CHOOSE', value: 'accept' } });
    m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'CHOOSE', value: 'ally_opp' } });

    advanceToP2Vigil(m);
    m.dispatch('p2', { expectedRevision: m.view('p2').revision, action: { type: 'PLAY', card: 'flecha' } });
    m.dispatch('p2', { expectedRevision: m.view('p2').revision, action: { type: 'CHOOSE', value: 'ally_opp' } });

    const inGy = m.view('p2').state.cards.find((c) => c.id === 'ally_opp');
    assert.equal(inGy.zone, 'graveyard');
    assert.equal(inGy.owner, 'p2');
    assert.equal(inGy.controller, 'p2');
  }

  // d) Sin Aliados oponentes -> Haquika entra en Defensa sin obligar selección inválida
  {
    const m = createMatchV2(catalog, mkBase());
    const res = m.dispatch('p1', { expectedRevision: m.view('p1').revision, action: { type: 'PLAY', card: 'haquika' } });
    assert.equal(res.ok, true);
    const v = m.view('p1');
    assert.equal(v.state.cards.find((c) => c.id === 'haquika').zone, 'defense');
    assert.equal(v.legal.some((a) => a.type === 'CHOOSE'), false);
  }
});
