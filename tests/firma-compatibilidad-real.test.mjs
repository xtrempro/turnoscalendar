// La firma de compatibilidad firma el RESULTADO de canSwapProfiles (2026-12-02).
//
// Se ejecuta el flujo real de publicacion (publishLinkedWorkerDocsNow, tal como
// esta en js/workerAppDataSync.js) con el canSwapProfiles, getProfiles y
// getRotativa REALES sobre un almacen ficticio. Firmar insumos se quedaba corto:
// la rotativa entraba como "[object Object]" y haveSameBaseRotation depende de
// baseData_, del estado de reemplazo y de la fecha de salida (via getTurnoBase),
// que no estaban en la firma. Solo datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const mapa = new Map();
globalThis.localStorage = {
    get length() { return mapa.size; },
    key: i => [...mapa.keys()][i] ?? null,
    getItem: k => (mapa.has(k) ? mapa.get(k) : null),
    setItem: (k, v) => mapa.set(k, String(v)),
    removeItem: k => mapa.delete(k),
    clear: () => mapa.clear()
};
const nodo = { addEventListener() {}, removeEventListener() {}, appendChild() {}, setAttribute() {}, style: {}, classList: { add() {}, remove() {} } };
globalThis.window ??= { dispatchEvent: () => true, addEventListener() {}, removeEventListener() {}, location: { search: "", hostname: "x" } };
globalThis.CustomEvent ??= class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
globalThis.document ??= {
    addEventListener() {}, removeEventListener() {}, body: nodo, documentElement: nodo,
    createElement: () => ({ ...nodo }), getElementById: () => null, querySelector: () => null, querySelectorAll: () => []
};
globalThis.window.document = globalThis.document;

const { setRaw, getRaw } = await import("../js/persistence.js");
const { getProfiles, getRotativa, getTurnChangeConfig } = await import("../js/storage.js");
const {
    selectPrimaryLinkedProfiles, workerLinkRecency, linkedDocChanged, withoutVolatileFields,
    compatibleWorkerUidsFor, buildSwapCandidatePayload, buildWorkerMessageDirectoryPayload
} = await import("../js/serverLinkedDocs.js");
const firma = await import("../js/linkedDocsSignature.js");

const fuente = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");
const tramo = fuente.slice(
    fuente.indexOf("// Se firma el RESULTADO de canSwapProfiles"),
    fuente.indexOf("// API publica: siempre exige perfiles concretos.")
);

const guardar = (clave, valor) => setRaw(clave, typeof valor === "string" ? valor : JSON.stringify(valor));
// Catorce dias de base IDENTICA para todos: con la misma rotativa y la misma
// base, haveSameBaseRotation los da por iguales y NO son compatibles.
const BASE = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`2026-10-${i + 1}`, [1, 2, 0, 0][(i + 1) % 4]]));
const PERFILES = ["AA FICTICIA", "BB FICTICIO", "CC FICTICIA"].map(name => ({ name, estamento: "Auxiliar", active: true }));

