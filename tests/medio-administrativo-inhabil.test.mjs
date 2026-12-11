// Ajuste "1/2 administrativo en horario inhabil con asignacion de turno".
//
// El 1/2 ADM exigia SIEMPRE dia habil. Con el ajuste encendido, quien tiene
// asignacion de turno lo puede aplicar en fin de semana o feriado sobre una
// Larga (o un 24). Apagado (por omision) nada cambia. Datos ficticios.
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
const { aplicarHalfAdministrativo } = await import("../js/leaveEngine.js");
const {
    setCurrentProfile,
    saveBaseProfileData,
    setShiftAssigned,
    getAdminDays,
    getTurnChangeConfig,
    saveTurnChangeConfig
} = await import("../js/storage.js");
const {
    estaBloqueadoModo,
    puedeAplicarHalfAdministrativoInhabil
} = await import("../js/rulesEngine.js");

const PROFILE = "Trabajadora Ficticia";
// Sabado 13 y miercoles 10 de junio de 2026 (claves con mes 0-indexado).
const SABADO = new Date(2026, 5, 13);
const SABADO_KEY = "2026-5-13";
const MIERCOLES = new Date(2026, 5, 10);
const MIERCOLES_KEY = "2026-5-10";
const LARGA = 1;
const NOCHE = 2;

const habilitar = (valor = true) => saveTurnChangeConfig({
    ...getTurnChangeConfig(),
    allowHalfAdminOffHoursForShiftAssigned: valor
});

beforeEach(() => {
    delete globalThis.window;
    globalThis.document = {
        body: { dataset: {} },
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; }
    };
    globalThis.localStorage.clear();
    setCurrentProfile(PROFILE);
    setJSON("holidaysCache_2026", { "2026-0-1": "Ano Nuevo" });
});

test("por omision esta apagado y se guarda", () => {
    assert.equal(getTurnChangeConfig().allowHalfAdminOffHoursForShiftAssigned, false);
    habilitar();
    assert.equal(getTurnChangeConfig().allowHalfAdminOffHoursForShiftAssigned, true);
    habilitar(false);
    assert.equal(getTurnChangeConfig().allowHalfAdminOffHoursForShiftAssigned, false);
});

test("la regla: ajuste + asignacion de turno + Larga o 24", () => {
    const ok = { allowed: true, shiftAssigned: true, turno: LARGA };

    assert.equal(puedeAplicarHalfAdministrativoInhabil(ok), true);
    assert.equal(puedeAplicarHalfAdministrativoInhabil({ ...ok, turno: 3 }), true);
    assert.equal(puedeAplicarHalfAdministrativoInhabil({ ...ok, allowed: false }), false);
    assert.equal(puedeAplicarHalfAdministrativoInhabil({ ...ok, shiftAssigned: false }), false);
    assert.equal(puedeAplicarHalfAdministrativoInhabil({ ...ok, turno: NOCHE }), false);
    assert.equal(puedeAplicarHalfAdministrativoInhabil({ ...ok, turno: 0 }), false);
    assert.equal(puedeAplicarHalfAdministrativoInhabil(), false);
});

test("apagado: no se aplica en sabado aunque tenga asignacion y Larga", async () => {
    saveBaseProfileData({ [SABADO_KEY]: LARGA }, PROFILE);
    setShiftAssigned(true, PROFILE);

    assert.equal(await aplicarHalfAdministrativo(SABADO, "M"), false);
    assert.equal(getAdminDays()[SABADO_KEY], undefined);
});

test("encendido: con asignacion y Larga en sabado se aplica", async () => {
    saveBaseProfileData({ [SABADO_KEY]: LARGA }, PROFILE);
    setShiftAssigned(true, PROFILE);
    habilitar();

    assert.equal(await aplicarHalfAdministrativo(SABADO, "T"), true);
    assert.equal(getAdminDays()[SABADO_KEY], "0.5T");
});

test("encendido: sin asignacion de turno sigue sin aplicarse en sabado", async () => {
    saveBaseProfileData({ [SABADO_KEY]: LARGA }, PROFILE);
    setShiftAssigned(false, PROFILE);
    habilitar();

    assert.equal(await aplicarHalfAdministrativo(SABADO, "M"), false);
});

test("encendido: sobre una Noche en sabado no se aplica", async () => {
    saveBaseProfileData({ [SABADO_KEY]: NOCHE }, PROFILE);
    setShiftAssigned(true, PROFILE);
    habilitar();

    assert.equal(await aplicarHalfAdministrativo(SABADO, "M"), false);
});

test("en dia habil nada cambia: se aplica con el ajuste apagado", async () => {
    saveBaseProfileData({ [MIERCOLES_KEY]: LARGA }, PROFILE);

    assert.equal(await aplicarHalfAdministrativo(MIERCOLES, "M"), true);
    assert.equal(getAdminDays()[MIERCOLES_KEY], "0.5M");
});

test("el calendario ilumina la casilla con la misma regla", () => {
    const bloqueado = (isHab, state, shiftAssigned, allowHalfAdminOffHours) =>
        Boolean(estaBloqueadoModo("halfadmin", SABADO_KEY, state, isHab, {}, {}, {}, {}, shiftAssigned, {
            allowHalfAdminOffHours
        }));

    assert.equal(bloqueado(false, LARGA, true, false), true, "apagado: bloqueado");
    assert.equal(bloqueado(false, LARGA, true, true), false, "encendido: libre");
    assert.equal(bloqueado(false, LARGA, false, true), true, "sin asignacion: bloqueado");
    assert.equal(bloqueado(false, NOCHE, true, true), true, "Noche: bloqueado");
    assert.equal(bloqueado(true, LARGA, false, false), false, "habil: como siempre");
});

test("el ajuste esta en Reglas de turnos y el calendario lo pasa", async () => {
    const settings = await readFile(new URL("../js/systemSettings.js", import.meta.url), "utf8");
    const calendar = await readFile(new URL("../js/calendar.js", import.meta.url), "utf8");

    assert.match(settings, /id: "settingsAllowHalfAdminOffHoursForShiftAssigned"/);
    assert.match(settings, /allowHalfAdminOffHoursForShiftAssigned:\s*\n\s*hasInput\("settingsAllowHalfAdminOffHoursForShiftAssigned"\)/);
    assert.match(calendar, /allowHalfAdminOffHours:\s*\n\s*turnChangeConfig\.allowHalfAdminOffHoursForShiftAssigned === true/);
});

test("la publicacion del trabajador lleva el ajuste (servidor y cliente)", async () => {
    const read = name => readFile(new URL(`../js/${name}`, import.meta.url), "utf8");
    const engine = await read("serverEngine.js");
    const client = await read("workerAppDataSync.js");
    const wiring = /allowHalfAdminOffHours:\s*\n\s*getTurnChangeConfig\(\)\.allowHalfAdminOffHoursForShiftAssigned === true/;

    assert.match(engine, wiring);
    assert.match(client, wiring);
});

test("cambiar el ajuste republica solo a quienes tienen asignacion de turno", async () => {
    const settings = await readFile(new URL("../js/systemSettings.js", import.meta.url), "utf8");

    assert.match(settings, /republishIfHalfAdminOffHoursChanged\(halfAdminOffHoursBefore\)/);
    assert.match(settings, /if \(after === before\) return;/);
    assert.match(settings, /\.filter\(name => name && getShiftAssigned\(name\)\)/);
    assert.match(settings, /stateKeys: \["turnChangeConfig"\]/);
});
