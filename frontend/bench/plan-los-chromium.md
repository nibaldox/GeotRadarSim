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
