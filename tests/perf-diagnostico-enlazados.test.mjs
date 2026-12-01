// El fragmento de diagnostico de envios a la PWA se pega en la consola de
// produccion: tiene que ser de solo lectura y no dejar salir nombres, uid ni RUT.
// Y el registro que lo alimenta (notePublishOrigin, js/workerAppDataSync.js)
// tampoco puede guardarlos. Solo datos ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const fuente = await readFile(new URL("../scripts/perf/diagnostico-enlazados.js", import.meta.url), "utf8");
const modulo = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");

// Nombres de una sola palabra, en minusculas y con forma de campo camelCase:
// justo lo que el filtro anterior ("empieza en minuscula") dejaba pasar.
const NOMBRES = ["ana", "bruno", "mariaJose", "Persona", "Persona Ficticia Ejemplo"];
const UID = "aB3dE5fG7hI9jK1lM3nO5pQ7rS9t";
const UID_MINUSCULAS = "abcdefghijklmnopqrstuvwxyzab";
const RUT = "11.111.111-1";
const RUT_PLANO = "111111111";
const SENSIBLES = [...NOMBRES, UID, UID_MINUSCULAS, RUT, RUT_PLANO];

function ejecutar(eventos) {
    const escrituras = [];
    let copiado = "";
    const contexto = vm.createContext({
        window: { TurnoPlusPerf: { events: () => eventos } },
        localStorage: { setItem: () => escrituras.push("set"), removeItem: () => escrituras.push("remove") },
        document: { scripts: [{ src: "https://www.turnoplus.cl/assets/app-ABC123.js" }] },
        console: { log() {} },
        copy: texto => { copiado = texto; },
        Date
    });
    const resultado = vm.runInContext(fuente, contexto);
    return { resultado, copiado, escrituras };
}

// Busca un dato sensible como VALOR suelto del informe (no como trozo de una
// palabra legitima: "ana" esta dentro de "workspaceName").
function valoresDelInforme(informe) {
    const valores = [];
    const recorrer = valor => {
        if (Array.isArray(valor)) return valor.forEach(recorrer);
        if (valor && typeof valor === "object") {
            Object.keys(valor).forEach(clave => valores.push(clave));
            return Object.values(valor).forEach(recorrer);
        }
        if (typeof valor === "string") valores.push(...valor.split(/[.,:]/));
    };
    recorrer(informe);
    return new Set(valores);
}

