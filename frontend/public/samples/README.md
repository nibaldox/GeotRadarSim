# Terreno de ejemplo: rajo sintético

El botón «Terreno sintético» carga estos archivos.

- `rajo-sintetico-2m.bin`: 680 × 536 alturas `Uint16` little-endian, fila por fila (filas en Y desde `min_y`,
  columnas en X desde `min_x`). Cada valor `q` da `z = z0 + q / 100` m. `0xFFFF` es un nodo sin dato: el
  importador lo deja en NaN (fuera del contorno del rajo) y se decodifica como NaN. Pesa 728 960 bytes.
- `rajo-sintetico-2m.json`: dimensiones, resolución, origen, `z0`, escala, nodata, límites exactos del importador,
  envolvente de los puntos del STL, SHA-256 del `.bin` y del STL fuente, y el error máximo de cuantización
  (≤ 0,005 m).

## Procedencia

Es un rajo minero **sintético**, generado desde cero con parámetros y una semilla fija (`20261122`). No contiene
puntos, contornos ni DEM de ninguna topografía real. La fuente es `topo-sintetica-rajo.stl` (647 760 triángulos,
cabecera `GeotRadarSim synthetic open pit v1`, SHA-256
`c335f6902922fa515167f73803b9c3c913857c45ac6bd7ef35faf919938eb55b`), que no se incluye en el repositorio.

La grilla se generó con el importador anterior de la app (IDW sobre los vértices, con las facetas muestreadas; a 2 m,
`generateDTM` en `src/workers/terrainDtm.ts`), cuantizada a 1 cm. El importador actual convierte un STL rasterizando
sus triángulos (cada nodo toma la cota del triángulo que lo contiene; donde se superponen, la más alta; sin dato donde
ninguno cubre el nodo; todas las facetas), de modo que importar hoy este STL da una grilla equivalente (diferencia
media 0,2 m) pero no idéntica a la de este archivo. El archivo se mantiene tal cual a propósito: los tests y los planes
guardados dependen de sus bytes. A una resolución mayor que 2 m, la app la reconstruye desde esta base con IDW sobre
los nodos de 2 m, dentro de la envolvente del STL (el remuestreador sigue usando `generateDTM`).

## Cómo regenerarlo

Desde `frontend/`, con `npm ci` hecho:

```sh
GEOT_SAMPLE_STL=/ruta/a/topo-sintetica-rajo.stl node scripts/build-sample-terrain.mjs
```

El script verifica el SHA-256 del STL, ejecuta el Worker de importación real y escribe los dos archivos. **No lo
vuelvas a correr para sustituir estos archivos:** el Worker actual rasteriza los triángulos, así que produce otra
grilla (equivalente, con otro SHA-256 y 308 060 celdas válidas en lugar de 320 705) que ningún test espera; los
archivos incluidos se hicieron con el importador anterior. Regenerar el ejemplo exige re-derivar el quinquenio y el
plan de ejemplo (cambio aparte). Con `GEOT_SAMPLE_COMPARE=4,8` no escribe nada y mide la diferencia entre el remuestreo
de la app (IDW sobre la base de 2 m) y una importación del STL a esas resoluciones, ahora por triángulos.

## Períodos del plan de ejemplo (quinquenio)

Ocho topografías sintéticas más, `rajo-sintetico-{t1,t2,t3,a1,a2,a3,a4,a5}-2m.{bin,json}`, que con la base (P0, «Actual»)
forman un ejemplo de cinco años: T1, T2 y T3 (3, 6 y 9 meses), Año 1 (12 meses), Año 2 (24), Año 3 (36), Año 4 (48) y
Año 5 (60). Se registran en `SAMPLE_QUINQUENNIUM_ASSETS` (`src/services/sampleTerrain.ts`). El botón «Plan de ejemplo» utiliza esta secuencia completa.

**Procedencia.** Derivan solo del asset público `rajo-sintetico-2m.{bin,json}`; no usan datos ni medidas de un rajo
real. La grilla, el origen, la resolución y la máscara de datos son idénticos a los de P0; cada período trae su propio `z0`
y su `derivation` (período, fases activas con sus parámetros, niveles, `phases` y `ramps[]`).

