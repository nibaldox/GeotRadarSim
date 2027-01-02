# A/B TS y WASM

Desde `frontend/`, después de `npm ci` y `CARGO_TARGET_DIR=... npm run build:wasm`. Ejecuta los handlers reales en Node/Vitest; no mide IPC, structured clone, hilos, navegador ni GPU. El terreno y STL siempre son TS y se calculan una vez como contexto. Sintético: 600×900, una observación. STL: GroundProbe a 25/50/75 %, IBIS y Reutech a 50 %, y tres observaciones para sensibilidad. La resolución fina solo tiene terreno, como W1-A.

`smoke`, `golden` y `full` leen el ancla congelada desde `GEOT_W1A_BASELINE` (ruta a `w1a-frozen-ab195fe/golden-manifest.json`, que no está versionada); sin esa variable abortan. `freeze` no la lee.

```sh
GEOT_W1A_BASELINE=/ruta/golden-manifest.json GEOT_BENCH_MODE=smoke npx vitest run --config bench/vitest.config.ts bench/baseline.test.ts
GEOT_W1A_BASELINE=/ruta/golden-manifest.json GEOT_BENCH_MODE=golden GEOT_BENCH_STL=/ruta/f8_relimit.stl npx vitest run --config bench/vitest.config.ts bench/baseline.test.ts
GEOT_W1A_BASELINE=/ruta/golden-manifest.json GEOT_BENCH_MODE=full GEOT_BENCH_STL=/ruta/f8_relimit.stl GEOT_BENCH_OUT=/ruta/salida npx vitest run --config bench/vitest.config.ts bench/baseline.test.ts
GEOT_BENCH_MODE=freeze GEOT_BENCH_STL=/ruta/f8_relimit.stl GEOT_BENCH_OUT=/ruta/salida npx vitest run --config bench/vitest.config.ts bench/baseline.test.ts
```

`freeze` ejecuta los mismos 11 casos, exige TS ≡ WASM byte a byte, no compara contra el ancla y escribe `golden-manifest.json` (schema `geot-ts-baseline-v1`) en la salida. Requiere worktree sin cambios versionados.

> Ancla v2 (`w1a-frozen-ab195fe`): refleja la corrección exacta del punto final del rayo; difiere de v1 solo en casos sintéticos con sombras falsas eliminadas, confirmadas por el oráculo (22526 celdas SHADOW→VISIBLE). Se regenera con `GEOT_BENCH_MODE=freeze`; la v1 se conserva intacta para la base.

`golden` comprueba sin medición los 11 casos contra el manifiesto congelado y entre motores; la sensibilidad prueba también observaciones cruzadas. `full` hace lo mismo, dos calentamientos y siete muestras por motor intercaladas por caso. Las muestras son milisegundos de la llamada completa al handler; las huellas y verificaciones se hacen fuera del cronómetro. El bootstrap de la razón de medianas usa semilla fija y 10 000 réplicas independientes por motor. Init en frío incluye lectura del archivo y `initSync` de Node; el aplanado se mide por separado y también se incluye en el handler WASM. El terreno es compartido, no hay motor WASM para él. Los hashes W1-A no contienen bytes para localizar la primera celda contra el golden; para TS/WASM sí se compara byte por byte e informa la primera celda.

La salida por defecto es `${TMPDIR:-/tmp}/geot-bench-<timestamp>` y se rechazan rutas que contienen `w1a-frozen`. `GEOT_BENCH_OUT` permite elegir otra carpeta; `env.json` y `equivalence.json` se reemplazan en cada ejecución. `full` genera además `samples-<timestamp>.json` y `summary-<timestamp>.json`. La ejecución debe ligarse a un commit limpio; registrar carga y procesos antes y después, esperar hasta tres minutos si la carga de un minuto excede 1,5 y no correr otros trabajos en paralelo. El manifiesto congelado se valida con SHA-256 antes de iniciar.

Puertas: `npx tsc -p bench/tsconfig.json --noEmit`, `npx vitest run --config bench/vitest.config.ts bench/harness.test.ts`, `npm test`, smoke, golden y full.

El banco del Plan mide los nueve períodos del ejemplo en Chromium, verifica la paridad de las cifras y cuantifica los efectos de la caché y del cálculo paralelo. [Método y reproducción](plan-los-chromium.md).

## Reutilización del worker LOS en Chromium