function escenario() {
    mapa.clear();
    guardar("profiles", PERFILES);
    guardar("turnChangeConfig", { allowSwaps: true });
    PERFILES.forEach(p => {
        guardar(`rotativa_${p.name}`, { type: "4turno", start: "2026-01-05" });
        guardar(`baseData_${p.name}`, BASE);
    });

    const commits = [];
    const links = PERFILES.map((p, i) => ({ uid: `uid-${i}`, profileName: p.name }));
    const workspace = { id: "unidad-ficticia", name: "Unidad Ficticia" };
    const contexto = vm.createContext({
        console: { warn() {} },
        JSON,
        syncGeneration: 1,
        getTurnChangeConfig, getRotativa, getProfiles,
        getWorkerAppLinkList: () => links,
        findProfileForLink: (link, lista) => lista.find(p => p.name === link.profileName) || null,
        selectPrimaryLinkedProfiles, workerLinkRecency, linkedDocChanged, withoutVolatileFields,
        compatibleWorkerUidsFor, buildSwapCandidatePayload, buildWorkerMessageDirectoryPayload,
        ...firma,
        currentWorkspace: () => workspace,
        normalizeText: v => String(v || "").trim().toLowerCase(),
        recordPerformanceEvent() {},
        primeScheduleHolidays: async () => {},
        publishLinkedWorkerDocs: async () => {},
        waitWorkerAppIdle: async () => {},
        retireDuplicateWorkerLinkDocs: async () => {},
        computeProfileSchedule: () => ({ start: "2026-12-01", end: "2026-12-31", days: {} }),
        computeProfileScheduleCooperative: async () => ({ start: "2026-12-01", end: "2026-12-31", days: {} }),
        commitWorkerDocBatches: async documentos => { commits.push(documentos); return documentos.length; },
        getFirebaseServices: async () => { throw new Error("no se usa"); }
    });
    vm.runInContext(tramo, contexto);

    return {
        commits,
        publicar: nombres => vm.runInContext(`publishLinkedWorkerDocsNow(${nombres ? `new Set(${JSON.stringify(nombres)})` : "null"})`, contexto),
        compatiblesDe: uid => commits.at(-1).find(d => d.collection === "workerSwapCandidates" && d.uid === uid)?.payload.compatibleWorkerUids
    };
}

async function confirmado() {
    const s = escenario();
    await s.publicar(null);
    assert.equal(s.commits.at(-1).length, 6);
    assert.deepEqual([...s.compatiblesDe("uid-0")], [], "control: misma base = no compatibles");
    return s;
}

test("una edicion ordinaria publica solo al trabajador tocado (2 documentos)", async () => {
    const s = await confirmado();
    guardar("data_AA FICTICIA", { "2026-11-20": 1 }); // su calendario, no su compatibilidad
    await s.publicar(["AA FICTICIA"]);
    assert.equal(s.commits.at(-1).length, 2);
});

for (const [caso, cambiar] of [
    ["solo baseData_", () => guardar("baseData_BB FICTICIO", { ...BASE, "2026-10-3": 1 })],
    ["solo el estado de reemplazo", () => guardar("profiles", PERFILES.map(p => (p.name === "BB FICTICIO" ? { ...p, contractType: "reemplazo" } : p)))],
    ["solo la fecha de salida", () => guardar("profiles", PERFILES.map(p => (p.name === "BB FICTICIO" ? { ...p, unitExitDate: "2026-11-05" } : p)))],
    ["solo el tipo de rotativa", () => guardar("rotativa_BB FICTICIO", { type: "3turno", start: "2026-01-05" })]
]) {
    test(`un cambio en ${caso} que altera la compatibilidad publica a TODOS`, async () => {
        const s = await confirmado();
        cambiar();
        await s.publicar(["AA FICTICIA"]);
        assert.equal(s.commits.at(-1).length, 6, "la lista de compatibles de los demas cambio");
        assert.ok(s.compatiblesDe("uid-0").includes("uid-1"), "y el documento lleva la lista nueva");
    });
}

test("la lista del documento es la misma que se firmo (se calcula una vez)", async () => {
    const s = await confirmado();
    guardar("baseData_BB FICTICIO", { ...BASE, "2026-10-3": 1 });
    await s.publicar(null);
    for (const d of s.commits.at(-1).filter(x => x.collection === "workerSwapCandidates")) {
        const item = { link: { uid: d.uid }, profile: getProfiles().find(p => p.name === d.payload.profileName) };
        const todos = getProfiles().map((p, i) => ({ link: { uid: `uid-${i}` }, profile: p }));
        assert.deepEqual([...d.payload.compatibleWorkerUids], compatibleWorkerUidsFor(item.link, item.profile, todos));
    }
    assert.ok(getRaw("profiles"));
});
