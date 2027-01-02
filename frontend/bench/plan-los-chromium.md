# Caché LOS del Plan en Chromium

El banco ejecuta el store y el worker de producción en Chromium headless con la configuración de Vite y la CSP de cada versión. Usa los nueve terrenos del «Plan de ejemplo» a 2 m, con 536 × 680 celdas y dos radares GroundProbe SSR-FX operativos por período. Cada sesión abre un contexto nuevo y ejecuta estas fases en orden.

| Fase | Acción | LOS esperados en la base | LOS esperados con caché |
| --- | --- | ---: | ---: |
| Carga del ejemplo | Cargar los nueve terrenos y evaluar «Actual» automáticamente | 2 | 2 |
| Evaluación en frío | Vaciar las cifras y la caché LOS tras la carga y evaluar los nueve períodos | 18 | 18 |
| Umbrales de calidad | Subir los mínimos medio y alto de 0,30/0,70 a 0,40/0,80 y evaluar el plan | 18 | 0 |
| Métrica | Cambiar de incidencia a proyección con la política recién fijada y evaluar el plan | 18 | 0 |
| Cambio de posición | Mover R1 dos metros al este en «Año 5» y evaluar el plan | 2 | 1 |

Una respuesta `los` del worker confirma una llamada a `compute_los_analysis` completada. La instrumentación registra el período y el radar para cada respuesta, y Playwright comprueba la creación de workers con el arranque `blob:`. El reloj de cada fase mide desde la llamada al store hasta la resolución de su promesa. El caso en frío empieza con los DEM en memoria y la caché LOS vacía, después de que Chromium ya sirvió y ejecutó el código de «Actual». Los tiempos de la carga inicial incluyen el acceso a los assets, la decodificación y el LOS automático de ese período.

El runner comprueba en cada sesión las cifras vigentes por período, los estados y las coberturas de los dos radares y la cobertura de unión. Compara por igualdad exacta las cifras de todas las sesiones y verifica que las tres acciones de recálculo produzcan cambios. Comprueba también que el WASM, los nueve DEM con sus metadatos y la CSP tengan las mismas huellas en las dos compilaciones. Las verificaciones de cifras se hacen fuera de los tiempos de las fases.

## Reproducción

Desde la raíz del repositorio, con dependencias del frontend, `npm run build:wasm` preparado en el candidato y Playwright con Chromium instalado. El servidor del benchmark escucha en `127.0.0.1` y el navegador se cierra al terminar. `CHROMIUM_EXECUTABLE` permite usar un Chromium local explícito.

```sh
base=$(mktemp -d /tmp/plan-los-base.XXXXXX)
git archive f5679e7 | tar -x -C "$base"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
cp -a frontend/src/wasm/pkg "$base/frontend/src/wasm/"

PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
node frontend/bench/plan-los-chromium.mjs "$base/frontend" frontend 3 \
  > /tmp/plan-los-chromium-results.json
```

Los tres pares alternan el orden base/candidato y candidato/base. El JSON registra cada muestra, los conteos de LOS, la mediana y el rango de tiempos, las cifras por período y variante de recálculo, y las huellas de compilación. Para medir solo la base, sustituye `frontend 3` por `--baseline-only 1`. La comparación puede continuar usando el JSON de esa sesión como primer argumento, seguido de `frontend 1`.

## Resultados

Una sesión por versión en Chromium 159.0.8154.6 sobre AMD Ryzen 9 9900X con 24 hilos lógicos. La base se midió primero, desde `f5679e7`. [Muestras, cifras por período y huellas de compilación](plan-los-chromium-results.json).

| Fase | Base | Candidato | LOS base → candidato |
| --- | ---: | ---: | ---: |
| Carga del ejemplo | 5,03 s | 5,08 s | 2 → 2 |
| Evaluación en frío | 58,99 s | 58,79 s | 18 → 18 |
| Recálculo por umbrales de calidad | 59,20 s | 94,3 ms | 18 → 0 |
| Recálculo por métrica | 60,17 s | 144,3 ms | 18 → 0 |
| Traslado de R1 en «Año 5» | 7,68 s | 3,45 s | 2 → 1 |

Las cifras por período, radar y unión coincidieron exactamente entre versiones. Los workers creados durante la sesión bajaron de 29 a 11. Con una muestra por versión, las diferencias pequeñas en la carga y la evaluación en frío quedan sin estimación de variabilidad.

## Cálculo paralelo del plan con caché

El modo `--parallel-plan` compara el frontend secuencial que ya incorpora la caché LOS con el candidato paralelo. Mantiene el caso de nueve períodos con dos radares operativos y mide las mismas cinco fases. La evaluación en frío empieza tras cargar los nueve DEM y descartar tanto el LOS como las cifras del cálculo automático de «Actual». Carga del ejemplo y cálculo de los nueve períodos tienen tiempos propios. Cada variante debe completar 2 LOS durante la carga y 18 en frío, reutilizar los 18 para cambiar los umbrales o la métrica y calcular solo el LOS de R1 al moverlo en «Año 5».