El benchmark compila una entrada de prueba con la configuración de Vite y la política CSP de producción de cada versión. Carga el rajo sintético de ejemplo a 2 m y ejecuta `runLOSAnalysis` y `getLOSJob` de `src/services/api.ts` con el motor WASM explícito. Usa un GroundProbe SSR-FX a 2 m sobre el nodo (fila 366, columna 536), con un sector `[168°, −42°]`, alcance de 50 a 2500 m y elevación de −60° a 60°.

El tiempo empieza al llamar a `runLOSAnalysis` y termina cuando `getLOSJob` devuelve un resultado terminal. Incluye el envío al worker, el cálculo, la recepción y la preparación de las matrices del resultado. El sondeo del banco es de 5 ms. La carga del terreno, el sondeo de la interfaz, el renderizado y la comprobación de paridad quedan fuera de los tiempos.

Cada versión corre en un contexto nuevo de Chromium por cada par. Se alterna el orden de las versiones entre pares y se conservan por separado el primer trabajo y los repetidos de cada página. Playwright cuenta los workers reales emitidos por Chromium. El banco compara byte a byte los estados de todas las celdas de todas las ejecuciones, además de la cobertura, completitud y área visible. Exige el mismo DEM y binario WASM en ambas versiones.

Prepara los directorios `frontend` de ambas revisiones con `npm ci` y `npm run build:wasm`. Ejecuta el comando desde el repositorio con el benchmark.

```sh
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/los-worker-chromium.mjs /ruta/base/frontend frontend 2 4
```

Si Playwright se resuelve desde el proyecto, `PLAYWRIGHT_MODULE` es opcional. Si Chromium se instaló con Playwright, también puedes omitir `CHROMIUM_EXECUTABLE`. Los argumentos finales indican dos pares y cuatro repeticiones por página. El JSON con las muestras individuales se escribe en la salida estándar.

### Resultado

Comparación de las fuentes base `801a48d` con el cambio de reutilización, en Chromium 159.0.8154.6 sobre Linux con un AMD Ryzen 9 9900X. Se midieron 10 análisis por versión. [Muestras, huellas de compilación y entorno](los-worker-chromium-results.json).

| Medición | Base | Con reutilización |
| --- | ---: | ---: |
| Primer análisis, mediana de 2 muestras | 8,003 s | 7,957 s |
| Análisis repetidos, mediana de 8 muestras | 7,954 s | 5,757 s |
| Rango de los análisis repetidos | 7,895–8,086 s | 5,705–5,915 s |
| Workers creados por página para 5 análisis | 5 | 1 |

La mediana de los análisis repetidos bajó un 27,6 %. Las 364.480 celdas tuvieron el mismo estado en las 20 ejecuciones. Ambas versiones devolvieron 63,02 % de cobertura, 100 % de completitud y 666.820 m² visibles.

## Terreno residente en WASM

Usa como base una copia del frontend con la reutilización del worker habilitada y su propio `src/wasm/pkg` generado. Compila el paquete WASM del candidato en su directorio. El modo `--resident-dem` exige el mismo archivo DEM en ambos y registra por separado las huellas de los binarios WASM. Vite construye cada versión con el paquete que encuentra en su directorio.

```sh
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/los-worker-chromium.mjs /ruta/base/frontend frontend 2 4 --resident-dem \
  > frontend/bench/los-resident-dem-chromium-results.json
```

El banco repite el protocolo anterior con el alcance máximo de fábrica (2500 m) y con 100 m. Ambos casos cargan las mismas 364.480 celdas y dejan el alcance mínimo en 50 m. Cada página mide un primer análisis y los siguientes con un solo worker. El banco comprueba que la base envía la malla en cada trabajo y que el candidato la envía en el primero de la página.

Cada envío registra si incluía la malla y cuánto tiempo transcurrió dentro de la llamada a `Worker.postMessage` en el hilo principal. El tiempo total por análisis también incluye el trabajo en el otro hilo y la recepción del resultado. Comprueba en todos los trabajos los estados de celda byte a byte, las huellas de las matrices planas de calidad y proyección, el polígono y las zonas de sombra, además de las métricas de cobertura.

### Resultado

Comparación entre el frontend con reutilización del worker sobre `801a48d` y el candidato con terreno residente. Se ejecutaron 10 análisis por versión en cada caso, en Chromium 159.0.8154.6 sobre Linux con un AMD Ryzen 9 9900X. Cada página usó un worker y ejecutó cinco análisis. Los envíos de la malla completa bajaron de cinco a uno por página en ambos casos. [Muestras, huellas de compilación y entorno](los-resident-dem-chromium-results.json).

