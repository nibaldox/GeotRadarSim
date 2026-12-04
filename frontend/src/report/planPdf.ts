import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { zlibSync } from "fflate";
import { renderReportRaster } from "./reportRaster";
import type { PlanReportModel, PlanReportPeriod } from "./planReport";
import { formatPlanCoord, formatPlanHa, formatPlanPct, formatPlanPoints } from "./planReport";
import type { ReportMapTarget, ReportModel, ReportRaster } from "./types";

type RasterRenderer = (model: ReportModel, target: ReportMapTarget, opts?: { maxPx?: number }) => ReportRaster;
export interface PlanPdfOptions { render?: RasterRenderer }

const W = 297, H = 210, M = 12, INK = "#1f2a44", MUTED = "#6b7280", BODY = "#343c49";
/** Portada: mismo recuadro que el informe para reunión (`REPORT_COVER_SLOT`), sin importar el módulo 3D. */
const COVER_SLOT = Object.freeze({ x: 12, y: 7, width: 273, height: 119 });
const BLUES = ["#9ecae1", "#4292c6", "#08519c"];
const BLUE_LABELS = ["Visto por 1 equipo", "Visto por 2 equipos", "Visto por 3 equipos o más"];
const HONESTY = "Ayuda geométrica: no simula señal ni detección, y la sugerencia no garantiza la mejor posición.";

// Codifica el raster como PNG con fflate (no hay canvas en el cálculo); igual al de reportPdf.ts, que no lo exporta.
function png(raster: ReportRaster): Uint8Array {
  const { width, height, rgba } = raster;
  if (width < 1 || height < 1 || rgba.length !== width * height * 4) throw new Error("Raster inválido");
  const u32 = (n: number) => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]);
  const chunk = (name: string, data: Uint8Array) => {
    const type = new TextEncoder().encode(name), body = new Uint8Array(type.length + data.length);
    body.set(type); body.set(data, 4);
    let crc = 0xffffffff;
    for (const b of body) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    const out = new Uint8Array(body.length + 8);
    out.set(u32(data.length)); out.set(body, 4); out.set(u32((crc ^ 0xffffffff) >>> 0), body.length + 4);
    return out;
  };
  const ihdr = new Uint8Array(13);
  ihdr.set(u32(width)); ihdr.set(u32(height), 4); ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const pieces = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(pieces.reduce((a, b) => a + b.length, 0));
  let offset = 0;
  for (const part of pieces) { out.set(part, offset); offset += part.length; }
  return out;
}

// ---- Texto seguro para la tipografía estándar del PDF (WinAnsi / CP1252) ----
const WINANSI_EXTRA = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
const ASCII_FALLBACK: Readonly<Record<string, string>> = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "≠": "!=", "\u2212": "-" };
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
 * carácter fuera de WinAnsi sale como bytes basura. Un solo «?» por punto de código; el salto de línea de las celdas se conserva.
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

type Rect = { x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, c: Rect): boolean => a.x < c.x + c.w && c.x < a.x + a.w && a.y < c.y + c.h && c.y < a.y + a.h;

