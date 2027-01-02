/**
 * App — main application layout (compact console).
 *
 * Left sidebar, top to bottom: header, the tab row «Análisis | Plan» (fixed at the top of the scroll area),
 * two tab panels that stay mounted (`hidden`) and a sticky foot.
 * Panel «Análisis»: Terreno, Radar, Red de radares, Sensibilidad 3D, Historial, Resultados, Sugerir ubicación, Ajustes
 * (foot: export). Panel «Plan»: the planning panel (foot: slot that the plan panel fills).
 * Center: 3D terrain viewer with the KPI bar on top.
 * State managed via Zustand stores.
 */

import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { TerrainViewer } from "./components/TerrainViewer";
import { RadarControls } from "./components/RadarControls";
import { MultiRadarPanel } from "./components/MultiRadarPanel";
import { VectorSynthesisPanel } from "./components/VectorSynthesisPanel";
import { AnalysisHistory } from "./components/AnalysisHistory";
import { QualityDashboard } from "./components/QualityDashboard";
import { QualityPolicyControl } from "./components/QualityPolicyControl";
import { LOSPerformanceControl } from "./components/LOSPerformanceControl";
import { ExportPanel } from "./components/ExportPanel";
import { UploadTerrainDialog } from "./components/UploadTerrainDialog";
import { SuggestPositionsPanel } from "./components/SuggestPositionsPanel";
import { PlanningPanel } from "./components/PlanningPanel";
import { PlanPeriodBar } from "./components/PlanPeriodBar";
import { KpiBar, formatKpiPercent } from "./components/KpiBar";
import { Section } from "./components/ui/Section";
import { SidebarFooterSlotContext } from "./components/ui/sidebarFooterSlot";
import { useGlobalSummary } from "./hooks/useGlobalQuality";
import { useTerrainStore } from "./store/terrainStore";
import { useAnalysisStore } from "./store/analysisStore";
import { useQualityPolicyStore } from "./store/qualityPolicyStore";
import { usePlanStore } from "./store/planStore";
import { useSidebarTabStore } from "./store/sidebarTabStore";
import type { SidebarTab } from "./store/sidebarTabStore";
import { formatQualityThreshold } from "./utils/qualityMetrics";
import { countInteriorNodata, terrainHolesNotice } from "./utils/terrainHoles";
import "./styles/sidebarTabs.css";

/** Default sidebar width of the compact console (drag range stays 260–500 px). */
const DEFAULT_SIDEBAR_WIDTH = 300;
/** Holgura (px) que se deja entre un control con foco y la fila de pestañas o el pie fijos. */
const FOCUS_MARGIN_PX = 4;

/** Pestañas de la barra lateral, en el orden en que se muestran. */
const SIDEBAR_TABS: ReadonlyArray<{ id: SidebarTab; label: string }> = [
  { id: "analisis", label: "Análisis" },
  { id: "plan", label: "Plan" },
];