| Alcance máximo | Medición | Base | Terreno residente |
| --- | --- | ---: | ---: |
| 2500 m | Primer análisis, mediana de 2 muestras | 7568,50 ms | 7532,45 ms |
| 2500 m | Análisis repetidos, mediana de 8 muestras | 5457,50 ms | 5432,35 ms |
| 2500 m | Envío al worker en análisis repetidos, mediana | 9,85 ms | ≤ 0,1 ms |
| 100 m | Primer análisis, mediana de 2 muestras | 61,65 ms | 60,20 ms |
| 100 m | Análisis repetidos, mediana de 8 muestras | 40,7 ms | 15,9 ms |
| 100 m | Envío al worker en análisis repetidos, mediana | 10,10 ms | ≤ 0,1 ms |

A 100 m, la mediana de los análisis repetidos bajó un 60,9 %. A 2500 m, la diferencia de medianas fue del 0,46 % y los rangos se superpusieron. La paridad se verificó en 364.480 celdas por análisis. A 2500 m ambas versiones obtuvieron 63,02 % de cobertura, 100 % de completitud y 666.820 m² visibles. A 100 m obtuvieron 63,87 % de cobertura, 100 % de completitud y 6280 m² visibles.

## LOS paralelo en WASM

Usa como base una copia del frontend anterior a la paralelización que incluya el terreno residente y su paquete `src/wasm/pkg`. El candidato debe tener su propio paquete WASM generado. El modo `--parallel` requiere el mismo DEM y la misma política CSP de producción en ambas versiones. El servidor local usa la ruta de GitHub Pages y entrega la política en la etiqueta `meta`, sin encabezados COOP o COEP. El banco comprueba que la página carece de aislamiento de origen cruzado y de `SharedArrayBuffer`.

```sh
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/los-worker-chromium.mjs /ruta/base/frontend frontend 2 4 --parallel \
  > frontend/bench/los-parallel-chromium-results.json
```

El banco mide `runLOSAnalysis` hasta el resultado terminal de `getLOSJob`, con el motor WASM y la decisión de paralelizar de la aplicación. Cada contexto mide un primer análisis y cuatro repetidos del mismo rango. En los dos alcances compara byte a byte los estados, los índices planos de incidencia y proyección, el polígono y los identificadores y tamaños de las zonas de sombra. También verifica las dimensiones, el modelo de calidad y las métricas de cobertura. Playwright y Chromium DevTools Protocol cuentan los workers creados, incluidos los auxiliares. El conteo de envíos del DEM corresponde al mensaje desde la página al coordinador.

Fuera de la medición de latencia, una sesión adicional por versión a 2500 m registra en Chromium las tareas de cómputo de cada hilo. Si la suma de CPU de las tareas supera el tiempo de pared de sus intervalos unidos, la diferencia da un mínimo del trabajo ejecutado en más de un núcleo a la vez. En esa misma sesión se registra cada 200 ms la memoria RSS de los procesos de renderizado con tareas detectadas, a partir de `/proc` en Linux. La RSS corresponde al proceso completo e incluye el motor de Chromium, la página y los workers que se ejecuten en ese proceso.

### Resultado

Se midieron 10 análisis por versión en cada alcance, en Chromium 159.0.8154.6 sobre Linux con un AMD Ryzen 9 9900X. La base es la copia del frontend con terreno residente sobre `801a48d`, incluido su WASM generado. El candidato medido ya conservaba el terreno en los workers auxiliares. Se tomó la copia antes de extraer `workerRadarInput` en `src/services/api.ts` y anotar el tipo de `copies` en `src/workers/losParallel.ts`. El primer ajuste cambia el JavaScript de la página y conserva el contenido del mensaje. El JavaScript de `losParallel.ts` y el binario WASM coinciden con la revisión posterior. [Muestras, huellas de compilación y trazas](los-parallel-chromium-results.json).

| Alcance máximo | Medición | Base residente | LOS paralelo |
| --- | --- | ---: | ---: |
| 2500 m | Primer análisis, mediana de 2 muestras | 7564,30 ms | 4578,75 ms |
| 2500 m | Repetidos, mediana de 8 muestras | 5421,40 ms | 2005,95 ms |
| 2500 m | Workers creados por página para 5 análisis | 1 | 3 |
| 100 m | Primer análisis, mediana de 2 muestras | 59,10 ms | 56,80 ms |
| 100 m | Repetidos, mediana de 8 muestras | 15,95 ms | 15,90 ms |
| 100 m | Workers creados por página para 5 análisis | 1 | 1 |

