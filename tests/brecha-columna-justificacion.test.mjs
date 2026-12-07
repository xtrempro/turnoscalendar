// El nombre de la columna de un cupo de la Brecha (Calendario Mensual) es la
// justificacion de las horas extras de quien lo cubre: detalle del turno extra,
// reporte de horas y anexos. Datos ficticios.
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

const { setJSON } = await import("../js/persistence.js");
const {
    brechaColumnKeysForRecord,
    brechaColumnTitleForRecord,
    brechaJustification,
    isBrechaCupoRecord
} = await import("../js/brechaColumnTitle.js");
const { withCupoComment } = await import("../js/hoursReport.js");

const PROFESION = "Técnico en Imagenología";
const MOTIVO_D = "Completar rotativa de tecnologo ficticios del grupo D";
const profiles = [
    { name: "ANA FICTICIA", estamento: "Técnico", profession: PROFESION },
    { name: "BRUNO FICTICIO", estamento: "Técnico", profession: PROFESION },
    { name: "CARLA FICTICIA", estamento: "Profesional", profession: "Otra Profesion" }
];
const cupo = (worker, extra = {}) => ({
    id: `r-${worker}-${extra.date || "2026-12-01"}-${extra.turno || "L"}`,
    worker,
    date: "2026-12-01",
    turno: "L",
    reason: MOTIVO_D,
    source: "rota_gap",
    ...extra
});

beforeEach(() => {
    localStorage.clear();
    setJSON("profiles", profiles);
    setJSON("monthlyCalendarBrechaTitle", {
        titles: {
            [`${PROFESION}|day|D|0`]: "Brecha Renuncia Persona Ficticia",
            [`${PROFESION}|night|D|0`]: "Brecha Noche Ficticia",
            [`${PROFESION}|day|D|1`]: "Segundo Cupo D"
        }
    });
});

test("solo los cupos de la Brecha tienen columna", () => {
    assert.equal(isBrechaCupoRecord(cupo("ANA FICTICIA")), true);
    assert.equal(isBrechaCupoRecord(cupo("ANA FICTICIA", { replaced: "OTRA" })), false);
    assert.equal(isBrechaCupoRecord(cupo("ANA FICTICIA", { reason: "Apoyo Clinico TC" })), false);
    assert.equal(isBrechaCupoRecord(cupo("ANA FICTICIA", { canceled: true })), false);
});

test("la clave de la columna: profesion | tramo | grupo | indice", () => {
    const record = cupo("ANA FICTICIA");

    assert.deepEqual(
        brechaColumnKeysForRecord(record, { records: [record], profiles }),
        [`${PROFESION}|day|D|0`]
    );
    assert.deepEqual(
        brechaColumnKeysForRecord(cupo("ANA FICTICIA", { turno: "N" }), { records: [], profiles }),
        [`${PROFESION}|night|D|0`]
    );
});

test("un cupo de la columna renombrada se justifica con ese nombre", () => {
    const record = cupo("ANA FICTICIA");

    assert.equal(
        brechaColumnTitleForRecord(record, { records: [record], profiles }),
        "Brecha Renuncia Persona Ficticia"
    );
    assert.equal(
        brechaJustification(record, "fallback", { records: [record], profiles }),
        "Brecha Renuncia Persona Ficticia"
    );
});

test("dos el mismo dia: se reparten las columnas por nombre", () => {
    const records = [cupo("BRUNO FICTICIO"), cupo("ANA FICTICIA")];

    assert.equal(brechaColumnTitleForRecord(records[1], { records, profiles }), "Brecha Renuncia Persona Ficticia");
    assert.equal(brechaColumnTitleForRecord(records[0], { records, profiles }), "Segundo Cupo D");
});

test("sin nombre guardado se conserva el motivo de siempre", () => {
    const record = cupo("ANA FICTICIA", { reason: "Completar rotativa de tecnologo ficticios del grupo B" });

    assert.equal(brechaJustification(record, MOTIVO_D, { records: [record], profiles }), MOTIVO_D);
    assert.equal(withCupoComment(record.reason, record), record.reason);
});

test("con columna renombrada la justificacion es SOLO el titulo, sin el comentario", () => {
    const record = cupo("ANA FICTICIA", { comment: "Cubre cupo disponible por renuncia" });

    assert.equal(
        brechaJustification(record, "", { records: [record], profiles }),
        "Brecha Renuncia Persona Ficticia"
    );
});

test("sin columna renombrada sigue el motivo con su comentario, como antes", () => {
    const record = cupo("ANA FICTICIA", {
        reason: "Completar rotativa de tecnologo ficticios del grupo B",
        comment: "renuncia"
    });

    assert.equal(withCupoComment(record.reason, record), `${record.reason} — renuncia`);
});

test("los espacios repetidos del titulo no pasan al anexo", () => {
    setJSON("monthlyCalendarBrechaTitle", {
        titles: { [`${PROFESION}|day|D|0`]: "Brecha  Renuncia   Ficticia " }
    });
    const record = cupo("ANA FICTICIA");

    assert.equal(brechaJustification(record, "", { records: [record], profiles }), "Brecha Renuncia Ficticia");
});

test("el reporte de horas usa el nombre de la columna", () => {
    const record = cupo("ANA FICTICIA");

    setJSON("replacements", [record]);
    assert.equal(withCupoComment(record.reason, record), "Brecha Renuncia Persona Ficticia");
});

test("detalle, anexos y renombre estan cableados", async () => {
    const read = name => readFile(new URL(`../js/${name}`, import.meta.url), "utf8");
    const calendar = await read("calendar.js");
    const anexos = await read("coverageAuthorizationRows.js");
    const mensual = await read("monthlyCalendar.js");

    assert.match(calendar, /brechaJustification\(replacement, reason \|\| absenceType \|\| "Sin detalle"\)/);
    assert.match(anexos, /brechaJustification\(record, record\.reason \|\| record\.absenceType \|\| ""\)/);
    assert.match(mensual, /republishBrechaColumnWorkers\(brechaTitleKey\(column\)\)/);
    assert.match(mensual, /stateKeys: \[BRECHA_TITLE_KEY\]/);
});
