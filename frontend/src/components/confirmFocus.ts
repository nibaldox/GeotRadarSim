/**
 * Foco del teclado en las confirmaciones en línea: abrir (foco al botón de confirmar), Escape y devolver el foco al
 * botón de origen. No importa stores ni componentes: lo usan el plan y «Sugerir ubicación».
 */
import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";

/** Encabezado del panel del plan (`.plan-head`): adonde vuelve el foco si el botón de la confirmación ya no existe. */
export const SECTION_HEADER = '[data-section="planning"] .plan-head';

/**
 * ¿Se ve el botón? Conectado, fuera de todo `[hidden]` (los paneles de la consola quedan montados y ocultos) y de todo
 * `[inert]` (la consola colapsada) y, donde hay diseño (navegador), con cajas de pantalla. jsdom no calcula cajas: ahí
 * `getClientRects` siempre viene vacío.
 */
export function isShown(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected || element.closest("[hidden], [inert]")) return false;
  const hasLayout = element.ownerDocument.documentElement.getClientRects().length > 0;
  return !hasLayout || element.getClientRects().length > 0;
}

/**
 * Teclado de una confirmación en línea: al abrirse, el foco va al botón de confirmar; Escape cancela. Mismo patrón que
 * `TerrainViewer.tsx` (`keydown` con limpieza; `stopPropagation` solo con Escape). Si la confirmación no se ve (otra
 * pestaña de la consola a la vista), Escape no se intercepta: sigue su camino, por ejemplo a cancelar un dibujo.
 */
export function useConfirmKeys(open: boolean, confirmRef: RefObject<HTMLElement | null>, onCancel: () => void): void {
  useEffect(() => {
    if (open) confirmRef.current?.focus();
  }, [open, confirmRef]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || !isShown(confirmRef.current)) return;
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onCancel, confirmRef]);
}

/**
 * Devuelve el foco al botón que abrió la confirmación cuando esta se cierra (la función devuelta marca el cierre, ya
 * sea por cancelar o por confirmar). Si ese botón está deshabilitado porque `busy` (una carga en curso), el foco espera
 * a que `busy` termine; si entonces ya no existe o sigue deshabilitado, va al encabezado del panel del plan. Solo
 * actúa si el foco quedó perdido (en `body` o en un nodo desconectado): nunca se lo quita a otro control.
 */
export function useReturnFocus(
  open: boolean, openerRef: RefObject<HTMLElement | null>, busy = false, fallbackSelector = SECTION_HEADER,
): () => void {
  const returning = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      returning.current = false;
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    if (returning.current && busy) return;
    wasOpen.current = false;
    if (!returning.current) return;
    returning.current = false;
    // Solo si el foco se perdió: si el usuario ya lo movió a otro control (p. ej. durante `busy`), no se le quita.
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused.isConnected) return;
    const opener = openerRef.current;
    const usable = opener !== null && opener.isConnected && !(opener as HTMLButtonElement).disabled;
    (usable ? opener : document.querySelector<HTMLElement>(fallbackSelector))?.focus();
  }, [open, busy, openerRef, fallbackSelector]);
  return useCallback(() => { returning.current = true; }, []);
}