**Método** (`scripts/build-sample-quinquenio.mjs`, determinista: sin aleatoriedad, fechas ni trigonometría). Por cada fase
activa (A: pared SE; B: pared E, donde queda el radar sugerido), siempre desde P0:

1. Casco final por traslación de pared, `H(p) = z_P0(p − w(p)·T)`, con una función de peso suave que vale 1 en el núcleo y 0 fuera.
   La región de la fase es `R = {H < z_P0 − 0,05}`.
2. Terrazas por retroceso parcial de la pared: con el avance `β_k` y el retraso `δ = 0,35` entre bancos, el nivel `j`
   retrocede una fracción `α_j = clamp(β_k − j·δ, 0, 1)` de su tramo de pared; `G_k = min_j max(W_(α_j), e_(j+1))`, con
   `W_α(p) = z_P0(p − α·w(p)·T)` y `e_j` las cotas de banco de P0 (969,2 / 954,2 / 939,2 / 924,3 / … cada 15 m). Entre niveles
   quedan bancos de trabajo de unos 50 m de ancho, paralelos a la pared.
3. Rampa excavada por fase: eje fijo (polilínea en el marco de la fase), perfil `z_r(s) = max(e_hondo_k, z_ini − 0,10·s)`,
   corredor de 30 m con paredes a 70° y plataforma de 30 m al pie. El eje se eligió con una búsqueda determinista
   (`scripts/build-sample-quinquenio-eje.mjs`; ejecutar `node scripts/build-sample-quinquenio.mjs --search A` o `--search B`). Con los parámetros predeterminados actuales la búsqueda no encuentra un camino completo (A se detiene a 880 m y B a 930 m), por lo que no reproduce los ejes fijos `AXES`. `AXES` es la referencia normativa; la búsqueda es solo una herramienta de exploración.
4. Cada período: `z_k = min(z_(k−1), max(H, G_k), max(H, D_k))` dentro de `R`; nunca por debajo del casco ni sobre el período anterior. El casco es la unión de los cascos de las fases (`min`); en el solape manda la fase más profunda.

**Regenerarlos.** Desde `frontend/`, con `npm ci` hecho: `node scripts/build-sample-quinquenio.mjs` (opcional `--out <directorio>`
para no tocar `public/samples/`). Dos corridas dan los mismos SHA-256. La prueba `src/services/sampleQuinquennium.test.ts`
comprueba formato, máscara, monotonía, casco, volúmenes, corte máximo, radar sugerido, bancos de trabajo y rampas. Los umbrales vigentes aceptados son 0,45 ha por nivel, ancho para plataformas de al menos 1,5 ha, escalón de 18 m y tolerancia de rampa de 0,15 m. El volumen total mayor de 10 Mm³ es una cota de cordura del coordinador.

**Tamaños.**

| Período | Datos | Bytes | Manifiesto | Bytes |
|---|---|---:|---|---:|
| T1 (3 m) | `rajo-sintetico-t1-2m.bin` | 728 960 | `rajo-sintetico-t1-2m.json` | 16 373 |
| T2 (6 m) | `rajo-sintetico-t2-2m.bin` | 728 960 | `rajo-sintetico-t2-2m.json` | 16 453 |
| T3 (9 m) | `rajo-sintetico-t3-2m.bin` | 728 960 | `rajo-sintetico-t3-2m.json` | 16 603 |
| Año 1 (12 m) | `rajo-sintetico-a1-2m.bin` | 728 960 | `rajo-sintetico-a1-2m.json` | 32 838 |
| Año 2 (24 m) | `rajo-sintetico-a2-2m.bin` | 728 960 | `rajo-sintetico-a2-2m.json` | 32 972 |
| Año 3 (36 m) | `rajo-sintetico-a3-2m.bin` | 728 960 | `rajo-sintetico-a3-2m.json` | 31 108 |
| Año 4 (48 m) | `rajo-sintetico-a4-2m.bin` | 728 960 | `rajo-sintetico-a4-2m.json` | 32 112 |
| Año 5 (60 m) | `rajo-sintetico-a5-2m.bin` | 728 960 | `rajo-sintetico-a5-2m.json` | 31 049 |