La comparación exige igualdad exacta de las cifras vigentes de los dos radares y de la unión para los nueve períodos en las cuatro fases de evaluación. El banco comprueba los mismos nueve DEM con sus metadatos, WASM y CSP de producción en ambas variantes. El perfil Automático usa la configuración real del navegador y del equipo. Una traza adicional de Chromium sobre la evaluación en frío comprueba que los hilos dedicados ejecutaron trabajo de CPU solapado. DevTools Protocol mide cuántos workers están vivos a la vez, incluidos los auxiliares. El JSON mantiene la traza separada de las muestras de latencia porque registrar tareas añade coste.

### Reproducción

Conserva una copia del frontend secuencial con caché antes de aplicar el cálculo paralelo, incluidos los archivos de trabajo y el paquete WASM generado. Desde la raíz de esa versión, después de instalar las dependencias y generar WASM:

```sh
base=$(mktemp -d /tmp/geot-plan-sequential.XXXXXX)
mkdir "$base/frontend"
cp -a frontend/{src,public,scripts,index.html,package.json,package-lock.json,tsconfig.json,vite.config.ts,vitest.config.ts} "$base/frontend/"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
```

Una vez preparado el candidato con el mismo WASM, ejecuta el banco desde su repositorio. `PLAN_BENCH_EXPECTED_PEAK=12` exige que Automático alcance doce workers en un equipo que cumple el presupuesto de hilos, RAM y coste. `--eco-control` añade un cálculo en frío con Ahorro de recursos y exige dos workers activos y las mismas cifras.

```sh
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
PLAN_BENCH_EXPECTED_PEAK=12 \
node frontend/bench/plan-los-chromium.mjs "$base/frontend" frontend 2 --parallel-plan --eco-control \
  > /tmp/plan-los-parallel-chromium-results.json
```

También puedes hacer dos sesiones de base con `"$base/frontend" --baseline-only 2 --parallel-plan` y reutilizar ese JSON como primer argumento para medir las dos sesiones candidatas. En ese caso, las muestras de las variantes se toman en bloques consecutivos. La medición de referencia partió de `f5679e7` con los cambios de caché y estadísticas en `src/services/planEvaluation.ts`, `src/utils/losMerge.ts` y `src/utils/planCalc.ts`. Sus huellas SHA-256 fueron `cb2dad87e86d7eb876deaae98e26933a663e7e9dd85756a7f00f76f464d42cd3`, `ce4c9b0dbabd26f21560dd36c25f08b0bafdba866d8e0cecb17e0f02e1b203e1` y `aa3101d2b38279fcd02927e39148a4332da0d6deb78050627147a280fb0c0a2f`.

### Resultados

Chromium 159.0.8154.6, AMD Ryzen 9 9900X con 24 hilos lógicos. Dos sesiones por variante, primero la base y luego el candidato. La carga del equipo varió entre ambos bloques. [Muestras, cifras, huellas y traza de Chromium](plan-los-parallel-chromium-results.json).

| Fase | Base con caché | Paralelo con caché | LOS por sesión y variante |
| --- | ---: | ---: | ---: |
| Carga del ejemplo y cálculo de «Actual» | 4,910 s | 0,736 s | 2 |
| Evaluación en frío de los nueve períodos | 57,373 s | 5,663 s | 18 |
| Recálculo por umbrales | 100,55 ms | 101,15 ms | 0 |
| Recálculo por métrica | 138,35 ms | 141,35 ms | 0 |
| Traslado de R1 en «Año 5» | 3,432 s | 0,618 s | 1 |

En frío, las muestras cubrieron 57,154–57,593 s en la base y 5,618–5,708 s en el candidato. La mediana mejoró 10,13 veces. Al cargar el ejemplo, la mediana mejoró 6,67 veces y los dos LOS de «Actual» usaron doce particiones en ambas muestras del candidato.

Chromium registró un pico de doce workers vivos a la vez, un coordinador y once auxiliares, y cero al terminar cada sesión candidata. La traza en frío registró tareas de cálculo en doce hilos dedicados y al menos 2769,6 ms de CPU solapada. El control de Ahorro de recursos completó los 18 LOS en 26,662 s, con dos workers en el pico y cero al terminar. Todas las cifras coincidieron exactamente con la base.

## Fase 5 · memoria del Plan

`--phase5` compara el frontend base de `abd6e9f` con el candidato, cada uno con su propio WASM. Usa el mismo Plan de ejemplo con nueve DEM sintéticos de 536 × 680 celdas a 2 m y dos radares activos por período. El perfil Automático conserva el paralelismo que selecciona cada versión. Las dos deben completar 2 LOS en la carga, 18 en frío, 0 al cambiar umbrales o métrica y 1 al mover R1 en «Año 5». La evaluación en frío parte con los DEM residentes, las cifras descartadas y la caché LOS vacía.

