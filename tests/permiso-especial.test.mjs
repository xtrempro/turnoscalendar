// PERMISO ESPECIAL: un permiso que se aplica igual que una licencia medica
// (dias corridos, bloquea el dia, se cubre) pero que lleva un nombre escrito por
// el supervisor -"Permiso Maternal", "Permiso por Matrimonio"- que es el que
// aparece en el calendario, los detalles y los reportes. Los nombres usados se
// guardan en una lista de la unidad, igual que los motivos de horas extras.
//
// Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

class MemoryStorage {
    constructor() { this.values = new Map(); }
    get length() { return this.values.size; }
    clear() { this.values.clear(); }
    getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    removeItem(key) { this.values.delete(key); }
    setItem(key, value) { this.values.set(key, String(value)); }
}

globalThis.localStorage = new MemoryStorage();

const {
    SPECIAL_LEAVE_TYPE,
    canonicalSpecialLeaveDetail,
    normalizeSpecialLeaveDetail,
    normalizeSpecialLeavePresets,
    specialLeaveDetail,
    specialLeaveLabel
} = await import("../js/specialLeave.js");
const {
    getSpecialLeavePresets,
    rememberSpecialLeaveDetail,
    specialLeaveDetailToSave
} = await import("../js/specialLeavePresets.js");
const { obtenerLabelDia, puedeReemplazarAusencia } = await import("../js/rulesEngine.js");
const { PROTECTED_ABSENCE_TYPES, protectedLeaveKeys } = await import("../js/leaveProtection.js");
const { buildProfileLeaveHistory } = await import("../js/profileLeaveHistory.js");
const { REPLACEMENT_CONTRACT_LEAVE_TYPES } = await import("../js/replacementLeaveGrouping.js");
const { getLicenseTypeLabel } = await import("../js/labels.js");

const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const maternal = { type: "special_leave", previousType: "", detail: "Permiso Maternal" };

test("el nombre del permiso es lo que se muestra; sin nombre, 'Permiso Especial'", () => {
    assert.equal(SPECIAL_LEAVE_TYPE, "special_leave");
    assert.equal(specialLeaveLabel(maternal), "Permiso Maternal");
    assert.equal(specialLeaveDetail(maternal), "Permiso Maternal");
    assert.equal(specialLeaveLabel({ type: "special_leave" }), "Permiso Especial");
    // El detalle de otro tipo no se toma como nombre.
    assert.equal(specialLeaveDetail({ type: "license", detail: "x" }), "");
    assert.equal(normalizeSpecialLeaveDetail("  Permiso   por  Matrimonio "), "Permiso por Matrimonio");
    assert.equal(getLicenseTypeLabel("special_leave"), "Permiso Especial");
});

test("la lista de nombres no repite el mismo nombre escrito distinto", () => {
    assert.deepEqual(
        normalizeSpecialLeavePresets(["Permiso Maternal", "permiso  maternal", "", "Permiso Paternal"]),
        ["Permiso Maternal", "Permiso Paternal"]
    );
    assert.deepEqual(
        normalizeSpecialLeavePresets("Permiso por Matrimonio\nPermiso por Fallecimiento"),
        ["Permiso por Matrimonio", "Permiso por Fallecimiento"]
    );
    assert.equal(
        canonicalSpecialLeaveDetail("permiso por matrimonio", ["Permiso por Matrimonio"]),
        "Permiso por Matrimonio"
    );
});

test("guardar un nombre nuevo lo agrega a la lista una sola vez", () => {
    localStorage.clear();
    const inicial = getSpecialLeavePresets();

    assert.ok(inicial.includes("Permiso Maternal"));
    assert.equal(rememberSpecialLeaveDetail("Permiso por Cambio de Domicilio"), true);
    assert.equal(rememberSpecialLeaveDetail("permiso por cambio de domicilio"), false);
    assert.equal(getSpecialLeavePresets().at(-1), "Permiso por Cambio de Domicilio");
    assert.equal(getSpecialLeavePresets().length, inicial.length + 1);
    // Escrito distinto, se guarda con la forma de la lista.
    assert.equal(specialLeaveDetailToSave("PERMISO MATERNAL"), "Permiso Maternal");
});

test("se reemplaza con las licencias como una mas del grupo, no con el sin goce", () => {
    assert.equal(puedeReemplazarAusencia({ type: "license" }, "special_leave"), true);
    assert.equal(puedeReemplazarAusencia(maternal, "license"), true);
    assert.equal(puedeReemplazarAusencia(maternal, "professional_license"), true);
    assert.equal(puedeReemplazarAusencia({ type: "unpaid_leave" }, "special_leave"), false);
    assert.equal(puedeReemplazarAusencia(maternal, "unpaid_leave"), false);
});