test("resume que campos difieren solo con listas conocidas: sin nombres (ni en minusculas), uid ni RUT", () => {
    const { resultado, copiado, escrituras } = ejecutar([
        { label: "worker-app:verify-linked-docs", pendingCount: 112, at: 10, expectedCount: 6, checkedCount: 6, failedCount: 0, signatureConfirmed: false },
        {
            label: "worker-app:linked-doc-differences",
            pendingCount: 112,
            collectionCounts: "workerSwapCandidates:56,workerMessageDirectory:56,ana:1",
            differingFields: "workerSwapCandidates.days,workerMessageDirectory.worker,workerSwapCandidates.ana,bruno.days",
            differingPaths: [
                "workerSwapCandidates.days.2026-11-30.turno",
                "workerSwapCandidates.days.2026-11-30.swapMarker.counterpart",
                "workerSwapCandidates.compatibleWorkerUids.3",
                `workerSwapCandidates.compatibleWorkerUids.${UID}`,
                `workerSwapCandidates.days.${UID_MINUSCULAS}.turno`,
                "workerSwapCandidates.days.2026-11-30.ana",
                "workerSwapCandidates.days.2026-11-30.marks.ana",
                "workerMessageDirectory.worker.mariaJose",
                "workerMessageDirectory.ana.name",
                `workerMessageDirectory.profileRut.${RUT}`,
                `workerMessageDirectory.${RUT_PLANO}`,
                "workerMessageDirectory.worker.3",
                "workerSwapCandidates.days.12"
            ].join(",")
        },
        { label: "worker-app:commit-worker-docs", documentCount: 10, duration: 420.4, profile: "ana" },
        {
            label: "worker-app:publish-linked-docs",
            linkedCount: 46, targetCount: 46, requestedCount: 1, compatibilityChanged: true,
            unmatched: "ana | Persona Ficticia Ejemplo", // el monitor SI lo guarda: el fragmento no debe sacarlo
            origins: "cambio-local,reintento,ana",
            keyPrefixes: `data,clockMarks,ana,bruno,Persona,${UID_MINUSCULAS},${RUT_PLANO}`
        },
        {
            label: "worker-app:linked-docs-sent",
            ok: true, compatibilityChanged: true, targetCount: 46, documentCount: 92, failedCount: 0,
            origins: "cambio-local", keyPrefixes: "data"
        }
    ]);

    assert.match(resultado, /sin nombres/);
    assert.deepEqual(escrituras, []);

    const informe = JSON.parse(copiado);
    const valores = valoresDelInforme(informe);
    for (const dato of SENSIBLES) {
        assert.equal(valores.has(dato), false, `no debe salir: ${dato}`);
        if (dato.length > 5) assert.equal(copiado.includes(dato), false, `no debe salir: ${dato}`);
    }
    assert.equal(copiado.includes("unmatched"), false);

    const [diferencia] = informe.diferencias;
    assert.deepEqual(diferencia.porColeccion, ["workerSwapCandidates:56", "workerMessageDirectory:56", "*:1"]);
    assert.deepEqual(diferencia.campos, ["*", "workerMessageDirectory.worker", "workerSwapCandidates.*", "workerSwapCandidates.days"]);
    assert.deepEqual(diferencia.rutas, [
        "workerMessageDirectory.*",
        "workerMessageDirectory.profileRut.*",
        "workerMessageDirectory.worker.*",
        "workerSwapCandidates.compatibleWorkerUids.*",
        "workerSwapCandidates.compatibleWorkerUids.3",
        "workerSwapCandidates.days.*",
        "workerSwapCandidates.days.2026-11-30.*",
        "workerSwapCandidates.days.2026-11-30.marks.*",
        "workerSwapCandidates.days.2026-11-30.swapMarker.counterpart",
        "workerSwapCandidates.days.2026-11-30.turno"
    ]);
    assert.equal(informe.envios.documentos, 10);

    const [decidido, enviado] = informe.publicaciones;
    assert.deepEqual(decidido.origenes, ["*", "cambio-local", "reintento"]);
    assert.deepEqual(decidido.prefijos, ["*", "clockMarks", "data"]);
    assert.equal(decidido.compatibilidadCambio, true);
    assert.equal(decidido.pedidos, 1);
    assert.equal("unmatched" in decidido, false);
    assert.equal(enviado.documentos, 92);
    assert.equal(enviado.ok, true);
});

test("sin el monitor activo no hace nada y explica como activarlo", () => {
    const contexto = vm.createContext({ window: {}, console });
    assert.match(vm.runInContext(fuente, contexto), /\?perf=1/);
});

// El registro del modulo: ejecuta notePublishOrigin/takePublishOrigins reales.
function registro() {
    const tramo = (desde, hasta) => modulo.slice(modulo.indexOf(desde), modulo.indexOf(hasta, modulo.indexOf(desde)));
    const codigo = [
        tramo("const PROFILE_KEY_PREFIXES = [", "let activeWorkspace = null;"),
        tramo("const publishOrigins = new Set();", "// La misma firma que calcula publishLinkedWorkerDocsNow")
    ].join("\n");
    const contexto = vm.createContext({});
    vm.runInContext(codigo, contexto);
    return {
        anotar: (origen, claves) => vm.runInContext(`notePublishOrigin(${JSON.stringify(origen)}, ${JSON.stringify(claves)})`, contexto),
        tomar: () => vm.runInContext("takePublishOrigins()", contexto),
        listas: () => vm.runInContext(`({
            origenes: [...PUBLISH_ORIGIN_NAMES],
            prefijos: [...PROFILE_KEY_PREFIXES.map(p => p.slice(0, -1)), ...GLOBAL_RELEVANT_KEYS, ...PUBLISH_EXTRA_STATE_KEYS]
        })`, contexto)
    };
}

