# Fase 7 · Recorrido de rayos en WebAssembly

El motor conserva un cruce pendiente por familia de rectas (X, Y y X + Y). Antes de reutilizar el parámetro verifica que sigue correspondiendo a la misma recta entera y que queda por delante del inicio del intervalo. El extremo calculado de un intervalo se convierte en el inicio del siguiente. Cada triángulo vuelve a interpolar la altura en ambos extremos para respetar su dominio y la normalización de bordes.

Un punto interior necesita una sola celda de cuatro nodos finitos. En una línea o vértice se examinan todos los vecinos incidentes en el orden original. La diagonal conserva la comparación con la unidad y la tolerancia de redondeo de `Number.EPSILON`. En el último extremo se usan los índices enteros y la cota exacta del objetivo. Los controles del plazo se mantienen al iniciar cada fila y cada 1.024 intervalos de un rayo.

## Método y resultados

Se midió `LosTerrain.compute_analysis` en Node 22.23.0 sobre Linux y AMD Ryzen 9 9900X, con un hilo de cálculo y el terreno residente en WASM. Se incluye la construcción de todas las capas y el resumen. El cronómetro excluye el arranque del proceso, la carga inicial del terreno, los workers de la aplicación y la verificación de resultados.

Las grillas sintéticas tienen 192 × 192 nodos, origen (0, 0), paso de 1 m y cota 0. El radar está en (96,25 m, 96,625 m, 2 m), con azimut completo, elevación de −90° a 90° y alcance de 0 a 10.000 m. En el segundo escenario, una barrera de 20 m ocupa los nodos cuya distancia de Chebyshev horizontal al radar es mayor o igual que 6 m y menor que 7 m.

| Escena | Base (ms) | Fase 7 (ms) | Reducción por par | RSS pico base / fase 7 (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Plano | 167,50 | 104,46 | 37,62 % | 61,35 / 61,21 |
| Barrera | 18,61 | 13,25 | 28,81 % | 65,42 / 64,90 |

Cada escena usa tres pares con orden alternado. Un proceso nuevo por variante y par calienta una vez y mide tres llamadas. La tabla presenta medianas de las medianas por proceso, la mediana de las reducciones porcentuales por par y la mediana de los picos RSS de cada proceso completo. El RSS incluye Node, WASM, buffers y verificación. La diferencia menor que 1 MiB no permite atribuir una reducción de memoria al cambio.

Todas las llamadas, incluido el calentamiento, coincidieron en las huellas SHA-256 de las salidas completas, incluidos los bytes de los arreglos Float32 y Float64. En el plano hubo 36.864 nodos visibles. Con barrera hubo 194 visibles y 36.670 en sombra. Ninguno quedó con visibilidad desconocida. Las pruebas de Rust agregan una comparación con un barrido exhaustivo de triángulos, una verificación de cruces a ambos lados del redondeo y un oráculo independiente con 1.024 muestras por rayo y cruces exactos de la malla. [Muestras y huellas](phase7-los-results.json) · [Medición del Plan en Chromium](phase7-plan-chromium.md).

## Reproducción

Se necesitan la cadena de Rust del proyecto, `wasm-bindgen` en la versión del archivo de bloqueo, Node 22 y el parche aislado de Rust de la fase 7. El paquete posterior de la fase 8 también incluye la selección de objetivos y produce otra huella. Para reproducir la comparación exacta, aplicar únicamente `phase7.patch` sobre la base. Si solo se dispone de la versión final de las fases 6–8, el siguiente bloque reconstruye ese parche desde el código del proyecto. Combina el recorrido optimizado y sus pruebas con la API de `2697045`. Se ejecuta desde la raíz con Python 3 y Git, y solo modifica la carpeta temporal.

```sh
work=$(mktemp -d /tmp/geot-phase7-source.XXXXXX)
src=rust/radar-core/src
mkdir "$work/a"
git archive 2697045 "$src/los.rs" "$src/los/tests.rs" | tar -x -C "$work/a"
cp -R "$work/a" "$work/b"
python3 - "$work/b" <<'PY'
from pathlib import Path
import sys

src = Path("rust/radar-core/src")
dest = Path(sys.argv[1]) / src
base = (dest / "los.rs").read_text()
final = (src / "los.rs").read_text()
start = "/// Stable cell-state codes"
end = "/// `terrainDifference`"
phase7 = (final[:final.index(start)]
          + base[base.index(start):base.index("/// Triangle visitor arguments")]
          + final[final.index("/// Visit the one or two triangles"):final.index(end)]
          + base[base.index(end):])
(dest / "los.rs").write_text(phase7)
tests = (src / "los/tests.rs").read_text()
(dest / "los/tests.rs").write_text(tests[:tests.index("\n#[test]\nfn selected_targets_match_full_grid")])
PY
(
  cd "$work" || exit 1
  for path in "$src/los.rs" "$src/los/tests.rs"; do
    git diff --no-index --no-prefix --abbrev=7 "a/$path" "b/$path" || test "$?" = 1
  done > phase7.patch
)
sha256sum "$work/phase7.patch"
```

Con el parche disponible en `$work/phase7.patch`, preparar ambas compilaciones desde la raíz.

```sh
base=$(mktemp -d /tmp/geot-los-base.XXXXXX)
candidate=$(mktemp -d /tmp/geot-los-phase7.XXXXXX)
git archive 2697045 | tar -x -C "$base"
git archive 2697045 | tar -x -C "$candidate"
(cd "$candidate" && git apply "$work/phase7.patch")
(cd "$base/frontend" && npm run build:wasm)
(cd "$candidate/frontend" && npm run build:wasm)
node frontend/bench/phase7-los.mjs "$base/frontend/src/wasm/pkg" "$candidate/frontend/src/wasm/pkg" \
  > /tmp/phase7-los-results.json
```

La huella SHA-256 del parche usado fue `da541198971c18ac7a27c87b82d0d57fa31b297989aa1dc9242a6f752e1763ac`. El JSON registra las huellas de los dos binarios.
