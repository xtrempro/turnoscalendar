// PERMISO ESPECIAL: el nombre es parte de la identidad del permiso.
//
// Dos Permisos Especiales con distinto nombre sobre los mismos dias son dos
// permisos distintos (auditoria GPT 2026-12-12):
// - anular "Permiso A" desde el LOG no borra los dias que pasaron a "Permiso B";
// - cada uno tiene su propio memorandum (el de B no hereda el documento de A);
// - el historial del perfil no le atribuye a A un dia que ahora es B;
// - las opciones de contrato no juntan nombres distintos en una sola.
//
// Datos ficticios.
import test, { beforeEach } from "node:test";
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
// El memorandum actualiza la insignia del menu: basta un documento vacio.
globalThis.document = {
    addEventListener() {}, removeEventListener() {},
    body: { dataset: {}, classList: { add() {}, remove() {}, contains: () => false } },
    documentElement: { dataset: {}, classList: { add() {}, remove() {}, contains: () => false } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, dataset: {}, appendChild() {} })
};

const { getJSON } = await import("../js/persistence.js");
const { aplicarLicencia } = await import("../js/leaveEngine.js");
const { setCurrentProfile } = await import("../js/storage.js");
const { undoAuditLogEntry } = await import("../js/auditLog.js");
const { getMemos } = await import("../js/memos.js");
const { buildProfileLeaveHistory } = await import("../js/profileLeaveHistory.js");

const PERFIL = "Trabajador Ficticio";
const ENE = day => `2027-0-${day}`;
const inicio = new Date(2027, 0, 4);

const aplicar = (detail, date = inicio, days = 3) =>
    aplicarLicencia(date, days, "special_leave", { detail });
const ausencias = () => getJSON(`absences_${PERFIL}`, {});
const logDe = detail => getJSON("auditLog", [])
    .find(log => log.meta?.type === "special_leave" && log.meta?.detail === detail);

const { setJSON } = await import("../js/persistence.js");

// Anular avisa con eventos de ventana. Se define DESPUES de aplicar: con
// `window` presente, aplicarLicencia abre sus dialogos.
function enableEvents() {
    globalThis.window = { dispatchEvent: () => true };
    globalThis.CustomEvent = class {
        constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
    };
}

beforeEach(() => {
    delete globalThis.window;
    localStorage.clear();
    setJSON("profiles", [{ name: PERFIL, id: "ficticio", contractType: "Contrata" }]);
    setCurrentProfile(PERFIL);
});

test("sin nombre no se aplica", async () => {
    assert.equal(await aplicarLicencia(inicio, 3, "special_leave", {}), false);
    assert.equal(await aplicar("   "), false);
    assert.deepEqual(ausencias(), {});
});

test("anular el permiso anterior no borra el que lo reemplazo con otro nombre", async () => {
    assert.equal(await aplicar("Permiso A"), true);
    assert.equal(await aplicar("Permiso B"), true);

    enableEvents();
    await undoAuditLogEntry(logDe("Permiso A").id);

    const abs = ausencias();

    [4, 5, 6].forEach(day => {
        assert.equal(abs[ENE(day)]?.type, "special_leave", `dia ${day}`);
        assert.equal(abs[ENE(day)]?.detail, "Permiso B", `dia ${day}`);
    });

    // El de B si se anula.
    const result = await undoAuditLogEntry(logDe("Permiso B").id);

    assert.equal(result.ok, true);
    assert.deepEqual(ausencias(), {});
});

test("anular el permiso borra solo sus dias, no el del medio que cambio de nombre", async () => {
    assert.equal(await aplicar("Permiso A"), true);
    assert.equal(await aplicar("Permiso B", new Date(2027, 0, 5), 1), true);

    enableEvents();
    await undoAuditLogEntry(logDe("Permiso A").id);

    assert.deepEqual(Object.keys(ausencias()), [ENE(5)]);
    assert.equal(ausencias()[ENE(5)].detail, "Permiso B");
});

test("cada permiso con su nombre tiene su propio memorandum", async () => {
    assert.equal(await aplicar("Permiso A"), true);
    assert.equal(await aplicar("Permiso B"), true);

    const memos = getMemos().filter(memo => memo.leaveType === "special_leave");

    assert.equal(memos.length, 2);
    assert.deepEqual(memos.map(memo => memo.typeLabel).sort(), ["Permiso A", "Permiso B"]);
    assert.notEqual(memos[0].sourceId, memos[1].sourceId);
});

test("el historial atribuye cada dia al permiso que lleva su nombre", async () => {
    assert.equal(await aplicar("Permiso A"), true);
    assert.equal(await aplicar("Permiso B", new Date(2027, 0, 5), 1), true);

    const history = buildProfileLeaveHistory({
        profileName: PERFIL,
        year: 2027,
        absences: ausencias(),
        auditLogs: getJSON("auditLog", [])
    });
    const resumen = history
        .map(record => `${record.label}:${record.keys.join(",")}`)
        .sort();

    assert.deepEqual(resumen, [
        `Permiso A:${ENE(4)}`,
        `Permiso A:${ENE(6)}`,
        `Permiso B:${ENE(5)}`
    ]);
});

test("las opciones de contrato separan por nombre antes de agrupar fechas", async () => {
    const main = await readFile(new URL("../js/main.js", import.meta.url), "utf8");

    assert.match(main, /const detail = specialLeaveDetail\(absences\[key\]\);/);
    assert.match(main, /label: specialLeaveLabel\(absences\[detailKeys\[0\]\]\),\s*keys: detailKeys/);
});
