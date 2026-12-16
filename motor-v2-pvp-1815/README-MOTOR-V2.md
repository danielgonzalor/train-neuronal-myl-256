# Motor MyL v2 (v2-pvp-1815)

## Estructura del paquete
- motor-v2/: API publica del host (motor.mjs), adaptador (arena-adapter.mjs), runner RL (pvp-rl-runner.mjs, pvp-rl-worker.mjs), whitelist PvP (data/pvp-whitelist.json con 1.815/1.815 cartas) y utilidades.
- r4/src/: Nucleo determinista del motor (engine.ts, aura.ts, modulos reviewed-*.ts).
- r4/data/cartas.canonicas.v2.json y r4/schema.catalogo.json: Catalogo canonico completo de 1.815 cartas.
- mazos-redes-neuronales/: 4 mazos competitivos 100% nativos en PvP.
- docs/: CONTRATO_HOST.md, normalizacion-habilidades-genericas.md, LEEME_PRIMERO.md, REVISION_HABILIDADES.md.
- test/: pvp-e2e-integration.test.mjs y normalizacion-lotes-26-30.test.mjs.
- VERSION.json: Metadatos exactos de version, commit y hash SHA-256 del catalogo.

## Verificacion
npm run typecheck
node --experimental-strip-types --test test/pvp-e2e-integration.test.mjs motor-v2/motor.test.mjs
