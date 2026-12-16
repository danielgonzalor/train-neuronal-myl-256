# Visual Lab 2 · React + Motor V2
Entrega **aditiva**. No reemplaza Visual Lab ni su ruta. La nueva vista se llama **Visual Lab 2** y su ruta propuesta es **/visual-lab-2**. El paquete es independiente y no cambia tu repositorio React.

## Probar localmente
En Node 24, desde la carpeta descomprimida:

    npm ci
    npm run dev

Abre **http://127.0.0.1:5173/visual-lab-2** (o usa el puerto que imprima Vite). Pulsa ☰ **Panel** para abrir/cerrar sin reiniciar la partida. npm run build genera la vista estática; npm run preview incluye el API local de replays.

- **Motor real en subconjuntos:** el servidor V2 ejecuta Zagreus/Nival, Qadesh/Kamose y Felipe II/Capa desde el JSON canónico y entrega sólo la vista pública. Felipe/Capa conserva el perfil de laboratorio. En alojamiento estático se ofrecen los replays públicos previamente exportados; se informa que no hubo ejecución nueva.
- **Diagnóstico:** abre «Bola de Fuego · falla sembrada», pulsa **Adelante** dos veces y mira el inspector. Muestra objetivo y movimiento ausentes. Exporta un JSON público para el LLM. El caso es sintético, no una afirmación sobre la carta oficial.
- **Apertura:** «Dados y Mulligan · demo local» permite lanzar, conservar y cambiar la mano. Desactiva Modo espectador y elige asiento. En el repositorio real se usarán las decisiones que ya ofrece su motor, no el simulador.
- **Panel React:** escenarios, Skin Party, Reduce Motion, espectador, participantes, velocidad y replay/pausa/atrás/adelante. Elegir «Replay público» no ejecuta una IA. Los proveedores reales dependen del host. La navegación de replay no vuelve a mandar jugadas.
- **Catálogo:** JSON canónico v2 y migrado de origen, 1.815 impresiones representadas, **1.437 bloqueos de carga estricta**. No se saltan bloqueos. El catálogo de trabajo ni las manos privadas se sirven al visor de espectador.

## Para Luna 6 / Codex
Pasa **este mismo ZIP**. El prompt está en **PROMPT_LUNA_VISUAL_LAB_2.md** y el adaptador se describe en CONTRATO_HOST.md. Si la ruta ya existe, informa la colisión y no sobrescribas. Este paquete todavía no está aplicado a tu repositorio.

## Pruebas
npm test verifica apertura, replay y exportación. test/browser.py (Playwright y Chromium) arranca su propio servidor y verifica ruta, controles, catálogo no servido y diagnóstico. tools/extraer-demo.mjs regenera replays públicos con el motor incluido.
