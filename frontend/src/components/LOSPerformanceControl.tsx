import { useEffect, useId, useState } from "react";
import { getLOSPerformanceMode, LOS_PERFORMANCE_STORAGE_KEY, setLOSPerformanceMode } from "../services/losPerformance";
import type { LOSPerformanceMode } from "../services/losPerformance";
import "../styles/panels.css";

const MODES: Record<LOSPerformanceMode, { label: string; description: string }> = {
  auto: {
    label: "Automático",
    description: "Ajusta el número de hilos al equipo y al tamaño del cálculo.",
  },
  eco: {
    label: "Ahorro de recursos",
    description: "Usa hasta 2 hilos de cálculo para reducir el uso de CPU y memoria.",
  },
  max: {
    label: "Máximo rendimiento",
    description: "Prioriza la velocidad con hasta 12 hilos, según el equipo y la carga.",
  },
};

export function LOSPerformanceControl() {
  const [mode, setMode] = useState(getLOSPerformanceMode);
  const selectId = useId();
  const helpId = useId();

  useEffect(() => {
    const syncMode = (event: StorageEvent) => {
      if (event.key === LOS_PERFORMANCE_STORAGE_KEY || event.key === null) {
        setMode(getLOSPerformanceMode());
      }
    };
    window.addEventListener("storage", syncMode);
    return () => window.removeEventListener("storage", syncMode);
  }, []);

  return (
    <div className="panel-fields">
      <label className="cs-label" htmlFor={selectId}>Rendimiento LOS</label>
      <select
        id={selectId}
        value={mode}
        aria-describedby={helpId}
        onChange={(event) => {
          const next = event.currentTarget.value as LOSPerformanceMode;
          setLOSPerformanceMode(next);
          setMode(next);
        }}
      >
        {Object.entries(MODES).map(([value, { label }]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </select>
      <p id={helpId} className="panel-muted panel-performance-help">
        {MODES[mode].description} Se aplica al próximo análisis LOS en WebAssembly.
      </p>
    </div>
  );
}