Cada sesión arranca una instancia nueva de Chromium headless. En cada fase se mide la latencia de la llamada al store. La PSS suma los procesos de renderizado que Chromium informa por CDP, incluidos los que alojan los workers, y se lee de `/proc/<pid>/smaps_rollup`. Se registra justo antes de la fase, cada 50 ms durante su ejecución, al terminar y tras un segundo de reposo sin forzar GC. El pico es el mayor valor muestreado hasta el final de la fase y puede omitir picos breves entre muestras. El JSON registra por separado los bytes de los buffers de LOS que contabiliza la caché. La PSS incluye los DEM, los heaps y otras asignaciones de los renderizadores.

Se comprueban las cifras vigentes de cada radar y unión en los nueve períodos y su igualdad exacta entre las sesiones. Tras todas las mediciones, el banco recupera las grillas retenidas según la clave vigente y compara SHA-256 del estado por celda y de los bytes Float32 de incidencia y proyección de ambos radares y la unión. Comprueba los mismos DEM, metadatos y CSP, verifica que se haya servido el WASM correspondiente a cada compilación y registra las huellas de sus fuentes y assets.

### Reproducción

Desde la raíz del candidato en Linux, con las dependencias instaladas, herramientas Rust y `wasm-bindgen` según el `Cargo.lock`, y Chromium disponible para Playwright:

```sh
base=$(mktemp -d /tmp/geot-plan-phase5.XXXXXX)
git archive abd6e9f | tar -x -C "$base"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
npm --prefix "$base/frontend" run build:wasm
npm --prefix frontend run build:wasm

PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/plan-los-chromium.mjs "$base/frontend" frontend 3 --phase5 \
  > /tmp/plan-los-phase5-chromium-results.json
```

Tres pares dan seis sesiones con orden base–candidato, candidato–base y base–candidato. Usa `1` para un piloto marcado como tal en el JSON. La corrida requiere acceso a los archivos `smaps_rollup` de los renderizadores propios.

### Resultados

Chromium 159.0.8154.6 en Linux, AMD Ryzen 9 9900X con 24 hilos lógicos. Cada intervalo muestra el mínimo y el máximo de las tres sesiones de su variante. [Muestras, cifras, PSS y huellas](plan-los-phase5-chromium-results.json).

| Fase | Base, ms | Fase 5, ms | LOS por sesión y variante |
| --- | ---: | ---: | ---: |
| Carga y cálculo de «Actual» | 721,5 (692,0–804,2) | 736,9 (679,1–768,5) | 2 |
| Cálculo en frío de nueve períodos | 5841,3 (5753,4–5846,7) | 5737,7 (5713,0–5790,5) | 18 |
| Recálculo por umbrales | 100,9 (99,1–101,6) | 113,8 (111,5–114,7) | 0 |
| Recálculo por métrica | 127,6 (123,0–130,1) | 102,3 (101,9–107,1) | 0 |
| Traslado de R1 en «Año 5» | 608,5 (600,0–622,5) | 630,7 (620,9–632,1) | 1 |

El cambio de métrica ahorró 25,3 ms en la mediana. Los umbrales sumaron 12,9 ms y el traslado sumó 22,2 ms. Los rangos de la carga y del cálculo en frío se superpusieron.

| PSS del cálculo en frío | Base, MiB | Fase 5, MiB |
| --- | ---: | ---: |
| Antes de evaluar, con los DEM residentes | 220,3 (219,7–221,8) | 225,6 (218,6–228,9) |
| Pico muestreado | 634,5 (633,0–636,8) | 613,2 (607,9–617,9) |
| Tras un segundo de reposo | 287,2 (286,4–289,1) | 272,7 (270,9–277,4) |

Tras evaluar los nueve períodos, la caché retuvo 88 568 640 bytes en la base y 28 228 120 bytes en la Fase 5, una reducción del 68,1 % en los tres pares. Los recálculos por umbrales y métrica conservaron esos mismos tamaños. La mediana de PSS del cálculo en frío bajó 21,4 MiB en el pico y 14,5 MiB tras el reposo. Ambas variantes alcanzaron doce workers simultáneos y terminaron con cero.

Las cifras de los dos radares y de la unión coincidieron exactamente en cada período y fase de evaluación. Al cierre, también coincidieron las 81 huellas de las capas recuperadas. La base sirvió el WASM con SHA-256 `292c509c92d5b515e17e0ebf550ec6bd5cc9cf882a77368e1a1fce0ec6e3cd99` y la Fase 5 sirvió `8198f179f0f383d7d7099b207ce56051a50a5150c4af957b2cf86d5ff3efa5ee`.
