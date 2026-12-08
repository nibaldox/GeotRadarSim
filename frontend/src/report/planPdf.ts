import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { zlibSync } from "fflate";
import { renderReportRaster } from "./reportRaster";
import type { PlanReportModel, PlanReportPeriod } from "./planReport";
import { ganttPageSlices } from "./planGantt";
import type {
  PlanGanttMilestoneKind, PlanReportGantt, PlanReportGanttFate, PlanReportGanttFree, PlanReportGanttLocation,
  PlanReportGanttMark, PlanReportGanttMove, PlanReportGanttStay, PlanReportGanttTeam,
} from "./planGantt";
import { formatPlanCoord, formatPlanHa, formatPlanPct, formatPlanPoints } from "./planReport";
import type { ReportMapTarget, ReportModel, ReportRaster } from "./types";

type RasterRenderer = (model: ReportModel, target: ReportMapTarget, opts?: { maxPx?: number }) => ReportRaster;
export interface PlanPdfOptions {
  render?: RasterRenderer;
}

const W = 297;
const H = 210;
const M = 12;
const INK = "#1f2a44";
const MUTED = "#6b7280";
const BODY = "#343c49";
/** Portada: mismo recuadro que el informe para reunión (`REPORT_COVER_SLOT`), sin importar el módulo 3D. */
const COVER_SLOT = Object.freeze({ x: 12, y: 7, width: 273, height: 119 });
const BLUES = ["#9ecae1", "#4292c6", "#08519c"];
const BLUE_LABELS = ["Visto por 1 equipo", "Visto por 2 equipos", "Visto por 3 equipos o más"];
const HONESTY = "Ayuda geométrica: no simula señal ni detección, y la sugerencia no garantiza la mejor posición.";

// ---- Raster como PNG ----

const u32 = (n: number): Uint8Array => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]);

function crc32(body: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of body) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(name: string, data: Uint8Array): Uint8Array {
  const type = new TextEncoder().encode(name);
  const body = new Uint8Array(type.length + data.length);
  body.set(type);
  body.set(data, 4);
  const out = new Uint8Array(body.length + 8);
  out.set(u32(data.length));
  out.set(body, 4);
  out.set(u32(crc32(body)), body.length + 4);
  return out;
}

