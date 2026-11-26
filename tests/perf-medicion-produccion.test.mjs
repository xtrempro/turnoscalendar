// El fragmento de medicion de produccion (scripts/perf/medicion-produccion.js)
// se pega en la consola del PC de supervision. Tiene que ser de SOLO LECTURA y
// no dejar salir datos de personas: ni nombres en los eventos del monitor, ni
// nombres de claves de localStorage (data_<nombre>, clockMarks_<nombre>...), ni
// su contenido.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const fuente = await readFile(new URL("../scripts/perf/medicion-produccion.js", import.meta.url), "utf8");
const NOMBRE = "Persona Ficticia Ejemplo";

function ejecutar({ eventos, claves }) {
    const almacen = new Map(Object.entries(claves));
    const escrituras = [];
    let copiado = "";
    const registro = [];
    const localStorage = {
        get length() { return almacen.size; },
        key: i => [...almacen.keys()][i] ?? null,
        getItem: k => almacen.has(k) ? almacen.get(k) : null,
        setItem: (k, v) => escrituras.push(["set", k, v]),
        removeItem: k => escrituras.push(["remove", k]),
        clear: () => escrituras.push(["clear"])
    };
    const contexto = vm.createContext({
        window: { TurnoPlusPerf: { events: () => eventos } },
        localStorage,
        navigator: { hardwareConcurrency: 4, deviceMemory: 8 },
        document: { scripts: [{ src: "https://www.turnoplus.cl/assets/app-ABC123.js" }] },
        console: { log: texto => registro.push(texto) },
        copy: texto => { copiado = texto; },
        Date
    });
    const resultado = vm.runInContext(fuente, contexto);

    return { resultado, copiado, registro, escrituras };
}

test("resume arranque, navegacion y almacenamiento sin nombres ni contenido", () => {
    const { resultado, copiado, escrituras } = ejecutar({
        eventos: [
            { type: "span", label: "firebase-app-state:start-sync", duration: 4200, workspaceName: "Unidad Real" },
            { type: "firebase", label: "firebase-app-state:fase-documentos", duration: 3100 },
            { type: "span", label: "navigation:set-active-shortcut", duration: 900, nextView: "hours", targetId: "hoursPanel" },
            { type: "span", label: "timeline:build-row-data", duration: 120, profile: NOMBRE, workerId: `x|${NOMBRE}`, actual: NOMBRE },
            { type: "longtask", label: "browser:long-task", duration: 300, attribution: [{ containerName: NOMBRE }] }
        ],
        claves: {
            [`data_${NOMBRE}`]: JSON.stringify({ "2026-10-1": 1, nota: NOMBRE }),
            [`clockMarks_${NOMBRE}`]: "{}",
            profiles: JSON.stringify([{ name: NOMBRE, rut: "11.111.111-1" }]),
            proturnos_ui_cache_timeline_row_6_abc: "x".repeat(50)
        }
    });

    assert.match(resultado, /No contiene nombres/);
    assert.ok(copiado.length > 0, "el resumen se copia al portapapeles");
    assert.equal(copiado.includes(NOMBRE), false, "ningun nombre de persona en el resumen");
    assert.equal(copiado.includes("11.111.111-1"), false, "ningun RUT");
    assert.equal(copiado.includes("Unidad Real"), false, "ni el nombre de la unidad");
    assert.deepEqual(escrituras, [], "no escribe nada en localStorage");

    const informe = JSON.parse(copiado);
    assert.deepEqual(informe.arranque["firebase-app-state:start-sync"], [4200]);
    assert.equal(informe.navegacion.hours.maxMs, 900);
    assert.equal(informe.tareasLargas.veces, 1);
    assert.deepEqual(
        informe.localStorage.porPrefijo.map(([prefijo]) => prefijo).sort(),
        ["clockMarks", "data", "profiles", "proturnos_ui_cache_timeline"].sort()
    );
});

test("sin el monitor activo no hace nada y explica como activarlo", () => {
    const contexto = vm.createContext({ window: {}, localStorage: {}, navigator: {}, document: {}, console });
    const resultado = vm.runInContext(fuente, contexto);

    assert.match(resultado, /\?perf=1/);
});
