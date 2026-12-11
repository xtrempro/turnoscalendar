// Ajuste "Larga o D+N despues de un 24": la unidad puede permitir una Larga o un
// D+N el dia siguiente a un 24h (y con ello tambien el Diurno). Otro 24 pegado a
// un 24 sigue prohibido. La misma regla rige al asignar (turnEngine), en el
// cuadro de reemplazos (replacementCandidates) y en los cambios de turno
// (swaps). Datos ficticios.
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
globalThis.window = globalThis.window || {
    dispatchEvent: () => true,
    addEventListener() {},
    removeEventListener() {}
};
globalThis.CustomEvent = globalThis.CustomEvent || class {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
};

const {
    DEFAULT_TURN_CHANGE_CONFIG,
    getTurnChangeConfig,
    saveBaseProfileData,
    saveProfileData,
    saveProfiles,
    saveTurnChangeConfig
} = await import("../js/storage.js");
const { turnoBloqueadoPorTurno24 } = await import("../js/turnEngine.js");
const { preassignmentBlocksReplacementCandidate } =
    await import("../js/replacementCandidates.js");
const { turnoPermitidoTras24 } = await import("../js/turno24Adjacency.js");

const TURNO = { LIBRE: 0, LARGA: 1, NOCHE: 2, TURNO24: 3, DIURNO: 4, DIURNO_NOCHE: 5 };
const DIA_24 = "2026-5-8";
const DIA_SIGUIENTE = "2026-5-9";

function configurar(extra = {}) {
    saveTurnChangeConfig({
        ...DEFAULT_TURN_CHANGE_CONFIG,
        allowTwentyFourHourShifts: true,
        ...extra
    });
}

beforeEach(() => {
    globalThis.localStorage.clear();
    saveProfiles([{
        name: "Persona Ficticia",
        estamento: "Técnico",
        profession: "Enfermería",
        contractType: "Planta",
        active: true
    }]);
    saveBaseProfileData({ [DIA_24]: TURNO.TURNO24 }, "Persona Ficticia");
    saveProfileData({ [DIA_24]: TURNO.TURNO24 }, "Persona Ficticia");
});

const bloqueado = turno =>
    turnoBloqueadoPorTurno24("Persona Ficticia", DIA_SIGUIENTE, turno);

test("por defecto viene apagado", () => {
    assert.equal(DEFAULT_TURN_CHANGE_CONFIG.allowLongAfterTwentyFour, false);
    assert.equal(getTurnChangeConfig().allowLongAfterTwentyFour, false);
});

test("apagado: Larga y D+N despues de un 24 siguen bloqueadas", () => {
    configurar();
    assert.equal(bloqueado(TURNO.LARGA), true);
    assert.equal(bloqueado(TURNO.DIURNO_NOCHE), true);
});

test("encendido: Larga, D+N y Diurno se permiten; otro 24 no", () => {
    configurar({ allowLongAfterTwentyFour: true });
    assert.equal(bloqueado(TURNO.LARGA), false);
    assert.equal(bloqueado(TURNO.DIURNO_NOCHE), false);
    assert.equal(bloqueado(TURNO.DIURNO), false);
    assert.equal(bloqueado(TURNO.TURNO24), true);
});

test("el ajuste del Diurno solo no abre la Larga", () => {
    configurar({ allowDiurnoAfterTwentyFour: true });
    assert.equal(bloqueado(TURNO.DIURNO), false);
    assert.equal(bloqueado(TURNO.LARGA), true);
});

test("simetrico: se puede poner el 24 si el dia siguiente ya es Larga o D+N", () => {
    for (const siguiente of [TURNO.LARGA, TURNO.DIURNO_NOCHE]) {
        globalThis.localStorage.clear();
        saveBaseProfileData({ [DIA_SIGUIENTE]: siguiente }, "Persona Ficticia");
        saveProfileData({ [DIA_SIGUIENTE]: siguiente }, "Persona Ficticia");

        configurar();
        assert.equal(turnoBloqueadoPorTurno24("Persona Ficticia", DIA_24, TURNO.TURNO24), true);

        configurar({ allowLongAfterTwentyFour: true });
        assert.equal(turnoBloqueadoPorTurno24("Persona Ficticia", DIA_24, TURNO.TURNO24), false);
    }
});

