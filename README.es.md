<p align="center">
  <img src="./docs/readme/hero.es.svg" width="100%" alt="GeotRadarSim: ayuda geométrica de línea de visión para ubicar radares de monitoreo de taludes. Un radar en la cresta del rajo lanza rayos a la pared opuesta; las caras de banco quedan con incidencia alta, las bermas baja o media, y el fondo detrás de una loma queda en sombra.">
</p>

<p align="center">
  <a href="https://nibaldox.github.io/GeotRadarSim/"><b>Abrir la aplicación</b></a> ·
  <a href="README.md">Read in English</a> ·
  <a href="docs/tecnico.md">Referencia técnica</a> ·
  <a href="CHANGELOG.es.md">Registro de cambios</a>
</p>

GeotRadarSim ayuda a geotécnicos e ingenieros de monitoreo a decidir dónde ubicar un radar de monitoreo de taludes.
Cargas la topografía del rajo, ubicas un radar y ves qué taludes ve en línea recta, cuáles quedan en sombra y qué tan
bien orientado está cada talud visible respecto del radar.

> [!IMPORTANT]
> Es una ayuda geométrica, no un simulador de radar. **No** calcula señal, SNR ni probabilidad de detección. La
> decisión de ubicación requiere además datos del fabricante y validación en terreno.

## Cómo se ve

https://github.com/user-attachments/assets/62386926-9e7e-4529-bf8e-1f565ffe0fa1

<p align="center"><sub>Recorrido de 80 segundos, sin voz. Los cálculos acelerados están rotulados en pantalla.</sub></p>

<p align="center">
  <img src="./docs/readme/v020-los-incidence.png" width="100%" alt="GeotRadarSim v0.2.0 con el rajo sintético de ejemplo en 3D. Después de un análisis de línea de visión, el rajo aparece pintado por incidencia superficial: rojo baja, naranjo media, verde alta y sin color donde el radar no ve. La barra de cifras muestra cobertura útil, visibilidad y área útil; la barra lateral compacta muestra el historial y los resultados.">
</p>

<p align="center">
  <img src="./docs/readme/v020-area-suggest.png" width="49%" alt="Un área a monitorear dibujada en una pared del rajo de ejemplo y el resultado de «Sugerir ubicación»: una posición de radar sugerida, con la cobertura del área en la barra lateral y en la barra de cifras.">
  <img src="./docs/readme/v020-report-consolidated.png" width="49%" alt="Página del mapa consolidado del PDF «Informe para reunión» para dos radares sobre el rajo de ejemplo, que distingue las zonas vistas por un radar de las vistas por dos o más.">
</p>

<p align="center"><sub>Todas las imágenes usan el rajo sintético incluido («Terreno sintético»), no una mina real.</sub></p>

## Qué hace

- **Línea de visión por celda.** Cada celda del terreno se clasifica como visible, en sombra, fuera de rango, fuera
  del campo de visión o sin datos, según la posición y los límites del radar que configures.
- **Capas de calidad.** Las celdas visibles se pintan por incidencia superficial o por la proyección de un movimiento
  supuesto de máxima pendiente, con bandas de calidad ajustables.
- **Tu propia topografía.** Cargas un archivo DXF o STL de hasta 400 MB, que se lee solo en tu navegador. Un STL se
  convierte en grilla con todos sus triángulos, y la sección **Terreno** avisa «Terreno con huecos» si quedan nodos sin
  dato dentro del contorno. El diálogo sugiere una resolución que cabe en el límite de 1 000 000 de celdas.
- **Perfiles de radar personalizados.** «Radar personalizado» guarda en el navegador tu propio rango, tus límites de
  elevación, tu cobertura y tu tiempo de escaneo como un perfil, junto a los incluidos.
- **Tiempo de escaneo de la pared.** Se estima a partir del arco visible y del tiempo configurable; en una red en
  paralelo cuenta el radar más lento.
- **Área a monitorear.** Dibujas un polígono sobre el terreno y ves qué parte es visible y qué parte tiene cobertura
  útil.
- **Sugerencia de ubicación.** «Sugerir ubicación» propone de 1 a 4 posiciones de radar y comprueba cada una con el
  cálculo completo de línea de visión.
