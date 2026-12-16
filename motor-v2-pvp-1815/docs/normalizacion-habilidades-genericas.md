# Especificación de Normalización de Habilidades Genéricas (Motor MyL v2.2)

## 1. Diagnóstico Arquitectónico de las 471 Cartas Bloqueadas

El análisis de `.data/myl-unlock/pvp-certification/pvp-blocked-471.json` demuestra que la mayoría de las **471 impresiones bloqueadas** no requieren subsistemas exóticos aislados, sino **unificar el contrato AST** entre tres capas de `r4/src/engine.ts`:

1. **Validador estático vs. Runtime existente (~85 cartas):** Primitivas ya implementadas en lotes previos (`gameFlag`, `playerHasMarker`, `immunity.sourceType/controller`, `generateGold` temporal, `attachedTo`, `hasWeaponEquipped`, `hasKeyword`) siguen rechazándose en rutas anidadas del compilador (`effects/*`, `effect/steps/*`, `condition/conditions/*`).
2. **Operaciones de Selección, Búsqueda y Robo Guiado (~145 cartas):** `move`, `draw`, `discard`, `mill`, `lookTopDeck` y los costes de sacrificio/descarte comparten la misma semántica de selección sobre zonas, pero hoy usan esquemas fragmentados (`source`, `fromPosition`, `afterResolutionTo`, `sampleCount`, `bindCountAs`, `cardTypeRef`, `raceRef`).
3. **Ejecutores y Ventanas Faltantes (~82 cartas) + Observación de Escenarios (159 cartas):** Modificadores de jugada con descuento (`costReduction`), `transformCard`, `delayedTrigger`, `replacement` unificado, respuestas desde mano y 159 cartas que ya compilan limpias pero requieren plantillas de escenario en `test/helpers/full-binding-smoke.mjs`.

| Categoría en `pvp-blocked-471.json` | Cartas | Primitiva Genérica Normalizada |
| --- | --- | --- |
| Escenarios sin observar (`escenario`) | 159 | `ScenarioFixtureMatrix` (6 plantillas parametrizadas) |
| Condiciones / selectores / campos pendientes | 83 | `GuidedZoneOperation` + `DynamicQueryRef` + desbloqueo de `Condition` |
| `transformCard` / efectos especiales y costes | 73 | `NormalizedCost` + `PlayWithMods` + `TransformCard` + `DelayedTrigger` |
| Auras no lineales / reemplazos / restricciones | 73 | `ContinuousEvaluator` + `ReplacementHook` + `KeywordAura` |
| Respuestas complejas / multi-resolución / ventanas | 42 | `UnifiedResponseWindow` + `MultiResolutionSelector` |
| Revisión normativa DAR/FAQ (`rule_ambiguous`) | 34 | `LookZoneOperation` + `BoundCountRef` + normalización de catálogo |
| Exclusiones explícitas / `OUT_OF_SCOPE_V2` base | 7 | Normalización puntual de contrato/catálogo |
| **Total** | **471** | **8 primitivas reutilizables** |

---

## 2. Catálogo de Primitivas Genéricas Reutilizables

### 2.1 `GuidedZoneOperation` — Selección, Búsqueda y Robo Guiado Unificado

Unifica toda operación que toma cartas desde una zona (`deck`, `hand`, `graveyard`, `banished`, `play`, `goldReserve`), aplica filtros estáticos o dinámicos, permite selección guiada o automática, mueve/roba/descarta las cartas y enlaza variables para pasos posteriores.

**Códigos que elimina:**
`UNSUPPORTED_FIELD /effect/source`, `UNSUPPORTED_FIELD /effect/target/type`, `UNSUPPORTED_SELECTION`, `UNSUPPORTED_FIELD /effect/fromPosition`, `UNSUPPORTED_FIELD /effect/afterResolutionTo`, `UNSUPPORTED_DRAW`, `UNSUPPORTED_MILL`, `UNSUPPORTED_DISCARD`, `UNBOUND_COUNT_REFERENCE`, `UNSUPPORTED_FIELD /effect/steps/*/bindCountAs`, `cardTypeRef`, `raceRef`, `sharedProperty`, `maxPerCardType`, `uniqueNames`, `hasAbilities`.

