// PERMISO ESPECIAL: un permiso que se aplica igual que una licencia medica
// (dias corridos, bloquea el dia, se cubre con reemplazo) pero que lleva un
// NOMBRE escrito por el supervisor: "Permiso Maternal", "Permiso por
// Matrimonio", "Permiso por Fallecimiento"...
//
// Se guarda en el mapa de ausencias como { type: "special_leave", detail }.
// El tipo decide como se comporta (igual que la licencia en reglas, horas y
// coberturas); el `detail` es solo el nombre que se muestra en el calendario,
// los detalles y los reportes. Por eso cada dia lleva su propio `detail`: un
// dia leido suelto (reporte, timeline) no tiene que buscar el resto del bloque.
//
// Modulo puro (sin almacenamiento): lo usan el motor de reglas y el servidor.
// La lista de nombres guardados vive en specialLeavePresets.js.

import { motiveKey } from "./motives.js";

export const SPECIAL_LEAVE_TYPE = "special_leave";
export const SPECIAL_LEAVE_DEFAULT_LABEL = "Permiso Especial";
export const SPECIAL_LEAVE_SHORT_LABEL = "PE";
export const SPECIAL_LEAVE_PRESETS_KEY = "specialLeaveNamePresets";
export const DEFAULT_SPECIAL_LEAVE_PRESETS = [
    "Permiso Maternal",
    "Permiso Paternal",
    "Permiso por Matrimonio",
    "Permiso por Fallecimiento"
];

const MAX_DETAIL_LENGTH = 120;
const MAX_PRESETS = 40;

/** El nombre limpio (sin espacios de mas y con tope de largo). */
export function normalizeSpecialLeaveDetail(value) {
    return String(value ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_DETAIL_LENGTH);
}

/** El nombre guardado en una ausencia, o "" si no es permiso especial o no tiene. */
export function specialLeaveDetail(absence) {
    if (!absence || typeof absence !== "object") return "";
    if (String(absence.type || "") !== SPECIAL_LEAVE_TYPE) return "";

    return normalizeSpecialLeaveDetail(absence.detail);
}

/** Lo que se muestra: el nombre, o "Permiso Especial" si quedo sin nombre. */
export function specialLeaveLabel(absence) {
    return specialLeaveDetail(absence) || SPECIAL_LEAVE_DEFAULT_LABEL;
}

export function isSpecialLeaveAbsence(absence) {
    if (!absence) return false;
    if (typeof absence === "string") return absence === SPECIAL_LEAVE_TYPE;

    return String(absence.type || "") === SPECIAL_LEAVE_TYPE;
}

/** Lista sin repetidos escritos distinto ("permiso maternal" = "Permiso Maternal"). */
export function normalizeSpecialLeavePresets(values) {
    const source = Array.isArray(values)
        ? values
        : String(values ?? "").split(/\r?\n|;/);
    const seen = new Set();
    const result = [];

    source.forEach(raw => {
        const text = normalizeSpecialLeaveDetail(raw);
        const key = motiveKey(text);

        if (!text || seen.has(key)) return;

        seen.add(key);
        result.push(text);
    });

    return result.slice(0, MAX_PRESETS);
}

/**
 * El nombre que se guarda: si ya existe en la lista escrito de otra forma
 * ("permiso por matrimonio"), se usa la forma de la lista para no abrir una
 * variante nueva en los reportes.
 */
export function canonicalSpecialLeaveDetail(value, presets = []) {
    const text = normalizeSpecialLeaveDetail(value);

    if (!text) return "";

    const key = motiveKey(text);

    return presets.find(preset => motiveKey(preset) === key) || text;
}
