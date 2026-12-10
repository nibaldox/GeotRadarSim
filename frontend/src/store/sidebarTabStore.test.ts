import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "geotradar-sidebar-tab";

/** Importa el store de nuevo para que lea el almacenamiento como en un arranque. */
async function freshModule() {
  vi.resetModules();
  return import("./sidebarTabStore");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("sidebarTabStore: pestaña inicial", () => {
  it("sin valor guardado arranca en «analisis»", async () => {
    const { useSidebarTabStore } = await freshModule();
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
  });

  it.each(["analisis", "plan"] as const)("lee el valor guardado válido «%s»", async (saved) => {
    localStorage.setItem(KEY, saved);
    const { useSidebarTabStore } = await freshModule();
    expect(useSidebarTabStore.getState().tab).toBe(saved);
  });

  it.each(["", "Plan", "PLAN", "plan ", "analisis\n", "análisis", "otra", "null", "0"])(
    "un valor guardado inválido (%j) cae a «analisis»",
    async (saved) => {
      localStorage.setItem(KEY, saved);
      const { useSidebarTabStore } = await freshModule();
      expect(useSidebarTabStore.getState().tab).toBe("analisis");
    },
  );
});

describe("sidebarTabStore: cambio y persistencia", () => {
  it("setTab cambia la pestaña y la guarda", async () => {
    const { useSidebarTabStore } = await freshModule();
    useSidebarTabStore.getState().setTab("plan");
    expect(useSidebarTabStore.getState().tab).toBe("plan");
    expect(localStorage.getItem(KEY)).toBe("plan");
    useSidebarTabStore.getState().setTab("analisis");
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
    expect(localStorage.getItem(KEY)).toBe("analisis");
  });

  it("showSidebarTab cambia la pestaña desde fuera de React y la guarda", async () => {
    const { useSidebarTabStore, showSidebarTab } = await freshModule();
    showSidebarTab("plan");
    expect(useSidebarTabStore.getState().tab).toBe("plan");
    expect(localStorage.getItem(KEY)).toBe("plan");
  });

  it("una pestaña guardada sobrevive a un nuevo arranque", async () => {
    const first = await freshModule();
    first.showSidebarTab("plan");
    const second = await freshModule();
    expect(second.useSidebarTabStore.getState().tab).toBe("plan");
  });
});

describe("sidebarTabStore: almacenamiento que lanza", () => {
  it("si leer lanza, arranca en «analisis» sin romper", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("almacenamiento bloqueado");
    });
    const { useSidebarTabStore } = await freshModule();
    expect(useSidebarTabStore.getState().tab).toBe("analisis");
  });

  it("si guardar lanza, la pestaña sigue cambiando en memoria", async () => {
    const { useSidebarTabStore } = await freshModule();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("cuota excedida");
    });
    expect(() => useSidebarTabStore.getState().setTab("plan")).not.toThrow();
    expect(useSidebarTabStore.getState().tab).toBe("plan");
  });
});