```ts
export interface GuidedZoneOperation {
  op: "guidedZoneMove";
  source: {
    player: "self" | "opponent" | "any" | { ref: string };
    zone: "deck" | "hand" | "graveyard" | "banished" | "play" | "goldReserve";
    position?: "top" | "bottom" | "any"; // top = slice(0, n), bottom = slice(-n)
    windowCount?: number | { ref: string }; // ej. mirar/tomar solo entre las primeras N
  };
  query?: NormalizedCardQuery;
  selection: {
    mode: "exact" | "upTo" | "all" | "random";
    count: number | { ref: string };
    optional?: boolean;
    distinctBy?: "cardType" | "name"; // reemplaza maxPerCardType=1 y uniqueNames
  };
  destination: {
    player: "self" | "opponent" | "owner";
    zone: "hand" | "play" | "attack" | "equip" | "graveyard" | "banished" | "deck" | "goldReserve";
    position?: "top" | "bottom" | "shuffle";
    reveal?: boolean;
  };
  afterResolutionTo?: "deckBottom" | "deckTop" | "shuffleDeck" | "graveyard";
  bindings?: {
    bindAs?: string;       // Lista de instancias movidas en x.vars[bindAs]
    bindCountAs?: string;  // Cantidad exacta movida en x.vars[bindCountAs]
  };
}
```

**Extensión de `NormalizedCardQuery` (filtros dinámicos por referencia):**

```ts
export interface NormalizedCardQuery {
  cardType?: string | string[];
  cardTypeRef?: string;          // x.vars[ref].cardType
  race?: string | string[];
  raceRef?: string;              // x.vars[ref].race
  sharedProperty?: "race" | "cardType" | "cost"; // todas las seleccionadas comparten valor
  cost?: { op: "eq" | "lte" | "gte" | "lt" | "gt"; value: number | { ref: string } };
  hasAbilities?: boolean;
  hasKeyword?: string;
  hasWeaponEquipped?: boolean;
  attachedTo?: { ref: string } | "self";
  isSelf?: boolean;
  isBlocking?: boolean;
  isBlocked?: boolean;
  isUnblocked?: boolean;
  and?: NormalizedCardQuery[];
  or?: NormalizedCardQuery[];
}
```

**Cartas normalizadas directamente:**
`#2431 Fiodhain`, `#417 Nimue`, `#716 Crear Talisman`, `#800 Aker`, `#922 Madre del Sol`, `#718 Templo de Isis`, `#1567 Anfitrite`, `#580 Duamutef`, `#884 Akhet`, `#895 Hathor la Dorada`, `#418 Merlin`, `#816 Archimago`, `#898 Horus en el viento`, `#1035/#1263 Aulladores`, `#57 Afrodita`, `#463 Cleopatra VII`, `#407 Ataque Fulminante`, `#307 Funeral de Galehaut`, `#322 Ofrendas al Dragon`, `#2459 Caminar las Estrellas`, `#1326 La Ira de Tifon`, `#574 Flechas de Lava`, `#703 Tributo Sangriento`, `#1705 Sajones`, `#1817 Macda Tho`, `#764 Fand Sidhe`, `#1254 Rey Pescador`, `#1497 Coliseo`, `#722 Alberitch Sidhe`, `#1661 Avalon`.

---

### 2.2 `LookZoneOperation` — Inspección y Distribución de Tope y Mano

Generaliza `lookTopDeck` para operar tanto sobre el **castillo** como sobre la **mano** (propia o rival), soportando muestreo aleatorio (`sampleCount`), partición por filtros (`groupQuery` / `singleQuery`) y pago opcional para conservar/jugar cartas vistas.

