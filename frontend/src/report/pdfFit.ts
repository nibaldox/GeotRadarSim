import type { jsPDF } from "jspdf";
import { winAnsiText } from "./winAnsi";

export type FitStyle = "normal" | "bold";
/** Mide el texto con el tipo, el tamaño y el estilo dados. */
export type FitWidth = (doc: jsPDF, s: string, size: number, style: FitStyle) => number;

const ELLIPSIS = "…";

/** Ancho del texto ya pasado por `winAnsiText`, igual que lo que se dibuja. */
function textWidth(doc: jsPDF, s: string, size: number, style: FitStyle = "normal"): number {
  doc.setFont("helvetica", style);
  doc.setFontSize(size);
  return doc.getTextWidth(winAnsiText(s));
}

/**
 * Texto que cabe en `maxW`: el mayor tamaño (nunca bajo `min` ≥ 8 pt) con el que entra; si ni a `min` entra, se recorta
 * con «…» (que está en WinAnsi). El ancho se mide con el texto ya pasado por `winAnsiText`, igual que lo que se dibuja,
 * y el corte se hace por puntos de código del texto en NFC, para que un símbolo que se dibuja con dos caracteres («≥»
 * sale «>=») no quede partido por la mitad. `width` mide el texto; por omisión, `textWidth`.
 */
export function fitText(
  doc: jsPDF, s: string, size: number, maxW: number, style: FitStyle = "normal", min = 11, width: FitWidth = textWidth,
): { size: number; text: string } {
  let current = size;
  while (current > min && width(doc, s, current, style) > maxW) current -= 1;
  if (width(doc, s, current, style) <= maxW) return { size: current, text: s };
  const chars = [...s.normalize("NFC")];
  const clipped = (n: number): string => `${chars.slice(0, n).join("").trimEnd()}${ELLIPSIS}`;
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (width(doc, clipped(mid), current, style) <= maxW) low = mid;
    else high = mid - 1;
  }
  return { size: current, text: clipped(low) };
}
