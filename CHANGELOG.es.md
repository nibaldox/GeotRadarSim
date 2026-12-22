# Registro de cambios

[Read in English](CHANGELOG.md) · [README](README.es.md)

Aquí se anotan los cambios relevantes de GeotRadarSim. El formato sigue
[Keep a Changelog 1.1.0](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa
[Versionado Semántico](https://semver.org/lang/es/).

## [Sin publicar]

Ya está en la aplicación web ([nibaldox.github.io/GeotRadarSim](https://nibaldox.github.io/GeotRadarSim/)); aún no tiene
etiqueta de versión.

### Agregado

- **Perfiles de radar personalizados.** La sección **Radar** tiene un botón «Radar personalizado» para crear un perfil con
  su rango, sus límites de elevación, su cobertura (360° o sector con su apertura) y su tiempo de escaneo. Los perfiles se
  guardan en tu navegador, hasta 20, y aparecen en «Personalizados»; «Eliminar perfil» quita uno.
- **Tiempo de escaneo de la pared por perfil.** Cada perfil trae un tiempo de escaneo que puedes ajustar en un análisis. La
  aplicación estima cuánto tarda en escanear la pared a partir del arco de azimut visible; con varios radares que escanean
  a la vez, el más lento fija el tiempo de la red. Se ve en la barra de cifras sobre el visor, en el historial, en
  **Resultados**, en el informe para reunión y en el CSV.
- **Riesgo de interferencia entre radares.** Con análisis del mismo terreno, la aplicación compara pares de radares y
  muestra un aviso «Riesgo de interferencia» por par, con nivel, motivo y distancia entre antenas. Es una estimación
  geométrica — banda de frecuencia, línea de visión entre antenas, sector de azimut y la pared del terreno que ambos
  ven — no un cálculo de potencia ni de probabilidad:
  - **Riesgo alto**: misma banda, las antenas se ven y cada radar apunta al otro; **Riesgo medio**: solo uno apunta;
    **Riesgo bajo**: se ven sin apuntarse, o hay terreno entre las antenas y ambos ven parte de la misma pared;
    **Sin riesgo identificado** (bandas distintas, o vista bloqueada sin pared en común) no garantiza la ausencia de
    interferencia; **Sin datos** informa una banda faltante, un análisis anterior a esta versión, una antena fuera o bajo
    el terreno, o una línea que cruza huecos.
  - Con un análisis seleccionado, se compara contra cada otra entrada del historial del mismo terreno, seleccionada o no
    (incluidas las posiciones publicadas por «Sugerir ubicación»); con dos o más seleccionados, solo los pares entre los
    seleccionados.
  - Aparece en **Resultados**, la barra de cifras, el detalle del historial, el panel de sensibilidad 3D y el visor (una
    línea por par, con una fila en la leyenda mientras haya líneas), y en el informe para reunión y el CSV. El PDF
    técnico y la pestaña **Plan** no lo llevan.
  - Los cuatro perfiles incluidos llevan una banda (X o Ku) tomada de publicaciones y fichas, no especificaciones
    validadas; los perfiles personalizados aceptan una «Banda» opcional, y los guardados antes de que existiera este
    campo quedan sin ella.
  - El CSV suma las filas de interferencia solo con dos o más radares; las cifras de cobertura, calidad y sensibilidad no
    cambian.
- **Identidad estable de cada análisis.** Un análisis conserva su nombre y su color (por ejemplo **R 3**) en el historial,
  el visor, **Resultados**, el informe y el CSV.
- **Plan de radares por períodos del rajo.** En la pestaña **Plan** puedes comparar hasta 10 topografías del mismo rajo:
  - para cada radar y período, el plan dice si la posición sigue siendo útil y marca las posiciones que se minan, quedan
    cubiertas por relleno o sin datos;
  - un plan de ejemplo («Plan de ejemplo») de 9 períodos, de «Actual» a «Año 5», sobre topografías sintéticas con bancos y
    rampas;
  - la cobertura útil de la red en cada período, y la cobertura del período pintada en el visor cuando lo miras;
  - **Analizar en el visor** corre el análisis normal de los radares del período que estás viendo;
  - el PDF «Plan de monitoreo» con una carta Gantt por ubicación, un CSV del plan y un plan JSON editable que puedes
    guardar.
- **Gráfico de cobertura por período.** La pestaña **Plan** incluye **Cobertura por período**: una barra por período con
  la cobertura útil de la red. Un clic en una barra muestra ese período en el visor.
- **Un cuarto perfil de radar incluido.** Como los demás, sus valores son editables y no son especificaciones validadas.
- **Aviso «Terreno con huecos».** Si el terreno tiene nodos sin dato dentro de su contorno, la sección **Terreno** dice
  cuántos son (y qué porcentaje). Se ven oscuros en el visor y quedan fuera del análisis. Los nodos sin dato fuera del
  contorno (el borde de un contorno irregular) son normales y no activan el aviso.
- **Plan: el primer terreno elige su resolución.** Si el primer terreno no cabe a la «Resolución de importación» elegida, el
  plan lo importa a la resolución más fina que cabe y te avisa. Todos los períodos usan esa resolución.

### Cambiado

- **El plan tiene su propia pestaña.** El plan pasó de una sección plegable al final de la consola a una pestaña
  **Plan**, junto a **Análisis**. El pie cambia según la pestaña, así que **Calcular todos**, **PDF del plan** y **CSV
  del plan** siempre quedan a la vista. El foco del teclado ya no queda oculto bajo las barras fijas, Escape ya no
  cancela una confirmación que no se ve, y mejoró el contraste de la pestaña inactiva y de las alertas del plan.
- **La cifra del período se guarda al verlo.** En la pestaña **Plan**, ver un período calcula su cobertura útil y guarda
  la cifra. Ver o seleccionar un período mientras corre «Calcular todos» ya no cancela la corrida, y el pie nombra el
  período que se está calculando.
- **PDF técnico en español, sin códigos internos, y exportes con fecha en el nombre.** El «PDF técnico» ya no imprime
  los ids del terreno, del análisis ni del radar, ni la época o la generación, y muestra el modelo de cada radar con el
  nombre del perfil que ves en la aplicación. Los tres exportes del pie de **Análisis** se nombran con la fecha y la hora
  local: `informe-tecnico-…`, `datos-cobertura-…` y `vista-terreno-…`. El CSV ya no lleva las líneas con ids; sus
  columnas son las mismas. Tus cifras no cambian.
- **Archivos de terreno de hasta 400 MB** (antes, 256 MB).
- **Nuevo importador de STL.** Un STL ahora se convierte en grilla rasterizando sus triángulos: se usan todas las facetas
  (antes, los archivos con más de 500 000 facetas se muestreaban) y no se extrapola ninguna cota fuera de la huella del
  archivo. El diálogo de carga muestra **Triángulos** para un STL. El terreno de ejemplo incluido no cambia.
- **Importación de STL más rápida.** En mediciones del proyecto con archivos sintéticos de 400 MB en un computador de
  escritorio, un STL de texto (ASCII) se importa en unos 3 s en vez de unos 10 s, y uno binario en unos 0,3 s en vez de
  1,3 s.
- **Tus cifras pueden cambiar** al repetir un análisis con un STL propio: la cobertura y el área útil suben donde el
  importador anterior dejaba huecos, y el borde exterior del terreno queda más irregular, porque ahora sigue la huella de
  los triángulos.

### Corregido

- Manchas oscuras (nodos sin cota) en STL de software minero con triángulos grandes. Además restaban cobertura y área útil;
  nunca daban un «visible» falso.
- En un plan, un período podía rechazar un STL válido con «el archivo no es un STL o DXF válido» cuando el terreno no cabía
  a la resolución de importación. Ahora el mensaje dice cuántas celdas necesita el terreno y cuál es el máximo.
- El foco del teclado ya no cae a la página al confirmar «Descartar huella», «Analizar», «Abrir» o «Continuar» (en
  «Sugerir ubicación»), ni al ocultar o mostrar la consola. El botón «Mostrar panel» ahora tiene anillo de foco.
- En el detalle de un equipo del plan, «Cambio desde la instalación» ahora se lee en «pp» (puntos porcentuales), como en
  el PDF del plan, y no en «pts».
- Los nombres con caracteres no latinos (por ejemplo chino o emoji) ya no salen como basura en el PDF técnico ni en el
  informe para reunión. Los caracteres que la tipografía del PDF no puede dibujar salen como «?».
- Los textos largos quedan dentro del margen del informe para reunión: el nombre largo de un perfil o el título del
  informe baja de tamaño y, si aun así no cabe, termina en «…».
- Las tablas del PDF técnico ya no dejan su título solo al pie de una página: «Zonas de sombra» y «Resumen» pasan a la
  página siguiente junto con su cabecera y sus primeras filas.

### Seguridad

- Se actualizó una dependencia indirecta (`cross-spawn`, aviso GHSA-ghv9-86vm-4v8m). Solo cambió el archivo de bloqueo de
  dependencias; la compilación de producción queda idéntica byte a byte.

## [0.2.1] - 2026-11-23

### Agregado

- **Página «Calidad consolidada» en el informe para reunión.** Con 2 o más radares seleccionados, el PDF «Informe para
  reunión» suma una página justo después de «Cobertura consolidada», con la calidad combinada de los radares
  seleccionados y los mismos colores de banda del visor. Cada zona toma la mejor calidad entre los radares que la ven (con
  la métrica de proyección, la combinación propia de la aplicación, media cuadrática). Al lado del mapa: cobertura útil y
  área útil del conjunto, cobertura del área a monitorear si hay una dibujada, y cómo se reparten las celdas visibles entre
  calidad baja, media y alta. Las cifras coinciden con «Cobertura consolidada» y con la aplicación. Con un solo radar el
  informe mantiene sus páginas de antes.
- Un recorrido en video de un minuto por la aplicación, en el README y en la versión (80 s, rótulos en español o inglés).

## [0.2.0] - 2026-11-23

Primera versión con etiqueta; el desarrollo anterior no tenía versiones. GeotRadarSim es una ayuda geométrica de línea de visión para ubicar radares de monitoreo de taludes; no
calcula señal, SNR ni probabilidad de detección.

### Agregado

- **Área a monitorear.** Dibujas y editas un polígono sobre el terreno; los resultados muestran qué parte es visible y
  qué parte tiene cobertura útil.
- **«Sugerir ubicación».** Un cálculo determinista: candidatos en bermas, cresta y perímetro (y terreno abierto dentro del
  alcance cuando hay un área definida), una pasada gruesa de línea de visión, una selección voraz y la comprobación de cada
  propuesta con el cálculo completo. Para visibilidad e incidencia la selección garantiza al menos el 63 % del óptimo; para
  proyección no hay esa garantía. El cálculo tiene un presupuesto de 90 segundos y se puede detener. Los resultados
  verificados quedan en el historial; el resultado se descarta si cambia el terreno, la política o el área.
- **«Informe para reunión».** Un PDF con portada 3D, tabla de radares con coordenadas, un mapa por radar y un mapa
  consolidado que distingue las zonas visibles solo por un radar de las visibles por dos o más. Sus cifras coinciden con
  las de la interfaz.
- **Interfaz compacta.** Secciones plegables en la barra lateral con un resumen en cada cabecera, barra de cifras sobre el
  visor, una línea de historial por radar, leyenda compacta con un control de información, barra lateral redimensionable y
  botón de tema con un ícono. La interfaz está en español.
- **«Terreno sintético».** Un rajo sintético de unos 1,4 × 1,1 km, con bancos, bermas, rampa, fases, botadero y 301 m de
  relieve, para probar la aplicación sin una topografía propia. Se generó desde cero con una semilla fija y no proviene de
  ningún levantamiento real.

### Corregido

- La vista en planta muestra el Norte arriba y el Este a la derecha; antes quedaba girada 180°. Además, las vistas
  predefinidas cancelan el giro residual de la cámara.
- El panel del radar muestra el sector de azimut de fábrica en lugar de 120° fijos. La línea de visión siempre usó el
  sector de fábrica.

### Seguridad

- La política de seguridad de contenido no permite orígenes externos para las conexiones (`connect-src 'self'`). El
  terreno y los resultados quedan en tu equipo.

[Sin publicar]: https://github.com/nibaldox/GeotRadarSim/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/nibaldox/GeotRadarSim/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/nibaldox/GeotRadarSim/releases/tag/v0.2.0