**Códigos que elimina:**
`UNSUPPORTED_HAND_LOOK`, `UNSUPPORTED_TOP_LOOK`, `UNSUPPORTED_TOP_DISTRIBUTION`, `TOP_LOOK_TEXT_REVIEW_REQUIRED`, `UNSUPPORTED_FIELD /effect/sampleCount`, `groupQuery`, `singleQuery`, `distribution/payCost`, `pickedPosition`, `restPosition`.

```ts
export interface LookZoneOperation {
  op: "lookZone";
  targetPlayer: "self" | "opponent";
  zone: "deck" | "hand";
  count: number | { ref: string };
  sampleMode?: "top" | "random"; // random habilita sampleCount
  revealTo?: "actor" | "all";
  distribution:
    | {
        mode: "reorder";
        position: "top" | "bottom";
      }
    | {
        mode: "split";
        query?: NormalizedCardQuery;
        groupQuery?: NormalizedCardQuery;
        singleQuery?: NormalizedCardQuery;
        pickCount?: number | "all";
        optionalPayCost?: { gold: number };
        pickedTo: { zone: "hand" | "play" | "graveyard" | "banished" | "deck"; position?: "top" | "bottom" };
        restTo: { zone: "deck" | "hand" | "graveyard" | "banished"; position?: "top" | "bottom" | "shuffle" };
      };
  bindings?: {
    bindAs?: string;
    bindCountAs?: string;
  };
}
```

**Cartas normalizadas directamente:**
`#564 Maldicion Lunar`, `#1191 Ricardo Corazon de Leon`, `#7116 Cultistas del Dragón`, `#174 Despertar`, `#429 Voz de la Tierra`, `#810 Neferhetepes`, `#1772 Guardian Incesante`, `#353 Olimpicos`, `#794 Patroclo`, `#851 Pale`, `#2424 Musa Urania`, `#342 Rhiannon`, `#1608 El Dagda Mor`, `#1990 Kiya`, `#2166 Shay`, `#2433 Anfiarao`, `#2044 Ramla`, `#2458 Fruto Fiodhain`.

---

### 2.3 `NormalizedCost` — Costes con Filtro, Posición, Auto-Pago y Anulación

Reemplaza las variantes rígidas de costes de activación y de anulación por tres primitivas composables que reutilizan `GuidedZoneOperation`.

**Códigos que elimina:**
`UNSUPPORTED_FIELD /costs/*/filter`, `UNSUPPORTED_FIELD /costs/*/position`, `UNSUPPORTED_ZONE /costs/*`, `UNSUPPORTED_SELECTION /costs/*`, `UNSUPPORTED_COST (paySelfGold)`, `UNSUPPORTED_COUNTER_COST`, `INVALID_COST`.

```ts
export type NormalizedCost =
  | {
      type: "payGold";
      amount: number | { ref: string };
      source?: "any" | "self"; // "self" paga usando exclusivamente la carta fuente en goldReserve
    }
  | {
      type: "zoneTransferCost";
      transfer: Omit<GuidedZoneOperation, "op">; // soporta filter, position, toZone y selection.mode="random"|"exact"
    }
  | {
      type: "counterCost"; // para anular jugadas/habilidades pagando oro, descartando o desterrando
      payment: NormalizedCost;
    };
```

**Cartas normalizadas directamente:**
`#630 Caballero Negro`, `#750 Draco Siniestro`, `#345 Dionisio Zagreo`, `#671 Fuente del Saber`, `#1059 Lord Fergus Macloud`, `#114 Festin`, `#2075 Colosos de Menmon`, `#568 Totem Del Lobo`, `#1552 Crio`, `#1557 Cirene`, `#2456 Cornucopia De Aqueloo`, `#906 Riton Aquemenida`, `#27 Dragones`, `#156 Ogham`, `#638 Ceangal An Fhanaigh`, `#1038 Atraer la Tormenta`, `#1094 Pergamino Magico`, `#1560 Helenica`, `#691 Guerrero Fianna`.

---

### 2.4 `ContinuousEvaluator` — Auras, Palabras Clave Paramétricas y Restricciones

Elimina la restricción estática de "solo fuerza aditiva sin filtros de relación" haciendo que el motor evalúe dinámicamente cualquier efecto continuo activo sobre el estado del tablero.

