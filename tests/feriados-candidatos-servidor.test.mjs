// El motor EMPAQUETADO (functions/engine/engine.mjs, lo que sube a la nube)
// tiene que calcular los feriados igual en los candidatos de cambio de turno
// que en la proyeccion completa.
//
// Produccion 2026-12-01: el harness vacia la cache de feriados del motor antes
// de cada corrida; la proyeccion completa la calentaba, pero los candidatos
// (buildLinkedWorkerDocuments) no, asi que un Diurno salia "Diurno" el 8-dic,
// el 25-dic, el 1-ene y el Viernes Santo. El navegador los daba Libre y en cada
// arranque los "reparaba"; el servidor volvia a escribirlos mal. Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const BUNDLE = new URL("../functions/engine/engine.mjs", import.meta.url);
const hayBundle = existsSync(BUNDLE);

function memoria(seed = {}) {
    const map = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    return {
        get length() { return map.size; },
        clear() { map.clear(); },
        getItem: k => (map.has(k) ? map.get(k) : null),
        key: i => [...map.keys()][i] ?? null,
        removeItem: k => map.delete(k),
        setItem: (k, v) => map.set(k, String(v))
    };
}

function instalarGlobales() {
    const el = { addEventListener() {}, removeEventListener() {}, appendChild() {}, setAttribute() {}, style: {}, classList: { add() {}, remove() {} }, click() {}, remove() {} };
    globalThis.window ??= { dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
    globalThis.CustomEvent ??= class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
    globalThis.document ??= {
        addEventListener() {}, removeEventListener() {}, visibilityState: "hidden", hidden: true,
        body: el, documentElement: el, createElement: () => ({ ...el }),
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => []
    };
    globalThis.window.document = globalThis.document;
    // Sin red: los feriados salen SOLO de lo sembrado, como en el servidor.
    globalThis.fetch = async () => { throw new Error("sin red en la prueba"); };
}

// Un dia habil (lun-jue) del mes que viene: cae siempre dentro de la ventana.
function proximoDiaHabil() {
    const hoy = new Date();
    const d = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1);
    while (d.getDay() === 0 || d.getDay() >= 5) d.setDate(d.getDate() + 1);
    return d;
}

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function estado(feriado) {
    const anio = feriado.getFullYear();
    const sembrados = {};
    // El harness siembra `holidaysCache_<anio>` (formato anio-mesBase0-dia).
    for (const y of [anio - 1, anio, anio + 1, anio + 2, new Date().getFullYear() - 1, new Date().getFullYear() + 2]) {
        sembrados[`holidaysCache_${y}`] = { [`${y}-0-1`]: "Ano Nuevo" };
    }
    sembrados[`holidaysCache_${anio}`][`${anio}-${feriado.getMonth()}-${feriado.getDate()}`] = "Feriado ficticio";

    return {
        ...sembrados,
        profiles: [
            { id: "d1", name: "DANI DIURNO", rut: "4-3", estamento: "TM", profession: "TM Imagenologia", active: true },
            { id: "d2", name: "EVA DIURNO", rut: "5-1", estamento: "TM", profession: "TM Imagenologia", active: true }
        ],
        "rotativa_DANI DIURNO": { type: "diurno", start: "2026-01-01" },
        "rotativa_EVA DIURNO": { type: "diurno", start: "2026-01-01" },
        turnChangeConfig: { allowSwaps: true, allowTwentyFourHourShifts: true }
    };
}

const LINKS = [
    { uid: "uid-dani", profileName: "DANI DIURNO", profileRut: "4-3", updatedAtISO: "2026-09-01T00:00:00.000Z" },
    { uid: "uid-eva", profileName: "EVA DIURNO", profileRut: "5-1", updatedAtISO: "2026-09-01T00:00:00.000Z" }
];

async function motor() {
    return import(pathToFileURL(fileURLToPath(BUNDLE)).href);
}

test("con la cache de feriados VACIA, los candidatos dan Libre en el feriado igual que la proyeccion completa", { skip: !hayBundle && "falta functions/engine/engine.mjs (node build-engine.mjs)" }, async () => {
    instalarGlobales();
    const feriado = proximoDiaHabil();
    const habil = new Date(feriado); habil.setDate(habil.getDate() + 1);
    globalThis.localStorage = memoria(estado(feriado));

    const engine = await motor();
    // Lo mismo que hace el harness antes de cada corrida.
    engine.clearHolidaysCache();
    engine.seedLinkedDocsContext({ blockedDays: [] });

    const built = await engine.buildLinkedWorkerDocuments(
        { id: "ws", name: "Unidad Ficticia" }, LINKS, new Date().toISOString()
    );
    const candidato = built.documents.find(d => d.collection === "workerSwapCandidates" && d.uid === "uid-dani").payload;

    engine.clearHolidaysCache();
    const proyeccion = await engine.buildFullProjection("DANI DIURNO", { link: LINKS[0], workspace: { id: "ws", name: "Unidad Ficticia" } });

    const enCandidato = candidato.days[iso(feriado)];
    const enProyeccion = proyeccion.days[iso(feriado)];
    assert.ok(enCandidato && enProyeccion, "el dia esta en las dos ventanas");
    assert.equal(enProyeccion.label, "Libre", "control: la proyeccion completa ya lo daba Libre");
    assert.equal(enCandidato.label, "Libre", "el candidato tampoco puede dar Diurno en un feriado");
    for (const campo of ["turno", "baseTurn", "programmedTurn", "label", "displayLabel", "className"]) {
        assert.deepEqual(enCandidato[campo], enProyeccion[campo], `difiere ${campo}`);
    }
    // Y el dia habil siguiente sigue siendo Diurno (no se apago el turno entero).
    assert.equal(candidato.days[iso(habil)].label, "Diurno");
    assert.deepEqual(candidato.days[iso(habil)], proyeccion.days[iso(habil)]);
});

test("candidatos y proyeccion completa coinciden en TODOS los dias de la ventana", { skip: !hayBundle && "falta el bundle" }, async () => {
    instalarGlobales();
    globalThis.localStorage = memoria(estado(proximoDiaHabil()));

    const engine = await motor();
    engine.clearHolidaysCache();
    engine.seedLinkedDocsContext({ blockedDays: [] });
    const built = await engine.buildLinkedWorkerDocuments({ id: "ws", name: "Unidad Ficticia" }, LINKS, new Date().toISOString());
    engine.clearHolidaysCache();
    const proyeccion = await engine.buildFullProjection("EVA DIURNO", { link: LINKS[1], workspace: { id: "ws", name: "Unidad Ficticia" } });
    const candidato = built.documents.find(d => d.collection === "workerSwapCandidates" && d.uid === "uid-eva").payload;

    assert.equal(candidato.scheduleStart, proyeccion.scheduleStart);
    assert.equal(candidato.scheduleEnd, proyeccion.scheduleEnd);
    assert.deepEqual(candidato.days, proyeccion.days);
});
