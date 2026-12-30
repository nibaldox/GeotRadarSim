# GEOLAB 1.0 · Línea base experimental

Corte del 30 de diciembre de 2026. Sprints 1–125 de simulación sintética sobre GeotRadarSim `361fb2cbe056635b010ebc773deda8dccf71df8c`. La fuente de la entrega local corresponde a la revisión `a81af4e`. El archivo [de integridad](docs/geolab-1.0/SHA256SUMS) identifica los 267 archivos del cambio, incluidos los adaptadores y las pruebas. Para nuevos experimentos crea una rama desde este commit.

SHA-256 del paquete original GEOLAB-1.0.zip, distribuido por separado

    708d24f9b6a503eccc43f5baedea198b64df3c02f274276a4a432edded8b71b4

## Ejecución local

Sigue los requisitos de Rust, WebAssembly y Node del [repositorio](README.es.md). Desde frontend ejecuta `npm ci` y `npm run dev`. Abre **Escenario sintético de movimiento → Falla en rajo 3D → Señal radar**. En Datos exporta por separado las observaciones y las etiquetas privadas. Para generar el corpus de pronóstico usa **Pronóstico de falla → Datos VIGÍA**, 40 casos y semilla 45219.

## Verificación

Desde la raíz, con las dependencias instaladas, ejecuta `sha256sum -c docs/geolab-1.0/SHA256SUMS` sobre archivos LF y `node tools/atlas/revisar.mjs`. Ejecuta también `npm test` desde frontend y `cargo test --locked --workspace` desde rust.

[Dictamen ATLAS de los sprints 116–125](docs/geolab-1.0/ATLAS-Sprints116-125.md). El ensayo base con umbral 0,55 conserva 435 pares antes de 30 s y ninguno de los 480 pares desde la liberación. La ausencia de datos no demuestra estabilidad. El laboratorio carece de calibración de terreno y se limita a experimentos sintéticos.
