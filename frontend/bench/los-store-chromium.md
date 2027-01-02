# Latencia de publicación de LOS en Chromium

El banco ejecuta las acciones de producción de Zustand con los workers reales y el perfil Automático. Cada muestra abre un contexto nuevo, carga el rajo sintético incluido (2 m, 536 × 680 celdas) y cronometra desde la invocación de la acción hasta que su suscripción observa el resultado publicado. La carga del terreno, la configuración del radar y la comprobación de paridad quedan fuera de los tiempos.

| Caso | Acción y configuración |
| --- | --- |
| Plan P1 | `evaluatePeriod("P1")`, dos GroundProbe SSR-FX en las posiciones de «Actual» del Plan de ejemplo, con los parámetros de sus perfiles. La preparación carga solo P1 y aún no ha ejecutado LOS. |
| Visor múltiple largo | `runMultiAnalysis`, dos SSR-FX a 2.500 m, centrados a −117° con 150° de apertura. Posiciones en fila/columna `(366, 536)` y `(365, 537)`, a 2 m sobre el terreno. |
| Visor individual corto | `runAnalysis`, el primer radar del caso anterior a 100 m de alcance. |
| Visor múltiple corto | `runMultiAnalysis`, ambos radares del caso largo a 100 m de alcance. |

El runner compara exactamente las cifras publicadas, los estados de celda, las capas de incidencia y proyección, los polígonos y las zonas de sombra presentes en cada resultado individual y combinado. Verifica que las compilaciones usen el mismo binario WASM, DEM, manifiesto y CSP. Registra los workers coordinadores creados en la página, las particiones informadas para cada LOS y el tiempo desde la llegada de la última respuesta LOS al hilo principal hasta la publicación. Este intervalo incluye procesamiento posterior en el hilo principal y, en la base, la espera del sondeo cuando corresponde.

## Reproducción

Desde la raíz del repositorio con Node.js 22, las dependencias de frontend instaladas, `npm --prefix frontend run build:wasm` ejecutado y Playwright con Chromium disponible. Usa el mismo paquete WASM en ambas variantes porque el cambio es de frontend. Si Playwright está instalado fuera del repositorio, pasa su ruta en `PLAYWRIGHT_MODULE`. Opcionalmente, `CHROMIUM_EXECUTABLE` permite elegir un ejecutable local.

```sh
base=$(mktemp -d /tmp/geot-los-store-base.XXXXXX)
git archive f674830 frontend | tar -x -C "$base"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
cp -a frontend/src/wasm/pkg "$base/frontend/src/wasm/"

node frontend/bench/los-store-chromium.mjs "$base/frontend" frontend 3 \
  > /tmp/geot-los-store-results.json
```

Los pares alternan el orden base/candidato, candidato/base y base/candidato. El JSON incluye las muestras, medianas y huellas de compilación. Para ejecutar una prueba de la base, sustituye `frontend 3` por `--baseline-only 1`.

## Resultados

Tres pares con Chromium 159.0.8154.6 y Node.js 22.23.0 en un AMD Ryzen 9 9900X de 24 hilos lógicos. La base es `f674830` y el candidato es el árbol de trabajo con los tres cambios de LOS. La carga media del sistema a un minuto fue de 4,95 al empezar y 4,21 al terminar. [Muestras completas y huellas de compilación](los-store-chromium-results.json).

| Caso | Base, mediana (mín.–máx.) en ms | Candidato, mediana (mín.–máx.) en ms | Razón base/candidato | Particiones por LOS base → candidato |
| --- | ---: | ---: | ---: | --- |
| Plan P1 | 4.815,1 (4.800,7–4.882,6) | 610,9 (564,2–613,7) | 7,88× | 1 y 1 → 12 y 12 |
| Visor múltiple largo | 8.051,6 (8.050,2–8.051,6) | 1.328,4 (1.316,0–1.334,7) | 6,06× | 1 y 1 → 12 y 12 |
| Visor individual corto | 1.017,1 (1.016,2–1.018,4) | 61,1 (59,6–69,2) | 16,65× | 1 → 1 |
| Visor múltiple corto | 1.036,8 (1.035,6–1.040,4) | 82,3 (80,2–84,7) | 12,60× | 1 y 1 → 1 y 1 |

El visor múltiple largo pasó de dos coordinadores a uno y el caso múltiple corto usó dos en ambas variantes. El intervalo mediano desde la última respuesta LOS hasta la publicación bajó de 961,1 a 5,2 ms en el visor individual corto y de 966,7 a 13,0 ms en el múltiple corto. Las cifras y las capas comprobadas coincidieron exactamente en las 24 ejecuciones.
