// Etapa 1b de la auditoria de rendimiento: copia en memoria del almacen y
// memorias de calculo por version del estado. Las condiciones que pidio la
// revision: otra pestana invalida, el cambio de dia recalcula sin escritura,
// las excludedDates no se comparten, el cambio de almacen (unidad) y los
// errores de escritura no dejan valores viejos. Datos ficticios.
import test, { mock } from "node:test";
import assert from "node:assert/strict";

class FakeStorage {
    constructor() { this.values = new Map(); this.reads = 0; this.failNext = false; }
    get length() { return this.values.size; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    getItem(key) { this.reads++; return this.values.has(key) ? this.values.get(key) : null; }
    setItem(key, value) {
        if (this.failNext) {
            this.failNext = false;
            throw new Error("fallo de escritura");
        }
        this.values.set(key, String(value));
    }
    removeItem(key) { this.values.delete(key); }
    clear() { this.values.clear(); }
}

globalThis.window = new EventTarget();
const persistence = await import("../js/persistence.js");
const contracts = await import("../js/contracts.js");
const { getRaw, setRaw, getStateVersion, enableStateCache, replaceLocalSnapshot } = persistence;

const REEMPLAZO = "Persona Ficticia Reemplazo";
const TITULAR = "Persona Ficticia Titular";

function sembrar(store) {
    store.values.set("profiles", JSON.stringify([
        { name: TITULAR, estamento: "Profesional", contractType: "Planta" },
        { name: REEMPLAZO, estamento: "Profesional", contractType: "Reemplazo" }
    ]));
    store.values.set(`replacementContracts_${REEMPLAZO}`, JSON.stringify([{
        id: "c1", start: "2026-11-01", end: "2026-12-31", replaces: TITULAR,
        createdAt: "2026-10-01T00:00:00.000Z", excludedDates: ["2026-11-10"]
    }]));
    // Pasa de Reemplazo a Contrata desde el 1 de diciembre.
    store.values.set(`contractHistory_${REEMPLAZO}`, JSON.stringify([{
        id: "h1", createdAt: "2026-11-20T10:00:00.000Z", effectiveDate: "2026-12-01",
        changes: [{ field: "contractType", from: "Reemplazo", to: "Contrata", effectiveDate: "2026-12-01" }]
    }]));
}

function nuevoAlmacen() {
    const store = new FakeStorage();
    sembrar(store);
    globalThis.localStorage = store;
    enableStateCache(true);
    return store;
}

test.afterEach(() => mock.timers.reset());

test("sin forzarla, con un almacen falso no hay copia ni version (servidor y pruebas)", () => {
    enableStateCache(false);
    const store = new FakeStorage();
    globalThis.localStorage = store;
    store.values.set("x", "1");

    assert.equal(getStateVersion(), null);
    assert.equal(getRaw("x"), "1");
    store.values.set("x", "2"); // escritura por fuera, como el motor del servidor
    assert.equal(getRaw("x"), "2");
});

test("la copia entrega lo leido sin volver al almacen, y una escritura propia la actualiza", () => {
    const store = nuevoAlmacen();

    assert.equal(getRaw("profiles").length > 0, true);
    const lecturas = store.reads;
    getRaw("profiles");
    getRaw("profiles");
    assert.equal(store.reads, lecturas, "no relee");

    const antes = getStateVersion();
    setRaw("datoFicticio", "a");
    assert.equal(getRaw("datoFicticio"), "a");
    assert.ok(getStateVersion() > antes, "un dato sube la version");

    const conCopia = getStateVersion();
    setRaw("proturnos_ui_cache_calendar_x", "html");
    assert.equal(getStateVersion(), conCopia, "una copia de pantalla no la sube");
});

test("lo que escribe OTRA pestana invalida la copia y los contratos", () => {
    const store = nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 10).getTime() });

    assert.equal(contracts.getAllReplacementContracts().length, 1);

    // Otra pestana borra el contrato: el navegador solo avisa con `storage`.
    store.values.set(`replacementContracts_${REEMPLAZO}`, "[]");
    assert.equal(contracts.getAllReplacementContracts().length, 1, "sin aviso, la copia sigue");

    const evento = new Event("storage");
    Object.assign(evento, { key: `replacementContracts_${REEMPLAZO}`, storageArea: store });
    window.dispatchEvent(evento);

    assert.equal(contracts.getAllReplacementContracts().length, 0);
});

test("pasada la medianoche cambia el resultado aunque nadie escriba", () => {
    nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 23, 59).getTime() });

    const version = getStateVersion();
    assert.equal(contracts.getAllReplacementContracts().length, 1, "30-nov: aun es Reemplazo");

    mock.timers.tick(2 * 60 * 1000); // 1-dic 00:01
    assert.equal(getStateVersion(), version, "nadie escribio");
    assert.equal(contracts.getAllReplacementContracts().length, 0, "1-dic: ya es Contrata");
});

test("cada llamada recibe sus propias excludedDates", () => {
    nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 10).getTime() });

    const primera = contracts.getAllReplacementContracts();
    primera[0].excludedDates.push("2026-11-11");
    primera[0].replaces = "otra";

    const segunda = contracts.getAllReplacementContracts();
    assert.deepEqual(segunda[0].excludedDates, ["2026-11-10"]);
    assert.equal(segunda[0].replaces, TITULAR);
});

test("con memoria y sin ella, el mismo resultado", () => {
    nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 10).getTime() });
    const con = contracts.getAllReplacementContracts();

    enableStateCache(false);
    const sin = contracts.getAllReplacementContracts();

    assert.deepEqual(con, sin);
});

test("otro almacen (otra unidad) descarta todo lo copiado", () => {
    nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 10).getTime() });
    assert.equal(contracts.getAllReplacementContracts().length, 1);

    const otra = new FakeStorage();
    otra.values.set("profiles", JSON.stringify([{ name: "Otra Persona Ficticia", estamento: "Profesional" }]));
    globalThis.localStorage = otra;
    enableStateCache(true);

    assert.equal(contracts.getAllReplacementContracts().length, 0);
    assert.match(getRaw("profiles"), /Otra Persona Ficticia/);
});

test("reemplazar la foto local (hidratacion) se ve en la copia", () => {
    nuevoAlmacen();
    mock.timers.enable({ apis: ["Date"], now: new Date(2026, 10, 30, 10).getTime() });
    assert.equal(contracts.getAllReplacementContracts().length, 1);

    replaceLocalSnapshot({
        profiles: getRaw("profiles"),
        [`replacementContracts_${REEMPLAZO}`]: "[]",
        [`contractHistory_${REEMPLAZO}`]: getRaw(`contractHistory_${REEMPLAZO}`)
    });

    assert.equal(getRaw(`replacementContracts_${REEMPLAZO}`), "[]");
    assert.equal(contracts.getAllReplacementContracts().length, 0);
});

test("una escritura que falla no deja en la copia el valor que no se guardo", () => {
    const store = nuevoAlmacen();
    setRaw("datoFicticio", "viejo");

    store.failNext = true;
    assert.throws(() => setRaw("datoFicticio", "nuevo"), /fallo de escritura/);
    assert.equal(getRaw("datoFicticio"), "viejo");
});

test("las claves que otros escriben por su cuenta se leen siempre del almacen", () => {
    const store = nuevoAlmacen();
    store.values.set("firebase:authUser", "a");
    assert.equal(getRaw("firebase:authUser"), "a");
    store.values.set("firebase:authUser", "b");
    assert.equal(getRaw("firebase:authUser"), "b");
});
