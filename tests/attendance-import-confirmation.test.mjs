import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { requireConfirmedStateSave } from "../js/firebaseStateConfirmation.js";

class MemoryStorage {
    values = new Map();
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.values.set(key, String(value)); }
    removeItem(key) { this.values.delete(key); }
    clear() { this.values.clear(); }
}

const events = [];
globalThis.localStorage = new MemoryStorage();
globalThis.window = {
    dispatchEvent: event => events.push(event),
    addEventListener() {},
    removeEventListener() {}
};
globalThis.CustomEvent = class {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
};
const attendance = await import("../js/attendanceImport.js");
const fixture = await readFile(new URL("./fixtures/registro-asistencia.xls", import.meta.url));
const main = await readFile(new URL("../js/main.js", import.meta.url), "utf8");
const workspacePermissions = await import("../js/workspacePermissions.js");
// El flujo debe recibir solo las dependencias que main realmente importa.
// Inyectar canEditMenu a mano ocultaba la importacion ausente en produccion.
const permissionImports = main.match(
    /import\s*\{([^}]+)\}\s*from\s*["']\.\/workspacePermissions\.js["']/
)[1].split(",").map(name => name.trim()).filter(Boolean);
const binding = main.slice(
    main.indexOf("function bindAttendanceImport()"),
    main.indexOf("function renderHheeReturnTransferControl(")
);

function importUI({ flush = async () => ({ flushed: true }), canEdit = true } = {}) {
    localStorage.clear();
    events.length = 0;
    let change;
    const alerts = [];
    const status = { textContent: "", className: "" };
    const input = {
        dataset: {},
        files: [{
            name: "registro.xls",
            arrayBuffer: async () => fixture.buffer.slice(
                fixture.byteOffset, fixture.byteOffset + fixture.byteLength
            )
        }],
        addEventListener: (_type, handler) => { change = handler; }
    };
    const calls = [];
    const permissionBindings = Object.fromEntries(permissionImports.map(name => {
        const [imported, local = imported] = name.split(/\s+as\s+/);
        const exported = workspacePermissions[imported];
        return [local, imported === "canEditMenu" ? key => {
            assert.equal(key, "clockmarks");
            return canEdit && exported(key);
        } : exported];
    }));
    const context = vm.createContext({
        ...permissionBindings,
        DOM: { attendanceImportInput: input, attendanceImportStatus: status },
        document: { body: { dataset: { activeView: "home" } } },
        console: { warn() {} },
        importAttendanceFile: attendance.importAttendanceFile,
        ATTENDANCE_STATE_KEYS: attendance.ATTENDANCE_STATE_KEYS,
        requireConfirmedStateSave,
        flushPendingFirebaseAppStateEntries: async options => {
            calls.push([...options.keys]);
            return flush(options);
        },
        formatImportDate: value => value,
        refreshAll() {},
        showAppToast() {},
        showAlert: (message, options) => { alerts.push({ message, ...options }); }
    });
    vm.runInContext(`${binding}\nbindAttendanceImport();`, context);
    return { upload: () => change(), alerts, status, calls };
}

test("la carga usa el permiso importado por main y llega a confirmar el guardado", async () => {
    const ui = importUI();
    await ui.upload();
    assert.equal(ui.calls.length, 1, "la comprobacion de permiso debe permitir leer y guardar el archivo");
    assert.equal(ui.alerts[0].title, "Registro del reloj cargado");
});

test("la carga espera la confirmacion del servidor antes de anunciar exito", async () => {
    let confirm;
    let started;
    const saving = new Promise(resolve => { started = resolve; });
    const ui = importUI({ flush: () => {
        started();
        return new Promise(resolve => { confirm = resolve; });
    } });
    const pending = ui.upload();
    await saving;
    assert.equal(ui.alerts.length, 0);
    assert.match(ui.status.textContent, /Confirmando/);
    assert.deepEqual(ui.calls, [["attendanceMarks", "attendanceMarksImportedAt"]]);
    confirm({ flushed: true });
    await pending;
    assert.equal(ui.alerts[0].title, "Registro del reloj cargado");
    assert.match(ui.alerts[0].message, /Guardado confirmado en el servidor/);
});