test("la Noche antes de un 24 sigue prohibida", () => {
    saveBaseProfileData({ [DIA_SIGUIENTE]: TURNO.TURNO24 }, "Persona Ficticia");
    saveProfileData({ [DIA_SIGUIENTE]: TURNO.TURNO24 }, "Persona Ficticia");
    configurar({ allowLongAfterTwentyFour: true });

    assert.equal(turnoBloqueadoPorTurno24("Persona Ficticia", DIA_24, TURNO.NOCHE), true);
});

test("el cuadro de reemplazos aplica la misma regla", () => {
    configurar();
    assert.equal(
        preassignmentBlocksReplacementCandidate("Persona Ficticia", DIA_SIGUIENTE, TURNO.LARGA, getTurnChangeConfig()),
        true
    );

    configurar({ allowLongAfterTwentyFour: true });
    assert.equal(
        preassignmentBlocksReplacementCandidate("Persona Ficticia", DIA_SIGUIENTE, TURNO.LARGA, getTurnChangeConfig()),
        false
    );
});

test("no sobrevive si se apagan los turnos 24", () => {
    saveTurnChangeConfig({
        ...DEFAULT_TURN_CHANGE_CONFIG,
        allowTwentyFourHourShifts: false,
        allowLongAfterTwentyFour: true
    });

    assert.equal(getTurnChangeConfig().allowLongAfterTwentyFour, false);
});

test("regla compartida", () => {
    const larga = { allowLongAfterTwentyFour: true };

    assert.equal(turnoPermitidoTras24(TURNO.LARGA, larga), true);
    assert.equal(turnoPermitidoTras24(TURNO.DIURNO_NOCHE, larga), true);
    assert.equal(turnoPermitidoTras24(TURNO.DIURNO, larga), true);
    assert.equal(turnoPermitidoTras24(TURNO.TURNO24, larga), false);
    assert.equal(turnoPermitidoTras24(TURNO.NOCHE, larga), false);
    assert.equal(turnoPermitidoTras24(TURNO.LARGA, {}), false);
});

