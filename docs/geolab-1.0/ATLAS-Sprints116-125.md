# GEOLAB · Auditoría ATLAS de los sprints 116 a 125

Versión GEOLAB 1.0 · revisión local `a81af4e` · 30 de diciembre de 2026.

**Conforme con observaciones para simulación sintética.** Los 18 grupos superaron 193.036 comprobaciones después de corregir un error de un ciclo en el límite de fase.

**Los 435 pares válidos del caso base se concentran antes del colapso.** El error cuadrático medio de 0,0535 mm describe el incremento de rango en esa muestra. Durante el colapso se pierden los 480 pares potenciales. De ellos, 415 corresponden a sombras y 65 quedan bajo el umbral. Un error global pequeño puede coexistir con la pérdida de todas las mediciones durante el evento.

## Cobertura y contraste con la verdad material

Cada fila se asigna a la etapa según el instante de adquisición del segundo extremo del par. El primer barrido fija la referencia y aporta 32 registros sin incremento. Se mantiene el mismo movimiento, la misma semilla y una longitud de onda de 17 mm.

| Umbral de coherencia y ruido por canal | Pares antes de 30 s | Pares desde 30 s | Pares válidos con ciclos omitidos | MAE total en mm | RMSE total en mm |
|---|---:|---:|---:|---:|---:|
| 0,55 y σ = 0,025 | 435/448 | 0/480 | 0 | 0,0431 | 0,0535 |
| 0,10 y σ = 0,025 | 448/448 | 20/480 | 11 | 77,0753 | 617,5773 |
| 0,10 y σ = 0 | 448/448 | 20/480 | 11 | 77,0267 | 617,5551 |

Reducir el umbral permite comparar algunos movimientos rápidos. En el segundo caso, 11 de los 20 pares recuperados durante el colapso omiten vueltas completas y el RMSE de esos 20 pares alcanza 2.987,44 mm. El tercer caso muestra que la ambigüedad persiste sin ruido.

## Dictamen por sprint

La severidad residual expresa el riesgo de interpretar el modelo fuera del ensayo. Las comparaciones usan referencias independientes del cálculo de los ecos.

| Sprint | Oráculo y evidencia | Grupos | Dictamen y severidad residual |
|---|---|---:|---|
| 116 · Dispersores | Recorte baricéntrico de cada triángulo candidato y reconstrucción del depósito en metros. De 960 rayos, 545 visibles y 415 ocultos. En 403 casos ocultos la superficie cubría el centro. Además se probaron tangencia, cresta y franja sin datos. | 4/4 | Conforme · Alta por ocultamiento |
| 117 · Trayectoria | Se calcularon las posiciones de 3.360 registros con precursores de 0, 30 y 150 mm. Se interpolaron 930 posiciones entre cuadros y se cotejaron diferencias de rango mediante la diferencia de cuadrados. | 1/1 | Conforme · Media por interpolación |
| 118 · Fase | El argumento del producto de un eco por el conjugado del anterior recuperó la fase incremental de 903 pares. Se verificó la conversión a mm y mm/h, y la ausencia de incremento en otros 1.017 registros. | 1/1 | Conforme · Alta por envoltura |
| 119 · Ambigüedad | Con umbral 0,10 y sin ruido se reconstruyeron las vueltas omitidas. Aparecieron 79, 11 y 11 pares ambiguos a 8, 17 y 40 mm respectivamente. Dos ensayos adicionales cubrieron el signo y el límite exacto. | 3/3 | Conforme tras corrección · Alta por alias de fase |
| 120 · Daño precursor | Se recuperaron los 32 coeficientes dividiendo la pérdida por el progreso cuadrático. Van de 0,5558 a 0,9745. Se probaron daños de 0, 0,6 y 1. | 1/1 | Conforme · Alta por daño supuesto |
| 121 · Colapso | Se cotejó la atenuación logarítmica con rapidez dividida por 6 m/s más 0,15 por impacto registrado. En la prueba a 1 s sin daño precursor, de 116 ecos visibles tras la liberación, 43 tenían impactos. Se ensayaron tres umbrales, una interrupción y la salida del dominio. | 3/3 | Conforme · Alta por selección de los pares |
| 122 · Señal I/Q | En 545 ecos visibles, las perturbaciones estandarizadas tuvieron medias de 0,016 y −0,019, y valores eficaces de 1,000 y 0,935. Se repitió la semilla, se cambió y se duplicó σ. | 1/1 | Conforme · Media por ruido idealizado |
| 123 · Barrido | Nueve combinaciones de 1, 2 y 4 segundos con 1, 2 y 4 sectores. La referencia angular desde el eje Este se transformó a azimut desde Norte. En cuatro sectores se distribuyeron 9, 8, 7 y 8 centros. | 1/1 | Conforme · Media por sectores fijos |
| 124 · Evaluación | Se verificaron el denominador, los pares válidos, MAE, RMSE y el conteo de alias. El control con errores de −3 y +4 mm dio MAE de 3,5 mm y RMSE de 5/√2 mm. Sin pares, ambas métricas quedan vacías. | 2/2 | Conforme · Alta por cobertura parcial |
| 125 · Separación | Se compararon los 11 campos permitidos de observación y las etiquetas de 960 claves únicas. Alterar posición, verdad, visibilidad y ciclos dejó intacta la observación. La salida se comunica como sombra y se distingue en la etiqueta. | 1/1 | Conforme · Media por identidad sintética |