- **Varios radares.** Combinas análisis del historial para ver la cobertura conjunta.
- **Plan de radares por períodos.** Compara hasta diez topografías del rajo y muestra, para cada radar y período, si su
  posición sigue siendo útil: marca las posiciones que se minan, quedan cubiertas por relleno o sin datos, y sugiere
  reubicaciones. Suma la cobertura útil de la red por período y genera un PDF «Plan de monitoreo» con una carta Gantt por
  ubicación, un CSV y un plan JSON editable.
  [Cómo funciona](#planifica-los-radares-por-períodos-del-rajo).
- **Identidad estable del análisis.** Un análisis conserva su nombre y su color (**R 3**) en el historial, el visor,
  **Resultados**, el informe y el CSV.
- **Informe y exportes.** «Informe para reunión» genera un PDF con portada 3D, tabla de radares y mapas; también hay
  PDF técnico, CSV y PNG.

## Pruébalo en 1 minuto

1. Abre [la aplicación](https://nibaldox.github.io/GeotRadarSim/) y presiona **Terreno sintético** para cargar el
   rajo de ejemplo.
2. En **Radar**, elige un modelo. Activa la herramienta **Agregar radar** del visor y haz clic en una cresta.
3. Lee la cobertura: los colores del terreno, la barra de cifras sobre el visor y **Resultados**.
4. Activa la herramienta **Área a monitorear**, haz clic alrededor de una pared y cierra el área con doble clic.
5. Abre **Sugerir ubicación** y presiona **Calcular sugerencia**.
6. Presiona **Informe para reunión**, al pie de la pestaña **Análisis** de la barra lateral, para descargar el PDF.

Para usar tu propia topografía, carga un archivo DXF o STL con **Cargar STL / DXF**. El tope es de 400 MB, el diálogo
sugiere una resolución que cabe y un STL binario se lee más rápido que uno ASCII.

### Arma una red sobre el terreno activo

1. En **Análisis → Red de radares**, desmarca **Calcular al ubicar** para preparar las posiciones sin ejecutar un
   análisis individual cada vez.
2. Elige un modelo y sus parámetros en **Radar**. Ubícalo con **Agregar radar** en el visor o escribe sus coordenadas
   en **Radar** y presiona **Aplicar**. Presiona **Agregar a la red** para guardar esa configuración y repite para cada
   posición.
3. Presiona **Calcular red**. El panel muestra las cifras individuales y la **Red (unión)**, que cuenta cada celda
   una sola vez. **Visibilidad (candidatos)** mide la línea de visión entre las celdas candidatas.
   **Cobertura útil (incidencia)** mide las celdas visibles en bandas media o alta sobre toda la topografía válida.

Usa **Quitar** o **Vaciar red** para editar la lista. Si cambia la red, presiona **Calcular red** para actualizar las cifras.
**Cancelar cálculo de red** detiene el cálculo en curso y conserva las posiciones agregadas.

### Rendimiento del cálculo LOS

En **Análisis → Ajustes → Rendimiento LOS** puedes ajustar el paralelismo del cálculo de línea de visión en WebAssembly.
El navegador guarda la preferencia para los análisis y los cálculos del plan. Cuando el cálculo en el visor puede
repartirse entre varios workers por radar, un lote procesa los radares en orden. En las demás cargas del visor se
pueden analizar varios radares a la vez, con un worker por radar.

El plan puede repartir el cálculo de un radar al presionar **Calcular**, seleccionar o ver un período, usar
**Calcular todos** o cargar el **Plan de ejemplo**. El plan procesa un período y un radar a la vez. Las exportaciones
PDF y CSV usan **Calcular todos** para completar las cifras pendientes.

- **Automático** (predeterminado) ajusta el número de hilos al equipo y al tamaño del cálculo.
- **Ahorro de recursos** usa hasta 2 hilos de cálculo para reducir el uso de CPU y memoria.
- **Máximo rendimiento** prioriza la velocidad y puede usar hasta 12 hilos si el equipo y la carga lo permiten.

## Planifica los radares por períodos del rajo

El plan compara hasta diez topografías del mismo rajo (períodos) y muestra cuándo una posición de radar deja de servir.
Es una ayuda de ubicación, no un plan minero: no programa la excavación ni calcula señal.

1. Abre la aplicación, abre la pestaña **Plan** de la barra lateral (junto a **Análisis**) y presiona **Plan de
   ejemplo**. Carga nueve períodos sintéticos, desde «Actual» (el primer día del mes en curso) hasta «Año 5» (cinco años
   después), y dos radares, «Equipo 1» y «Equipo 2».
2. Presiona **Calcular todos**, en el pie de la pestaña. Cada fila de período muestra sus radares operativos y la
   cobertura útil de la red (`red x %`), y el gráfico **Cobertura por período** dibuja una barra por período con esa
   cobertura.
3. Haz clic en un período, en una barra del gráfico o en un botón de la barra al pie del visor, para verlo: el visor
   pinta la cobertura de sus radares operativos. En los períodos anteriores, el detalle de «Equipo 1» avisa «Se mina en
   Año 1».
4. En el detalle del período que estás viendo, presiona **Analizar en el visor**. Cada radar operativo entra al
   historial como **R n**.
5. Presiona **PDF del plan** para descargar el «Plan de monitoreo». Al lado, en el pie, está **CSV del plan**;
   **Guardar plan** (un JSON editable) y **Abrir plan** son los íconos de la parte superior de la pestaña.

<p align="center">
  <img src="./docs/readme/plan-periods.png" width="100%" alt="La pestaña «Plan» de la consola con el plan de ejemplo calculado (9 de 9): el gráfico «Cobertura por período» con una barra por período desde «Actual» hasta «Año 5», cada una con la cobertura útil de la red y «Año 1» resaltado; la lista «Períodos» con sus nueve filas, «Equipos» y «Ajustes del plan» plegados, y el pie con «Calcular todos», «PDF del plan» y «CSV del plan». El visor 3D muestra el rajo sintético en «Año 1» pintado por incidencia con dos marcadores de radar (esferas de color con poste, no los pines del plan), la barra de cifras arriba y la barra de períodos al borde inferior.">
</p>

<p align="center">
  <img src="./docs/readme/plan-gantt.png" width="100%" alt="Página «Carta Gantt de los equipos» del PDF «Plan de monitoreo» del plan de ejemplo, con tres filas nombradas por su cota. En «Cota 964 m», «Equipo 1 · 12 meses» y un tramo rayado «Minada en Año 1»; una flecha rotulada «Se mina» lleva a «Cota 989 m», donde sigue «Equipo 1 · 48 meses». En «Cota 954 m», «Equipo 2 · 60 meses».">
</p>

<p align="center"><sub>Las dos imágenes usan el rajo sintético incluido. La página del PDF es la «Carta Gantt de los equipos».</sub></p>

Cómo leer la carta Gantt:

- **Una fila por ubicación, no por radar.** Cada fila lleva su cota («Cota 964 m») y debajo sus coordenadas, así un radar
  que se traslada no se lee como uno que se queda. Cada período es una foto del rajo en su fecha.
- **La barra dice qué radar y por cuánto tiempo** («Equipo 1 · 12 meses»). Una **flecha** marca cada traslado a otra
  ubicación y dice su motivo («Se mina»).
- **El tramo rayado** marca una ubicación que se dejó porque ya no servía, con la foto en que dejó de servir
  («Minada en Año 1»). **«Libre»** indica que una ubicación queda vacía hasta que llegue otro radar.
- Si la carta no cabe en una hoja, sigue en hojas de continuación con el mismo eje; un traslado a otra hoja dice
  «pasa a …, pág. N» y la llegada «Viene de la pág. N».

El primer terreno fija la resolución del plan. Si no cabe a la **Resolución de importación**, el plan usa la más fina
que cabe y lo avisa. Los demás períodos deben caber a esa resolución.

Más detalle en la [referencia técnica](docs/tecnico.md#plan-de-radares-por-períodos-del-rajo).

## Cómo funciona

```text
Archivo DXF / STL, o el rajo de ejemplo
  ↓  Worker de terreno: grilla regular de elevación (STL: rasterización de triángulos; DXF: IDW)
  ↓  Worker de LOS, Rust → WebAssembly: un rayo recto por celda
  ↓  capas de calidad: incidencia superficial, proyección del movimiento
  ↓  cifras, cobertura del área, sugerencia de ubicación
  →  informe para reunión, PDF técnico, CSV, PNG
```

La línea de visión es un rayo recto sobre los triángulos de la grilla del terreno. Los estados de celda, las fórmulas
de las métricas, las bandas de calidad, las columnas del CSV y los límites de la grilla están en la
[referencia técnica](docs/tecnico.md).

## Qué no es

- No es un modelo RF: no considera propagación, atenuación, SNR, probabilidad de detección ni resolución del radar.
- Los perfiles de radar incluidos son valores por defecto editables, no especificaciones del fabricante.
- Los resultados dependen de la topografía de entrada y de la resolución de la grilla.
- Las coordenadas usan el marco propio del terreno; la aplicación no guarda datum ni zona.
- La sugerencia de ubicación no tiene garantía de optimalidad para el objetivo de proyección del movimiento.

## Privacidad

Todo corre en el navegador; no hay un servidor de análisis. La compilación de producción fija una política de
seguridad de contenido con `connect-src 'self'`, así que la aplicación no puede enviar el terreno ni los resultados a
orígenes externos.

## Ejecutar en local

Requisitos: Node.js 24, la versión de Rust fijada en `rust/rust-toolchain.toml` (con el target
`wasm32-unknown-unknown`) y `wasm-bindgen-cli` en la versión de `rust/Cargo.lock`.

```bash
git clone https://github.com/nibaldox/GeotRadarSim.git
cd GeotRadarSim/frontend
npm ci
npm run dev        # compila el núcleo WebAssembly y luego inicia Vite
```

Abre <http://localhost:5173/GeotRadarSim/>.

Pruebas:

```bash
cd frontend && npm test && npm run build
cd ../rust
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

## Hoja de ruta

- [ ] Etiquetas de curvas de nivel en el visor
- [ ] Visualización del cono del haz del radar
- [ ] Importar y exportar la configuración de una red de radares (JSON)
- [ ] Diseño para móviles

## Contribuir

Las issues y los pull requests son bienvenidos en [GitHub Issues](https://github.com/nibaldox/GeotRadarSim/issues).
Importan más la exactitud del contrato geométrico, el manejo explícito de datos faltantes y un comportamiento
reproducible que las afirmaciones físicas o de rendimiento sin evidencia.

## Licencia

MIT — ver [LICENSE](LICENSE).
