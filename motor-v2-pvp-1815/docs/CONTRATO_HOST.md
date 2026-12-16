# Integración de Visual Lab 2 con el anfitrión React

Monta el componente VisualLab2 y sus estilos **sólo en una ruta nueva**. No copies el index ni el Vite de la demo a la raíz de tu aplicación. Sirve public/assets desde la base que pases como assetBase (con barra final).

## Host imperativo
Pasar VisualLab2 con las props host y assetBase, sin demo. host.subscribe(listener) devuelve limpieza; host.getSnapshot() entrega un objeto estable hasta que cambie. Usar closures o funciones enlazadas. getServerSnapshot es opcional y puede devolver null. El snapshot contiene:

- **live**: último frame autorizado de Motor V2 o equivalente; **replay**: id, name, profile, info, frames y expect opcional. No serializar el motor, manos rivales, opciones ajenas, semilla online ni log crudo.
- **capabilities**: configure, setViewer, setProvider sólo con permisos reales; **scenarios** lista id/name; **providers** lista id/label/disabled y **playerProviders** selección confirmada por asiento. No cambiar de proveedor a mitad de partida si el host no lo permite.
- **opening**: dados y mano inicial. El host traduce legal y dispatch de expectedRevision + action para lanzar, conservar o Mulligan, utilizando el motor existente. Mostrar sólo decisiones ofrecidas. No crear dados en la interfaz.
- **decisionTelemetry**: correlacionar revisión, modelo/checkpoint, asiento, máscara o hash de acciones legales y jugada elegida. Si existen datos autorizados, incluir probabilidades/ranking, alternativa de referencia y latencia. No importar estado oculto.
- **catalog**: cards, blocked, strictReady, calculados en servidor. Si la puerta estricta no pasa, la UI no autoriza entrenar con cartas incompletas.

Métodos opcionales: selectScenario(id), setViewer(spectator/player), setProvider(seat,providerId) y dispatch(input). El host autentica a cada persona y aplica capacidades; el checkbox de espectador no es seguridad. El director visual se limpia al desmontar.

## Auditoría para LLM
Definir el oráculo por separado: fase → oferta legal → objetivo y coste → efecto → zona y estado → animación. Correlacionar instancia y revisión. Para Bola de Fuego, confirmar impresión y regla de objetivo, revisar oferta legal y decisión, y distinguir destrucción de prevención. Si el motor sí emitió el movimiento pero no sale en pantalla, revisar el adaptador/visualización. No inferir «mala jugada» sólo del resultado.

Para estudiar IA, registrar solamente lo autorizado: batch de entrenamiento o inferencia (no confundirlos), semilla, arquitectura, ancho, capas, cabezas, versión de máscara, recompensa y checkpoint. Para comparar 128 vs. 256 mantener semillas y condiciones y cambiar una variable. No tocar la arquitectura por un error de reglas/datos. El informe incluido es un resumen público conservador, no una traza de entrenamiento completa.