## Hallazgo corregido y límites

**Frontera de fase, severidad alta.** Con λ = 11,71875 mm y un alejamiento exacto de 2,9296875 mm, la versión inicial devolvía +λ/4 y cero ciclos. La convención [−λ/4, +λ/4) exige −λ/4 y un ciclo. Se corrigieron el cálculo de vueltas y la normalización del corte en ±π. Se repitió el control con 48 lecturas a cuatro longitudes de onda y ambos signos. Todas coincidieron.

**Depósito.** Se comprobó el balance de volumen y la cota de 12.221 nodos en siete cuadros entre 0 y 30 s desde la liberación. A 5 y 30 s el depósito aparente suma 192.359,75 m³ y el aumento máximo de cota es 59,13 m. Los 32° dimensionan cada cono. La superposición genera hasta 76,08° en las caras con vértice recto al noreste del campo de espesores. Esa cifra describe el espesor añadido y carece de interpretación como ángulo de reposo del material.

**Hipótesis.** El caso norte de `demoPit` usa `PIT_DEFAULT`, `FLOW_DEFAULT` y `ECHO_DEFAULT`, 32 centros representativos, semilla 42, malla de 5 m y radar en (300, 25, 20) m. El alejamiento es positivo. La referencia geométrica se fija a 0 s. Hasta 30 s se prescribe un precursor cuadrático en la dirección de descenso. Desde 30 s se interpola el centro con cuadros de 0,2 s y se toma la última superficie disponible. Cada sector conserva su asignación inicial y adquiere a una hora distinta dentro del barrido.

La coherencia es una amplitud sintética prescrita. Una señal débil conserva I/Q y fase, pero interrumpe el cálculo de incrementos. Una sombra carece de señal. Tras una interrupción hacen falta dos adquisiciones válidas consecutivas. La velocidad en mm/h escala el incremento envuelto medido en segundos. El sistema supone una identidad persistente por trayectoria, sin resolver múltiples reflectores en un píxel.

## Reproducción y versión

Con las dependencias instaladas, ejecutar `node tools/atlas/echo.mjs frontend 125` desde la raíz. El número final limita la revisión acumulada al sprint indicado entre 116 y 125. La batería histórica se ejecuta con `node tools/atlas/revisar.mjs`. El recuento de este informe corresponde a la primera orden.

Los indicadores discretos se comprueban exactamente. La tolerancia numérica habitual es 10⁻⁸ + 10⁻¹⁰ × |referencia| en la unidad cotejada. La altura de obstrucción se compara con un margen de 10⁻⁹ m en el oráculo y 10⁻⁸ m en el motor. La regresión contra la cota histórica redondeada admite 0,005 m. Para los residuos estandarizados se exige un desvío menor de 0,2 en la media, el valor eficaz y el producto cruzado medio respecto de 0, 1 y 0. Este control descriptivo no certifica independencia ni normalidad.

Node.js v24.24.0 y esbuild 0.25.12. El ejecutable imprime las huellas SHA-256 completas. Se muestran los primeros 16 caracteres.

| Archivo | Huella |
|---|---|
| `tools/atlas/echo.mjs` | `34a26d73eb272873` |
| `frontend/src/geolab/echo.ts` | `9dcf3624ad85db91` |
| `frontend/src/geolab/echoStudy.ts` | `0cf81ee88ca18ab9` |
| `frontend/src/geolab/pitFlow.ts` | `a29755e303d93f1d` |
| `frontend/src/geolab/pitBlock.ts` | `f024d9df105a430d` |
| `frontend/src/geolab/pitChange.ts` | `e46e6634fc6b9e3e` |

Quedan fuera de este dictamen la interfaz, la serialización de CSV, WASM, los datos de terreno y la calibración instrumental o geotécnica. Nibaldo conserva la decisión sobre los supuestos y su uso. El alcance se limita al simulador sintético.
