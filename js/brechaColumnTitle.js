// El nombre de la columna de un cupo de la Brecha, visto desde el REGISTRO.
//
// En el Calendario Mensual, quien cubre un cupo se dibuja en una columna por
// cupo ("Brecha Renuncia Camila Norambuena"), y el supervisor puede renombrarla.
// Ese nombre es la justificacion de las horas extras de quien la cubre: lo
// muestran el detalle del turno extra, el reporte de horas y los anexos.
//
// El registro conserva su `reason` ("Completar rotativa de ... del grupo X"):
// es lo que lo deja con los titulares y lo que descuenta el cupo
// (isRotaGapMotive, staffing.js). Aqui solo se TRADUCE para mostrar.
//
// Solo se usan los nombres guardados. El nombre automatico ("Brecha turno D –
// <quien se fue>") depende de hoy y cambiaria con el tiempo el texto de un
// anexo ya impreso; sin nombre guardado se muestra el motivo de siempre.
//
// Sin DOM: viaja al motor del servidor (Anexo 2 de la PWA).

import { getJSON } from "./persistence.js";
import { getProfiles, getReplacements } from "./storage.js";

export const BRECHA_TITLE_KEY = "monthlyCalendarBrechaTitle";

// Los mismos tramos que usa el Calendario Mensual (CODE_SLOTS).
const CODE_SLOTS = {
    L: ["day"],
    HM: ["day"],
    HT: ["day"],
    D: ["day"],
    N: ["night"],
    "D+N": ["day", "night"],
    "24": ["day", "night"],
    "18": ["day", "night"]
};

const EXTRA_SOURCES = new Set(["manual_extra", "rota_gap"]);

export function isBrechaCupoRecord(record) {
    return Boolean(record) &&
        !record.canceled &&
        !record.replaced &&
        /^Completar rotativa de /i.test(String(record.reason || "").trim());
}

export function brechaGroupOfReason(reason) {
    return String(reason || "").trim().match(/del grupo\s+(\S+)\s*$/i)?.[1] || "";
}

// La pestana del Calendario Mensual en la que se dibuja: la profesion, o el
// estamento si no la tiene (mismo criterio que groupKeyFor de monthlyCalendar).
export function brechaProfessionKey(profile) {
    const estamento = String(profile?.estamento || "Sin estamento").trim();
    const profession = String(profile?.profession || "").trim();

    return profession && !/^sin informaci/i.test(profession)
        ? profession
        : estamento;
}

export function storedBrechaTitles() {
    const stored = getJSON(BRECHA_TITLE_KEY, null);

    return stored?.titles && typeof stored.titles === "object" ? stored.titles : {};
}

/**
 * Las claves de columna (`profesion|tramo|grupo|indice`) en las que se dibuja el
 * registro. Ese dia, los del mismo grupo se reparten las columnas por nombre,
 * uno por cupo, igual que brechaColumnPeople.
 */
export function brechaColumnKeysForRecord(
    record,
    { records = getReplacements(), profiles = getProfiles() } = {}
) {
    if (!isBrechaCupoRecord(record)) return [];

    const group = brechaGroupOfReason(record.reason);
    const slots = CODE_SLOTS[String(record.turno || "")] || [];
    const profileByName = new Map(profiles.map(profile => [profile.name, profile]));
    const profession = brechaProfessionKey(profileByName.get(record.worker));

    return slots.map(slot => {
        const sameColumnGroup = records
            .filter(item =>
                isBrechaCupoRecord(item) &&
                (!item.source || EXTRA_SOURCES.has(item.source)) &&
                item.date === record.date &&
                brechaGroupOfReason(item.reason) === group &&
                (CODE_SLOTS[String(item.turno || "")] || []).includes(slot) &&
                brechaProfessionKey(profileByName.get(item.worker)) === profession
            )
            .map(item => String(item.worker || ""));
        const names = [...new Set(sameColumnGroup)]
            .sort((a, b) => a.localeCompare(b, "es"));
        const index = Math.max(0, names.indexOf(String(record.worker || "")));

        return `${profession}|${slot}|${group}|${index}`;
    });
}

/** El nombre guardado de su columna, o "" si no tiene. */
export function brechaColumnTitleForRecord(record, options = {}) {
    const titles = options.titles || storedBrechaTitles();

    for (const key of brechaColumnKeysForRecord(record, options)) {
        const title = String(titles[key] || "").replace(/\s+/g, " ").trim();

        if (title) return title;
    }

    return "";
}

/**
 * Lo que se lee como motivo de un turno extra: para un cupo de la Brecha con
 * columna renombrada, ESE nombre y nada mas (el comentario que se escribio al
 * cubrir el cupo no se agrega: el supervisor pidio que la justificacion sea el
 * titulo de la columna). En cualquier otro caso, `fallback`.
 */
export function brechaJustification(record, fallback = "", options = {}) {
    return brechaColumnTitleForRecord(record, options) || fallback;
}