function App() {
  const [showShadowOverlay, setShowShadowOverlay] = useState(false);
  const [autoAnalyzeRadar, setAutoAnalyzeRadar] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Minimalist Theme, Sidebar Resize & Collapse States
  const [theme, setTheme] = useState<"dark" | "light">(
    () => {
      if (typeof localStorage !== "undefined" && localStorage.getItem) {
        return (localStorage.getItem("geotradar-theme") as "dark" | "light") || "dark";
      }
      return "dark";
    }
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    () => {
      if (typeof localStorage !== "undefined" && localStorage.getItem) {
        return Number(localStorage.getItem("geotradar-sidebar-width")) || DEFAULT_SIDEBAR_WIDTH;
      }
      return DEFAULT_SIDEBAR_WIDTH;
    }
  );
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(true);
  const [isResizing, setIsResizing] = useState(false);

  // Pestañas de la barra lateral: activa, ranura del pie del plan y desplazamiento de cada pestaña
  const sidebarTab = useSidebarTabStore((s) => s.tab);
  const setSidebarTab = useSidebarTabStore((s) => s.setTab);
  const hasPlan = usePlanStore((s) => s.plan !== null);
  const [footerSlot, setFooterSlot] = useState<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const hideBtnRef = useRef<HTMLButtonElement>(null);
  const showBtnRef = useRef<HTMLButtonElement>(null);
  const sidebarWasOpen = useRef(true);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollByTab = useRef<Record<SidebarTab, number>>({ analisis: 0, plan: 0 });
  const shownTab = useRef<SidebarTab>(sidebarTab);
  const tabRowRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const pointerFocus = useRef(false);

  // Sync theme with Document Body
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove("theme-dark", "theme-light");
    root.classList.add(`theme-${theme}`);
    if (typeof localStorage !== "undefined" && localStorage.setItem) {
      localStorage.setItem("geotradar-theme", theme);
    }
  }, [theme]);

  // Al cambiar de pestaña, la barra vuelve a donde quedó en esa pestaña (la primera vez, arriba)
  useLayoutEffect(() => {
    shownTab.current = sidebarTab;
    if (sidebarRef.current) sidebarRef.current.scrollTop = scrollByTab.current[sidebarTab];
  }, [sidebarTab]);

  // Al ocultar o mostrar la consola el botón enfocado deja de existir para el teclado (queda `inert` o se desmonta):
  // el foco pasa al botón contrario, solo si quedó perdido o dentro de la consola ya inerte. No actúa al montar.
  useLayoutEffect(() => {
    if (sidebarWasOpen.current === isSidebarOpen) return;
    sidebarWasOpen.current = isSidebarOpen;
    const focused = document.activeElement;
    const lost = focused === null || focused === document.body || !focused.isConnected;
    const inInertSidebar = focused !== null && !!sidebarRef.current?.contains(focused) && !isSidebarOpen;
    if (!lost && !inInertSidebar) return;
    (isSidebarOpen ? hideBtnRef : showBtnRef).current?.focus();
  }, [isSidebarOpen]);

  const handleSidebarScroll = useCallback((e: React.UIEvent<HTMLElement>) => {
    scrollByTab.current[shownTab.current] = e.currentTarget.scrollTop;
  }, []);

  // El foco de teclado no queda bajo la fila de pestañas ni bajo el pie: son fijos y el navegador, que cuenta toda la
  // barra como área visible, no desplaza un control que solo está tapado por ellos. El clic de ratón no se toca.
  const handleSidebarFocus = useCallback((e: React.FocusEvent<HTMLElement>) => {
    const byPointer = pointerFocus.current;
    pointerFocus.current = false;
    const aside = sidebarRef.current;
    const tabRow = tabRowRef.current;
    const footer = footerRef.current;
    const target = e.target;
    if (byPointer || !aside || !tabRow || !footer || tabRow.contains(target) || footer.contains(target)) return;
    const box = target.getBoundingClientRect();
    const top = tabRow.getBoundingClientRect().bottom + FOCUS_MARGIN_PX;
    const bottom = footer.getBoundingClientRect().top - FOCUS_MARGIN_PX;
    if (box.top < top) aside.scrollTop -= top - box.top;
    else if (box.bottom > bottom) aside.scrollTop += Math.min(box.bottom - bottom, box.top - top);
  }, []);

  // La marca del clic de ratón se limpia al soltar en cualquier parte (el tirador de ancho está dentro de la barra y el
  // botón puede soltarse fuera de ella): si no, el siguiente foco de teclado no se corregiría.
  useEffect(() => {
    const release = (): void => { pointerFocus.current = false; };
    const events = ["mouseup", "pointerup", "pointercancel"] as const;
    for (const type of events) window.addEventListener(type, release, true);
    return () => { for (const type of events) window.removeEventListener(type, release, true); };
  }, []);

  // Teclado del tablist: ←/→ con vuelta, Inicio/Fin; el foco sigue a la pestaña elegida
  const handleTabKeyDown = useCallback((e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = SIDEBAR_TABS.length - 1;
    let next: number;
    if (e.key === "ArrowRight") next = index === last ? 0 : index + 1;
    else if (e.key === "ArrowLeft") next = index === 0 ? last : index - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else return;
    e.preventDefault();
    setSidebarTab(SIDEBAR_TABS[next]!.id);
    tabRefs.current[next]?.focus();
  }, [setSidebarTab]);

  // Drag resizer interaction handler
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      // Limit sidebar width between 260px and 500px to ensure visual integrity
      const newWidth = Math.max(260, Math.min(500, e.clientX));
      setSidebarWidth(newWidth);
      if (typeof localStorage !== "undefined" && localStorage.setItem) {
        localStorage.setItem("geotradar-sidebar-width", String(newWidth));
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizing]);

  const loadSamplePit = useTerrainStore((s) => s.loadSamplePit);
  const startUploadPreview = useTerrainStore((s) => s.startUploadPreview);
  const terrainLoading = useTerrainStore((s) => s.loading);
  const terrainMetadata = useTerrainStore((s) => s.metadata);
  const terrainError = useTerrainStore((s) => s.error);
  const terrainGrid = useTerrainStore((s) => s.grid);
  const preferredResolution = useTerrainStore((s) => s.preferredResolution);
  const setPreferredResolution = useTerrainStore((s) => s.setPreferredResolution);
  const setRadarPosition = useAnalysisStore((s) => s.setRadarPosition);
  const runAnalysis = useAnalysisStore((s) => s.runAnalysis);
  const losResult = useAnalysisStore((s) => s.losResult);
  const analysisLoading = useAnalysisStore((s) => s.loading);
  const multiLoading = useAnalysisStore((s) => s.multiLoading);
  const radarCatalogReady = useAnalysisStore((s) => s.radars.length > 0);
  const cancelAnalysis = useAnalysisStore((s) => s.cancelAnalysis);
  const analysisError = useAnalysisStore((s) => s.error);
  const policy = useQualityPolicyStore((s) => s.policy);
  const { summary: globalSummary, guarded: globalGuarded } = useGlobalSummary();

  const holesNotice = useMemo(
    () => (terrainGrid ? terrainHolesNotice(countInteriorNodata(terrainGrid)) : null),
    [terrainGrid],
  );

  const terrainSummary = terrainMetadata
    ? `${terrainMetadata.grid_cols} × ${terrainMetadata.grid_rows} · ${terrainMetadata.resolution} m`
    : "Sin terreno";
  const resultsSummary = globalSummary && !globalGuarded
    ? `útil ${formatKpiPercent(globalSummary.usefulCoveragePct)}`
    : "Sin análisis";
  const settingsSummary = `bandas ${formatQualityThreshold(policy.mediumMin)} / ${formatQualityThreshold(policy.highMin)}`;

  // Auto-show the overlay as soon as any analysis result arrives
  useEffect(() => {
    if (losResult) setShowShadowOverlay(true);
  }, [losResult]);

  const handleGenerateTerrain = useCallback(async () => {
    await loadSamplePit();
  }, [loadSamplePit]);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Clear input so same file can be selected again if needed
    e.target.value = '';

    // Hand off to the upload preview flow — the actual uploadDXF/uploadSTL
    // happens after the user confirms a resolution in UploadTerrainDialog.
    await startUploadPreview(file);
  }, [startUploadPreview]);

  const handleUploadClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleTerrainClick = useCallback(
    async (point: { x: number; y: number; z: number }) => {
      const analysisState = useAnalysisStore.getState();
      if (analysisState.loading || analysisState.multiLoading || analysisState.terrainTransitioning || useTerrainStore.getState().loading) return;
      if (!terrainMetadata) return;
      
      const bounds = terrainMetadata.bounds;
      
      // Mapeo: 
      // X = Easting (X local + min_x)
      // Y = Northing (min_y - Z local, porque Z avanza hacia negativo al ir al norte)
      // Z = Elevación (Y local + min_z)
      setRadarPosition({
        x: point.x + bounds.min_x,
        y: bounds.min_y - point.z,
        z: point.y + bounds.min_z + 2.0,
      });

      // Fire and forget — the useEffect above will show the overlay when done
      if (autoAnalyzeRadar) void runAnalysis(terrainMetadata.terrain_id);
    },
    [autoAnalyzeRadar, setRadarPosition, runAnalysis, terrainMetadata],
  );

  const handleToggleOverlay = useCallback(() => {
    setShowShadowOverlay((prev) => !prev);
  }, []);

  return (
    <div className="app-container">
      {/* Sidebar */}
      <SidebarFooterSlotContext.Provider value={footerSlot}>
        <aside 
          ref={sidebarRef}
          onScroll={handleSidebarScroll}
          onFocus={handleSidebarFocus}
          onMouseDown={() => { pointerFocus.current = true; }}
          inert={!isSidebarOpen}
          className={`sidebar ${!isSidebarOpen ? 'collapsed' : ''}`}
          style={{
            width: isSidebarOpen ? `${sidebarWidth}px` : '0px',
            minWidth: isSidebarOpen ? `${sidebarWidth}px` : '0px'
          }}
        >
          {/* Cabecera de la consola: nombre, tema y ocultar */}
          <div className="sidebar-header">
            <span className="sidebar-brand">GeotRadarSim</span>
            <div className="sidebar-header-actions">
              <button
                type="button"
                className="theme-toggle-btn"
                data-theme={theme}
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                title={theme === 'dark' ? "Cambiar a tema claro" : "Cambiar a tema oscuro"}
                aria-label={theme === 'dark' ? "Cambiar a tema claro" : "Cambiar a tema oscuro"}
              >
                {/* Los dos íconos quedan montados y superpuestos; compact.css anima cuál se ve según data-theme. */}
                <svg
                  className="theme-icon theme-icon-moon"
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="var(--accent-color)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" fill="var(--accent-color)" />
                </svg>
                <svg
                  className="theme-icon theme-icon-sun"
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="var(--accent-color)"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="4" fill="var(--accent-color)" />
                  <path
                    className="theme-sun-rays"
                    d={"M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41" +
                      "M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"}
                  />
                </svg>
              </button>

              <button
                type="button"
                className="close-sidebar-btn"
                ref={hideBtnRef}
                style={{ display: "flex" }}
                onClick={() => setIsSidebarOpen(false)}
                title="Ocultar panel"
                aria-label="Ocultar panel"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
            </div>
          </div>

          {/* Pestañas: fijas arriba del área que se desplaza */}
          <div className="sidebar-tabs" role="tablist" aria-label="Consola" ref={tabRowRef}>
            {SIDEBAR_TABS.map((item, index) => (
              <button
                key={item.id}
                ref={(el) => { tabRefs.current[index] = el; }}
                type="button"
                role="tab"
                id={`sidebar-tab-${item.id}`}
                aria-controls={`sidebar-panel-${item.id}`}
                aria-selected={sidebarTab === item.id}
                tabIndex={sidebarTab === item.id ? 0 : -1}
                className="sidebar-tab"
                onClick={() => setSidebarTab(item.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
              >
                {item.label}
                {item.id === "plan" && hasPlan && (
                  <span className="sidebar-tab-dot" aria-hidden="true" title="Hay un plan abierto" />
                )}
              </button>
            ))}
          </div>

          <div
            role="tabpanel"
            id="sidebar-panel-analisis"
            aria-labelledby="sidebar-tab-analisis"
            className="sidebar-tabpanel"
            hidden={sidebarTab !== "analisis"}
          >
            <Section
              id="terrain"
              title="Terreno"
              summary={terrainSummary}
              defaultOpen
              storageKey="geotradar-collapse-terrain"
            >
              <div className="terrain-actions field-row">
              <button
                type="button"
                className="btn-compact primary"
                onClick={() => void handleGenerateTerrain()}
                disabled={terrainLoading}
                title="Carga un rajo sintético de ejemplo (≈1,4 × 1,1 km) para probar la app"
              >
                {terrainLoading ? "Generando…" : "Terreno sintético"}
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept=".dxf,.stl"
                style={{ display: "none" }}
                onChange={(e) => void handleFileChange(e)}
                aria-label="Cargar terreno"
              />
              <button
                type="button"
                className="btn-compact"
                onClick={handleUploadClick}
                disabled={terrainLoading}
              >
                {terrainLoading ? "Cargando…" : "Cargar STL / DXF"}
              </button>
              </div>

              {/* Resolución de la próxima importación */}
              <div className="terrain-resolution">
                <label className="cs-label" htmlFor="terrain-resolution">
                  Resolución de importación: <span className="cs-value">{preferredResolution} m</span>
                </label>
                <input
                  id="terrain-resolution"
                  type="range"
                  min="0.5"
                  max="5.0"
                  step="0.5"
                  value={preferredResolution}
                  onChange={(e) => setPreferredResolution(Number(e.target.value))}
                  className="cs-range"
                  title="Más detalle (0,5 m) · Más rápido (5 m)"
                />
              </div>

              {holesNotice && (
                <div className="terrain-holes" role="status">
                  {holesNotice}
                </div>
              )}

              {terrainError && (
                <div className="error-text" role="alert">
                  Error: {terrainError}
                </div>
              )}
            </Section>

            <RadarControls autoAnalyze={autoAnalyzeRadar} />
            <MultiRadarPanel autoAnalyze={autoAnalyzeRadar} onAutoAnalyzeChange={setAutoAnalyzeRadar} />
            <VectorSynthesisPanel />
            <AnalysisHistory />

            <Section
              id="results"
              title="Resultados"
              summary={resultsSummary}
              defaultOpen
              storageKey="geotradar-collapse-results"
            >
              <QualityDashboard />
            </Section>

            <SuggestPositionsPanel />

            <Section
              id="settings"
              title="Ajustes"
              summary={settingsSummary}
              defaultOpen={false}
              storageKey="geotradar-collapse-settings"
            >
              <LOSPerformanceControl />
              <QualityPolicyControl />
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={showShadowOverlay}
                  onChange={handleToggleOverlay}
                />
                Mostrar capa de cobertura
              </label>
            </Section>

          </div>

          <div
            role="tabpanel"
            id="sidebar-panel-plan"
            aria-labelledby="sidebar-tab-plan"
            className="sidebar-tabpanel"
            hidden={sidebarTab !== "plan"}
          >
            <PlanningPanel />
          </div>

          {(analysisLoading || (multiLoading && sidebarTab === "plan")) && (
            <div className="loading-banner">
              Calculando cobertura…
              {radarCatalogReady && (
                <button
                  type="button"
                  className="btn-compact loading-cancel"
                  onClick={cancelAnalysis}
                >
                  Cancelar análisis
                </button>
              )}
            </div>
          )}

          {analysisError && (
            <div className="error-text analysis-error" role="alert">
              Error en el análisis: {analysisError}
            </div>
          )}

          {/* Pie fijo: exportación en «Análisis»; en «Plan», la ranura que llena el panel del plan */}
          <div className="sidebar-footer" ref={footerRef}>
            <div className="sidebar-footer-analisis" hidden={sidebarTab !== "analisis"}>
              <ExportPanel />
            </div>
            <div className="sidebar-footer-plan" ref={setFooterSlot} hidden={sidebarTab !== "plan"} />
          </div>

          {/* Tirador táctil para redimensionamiento (Resizer Splitter) */}
          <div 
            className={`sidebar-resizer ${isResizing ? 'active' : ''}`} 
            onMouseDown={handleMouseDown} 
          />
        </aside>
      </SidebarFooterSlotContext.Provider>

      {/* Main viewer */}
      <main className="main-content">
        {/* Botón flotante técnico para reabrir la consola cuando está colapsada */}
        {!isSidebarOpen && (
          <button 
            className="sidebar-toggle" 
            ref={showBtnRef}
            onClick={() => setIsSidebarOpen(true)}
            aria-label="Mostrar panel"
            title="Mostrar panel"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
        <TerrainViewer
          showShadowOverlay={showShadowOverlay}
          onTerrainClick={handleTerrainClick}
        />
        <KpiBar />
        <PlanPeriodBar />
      </main>

      <UploadTerrainDialog />
    </div>
  );
}

export default App;