test("en el calendario se marca PE", () => {
    const label = obtenerLabelDia("2026-0-5", 1, {}, {}, {}, { "2026-0-5": maternal }, () => "L");

    assert.equal(label, "PE");
});

test("una rotativa nueva no lo borra, igual que una licencia", () => {
    assert.ok(PROTECTED_ABSENCE_TYPES.has("special_leave"));

    const kept = protectedLeaveKeys(
        { absences: { "2026-11-20": maternal, "2026-11-21": maternal } },
        new Date(2026, 11, 10)
    );

    assert.deepEqual([...kept.absences].sort(), ["2026-11-20", "2026-11-21"]);
});

test("el historial del perfil lo nombra por su detalle y separa nombres distintos", () => {
    const matrimonio = { type: "special_leave", detail: "Permiso por Matrimonio" };
    const history = buildProfileLeaveHistory({
        profileName: "Trabajador Ficticio",
        year: 2026,
        absences: {
            "2026-2-2": maternal,
            "2026-2-3": maternal,
            "2026-2-4": matrimonio
        }
    });
    const labels = history.map(record => record.label).sort();

    assert.deepEqual(labels, ["Permiso Maternal", "Permiso por Matrimonio"]);
});

test("puede originar un contrato de reemplazo", () => {
    assert.equal(REPLACEMENT_CONTRACT_LEAVE_TYPES.special_leave, "Permiso Especial");
});

test("el boton va entre Devolucion de horas y Ausencia injustificada", async () => {
    const html = await read("index.html");
    const devolucion = html.indexOf('id="hoursReturnBtn"');
    const especial = html.indexOf('id="specialLeaveBtn"');
    const injustificada = html.indexOf('id="unjustifiedAbsenceBtn"');

    assert.ok(devolucion > 0 && devolucion < especial && especial < injustificada);
    assert.match(html, /<span>PERMISO ESPECIAL<\/span>/);
});

test("la lista de nombres se sincroniza con la unidad (modulo turnos)", async () => {
    const modules = await read("js/firebaseStateModules.js");

    assert.match(modules, /\["specialLeaveNamePresets", "turnos"\]/);
});

test("se pide el nombre ANTES de aplicar, y se guarda en cada dia del bloque", async () => {
    const main = await read("js/main.js");
    const engine = await read("js/leaveEngine.js");
    const monthly = await read("js/monthlyCalendar.js");
    const dialog = main.indexOf("openSpecialLeaveDetailDialog({");
    const apply = main.indexOf("await aplicarLicencia(", dialog);

    assert.ok(dialog > 0 && apply > dialog);
    assert.match(main, /activarSelectorLicencia\("special_leave"\)/);
    assert.match(engine, /if \(isSpecialLeave && !specialDetail\) \{\s*return false;/);
    assert.match(engine, /\.\.\.\(isSpecialLeave \? \{ detail: specialDetail \} : \{\}\)/);
    assert.match(monthly, /case "special_leave":\s*return aplicarLicencia\(date, amount, option\.value, \{ detail \}\)/);
});

test("se aplica como licencia: marcajes, coberturas y horas", async () => {
    const engine = await read("js/leaveEngine.js");
    const hours = await read("js/hoursEngine.js");
    const report = await read("js/hoursReport.js");
    const audit = await read("js/auditLog.js");

    assert.match(engine, /const licenseLike =\s*type === "license" \|\|\s*type === "professional_license" \|\|\s*isSpecialLeave;/);
    assert.match(engine, /cancelReplacements: licenseLike/);
    assert.match(hours, /absenceType === "special_leave"/);
    assert.match(report, /if \(type === "special_leave"\) return specialLeaveLabel\(absence\);/);
    assert.match(report, /absence\.type === "special_leave"\) &&/);
    // Anularlo desde el LOG lo quita y devuelve los marcajes, como a la licencia.
    assert.match(audit, /type === "special_leave" \|\|\s*type === "unpaid_leave" \|\|\s*type === "training" \|\|\s*type === "unjustified_absence"\s*\) \{\s*removedKeys = removeAbsenceBlock/);
});

test("las unidades enlazadas tambien lo ofrecen para contrato", async () => {
    const linked = await read("functions/linkedAbsenceSearch.js");

    assert.match(linked, /const ABSENCE_TYPES = \[[^\]]*"special_leave"/);
});
