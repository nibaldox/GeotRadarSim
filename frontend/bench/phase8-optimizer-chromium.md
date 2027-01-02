# Fase 8 · Sugerencia de ubicaciones en Chromium

La prueba mide la llamada a `runOptimizerInWorker` desde una página de producción construida con Vite. El intervalo incluye el arranque del worker, la transferencia del terreno, la calibración, la puntuación de las ubicaciones y la selección voraz. La construcción del terreno sintético precede al cronómetro. La verificación posterior de las posiciones a resolución completa en el visor queda fuera de esta medición.

La base es `2697045` con las fases 6 y 7. En la fase 8, cada worker conserva el terreno en WASM y recibe una parte de los candidatos. Cuando hay un polígono, el cálculo de puntuación selecciona únicamente los objetivos del área. Los triángulos intermedios y los vecinos necesarios para calcular el gradiente se siguen leyendo del terreno completo.

## Resultados

Chromium 159.0.8154.6 con Playwright 1.62.1, Node 22.23.0 y Linux en AMD Ryzen 9 9900X de 24 hilos lógicos. Tres pares por escena en modo Automático, con el orden alternado y un navegador recién iniciado en cada sesión. Se muestran medianas de tiempo y PSS, la razón entre medianas de tiempo y el máximo número simultáneo de workers, incluido el coordinador. [Tiempos, puntuaciones, selección, trazas de memoria y huellas](phase8-optimizer-chromium-results.json).

| Escena | Candidatos | Base (ms) | Fase 8 (ms) | Aceleración | Workers base / fase 8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Incidencia en el terreno completo | 88 | 1.706,6 | 412,9 | 4,13× | 1 / 12 |
| Proyección dentro del polígono | 80 | 1.342,7 | 197,7 | 6,79× | 1 / 9 |

| Escena | Pico PSS base / fase 8 (MiB) | PSS al segundo base / fase 8 (MiB) |
| --- | ---: | ---: |
| Incidencia en el terreno completo | 96,50 / 133,54 | 78,97 / 94,60 |
| Proyección dentro del polígono | 107,13 / 116,45 | 84,55 / 91,37 |

La reducción mediana de tiempo calculada por par fue de 75,81 % y 85,27 %, respectivamente. El paralelismo elevó el pico observado de memoria en 37,04 y 9,32 MiB. El banco suma el PSS de los procesos de renderizado del navegador según `/proc` cada 30 ms, al finalizar y un segundo después. Los picos son muestreados y pueden omitir máximos breves. En las 14 sesiones no quedaron workers activos al segundo. La memoria adicional aún residente al segundo no permite determinar por sí sola si hay una fuga.

Como controles únicos sobre el terreno completo, Ahorro usó 2 workers, tomó 1.706,3 ms y alcanzó 92,75 MiB. Máximo usó 12 workers, tomó 403,9 ms y alcanzó 131,96 MiB. Estos controles verifican los límites de concurrencia en este equipo.

## Paridad y escenario

Las sesiones comparan por igualdad estricta el objeto de resultado completo salvo `timing`. Coincidieron todos los candidatos, sus orientaciones y puntuaciones, los pasos y listas cortas, la selección y el motivo de término. Ninguna sesión redujo el conjunto ni aumentó el factor de la grilla por presupuesto. El banco comprobó las huellas de los módulos WASM servidos, la política de seguridad de contenido (CSP), el origen `blob:` de los workers y la correspondencia entre workers creados y utilizados.

La [escena sintética](phase8-optimizer-browser.ts) tiene dos depresiones, una cresta de 42 m y un hueco en el sector oeste. Sus 193 × 257 nodos a 2 m se reducen por factor 2 a 97 × 129 nodos a 4 m. Se usa la grilla regular de candidatos, separación de 50 m, altura de 2 m, alcance de 1 a 2.000 m, elevación de −90° a 90°, umbrales 0,3 y 0,7, hasta tres posiciones nuevas, sin radares fijos y presupuesto de 600 s.

- En el terreno completo se usa azimut de 360°. Se seleccionaron los índices 87, 82 y 77, con un total estimado de 1.817 nodos útiles.
- En el área rectangular de X entre 144 y 368 m e Y entre 120 y 264 m, con 2.109 objetivos gruesos, la apertura de 100° se orienta hacia el área. Se seleccionaron los índices 33 y 38, con 2.072 nodos útiles estimados. Agregar un tercer radar no mejoró la puntuación.

Las diferencias entre escenas combinan distintos objetivos, aperturas y áreas. Para atribuir una mejora a la fase 8 corresponde comparar cada escena con su propia base.

## Reproducción

Desde la raíz de la versión de fase 8 con dependencias de frontend instaladas, preparar la base de fases 6 y 7 en una carpeta temporal. Se necesitan el parche aislado de Rust en `$work/phase7.patch` generado según [fase 7](phase7-los.md), la cadena de compilación WASM, Playwright y Chromium en Linux. Para ejercitar los workers paralelos se requiere un navegador que informe al menos 4 hilos y al menos 4 GiB de memoria, o que no indique la memoria. El servidor temporal escucha en `127.0.0.1`.

```sh
base=$(mktemp -d /tmp/geot-optimizer-before.XXXXXX)
git archive 2697045 | tar -x -C "$base"
cp --parents frontend/src/store/planStore.ts frontend/src/utils/planCalc.ts \
  frontend/src/utils/planAreaCache.ts frontend/src/utils/qualityMetrics.ts \
  frontend/src/utils/aoi/{aoiCoverage,aoiMask}.ts "$base"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
(cd "$base" && git apply "$work/phase7.patch")
(cd "$base/frontend" && npm run build:wasm)
(cd frontend && npm run build:wasm)
PLAYWRIGHT_MODULE=/ruta/a/node_modules/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chromium \
node frontend/bench/phase8-optimizer-chromium.mjs "$base/frontend" frontend 3 \
  > /tmp/phase8-optimizer-chromium-results.json
```
