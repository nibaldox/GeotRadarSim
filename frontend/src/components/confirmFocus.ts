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

/** Respaldo del foco: un selector o varios, en orden de preferencia (el primero que exista recibe el foco). */
export type FocusFallback = string | readonly string[];

function focusFirstFound(fallback: FocusFallback): void {
  for (const selector of typeof fallback === "string" ? [fallback] : fallback) {
    const target = document.querySelector<HTMLElement>(selector);
    if (!target) continue;
    target.focus();
    return;
  }
}

/** ¿El foco quedó perdido? En `body`, ausente o en un nodo que ya no está en el documento. */
function focusLost(): boolean {
  const focused = document.activeElement;
  return focused === null || focused === document.body || !focused.isConnected;
}

/**
 * Teclado de una confirmación en línea: al abrirse, el foco va al botón de confirmar (o a `cancelRef` si ese botón está
 * deshabilitado y no puede recibirlo); Escape cancela. Mismo patrón que
 * `TerrainViewer.tsx` (`keydown` con limpieza; `stopPropagation` solo con Escape). Si la confirmación no se ve (otra
 * pestaña de la consola a la vista), Escape no se intercepta: sigue su camino, por ejemplo a cancelar un dibujo.
 */
export function useConfirmKeys(
  open: boolean, confirmRef: RefObject<HTMLElement | null>, onCancel: () => void,
  cancelRef?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return;
    const confirm = confirmRef.current;
    const blocked = confirm !== null && (confirm as HTMLButtonElement).disabled;
    (blocked && cancelRef?.current ? cancelRef.current : confirm)?.focus();
  }, [open, confirmRef, cancelRef]);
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
 * a que `busy` termine; si entonces ya no existe o sigue deshabilitado, va al encabezado del panel del plan (o a
 * `fallbackSelector`, o al primero que exista de una lista). Si el componente se desmonta al cerrar, el foco va directo
 * al respaldo. Solo actúa si el foco quedó perdido (en `body` o en un nodo desconectado): nunca se lo quita a otro
 * control.
 */
export function useReturnFocus(
  open: boolean, openerRef: RefObject<HTMLElement | null>, busy = false,
  fallbackSelector: FocusFallback = SECTION_HEADER,
): () => void {
  const returning = useRef(false);
  const wasOpen = useRef(false);
  const fallback = useRef(fallbackSelector);
  useEffect(() => {
    fallback.current = fallbackSelector;
  }, [fallbackSelector]);
  // Al desmontarse con el cierre ya marcado, el botón de origen no existe: el foco no debe caer a `body`.
  useEffect(() => () => {
    if (!returning.current) return;
    returning.current = false;
    if (focusLost()) focusFirstFound(fallback.current);
  }, []);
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
    if (!focusLost()) return;
    const opener = openerRef.current;
    const usable = opener !== null && opener.isConnected && !(opener as HTMLButtonElement).disabled;
    if (usable) opener?.focus();
    else focusFirstFound(fallbackSelector);
  }, [open, busy, openerRef, fallbackSelector]);
  return useCallback(() => { returning.current = true; }, []);
}
