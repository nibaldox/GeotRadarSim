/**
 * Textos y formatos compartidos del riesgo de interferencia (E4, E7). Módulo puro: lo importan la UI, el PDF y el
 * CSV, y nadie escribe un `fmt*` propio. Importa solo tipos.
 *
 * Todo valor nulo o no finito da «Sin datos»: ningún texto contiene `NaN` ni `Infinity`. Cada superficie conserva
 * su separador decimal (UI y CSV «.», PDF «,»), que llega como parámetro; el redondeo es uno solo (`toFixed(2)`).
 */

import type { RadarBand } from "../types/api";
import type { InterferenceLevel, InterferencePair, InterferenceWhich } from "./interference";

export type DecimalSeparator = "." | ",";

export interface InterferenceScopeCounts {
  readonly scope: "anchor" | "all";
  /** Todos los radares de la llamada, incluidos los omitidos. */
  readonly radars: number;
  readonly pairs: number;
  readonly omittedSamePosition: number;
}

const NO_DATA = "Sin datos";
const SQUARE_METERS_PER_HECTARE = 10_000;
/** E8: un área positiva que redondea a 0.00 se muestra como «menos de 0.01 ha», nunca «0.00 ha». */
const SMALLEST_HECTARES = "0.01";

export function interferenceLevelLabel(level: InterferenceLevel): string {
  switch (level) {
    case "alto":
      return "Riesgo alto";
    case "medio":
      return "Riesgo medio";
    case "bajo":
      return "Riesgo bajo";
    case "sin-riesgo":
      return "Sin riesgo identificado";
    default:
      return NO_DATA;
  }
}

export function interferenceLevelCsv(level: InterferenceLevel): string {
  switch (level) {
    case "alto":
      return "alto";
    case "medio":
      return "medio";
    case "bajo":
      return "bajo";
    case "sin-riesgo":
      return "sin riesgo identificado";
    default:
      return "sin datos";
  }
}

/** Distancia 3D en metros enteros. */
export function formatInterferenceDistance(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters)) return NO_DATA;
  return `${Math.round(meters)} m`;
}

/** Hectáreas con 2 decimales y el separador de la superficie; solo el área exactamente 0 da 0.00. */
export function formatSharedHectares(areaM2: number | null, decimal: DecimalSeparator): string {
  if (areaM2 === null || !Number.isFinite(areaM2)) return NO_DATA;
  const hectares = (areaM2 / SQUARE_METERS_PER_HECTARE).toFixed(2);
  const text = areaM2 > 0 && Number(hectares) === 0 ? `menos de ${SMALLEST_HECTARES}` : hectares;
  return `${decimal === "," ? text.replace(".", ",") : text} ha`;
}

function bandText(band: RadarBand | null): string {
  return band === null ? NO_DATA : band;
}

function sameBandPrefix(pair: InterferencePair): string {
  return `Misma banda (${bandText(pair.bandA)})`;
}

function whichLabel(which: InterferenceWhich, labelA: string, labelB: string): string | null {
  if (which === "a") return labelA;
  if (which === "b") return labelB;
  return null;
}

function bandNotSpecifiedText(which: InterferenceWhich, labelA: string, labelB: string): string {
  const label = whichLabel(which, labelA, labelB);
  if (label === null) return "Ninguno de los dos perfiles tiene banda especificada";
  return `La banda de ${label} no está especificada`;
}

function outsideText(which: InterferenceWhich, labelA: string, labelB: string): string {
  const label = whichLabel(which, labelA, labelB);
  if (label === null) return `${labelA} y ${labelB} están fuera del terreno o sobre un hueco`;
  return `${label} está fuera del terreno o sobre un hueco`;
}

function belowGroundText(which: InterferenceWhich, labelA: string, labelB: string): string {
  const label = whichLabel(which, labelA, labelB);
  if (label === null) return `La cota de ${labelA} y la de ${labelB} quedan bajo el terreno`;
  return `La cota de ${label} queda bajo el terreno`;
}

function geometryText(
  pair: InterferencePair,
  labelA: string,
  labelB: string,
  decimal: DecimalSeparator,
): string {
  const reason = pair.reason;
  if (reason.kind !== "geometria") return NO_DATA;
  const prefix = sameBandPrefix(pair);
  if (pair.level === "alto") return `${prefix}; se ven entre sí y cada uno está en el sector del otro`;
  if (pair.level === "medio") {
    const [pointing, pointed] = reason.aPointsAtB ? [labelA, labelB] : [labelB, labelA];
    return `${prefix}; se ven entre sí y solo ${pointing} apunta a ${pointed}`;
  }
  if (pair.level === "bajo") {
    if (reason.lineOfSight) return `${prefix}; se ven entre sí, pero ninguno apunta al otro`;
    const hectares = formatSharedHectares(reason.sharedAreaM2, decimal);
    return `${prefix}; hay terreno entre las antenas; comparten ${hectares} de pared visible`;
  }
  if (pair.level === "sin-riesgo") return `${prefix}; hay terreno entre las antenas y no ven pared en común`;
  return NO_DATA;
}

/** El motivo del par, con las etiquetas de los dos radares y el separador decimal de la superficie. */
export function interferenceReasonText(
  pair: InterferencePair,
  labelA: string,
  labelB: string,
  decimal: DecimalSeparator,
): string {
  const reason = pair.reason;
  switch (reason.kind) {
    case "geometria":
      return geometryText(pair, labelA, labelB, decimal);
    case "bandas-distintas":
      return `Bandas distintas (${bandText(reason.bandA)} y ${bandText(reason.bandB)})`;
    case "banda-sin-especificar":
      return bandNotSpecifiedText(reason.which, labelA, labelB);
    case "banda-otra":
      return "Los dos perfiles tienen banda «otra»: no se sabe si coinciden";
    case "sin-parametros":
      return "Análisis anterior a esta versión: vuelve a calcularlo";
    case "fuera-del-terreno":
      return outsideText(reason.which, labelA, labelB);
    case "bajo-el-terreno":
      return belowGroundText(reason.which, labelA, labelB);
    case "huecos":
      return "La línea entre las antenas cruza huecos del terreno";
    case "sin-resultado":
      return "Falta el cálculo de cobertura de uno de los radares";
    default:
      return NO_DATA;
  }
}

function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

function omittedText(omitted: number): string {
  return omitted > 0 ? ` · ${omitted} en la misma posición, sin comparar` : "";
}

function anchorScopeText(others: number): string {
  if (others === 1) return "Frente a la otra entrada del historial, seleccionada o no";
  return `Frente a las otras ${others} entradas del historial, seleccionadas o no`;
}

/** El alcance de la comparación: contra el historial (1 seleccionada) o entre los seleccionados (≥ 2). */
export function interferenceScopeText(counts: InterferenceScopeCounts): string {
  const { scope, radars, pairs, omittedSamePosition } = counts;
  if (!isCount(radars) || !isCount(omittedSamePosition)) return NO_DATA;
  if (scope === "anchor") return anchorScopeText(Math.max(radars - 1, 0)) + omittedText(omittedSamePosition);
  if (!isCount(pairs)) return NO_DATA;
  const pairWord = pairs === 1 ? "par" : "pares";
  return `Entre los ${radars} radares seleccionados (${pairs} ${pairWord})${omittedText(omittedSamePosition)}`;
}