test("el checkbox va en Reglas de turnos, colgado de los turnos 24, y los cambios de turno usan la regla", async () => {
    const read = name => readFile(new URL(`../js/${name}`, import.meta.url), "utf8");
    const settings = await read("systemSettings.js");
    const swaps = await read("swaps.js");

    assert.match(settings, /config\.allowTwentyFourHourShifts \? checkboxHTML\(\{\s*\n\s*id: "settingsAllowLongAfterTwentyFour"/);
    assert.match(settings, /hasInput\("settingsAllowLongAfterTwentyFour"\)[\s\S]{0,200}hasInput\("settingsAllowTwentyFourHourShifts"\)\s*\n\s*\? false/);
    assert.match(swaps, /!turnoPermitidoTras24\(projected, config\)/);
    assert.match(swaps, /!turnoPermitidoTras24\(nextTurn, config\)/);
});

// --- Auditoria 2026-12-10 -------------------------------------------------

test("motivoAdyacencia24 (la usa motivoTurno24) con vecinos dados", async () => {
    const { motivoAdyacencia24 } = await import("../js/turno24Adjacency.js");

    assert.equal(motivoAdyacencia24(TURNO.LARGA, TURNO.TURNO24, 0, {}), "adyacente-24-antes");
    assert.equal(motivoAdyacencia24(TURNO.LARGA, TURNO.TURNO24, 0, { allowLongAfterTwentyFour: true }), "");
    assert.equal(motivoAdyacencia24(TURNO.TURNO24, TURNO.TURNO24, 0, { allowLongAfterTwentyFour: true }), "adyacente-24-antes");
    assert.equal(motivoAdyacencia24(TURNO.TURNO24, 0, TURNO.TURNO24, { allowLongAfterTwentyFour: true }), "adyacente-24-despues");
    assert.equal(motivoAdyacencia24(TURNO.NOCHE, 0, TURNO.TURNO24, { allowLongAfterTwentyFour: true }), "adyacente-24-despues");
    assert.equal(motivoAdyacencia24(TURNO.DIURNO, TURNO.TURNO24, 0, {}), "diurno-post-24");
    assert.equal(motivoAdyacencia24(TURNO.TURNO24, 0, TURNO.DIURNO, { allowDiurnoAfterTwentyFour: true }), "");
    assert.equal(motivoAdyacencia24(0, TURNO.TURNO24, TURNO.TURNO24, {}), "");
});

test("Mover turno: no deja un 24 pegado a otro 24 (preexistente)", async () => {
    const { moveShiftConfigBlockReason } = await import("../js/rulesEngine.js");

    // Larga movida a un dia con Noche (forma 24), con un 24 el dia anterior.
    assert.notEqual(moveShiftConfigBlockReason({
        combines24: true,
        projectedTurn: TURNO.TURNO24,
        previousTurn: TURNO.TURNO24,
        nextTurn: TURNO.LIBRE
    }), "");
    // Larga sola tras un 24: depende del ajuste.
    assert.notEqual(moveShiftConfigBlockReason({
        projectedTurn: TURNO.LARGA,
        previousTurn: TURNO.TURNO24
    }), "");
    assert.equal(moveShiftConfigBlockReason({
        projectedTurn: TURNO.LARGA,
        previousTurn: TURNO.TURNO24,
        allowLongAfterTwentyFour: true
    }), "");
    // Sin 24 cerca, nada cambia.
    assert.equal(moveShiftConfigBlockReason({
        projectedTurn: TURNO.LARGA,
        previousTurn: TURNO.LIBRE,
        nextTurn: TURNO.NOCHE
    }), "");
});

test("confirmar una preasignacion revisa el 24 pegado (preexistente)", async () => {
    const { addPreassignment, getPreassignments } = await import("../js/preassignments.js");
    const { preassignmentConfirmBlockReason, confirmPreassignment } =
        await import("../js/replacements.js");

    configurar();
    // DIA_24 ya tiene un 24; se reserva otro 24 para el dia siguiente.
    const record = addPreassignment({
        worker: "Persona Ficticia",
        replaced: "Ausente Ficticio",
        keyDay: DIA_SIGUIENTE,
        turno: TURNO.TURNO24
    });

    assert.notEqual(preassignmentConfirmBlockReason(record), "");
    assert.equal(confirmPreassignment(record), false);
    assert.equal(getPreassignments().length, 1, "la reserva sigue en pie");

    // Una Larga reservada tras el 24: solo con el ajuste.
    const larga = { ...record, turno: TURNO.LARGA };
    const { savePreassignments } = await import("../js/preassignments.js");
    savePreassignments([{ ...getPreassignments()[0], turno: TURNO.LARGA }]);

    assert.notEqual(preassignmentConfirmBlockReason(larga), "");
    configurar({ allowLongAfterTwentyFour: true });
    assert.equal(preassignmentConfirmBlockReason(larga), "");
});

test("guardar los ajustes republica los candidatos si cambia una regla de cambio de turno", async () => {
    const settings = await readFile(new URL("../js/systemSettings.js", import.meta.url), "utf8");
    const linked = await readFile(new URL("../js/serverLinkedDocs.js", import.meta.url), "utf8");

    assert.match(settings, /republishIfSwapRulesChanged\(swapRulesBefore\)/);
    assert.match(settings, /config\.allowLongAfterTwentyFour === true\s*\n\s*\]\);/);
    assert.match(linked, /turnChange\.allowLongAfterTwentyFour === true\s*\n\s*\? \{ allowLongAfterTwentyFour: true \}/);
});

test("el normalizador conserva los campos que no conoce (pestanas de builds futuros)", () => {
    saveTurnChangeConfig({ ...DEFAULT_TURN_CHANGE_CONFIG, ajusteDelFuturo: true });
    assert.equal(getTurnChangeConfig().ajusteDelFuturo, true);
});
