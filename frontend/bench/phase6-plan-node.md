# Fase 6 · Área del Plan y resumen de calidad

El Plan conserva una huella de un byte por nodo dentro o fuera del polígono cerrado. La clave combina la identidad del terreno, las dimensiones, el origen, la resolución y los vértices canónicos. La misma huella se usa con todos los equipos y la unión de un período, incluidos recálculos por umbrales y métrica. La caché LRU admite hasta diez huellas y 10 000 000 bytes y se vacía al cerrar o reemplazar el plan. La validez de cada nodo se comprueba en el recorrido, así que el conteo del área sigue los huecos de la grilla vigente.

El resumen valida la coherencia de los estados LOS mientras calcula las cifras globales y del área con los mismos umbrales Float32. Lee los resultados retenidos compactos directamente. Si falta el LOS guardado de la unión, sigue siendo necesario combinar los equipos antes de resumir.

## Reproducción

Banco de Node 22 en Linux, con dependencias instaladas en `frontend/node_modules`. Ejecutar desde la raíz de un árbol que contenga los cambios de fase 6. Las copias temporales aíslan esta fase de otros cambios del repositorio. El banco genera todos los terrenos y resultados LOS y no necesita el paquete WASM.

```sh
base=$(mktemp -d /tmp/geot-plan-phase6-base.XXXXXX)
fase6=$(mktemp -d /tmp/geot-plan-phase6-candidate.XXXXXX)
git archive 2697045 | tar -x -C "$base"
git archive 2697045 | tar -x -C "$fase6"
cp --parents frontend/src/utils/{planCalc,planAreaCache,qualityMetrics}.ts \
  frontend/src/utils/aoi/{aoiMask,aoiCoverage}.ts frontend/src/store/planStore.ts "$fase6"
ln -s "$PWD/frontend/node_modules" "$base/frontend/node_modules"
ln -s "$PWD/frontend/node_modules" "$fase6/frontend/node_modules"
node frontend/bench/phase6-plan-node.mjs "$base" "$fase6" 5 \
  > /tmp/phase6-plan-node-results.json
```

Se mide `planPeriodResult` para los nueve períodos de 536 × 680 nodos a 2 m, con dos equipos y la unión ya compactados. Cada escenario usa cinco pares de procesos independientes y alterna base y candidato. Los procesos ejecutan dos lotes de calentamiento. En frío se libera la caché de máscaras antes del lote medido, manteniendo el LOS y el código calentados. Con caché y en el control sin área se miden cuatro lotes alternando incidencia y proyección con distintos umbrales. El hash de la serialización binaria de todos los resultados del Plan verifica identidad entre sesiones y variantes.

El RSS y su pico corresponden al proceso completo, incluida la preparación de los datos. El valor tras la recolección de basura y la memoria de ArrayBuffers informan sobre la retención. Los bytes de las máscaras se contabilizan por separado. La prueba mide el resumen de las cifras del Plan en JavaScript y excluye workers, cálculo LOS, renderizado y exportaciones.

## Resultados

Node 22.23.0 sobre Linux, AMD Ryzen 9 9900X con 24 hilos lógicos. La tabla muestra la mediana por lote. La paridad se verificó en los cinco escenarios. [Muestras, RSS, búferes y huellas de fuentes](phase6-plan-node-results.json).

| Estado de la máscara | Base (ms) | Fase 6 (ms) | Aceleración | Pico RSS base / fase 6 (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Sin área | 88,42 | 66,86 | 1,32× | 155,18 / 154,81 |
| Fría, 4 vértices | 250,47 | 101,61 | 2,47× | 160,62 / 163,34 |
| Fría, 48 vértices | 1009,87 | 305,73 | 3,30× | 161,00 / 156,67 |
| Reutilizada, 4 vértices | 239,60 | 90,94 | 2,63× | 160,89 / 155,32 |
| Reutilizada, 48 vértices | 994,94 | 96,03 | 10,36× | 164,61 / 157,93 |

Las nueve máscaras ocupan 3 280 320 bytes (3,13 MiB). Con área, los ArrayBuffers tras la recolección de basura pasan de 25,07 a 28,20 MiB. El control sin área conserva 25,07 MiB. El pico RSS del caso frío de 4 vértices subió 2,72 MiB y el de los otros casos bajó entre 0,37 y 6,68 MiB.

El lote con la máscara reutilizada de 48 vértices completa los resúmenes de los 27 resultados en 96 ms, unos 11 ms por período. Esta medición favorece mantener el resumen en JavaScript tras eliminar el rasterizado y la expansión repetidos. La cifra corresponde al escenario sintético y al equipo medido.
