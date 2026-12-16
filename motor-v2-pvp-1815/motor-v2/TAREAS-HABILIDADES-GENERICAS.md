# Guía de Tareas: Habilidades Genéricas en Motor v2

Objetivo: Integrar como genéricas (sin hardcodear IDs de cartas) las 19 operaciones pendientes del LLM Wiki en `r4/src/engine.ts`, actualizar `motor-v2/visualizador-habilidades.html` y verificar con `node --test motor-v2/motor.test.mjs`.

## Costes (2)
- [x] `payVariableGold`: pagar cantidad variable de oro.
- [x] `revealCards`: revelar cartas como coste.

## Efectos (17)
- [x] `addMarker`: agregar marcadores a cartas.
- [x] `addPlayerMarker`: agregar marcadores al jugador.
- [x] `attachCard`: anexar carta.
- [x] `cancelCombatAction`: cancelar acción de combate.
- [x] `clashTopDeck`: choque de tope del Castillo.
- [x] `clearStatModifiers`: limpiar modificadores de fuerza.
- [x] `copyAbility`: copiar habilidad.
- [x] `copyCard`: copiar carta.
- [x] `damageToBanish`: daño envía al Destierro.
- [x] `drawFromBottom`: robar desde el fondo del Castillo.
- [x] `drawUntilHandSize`: robar hasta cierto tamaño de mano.
- [x] `forceBlock`: forzar bloqueo.
- [x] `forcePayAllGold`: forzar pago de todo el oro.
- [x] `gainControl`: ganar control de objetivo.
- [x] `grantToNextPlayed`: otorgar efecto a la próxima carta jugada.
- [x] `mirrorCombatDamage`: reflejar daño de combate.
- [x] `modifyMillDamage`: modificar daño al Castillo.

## Criterio de término
1. Cada operación validada en `cost()` / `effect()` dentro de `r4/src/engine.ts` de forma genérica.
2. Ejecución implementada en `Game` dentro de `r4/src/engine.ts`.
3. `motor-v2/visualizador-habilidades.html` actualizado (quitando `unimplemented: true` de las implementadas).
4. `node --test motor-v2/motor.test.mjs` ejecutado con reporte de resultados.