A 2500 m, las medianas bajaron un 39,5 % en el primer análisis y un 63,0 % en los repetidos. A 100 m los repetidos quedaron dentro del rango de la base. Cada página envió el DEM al coordinador una vez. La paridad se verificó en 364.480 celdas por análisis y en los polígonos y zonas devueltos. La cobertura, completitud y área visible fueron 63,02 %, 100 % y 666.820 m² a 2500 m, y 63,87 %, 100 % y 6280 m² a 100 m en ambas versiones.

La traza a 2500 m registró tres hilos dedicados en el candidato. Las tareas largas de los dos auxiliares acumularon 3880,24 ms de CPU en aproximadamente 1959,36 ms de pared entre ambas. Al considerar también el hilo coordinador, la cota inferior de CPU solapada fue de 1896,50 ms. El máximo de RSS muestreado subió de 238.152 a 256.620 KiB en esa sesión de diagnóstico, aproximadamente 18,0 MiB.

## Perfiles de rendimiento de LOS

Prepara una copia del frontend con el selector anterior, incluida su carpeta `src/wasm/pkg`, y usa como candidato el frontend con Automático, Ahorro de recursos y Máximo rendimiento. Instala las dependencias de ambos y genera los paquetes WASM. El banco comprueba que coincidan el WASM, el DEM y la CSP de producción. Requiere Linux con acceso a `/proc/<pid>/smaps_rollup` para leer la memoria proporcional (PSS).

```sh
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/los-worker-chromium.mjs /ruta/base/frontend frontend 2 4 --adaptive \
  > frontend/bench/los-adaptive-chromium-results.json
```

El modo `--adaptive` mide los rangos de 2500 m y 100 m sobre el mismo rajo sintético. Cada alcance incluye dos rondas en orden inverso. En cada ronda, por perfil, abre una instancia nueva de Chromium con un primer análisis y cuatro repetidos. Configura cada perfil a través de la misma preferencia que usa Ajustes y deja que el selector estime el número de workers con los valores reales de Chromium. Registra los workers creados y vivos al final mediante CDP y, para los perfiles nuevos, los que participaron en cada trabajo según la respuesta de la aplicación.

Compara byte a byte los estados, la calidad plana y por filas, la proyección, el polígono y las zonas de sombra entre todas las ejecuciones de cada alcance. Comprueba también las estadísticas de cobertura y un solo envío del DEM al coordinador por página. Las comprobaciones quedan fuera de los tiempos de análisis individuales.

Suma la PSS de los procesos de renderizado de cada instancia. Toma la base después de cargar el DEM y antes del primer análisis, muestrea cada 100 ms durante la secuencia y registra la memoria retenida unos 100 ms después de liberar el último resultado. El pico es el mayor valor muestreado durante esa secuencia. Las cifras incluyen la página, sus workers y la memoria propia de Chromium en esos renderizadores.

### Resultado a 2500 m

Chromium 159.0.8154.112 sobre Linux, AMD Ryzen 9 9900X, con 24 hilos lógicos y 32 GiB informados por el navegador. La base fue una copia del frontend en desarrollo sobre `801a48d` con paralelización y DEM residente, tomada antes del cambio de selector. [Muestras, huellas de compilación y PSS](los-adaptive-chromium-results.json).

| Selector o perfil | Workers por página | Primer análisis, mediana | Repetidos, mediana | PSS pico en las dos rondas | PSS retenida en las dos rondas |
| --- | ---: | ---: | ---: | ---: | ---: |
| Selector anterior | 3 | 4716,4 ms | 2040,2 ms | 200,3–205,7 MiB | 186,6–187,0 MiB |
| Automático | 12 | 1290,7 ms | 607,4 ms | 303,6–305,8 MiB | 303,6–305,8 MiB |
| Ahorro de recursos | 2 | 6960,0 ms | 3047,9 ms | 205,8–211,7 MiB | 189,2–203,6 MiB |
| Máximo rendimiento | 12 | 1348,1 ms | 647,9 ms | 303,6–303,9 MiB | 303,6–303,9 MiB |

Automático y Máximo rendimiento eligieron el mismo número de workers y sus tiempos repetidos se superpusieron. Las medianas repetidas bajaron un 70,2 % y un 68,2 % frente al selector anterior, respectivamente. Ahorro de recursos aumentó la mediana repetida un 49,4 % frente al selector anterior y registró menor PSS que los otros dos perfiles nuevos. Su PSS superó la del selector anterior en estas sesiones.

A 100 m, los cuatro casos usaron un solo worker. Las medianas repetidas quedaron entre 16,1 y 16,6 ms y los picos PSS entre 181,1 y 184,5 MiB. Las 80 ejecuciones verificaron paridad sobre 364.480 celdas por análisis. Las dos rondas corresponden a un solo equipo.
