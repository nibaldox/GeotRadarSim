/**
 * Texto seguro para la tipografía estándar de jsPDF (WinAnsi / CP1252). Módulo puro, sin imports: lo usan el PDF del
 * plan y el PDF técnico del análisis sin arrastrar uno al otro.
 */

const WINANSI_EXTRA = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
const ASCII_FALLBACK: Readonly<Record<string, string>> = {
  "→": "->",
  "←": "<-",
  "≥": ">=",
  "≤": "<=",
  "≠": "!=",
  "\u2212": "-",
};
const inWinAnsi = (ch: string): boolean => {
  const code = ch.codePointAt(0)!;
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WINANSI_EXTRA.has(ch);
};
function winAnsiChar(ch: string): string {
  if (ch === "\n" || inWinAnsi(ch)) return ch;
  const fallback = ASCII_FALLBACK[ch];
  if (fallback !== undefined) return fallback;
  if (/^\p{Zs}$/u.test(ch)) return " ";
  // Sin diacríticos (NFKD), solo si el resultado cabe en WinAnsi; lo demás (emoji, CJK, controles) pasa a «?».
  const folded = ch.normalize("NFKD").replace(/\p{M}/gu, "");
  return folded !== "" && [...folded].every(inWinAnsi) ? folded : "?";
}
/**
 * Texto que jsPDF puede escribir con WinAnsi: lo que llega a `doc.text()` y a `getTextWidth()` pasa por aquí, porque un
 * carácter fuera de WinAnsi sale como bytes basura. Un solo «?» por punto de código; el salto de línea de las celdas
 * se conserva.
 */
export function winAnsiText(text: string): string {
  let result = "";
  for (const ch of text.normalize("NFC")) result += winAnsiChar(ch);
  return result;
}