// Codifica el raster como PNG con fflate (no hay canvas en el cálculo); igual al de reportPdf.ts, que no lo exporta.
function png(raster: ReportRaster): Uint8Array {
  const { width, height, rgba } = raster;
  if (width < 1 || height < 1 || rgba.length !== width * height * 4) throw new Error("Raster inválido");
  const ihdr = new Uint8Array(13);
  ihdr.set(u32(width));
  ihdr.set(u32(height), 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const pieces = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(pieces.reduce((a, b) => a + b.length, 0));
  let offset = 0;
  for (const part of pieces) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ---- Texto seguro para la tipografía estándar del PDF (WinAnsi / CP1252) ----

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

/** La flecha que se dibuja es la última «→» del texto: las anteriores son de nombres libres y salen como «->». */
function splitArrow(text: string): [string, string | null] {
  const at = text.lastIndexOf("→");
  return at < 0 ? [text, null] : [text.slice(0, at), text.slice(at + 1)];
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}.` : s);
const wholeNumber = (n: number): string => String(Math.round(n));

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlaps = (a: Rect, c: Rect): boolean =>
  a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;

type Style = "normal" | "bold";
type Rgb = [number, number, number];

// ---- Primitivas de texto ----

function drawText(doc: jsPDF, s: string, x: number, y: number, size = 10, color = BODY, style: Style = "normal"): void {
  doc.setFont("helvetica", style);
  doc.setFontSize(size);
  doc.setTextColor(color);
  doc.text(winAnsiText(s), x, y);
}

function textWidth(doc: jsPDF, s: string, size: number, style: Style = "normal"): number {
  doc.setFont("helvetica", style);
  doc.setFontSize(size);
  return doc.getTextWidth(winAnsiText(s));
}

const ELLIPSIS = "…";

/**
 * Texto que cabe en `maxW`: el mayor tamaño (nunca bajo `min` ≥ 8 pt) con el que entra; si ni a `min` entra, se recorta
 * con «…» (que está en WinAnsi). El ancho se mide con el texto ya pasado por `winAnsiText`, igual que lo que se dibuja,
 * y el corte se hace por puntos de código del texto en NFC, para que un símbolo que se dibuja con dos caracteres («≥»
 * sale «>=») no quede partido por la mitad. `width` mide el texto; por omisión, `textWidth`.
 */
function fitText(
  doc: jsPDF, s: string, size: number, maxW: number, style: Style = "normal", min = 11, width = textWidth,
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

function drawHeading(doc: jsPDF, s: string): void {
  const fit = fitText(doc, s, 19, W - 2 * M, "bold");
  drawText(doc, fit.text, M, 19, fit.size, INK, "bold");
  doc.setDrawColor("#cbd2dd");
  doc.setLineWidth(0.2);
  doc.line(M, 23, W - M, 23);
}

/** Dibuja la «→» estructural con tres trazos, porque la tipografía estándar del PDF no tiene esa flecha. */
function drawRich(
  doc: jsPDF, s: string, x: number, y: number, size: number, color = BODY, style: Style = "normal",
): number {
  let cursor = x;
  const [head, tail] = splitArrow(s);
  const drawPart = (piece: string): void => {
    const part = piece.trim();
    if (!part) return;
    drawText(doc, part, cursor, y, size, color, style);
    cursor += textWidth(doc, part, size, style);
  };
  drawPart(head);
  if (tail === null) return cursor;
  const mid = y - size * 0.125;
  const tailX = cursor + 1.2;
  const tip = tailX + 4;
  doc.setDrawColor(color);
  doc.setLineWidth(0.3);
  doc.line(tailX, mid, tip, mid);
  doc.line(tip - 1.2, mid - 0.9, tip, mid);
  doc.line(tip - 1.2, mid + 0.9, tip, mid);
  cursor = tip + 1.6;
  drawPart(tail);
  return cursor;
}

function richWidth(doc: jsPDF, s: string, size: number, style: Style = "normal"): number {
  const [head, tail] = splitArrow(s);
  const headWidth = textWidth(doc, head.trim(), size, style);
  return headWidth + (tail === null ? 0 : 6.8 + textWidth(doc, tail.trim(), size, style));
}

// ---- Contexto del documento y mapa ----

interface PdfContext {
  readonly doc: jsPDF;
  readonly render: RasterRenderer;
  /** Un raster y un PNG por período; la portada reutiliza el del primero. */
  readonly rasters: Map<number, { raster: ReportRaster; bytes: Uint8Array }>;
}

function rasterOf(ctx: PdfContext, period: PlanReportPeriod): { raster: ReportRaster; bytes: Uint8Array } {
  let entry = ctx.rasters.get(period.index);
  if (!entry) {
    const raster = ctx.render(period.map, { kind: "union" });
    entry = { raster, bytes: png(raster) };
    ctx.rasters.set(period.index, entry);
  }
  return entry;
}

type GStateConstructor = new (options: { opacity: number }) => ReturnType<jsPDF["GState"]>;
const graphicsState = (doc: jsPDF, opacity: number) => new (doc.GState as unknown as GStateConstructor)({ opacity });

/** Dónde queda el mapa en la página, y cómo pasar de metros a milímetros de página. */
interface MapFrame {
  readonly ix: number;
  readonly iy: number;
  readonly iw: number;
  readonly ih: number;
  readonly scale: number;
  readonly raster: ReportRaster;
  readonly northLabels: readonly string[];
  readonly bounds: PlanReportPeriod["map"]["terrain"]["bounds"];
  point(px: number, py: number): { x: number; y: number };
}

function mapFrame(ctx: PdfContext, period: PlanReportPeriod, box: Rect, top: boolean): MapFrame {
  const { doc } = ctx;
  const { x, y, w, h } = box;
  const r = rasterOf(ctx, period).raster;
  const b = period.map.terrain.bounds;
  const northLabels = [`N ${wholeNumber(b.max_y)}`, `N ${wholeNumber(b.min_y)}`];
  const left = Math.max(...northLabels.map((label) => textWidth(doc, label, 8))) + 3;
  const scale = Math.min((w - left) / r.width, (h - 8) / r.height);
  const iw = r.width * scale;
  const ih = r.height * scale;
  const ix = x + left + (w - left - iw) / 2;
  const iy = top ? y + 2 : y + 2 + (h - 8 - ih) / 2;
  const point = (px: number, py: number) => {
    const p = r.worldToPx(px, py);
    return { x: ix + p.px * scale, y: iy + p.py * scale };
  };
  return { ix, iy, iw, ih, scale, raster: r, northLabels, bounds: b, point };
}

function drawAreaOutline(doc: jsPDF, period: PlanReportPeriod, frame: MapFrame): void {
  if (!period.area || period.area.length <= 1) return;
  const vs = period.area;
  doc.setDrawColor("#2b2f36");
  doc.setLineWidth(0.35);
  vs.forEach((v, i) => {
    const a = frame.point(v.x, v.y);
    const next = vs[(i + 1) % vs.length]!;
    const c = frame.point(next.x, next.y);
    doc.line(a.x, a.y, c.x, c.y);
  });
}

function drawCrosses(doc: jsPDF, period: PlanReportPeriod, frame: MapFrame): void {
  for (const cross of period.crosses) {
    const p = frame.point(cross.x, cross.y);
    for (const [color, lineWidth] of [["#ffffff", 1.3], ["#4b5563", 0.6]] as const) {
      doc.setDrawColor(color);
      doc.setLineWidth(lineWidth);
      doc.line(p.x - 1.7, p.y - 1.7, p.x + 1.7, p.y + 1.7);
      doc.line(p.x - 1.7, p.y + 1.7, p.x + 1.7, p.y - 1.7);
    }
  }
}

/** Escala 1-2-5 de la barra: el largo en metros más cercano a un quinto del ancho del mapa. */
interface ScaleBar {
  readonly barMm: number;
  readonly label: string;
}

function scaleBarOf(frame: MapFrame): ScaleBar {
  const { raster: r, iw, scale } = frame;
  const worldWidth = iw / scale * r.metersPerPx;
  const exponent = Math.floor(Math.log10(worldWidth * 0.2));
  const candidates = [-1, 0, 1].flatMap((k) => [1, 2, 5].map((n) => n * 10 ** (exponent + k)));
  const inRange = candidates.filter((n) => n >= worldWidth * 0.15 && n <= worldWidth * 0.25);
  const closest = (best: number, n: number): number =>
    Math.abs(n / worldWidth - 0.2) < Math.abs(best / worldWidth - 0.2) ? n : best;
  const length = (inRange.length ? inRange : candidates).reduce(closest);
  const label = `${length >= 1 ? String(Math.round(length)) : String(length).replace(".", ",")} m`;
  return { barMm: length / r.metersPerPx * scale, label };
}

/** Pines con placa «Equipo n»: la placa prueba derecha, izquierda, arriba y abajo hasta no tocar otra. */
function drawPinDots(doc: jsPDF, pinPoints: readonly PinPoint[]): void {
  for (const { pin, p } of pinPoints) {
    doc.saveGraphicsState();
    if (pin.muted) doc.setGState(graphicsState(doc, 0.45));
    doc.setFillColor(pin.color);
    doc.setDrawColor("#ffffff");
    doc.setLineWidth(0.4);
    doc.circle(p.x, p.y, 2, "FD");
    doc.restoreGraphicsState();
  }
}

interface PinPoint {
  pin: PlanReportPeriod["pins"][number];
  p: { x: number; y: number };
}

/** Las cuatro posiciones candidatas de una placa, ya recortadas al marco del mapa. */
function placardOptions(frame: MapFrame, p: { x: number; y: number }, tw: number) {
  const { ix, iy, iw, ih } = frame;
  const place = (cx: number, cy: number) => {
    const lx = Math.max(ix + 0.7, Math.min(cx, ix + iw - tw - 0.7));
    const ly = Math.max(iy + 3.2, Math.min(cy, iy + ih - 1));
    return { lx, ly, rect: { x: lx - 0.7, y: ly - 3, w: tw + 1.4, h: 4 } };
  };
  return [
    place(p.x + 2.8, p.y - 1),
    place(p.x - 2.8 - tw, p.y - 1),
    place(p.x - tw / 2, p.y - 3.8),
    place(p.x - tw / 2, p.y + 6.2),
  ];
}

function drawPlacards(doc: jsPDF, pinPoints: readonly PinPoint[], frame: MapFrame, obstacles: readonly Rect[]): void {
  const placards: Rect[] = [];
  const dots: Rect[] = pinPoints.map((q) => ({ x: q.p.x - 2.2, y: q.p.y - 2.2, w: 4.4, h: 4.4 }));
  for (const { pin, p } of pinPoints) {
    const options = placardOptions(frame, p, textWidth(doc, pin.label, 8, "bold"));
    const free = (c: { rect: Rect }): boolean => ![...obstacles, ...placards, ...dots].some((o) => overlaps(c.rect, o));
    const chosen = options.find(free) ?? options[0]!;
    placards.push(chosen.rect);
    doc.saveGraphicsState();
    doc.setGState(graphicsState(doc, 0.85));
    doc.setFillColor("#ffffff");
    doc.rect(chosen.rect.x, chosen.rect.y, chosen.rect.w, chosen.rect.h, "F");
    doc.restoreGraphicsState();
    doc.setFillColor(pin.color);
    doc.rect(chosen.rect.x, chosen.rect.y, 0.7, chosen.rect.h, "F");
    drawText(doc, pin.label, chosen.lx, chosen.ly, 8, INK, "bold");
  }
}

/** Pines y placas; se reservan las zonas de la escala y del norte para que ninguna placa las pise. */
function drawPins(doc: jsPDF, period: PlanReportPeriod, frame: MapFrame, bar: ScaleBar): void {
  const { ix, iy, iw, ih } = frame;
  const obstacles: Rect[] = [
    { x: ix + 2, y: iy + ih - 9, w: Math.max(bar.barMm + 2, textWidth(doc, bar.label, 8) + 4), h: 8 },
    { x: ix + iw - 18, y: iy + 1, w: 18, h: 11 },
  ];
  const pinPoints: PinPoint[] = period.pins.map((pin) => ({ pin, p: frame.point(pin.x, pin.y) }));
  drawPinDots(doc, pinPoints);
  drawPlacards(doc, pinPoints, frame, obstacles);
}

function drawScaleAndNorth(doc: jsPDF, frame: MapFrame, bar: ScaleBar): void {
  const { ix, iy, iw, ih } = frame;
  doc.saveGraphicsState();
  doc.setGState(graphicsState(doc, 0.85));
  doc.setFillColor("#ffffff");
  doc.rect(ix + 2, iy + ih - 9, textWidth(doc, bar.label, 8) + 2, 4, "F");
  doc.restoreGraphicsState();
  doc.setDrawColor(INK);
  doc.setLineWidth(0.5);
  doc.line(ix + 3, iy + ih - 4, ix + 3 + bar.barMm, iy + ih - 4);
  drawText(doc, bar.label, ix + 3, iy + ih - 5.5, 8);
  drawText(doc, "Norte", ix + iw - 17, iy + 5, 8, INK, "bold");
  doc.line(ix + iw - 5, iy + 10, ix + iw - 5, iy + 3);
  doc.line(ix + iw - 5, iy + 3, ix + iw - 6.3, iy + 5);
  doc.line(ix + iw - 5, iy + 3, ix + iw - 3.7, iy + 5);
}

/** Marcas de coordenadas fuera del marco. */
function drawFrameTicks(doc: jsPDF, frame: MapFrame): void {
  const { ix, iy, iw, ih, bounds: b } = frame;
  doc.setDrawColor(INK);
  doc.setLineWidth(0.25);
  for (const tx of [ix, ix + iw]) doc.line(tx, iy + ih, tx, iy + ih + 1.2);
  for (const ty of [iy, iy + ih]) doc.line(ix - 1.2, ty, ix, ty);
  const north: readonly (readonly [string, number])[] = [
    [frame.northLabels[0]!, iy + 2],
    [frame.northLabels[1]!, iy + ih],
  ];
  for (const [label, ty] of north) drawText(doc, label, ix - 2 - textWidth(doc, label, 8), ty, 8);
  const eastMin = `E ${wholeNumber(b.min_x)}`;
  const eastMax = `E ${wholeNumber(b.max_x)}`;
  drawText(doc, eastMin, ix, iy + ih + 5, 8);
  drawText(doc, eastMax, ix + iw - textWidth(doc, eastMax, 8), iy + ih + 5, 8);
}

/** Mapa del período: sombreado + unión en azules, contorno del área, × anteriores, pines con placa, escala y norte. */
function drawMap(ctx: PdfContext, period: PlanReportPeriod, box: Rect, top = false): void {
  const { doc } = ctx;
  const frame = mapFrame(ctx, period, box, top);
  const { ix, iy, iw, ih } = frame;
  doc.addImage(rasterOf(ctx, period).bytes, "PNG", ix, iy, iw, ih, `mapa-${period.index}`, "FAST");
  drawAreaOutline(doc, period, frame);
  drawCrosses(doc, period, frame);
  const bar = scaleBarOf(frame);
  drawPins(doc, period, frame, bar);
  drawScaleAndNorth(doc, frame, bar);
  drawFrameTicks(doc, frame);
}

// ---- Tablas ----

const tableStyle = (fontSize: number, padding: number) => ({
  margin: { left: M, right: M, bottom: 15 },
  theme: "plain" as const,
  styles: {
    font: "helvetica", fontSize, cellPadding: padding, overflow: "linebreak" as const, textColor: [45, 53, 66] as Rgb,
  },
  headStyles: { fillColor: [31, 42, 68] as Rgb, textColor: 255, fontStyle: "bold" as const },
  alternateRowStyles: { fillColor: [245, 246, 248] as Rgb },
});
const tableEnd = (doc: jsPDF): number => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

// ---- Páginas ----

/** 1. Portada. */
function drawCover(ctx: PdfContext, model: PlanReportModel): void {
  const { doc } = ctx;
  const { x, y, width, height } = COVER_SLOT;
  doc.setFillColor("#f5f6f8");
  doc.rect(x, y, width, height, "F");
  drawMap(ctx, model.periods[0]!, { x, y, w: width, h: height - 3 });
  const title = fitText(doc, model.title, 22, W - 2 * M, "bold", 14);
  drawText(doc, title.text, M, 137, title.size, INK, "bold");
  doc.setDrawColor("#406b98");
  doc.setLineWidth(0.6);
  doc.line(M, 141, 75, 141);
  drawText(doc, model.subtitle, M, 149, 10, MUTED);
  model.cover.figures.forEach(([value, label], i) => {
    let size = 18;
    while (size > 11 && richWidth(doc, value, size, "bold") > 64) size -= 1;
    drawRich(doc, value, M + i * 68, 168, size, INK, "bold");
    drawText(doc, label, M + i * 68, 176, 9, MUTED);
  });
  drawText(doc, HONESTY, M, 187, 9, MUTED);
}

const TIMELINE_FILLS: Record<string, Rgb> = {
  Instalar: [219, 234, 254],
  Reubicar: [254, 243, 199],
  Minada: [254, 226, 226],
  Cubierta: [254, 226, 226],
  "Sin datos": [254, 226, 226],
  Fuera: [254, 226, 226],
  "Sin instalar": [235, 237, 240],
};

function drawTimelineTable(doc: jsPDF, model: PlanReportModel): void {
  const labelWidth = 30;
  const periodWidth = (W - 2 * M - labelWidth) / Math.max(1, model.periods.length);
  const periodColumns = model.periods.map(
    (_, i) => [i + 1, { cellWidth: periodWidth, halign: "center" as const }] as const,
  );
  autoTable(doc, {
    ...tableStyle(model.periods.length > 6 ? 8 : 10, model.periods.length > 6 ? 0.7 : 2.2),
    startY: 29,
    head: [model.timeline.head.map(winAnsiText)],
    body: model.timeline.rows.map((row) => row.cells.map(winAnsiText)),
    columnStyles: { 0: { cellWidth: labelWidth, fontStyle: "bold",
      ...(model.periods.length > 6 ? { cellPadding: { top: 0.7, bottom: 0.7, left: 2.3, right: 0.7 } } : {}) },
      ...Object.fromEntries(periodColumns) },
    didParseCell: (data) => {
      if (data.section !== "body" || data.column.index === 0) return;
      const fill = TIMELINE_FILLS[String(data.cell.raw)];
      if (fill) data.cell.styles.fillColor = fill;
    },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 0) return;
      doc.setFillColor(model.timeline.rows[data.row.index]!.color);
      doc.rect(data.cell.x + 0.8, data.cell.y + 1.2, 1.2, Math.max(1, data.cell.height - 2.4), "F");
    },
  });
}

/** Los eventos en líneas: los que no caben se parten antes de la flecha, que va al inicio de la línea siguiente. */
function eventLines(doc: jsPDF, events: readonly string[], wrapW: number): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (richWidth(doc, event, 9) <= wrapW) {
      lines.push(event);
      continue;
    }
    const [head, tail] = splitArrow(event);
    const wrapped: string[] = doc.splitTextToSize(winAnsiText(head.trim()), wrapW);
    lines.push(...wrapped);
    if (tail !== null) lines.push(`→ ${tail.trim()}`);
  }
  if (!events.length) lines.push("No hay instalaciones ni reubicaciones que informar.");
  return lines;
}

// ---- Carta Gantt por ubicación (DESIGN §4) ----

const GANTT_LABEL_W = 30;
const GANTT_X0 = M + GANTT_LABEL_W + 4;
const GANTT_X1 = W - M - 4;
const GANTT_NOTE_Y = 29;
const GANTT_LABELS_TOP = 33;
const GANTT_ROW_MAX_H = 45;
/** La barra mide `0,32 · rowH` mm entre 5 y 13; el hito, `0,7 ·` la barra entre 3,2 y 8 y a 1 mm de su vecino. */
const GANTT_BAR_RATIO = 0.32;
const GANTT_BAR_MIN = 5;
const GANTT_BAR_MAX = 13;
const GANTT_MARK_RATIO = 0.7;
const GANTT_MARK_MIN = 3.2;
const GANTT_MARK_MAX = 8;
/** Entre dos hitos de una misma foto y fila hay 0,4 mm entre bordes. */
const GANTT_MARK_GAP = 0.4;
/** Las flechas de una misma foto cuyos tramos se tocan se reparten cada 1,8 mm. */
const GANTT_ARROW_SPREAD = 1.8;
/** El nombre de una fila baja de 12 pt a 9 pt como mínimo. */
const GANTT_NAME_MIN = 9;
/** Las muestras de la leyenda conservan el tamaño de la carta anterior. */
const GANTT_LEGEND_BAR_H = 5;
const GANTT_LEGEND_MARK = 3.2;
/** Hueco mínimo entre dos nombres de período del mismo nivel (también decide los niveles). */
const GANTT_NAME_GAP = 3;
/** Hueco mínimo entre dos fechas de período del mismo nivel: tienen un formato fijo y se leen separadas con menos. */
const GANTT_DATE_GAP = 1.5;
/** Ningún elemento de la página pasa de aquí (el pie de página empieza en y = 198). */
const GANTT_PAGE_LAST_Y = 192;
const PT_MM = 25.4 / 72;
/** La remisión va 6 mm bajo la última línea de la leyenda. */
const GANTT_REFERRAL_GAP = 6;
/** Alto de línea de un texto de varias líneas, en veces su tamaño. */
const GANTT_LINE_RATIO = 1.15;
/** Margen del fondo que tapa la línea del período bajo un texto. */
const GANTT_BACK_MARGIN = 0.6;
const GANTT_WHITE: Rgb = [255, 255, 255];
const GANTT_LEGEND_LINE = 5;
const GANTT_LEGEND_SIZE = 9;
/** Primera línea de la leyenda bajo las filas, con y sin etiquetas de año. */
const GANTT_LEGEND_GAP_YEARS = 11;
const GANTT_LEGEND_GAP = 7;
const GANTT_GRID = "#d5dae2";
/** Gris neutro de la leyenda (el de `legendPin`): un azul se confundiría con el color de un equipo. */
const GANTT_LEGEND_GRAY = "#4b5563";
/** Relleno del rombo de «Instalar» en la leyenda: gris claro, porque en la carta va del color de su equipo. */
const GANTT_LEGEND_INSTALL = "#d1d5db";
/** Mínimo de caracteres del nombre de un período que debe conservar un rótulo recortado con «…». */
const GANTT_NAME_MIN_CHARS = 3;
/** Línea de la nota de rótulos omitidos, bajo la nota principal (y = 29). */
const GANTT_OMITTED_NOTE_Y = 32.6;
const GANTT_BAND: Rgb = [245, 246, 248];
const GANTT_PENDING_FILL: Rgb = [254, 226, 226];
const GANTT_PENDING_EDGE = "#b91c1c";
const GANTT_MUTED_OPACITY = 0.45;
const GANTT_TEXT_MIN = 8;
const GANTT_YEAR_SIZE = 9;
/** Hueco mínimo entre dos motivos de traslado de una misma fila. */
const GANTT_REASON_GAP = 1.5;
/** El motivo termina 1,2 mm antes de la flecha (o empieza 1,2 mm después de ella). */
const GANTT_REASON_SIDE = 1.2;
/** Entre la barra de origen y la tinta del motivo hay 0,7 mm: su parche queda a 0,1 mm de la barra. */
const GANTT_REASON_BAR_GAP = 0.7;
/** Ubicación que ya no sirve: relleno, líneas a 45° de 0,25 mm cada 2,2 mm, y su texto a 9 pt. */
const GANTT_FATE_FILL = "#eceef1";
const GANTT_FATE_LINE = "#a3a9b3";
const GANTT_FATE_LINE_W = 0.25;
const GANTT_FATE_PITCH = 2.2;
const GANTT_STATE_SIZE = 9;
/** «Libre»: borde discontinuo de 0,3 mm. */
const GANTT_FREE_EDGE = "#a3a9b3";
const GANTT_FREE_W = 0.3;
const GANTT_FREE_DASH = [1.2, 1];
/** Flecha de traslado: halo blanco de 1,4 mm, línea de 0,5 mm y punta de 2,6 × 2 mm. */
const GANTT_HALO_W = 1.4;
const GANTT_ARROW_W = 0.5;
const GANTT_HEAD_LEN = 2.6;
const GANTT_HEAD_WIDTH = 2;
/** Lo que se aparta de la línea de una flecha un motivo ajeno: medio ancho de la línea y 0,25 mm de aire. */
const GANTT_ARROW_CLEAR = GANTT_ARROW_W / 2 + 0.25;
/** Texto sin hojas: dónde empieza y cuánto reserva de alto. */
const GANTT_EMPTY_TEXT = "No hay equipos instalados en el plan.";
const GANTT_EMPTY_H = 12;
/** Margen izquierdo del rótulo de una fila, dentro de la columna. */
const GANTT_LABEL_LEFT = M + 2;

/** Tamaños de los rótulos de período y lo que ocupan: nombre y fecha, alto de cada nivel y su línea base. */
interface GanttLabelStyle {
  readonly nameSize: number;
  readonly dateSize: number;
  readonly levelH: number;
  readonly nameY: number;
  readonly dateY: number;
}
/** Primer intento, para proyectar: 10 pt el nombre y 9 pt la fecha. */
const GANTT_LABELS_LARGE: GanttLabelStyle = { nameSize: 10, dateSize: 9, levelH: 10, nameY: 3.9, dateY: 8.3 };
/** Si el primero omite algún rótulo: los tamaños de la carta anterior, 9 y 8 pt. */
const GANTT_LABELS_SMALL: GanttLabelStyle = { nameSize: 9, dateSize: 8, levelH: 9, nameY: 3.5, dateY: 7.5 };

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/**
 * Ancho de un texto de la página 2: U+00A0, el separador de miles de las coordenadas, mide como un espacio, que es como
 * lo dibuja el visor; jsPDF lo mide a 0,53 em y no a 0,28 em. Se sigue dibujando el espacio duro.
 */
const ganttTextWidth = (doc: jsPDF, s: string, size: number, style: Style = "normal"): number =>
  textWidth(doc, s.replace(/\u00a0/g, " "), size, style);

/** Dónde caen las fotos y qué rótulos de período lleva el eje: es el mismo en todas las hojas. */
interface GanttAxis {
  readonly xs: readonly number[];
  /** Ancho natural del rótulo más ancho de cada foto (nombre o fecha). */
  readonly widths: readonly number[];
  readonly levels: 1 | 2;
  readonly labels: GanttLabelStyle;
}
/** El eje más las filas de una hoja: de qué tamaño son las barras y los hitos. */
interface GanttGeometry extends GanttAxis {
  readonly rowsTop: number;
  readonly rowH: number;
  /** Alto de la barra y lado del hito, en mm: crecen con la fila. */
  readonly barH: number;
  readonly mark: number;
  readonly rowsBottom: number;
}

/** Un rótulo de foto: el hueco que le toca en el eje y cómo se alinea con su foto. */
interface GanttSlot {
  readonly from: number;
  readonly to: number;
  readonly align: "start" | "center" | "end";
}

const ganttPhotoWidth = (doc: jsPDF, photo: PlanReportGantt["photos"][number], style: GanttLabelStyle): number =>
  Math.max(
    ganttTextWidth(doc, photo.name, style.nameSize, "bold"),
    photo.dateText ? ganttTextWidth(doc, photo.dateText, style.dateSize) : 0,
  );

/** Cuánto del rótulo cae a la izquierda y a la derecha de su foto, según su alineación. */
function ganttReach(index: number, count: number, width: number): { left: number; right: number } {
  if (index === 0) return { left: 0, right: width };
  if (index === count - 1) return { left: width, right: 0 };
  return { left: width / 2, right: width / 2 };
}

/**
 * Si algún hueco entre fotos vecinas es más angosto que lo que ocupan sus dos rótulos (el primero y el último van
 * alineados al borde y ocupan su ancho entero hacia un lado), los rótulos van en dos niveles.
 */
function ganttLevels(widths: readonly number[], xs: readonly number[]): 1 | 2 {
  const tight = xs.slice(1).some((x, k) => {
    const reachRight = ganttReach(k, xs.length, widths[k]!).right;
    const reachLeft = ganttReach(k + 1, xs.length, widths[k + 1]!).left;
    return x - xs[k]! < reachRight + reachLeft + GANTT_NAME_GAP;
  });
  return tight ? 2 : 1;
}

/** Dónde se parten dos fotos del mismo nivel el espacio entre ellas: en proporción a lo que cada rótulo ocupa. */
function ganttBoundary(xs: readonly number[], widths: readonly number[], i: number, j: number): number {
  const right = ganttReach(i, xs.length, widths[i]!).right;
  const left = ganttReach(j, xs.length, widths[j]!).left;
  const share = right + left > 0 ? right / (right + left) : 0.5;
  return xs[i]! + (xs[j]! - xs[i]!) * share;
}

/** La foto activa más cercana del mismo nivel en la dirección `step` (±niveles), o `null`. */
function ganttNeighbor(active: readonly boolean[], i: number, step: number): number | null {
  for (let j = i + step; j >= 0 && j < active.length; j += step) if (active[j]) return j;
  return null;
}

/**
 * El hueco de la foto `i`: hasta el punto de reparto con sus vecinas activas del mismo nivel (o el margen de la
 * página). Un rótulo omitido no ocupa lugar: no es vecino de nadie.
 */
function ganttSlot(
  xs: readonly number[], widths: readonly number[], active: readonly boolean[], i: number, levels: 1 | 2, gap: number,
): GanttSlot {
  const x = xs[i]!;
  const prev = ganttNeighbor(active, i, -levels);
  const next = ganttNeighbor(active, i, levels);
  const lo = prev === null ? M : ganttBoundary(xs, widths, prev, i) + gap / 2;
  const hi = next === null ? W - M : ganttBoundary(xs, widths, i, next) - gap / 2;
  if (i === 0) return { from: x, to: hi, align: "start" };
  if (i === xs.length - 1) return { from: lo, to: x, align: "end" };
  const half = Math.min(x - lo, hi - x);
  return { from: x - half, to: x + half, align: "center" };
}

function ganttLabelX(slot: GanttSlot, x: number, width: number): number {
  if (slot.align === "start") return slot.from;
  if (slot.align === "end") return slot.to - width;
  return x - width / 2;
}

/** Un rótulo ya resuelto: el texto, su tamaño y dónde empieza (x del borde izquierdo). */
interface GanttPlaced {
  readonly text: string;
  readonly size: number;
  readonly width: number;
  readonly left: number;
}

/** El rótulo que cabe en el hueco: entero o, si `clip`, recortado con «…» conservando al menos 3 caracteres. */
function ganttLabelFit(
  doc: jsPDF, text: string, size: number, style: Style, slot: GanttSlot, clip: boolean, x: number,
): GanttPlaced | null {
  const room = slot.to - slot.from;
  if (room <= 0) return null;
  const fit = fitText(doc, text, size, room, style, GANTT_TEXT_MIN, ganttTextWidth);
  const whole = fit.text === text;
  if (!whole && (!clip || [...fit.text].length - 1 < GANTT_NAME_MIN_CHARS)) return null;
  const width = ganttTextWidth(doc, fit.text, fit.size, style);
  if (width > room) return null;
  return { text: fit.text, size: fit.size, width, left: ganttLabelX(slot, x, width) };
}

/**
 * El rótulo del primer período, que puede extenderse hacia la izquierda: a esa altura la columna de nombres de equipo
 * (de `M` a `GANTT_X0`) está libre. Si cabe alineado a la izquierda en su foto, no se mueve; si no, se alinea a la
 * derecha en el borde derecho de su hueco y puede ocupar esa columna, sin pasar de `M`.
 */
function ganttPlaceLabel(
  doc: jsPDF, text: string, size: number, style: Style, slot: GanttSlot, clip: boolean, x: number,
): GanttPlaced | null {
  const placed = ganttLabelFit(doc, text, size, style, slot, clip, x);
  if (placed || slot.align !== "start") return placed;
  return ganttLabelFit(doc, text, size, style, { from: M, to: slot.to, align: "end" }, clip, x);
}

/** El nombre de cada foto que se puede rotular con los vecinos `active`. */
function ganttNameFits(
  doc: jsPDF, gantt: PlanReportGantt, geo: GanttAxis, active: readonly boolean[],
): (GanttPlaced | null)[] {
  return gantt.photos.map((photo, i) => {
    if (!active[i]) return null;
    const slot = ganttSlot(geo.xs, geo.widths, active, i, geo.levels, GANTT_NAME_GAP);
    return ganttPlaceLabel(doc, photo.name, geo.labels.nameSize, "bold", slot, true, geo.xs[i]!);
  });
}

/**
 * Los rótulos que se omiten: primero se reserva el lugar del primer y del último período (que definen el eje); si no
 * cabe, se omite a su vecino interior del mismo nivel, uno por uno, hasta que cabe. Después se omiten los interiores
 * que no caben con los vecinos que quedan.
 */
function ganttActiveLabels(doc: jsPDF, gantt: PlanReportGantt, geo: GanttAxis): boolean[] {
  const last = gantt.photos.length - 1;
  const active = gantt.photos.map(() => true);
  const reserve = (edge: number, step: number): void => {
    while (ganttNameFits(doc, gantt, geo, active)[edge] === null) {
      const neighbor = ganttNeighbor(active, edge, step);
      if (neighbor === null || neighbor === 0 || neighbor === last) return;
      active[neighbor] = false;
    }
  };
  reserve(0, geo.levels);
  reserve(last, -geo.levels);
  const fits = ganttNameFits(doc, gantt, geo, active);
  return active.map((on, i) => on && (fits[i] !== null || i === 0 || i === last));
}

/** Lo que se puede rotular: el nombre de cada foto y su fecha (`null` si no tiene o no cabe). */
interface GanttLabelFits {
  readonly active: readonly boolean[];
  readonly names: readonly (GanttPlaced | null)[];
  readonly dates: readonly (GanttPlaced | null)[];
  /** Períodos sin rótulo completo: sin nombre dibujado, o con fecha y sin ella dibujada. */
  readonly omitted: number;
}

/**
 * Los rótulos de cada foto. La fecha solo se dibuja si su nombre se dibuja, entera (hasta 8 pt) y en su propio
 * hueco, de `GANTT_DATE_GAP`; si el período tiene fecha y no se dibuja, el período cuenta como sin rótulo completo.
 */
function ganttLabelFits(doc: jsPDF, gantt: PlanReportGantt, geo: GanttAxis): GanttLabelFits {
  const active = ganttActiveLabels(doc, gantt, geo);
  const names = ganttNameFits(doc, gantt, geo, active);
  const dates = gantt.photos.map((photo, i) => {
    if (!names[i] || !photo.dateText) return null;
    const slot = ganttSlot(geo.xs, geo.widths, active, i, geo.levels, GANTT_DATE_GAP);
    return ganttPlaceLabel(doc, photo.dateText, geo.labels.dateSize, "normal", slot, false, geo.xs[i]!);
  });
  const omitted = gantt.photos.filter((photo, i) => !names[i] || (photo.dateText !== null && !dates[i])).length;
  return { active, names, dates, omitted };
}

/**
 * Dibuja el nombre y la fecha de cada foto y devuelve cuántos períodos quedaron sin rótulo completo. Un nombre se
 * recorta solo si conserva 3 caracteres; la fecha va entera o no va. El primero y el último tienen prioridad.
 */
function drawGanttPhotoLabels(doc: jsPDF, gantt: PlanReportGantt, geo: GanttAxis): number {
  const { names, dates, omitted } = ganttLabelFits(doc, gantt, geo);
  const { labels } = geo;
  names.forEach((fit, i) => {
    if (!fit) return;
    const top = GANTT_LABELS_TOP + (geo.levels === 2 ? (i % 2) * labels.levelH : 0);
    drawText(doc, fit.text, fit.left, top + labels.nameY, fit.size, INK, "bold");
    const date = dates[i];
    if (date) drawText(doc, date.text, date.left, top + labels.dateY, date.size, MUTED);
  });
  return omitted;
}


/**
 * El eje con los rótulos de período a 10/9 pt; si omite alguno se rehace a 9/8 pt y se usa ese, aunque también omita.
 */
function ganttAxis(doc: jsPDF, gantt: PlanReportGantt): GanttAxis {
  const build = (labels: GanttLabelStyle): GanttAxis => {
    const xs = gantt.photos.map((photo) => GANTT_X0 + photo.at * (GANTT_X1 - GANTT_X0));
    const widths = gantt.photos.map((photo) => ganttPhotoWidth(doc, photo, labels));
    return { xs, widths, levels: ganttLevels(widths, xs), labels };
  };
  const large = build(GANTT_LABELS_LARGE);
  return ganttLabelFits(doc, gantt, large).omitted > 0 ? build(GANTT_LABELS_SMALL) : large;
}

/**
 * El mayor lado de hito que deja 1 mm entre los hitos de fotos seguidas de una misma fila, contando los hitos de una
 * misma foto, que van uno al lado del otro con `GANTT_MARK_GAP` mm entre bordes; `Infinity` si no hay dos fotos con
 * hitos.
 */
function ganttMarkCap(rows: readonly PlanReportGanttLocation[], xs: readonly number[]): number {
  let cap = Infinity;
  for (const row of rows) {
    const counts = new Map<number, number>();
    for (const { photo } of row.marks) counts.set(photo, (counts.get(photo) ?? 0) + 1);
    const photos = [...counts.keys()].sort((a, b) => a - b);
    photos.slice(1).forEach((photo, k) => {
      const extra = counts.get(photo)! - 1;
      const distance = xs[photo]! - xs[photos[k]!]!;
      cap = Math.min(cap, (distance - 1 - GANTT_MARK_GAP * extra) / (1 + extra));
    });
  }
  return cap;
}

/** El reparto de una hoja: las filas ocupan hasta `bottomMax`, con la leyenda y la remisión debajo. */
function ganttSheetGeometry(
  axis: GanttAxis, rows: readonly PlanReportGanttLocation[], bottomMax: number,
): GanttGeometry {
  const rowsTop = GANTT_LABELS_TOP + axis.levels * axis.labels.levelH + 2;
  const rowH = Math.min(GANTT_ROW_MAX_H, (bottomMax - rowsTop) / Math.max(1, rows.length));
  const barH = clamp(GANTT_BAR_RATIO * rowH, GANTT_BAR_MIN, GANTT_BAR_MAX);
  const markCap = Math.min(GANTT_MARK_RATIO * barH, ganttMarkCap(rows, axis.xs));
  const mark = clamp(markCap, GANTT_MARK_MIN, GANTT_MARK_MAX);
  const rowsBottom = rowsTop + (rows.length === 0 ? GANTT_EMPTY_H : rowH * rows.length);
  return { ...axis, rowsTop, rowH, barH, mark, rowsBottom };
}

/** Rombo, ×, o triángulo de un hito, centrado en (`cx`, `cy`). */
function drawGanttMilestone(
  doc: jsPDF, kind: PlanGanttMilestoneKind, cx: number, cy: number, color: string, mark: number,
): void {
  const r = mark / 2;
  if (kind === "retire") {
    doc.setDrawColor(INK);
    doc.setLineWidth(0.5);
    doc.line(cx - r, cy - r, cx + r, cy + r);
    doc.line(cx - r, cy + r, cx + r, cy - r);
    return;
  }
  if (kind === "pending") {
    doc.setFillColor(...GANTT_PENDING_FILL);
    doc.setDrawColor(GANTT_PENDING_EDGE);
    doc.setLineWidth(0.3);
    doc.triangle(cx, cy - r, cx + r, cy + r * 0.85, cx - r, cy + r * 0.85, "FD");
    return;
  }
  doc.setFillColor(kind === "install" ? color : INK);
  doc.setDrawColor(INK);
  doc.setLineWidth(0.3);
  doc.lines([[r, r], [-r, r], [-r, -r]], cx, cy - r, [1, 1], "FD", true);
}

function hexChannels(hex: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return null;
  const value = parseInt(match[1]!, 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

/** Luminancia relativa WCAG 2.x de un color RGB de 0 a 255. */
function relativeLuminance([red, green, blue]: Rgb): number {
  const linear = (channel: number): number => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

const contrastRatio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * El color del texto de una barra: el de mayor contraste WCAG (blanco o `INK`) contra el relleno ya mezclado; una
 * barra tenue se mezcla con el blanco del papel.
 */
function ganttBarTextColor(color: string, muted: boolean): string {
  const fill = hexChannels(color);
  const ink = hexChannels(INK);
  if (!fill || !ink) return INK;
  const paper = 255 * (1 - GANTT_MUTED_OPACITY);
  const mixed = fill.map((channel) => (muted ? channel * GANTT_MUTED_OPACITY + paper : channel)) as Rgb;
  const back = relativeLuminance(mixed);
  const white = contrastRatio(relativeLuminance([255, 255, 255]), back);
  return white > contrastRatio(relativeLuminance(ink), back) ? "#ffffff" : INK;
}

/** Tamaño de letra del rótulo de una barra: 12 pt desde 11 mm de alto, 10 pt desde 8 mm, 9 pt desde 6,5 mm y 8 pt. */
const ganttBarFontSize = (barH: number): number => (barH >= 11 ? 12 : barH >= 8 ? 10 : barH >= 6.5 ? 9 : 8);
/** Tamaño del motivo bajo el rombo: 10 pt desde filas de 36 mm, 9 pt desde 18 mm y 8 pt si son menores. */
const ganttReasonFontSize = (rowH: number): number => (rowH >= 36 ? 10 : rowH >= 18 ? 9 : 8);


interface GanttBox {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}
const ganttCut = (a: GanttBox, b: GanttBox): boolean =>
  a.x0 < b.x1 - 1e-6 && b.x0 < a.x1 - 1e-6 && a.y0 < b.y1 - 1e-6 && b.y0 < a.y1 - 1e-6;

/** Una línea del rótulo de una fila: texto, tamaño, estilo y color. */
interface GanttLabelLine {
  readonly text: string;
  readonly size: number;
  readonly style: Style;
  readonly color: string;
}

const ganttPitch = (size: number): number => GANTT_LINE_RATIO * size * PT_MM;

/** Las coordenadas de una fila: en una línea si caben en `room` a `size` pt; si no, partidas en « · » en dos. */
function ganttWherePieces(doc: jsPDF, where: string, size: number, room: number): string[] {
  const parts = where.split(" · ");
  const split = ganttTextWidth(doc, where, size) > room && parts.length === 2;
  return split ? parts : [where];
}

/**
 * Lo que dice la columna izquierda de una fila: el nombre por cota a 12 pt en negrita (hasta 9 pt) y las coordenadas
 * debajo a 8 pt, en una línea o, si no caben en la columna, en dos partidas en « · ». El nombre baja de tamaño si el
 * bloque no cabe en `rowH − 1`. Sin nombre, solo las coordenadas a 9 pt; sin coordenadas, «Sin coordenadas».
 */
function ganttLabelLines(doc: jsPDF, row: PlanReportGanttLocation, rowH: number): GanttLabelLine[] {
  const room = GANTT_LABEL_W - 2;
  if (row.where === null) {
    const none: GanttLabelLine = { text: "Sin coordenadas", size: 8, style: "normal", color: MUTED };
    if (row.name === null) return [none];
    const fit = fitText(doc, row.name, 12, room, "bold", GANTT_NAME_MIN, ganttTextWidth);
    return [{ text: fit.text, size: fit.size, style: "bold", color: INK }, none];
  }
  if (row.name === null) {
    const fits = (size: number): boolean => ganttWherePieces(doc, row.where!, size, room).length === 1;
    const size = fits(9) ? 9 : 8;
    return ganttWherePieces(doc, row.where, size, room).map((text) => ({ text, size, style: "normal", color: INK }));
  }
  const pieces = ganttWherePieces(doc, row.where, 8, room);
  const coords = pieces.map((text): GanttLabelLine => ({ text, size: 8, style: "normal", color: MUTED }));
  let size = 12;
  while (size > GANTT_NAME_MIN && ganttPitch(size) + pieces.length * ganttPitch(8) > rowH - 1) size--;
  const fit = fitText(doc, row.name, size, room, "bold", GANTT_NAME_MIN, ganttTextWidth);
  return [{ text: fit.text, size: fit.size, style: "bold", color: INK }, ...coords];
}

/** El rótulo de una fila, en bloque centrado en su alto. */
function drawGanttRowLabel(doc: jsPDF, row: PlanReportGanttLocation, cy: number, rowH: number): void {
  const lines = ganttLabelLines(doc, row, rowH);
  const pitches = lines.map((line) => ganttPitch(line.size));
  let top = cy - pitches.reduce((a, b) => a + b, 0) / 2;
  lines.forEach((line, k) => {
    const middle = top + pitches[k]! / 2;
    drawText(doc, line.text, GANTT_LABEL_LEFT, middle + 0.125 * line.size, line.size, line.color, line.style);
    top += pitches[k]!;
  });
}

/**
 * Lo que dice una barra, en orden de preferencia; cada texto se prueba a todos los tamaños antes de pasar al siguiente.
 */
function ganttBarCandidates(stay: PlanReportGanttStay, team: PlanReportGanttTeam): string[] {
  if (stay.muted) {
    const status = stay.statusText === null ? [] : [`${team.label} · ${stay.statusText}`, stay.statusText];
    return [...status, team.label];
  }
  return [...(stay.duration === null ? [] : [`${team.label} · ${stay.duration}`]), team.label];
}

/** El primer texto que cabe en `room`, del tamaño `size` a `GANTT_TEXT_MIN` de 1 pt en 1 pt. */
function ganttFirstFit(
  doc: jsPDF, candidates: readonly string[], size: number, room: number, style: Style,
): { text: string; size: number } | null {
  for (const text of candidates) {
    for (let current = size; current >= GANTT_TEXT_MIN; current--) {
      if (ganttTextWidth(doc, text, current, style) <= room) return { text, size: current };
    }
  }
  return null;
}

/** Un hito de una fila y la x de su centro. */
interface GanttMarkAt {
  readonly mark: PlanReportGanttMark;
  readonly cx: number;
}

/**
 * Orden de los hitos de una misma foto y fila: primero el que llega (instalar o reubicar), luego el retiro y el
 * pendiente.
 */
const GANTT_MARK_ORDER: Readonly<Record<PlanGanttMilestoneKind, number>> = {
  install: 0, relocate: 0, retire: 1, pending: 2,
};

/**
 * Dónde va cada hito de una fila. El primero de cada foto queda en su x; los demás hitos de esa foto y fila van a su
 * izquierda, uno al lado del otro, con `GANTT_MARK_GAP` mm entre bordes, para que no se superpongan.
 */
function ganttMarkCenters(row: PlanReportGanttLocation, xs: readonly number[], mark: number): GanttMarkAt[] {
  const placed: GanttMarkAt[] = [];
  for (const photo of [...new Set(row.marks.map((m) => m.photo))]) {
    const group = row.marks.filter((m) => m.photo === photo)
      .sort((a, b) => GANTT_MARK_ORDER[a.kind] - GANTT_MARK_ORDER[b.kind]);
    group.forEach((m, i) => placed.push({ mark: m, cx: xs[photo]! - i * (mark + GANTT_MARK_GAP) }));
  }
  return placed;
}

/**
 * Cuánto entra en una barra, desde su extremo (`start` o `end` en la foto `photo`), lo que dibujan los hitos de ahí.
 */
function ganttMarkInset(
  centers: readonly GanttMarkAt[], photo: number, x: number, side: "start" | "end", mark: number,
): number {
  let inset = 0;
  for (const { mark: m, cx } of centers) {
    if (m.photo !== photo) continue;
    const reach = side === "start" ? cx + mark / 2 - x : x - (cx - mark / 2);
    inset = Math.max(inset, reach);
  }
  return inset;
}

/**
 * El espacio que una barra de la fila deja a su texto, de su inicio `from` a su fin `to`, sin los hitos de los
 * extremos.
 */
function ganttBarRoom(centers: readonly GanttMarkAt[], from: number, to: number, geo: GanttGeometry): number {
  const x1 = geo.xs[from]!;
  const x2 = geo.xs[to]!;
  const left = ganttMarkInset(centers, from, x1, "start", geo.mark);
  const right = ganttMarkInset(centers, to, x2, "end", geo.mark);
  return x2 - x1 - 2 - left - right;
}

/** El relleno de una barra: color de su equipo (tenue si el equipo está en una ubicación que ya no sirve). */
function drawGanttStayFill(
  doc: jsPDF, stay: PlanReportGanttStay, team: PlanReportGanttTeam, geo: GanttGeometry, cy: number,
): void {
  const x1 = geo.xs[stay.from]!;
  const x2 = geo.xs[stay.to]!;
  doc.saveGraphicsState();
  if (stay.muted) doc.setGState(graphicsState(doc, GANTT_MUTED_OPACITY));
  doc.setFillColor(team.color);
  doc.rect(x1, cy - geo.barH / 2, x2 - x1, geo.barH, "F");
  doc.restoreGraphicsState();
}

/** El texto de una barra, el primero que cabe, centrado entre los hitos de sus extremos. */
function drawGanttStayText(
  doc: jsPDF, stay: PlanReportGanttStay, team: PlanReportGanttTeam, centers: readonly GanttMarkAt[], geo: GanttGeometry,
  cy: number,
): void {
  const x1 = geo.xs[stay.from]!;
  const room = ganttBarRoom(centers, stay.from, stay.to, geo);
  const label = ganttFirstFit(doc, ganttBarCandidates(stay, team), ganttBarFontSize(geo.barH), room, "bold");
  if (!label) return;
  const left = ganttMarkInset(centers, stay.from, x1, "start", geo.mark);
  const middle = x1 + left + 1 + room / 2;
  const x = middle - ganttTextWidth(doc, label.text, label.size, "bold") / 2;
  drawText(doc, label.text, x, cy + 0.125 * label.size, label.size, ganttBarTextColor(team.color, stay.muted), "bold");
}

/**
 * El rayado de una ubicación que ya no sirve: relleno y líneas a 45° recortadas al rectángulo, calculando segmentos.
 */
function drawGanttHatch(doc: jsPDF, x: number, y: number, w: number, h: number): void {
  doc.setFillColor(GANTT_FATE_FILL);
  doc.rect(x, y, w, h, "F");
  doc.setDrawColor(GANTT_FATE_LINE);
  doc.setLineWidth(GANTT_FATE_LINE_W);
  // Las líneas «/» son x + y = c; con c en múltiplos del paso, el rayado de dos rectángulos vecinos queda alineado.
  const first = Math.ceil((x + y) / GANTT_FATE_PITCH);
  const last = Math.floor((x + w + y + h) / GANTT_FATE_PITCH);
  for (let k = first; k <= last; k++) {
    const c = k * GANTT_FATE_PITCH;
    const lo = Math.max(x, c - (y + h));
    const hi = Math.min(x + w, c - y);
    if (hi - lo > 0.01) doc.line(lo, c - lo, hi, c - hi);
  }
}

/** Un texto centrado en una barra de alto `barH` sobre un parche blanco (F8), si cabe en `room`. */
function drawGanttPatched(
  doc: jsPDF, texts: readonly string[], size: number, color: string, x0: number, x1: number, cy: number, room: number,
): void {
  const margin = GANTT_BACK_MARGIN;
  const text = texts.find((candidate) => ganttTextWidth(doc, candidate, size) + 2 * margin <= room);
  if (text === undefined) return;
  const width = ganttTextWidth(doc, text, size);
  const left = (x0 + x1) / 2 - width / 2;
  const base = cy + 0.125 * size;
  const top = base - 0.72 * size * PT_MM - margin;
  const bottom = base + 0.21 * size * PT_MM + margin;
  doc.setFillColor(...GANTT_WHITE);
  doc.rect(left - margin, top, width + 2 * margin, bottom - top, "F");
  drawText(doc, text, left, base, size, color);
}

/** El texto de una ubicación que se dejó porque ya no servía («Minada en Año 1» o «Minada»), sobre un parche blanco. */
function drawGanttFateText(
  doc: jsPDF, fate: PlanReportGanttFate, centers: readonly GanttMarkAt[], geo: GanttGeometry, cy: number,
): void {
  const x1 = geo.xs[fate.from]!;
  const x2 = geo.xs[fate.to]!;
  const left = ganttMarkInset(centers, fate.from, x1, "start", geo.mark);
  const right = ganttMarkInset(centers, fate.to, x2, "end", geo.mark);
  const room = x2 - x1 - 2 - left - right;
  drawGanttPatched(doc, [fate.text, fate.short], GANTT_STATE_SIZE, BODY, x1 + left, x2 - right, cy, room);
}

/** Un rectángulo con borde discontinuo (el de «Libre»), del alto de la barra. */
function drawGanttFreeBox(doc: jsPDF, x: number, y: number, w: number, h: number): void {
  doc.setDrawColor(GANTT_FREE_EDGE);
  doc.setLineWidth(GANTT_FREE_W);
  doc.setLineDashPattern(GANTT_FREE_DASH, 0);
  doc.rect(x, y, w, h, "S");
  doc.setLineDashPattern([], 0);
}

/** La palabra «Libre» a 9 pt en gris, si cabe entre los hitos de los extremos del hueco. */
function drawGanttFreeText(
  doc: jsPDF, free: PlanReportGanttFree, centers: readonly GanttMarkAt[], geo: GanttGeometry, cy: number,
): void {
  const x1 = geo.xs[free.from]!;
  const x2 = geo.xs[free.to]!;
  const left = ganttMarkInset(centers, free.from, x1, "start", geo.mark);
  const right = ganttMarkInset(centers, free.to, x2, "end", geo.mark);
  const width = ganttTextWidth(doc, "Libre", GANTT_STATE_SIZE);
  if (width > x2 - x1 - 2 - left - right) return;
  const x = (x1 + left + x2 - right) / 2 - width / 2;
  drawText(doc, "Libre", x, cy + 0.125 * GANTT_STATE_SIZE, GANTT_STATE_SIZE, MUTED);
}

/** Bandas alternas de las filas (sin franja de color: la fila ya no es de un equipo) y una línea fina por foto. */
function drawGanttGrid(doc: jsPDF, count: number, geo: GanttGeometry): void {
  doc.setFillColor(...GANTT_BAND);
  for (let k = 0; k < count; k += 2) doc.rect(M, geo.rowsTop + k * geo.rowH, W - 2 * M, geo.rowH, "F");
  doc.setDrawColor(GANTT_GRID);
  doc.setLineWidth(0.15);
  for (const x of geo.xs) doc.line(x, geo.rowsTop, x, geo.rowsBottom);
}

/**
 * Una flecha vertical de `from` a `to` (mm): halo blanco de 1,4 mm, línea de 0,5 mm y punta de 2,6 × 2 mm. Sin halo la
 * dibuja la leyenda.
 */
function drawGanttArrow(doc: jsPDF, x: number, from: number, to: number, halo: boolean): void {
  const direction = to >= from ? 1 : -1;
  const base = to - direction * GANTT_HEAD_LEN;
  if (halo) {
    doc.setDrawColor("#ffffff");
    doc.setLineWidth(GANTT_HALO_W);
    doc.line(x, from, x, to);
  }
  doc.setDrawColor(INK);
  doc.setLineWidth(GANTT_ARROW_W);
  doc.line(x, from, x, base);
  doc.setFillColor(INK);
  doc.triangle(x - GANTT_HEAD_WIDTH / 2, base, x + GANTT_HEAD_WIDTH / 2, base, x, to, "F");
}

/** Una flecha de traslado ya resuelta: su x (repartida si comparte foto) y de qué y a qué y va. */
interface GanttArrow {
  readonly move: PlanReportGanttMove;
  readonly x: number;
  readonly from: number;
  readonly to: number;
}

const ganttArrowSpan = (arrow: GanttArrow): GanttBox => ({
  x0: arrow.x - GANTT_ARROW_CLEAR, x1: arrow.x + GANTT_ARROW_CLEAR,
  y0: Math.min(arrow.from, arrow.to), y1: Math.max(arrow.from, arrow.to),
});

/**
 * Las flechas de los traslados de la hoja. Cada una parte del borde de la barra de origen y llega al borde del hito de
 * destino (su punta, o el borde de su rombo si la flecha se corrió en x); si el destino no tiene hito, al borde de la
 * barra. Si origen y destino son la misma fila o están en hojas distintas, no hay flecha. Las flechas de una misma foto
 * cuyos tramos verticales se tocan o se cruzan se reparten en x, cada `GANTT_ARROW_SPREAD` mm, ordenadas por fila de
 * origen.
 */
function ganttArrows(gantt: PlanReportGantt, first: number, count: number, geo: GanttGeometry): GanttArrow[] {
  const inSheet = (row: number): boolean => row >= first && row < first + count;
  const centerOf = (row: number): number => geo.rowsTop + (row - first) * geo.rowH + geo.rowH / 2;
  const moves = gantt.moves.filter((m) => m.from !== m.to && inSheet(m.from) && inSheet(m.to))
    .sort((a, b) => a.from - b.from || a.photo - b.photo || a.team - b.team);
  const build = (move: PlanReportGanttMove, x: number): GanttArrow => {
    const direction = move.to > move.from ? 1 : -1;
    const dx = Math.abs(x - geo.xs[move.photo]!);
    const reach = geo.mark / 2 - dx;
    const tip = reach > 0 ? reach : geo.barH / 2;
    return { move, x, from: centerOf(move.from) + direction * geo.barH / 2, to: centerOf(move.to) - direction * tip };
  };
  const arrows = new Map<PlanReportGanttMove, GanttArrow>(moves.map((m) => [m, build(m, geo.xs[m.photo]!)]));
  for (const photo of new Set(moves.map((m) => m.photo))) {
    const group = moves.filter((m) => m.photo === photo);
    const near = (a: GanttArrow, b: GanttArrow): boolean => {
      const p = ganttArrowSpan(a);
      const q = ganttArrowSpan(b);
      return p.y0 <= q.y1 + 1e-6 && q.y0 <= p.y1 + 1e-6;
    };
    const parent = group.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    group.forEach((a, i) => group.forEach((b, j) => {
      if (j > i && near(arrows.get(a)!, arrows.get(b)!)) parent[find(j)] = find(i);
    }));
    for (const root of new Set(group.map((_, i) => find(i)))) {
      const members = group.filter((_, i) => find(i) === root);
      members.forEach((move, i) => {
        const x = geo.xs[photo]! + (i - (members.length - 1) / 2) * GANTT_ARROW_SPREAD;
        arrows.set(move, build(move, x));
      });
    }
  }
  return moves.map((m) => arrows.get(m)!);
}

/** Dibuja las flechas de la hoja (halo blanco y línea INK), después de las barras y antes de los hitos. */
function drawGanttArrows(doc: jsPDF, arrows: readonly GanttArrow[]): void {
  for (const arrow of arrows) drawGanttArrow(doc, arrow.x, arrow.from, arrow.to, true);
}

/** Los hitos de una fila, encima de las barras, las flechas y el rayado. */
function drawGanttMarks(
  doc: jsPDF, gantt: PlanReportGantt, centers: readonly GanttMarkAt[], geo: GanttGeometry, cy: number,
): void {
  for (const { mark, cx } of centers) {
    drawGanttMilestone(doc, mark.kind, cx, cy, gantt.teams[mark.team]!.color, geo.mark);
  }
}

/** Un texto de motivo ya dibujado: sus x y los y de su tinta y de su fondo. */
interface GanttUnder {
  readonly left: number;
  readonly right: number;
  readonly inkTop: number;
  readonly inkBottom: number;
  readonly backTop: number;
  readonly backBottom: number;
}

/** Dos textos se pisan si sus x quedan a menos de `GANTT_REASON_GAP` y el fondo de uno toca la tinta del otro. */
function ganttUnderClash(a: GanttUnder, b: GanttUnder): boolean {
  const near = a.left < b.right + GANTT_REASON_GAP && b.left < a.right + GANTT_REASON_GAP;
  const covers = (x: GanttUnder, y: GanttUnder): boolean => x.backTop < y.inkBottom && y.inkTop < x.backBottom;
  return near && (covers(a, b) || covers(b, a));
}

/** Los obstáculos de una fila para un motivo: sus barras, ubicaciones que ya no sirven, «Libre» y hitos. */
function ganttRowObstacles(
  row: PlanReportGanttLocation, centers: readonly GanttMarkAt[], geo: GanttGeometry, cy: number,
): GanttBox[] {
  const bar = (from: number, to: number): GanttBox => (
    { x0: geo.xs[from]!, x1: geo.xs[to]!, y0: cy - geo.barH / 2, y1: cy + geo.barH / 2 });
  const marks = centers.map(({ cx }): GanttBox => (
    { x0: cx - geo.mark / 2, x1: cx + geo.mark / 2, y0: cy - geo.mark / 2, y1: cy + geo.mark / 2 }));
  return [
    ...row.stays.map((stay) => bar(stay.from, stay.to)), ...row.fates.map((fate) => bar(fate.from, fate.to)),
    ...row.free.map((free) => bar(free.from, free.to)), ...marks,
  ];
}

/** Lo que se sabe de la hoja para escribir los motivos: sus filas, hitos, flechas y hojas. */
interface GanttSheetContext {
  readonly gantt: PlanReportGantt;
  readonly first: number;
  readonly rows: readonly PlanReportGanttLocation[];
  readonly geo: GanttGeometry;
  readonly centers: readonly (readonly GanttMarkAt[])[];
  readonly arrows: readonly GanttArrow[];
  readonly slices: readonly (readonly [number, number])[];
}

/**
 * Los motivos de los traslados que salen de las filas de la hoja: cada uno pegado a la barra de origen, a la izquierda
 * de su flecha (la termina 1,2 mm antes) o, si saldría de `GANTT_X0`, a su derecha. Va bajo la barra si el traslado
 * baja y sobre ella si sube. Si el destino está en otra hoja y no hay flecha, prueba primero «motivo · destino en la
 * página N». Se omite, y se cuenta, si no cabe en la fila o si pisa una barra, un hito, una flecha o un motivo ya
 * dibujado (gana el que se dibujó antes). Devuelve cuántos se omitieron.
 */
function drawGanttReasons(doc: jsPDF, ctx: GanttSheetContext): number {
  const { gantt, first, rows, geo, centers, arrows, slices } = ctx;
  const size = ganttReasonFontSize(geo.rowH);
  const sizeMm = size * PT_MM;
  const drawn: GanttUnder[] = [];
  let omitted = 0;
  const moves = gantt.moves.filter((move) => move.from >= first && move.from < first + rows.length)
    .sort((a, b) => a.from - b.from || a.photo - b.photo || a.team - b.team);
  for (const move of moves) {
    if (move.reason === null) continue;
    const k = move.from - first;
    const top = geo.rowsTop + k * geo.rowH;
    const cy = top + geo.rowH / 2;
    const rowBottom = top + geo.rowH;
    const down = move.to >= move.from;
    const x = arrows.find((arrow) => arrow.move === move)?.x ?? geo.xs[move.photo]!;
    const page = 2 + slices.findIndex(([a, b]) => move.to >= a && move.to < b);
    const elsewhere = move.to < first || move.to >= first + rows.length;
    const texts = elsewhere ? [`${move.reason} · destino en la página ${page}`, move.reason] : [move.reason];
    const inkH = 0.93 * sizeMm;
    const inkTop = down ? cy + geo.barH / 2 + GANTT_REASON_BAR_GAP : cy - geo.barH / 2 - GANTT_REASON_BAR_GAP - inkH;
    const obstacles = [...ganttRowObstacles(rows[k]!, centers[k]!, geo, cy), ...arrows.map(ganttArrowSpan)];
    const fits = texts.map((text) => {
      const width = ganttTextWidth(doc, text, size);
      const leftSide = x - GANTT_REASON_SIDE - width;
      const left = leftSide >= GANTT_X0 ? leftSide : x + GANTT_REASON_SIDE;
      const inkBottom = inkTop + 0.93 * sizeMm;
      const box: GanttUnder = {
        left, right: left + width, inkTop, inkBottom, backTop: Math.max(inkTop - GANTT_BACK_MARGIN, top),
        backBottom: Math.min(inkBottom + GANTT_BACK_MARGIN, rowBottom),
      };
      const back: GanttBox = {
        x0: left - GANTT_BACK_MARGIN, x1: left + width + GANTT_BACK_MARGIN, y0: box.backTop, y1: box.backBottom,
      };
      const inside = inkTop >= top + 0.1 && inkBottom <= rowBottom - 0.1 && left >= GANTT_X0 && left + width <= W - M;
      const blocked = !inside || obstacles.some((obstacle) => ganttCut(back, obstacle))
        || drawn.some((other) => ganttUnderClash(box, other));
      return { text, left, box, back, blocked };
    });
    const chosen = fits.find((fit) => !fit.blocked);
    if (!chosen) {
      omitted++;
      continue;
    }
    drawn.push(chosen.box);
    doc.setFillColor(...(k % 2 === 0 ? GANTT_BAND : GANTT_WHITE));
    const { back } = chosen;
    doc.rect(back.x0, back.y0, back.x1 - back.x0, back.y1 - back.y0, "F");
    drawText(doc, chosen.text, chosen.left, inkTop + 0.72 * sizeMm, size, BODY);
  }
  return omitted;
}

/**
 * La etiqueta de un año, centrada en su tramo `[from, to]` y a la altura de las demás; se omite si no cabe con 2 mm de
 * aire. Devuelve si la dibujó.
 */
function drawGanttYearLabel(doc: jsPDF, label: string, from: number, to: number, geo: GanttGeometry): boolean {
  const width = ganttTextWidth(doc, label, GANTT_YEAR_SIZE);
  if (to - from < width + 2) return false;
  drawText(doc, label, (from + to) / 2 - width / 2, geo.rowsBottom + 4, GANTT_YEAR_SIZE, MUTED);
  return true;
}

/**
 * Una línea discontinua por cada 1 de enero, siempre; su etiqueta va bajo las filas, centrada en el tramo de su año
 * (del 1 de enero al 1 de enero siguiente, recortado al eje) y, antes de la primera línea, la del año anterior en el
 * tramo que va del inicio del eje a ella; se omite la que no cabe con 2 mm de aire. Devuelve cuántas dibujó.
 */
function drawGanttYears(doc: jsPDF, gantt: PlanReportGantt, geo: GanttGeometry): number {
  const xOfYear = (at: number): number => GANTT_X0 + at * (GANTT_X1 - GANTT_X0);
  let drawn = 0;
  const first = gantt.years[0];
  const before = first ? Number(first.label) - 1 : NaN;
  if (first && Number.isFinite(before) && drawGanttYearLabel(doc, String(before), GANTT_X0, xOfYear(first.at), geo)) {
    drawn++;
  }
  gantt.years.forEach((year, k) => {
    const x = xOfYear(year.at);
    doc.setDrawColor(GANTT_GRID);
    doc.setLineWidth(0.15);
    doc.setLineDashPattern([1, 1], 0);
    doc.line(x, geo.rowsTop, x, geo.rowsBottom);
    doc.setLineDashPattern([], 0);
    if (drawGanttYearLabel(doc, year.label, x, xOfYear(gantt.years[k + 1]?.at ?? 1), geo)) drawn++;
  });
  return drawn;
}


interface GanttLegendItem {
  readonly label: string;
  readonly draw: (doc: jsPDF, x: number, y: number) => void;
}

const ganttLegendSwatch = (color: string): GanttLegendItem["draw"] => (doc, x, y) => {
  doc.setFillColor(color);
  doc.rect(x, y - 3, 6, GANTT_LEGEND_BAR_H - 1.6, "F");
};

function legendBar(muted: boolean): GanttLegendItem["draw"] {
  return (doc, x, y) => {
    doc.saveGraphicsState();
    if (muted) doc.setGState(graphicsState(doc, GANTT_MUTED_OPACITY));
    doc.setFillColor(GANTT_LEGEND_GRAY);
    doc.rect(x, y - 3, 6, GANTT_LEGEND_BAR_H - 1.6, "F");
    doc.restoreGraphicsState();
  };
}

const legendMark = (kind: PlanGanttMilestoneKind): GanttLegendItem["draw"] =>
  (doc, x, y) => drawGanttMilestone(doc, kind, x + 3, y - 1.4, GANTT_LEGEND_INSTALL, GANTT_LEGEND_MARK);

const legendArrow: GanttLegendItem["draw"] = (doc, x, y) => drawGanttArrow(doc, x + 3, y - 3.8, y + 0.4, false);
const legendHatch: GanttLegendItem["draw"] = (doc, x, y) =>
  drawGanttHatch(doc, x, y - 3, 6, GANTT_LEGEND_BAR_H - 1.6);
const legendFree: GanttLegendItem["draw"] = (doc, x, y) =>
  drawGanttFreeBox(doc, x, y - 3, 6, GANTT_LEGEND_BAR_H - 1.6);

/** La leyenda: cada equipo del plan, las formas de los hitos y de los traslados, y lo que ya no sirve y lo libre. */
function ganttLegendItems(gantt: PlanReportGantt): GanttLegendItem[] {
  return [
    ...gantt.teams.map((team) => ({ label: team.label, draw: ganttLegendSwatch(team.color) })),
    { label: "Instalar", draw: legendMark("install") },
    { label: "Reubicar (antes de esa fecha)", draw: legendMark("relocate") },
    { label: "Traslado", draw: legendArrow },
    { label: "Retirar", draw: legendMark("retire") },
    { label: "Falta planificar la reubicación", draw: legendMark("pending") },
    { label: "Equipo en una ubicación que ya no sirve", draw: legendBar(true) },
    { label: "Ubicación que se dejó porque ya no servía", draw: legendHatch },
    { label: "Libre", draw: legendFree },
  ];
}

interface GanttLegendPlaced {
  readonly item: GanttLegendItem;
  readonly x: number;
  readonly line: number;
}

/** Las líneas de la leyenda: cada ítem en su línea y su x; pasa a otra línea si no cabe en la anterior. */
function ganttLegendLayout(doc: jsPDF, items: readonly GanttLegendItem[]): GanttLegendPlaced[] {
  const placed: GanttLegendPlaced[] = [];
  let x = M;
  let line = 0;
  for (const item of items) {
    const width = ganttTextWidth(doc, item.label, GANTT_LEGEND_SIZE);
    if (x + 8 + width > W - M && x > M) {
      x = M;
      line++;
    }
    placed.push({ item, x, line });
    x += 8 + width + 7;
  }
  return placed;
}

/**
 * Lo que dice bajo la leyenda, siempre en una línea: la remisión a la línea de tiempo (página `2 + hojas`) y a las
 * páginas de período y, delante, lo que no cupo en el gráfico («En el gráfico no cabe 1 motivo.»).
 */
function ganttReferral(omitted: number, pages: number): string {
  const referral = `El detalle de cada cambio está en la línea de tiempo (página ${2 + pages}) `
    + "y en la página de cada período.";
  if (omitted === 0) return referral;
  const verb = omitted === 1 ? "cabe" : "caben";
  return `En el gráfico no ${verb} ${omitted} ${omitted === 1 ? "motivo" : "motivos"}. ${referral}`;
}

/** El último y de la primera línea de la leyenda: más abajo no se puede, porque la remisión va 6 mm bajo la última. */
const ganttLegendFirstMax = (lines: number): number =>
  GANTT_PAGE_LAST_Y - GANTT_REFERRAL_GAP - (lines - 1) * GANTT_LEGEND_LINE;

/**
 * La leyenda justo bajo el gráfico, con las mismas formas, y la remisión seis milímetros bajo su última línea. La
 * última línea nunca pasa de `GANTT_PAGE_LAST_Y` y la letra no se encoge.
 */
function drawGanttLegend(
  doc: jsPDF, geo: GanttGeometry, placed: readonly GanttLegendPlaced[], hasYears: boolean, omitted: number,
  pages: number,
): void {
  const lines = placed.length ? placed[placed.length - 1]!.line + 1 : 1;
  const wanted = geo.rowsBottom + (hasYears ? GANTT_LEGEND_GAP_YEARS : GANTT_LEGEND_GAP);
  const first = Math.min(wanted, ganttLegendFirstMax(lines));
  for (const { item, x, line } of placed) {
    const y = first + line * GANTT_LEGEND_LINE;
    item.draw(doc, x, y);
    drawText(doc, item.label, x + 8, y, GANTT_LEGEND_SIZE, BODY);
  }
  const below = first + (lines - 1) * GANTT_LEGEND_LINE + GANTT_REFERRAL_GAP;
  drawText(doc, ganttReferral(omitted, pages), M, below, 9, BODY);
}

/** Avisa cuántos períodos quedaron sin rótulo; sus nombres y fechas siguen en la línea de tiempo. */
function drawGanttOmittedNote(doc: jsPDF, omitted: number): void {
  const text = omitted === 1
    ? "Un período quedó sin rótulo por falta de espacio; su nombre y su fecha están en la línea de tiempo."
    : `${omitted} períodos quedaron sin rótulo por falta de espacio; sus nombres y fechas están en la línea de tiempo.`;
  const note = fitText(doc, text, 8, W - 2 * M, "normal", GANTT_TEXT_MIN, ganttTextWidth);
  drawText(doc, note.text, M, GANTT_OMITTED_NOTE_Y, note.size, MUTED);
}

/** Una hoja de la carta: de la fila `from` (inclusive) a la `to` (exclusive). */
function drawGanttSheet(
  doc: jsPDF, gantt: PlanReportGantt, axis: GanttAxis, sheet: number, slices: readonly (readonly [number, number])[],
  legend: readonly GanttLegendPlaced[],
): void {
  const [from, to] = slices[sheet]!;
  const rows = gantt.locations.slice(from, to);
  doc.addPage();
  drawHeading(doc, sheet === 0 ? "Carta Gantt de los equipos" : "Carta Gantt de los equipos (continuación)");
  const note = fitText(doc, gantt.note, 9, W - 2 * M, "normal", GANTT_TEXT_MIN, ganttTextWidth);
  drawText(doc, note.text, M, GANTT_NOTE_Y, note.size, MUTED);
  const hasYears = gantt.years.length > 0;
  const lines = legend.length ? legend[legend.length - 1]!.line + 1 : 1;
  const bottomMax = ganttLegendFirstMax(lines) - (hasYears ? GANTT_LEGEND_GAP_YEARS : GANTT_LEGEND_GAP);
  const geo = ganttSheetGeometry(axis, rows, bottomMax);
  const unlabeled = drawGanttPhotoLabels(doc, gantt, axis);
  if (unlabeled > 0) drawGanttOmittedNote(doc, unlabeled);
  let omitted = 0;
  if (rows.length === 0) {
    drawText(doc, GANTT_EMPTY_TEXT, M, geo.rowsTop + 7, 10, BODY);
  } else {
    const cyOf = (k: number): number => geo.rowsTop + k * geo.rowH + geo.rowH / 2;
    const centers = rows.map((row) => ganttMarkCenters(row, geo.xs, geo.mark));
    const arrows = ganttArrows(gantt, from, rows.length, geo);
    drawGanttGrid(doc, rows.length, geo);
    drawGanttYears(doc, gantt, geo);
    // Orden de dibujo: barras, rayado y «Libre», flechas, hitos y, al final, los textos (con su parche).
    rows.forEach((row, k) => row.stays.forEach((stay) => (
      drawGanttStayFill(doc, stay, gantt.teams[stay.team]!, geo, cyOf(k)))));
    rows.forEach((row, k) => {
      for (const fate of row.fates) {
        const [x1, x2] = [geo.xs[fate.from]!, geo.xs[fate.to]!];
        drawGanttHatch(doc, x1, cyOf(k) - geo.barH / 2, x2 - x1, geo.barH);
      }
      for (const free of row.free) {
        const [x1, x2] = [geo.xs[free.from]!, geo.xs[free.to]!];
        drawGanttFreeBox(doc, x1, cyOf(k) - geo.barH / 2, x2 - x1, geo.barH);
      }
    });
    drawGanttArrows(doc, arrows);
    rows.forEach((_, k) => drawGanttMarks(doc, gantt, centers[k]!, geo, cyOf(k)));
    rows.forEach((row, k) => {
      drawGanttRowLabel(doc, row, cyOf(k), geo.rowH);
      for (const stay of row.stays) drawGanttStayText(doc, stay, gantt.teams[stay.team]!, centers[k]!, geo, cyOf(k));
      for (const fate of row.fates) drawGanttFateText(doc, fate, centers[k]!, geo, cyOf(k));
      for (const free of row.free) drawGanttFreeText(doc, free, centers[k]!, geo, cyOf(k));
    });
    omitted = drawGanttReasons(doc, { gantt, first: from, rows, geo, centers, arrows, slices });
  }
  drawGanttLegend(doc, geo, legend, hasYears, omitted, gantt.pages);
}

/** 2. Carta Gantt de los equipos: una hoja por cada página de `gantt.pages`. */
function drawGanttPages(doc: jsPDF, model: PlanReportModel): void {
  const { gantt } = model;
  const axis = ganttAxis(doc, gantt);
  const legend = ganttLegendLayout(doc, ganttLegendItems(gantt));
  const slices = ganttPageSlices(gantt.locations.length, gantt.pages);
  slices.forEach((_, sheet) => drawGanttSheet(doc, gantt, axis, sheet, slices, legend));
}

/** 3. Línea de tiempo de instalaciones y reubicaciones. */
function drawTimelinePage(doc: jsPDF, model: PlanReportModel): void {
  doc.addPage();
  drawHeading(doc, "Línea de tiempo de instalaciones y reubicaciones");
  drawTimelineTable(doc, model);
  let y = tableEnd(doc) + 9;
  drawText(doc, "Qué pasa y cuándo", M, y, 11, INK, "bold");
  y += 7;
  const step = 5;
  const lastY = 190;
  const lines = eventLines(doc, model.timeline.events, W - 2 * M);
  const capacity = Math.max(1, Math.floor((lastY - y) / step) + 1);
  const shown = lines.length > capacity ? lines.slice(0, capacity - 1) : lines;
  for (const line of shown) {
    drawRich(doc, line, M, y, 9);
    y += step;
  }
  if (shown.length < lines.length) {
    const hidden = lines.length - shown.length;
    const noun = hidden === 1 ? "línea" : "líneas";
    drawText(doc, `Hay ${hidden} ${noun} de eventos más; el detalle completo está en el CSV del plan.`, M, y, 9, MUTED);
  }
}

const PERIOD_X0 = 160;
const PERIOD_COLS = [19, 36, 14, 14, 19, 21];
const PERIOD_HEAD = ["Equipo", "Estado", "Este", "Norte", "Cobertura útil", "Cambio desde la instalación"];

function periodRowCells(row: PlanReportPeriod["rows"][number]): string[] {
  const state = row.warning
    ? `${winAnsiText(row.statusText)}\n${clip(winAnsiText(row.warning), 60)}`
    : winAnsiText(row.statusText);
  const noData = row.status === "NOT_INSTALLED";
  return [
    row.label,
    state,
    row.position ? formatPlanCoord(row.position.x) : "Sin datos",
    row.position ? formatPlanCoord(row.position.y) : "Sin datos",
    noData ? "Sin datos" : formatPlanPct(row.usefulPct),
    noData ? "Sin datos" : formatPlanPoints(row.lossPts),
  ];
}

function drawPeriodTable(doc: jsPDF, period: PlanReportPeriod): void {
  const x0 = PERIOD_X0;
  const first = { cellPadding: { top: 1.2, bottom: 1.2, left: 4.2, right: 1.2 } };
  const margin = { left: x0, right: W - x0 - PERIOD_COLS.reduce((a, b) => a + b, 0), bottom: 15 };
  autoTable(doc, {
    ...tableStyle(8, 1.2),
    startY: 28,
    margin,
    head: [PERIOD_HEAD],
    body: period.rows.map(periodRowCells),
    columnStyles: Object.fromEntries(PERIOD_COLS.map((w, i) => [i, { cellWidth: w, ...(i === 0 ? first : {}) }])),
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 0) return;
      doc.setFillColor(period.rows[data.row.index]!.color);
      doc.rect(data.cell.x + 1, data.cell.y + 1.6, 2, 2, "F");
    },
  });
}

/** Línea de la leyenda del mapa: `cursor.y` baja 5 mm por cada una. */
interface LegendCursor {
  y: number;
}

function legendSwatch(doc: jsPDF, cursor: LegendCursor, color: string, label: string): void {
  doc.setFillColor(color);
  doc.rect(PERIOD_X0, cursor.y - 2.6, 3.4, 3.4, "F");
  drawText(doc, label, PERIOD_X0 + 5, cursor.y, 8);
  cursor.y += 5;
}

function legendPin(doc: jsPDF, cursor: LegendCursor, muted: boolean, label: string): void {
  doc.saveGraphicsState();
  if (muted) doc.setGState(graphicsState(doc, 0.45));
  doc.setFillColor("#4b5563");
  doc.setDrawColor("#ffffff");
  doc.setLineWidth(0.3);
  doc.circle(PERIOD_X0 + 1.7, cursor.y - 0.9, 1.7, "FD");
  doc.restoreGraphicsState();
  drawText(doc, label, PERIOD_X0 + 5, cursor.y, 8);
  cursor.y += 5;
}

function drawLegend(doc: jsPDF, period: PlanReportPeriod): void {
  const x0 = PERIOD_X0;
  const cursor: LegendCursor = { y: tableEnd(doc) + 8 };
  drawText(doc, "Cómo leer el mapa", x0, cursor.y, 9, INK, "bold");
  cursor.y += 5;
  BLUES.forEach((color, i) => legendSwatch(doc, cursor, color, BLUE_LABELS[i]!));
  legendPin(doc, cursor, false, "Equipo operativo");
  legendPin(doc, cursor, true, "Equipo cuya posición ya no sirve");
  const ly = cursor.y;
  doc.setDrawColor("#4b5563");
  doc.setLineWidth(0.6);
  doc.line(x0 + 0.2, ly - 2.6, x0 + 3.2, ly + 0.4);
  doc.line(x0 + 0.2, ly + 0.4, x0 + 3.2, ly - 2.6);
  drawText(doc, "Posición anterior que dejó de servir", x0 + 5, ly, 8);
  cursor.y += 5;
  if (period.area) {
    doc.setDrawColor("#2b2f36");
    doc.setLineWidth(0.35);
    doc.rect(x0 + 0.2, cursor.y - 2.6, 3, 3);
    drawText(doc, "Área a monitorear", x0 + 5, cursor.y, 8);
    cursor.y += 5;
  }
  const pct = formatPlanPct(period.union?.usefulPct);
  const useful = formatPlanHa(period.union?.usefulAreaM2);
  drawText(doc, `Cobertura útil de la red: ${pct} · ${useful}`, x0, cursor.y + 3, 9, INK, "bold");
}

/** 4. Una página por período. */
function drawPeriodPage(ctx: PdfContext, period: PlanReportPeriod): void {
  const { doc } = ctx;
  doc.addPage();
  drawHeading(doc, period.heading);
  drawMap(ctx, period, { x: M, y: 28, w: 144, h: 165 }, true);
  drawPeriodTable(doc, period);
  drawLegend(doc, period);
}

/** 5. Cifras por período. */
function drawFiguresPage(doc: jsPDF, model: PlanReportModel): void {
  doc.addPage();
  drawHeading(doc, "Cifras por período");
  autoTable(doc, {
    ...tableStyle(10, 2.6),
    startY: 31,
    head: [model.figures.head.map(winAnsiText)],
    body: model.figures.rows.map((row) => row.map(winAnsiText)),
    columnStyles: { 0: { cellWidth: 60, fontStyle: "bold" } },
  });
  drawText(doc, "La red es la unión de los equipos operativos de cada período.", M, tableEnd(doc) + 8, 9, MUTED);
}

/** Alto que ocupa el anexo con el tamaño dado (dibuja solo si `draw`). */
function annexLayout(doc: jsPDF, columns: PlanReportModel["annex"][number][][], size: number, draw: boolean): number {
  let worst = 0;
  columns.forEach((sections, c) => {
    const x = c === 0 ? M : 152;
    let ay = 34;
    for (const section of sections) {
      if (draw) drawText(doc, section.title, x, ay, 11, INK, "bold");
      ay += 7;
      for (const paragraph of section.paragraphs) {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(size);
        const wrapped: string[] = doc.splitTextToSize(winAnsiText(paragraph), 130);
        for (const line of wrapped) {
          if (draw) drawText(doc, line, x, ay, size);
          ay += size * 0.5;
        }
        ay += 2.5;
      }
      ay += 3;
    }
    worst = Math.max(worst, ay);
  });
  return worst;
}

/** 6. Anexo: el mayor tamaño (10, 9 u 8 pt) con el que cabe en la página. */
function drawAnnexPage(doc: jsPDF, model: PlanReportModel): void {
  doc.addPage();
  drawHeading(doc, "Anexo · Cómo leer el plan");
  const columns = [[model.annex[0]!, model.annex[1]!], [model.annex[2]!, model.annex[3]!]];
  const size = [10, 9, 8].find((candidate) => annexLayout(doc, columns, candidate, false) <= 192) ?? 8;
  annexLayout(doc, columns, size, true);
}

function drawFooters(doc: jsPDF): void {
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor("#d4d9e0");
    doc.setLineWidth(0.2);
    doc.line(M, H - 12, W - M, H - 12);
    drawText(doc, "Uso interno: contiene coordenadas de ubicación", M, H - 7, 8, MUTED);
    drawText(doc, `Página ${i} de ${pages}`, W - 34, H - 7, 8, MUTED);
  }
}

export function generatePlanReportPdf(model: PlanReportModel, opts: PlanPdfOptions = {}): Blob {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: false });
  const ctx: PdfContext = { doc, render: opts.render ?? renderReportRaster, rasters: new Map() };
  drawCover(ctx, model);
  drawGanttPages(doc, model);
  drawTimelinePage(doc, model);
  for (const period of model.periods) drawPeriodPage(ctx, period);
  drawFiguresPage(doc, model);
  drawAnnexPage(doc, model);
  drawFooters(doc);
  return doc.output("blob");
}