**Códigos que elimina:**
`UNSUPPORTED_AURA` (`attachedTo`, `hasWeaponEquipped`, `hasKeyword`, `or`), `UNSUPPORTED_CONTINUOUS`, `UNSUPPORTED_DURATION` (silencio temporal), `UNSUPPORTED_KEYWORD_GRANT` (`sourceType`, `controller`), `UNSUPPORTED_RESTRICTION`.

```ts
export interface ContinuousEffectSpec {
  id: string;
  activeZones: Array<"play" | "goldReserve">;
  condition?: NormalizedCondition;
  targetQuery: NormalizedCardQuery; // soporta attachedTo, hasWeaponEquipped, hasKeyword, or/and
  duration?: "whileSourceInPlay" | "endOfTurn" | "untilYourNextTurn" | "permanent";
  mutation:
    | { kind: "modifyStat"; stat: "strength" | "cost"; op: "add" | "set"; value: number | DynamicValue }
    | { kind: "grantKeyword"; keyword: string; sourceType?: string; controller?: "self" | "opponent" | "any" }
    | { kind: "silence"; duration: "whileSourceInPlay" | "endOfTurn" | "untilYourNextTurn" }
    | { kind: "playerRestriction"; targetPlayer: "self" | "opponent" | "all"; rule: RestrictionRule };
}
```

**Cartas normalizadas directamente:**
`#673 Sir Lancelot del Lago`, `#742 Sir Gareth`, `#7155 Yvain del León`, `#748 Esparta`, `#1553 Escudo de Perseo`, `#666 Ceilican Seelie`, `#545 Djoser`, `#1533 Catacumbas`, `#2141 Mastabas`, `#1010/#2452 Dragon del Agua`, `#1107 Armadura Completa`, `#1201 Pedro el Ermitaño`, `#1218 Maza de Guerra`, `#359 Helios`, `#1453 Hipalectrycon`, `#1474 Templo de Gaia`, `#335 Daana`, `#705 Tutatis`, `#432 Amenofis II`, `#509 Seth`, `#515 Tutmosis III`, `#2016 Luxor`, `#2023 Toth`, `#1041 Stonehage`, `#524 Aguila Imperial`, `#1411 Templo de la Gran Hera`, `#1473 Totem de Equidna`, `#1602 Lanza de Aquiles`, `#695 Lanza del Cuervo`, `#507 Apophis`, `#2181 Kom Ombo`, `#625 Tebas`, `#1033 Una`, `#1162 Gwyllion`, `#693 Laberinto de Creta`.

---

### 2.5 `PlayWithMods` — Colocación y Jugada con Descuento o Destino Especial

Unifica `playCard` (pagando o sin pagar coste) con modificadores temporales de coste, destino de combate (`attack`/`equip`) y limpieza diferida al final del turno.

**Códigos que elimina:**
`UNSUPPORTED_PLAY`, `UNSUPPORTED_PLAY_MODIFICATION`, `UNSUPPORTED_FIELD /effect/costReduction`.

```ts
export interface PlayWithModsOperation {
  op: "playWithMods";
  source: {
    player: "self" | "opponent";
    zone: "hand" | "graveyard" | "banished" | "deck";
  };
  query: NormalizedCardQuery;
  payCost: boolean;
  costDelta?: number; // negativo = descuento (ej. -2)
  destination?: "play" | "attack" | "equip";
  equipTargetQuery?: NormalizedCardQuery;
  endOfTurnAction?: "none" | "destroy" | "banish" | "returnToHand" | "deckBottom";
}
```

**Cartas normalizadas directamente:**
`#305 Crear Caballero Negro`, `#743 Draco Lich`, `#1268 Juramento Feerico`, `#2004 Aliento de Anubis`, `#1322 Caballo de Troya`, `#780 Oro Feerico`, `#158 Joya Amatista`, `#765 Fear Sidhe`, `#506 Horus`, `#903 Luz del Saber`, `#909 Templo Sombrio`, `#2186 Ojo Udyat`, `#7115 Cruz Templaria`.