test("el registro del modulo solo anota origenes y prefijos de sus listas", () => {
    const r = registro();
    r.anotar("cambio-local", ["data_ana", "clockMarks_Persona Ficticia", "shiftAssignmentHistory_bruno", "attendanceMarks"]);
    r.anotar("ana", ["ana", `${UID_MINUSCULAS}`, RUT_PLANO, "mariaJose_data", "dataana"]);
    const { origins, keyPrefixes } = r.tomar();
    assert.equal(origins, "cambio-local,otro");
    assert.equal(keyPrefixes, "attendanceMarks,clockMarks,data,otro,shiftAssignmentHistory");
    assert.deepEqual({ ...r.tomar() }, { origins: "sin-origen", keyPrefixes: "" }, "se vacia al tomarlo");
});

test("las listas del fragmento coinciden con las del modulo", () => {
    const { origenes, prefijos } = registro().listas();
    const lista = nombre => {
        const bloque = fuente.slice(fuente.indexOf(`const ${nombre} = new Set([`), fuente.indexOf("]);", fuente.indexOf(`const ${nombre} = new Set([`)));
        return [...bloque.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    };
    assert.deepEqual(
        lista("ORIGENES").filter(o => o !== "otro" && o !== "sin-origen").sort(),
        [...origenes].sort()
    );
    assert.deepEqual(lista("PREFIJOS").filter(p => p !== "otro").sort(), [...prefijos].sort());
});

// Con eventos producidos por el MONITOR REAL (js/performanceMonitor.js), no
// armados a mano: recordPerformanceEvent guarda sus campos en `detail` y
// measurePerformance arriba. El fragmento anterior leia solo arriba y daba
// "0 pendientes" y `at: null` aunque hubiera datos (medicion de produccion
// 2026-12-01).
test("lee los campos tal como los guarda el monitor real", async () => {
    const almacen = new Map();
    globalThis.window = {
        location: { search: "?perf=1", pathname: "/", hash: "", hostname: "example.test" },
        localStorage: {
            getItem: k => (almacen.has(k) ? almacen.get(k) : null),
            setItem: (k, v) => almacen.set(k, String(v)),
            removeItem: k => almacen.delete(k)
        },
        dispatchEvent() {}
    };
    globalThis.CustomEvent ??= class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
    const monitor = await import("../js/performanceMonitor.js");
    monitor.initPerformanceMonitor({ enabled: true });

    monitor.recordPerformanceEvent("worker-app:verify-linked-docs", {
        type: "worker-app", pendingCount: 23, expectedCount: 92, checkedCount: 92, failedCount: 0, signatureConfirmed: false
    });
    monitor.recordPerformanceEvent("worker-app:linked-doc-differences", {
        type: "worker-app", pendingCount: 23,
        collectionCounts: "workerSwapCandidates:23",
        differingFields: "workerSwapCandidates.days",
        differingPaths: "workerSwapCandidates.days.2026-12-01.marks"
    });
    monitor.recordPerformanceEvent("worker-app:publish-linked-docs", {
        type: "worker-app", linkedCount: 46, targetCount: 1, requestedCount: 1, compatibilityChanged: false,
        unmatched: "ana", origins: "cambio-local", keyPrefixes: "data"
    });
    await monitor.measurePerformance(
        "worker-app:commit-worker-docs",
        () => new Promise(r => setTimeout(r, 130)),
        { documentCount: 2, collections: "workerMessageDirectory,workerSwapCandidates" },
        { asyncThreshold: 120 }
    );

    const { copiado } = ejecutar(window.TurnoPlusPerf.events());
    const informe = JSON.parse(copiado);
    const [verificacion] = informe.verificaciones;
    assert.equal(verificacion.pendientes, 23);
    assert.equal(verificacion.esperados, 92);
    assert.equal(verificacion.firmaConfirmada, false);
    assert.match(verificacion.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(informe.diferencias[0].pendientes, 23);
    assert.deepEqual(informe.diferencias[0].porColeccion, ["workerSwapCandidates:23"]);
    assert.deepEqual(informe.diferencias[0].rutas, ["workerSwapCandidates.days.2026-12-01.marks"]);
    const [decidido] = informe.publicaciones;
    assert.equal(decidido.objetivos, 1);
    assert.deepEqual(decidido.origenes, ["cambio-local"]);
    assert.deepEqual(decidido.prefijos, ["data"]);
    assert.equal(informe.envios.documentos, 2);
    assert.equal(copiado.includes('"ana"'), false);
    assert.equal("unmatched" in decidido, false);
});
