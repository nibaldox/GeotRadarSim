/**
 * Pestaña activa de la barra lateral («Análisis» o «Plan»). Estado solo de interfaz: no toca ningún store de
 * dominio. Se recuerda en `localStorage` bajo `geotradar-sidebar-tab`; si el almacenamiento falta o lanza, la
 * pestaña sigue funcionando en memoria.
 */

import { create } from "zustand";

export type SidebarTab = "analisis" | "plan";

const STORAGE_KEY = "geotradar-sidebar-tab";
const DEFAULT_TAB: SidebarTab = "analisis";

function isSidebarTab(value: unknown): value is SidebarTab {
  return value === "analisis" || value === "plan";
}

function readStoredTab(): SidebarTab {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem) {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (isSidebarTab(stored)) return stored;
    }
  } catch {
    /* Almacenamiento no disponible: se usa la pestaña por defecto. */
  }
  return DEFAULT_TAB;
}

function writeStoredTab(tab: SidebarTab): void {
  try {
    if (typeof localStorage !== "undefined" && localStorage.setItem) {
      localStorage.setItem(STORAGE_KEY, tab);
    }
  } catch {
    /* Almacenamiento no disponible: la pestaña sigue en memoria durante la sesión. */
  }
}

export interface SidebarTabState {
  tab: SidebarTab;
  setTab: (tab: SidebarTab) => void;
}

export const useSidebarTabStore = create<SidebarTabState>((set) => ({
  tab: readStoredTab(),
  setTab: (tab) => {
    writeStoredTab(tab);
    set({ tab });
  },
}));

/** Atajo para código fuera de React (por ejemplo, la barra de períodos del visor). */
export function showSidebarTab(tab: SidebarTab): void {
  useSidebarTabStore.getState().setTab(tab);
}