---

### 2.6 `TransformCard`, `DelayedTrigger` y `ReplacementHook`

Tres primitivas acotadas con guardas deterministas para resolver efectos especiales sin bucles infinitos:

1. **`TransformCard`:** Sustituye la definición efectiva (`effectiveDefId`) de una instancia en juego hasta `endOfTurn` o `whileInPlay`, conservando su `instanceId`, zona y armas equipadas. Resuelve `#83 Mercaderes`, `#1027 Transmutacion`, `#115 Ave de Hera`, `#1457 Aspidoquelon`, `#1555 Forma de Toro`, `#1600 Ave Ardea`, `#1835 Dalriada`, `#802 Ave Bennu`, `#897 Hipatia`, `#2169 Aullido de Furia`.
2. **`DelayedTrigger`:** Registra una entrada en `#scheduledTriggers` asociada a un `instanceId` y un hito (`endOfTurn`, `nextTurnStart`, `onLeavePlay`) con limpieza automática tras ejecutarse una sola vez. Resuelve `#138 Dragon Demonio`, `#326 Mulvan el Dragon`.
3. **`ReplacementHook` (con conjunto `appliedReplacementIds` por evento):** Intercepta `destroy`, `banish`, `combatDamage` o `targetSelection` antes de mutar el estado, aplicando máximo 1 reemplazo por fuente por evento para impedir ciclos. Resuelve `#754 Draco Zafiro`, `#1294 Hera`, `#1548 Amor de Zeus`, `#1829 La Traicion de Mac Alpin`, `#512 Ptolomeo II`, `#885 Amkh`, `#2022 Knum`, `#2265 Relampago Arcano`.

---

### 2.7 `UnifiedResponseWindow` y `MultiResolutionSelector`

Extiende `handResponseWindow` y `choose_resolution` ya implementados en los Lotes 17–19 para cubrir todos los eventos de respuesta pendientes:

* **Eventos soportados en `responseToEvents`:** `onCardPlayed`, `onDeclareAttack`, `onDeclareBlock`, `onDamageAssignment`, `onCardLeftPlay`, `onBeforeDestroyed`, `onBeforeBanished`, `onAbilityActivated`.
* **Ramas condicionales (`choose_resolution`):** Permite declarar múltiples resoluciones en Talismanes y habilidades disparadas/activadas, filtrando en `getLegalActions()` únicamente aquellas ramas cuyos costes y objetivos sean válidos en el estado actual.
* **Cartas normalizadas directamente:** `#32 Traficantes de Esclavos`, `#829 Voluntad de Caballero`, `#844 Aura Bendita`, `#1273 Aliado Feerico`, `#110 Siete contra Tebas`, `#111 Homunculus`, `#786 Doce Pruebas`, `#1327 Vellocino de Oro`, `#1466 Satiros Libres`, `#1499 Romulo y Remo`, `#1590 Bosque de Muerte`, `#762 Danza Sidhe`, `#1640 Maldicion Danaan`, `#1783 Reunion de Druidas`, `#51/#441 Forma de Lince`, `#445 Jinetes de Fuego`, `#480 Traicion de Seth`, `#508 Furia Irracional`, `#892 Demonio de Piedra`, `#927 Canto del Veneno`, `#2359 Dejar la Tumba`, `#29 Capa de Invisibilidad`.

---

### 2.8 `ScenarioFixtureMatrix` — Plantillas Parametrizadas para las 159 Cartas de `escenario`

Las **159 cartas** del carril `escenario` ya pasan la compilación estricta (`profile: "pvp"`), pero no fueron observadas por `smokeFullBinding`. En lugar de escribir pruebas individuales, se agrupan en **6 plantillas parametrizadas** en `test/helpers/full-binding-smoke.mjs`:

| Plantilla | Qué prepara antes de evaluar/activar | Cartas cubiertas (ejemplos) |
| --- | --- | --- |
| `CombatStateFixture` | Simula declaración de ataque, bloqueo, daño asignado y destrucción en combate | `#39 Monte Kilgharrah`, `#423 Jaques de Molay`, `#813 Shezmu`, `#487 Haquika`, `#474 Guerrero Etiope` |
| `EquipmentFixture` | Coloca un Aliado portador y equipa el Arma (o viceversa) antes de disparar/evaluar | `#837 Espada Dragon`, `#1108 Botas Elficas`, `#1276 Espada de Caballero`, `#482 Sakraham`, `#2285 Gran Khopesh` |
| `ZoneTransitionFixture` | Ejecuta descarte propio/rival, destierro y salida de juego tras control o destrucción | `#1054 Mesa Redonda`, `#160 Piel De Lobo`, `#183 Pais Sin Luz`, `#2142 Saqqara`, `#84 Druida de Man` |
| `ContinuousBoardFixture` | Puebla ambos campos con Aliados de misma raza, armas, tótems y cementerio cargado | `#20 Corona de Arturo`, `#44 Cinturon de Lady Ann`, `#1000 Sir Lancelot`, `#45 Ra`, `#626 Abu Simbel` |
| `ResourceTriggerFixture` | Carga `goldReserve` pagado/disponible, robo adicional y generación de oro en `Vigilia` | `#357 Corona del Dia`, `#541 Heroes`, `#162 Carmix`, `#433 Corona Faraonica`, `#438 Tocador` |
| `SelfActivationFixture` | Activa habilidades en `Vigilia` y `Guerra de Talismanes` con objetivos aliados y rivales válidos | `#408 Pixie`, `#648 Sir Bedivere`, `#1001 Sir Gawein`, `#473 Felino Bubasti`, `#719 Nudo de Isis` |

---

## 3. Plan de Implementación por Lotes

1. **Lote 26 — Desbloqueo de Validadores Estáticos (`~45 cartas`):**
   * Habilitar en el compilador estático de `r4/src/engine.ts` las condiciones y modificadores que ya tienen ejecutor en runtime (`gameFlag`, `playerHasMarker`, `playedCardThisTurn`, `causedByOpponent`, `immunity.sourceType/controller`, `generateGold` temporal sin `expiresAt` en sub-pasos).
2. **Lote 27 — `GuidedZoneOperation` + `LookZoneOperation` (`~95 cartas`):**
   * Implementar el ejecutor unificado de selección/búsqueda/robo guiado (`source`, `fromPosition`, `afterResolutionTo`, `bindCountAs`, `cardTypeRef`, `raceRef`, `sharedProperty`) y extender `lookTopDeck` a `lookZone` (`deck` y `hand`).
3. **Lote 28 — `NormalizedCost` + `ContinuousEvaluator` (`~75 cartas`):**
   * Unificar `zoneTransferCost` (`filter`/`position`), `paySelfGold`, `counterCost` y el evaluador continuo (`attachedTo`, `hasWeaponEquipped`, `hasKeyword`, silencio temporal y restricciones).
4. **Lote 29 — `PlayWithMods` + `TransformCard` + `DelayedTrigger` + `ReplacementHook` (`~55 cartas`):**
   * Agregar jugada con descuento/destino, cambio de `effectiveDefId`, triggers programados y hook de reemplazo/redirección con guarda anti-bucle.
5. **Lote 30 — `UnifiedResponseWindow` + `MultiResolutionSelector` + `ScenarioFixtureMatrix` (`~201 cartas`):**
   * Completar respuestas desde mano, multi-resolución en Talismanes y las 6 plantillas de `full-binding-smoke.mjs`, cerrando las 7 cartas de catálogo residuales (`#42`, `#1986`, `#103`, `#656`, `#925`, `#1459`, `#7197`) para llevar `pvp-whitelist.json` al **100 % del catálogo (1.815/1.815)**.
