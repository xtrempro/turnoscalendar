// Presupuesto global de las copias de pantalla (proturnos_ui_cache_*): antes
// de escribir una se borran las mas antiguas hasta que quepa; una que no cabe
// sola no se guarda; los datos nunca se tocan. Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";

class FakeStorage {
    constructor(limit = Infinity) { this.values = new Map(); this.limit = limit; this.reads = 0; }
    get length() { return this.values.size; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    getItem(key) { this.reads++; return this.values.has(key) ? this.values.get(key) : null; }
    used(except) {
        let total = 0;
        for (const [key, value] of this.values) if (key !== except) total += key.length + value.length;
        return total;
    }
    setItem(key, value) {
        value = String(value);
        if (this.used(key) + key.length + value.length > this.limit) {
            const error = new Error("The quota has been exceeded.");
            error.name = "QuotaExceededError";
            throw error;
        }
        this.values.set(key, value);
    }
    removeItem(key) { this.values.delete(key); }
    clear() { this.values.clear(); }
}

globalThis.window = new EventTarget();
const {
    setRaw, getRaw, removeKey, enableStateCache, regenerableUsage, REGENERABLE_BUDGET_CHARS
} = await import("../js/persistence.js");

const CAL = "proturnos_ui_cache_calendar_";
const TL = "proturnos_ui_cache_timeline_row_";
const STAFF = "proturnos_ui_cache_staffing_weekly_";
const copia = (savedAt, largo) => JSON.stringify({ version: 1, savedAt, html: "x".repeat(largo) });

function preparar({ limite = Infinity, espejo = true, previas = {} } = {}) {
    const store = new FakeStorage(limite);
    for (const [key, value] of Object.entries(previas)) store.values.set(key, value);
    store.values.set("profiles", JSON.stringify([{ name: "Persona Ficticia" }]));
    store.values.set("attendanceMarks", JSON.stringify({ "11111111-1": [] }));
    globalThis.localStorage = store;
    enableStateCache(espejo);
    return store;
}

const tamano = (store, prefijo = "proturnos_ui_cache_") =>
    [...store.values].filter(([key]) => key.startsWith(prefijo)).reduce((s, [k, v]) => s + k.length + v.length, 0);

test("el presupuesto es UNO para todas las pantallas", () => {
    const store = preparar();

    setRaw(`${STAFF}1`, copia(1, 400_000));
    setRaw(`${TL}1`, copia(2, 400_000));
    setRaw(`${CAL}1`, copia(3, 400_000)); // no caben las tres

    assert.ok(tamano(store) <= REGENERABLE_BUDGET_CHARS);
    assert.equal(getRaw(`${STAFF}1`), null, "se fue la mas antigua, de otra pantalla");
    assert.ok(getRaw(`${TL}1`));
    assert.ok(getRaw(`${CAL}1`));
    assert.equal(regenerableUsage().total, tamano(store), "el indice coincide con el almacen");
});

test("una actualizacion cuenta el tamano que reemplaza y no expulsa a nadie si cabe", () => {
    const store = preparar();

    setRaw(`${CAL}a`, copia(1, 450_000));
    setRaw(`${CAL}b`, copia(2, 450_000));
    setRaw(`${CAL}a`, copia(3, 500_000)); // 450 K -> 500 K: total 950 K + claves

    assert.ok(getRaw(`${CAL}b`), "b no se expulsa: a solo crece 50 K");
    assert.match(getRaw(`${CAL}a`), /"savedAt":3/);
    assert.equal(regenerableUsage().entries, 2);
    assert.equal(regenerableUsage().total, tamano(store));
});

test("se expulsa por antiguedad, tambien la de copias que ya estaban al abrir", () => {
    // Ya en el almacen, en un orden distinto de su antiguedad.
    const store = preparar({
        previas: {
            [`${TL}nueva`]: copia(300, 300_000),
            [`${TL}vieja`]: copia(100, 300_000),
            [`${TL}media`]: copia(200, 300_000)
        }
    });

    setRaw(`${CAL}x`, copia(400, 200_000));

    assert.equal(store.values.has(`${TL}vieja`), false, "la de savedAt mas bajo sale primero");
    assert.ok(store.values.has(`${TL}media`));
    assert.ok(store.values.has(`${TL}nueva`));
    assert.ok(store.values.has(`${CAL}x`));

    // Reescribir la media la vuelve la mas reciente.
    setRaw(`${TL}media`, copia(500, 300_000));
    setRaw(`${CAL}y`, copia(600, 200_000));
    assert.equal(store.values.has(`${TL}nueva`), false, "ahora la mas antigua era 'nueva'");
    assert.ok(store.values.has(`${TL}media`));
});

test("una copia que no cabe ni sola no se guarda, y su version anterior se quita", () => {
    const store = preparar();

    setRaw(`${CAL}grande`, copia(1, 100));
    setRaw(`${CAL}otra`, copia(2, 100));
    assert.doesNotThrow(() => setRaw(`${CAL}grande`, copia(3, REGENERABLE_BUDGET_CHARS + 10)));

    assert.equal(store.values.has(`${CAL}grande`), false);
    assert.equal(getRaw(`${CAL}grande`), null, "la copia en memoria tampoco la sirve");
    assert.ok(store.values.has(`${CAL}otra`), "no expulsa a las demas por ella");
});

test("almacen lleno: una copia falla sola y un DATO sigue haciendose espacio (etapa 1-0)", () => {
    const store = preparar({ limite: 2_000 });

    setRaw(`${CAL}1`, copia(1, 900));
    assert.throws(() => setRaw(`${CAL}2`, copia(2, 1_200)), error => error.name === "QuotaExceededError");
    assert.ok(store.values.has(`${CAL}1`), "una copia no borra a las otras por cuota");

    setRaw("attendanceMarks", "m".repeat(1_500));
    assert.equal(getRaw("attendanceMarks"), "m".repeat(1_500));
    assert.equal(tamano(store), 0);
    assert.equal(regenerableUsage().total, 0, "el indice se entera de lo que borro la 1-0");
});

test("los datos operativos nunca se expulsan", () => {
    const store = preparar();
    const antes = { profiles: store.values.get("profiles"), attendanceMarks: store.values.get("attendanceMarks") };
    setRaw("replacements", "r".repeat(2_000_000)); // un dato grande no cuenta en el presupuesto

    for (let i = 0; i < 40; i++) setRaw(`${TL}${i}`, copia(i, 60_000));

    assert.equal(store.values.get("profiles"), antes.profiles);
    assert.equal(store.values.get("attendanceMarks"), antes.attendanceMarks);
    assert.equal(store.values.get("replacements").length, 2_000_000);
    assert.ok(tamano(store) <= REGENERABLE_BUDGET_CHARS);
});

test("la copia en memoria y el almacen quedan coherentes al expulsar y al borrar", () => {
    const store = preparar();

    setRaw(`${CAL}1`, copia(1, 600_000));
    assert.ok(getRaw(`${CAL}1`)); // queda en la copia en memoria
    setRaw(`${CAL}2`, copia(2, 600_000));
    assert.equal(getRaw(`${CAL}1`), null, "expulsada tambien de memoria");

    removeKey(`${CAL}2`);
    assert.equal(getRaw(`${CAL}2`), null);
    assert.equal(regenerableUsage().total, 0);
});

test("lo que escribe otra pestana entra en el presupuesto", () => {
    const store = preparar();
    setRaw(`${CAL}propia`, copia(1, 300_000));

    const ajena = copia(2, 600_000);
    store.values.set(`${TL}ajena`, ajena);
    const evento = new Event("storage");
    Object.assign(evento, { key: `${TL}ajena`, newValue: ajena, storageArea: store });
    window.dispatchEvent(evento);

    setRaw(`${STAFF}nueva`, copia(3, 300_000));
    assert.equal(store.values.has(`${CAL}propia`), false, "la mas antigua sale para hacer lugar");
    assert.ok(tamano(store) <= REGENERABLE_BUDGET_CHARS);
});

test("no recorre el almacen en cada escritura (una medicion por almacen)", () => {
    const store = preparar({
        previas: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${TL}p${i}`, copia(i, 100)]))
    });

    setRaw(`${TL}primera`, copia(100, 100));
    const lecturas = store.reads;
    for (let i = 0; i < 200; i++) setRaw(`${TL}n${i}`, copia(200 + i, 100));

    assert.ok(store.reads - lecturas <= 200, `lecturas extra: ${store.reads - lecturas}`);
});

test("sin la copia en memoria (servidor, pruebas) el presupuesto funciona igual", () => {
    const store = preparar({ espejo: false });

    setRaw(`${CAL}1`, copia(1, 600_000));
    setRaw(`${CAL}2`, copia(2, 600_000));

    assert.equal(store.values.has(`${CAL}1`), false);
    assert.ok(store.values.has(`${CAL}2`));
});

