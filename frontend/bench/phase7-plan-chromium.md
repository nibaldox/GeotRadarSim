# Fase 7 · LOS del Plan en Chromium

El punto de partida es `2697045` con las optimizaciones de resumen y AOI de la fase 6. Ambas compilaciones contienen el mismo frontend y difieren en la implementación del motor Rust que se empaqueta en WASM. La fase 7 reduce el trabajo al recorrer los triángulos de la línea de visión y mantiene la comparación de calidad geométrica exacta.

El banco usa los nueve terrenos sintéticos de 536 × 680 nodos a 2 m del Plan de ejemplo y dos equipos. Carga, evaluación en frío, cambios de umbrales y métrica y traslado del primer radar en el último período usan el modo Automático. Las cifras de cada período y los buffers LOS retenidos se comparan en las seis sesiones. El banco verifica los WASM por huella, los conjuntos de LOS completados, CSP y ausencia de workers al terminar. El PSS corresponde a los procesos renderer de Chromium y se muestrea cada 50 ms durante la operación. La muestra de retención se toma tras 1000 ms de reposo.

## Reproducción

Preparar dos copias aisladas con dependencias de frontend y sus propios WASM generados. La receta de la fase 6 construye la copia base tomando únicamente los seis archivos de producción que corresponden a esa fase. Duplicar esa copia para el candidato y aplicar el cambio de fase 7 en `rust/radar-core/src/los.rs` y `rust/radar-core/src/los/tests.rs`. Cada copia genera su propia carpeta `frontend/src/wasm/pkg` con `npm run build:wasm` desde su frontend. [Receta para aislar la fase 6](phase6-plan-node.md).

El banco abre sesiones nuevas por variante y alterna el orden de tres pares.

```sh
PLAYWRIGHT_MODULE=/ruta/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/plan-los-chromium.mjs /ruta/fase6/frontend /ruta/fase6-7/frontend 3 --phase7 \
  > /tmp/phase7-plan-chromium-results.json
```

## Resultados

Chromium 159.0.8154.6 en Linux, AMD Ryzen 9 9900X con 24 hilos lógicos. La tabla muestra la mediana y el intervalo de las tres sesiones por variante. [Tiempos, PSS, cifras y huellas de ambos WASM](phase7-plan-chromium-results.json).

| Operación | Base (ms) | Fase 7 (ms) | Aceleración |
| --- | ---: | ---: | ---: |
| Cargar el ejemplo | 684,6 [674,8–689,2] | 475,3 [456,1–493,2] | 1,44× |
| Calcular los nueve períodos en frío | 5715,7 [5677,5–5902,8] | 3494,5 [3493,4–3524,1] | 1,64× |
| Cambiar umbrales con LOS retenido | 86,2 [85,0–88,1] | 88,0 [84,0–99,8] | 0,98× |
| Cambiar métrica con LOS retenido | 82,8 [81,5–86,8] | 85,1 [85,0–97,5] | 0,97× |
| Mover R1 en «Año 5» | 609,7 [605,3–619,0] | 376,0 [375,7–381,8] | 1,62× |

Las cifras y las huellas de estados LOS, incidencia y proyección coincidieron en las seis sesiones. Cada sesión completó 2 LOS en la carga, 18 en frío, 0 al cambiar umbrales o métrica y 1 al mover R1. El pico de workers fue 12 y al terminar quedaron 0.

En frío, ambas variantes guardaron 28 228 120 bytes de LOS. El pico de PSS fue 664,9 MiB en la base (661,8–666,4) y 674,0 MiB en fase 7 (660,4–684,4). Tras 1 segundo de reposo, el PSS retenido fue 279,7 MiB en la base (278,3–280,1) y 328,7 MiB en fase 7 (327,1–329,3). Ese incremento de 49,0 MiB corresponde a los procesos renderer. La prueba conserva el calendario normal de recolección de basura y no identifica qué originó la diferencia.

## Diagnóstico de memoria con fase 8

El modo de diagnóstico incorpora la compilación final de fase 8 y rota las tres variantes. Conserva la muestra de PSS a 1 segundo y, al terminar el cálculo en frío, agrega una a aproximadamente 6 segundos. Después invoca `HeapProfiler.collectGarbage` mediante CDP y toma una última muestra al cabo de 1 segundo. Cada muestra adicional registra también `Runtime.getHeapUsage` y verifica que no queden workers. Las etapas posteriores del diagnóstico parten del estado del renderer después de esta intervención.

```sh
PLAYWRIGHT_MODULE=/ruta/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/plan-los-chromium.mjs /ruta/fase6/frontend /ruta/fase6-7/frontend 3 /ruta/fase8/frontend \
  --phase7 --memory-diagnostic > /tmp/phase7-plan-memory-results.json
```

Las tres rondas del diagnóstico en Chromium 159.0.8154.6 conservaron las cifras del Plan y las huellas de los buffers LOS en las nueve sesiones. Cada variante retuvo 28 228 120 bytes de LOS, alcanzó 12 workers y terminó sin workers activos. La compilación final completó el cálculo en frío en 3,55 s frente a 3,58 s de fase 7 y 5,58 s de fase 6. [Resultados del diagnóstico de memoria](phase7-plan-memory-results.json).

| PSS del renderer en evaluación en frío | Fase 6 (MiB) | Fase 7 (MiB) | Fase 8 (MiB) |
| --- | ---: | ---: | ---: |
| Pico | 673,26 [661,05–680,33] | 669,94 [660,38–670,43] | 671,99 [664,39–674,60] |
| Reposo de 1 s | 279,25 [278,83–330,10] | 329,05 [327,63–332,54] | 330,46 [329,68–333,61] |
| Reposo de aproximadamente 6 s | 279,19 [278,76–330,04] | 328,99 [327,45–332,49] | 330,39 [329,60–333,55] |
| 1 s después de GC explícito | 196,82 [196,57–196,83] | 212,04 [210,49–212,26] | 211,67 [210,62–213,09] |

El reposo adicional mantuvo la diferencia de PSS del primer segundo. Después de forzar el GC, la brecha de fase 7 se redujo de 49,80 a 15,22 MiB y la de fase 8 de 51,21 a 14,85 MiB. El almacenamiento subyacente que reporta V8 quedó en 27,71 MiB en las tres variantes y el heap usado quedó en 27,87–27,88 MiB. Una de las tres sesiones de fase 6 también retuvo 330,10 MiB al primer segundo y bajó al nivel de las otras sesiones de su variante después del GC. Los datos muestran el efecto de la recolección en la memoria observada. El origen de la diferencia residual de PSS del renderer queda abierto.