export function generatePlanReportPdf(model: PlanReportModel, opts: PlanPdfOptions = {}): Blob {
  const render = opts.render ?? renderReportRaster;
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: false });
  const graphicsState = (opacity: number) => new (doc.GState as unknown as new (options: { opacity: number }) => ReturnType<typeof doc.GState>)({ opacity });
  const text = (s: string, x: number, y: number, size = 10, color = BODY, style: "normal" | "bold" = "normal") => {
    doc.setFont("helvetica", style); doc.setFontSize(size); doc.setTextColor(color); doc.text(winAnsiText(s), x, y);
  };
  const width = (s: string, size: number, style: "normal" | "bold" = "normal"): number => {
    doc.setFont("helvetica", style); doc.setFontSize(size); return doc.getTextWidth(winAnsiText(s));
  };
  /** Mayor tamaño (nunca bajo `min` ≥ 8 pt) con el que el texto cabe en `maxW`. */
  const fit = (s: string, size: number, maxW: number, style: "normal" | "bold" = "normal", min = 11): number => {
    let current = size;
    while (current > min && width(s, current, style) > maxW) current -= 1;
    return current;
  };
  const heading = (s: string) => {
    text(s, M, 19, fit(s, 19, W - 2 * M, "bold"), INK, "bold");
    doc.setDrawColor("#cbd2dd"); doc.setLineWidth(0.2); doc.line(M, 23, W - M, 23);
  };
  /** Dibuja la «→» estructural con tres trazos, porque la tipografía estándar del PDF no tiene esa flecha. */
  const rich = (s: string, x: number, y: number, size: number, color = BODY, style: "normal" | "bold" = "normal"): number => {
    let cursor = x;
    const [head, tail] = splitArrow(s);
    const drawPart = (piece: string) => {
      const part = piece.trim();
      if (part) { text(part, cursor, y, size, color, style); cursor += width(part, size, style); }
    };
    drawPart(head);
    if (tail !== null) {
      const mid = y - size * 0.125, tailX = cursor + 1.2, tip = tailX + 4;
      doc.setDrawColor(color); doc.setLineWidth(0.3);
      doc.line(tailX, mid, tip, mid); doc.line(tip - 1.2, mid - 0.9, tip, mid); doc.line(tip - 1.2, mid + 0.9, tip, mid);
      cursor = tip + 1.6;
      drawPart(tail);
    }
    return cursor;
  };
  const richWidth = (s: string, size: number, style: "normal" | "bold" = "normal"): number => {
    const [head, tail] = splitArrow(s);
    return width(head.trim(), size, style) + (tail === null ? 0 : 6.8 + width(tail.trim(), size, style));
  };

  // Un raster y un PNG por período; la portada reutiliza el del primero.
  const rasters = new Map<number, { raster: ReportRaster; bytes: Uint8Array }>();
  const rasterOf = (period: PlanReportPeriod) => {
    let entry = rasters.get(period.index);
    if (!entry) { const raster = render(period.map, { kind: "union" }); entry = { raster, bytes: png(raster) }; rasters.set(period.index, entry); }
    return entry;
  };

  /** Mapa del período: sombreado + unión en azules, contorno del área, × anteriores, pines con placa, escala y norte. */
  const drawMap = (period: PlanReportPeriod, x: number, y: number, w: number, h: number, top = false) => {
    const { raster: r, bytes } = rasterOf(period), b = period.map.terrain.bounds;
    const northLabels = [`N ${wholeNumber(b.max_y)}`, `N ${wholeNumber(b.min_y)}`];
    const left = Math.max(...northLabels.map((label) => width(label, 8))) + 3;
    const scale = Math.min((w - left) / r.width, (h - 8) / r.height), iw = r.width * scale, ih = r.height * scale;
    const ix = x + left + (w - left - iw) / 2, iy = top ? y + 2 : y + 2 + (h - 8 - ih) / 2;
    doc.addImage(bytes, "PNG", ix, iy, iw, ih, `mapa-${period.index}`, "FAST");
    const point = (px: number, py: number) => { const p = r.worldToPx(px, py); return { x: ix + p.px * scale, y: iy + p.py * scale }; };
    if (period.area && period.area.length > 1) {
      const vs = period.area;
      doc.setDrawColor("#2b2f36"); doc.setLineWidth(0.35);
      vs.forEach((v, i) => { const a = point(v.x, v.y), next = vs[(i + 1) % vs.length]!, c = point(next.x, next.y); doc.line(a.x, a.y, c.x, c.y); });
    }
    for (const cross of period.crosses) {
      const p = point(cross.x, cross.y);
      for (const [color, lineWidth] of [["#ffffff", 1.3], ["#4b5563", 0.6]] as const) {
        doc.setDrawColor(color); doc.setLineWidth(lineWidth);
        doc.line(p.x - 1.7, p.y - 1.7, p.x + 1.7, p.y + 1.7); doc.line(p.x - 1.7, p.y + 1.7, p.x + 1.7, p.y - 1.7);
      }
    }
    // Escala 1-2-5: se reserva su zona, igual que la del norte, para que ninguna placa la pise.
    const worldWidth = iw / scale * r.metersPerPx;
    const exponent = Math.floor(Math.log10(worldWidth * 0.2));
    const candidates = [-1, 0, 1].flatMap((k) => [1, 2, 5].map((n) => n * 10 ** (exponent + k)));
    const inRange = candidates.filter((n) => n >= worldWidth * 0.15 && n <= worldWidth * 0.25);
    const length = (inRange.length ? inRange : candidates).reduce((best, n) => Math.abs(n / worldWidth - 0.2) < Math.abs(best / worldWidth - 0.2) ? n : best);
    const bar = length / r.metersPerPx * scale;
    const scaleLabel = `${length >= 1 ? String(Math.round(length)) : String(length).replace(".", ",")} m`;
    const obstacles: Rect[] = [
      { x: ix + 2, y: iy + ih - 9, w: Math.max(bar + 2, width(scaleLabel, 8) + 4), h: 8 }, { x: ix + iw - 18, y: iy + 1, w: 18, h: 11 }];
    // Pines con placa «Equipo n»: la placa prueba derecha, izquierda, arriba y abajo hasta no tocar otra.
    const pinPoints = period.pins.map((pin) => ({ pin, p: point(pin.x, pin.y) }));
    for (const { pin, p } of pinPoints) {
      doc.saveGraphicsState();
      if (pin.muted) doc.setGState(graphicsState(0.45));
      doc.setFillColor(pin.color); doc.setDrawColor("#ffffff"); doc.setLineWidth(0.4); doc.circle(p.x, p.y, 2, "FD");
      doc.restoreGraphicsState();
    }
    const placards: Rect[] = [];
    const dots: Rect[] = pinPoints.map((q) => ({ x: q.p.x - 2.2, y: q.p.y - 2.2, w: 4.4, h: 4.4 }));
    for (const { pin, p } of pinPoints) {
      const tw = width(pin.label, 8, "bold");
      const place = (cx: number, cy: number) => {
        const lx = Math.max(ix + 0.7, Math.min(cx, ix + iw - tw - 0.7)), ly = Math.max(iy + 3.2, Math.min(cy, iy + ih - 1));
        return { lx, ly, rect: { x: lx - 0.7, y: ly - 3, w: tw + 1.4, h: 4 } };
      };
      const options = [place(p.x + 2.8, p.y - 1), place(p.x - 2.8 - tw, p.y - 1), place(p.x - tw / 2, p.y - 3.8), place(p.x - tw / 2, p.y + 6.2)];
      const chosen = options.find((c) => ![...obstacles, ...placards, ...dots].some((o) => overlaps(c.rect, o))) ?? options[0]!;
      placards.push(chosen.rect);
      doc.saveGraphicsState(); doc.setGState(graphicsState(0.85)); doc.setFillColor("#ffffff");
      doc.rect(chosen.rect.x, chosen.rect.y, chosen.rect.w, chosen.rect.h, "F"); doc.restoreGraphicsState();
      doc.setFillColor(pin.color); doc.rect(chosen.rect.x, chosen.rect.y, 0.7, chosen.rect.h, "F");
      text(pin.label, chosen.lx, chosen.ly, 8, INK, "bold");
    }
    doc.saveGraphicsState(); doc.setGState(graphicsState(0.85)); doc.setFillColor("#ffffff");
    doc.rect(ix + 2, iy + ih - 9, width(scaleLabel, 8) + 2, 4, "F"); doc.restoreGraphicsState();
    doc.setDrawColor(INK); doc.setLineWidth(0.5); doc.line(ix + 3, iy + ih - 4, ix + 3 + bar, iy + ih - 4);
    text(scaleLabel, ix + 3, iy + ih - 5.5, 8);
    text("Norte", ix + iw - 17, iy + 5, 8, INK, "bold");
    doc.line(ix + iw - 5, iy + 10, ix + iw - 5, iy + 3); doc.line(ix + iw - 5, iy + 3, ix + iw - 6.3, iy + 5); doc.line(ix + iw - 5, iy + 3, ix + iw - 3.7, iy + 5);
    // Marcas de coordenadas fuera del marco.
    doc.setDrawColor(INK); doc.setLineWidth(0.25);
    for (const tx of [ix, ix + iw]) doc.line(tx, iy + ih, tx, iy + ih + 1.2);
    for (const ty of [iy, iy + ih]) doc.line(ix - 1.2, ty, ix, ty);
    for (const [label, ty] of [[northLabels[0]!, iy + 2], [northLabels[1]!, iy + ih]] as const) text(label, ix - 2 - width(label, 8), ty, 8);
    const eastMin = `E ${wholeNumber(b.min_x)}`, eastMax = `E ${wholeNumber(b.max_x)}`;
    text(eastMin, ix, iy + ih + 5, 8); text(eastMax, ix + iw - width(eastMax, 8), iy + ih + 5, 8);
  };

  const tableStyle = (fontSize: number, padding: number) => ({
    margin: { left: M, right: M, bottom: 15 }, theme: "plain" as const,
    styles: { font: "helvetica", fontSize, cellPadding: padding, overflow: "linebreak" as const, textColor: [45, 53, 66] as [number, number, number] },
    headStyles: { fillColor: [31, 42, 68] as [number, number, number], textColor: 255, fontStyle: "bold" as const },
    alternateRowStyles: { fillColor: [245, 246, 248] as [number, number, number] },
  });
  const tableEnd = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // 1. Portada
  const first = model.periods[0]!;
  doc.setFillColor("#f5f6f8"); doc.rect(COVER_SLOT.x, COVER_SLOT.y, COVER_SLOT.width, COVER_SLOT.height, "F");
  drawMap(first, COVER_SLOT.x, COVER_SLOT.y, COVER_SLOT.width, COVER_SLOT.height - 3);
  text(model.title, M, 137, fit(model.title, 22, W - 2 * M, "bold", 14), INK, "bold");
  doc.setDrawColor("#406b98"); doc.setLineWidth(0.6); doc.line(M, 141, 75, 141);
  text(model.subtitle, M, 149, 10, MUTED);
  model.cover.figures.forEach(([value, label], i) => {
    let size = 18;
    while (size > 11 && richWidth(value, size, "bold") > 64) size -= 1;
    rich(value, M + i * 68, 168, size, INK, "bold");
    text(label, M + i * 68, 176, 9, MUTED);
  });
  text(HONESTY, M, 187, 9, MUTED);

  // 2. Línea de tiempo de instalaciones y reubicaciones
  doc.addPage(); heading("Línea de tiempo de instalaciones y reubicaciones");
  const fills: Record<string, [number, number, number]> = {
    Instalar: [219, 234, 254], Reubicar: [254, 243, 199], Minada: [254, 226, 226], Cubierta: [254, 226, 226],
    "Sin datos": [254, 226, 226], Fuera: [254, 226, 226], "Sin instalar": [235, 237, 240],
  };
  const labelWidth = 30, periodWidth = (W - 2 * M - labelWidth) / Math.max(1, model.periods.length);
  autoTable(doc, { ...tableStyle(10, 2.2), startY: 29, head: [model.timeline.head.map(winAnsiText)], body: model.timeline.rows.map((row) => row.cells.map(winAnsiText)),
    columnStyles: { 0: { cellWidth: labelWidth, fontStyle: "bold" }, ...Object.fromEntries(model.periods.map((_, i) => [i + 1, { cellWidth: periodWidth, halign: "center" as const }])) },
    didParseCell: (data) => {
      if (data.section !== "body" || data.column.index === 0) return;
      const fill = fills[String(data.cell.raw)];
      if (fill) data.cell.styles.fillColor = fill;
    },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 0) return;
      doc.setFillColor(model.timeline.rows[data.row.index]!.color);
      doc.rect(data.cell.x + 0.8, data.cell.y + 1.2, 1.2, Math.max(1, data.cell.height - 2.4), "F");
    } });
  let y = tableEnd() + 9;
  text("Qué pasa y cuándo", M, y, 11, INK, "bold"); y += 7;
  const step = 5, lastY = 190, wrapW = W - 2 * M;
  const lines: string[] = [];
  for (const event of model.timeline.events) {
    if (richWidth(event, 9) <= wrapW) { lines.push(event); continue; }
    const [head, tail] = splitArrow(event);
    const wrapped: string[] = doc.splitTextToSize(winAnsiText(head.trim()), wrapW);
    lines.push(...wrapped);
    if (tail !== null) lines.push(`→ ${tail.trim()}`);
  }
  if (!model.timeline.events.length) lines.push("No hay instalaciones ni reubicaciones que informar.");
  const capacity = Math.max(1, Math.floor((lastY - y) / step) + 1);
  const shown = lines.length > capacity ? lines.slice(0, capacity - 1) : lines;
  for (const line of shown) { rich(line, M, y, 9); y += step; }
  if (shown.length < lines.length) {
    const hidden = lines.length - shown.length;
    text(`Hay ${hidden} ${hidden === 1 ? "línea" : "líneas"} de eventos más; el detalle completo está en el CSV del plan.`, M, y, 9, MUTED);
  }

  // 3. Una página por período
  for (const period of model.periods) {
    doc.addPage(); heading(period.heading);
    drawMap(period, M, 28, 144, 165, true);
    const x0 = 160, colW = [19, 36, 14, 14, 19, 21];
    autoTable(doc, { ...tableStyle(8, 1.2), startY: 28, margin: { left: x0, right: W - x0 - colW.reduce((a, b) => a + b, 0), bottom: 15 },
      head: [["Equipo", "Estado", "Este", "Norte", "Cobertura útil", "Cambio desde la instalación"]],
      body: period.rows.map((row) => [row.label,
        row.warning ? `${winAnsiText(row.statusText)}\n${clip(winAnsiText(row.warning), 60)}` : winAnsiText(row.statusText),
        row.position ? formatPlanCoord(row.position.x) : "Sin datos", row.position ? formatPlanCoord(row.position.y) : "Sin datos",
        row.status === "NOT_INSTALLED" ? "Sin datos" : formatPlanPct(row.usefulPct),
        row.status === "NOT_INSTALLED" ? "Sin datos" : formatPlanPoints(row.lossPts)]),
      columnStyles: Object.fromEntries(colW.map((w, i) => [i, { cellWidth: w, ...(i === 0 ? { cellPadding: { top: 1.2, bottom: 1.2, left: 4.2, right: 1.2 } } : {}) }])),
      didDrawCell: (data) => {
        if (data.section !== "body" || data.column.index !== 0) return;
        doc.setFillColor(period.rows[data.row.index]!.color);
        doc.rect(data.cell.x + 1, data.cell.y + 1.6, 2, 2, "F");
      } });
    let ly = tableEnd() + 8;
    const swatch = (color: string, label: string) => { doc.setFillColor(color); doc.rect(x0, ly - 2.6, 3.4, 3.4, "F"); text(label, x0 + 5, ly, 8); ly += 5; };
    text("Cómo leer el mapa", x0, ly, 9, INK, "bold"); ly += 5;
    BLUES.forEach((color, i) => swatch(color, BLUE_LABELS[i]!));
    const pinSample = (muted: boolean, label: string) => {
      doc.saveGraphicsState(); if (muted) doc.setGState(graphicsState(0.45));
      doc.setFillColor("#4b5563"); doc.setDrawColor("#ffffff"); doc.setLineWidth(0.3); doc.circle(x0 + 1.7, ly - 0.9, 1.7, "FD"); doc.restoreGraphicsState();
      text(label, x0 + 5, ly, 8); ly += 5;
    };
    pinSample(false, "Equipo operativo");
    pinSample(true, "Equipo cuya posición ya no sirve");
    doc.setDrawColor("#4b5563"); doc.setLineWidth(0.6); doc.line(x0 + 0.2, ly - 2.6, x0 + 3.2, ly + 0.4); doc.line(x0 + 0.2, ly + 0.4, x0 + 3.2, ly - 2.6);
    text("Posición anterior que dejó de servir", x0 + 5, ly, 8); ly += 5;
    if (period.area) { doc.setDrawColor("#2b2f36"); doc.setLineWidth(0.35); doc.rect(x0 + 0.2, ly - 2.6, 3, 3); text("Área a monitorear", x0 + 5, ly, 8); ly += 5; }
    text(`Cobertura útil de la red: ${formatPlanPct(period.union?.usefulPct)} · ${formatPlanHa(period.union?.usefulAreaM2)}`, x0, ly + 3, 9, INK, "bold");
  }

  // 4. Cifras por período
  doc.addPage(); heading("Cifras por período");
  autoTable(doc, { ...tableStyle(10, 2.6), startY: 31, head: [model.figures.head.map(winAnsiText)], body: model.figures.rows.map((row) => row.map(winAnsiText)),
    columnStyles: { 0: { cellWidth: 60, fontStyle: "bold" } } });
  text("La red es la unión de los equipos operativos de cada período.", M, tableEnd() + 8, 9, MUTED);

  // 5. Anexo
  doc.addPage(); heading("Anexo · Cómo leer el plan");
  const columns = [[model.annex[0]!, model.annex[1]!], [model.annex[2]!, model.annex[3]!]];
  const layout = (size: number, draw: boolean): number => {
    let worst = 0;
    columns.forEach((sections, c) => {
      let ay = 34;
      for (const section of sections) {
        if (draw) text(section.title, c === 0 ? M : 152, ay, 11, INK, "bold");
        ay += 7;
        for (const paragraph of section.paragraphs) {
          doc.setFont("helvetica", "normal"); doc.setFontSize(size);
          const wrapped: string[] = doc.splitTextToSize(winAnsiText(paragraph), 130);
          for (const line of wrapped) { if (draw) text(line, c === 0 ? M : 152, ay, size); ay += size * 0.5; }
          ay += 2.5;
        }
        ay += 3;
      }
      worst = Math.max(worst, ay);
    });
    return worst;
  };
  layout([10, 9, 8].find((size) => layout(size, false) <= 192) ?? 8, true);

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setDrawColor("#d4d9e0"); doc.setLineWidth(0.2); doc.line(M, H - 12, W - M, H - 12);
    text("Uso interno: contiene coordenadas de ubicación", M, H - 7, 8, MUTED);
    text(`Página ${i} de ${pages}`, W - 34, H - 7, 8, MUTED);
  }
  return doc.output("blob");
}
