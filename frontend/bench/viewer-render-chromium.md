# Redibujado del visor 3D en Chromium

## Escenario

Dos compilaciones de producción servidas por HTTP local, con el mismo paquete WASM y el mismo rajo sintético de 2 m. La grilla es de 680 × 536 y su malla visible tiene 638.980 triángulos. Chromium usa una ventana lógica de 1440 × 1000, escala 1 y un proceso nuevo con perfil temporal por muestra. Los pares invierten el orden sucesivamente. Cada ejecución carga el terreno desde el botón del visor y repite esta secuencia:

1. Espera 6 s desde el primer dibujo del terreno.
2. Mide 6,5 s de reposo con el terreno visible.
3. Mantiene el botón principal presionado y envía 90 movimientos en 3 s a lo largo de la misma trayectoria, desde (45 %, 45 %) hasta (60 %, 52 %) del lienzo.
4. Deja 3 s para que se amortigüe el giro y vuelve a medir 2,5 s de reposo.

El contador intercepta el dibujo indexado de esa malla en WebGL2. La cadencia sale de los intervalos entre los dibujos de la malla. La latencia mide desde el primer movimiento de la órbita hasta el primer dibujo con una matriz de cámara distinta. Los dibujos corresponden a envíos de WebGL en el navegador. La pantalla, la presentación del compositor y la finalización en la GPU quedan fuera de esa medición.

La CPU suma los tiempos acumulados que informa Chromium mediante CDP entre los extremos de cada fase. El 100 % equivale a un núcleo lógico ocupado. La PSS suma el reporte proporcional de memoria de esos procesos en Linux al final del primer reposo. Incluye el proceso GPU y el navegador principal. Las lecturas NVIDIA, disponibles con `NVIDIA_GPU_INDEX`, muestrean la utilización, potencia, VRAM, frecuencias y estado de energía de toda la tarjeta cada 500 ms. Pueden incluir actividad del escritorio y de otras aplicaciones, y los sensores de utilización y potencia pueden integrar actividad de instantes anteriores al muestreo. El resumen presenta la mediana de las cuatro ejecuciones de cada variante. Para las lecturas de tarjeta, calcula primero la mediana por fase dentro de cada ejecución.

## Resultado A/B

Cuatro pares con Chromium 159.0.8154.6 sin ventana, un Ryzen 9 9900X y una RTX 4070 Ti SUPER con driver 620.85.02. WebGL2 usó ANGLE sobre OpenGL ES 3.2 acelerado por la GPU. El lienzo midió 1140 × 1000. La referencia fue el commit `c24af23`. El archivo de resultados guarda las huellas SHA-256 de ambas compilaciones y de los recursos compartidos. [Datos de las ocho ejecuciones](viewer-render-chromium-results.json).

| Fase | Mediana | Referencia | Bajo demanda |
| --- | --- | ---: | ---: |
| Reposo | Dibujos en 6,5 s | 390,5 | 0 |
| Reposo | CPU de Chromium, % de un núcleo | 28,67 % | 0,08 % |
| Reposo | PSS de Chromium | 580,2 MiB | 576,9 MiB |
| Reposo | Utilización de la tarjeta NVIDIA | 32,75 % | 19,50 % |
| Reposo | Potencia de la tarjeta NVIDIA | 19,46 W | 13,55 W |
| Reposo | VRAM de la tarjeta NVIDIA | 2068,5 MiB | 2050,5 MiB |
| Órbita | Dibujos por segundo | 59,94 | 58,49 |
| Órbita | P95 del intervalo entre dibujos | 17,1 ms | 17,1 ms |
| Órbita | Tiempo hasta el primer dibujo con cambio de cámara | 6,5 ms | 7,4 ms |
| Órbita | CPU de Chromium, % de un núcleo | 35,15 % | 40,51 % |
| Órbita | Utilización de la tarjeta NVIDIA | 34,50 % | 23,75 % |
| Órbita | Potencia de la tarjeta NVIDIA | 20,12 W | 24,96 W |
| Órbita | VRAM de la tarjeta NVIDIA | 2085,5 MiB | 2060,0 MiB |
| Amortiguación | Dibujos en 3 s | 180,5 | 173 |
| Reposo final | Dibujos en 2,5 s | 150 | 0 |
| Reposo final | CPU de Chromium, % de un núcleo | 28,78 % | 0,00 % |

El visor bajo demanda dejó de dibujar el terreno en ambas ventanas de reposo de las cuatro ejecuciones. La última lectura de frecuencia gráfica antes de cada giro fue de 210 MHz en estado P8 bajo demanda y de 420 a 930 MHz en P5 en la referencia. El primer dibujo con cambio de cámara tardó de 4,9 a 10,6 ms bajo demanda y de 5,7 a 17,4 ms en la referencia. La versión bajo demanda respondió antes en dos pares y después en dos. El muestreo de la tarjeta cada 500 ms impide atribuir la variación de una respuesta de pocos milisegundos al cambio de frecuencia.

La matriz de cámara inicial fue idéntica en las ocho ejecuciones. La diferencia máxima entre componentes de la matriz final fue 0,00693 con respecto a la primera ejecución, con rotaciones adimensionales y traslaciones en unidades del visor.

## Repetición

Con Node, Playwright, su Chromium y las dependencias de frontend ya instaladas, genera el paquete WASM del frontend e inicia las mediciones desde la raíz del repositorio. Las dos compilaciones reutilizan los mismos módulos de Node y WASM.

```bash
(cd frontend && npm run build:wasm)

scratch=$(mktemp -d)
git archive c24af23 | tar -x -C "$scratch"
ln -s "$PWD/frontend/node_modules" "$scratch/frontend/node_modules"
cp -a frontend/src/wasm/pkg "$scratch/frontend/src/wasm/"

(cd "$scratch/frontend" && node_modules/.bin/vite build --outDir "$scratch/before")
(cd frontend && node_modules/.bin/vite build --outDir "$scratch/after")

PLAYWRIGHT_MODULE=/ruta/a/playwright \
CHROMIUM_EXECUTABLE=/ruta/a/chrome \
NVIDIA_GPU_INDEX=0 \
node frontend/bench/viewer-render-chromium.mjs "$scratch/before" "$scratch/after" 4 \
  > "$scratch/viewer-render-chromium-results.json"
```

Usa el ejecutable Chromium completo con acceso a la GPU para el backend EGL. Activa `NVIDIA_GPU_INDEX` solo para medir la telemetría de una tarjeta NVIDIA. `WEBGL_BACKEND=swiftshader` permite repetir con WebGL por software. Registra esos resultados como una configuración independiente.