6. **Lote 31 — `triggeringAbility` + `compareZoneCount.query` + `winnerEffect` + `clearStatModifiers.duration` (`23 cartas`, `1.727/1.815`):**
   * Habilitado `annulPendingAction` sobre `triggeringAbility`, `copyCard.source`, `compareZoneCount` con `query` (propio vs. rival), `clearStatModifiers.duration`, `clashTopDeck.winnerEffect`, `grantToNextPlayed.filter`/`keywords`, `mirrorCombatDamage.source` y guarda de salida en `runOnce` para `#701 Pluton`.
7. **Lote 32 — `playCard` pagado + `choice` oponente + `attachCard` + `anyGoldZone` + `math` (`41 cartas`, `1.768/1.815`):**
   * Habilitado `playCard` con `payCost: true`, `choice` con `chooser: "opponent"`, `attachCard` con `card`/`to`, zona `anyGoldZone`, `mill` con `fromPosition: "bottom"`, `modifyStat` con `math` y `multiply`, `isSelf` en `query()`, y `op: "set" | "multiply"` en `aura.ts`.
8. **Lote 33 — Restricciones globales y normalización normativa (`15 cartas`, `1.783/1.815`):**
   * Habilitadas las 7 restricciones (`mustBlockWithOneAlly`, `cardsSentToGraveyardGoToBanish`, `mustAttackWithOneAlly`, `cannotUseGold`, `cannotMill`, `cannotGainStrength`, `cannotSearchDeck`), soporte de `draw` con `count: { type: "count", query }`, corrección `a.replacesEvent != null`, y normalización en `r4/data/cartas.canonicas.v2.json` de `dynamicValue` (`#1254`, `#1497`, `#722`, `#1661`, `#7401`) y `decisionMode` (`#1212`, `#1790`, `#1930`).
9. **Lote 34 — Reemplazos unificados, tope avanzado y catálogo `#1927`/`#1986` (`21 cartas`, `1.804/1.815`):**
   * Normalizado `#1927 Conall Cernach` (`optional: false`) y `#1986 Asheru` (`bindAs` + `then: grantKeyword immunity` mientras esté en juego) en `r4/data/cartas.canonicas.v2.json`.
   * Unificados `replacesEvent` genérico y Talismanes de reemplazo (`#1294`/`#7045`, `#1548`, `#1829`, `#512`, `#717`, `#885`, `#2022`), más `lookTopDeck` con `pickedTo: "defense" | "support"` y modos `revealAndBind`/`playFromRevealed`/`splitGroupOrSingle`/`reorder` (`#794`, `#851`, `#2424`, `#2433`, `#342`/`#7292`/`#7313`, `#1608`, `#1990`, `#2044`, `#2166 Shay`).
   * Quedan únicamente **11 impresiones (5 cartas únicas)** fuera de PvP por compuertas DAR/FAQ explícitas: `#29` (*Capa de Invisibilidad* x7), `#5` (*Yvain del León*), `#8` (*Sir Gaheris*), `#36` (*La Llama Fría*) y `#353` (*Olimpicos*).
10. **Lote 35 — Cierre del 100 % del catálogo (`11 impresiones`, `1.815/1.815`):**
   * `#36` *La Llama Fría*: búsqueda normalizada a imperativa (`min: 1, max: 1, optional: false`) en `r4/data/cartas.canonicas.v2.json` y retirada `UNVERIFIED_SEARCH_OPTIONALITY`.
   * `#353` *Olimpicos*: `hasSplitLookTop` habilitado para `reorder` de 1 carta desde tope.
   * `#5` *Yvain del León* y `#8` *Sir Gaheris*: promovidos desde el laboratorio a `profile: "pvp"` (retiradas `WEAPON_COST_REVIEW_REQUIRED` y `WEAPON_SEARCH_REVIEW_REQUIRED`).
   * `#29` *Capa de Invisibilidad* (7 impresiones): limpiado `CAPA_TIMING_REVIEW` y habilitado `capeWindow` (`postEntryCapeDemo` activo por defecto) en `profile: "pvp"`.
   * **Resultado:** **1.815 / 1.815 (100 %)** certificadas en `motor-v2/data/pvp-whitelist.json` y `pvp-quarantine.json` en **0**.
