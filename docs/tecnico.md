# GeotRadarSim: referencia técnica

> [Read in English](technical.md) · [Volver al README](../README.es.md)

Esta página reúne la semántica detallada del modelo geométrico, las métricas y los exportes. Las etiquetas de la
interfaz se citan tal como aparecen en la aplicación.

GeotRadarSim es una ayuda geométrica para analizar el terreno, no un simulador de radar ni de radiofrecuencia (RF)
validado. **No** calcula ni mide SNR, potencia recibida, probabilidad de detección ni desempeño en terreno.

## Contenido

- [Flujos de trabajo](#flujos-de-trabajo)
- [Estados de celda](#estados-de-celda)
- [Métricas de LOS](#métricas-de-los)
- [Capas de calidad geométrica (geometric-v2)](#capas-de-calidad-geométrica-geometric-v2)
- [Área a monitorear y sugerencia de ubicación](#área-a-monitorear-y-sugerencia-de-ubicación)
- [Riesgo de interferencia entre radares](#riesgo-de-interferencia-entre-radares)
- [Plan de radares por períodos del rajo](#plan-de-radares-por-períodos-del-rajo)
- [Exportes](#exportes)
- [Perfiles de radar incluidos](#perfiles-de-radar-incluidos)
- [Entrada y grillado del terreno](#entrada-y-grillado-del-terreno)
- [Arquitectura](#arquitectura)
- [Límites](#límites)

## Flujos de trabajo

### Una posición de radar

**Parámetros** permite configurar el tiempo de barrido de fábrica. La barra de cifras y **Resultados** muestran el tiempo de la pared, proporcional al arco visible; en una red en paralelo cuenta el radar más lento. Son valores por defecto de la aplicación o ingresados por el usuario; solo el PS-2000 coincide con su ficha (360° en 120 s).

1. En **Terreno**, carga un archivo DXF o STL con **Cargar STL / DXF**, o carga el rajo de ejemplo con
   **Terreno sintético**.
2. En **Radar**, elige un **Modelo de radar**. En **Parámetros** puedes modificar rango, elevación, azimut y
   apertura.
3. Ubica el radar: usa la herramienta **Agregar radar** del visor y haz clic en el terreno, o escribe **E / N / Cota**
   y presiona **Aplicar**. Con un clic, el radar queda 2 m sobre la superficie muestreada; las coordenadas escritas se
   usan tal cual. Luego el análisis LOS se ejecuta solo.
4. Lee el resultado en la barra de cifras sobre el visor y en **Resultados**.

### Varias posiciones (unión geométrica)

1. Crea análisis separados cambiando la posición o los límites configurados. Cada uno queda como una línea en
   **Historial**.
2. Marca las entradas que quieres incluir. Sus estados LOS por celda se combinan sobre la misma grilla: para muestras
   con terreno finito, la celda combinada es `VISIBLE` si al menos un análisis individual seleccionado la clasifica
   así.
3. Las métricas combinadas se recalculan a partir de los estados fusionados. Es una unión geométrica, no una
   combinación de señales de radar.

Cada análisis conserva el número y el color que recibió al entrar al **Historial** («R 3» es «Radar 3» en
**Resultados**, la barra de cifras, el informe para reunión y el CSV), aunque agregues, quites o
(de)selecciones otros. Dos análisis en el mismo punto comparten un marcador en el visor. La numeración vuelve a 1 cuando el historial queda vacío, y las hasta 10 entradas llevan 10
colores distintos. En la unión, los radares siguen el orden del historial (el más nuevo primero).

### Capa de sensibilidad 3D

1. Selecciona uno o más análisis individuales compatibles en **Historial**.
2. En **Sensibilidad 3D**, elige el **Modo de capa del terreno** (**Incidencia superficial** o **Proyección del
   movimiento**) y presiona **Calcular mapa de sensibilidad**.
3. En cada celda finita donde ambos ejes del gradiente se pueden calcular con vecinos centrales o unilaterales
   disponibles, solo aportan los análisis seleccionados cuyo estado LOS **individual** es `VISIBLE`. `observer_count`
   es la cantidad de análisis que aportan en la celda; con uno, el valor es `|dot|`, y con varios,
   `sqrt(sum(dot_i²) / observer_count)` (RMS). El resultado es una proyección geométrica adimensional, no SNR,
   sensibilidad RF ni un modelo físico 3D del radar.
4. Un estado LOS `VISIBLE` no basta: si falta uno de los dos ejes del gradiente del terreno, esa observación no aporta.
   Las celdas con `observer_count = 0` quedan sin datos y transparentes (`NaN`); un cero finito con
   `observer_count > 0` es un valor medido.

Los modos de capa describen dos índices geométricos y cómo se agregan varias posiciones sobre el terreno 3D. No son
modos físicos distintos del radar.

## Estados de celda

El LOS se evalúa sobre la grilla regular del terreno. El recorrido del rayo visita los cruces con las líneas y las
diagonales de la grilla y revisa los triángulos que forman la superficie muestreada; no recorre las facetas originales
del STL. El rango horizontal se mide en planta; los límites de elevación y azimut son restricciones geométricas.

| Estado de celda | Significado |
|---|---|
| `NODATA` | La muestra de la grilla no tiene una elevación finita |
| `OUT_OF_RANGE` | El objetivo está fuera del rango horizontal mínimo/máximo configurado |
| `OUTSIDE_FOV` | El objetivo está fuera de los límites de elevación o azimut configurados |
| `UNKNOWN_RAY` | El rayo cruza una parte de la grilla sin un triángulo de terreno válido |
| `SHADOW` | Un triángulo de terreno válido obstruye el rayo geométrico recto |
| `VISIBLE` | El objetivo está dentro de los límites y ningún triángulo recorrido obstruye el rayo |

Son clasificaciones geométricas de la superficie grillada. No representan una detección de radar medida ni la calidad
de la señal.

## Métricas de LOS

Las métricas de LOS usan las muestras candidatas en estado `VISIBLE`, `SHADOW` o `UNKNOWN_RAY`:

- **Cobertura (%)** = `VISIBLE / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100`. La aplicación la muestra como
  **Visibilidad (candidatos)** y como **Visibilidad** en la barra de cifras.
- **Completitud (%)** = `(VISIBLE + SHADOW) / (VISIBLE + SHADOW + UNKNOWN_RAY) × 100`.
- Las muestras `NODATA`, `OUT_OF_RANGE` y `OUTSIDE_FOV` quedan fuera de ambos denominadores. Si no hay candidatas, la
  cobertura y la completitud son `null` (se muestran como sin datos), no 0 %.
- **Área visible** = cantidad de muestras `VISIBLE` × resolución². Es una estimación planimétrica sobre la grilla, no
  un área 3D medida del talud.
- Las **zonas de sombra** son componentes conexas de muestras `SHADOW` con conectividad de cuatro vecinos.

## Capas de calidad geométrica (geometric-v2)

Las capas de calidad son índices geométricos que se pintan solo en celdas `VISIBLE`. No son SNR, potencia recibida, un
modelo de propagación ni una calidad de radar validada.

- **Incidencia superficial**: en celdas `VISIBLE`, la alineación (0–1) de la normal del terreno con la dirección del
  LOS desde el terreno hacia el radar. La distancia **no** multiplica el índice: el rango máximo configurado solo
  decide qué celdas son elegibles y no cambia el valor de una celda que sigue `VISIBLE`.
- **Proyección del movimiento**: la proyección del LOS sobre la dirección de máxima pendiente del terreno (la tangente
  normalizada pendiente abajo, con la vertical hacia abajo como respaldo en terreno plano). Con un análisis, el valor
  es `|dot|`; con varios, la RMS de arriba. Un cero medido tiene al menos un análisis que aporta; sin aportes no hay
  datos, no un cero. Es una proyección escalar bajo un movimiento supuesto de máxima pendiente, no una reconstrucción
  volumétrica ni una inversión de desplazamiento en 3 ejes.
- **Cobertura útil y distribución de lo visible**: las celdas útiles son las `VISIBLE` cuyo índice seleccionado está
  medido (finito, 0–1) y clasificado como medio o alto. La **Cobertura útil** es esa cantidad sobre el objetivo común
  **Topografía válida completa** (todos los nodos finitos de la grilla, sin importar el alcance del radar). El área del
  objetivo es nominal en planta (`celdas × resolución²`), no un área 3D inclinada. La distribución baja / media / alta
  / sin índice y la proporción media + alta se calculan solo sobre las celdas `VISIBLE`. El **Área útil** es la
  cantidad de celdas útiles × resolución². El resumen se calcula por métrica y queda ligado a la época del terreno y a
  la procedencia del análisis; si el resultado es antiguo, no tiene versión o viene de otro terreno o época, el índice
  se informa como no disponible y se pide recalcular. Nunca se informa un dato faltante como cero.
- **Bandas provisionales y configurables**: por defecto, `media ≥ 0.3` y `alta ≥ 0.7`; se editan en
  **Ajustes → Bandas de calidad**. Al cambiar los umbrales se reclasifican los valores existentes sin recalcular el
  LOS. Los umbrales no válidos (`0 ≤ media mínima < alta mínima ≤ 1`, distintos en precisión Float32) se rechazan con
  un aviso, sin reordenarlos. La clasificación usa Float32 (valores y umbrales se comparan después de redondear a
  Float32, para que los conteos coincidan siempre con los colores que pinta la GPU) con intervalos semiabiertos: baja
  `[0, media)`, media `[media, alta)`, alta `[alta, 1]`. Son rangos de un índice geométrico, no umbrales de detección
  certificados por un equipo.
- **Transparencia y cero medido**: `NODATA`, `OUT_OF_RANGE`, `OUTSIDE_FOV`, `UNKNOWN_RAY` y `SHADOW` no son
  observaciones y no se pintan: se ve el terreno base. Un índice faltante (por ejemplo, una celda `VISIBLE` sin
  gradiente calculable) también queda transparente. Un `0.0` medido es un dato y se pinta en la banda baja. La
  transparencia por sí sola no indica la causa; no significa sombra.
- **Colores**: la incidencia usa un degradado continuo anclado a los cortes de las bandas (baja rojo, media naranjo,
  alta verde); la proyección del movimiento usa un degradado continuo fijo violeta–azul–cian–verde. Ambos se pintan
  solo en celdas observadas. Los marcadores de radar en la vista 3D son íconos simples de núcleo y mástil.
- **Análisis combinados**: con varios análisis seleccionados, la incidencia combinada toma en cada celda `VISIBLE` el
  mayor valor finito individual, y la proyección combinada es la RMS de los análisis que aportan; los valores
  faltantes se excluyen en lugar de contarse como cero.

## Área a monitorear y sugerencia de ubicación

- **Área a monitorear**: herramienta del visor. Haz clic en el terreno para agregar vértices y cierra el polígono con
  un clic en el primer vértice o con doble clic; arrastra los vértices para editarlo y bórralo con **Borrar área**.
  **Resultados → Cobertura del área** y la barra de cifras muestran qué parte del área es visible y qué parte tiene
  cobertura útil.
- **Sugerir ubicación**: un cálculo determinista; con los mismos datos, da la misma respuesta. Genera candidatos en
  bermas, cresta y perímetro; si hay un área definida, también considera terreno abierto fuera de ella y dentro del
  alcance. Evalúa los candidatos con una pasada gruesa de línea de visión, elige radares de forma voraz y comprueba
  cada propuesta con el cálculo completo. Los resultados verificados quedan en **Historial**.
  - Opciones: **Radares** (1–4), **Objetivo** (**Cobertura útil (incidencia)**, **Área visible** o **Cobertura útil
    (proyección del movimiento)**), **Usar el área a monitorear**, **Conservar los radares seleccionados en el
    historial** y **Separación mínima (m)**.
  - Para los objetivos de visibilidad e incidencia, la selección voraz garantiza al menos el 63 % del óptimo
    (`1 − 1/e`); para proyección no existe esa garantía. El presupuesto de tiempo por defecto es de 90 segundos y el
    cálculo se puede detener con **Detener**. El resultado se descarta si cambia el terreno, la política de bandas o
    el área.

## Riesgo de interferencia entre radares

Con entradas del historial en el mismo terreno, la aplicación evalúa cada par de radares relevante y muestra un aviso
**Riesgo de interferencia** por par, con nivel, motivo y distancia 3D entre antenas (metros enteros en la interfaz). Es
una estimación geométrica: la banda de frecuencia, la línea de visión recta entre las dos antenas (trazada con el mismo
recorrido de rayos del LOS), el sector de azimut efectivo y los límites de elevación de cada radar, y la pared del
terreno que ambos ven (las celdas `VISIBLE` comunes a sus resultados individuales de LOS, convertidas a hectáreas).
**No** calcula potencia recibida, probabilidad de interferencia ni error de medición, y ningún umbral de distancia
convierte un par en un nivel.

Niveles, con el rótulo de la interfaz:

| Nivel (rótulo) | Condición |
|---|---|
| **Riesgo alto** | Misma banda, antenas en línea de vista y cada radar apuntando al otro. |
| **Riesgo medio** | Misma banda, antenas en línea de vista y solo uno apuntando al otro. |
| **Riesgo bajo** | Misma banda: se ven sin apuntarse, o hay terreno entre las antenas y al menos una celda visible en común (el motivo dice las hectáreas compartidas). |
| **Sin riesgo identificado** | Bandas distintas, o misma banda con terreno entre las antenas y sin celda visible en común. No garantiza la ausencia de interferencia. |
| **Sin datos** | Falta la banda, el análisis es anterior a esta versión, una antena está fuera del terreno o bajo él, o la línea entre las antenas cruza huecos de la grilla. Dos perfiles con la banda **Otra** también dan **Sin datos** (no se sabe si coinciden); **Otra** frente a **X** o **Ku** es una banda distinta. |

Dos radares en la misma posición horizontal exacta (X/Y, sin importar la cota) no se comparan; se cuentan como
«k en la misma posición, sin comparar» en la línea de alcance.

Alcance de la comparación:

- Con un análisis seleccionado, ese contra cada otra entrada del historial del mismo terreno, seleccionada o no —
  incluidas las posiciones publicadas por **Sugerir ubicación** y las descartadas. La línea de alcance dice «Frente a
  las otras N entradas del historial, seleccionadas o no».
- Con dos o más seleccionados, solo los pares entre los seleccionados («Entre los N radares seleccionados (P pares)»):
  la red que operará junta.
- Los pares se ordenan del peor al mejor: **alto**, **medio**, **bajo**, **Sin datos**, **Sin riesgo identificado**;
  dentro de **alto** y **medio** por distancia creciente, dentro de **bajo** por área compartida decreciente.

Dónde se ve:

- **Resultados** muestra el peor par con la línea de alcance y su motivo; un botón despliega los pares restantes.
- La barra de cifras suma un ítem **Interferencia** con el peor nivel.
- El detalle de cada entrada del historial muestra su peor par contra el resto del historial. Esta línea compara siempre
  contra todo el historial del terreno, aunque haya dos o más análisis seleccionados, mientras que **Resultados**, la
  barra de cifras y el panel de sensibilidad 3D usan entonces solo los seleccionados; la barra puede decir **Sin riesgo
  identificado** mientras el detalle de una entrada nombra un **Riesgo medio** con otra entrada.
- Con dos o más seleccionados, el panel de sensibilidad 3D nombra el peor par bajo **Calcular mapa de sensibilidad**.
- El visor dibuja una línea por par con riesgo: continua para **alto**, con guiones para **medio** y con puntos para
  **bajo**, con una fila **Riesgo de interferencia** en la leyenda mientras haya líneas. La línea respeta la
  profundidad, así que en **Riesgo bajo** el terreno puede taparla por completo.
- El informe para reunión suma un bloque **Riesgo de interferencia** en la página «Cobertura consolidada» (una línea por
  par; lo que no cabe se cuenta en una línea de resumen, nunca se descarta en silencio) y un párrafo de limitación en el
  anexo. El PDF técnico y la pestaña **Plan** no lo llevan.
- El CSV suma las filas de interferencia descritas en [Exportes](#exportes).

Bandas de los perfiles incluidos — tomadas de publicaciones y fichas (una presentación ante la FCC del SSR-FX, SANIRE
2022, JISDM 2019 y la ficha del CHCNAV PS-2000, que no da la frecuencia exacta), no especificaciones validadas:

| Perfil | Banda |
|---|---|
| GroundProbe SSR-FX | X |
| Reutech MSR | X |
| IBIS-ArcSAR360 | Ku |
| CHCNAV PS-2000 | Ku |

Los perfiles personalizados aceptan una **Banda** opcional (**Sin especificar**, **X**, **Ku**, **Otra**). La banda se
congela con cada análisis; los perfiles guardados antes de que existiera este campo no tienen ninguna y, como los
perfiles no se pueden editar, darles una banda significa crearlos de nuevo. La cota escrita a mano debe incluir la
altura de la antena; un clic ubica el radar 2 m sobre la superficie muestreada. Las cifras de cobertura, calidad y
sensibilidad no cambian.

## Plan de radares por períodos del rajo

La pestaña **Plan** de la consola planifica dónde va cada radar a medida que se excava el rajo. Un **período** es una
topografía del mismo rajo, con un nombre (hasta 60 caracteres), una fecha opcional y un terreno; un plan admite hasta 10
períodos y 8 radares (**Equipo n**, una identidad estable entre períodos). Todos los períodos comparten una resolución de
grilla y un marco local de coordenadas; la aplicación no reproyecta los terrenos. Es una ayuda geométrica de ubicación,
no un plan minero: no programa la excavación, no modela bancos ni estabilidad de taludes, y no calcula señal, SNR ni
probabilidad de detección. Las topografías de los períodos futuros son supuestos de quien las prepara.

### La pestaña Plan

La barra lateral tiene dos pestañas, **Análisis** y **Plan**; la pestaña se recuerda y un punto verde en **Plan** marca
un plan abierto. El pie fijo sigue a la pestaña: los exportes del análisis en **Análisis**; **Calcular todos**, **PDF
del plan** y **CSV del plan** en **Plan** (con la alerta del plan y el avance del cálculo). **Guardar plan** y **Abrir
plan** son los íconos de la parte superior de la pestaña. Con un plan abierto, la pestaña tiene cuatro secciones:
**Cobertura por período**, **Períodos**, **Equipos** y **Ajustes del plan** (el **Umbral de minado (m)**, plegada por
omisión).

El gráfico **Cobertura por período** tiene una barra por período con la cobertura útil de la red. Las barras parten
desde cero (la más alta es el período con más cobertura) y cada cifra usa el mismo redondeo que la fila del período.
Un período con terreno sin calcular dice **Sin calcular**; uno sin terreno dice **Sin terreno**. Un clic en una barra
muestra ese período en el visor, con la misma confirmación que la barra de períodos cuando el historial tiene
entradas. Dos saltos unen las pestañas: un período de la barra sobre el visor lleva a **Plan**, y **Sugerir ubicación**
lleva a **Análisis**.

### Plan de ejemplo

**Plan de ejemplo** carga nueve períodos sintéticos, «Actual», «T1», «T2», «T3», «Año 1» a «Año 5», y dos radares sobre
topografías sintéticas con bancos y rampas. «Actual» es el primer día del mes en curso y los demás caen 3, 6, 9, 12, 24,
36, 48 y 60 meses después. «Equipo 1» parte en la cresta sugerida, que se mina en «Año 1»: los períodos anteriores
avisan «Se mina en Año 1» y el radar se reubica en «Año 1». «Equipo 2» sigue operativo en su posición durante todo el
plan. **Nuevo plan** parte vacío.

### Estado de un radar en un período

Cada radar instalado se compara con el terreno de cada período usando el **Umbral de minado (m)** (2 m por defecto, de
0,1 m a 50 m). La comparación es estricta: un cambio igual al umbral sigue siendo **Operativa**. Los otros estados son
**Minada: reubicar** (el terreno está más bajo que la cota de instalación por más del umbral), **Cubierta por relleno:
reubicar** (más alto por más del umbral), **Sin datos: reubicar**, **Fuera del terreno: reubicar**, **Sin instalar** y
**Sin terreno**. Las cifras se muestran solo para los radares operativos. **Cobertura útil** usa la misma métrica de
cobertura útil que **Resultados**; el valor de la red («Red (unión)») aparece en cada fila de período como `red x %`.
Una cifra que no coincide con la configuración vigente dice **Sin calcular**.

### Qué produce

- **Calcular todos** (pie de la pestaña **Plan**) calcula cada período con terreno cuyas cifras faltan o están
  desactualizadas, en un canal propio: no cambia el historial, el terreno activo ni el visor.
- Al hacer clic en un período (o en una barra del gráfico) se ve en el visor. Eso hace de su terreno el terreno activo,
  así que borra el historial, la posición del radar, los radares desplegados y el área dibujada en el visor (la
  aplicación pregunta antes si el historial tiene entradas que no corresponden al período). Luego se calcula y se pinta
  la cobertura de sus radares operativos. **Analizar en el visor** ejecuta el análisis normal de cada radar operativo de
  ese período; cada resultado entra al historial como **R n**.
- **PDF del plan** crea `plan-monitoreo-AAAA-MM-DD-HHMM.pdf`: una portada, la carta Gantt, una línea de tiempo de
  instalaciones y reubicaciones, una página de mapa por período con sus cifras, y un anexo con definiciones y límites.
  Es de uso interno y contiene coordenadas de ubicación.
- **CSV del plan** crea una fila por período y radar, más una fila «Red (unión)» por período.
- **Guardar plan** descarga el plan editable como JSON, con una huella SHA-256 de cada terreno. No guarda las grillas
  de terreno ni los resultados. **Abrir plan** lo lee de vuelta tras una confirmación; los terrenos cargados desde un
  archivo hay que elegirlos otra vez.

### Cómo leer la carta Gantt

La página «Carta Gantt de los equipos» va justo después de la portada. Cada período es una foto del rajo en su fecha; el
eje de tiempo va a escala cuando todos los períodos tienen fecha y con espaciado uniforme si no.

- **Fila.** Una fila por ubicación, no por radar. Lleva el nombre de la cota de instalación («Cota 964 m») y debajo las
  coordenadas. Las mismas coordenadas a otra cota, como ocurre después de minar, son otra fila.
- **Barra.** Dice qué radar ocupa la ubicación y por cuánto tiempo («Equipo 1 · 12 meses»). Una barra que parte donde el
  radar no está operativo se dibuja atenuada.
- **Flecha y motivo.** Una flecha marca cada traslado a otra ubicación con su motivo («Se mina», «Cubierta por relleno»,
  «Sin datos del terreno», «Fuera del terreno» o «Cambio planificado»). Cuando la flecha larga cruzaría el marcador de
  otra fila, o el destino está en otra hoja, es una flecha corta con un texto: «pasa a …».
- **Rayado.** Una ubicación que se dejó porque ya no servía queda rayada desde el traslado, con la foto en que dejó de
  servir («Minada en Año 1»). El plan no vuelve a evaluar esa posición después.
- **«Libre».** Un recuadro discontinuo indica que una ubicación queda vacía hasta que llegue otro radar.
- **Hojas de continuación.** Con más de 9 ubicaciones la carta sigue en otras hojas con el mismo eje y el título «Carta
  Gantt de los equipos (continuación)». Un traslado a otra hoja dice «pasa a …, pág. N» y la llegada dice «Viene de la
  pág. N». Lo que no cabe se cuenta bajo la leyenda, que también lista todos los radares.

### Límites del plan

- Las cifras se calculan un período a la vez; un plan con muchos radares y un barrido completo de 360° puede tardar
  mucho (**Cancelar** lo detiene).
- Cada período tiene a lo más un área a monitorear. No incluye tiempo de escaneo por período, costos, accesos ni energía.
- La sugerencia mira solo los períodos que ya están en el plan; no optimiza posiciones entre períodos.
- El plan no se guarda solo en el navegador; usa **Guardar plan**.

## Exportes

El informe para reunión incluye el tiempo por radar y de la red; indica si el arco corresponde al área a monitorear o a todo lo visible, según el alcance efectivo del cálculo. Las filas de metadatos del CSV incluyen tiempo congelado, origen, barrido de fábrica, arco de pared, segundos y alcance, además del tiempo de red con varios radares. Un análisis sin tiempo congelado no agrega filas de escaneo. El PDF técnico no cambia.

Con dos o más radares seleccionados, el CSV suma un bloque de interferencia después de las filas de escaneo y antes de
la línea de porcentaje de visibilidad: un comentario `# Riesgo de interferencia` (una estimación sin potencia ni
probabilidad), la cantidad de pares evaluados, los pares omitidos por misma posición, el peor nivel y una fila por par
con las columnas `n`, `radar A`, `radar B`, `nivel`, `distancia m`, `banda A`, `banda B`, `línea de vista`,
`A apunta a B`, `B apunta a A`, `pared compartida ha` y `motivo` (la distancia con un decimal, en metros enteros en la
interfaz; las hectáreas con cuatro decimales, o con seis cuando un área positiva se imprimiría como `0.0000`, como con
una sola celda de 0,5 m: `0.000025`). El informe para reunión suma el bloque de interferencia en su página «Cobertura
consolidada». Con un solo radar, o sin un contexto de interferencia verificado, los dos exportes conservan sus bytes
de antes.

Los exportes están al pie de la pestaña **Análisis** (la pestaña **Plan** tiene su propio pie, descrito arriba) y usan
el análisis activo compatible.

- **Informe para reunión**: un PDF con portada 3D, una tabla de radares con coordenadas, un mapa por radar y un mapa
  consolidado que distingue las zonas vistas por un solo radar de las vistas por dos o más. Con dos o más radares
  agrega un mapa de calidad consolidada (bandas roja, amarilla y verde en incidencia, con los colores de los mapas por
  radar): cada zona toma la mejor incidencia entre los radares que la ven, o la media cuadrática de sus proyecciones,
  igual que la combinación de la app, así que su área útil es la de la unión. El **Título del informe**,
  opcional, aparece en la portada. Sus cifras coinciden con las de la interfaz.
- **PDF técnico** (`informe-tecnico-AAAA-MM-DD-HHMM.pdf`) y **CSV** (`datos-cobertura-AAAA-MM-DD-HHMM.csv`): llevan
  la misma política de clasificación y procedencia que el resumen en pantalla: umbrales marcados como provisionales
  (sin precisión certificada), la precisión de clasificación Float32, la métrica y el modelo de calidad
  `geometric-v2`. El nombre de archivo lleva la fecha y la hora locales de la exportación.
  - Ninguno de los dos imprime el id del terreno, los ids de los análisis ni los ids internos de los radares. El PDF
    está en español: indica el tamaño de la malla del terreno («Terreno: malla N × M celdas»; la
    resolución sale una sola vez, en la fila «Resolución» de «Resumen») y, por radar, el nombre del perfil tal como lo
    muestra la interfaz, la posición y los ajustes. Sus tablas son «Concepto» / «Valor» («Cobertura útil y calidad», en
    resultados geometric-v2), «Indicador» / «Valor» («Resumen») y «Zona» / «Celdas». Todo texto variable pasa por
    `winAnsiText` (`report/winAnsi.ts`): un carácter fuera de WinAnsi sale con su equivalente ASCII («≥» → «>=») o
    como «?»; el «Informe para reunión» y el PDF del plan siguen la misma regla. El CSV conserva el resto de sus
    líneas `#` (incluidas la época del terreno, la generación del análisis y `# Radar n Model`, que lleva el id del
    perfil del radar, del catálogo o personalizado), así como las cabeceras de columnas y los valores por celda, que
    no cambian.
  - En resultados geometric-v2, las columnas por celda del CSV son `row,col,state,incidence,projection,shadowed` (los
    resultados antiguos mantienen `row,col,state,quality,shadowed`). `incidence` y `projection` se escriben solo para
    celdas `VISIBLE` con índice medido, como tokens Float32 de ida y vuelta (el decimal más corto que vuelve al mismo
    Float32; un cero medido se escribe `0`, y el campo queda vacío en celdas no visibles o sin índice), en lugar de un
    redondeo a 4 decimales que podría cruzar un umbral.
  - El informe de calidad se agrega solo desde un contexto capturado al hacer clic en exportar que siga coincidiendo
    con la instantánea y el resultado exportados; cada cifra se vuelve a derivar del resultado exportado, y un contexto
    que no coincide se rechaza. Los resultados antiguos o sin versión se exportan sin informe de calidad, en lugar de
    inventarlo.
- **PNG** (`vista-terreno-AAAA-MM-DD-HHMM.png`): una captura de la vista 3D actual.

## Perfiles de radar incluidos

La aplicación trae **perfiles locales de software** fijos. Los nombres de modelo son etiquetas; los valores son
valores por defecto de la aplicación, **no especificaciones del fabricante ni límites de operación validados**.
Modifícalos en **Parámetros** para ajustarlos a un escenario verificado por separado.

| Perfil local | Rango por defecto | Intervalo de elevación | Sector de azimut por defecto |
|---|---:|---:|---:|
| GroundProbe SSR-FX | 50–2500 m | −60° a +60° | −75° a +75° (150° en total) |
| IBIS-ArcSAR360 | 50–2500 m | −60° a +60° | 360° |
| Reutech MSR | 50–2500 m | −60° a +60° | −75° a +75° (150° en total) |

La herramienta no descarga ni valida especificaciones del fabricante. Un rango máximo configurado es solo un corte
geométrico, no una afirmación de que un equipo detecte un objetivo a esa distancia.

## Entrada y grillado del terreno

| Formato | Extensión | Lectura |
|---|---|---|
| DXF | `.dxf` | Lee vértices de puntos, líneas, caras 3D, polilíneas y polilíneas livianas |
| STL | `.stl` | Lee facetas triangulares ASCII y binarias |

- El **STL** se convierte en grilla rasterizando sus triángulos. Cada nodo toma la cota z del triángulo que lo
  contiene, por interpolación baricéntrica en planta. Donde se superponen varios triángulos, gana la z más alta. Un
  nodo que ningún triángulo cubre queda sin dato (no se extrapola fuera de la huella), y los triángulos verticales o
  degenerados en planta se omiten. Se usan todas las facetas, sin muestreo. Si ningún nodo queda cubierto, la
  importación falla con un error.
- Los puntos del **DXF** se convierten en grilla por ponderación inversa a la distancia local (IDW dentro de 3 × la
  resolución, con el punto más cercano de las 3 × 3 celdas vecinas como respaldo, y sin dato si no hay puntos cerca).
- Luego el LOS revisa los triángulos de la grilla resultante; no es una prueba de rayos contra las facetas originales
  del STL.
- **Aviso de huecos.** Los nodos sin dato dentro del contorno del terreno (los que no se alcanzan desde el borde de la
  grilla pasando solo por nodos sin dato) se cuentan en la interfaz; si hay al menos uno, la sección **Terreno**
  muestra «Terreno con huecos: N nodos sin dato dentro del contorno». Esos nodos se ven oscuros y quedan fuera del
  análisis. Los nodos sin dato fuera del contorno (borde irregular) son normales y no avisan.
- La resolución se elige con **Resolución de importación**, entre 0,5 y 5 m.
- Los nodos se ubican desde el mínimo de X e Y, separados por la resolución. Si el largo dividido por la resolución es
  entero dentro de la tolerancia de punto flotante, se incluye el extremo; si no, la grilla termina en
  `min + floor(largo / resolución) × resolución`, sin un intervalo parcial. Los metadatos `max_x` / `max_y` indican el
  último nodo muestreado (por ejemplo, un largo de 200 m a 3 m de resolución termina en 198 m). Así, un largo de 200 m
  da 101 nodos a 2 m, 401 a 0,5 m y 67 a 3 m. Cada eje necesita al menos dos nodos; los largos menores que una
  resolución se rechazan. Los límites de tamaño de la grilla (ver [Límites](#límites)) se verifican antes de reservar
  la grilla.
- Elevación en DXF: `POINT` usa su posición leída; en `LWPOLYLINE`, una Z finita del vértice tiene prioridad y, si
  falta, se usa la elevación finita de la entidad. Las coordenadas requeridas que faltan o no son finitas se rechazan,
  no se convierten en cero.
- Las zonas de la grilla sin datos o no válidas dan `UNKNOWN_RAY` o `NODATA`, nunca terreno visible.

### Terreno de ejemplo

**Terreno sintético** carga un rajo sintético de unos 1,4 × 1,1 km (680 × 536 nodos a 2 m) con bancos, bermas,
rampa, fases, botadero y unos 301 m de relieve. Se generó desde cero con una semilla fija y no contiene datos de ningún
levantamiento real. Su grilla se hizo con el importador anterior (IDW, facetas muestreadas); importar hoy su STL da una
grilla equivalente (diferencia media 0,2 m) pero no idéntica. Se carga a 2 m o se reconstruye a la resolución de
importación elegida, si es mayor. La procedencia y el script de construcción (no se vuelve a correr para reemplazar el ejemplo) están en
[`frontend/public/samples/README.md`](../frontend/public/samples/README.md).

## Arquitectura

```text
Navegador (sitio estático, sin backend de análisis)
├── Visor React + Three.js y barra lateral compacta
├── Worker de terreno       DXF (IDW) / STL (rasterización de triángulos) → grilla regular de elevación
├── Worker de LOS           recorrido de rayos sobre triángulos de la grilla + índices de calidad
├── Worker de sensibilidad  proyección del movimiento desde los análisis visibles seleccionados
├── Worker del optimizador  «Sugerir ubicación»: candidatos, LOS grueso, selección voraz
└── Estado local y exportes PDF / CSV / PNG en el cliente
```

- Los cálculos de LOS, sensibilidad y optimización usan el núcleo en Rust (`rust/radar-core`) compilado a
  WebAssembly (`rust/radar-wasm`). Sigue disponible una implementación en TypeScript de LOS y sensibilidad, que se
  elige con el parámetro de URL `?engine=ts`.
- Los Workers arrancan desde un `blob:` para heredar la política de seguridad de contenido (CSP) de la página. La
  compilación de producción fija `default-src 'self'` y `connect-src 'self'`: la aplicación no puede conectarse a
  orígenes externos, y el terreno y los resultados quedan en el equipo del usuario.

## Límites

- Tamaño de grilla: como máximo **16 384 nodos por eje** y **1 000 000 de celdas en total**; se aplican ambos.
- Cada cálculo de LOS tiene un plazo de **120 segundos** (más un vigilante de 125 segundos en el Worker); un análisis
  puede rechazarse por tiempo aunque la grilla esté bajo el límite de tamaño.
- La resolución de la grilla, el grillado IDW del DXF y el remuestreo del ejemplo incluido afectan la superficie y la
  clasificación LOS. Un STL de contorno irregular deja nodos sin dato fuera de su huella.
- El LOS es un rayo geométrico recto sobre la grilla muestreada. No modela propagación RF, atenuación, SNR,
  probabilidad de detección, resolución del radar ni desempeño en terreno.
- Las coordenadas usan el marco propio del terreno; la aplicación no guarda datum ni zona.
- La memoria del navegador y los límites de WebGL dependen del equipo. No se declara ningún benchmark de rendimiento.
- Las entidades DXF sin elevación o con elevación cero pueden generar una superficie plana o inadecuada.