for (const reason of ["no-workspace", "no-writable-entries", "rejected-entries"]) {
    test(`un guardado ${reason} conserva las marcas y no anuncia exito`, async () => {
        const ui = importUI({ flush: async () => ({ flushed: false, reason }) });
        await ui.upload();
        assert.equal(ui.alerts[0].title, "No se pudo cargar el registro");
        assert.match(ui.alerts[0].message, /No se pudo confirmar/);
        assert.ok(localStorage.getItem("attendanceMarks"));
    });
}

test("repetir la planilla tras un fallo reintenta guardar y republica sin duplicar", async () => {
    let attempts = 0;
    const ui = importUI({ flush: async () => {
        if (++attempts === 1) throw new Error("sin conexion");
        return { flushed: true };
    } });
    await ui.upload();
    assert.equal(ui.alerts[0].tone, "danger");
    const stored = localStorage.getItem("attendanceMarks");
    events.length = 0;
    await ui.upload();
    assert.equal(attempts, 2);
    assert.equal(localStorage.getItem("attendanceMarks"), stored);
    assert.equal(ui.alerts[1].title, "Registro del reloj cargado");
    assert.match(ui.alerts[1].message, /17 marca\(s\) ya estaban/);
    const published = events.find(event => event.type === "proturnos:attendanceMarksChanged");
    assert.ok(published, "las marcas repetidas deben volver a solicitar su proyeccion");
    assert.equal(published.detail.added, 0);
    assert.deepEqual(published.detail.ruts, ["17816632-8"]);
});

test("un supervisor sin permiso no modifica ni intenta subir las marcaciones", async () => {
    const ui = importUI({ canEdit: false });
    await ui.upload();
    assert.match(ui.alerts[0].message, /No tienes permiso/);
    assert.equal(localStorage.getItem("attendanceMarks"), null);
    assert.equal(ui.calls.length, 0);
});

const worker = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");
const publisher = worker.slice(
    worker.indexOf("async function publishHotNow()"),
    worker.indexOf("// La programacion es la MISMA para todo el workspace")
);

test("una proyeccion sin guardado confirmado queda pendiente y se publica al reintentar", async () => {
    const writes = [];
    const retries = [];
    let flushed = false;
    const context = vm.createContext({
        activeWorkspace: { id: "unidad" },
        getWorkerAppLinkList: () => [{ uid: "trabajador" }],
        getProfiles: () => [],
        dirtyProfileNames: new Set(["Perfil"]),
        dirtyWorkerUids: new Set(),
        hotPublishNeedsLocalStateFlush: true,
        hotPublishExtraStateKeys: new Set(["attendanceMarks"]),
        hotPublishRequested: true,
        syncGeneration: 1,
        HOT_PUBLISH_DELAY_MS: 12000,
        scheduleHotPublish: delay => retries.push(delay),
        publishSharedScheduleNow: async () => {},
        currentWorkspace: () => ({ id: "unidad" }),
        requireConfirmedStateSave,
        flushWorkerAppProjectionState: async () => ({ flushed, reason: "no-writable-entries" }),
        getFirebaseServices: async () => ({
            db: {},
            firestoreModule: {
                collection: (...args) => args,
                doc: value => value,
                serverTimestamp: () => "ahora",
                setDoc: async (_ref, value) => writes.push(value)
            }
        }),
        recordPerformanceEvent() {},
        // Diagnostico del origen de las publicaciones (2026-11-30).
        notePublishOrigin() {},
        publishLinkedWorkerDocs: async () => {},
        console: { warn() {} }
    });
    vm.runInContext(publisher, context);
    await vm.runInContext("publishHotNow()", context);
    assert.equal(writes.length, 0, "no se debe pedir una proyeccion de datos viejos");
    assert.equal(context.dirtyProfileNames.has("Perfil"), true);
    assert.equal(context.hotPublishExtraStateKeys.has("attendanceMarks"), true);
    assert.equal(context.hotPublishNeedsLocalStateFlush, true);
    assert.deepEqual(retries, [12000], "el reintento necesita un timer, no solo datos pendientes");
    flushed = true;
    await vm.runInContext("publishHotNow()", context);
    assert.equal(writes.length, 1);
    assert.deepEqual([...writes[0].profiles], ["Perfil"]);
    assert.equal(context.dirtyProfileNames.size, 0);
});
