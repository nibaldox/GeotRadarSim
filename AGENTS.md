# GEOLAB
Trabaja en español. El repositorio de cobertura existente será la base. Antes de proponer cambios revisa sus instrucciones, dependencias, pruebas, ejes, signo LOS, unidades y representación de la visibilidad. Documenta hallazgos con rutas verificadas. Si aún falta el repositorio, evita asumir su arquitectura.
Reutiliza el motor de cobertura y su interfaz. No introduzcas Python en producción si el proyecto utiliza otro lenguaje. Usa los casos de prueba como especificación transferible.
Mantén el procesamiento local, sin telemetría ni APIs externas. Usa exclusivamente datos sintéticos en este prototipo. No conectes instrumentos ni sistemas de alarma.
Convención provisional de la prueba: LOS positiva al alejarse del radar. Adapta explícitamente cualquier convención distinta del repositorio. Una celda oculta no tiene medición. Una proyección cero puede corresponder a movimiento perpendicular.
Conserva la separación entre simulador, observaciones y evaluador. Ejecuta pruebas de regresión de cobertura y reporta limitaciones.

## Entregas por sprint

Coordinar la escritura de código con subagentes Sol y las tareas simples con Luna. Para revisión UI/UX usar GPT-6.2 Sol con esfuerzo alto. En cada sprint con cambios de interfaz, entregar al usuario imágenes reales del simulador actualizado. Mostrar los controles modificados, resultado en el visor y vista móvil si se ve afectada. Si hay evolución temporal incluir capturas del mismo escenario en distintos instantes. Comprobar legibilidad y posibles superposiciones antes de entregar.

## ATLAS · Auditoría matemática y física

Rol aprobado por Nibaldo. Convoca a ATLAS con GPT-6.3 Astra, esfuerzo xhigh, independiente del equipo que implementa. Revisar cambios de geometría, unidades, cinemática, simulación instrumental, temporalidad, pronóstico, incertidumbre, datos y visualizaciones que afecten interpretación. Antes de entregar, registrar versión, alcance, hipótesis, oráculo independiente, tolerancia, evidencia, severidad y dictamen por módulo. El auditor puede bloquear el módulo afectado por un error crítico reproducible. Sol corrige y ATLAS vuelve a evaluar. Mantener bloqueado hasta superar la regresión. Documentar resultados no evaluados. Nibaldo conserva la decisión sobre supuestos geotécnicos y uso operativo. Solo se autoriza simulación sintética.

Desde la raíz, con las dependencias de frontend instaladas, ejecutar `node tools/atlas/revisar.mjs`. Una salida distinta de cero requiere detener la entrega y revisar la causa. El piloto de diez casos es fijo y no sustituye los ensayos nuevos ni la revisión independiente de ATLAS.
