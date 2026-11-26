// Con el navegador lleno, un dato no puede perderse en silencio: se borran las
// copias de pantalla (proturnos_ui_cache_*) y se reintenta; si aun no cabe, el
// error sale con un texto que se puede mostrar. Datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import {
    setRaw,
    getRaw,
    applyLocalPatch,
    replaceLocalSnapshot,
    STORAGE_FULL_EVENT
} from "../js/persistence.js";

function almacenLimitado(limite) {
    const valores = new Map();
    const usado = (sin = null) => [...valores].reduce(
        (total, [clave, valor]) => clave === sin ? total : total + clave.length + valor.length,
        0
    );

    return {
        get length() { return valores.size; },
        key: indice => [...valores.keys()][indice] ?? null,
        getItem: clave => valores.has(clave) ? valores.get(clave) : null,
        setItem(clave, valor) {
            valor = String(valor);
            if (usado(clave) + clave.length + valor.length > limite) {
                const error = new Error("The quota has been exceeded.");
                error.name = "QuotaExceededError";
                error.code = 22;
                throw error;
            }
            valores.set(clave, valor);
        },
        removeItem: clave => { valores.delete(clave); },
        claves: () => [...valores.keys()].sort()
    };
}

function preparar(limite) {
    const almacen = almacenLimitado(limite);
    const avisos = [];
    globalThis.localStorage = almacen;
    globalThis.window = {
        dispatchEvent(evento) {
            if (evento.type === STORAGE_FULL_EVENT) avisos.push(evento.detail);
            return true;
        }
    };
    return { almacen, avisos };
}

test.afterEach(() => {
    delete globalThis.localStorage;
    delete globalThis.window;
});

test("con espacio, escribe igual que antes y no avisa nada", () => {
    const { almacen, avisos } = preparar(10_000);
    almacen.setItem("proturnos_ui_cache_calendar_a", "x".repeat(100));

    setRaw("attendanceMarks", "{\"11111111-1\":[]}");

    assert.equal(getRaw("attendanceMarks"), "{\"11111111-1\":[]}");
    assert.equal(almacen.getItem("proturnos_ui_cache_calendar_a"), "x".repeat(100));
    assert.deepEqual(avisos, []);
});

test("un dato que no cabe borra las copias de pantalla y se guarda", () => {
    const { almacen, avisos } = preparar(1_000);
    almacen.setItem("profiles", "[]");
    almacen.setItem("proturnos_ui_cache_staffing_weekly_1", "x".repeat(400));
    almacen.setItem("proturnos_ui_cache_timeline_row_1", "y".repeat(400));

    setRaw("attendanceMarks", "m".repeat(300));

    assert.equal(getRaw("attendanceMarks"), "m".repeat(300));
    assert.equal(getRaw("profiles"), "[]", "los datos no se tocan");
    assert.deepEqual(almacen.claves(), ["attendanceMarks", "profiles"]);
    assert.deepEqual(avisos, [{ key: "attendanceMarks", freed: 2, saved: true }]);
});

test("si ni asi cabe, lanza un error claro y no borra ningun dato", () => {
    const { almacen, avisos } = preparar(500);
    almacen.setItem("profiles", "p".repeat(300));
    almacen.setItem("proturnos_ui_cache_calendar_1", "x".repeat(100));

    assert.throws(
        () => setRaw("attendanceMarks", "m".repeat(300)),
        error => error.code === "storage-full" && /no tiene espacio/.test(error.message)
    );
    assert.equal(getRaw("attendanceMarks"), null);
    assert.equal(getRaw("profiles"), "p".repeat(300));
    assert.deepEqual(avisos, [{ key: "attendanceMarks", freed: 1, saved: false }]);
});

test("una copia de pantalla que no cabe solo falla: no borra las otras", () => {
    const { almacen, avisos } = preparar(500);
    almacen.setItem("proturnos_ui_cache_calendar_1", "x".repeat(400));

    assert.throws(
        () => setRaw("proturnos_ui_cache_calendar_2", "y".repeat(200)),
        error => error.name === "QuotaExceededError"
    );
    assert.equal(almacen.getItem("proturnos_ui_cache_calendar_1"), "x".repeat(400));
    assert.deepEqual(avisos, []);
});

test("lo que llega de la nube tambien hace espacio (parche y foto completa)", () => {
    const { almacen } = preparar(1_000);
    almacen.setItem("proturnos_ui_cache_staffing_weekly_1", "x".repeat(700));

    assert.deepEqual(applyLocalPatch({ replacements: "r".repeat(400) }), ["replacements"]);
    assert.equal(getRaw("replacements"), "r".repeat(400));

    almacen.setItem("proturnos_ui_cache_staffing_weekly_2", "x".repeat(500));
    replaceLocalSnapshot({ replacements: "r".repeat(400), profiles: "q".repeat(300) });
    assert.equal(getRaw("profiles"), "q".repeat(300));
    assert.equal(getRaw("proturnos_ui_cache_staffing_weekly_2"), null);
});

test("un error que no es de espacio sale tal cual, sin borrar nada", () => {
    const { almacen } = preparar(10_000);
    almacen.setItem("proturnos_ui_cache_calendar_1", "x");
    const original = almacen.setItem;
    almacen.setItem = (clave, valor) => {
        if (clave === "profiles") throw new Error("SecurityError");
        return original(clave, valor);
    };

    assert.throws(() => setRaw("profiles", "[]"), /SecurityError/);
    assert.equal(almacen.getItem("proturnos_ui_cache_calendar_1"), "x");
});
