// Nombres de PERMISO ESPECIAL guardados por la unidad, igual que los motivos
// de horas extras: lista compartida (modulo "turnos", ver firebaseStateModules)
// que el supervisor edita con el lapiz o a la que agrega un nombre al aplicar.

import { getJSON, setJSON } from "./persistence.js";
import { motiveKey } from "./motives.js";
import {
    DEFAULT_SPECIAL_LEAVE_PRESETS,
    SPECIAL_LEAVE_PRESETS_KEY,
    canonicalSpecialLeaveDetail,
    normalizeSpecialLeaveDetail,
    normalizeSpecialLeavePresets
} from "./specialLeave.js";

export function getSpecialLeavePresets() {
    return normalizeSpecialLeavePresets(
        getJSON(SPECIAL_LEAVE_PRESETS_KEY, DEFAULT_SPECIAL_LEAVE_PRESETS)
    );
}

export function saveSpecialLeavePresets(values) {
    setJSON(SPECIAL_LEAVE_PRESETS_KEY, normalizeSpecialLeavePresets(values));
}

/** El nombre con la forma de la lista si ya estaba escrito de otra manera. */
export function specialLeaveDetailToSave(value) {
    return canonicalSpecialLeaveDetail(value, getSpecialLeavePresets());
}

/** Agrega un nombre a la lista (al final) si no estaba. Devuelve si lo agrego. */
export function rememberSpecialLeaveDetail(value) {
    const text = normalizeSpecialLeaveDetail(value);

    if (!text) return false;

    const presets = getSpecialLeavePresets();
    const key = motiveKey(text);

    if (presets.some(preset => motiveKey(preset) === key)) return false;

    saveSpecialLeavePresets([...presets, text]);
    return true;
}
