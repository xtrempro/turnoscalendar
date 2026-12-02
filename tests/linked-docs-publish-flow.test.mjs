// Ejecuta el flujo REAL de publicacion a los enlazados (publishLinkedWorkerDocsNow
// y verifyLinkedWorkerDocs, tal como estan en js/workerAppDataSync.js) contra un
// Firestore falso. Solo datos ficticios.
//
// Lo que se prueba (2026-11-30): la firma de compatibilidad se confirma solo
// cuando una publicacion completa preparo y envio TODOS los documentos y nada
// cambio mientras tanto; una publicacion que falla, aunque sea parcialmente,
// deja pendiente la reparacion (la proxima vuelve a ser completa).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {
    confirmableVerifiedSignature,
    linkedDocsPublishScope,
    settlePublishedSignature
} from "../js/linkedDocsSignature.js";
import {
    selectPrimaryLinkedProfiles,
    workerLinkRecency,
    linkedDocChanged,
    withoutVolatileFields
} from "../js/serverLinkedDocs.js";

const source = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");
const start = source.indexOf("// Se firma el RESULTADO de canSwapProfiles");
const end = source.indexOf("// API publica: siempre exige perfiles concretos.");
assert.ok(start > 0 && end > start, "no se encontro el tramo de publicacion");
const tramo = source.slice(start, end);

const PERSONAS = ["Ana Ficticia", "Bruno Ficticio", "Carla Ficticia"];

function escenario() {
    const profiles = PERSONAS.map(name => ({ name, estamento: "Tecnico", profession: "TM" }));
    const links = PERSONAS.map((name, index) => ({ uid: `uid-${index}`, profileName: name }));
    // Como el getRotativa REAL: un objeto { type, start }, y se entrega una copia.
    // Con texto plano no se veia que la firma lo unia como "[object Object]".
    const rotativas = Object.fromEntries(PERSONAS.map(name => [name, { type: "4turno", start: "2026-01-05" }]));
    const commits = [];
    const stored = new Map();
    const control = {
        failBuildFor: new Set(),
        failCommit: false,
        duringCommit: null,
        duringRead: null,
        built: 0,
        primed: 0,
        primedLate: false,
        fullRepublish: 0,
        workspace: { id: "unidad-ficticia", name: "Unidad Ficticia" }
    };

    const context = vm.createContext({
        console: { warn() {} },
        syncGeneration: 1,
        // Feriados: se cuenta el precalentado y se detecta si llega DESPUES de
        // empezar a armar documentos (eso dejaba a un Diurno trabajando en
        // feriado, produccion 2026-12-01).
        primeScheduleHolidays: async () => { control.primed++; control.builtAtPrime = control.built; },
        // La red de la verificacion: si algo revienta, republica a todos.
        publishLinkedWorkerDocs: async () => { control.fullRepublish++; },
        getTurnChangeConfig: () => ({}),
        getRotativa: name => ({ ...rotativas[name] }),
        getProfiles: () => profiles,
        getWorkerAppLinkList: () => links,
        findProfileForLink: (link, list) => list.find(p => p.name === link.profileName) || null,
        selectPrimaryLinkedProfiles,
        workerLinkRecency,
        linkedDocChanged,
        withoutVolatileFields,
        confirmableVerifiedSignature,
        linkedDocsPublishScope,
        settlePublishedSignature,
        // Compatibles: todos con todos. Aqui la firma la mueve la rotativa; el
        // canSwapProfiles real se prueba en firma-compatibilidad-real.test.mjs.
        compatibleWorkerUidsFor: (link, _profile, primary) =>
            primary.map(item => item.link.uid).filter(uid => uid !== link.uid).sort(),
        currentWorkspace: () => control.workspace,
        normalizeText: value => String(value || "").trim().toLowerCase(),
        recordPerformanceEvent() {},
        waitWorkerAppIdle: async () => {},
        retireDuplicateWorkerLinkDocs: async () => {},
        buildWorkerMessageDirectoryPayload: (link, profile, _ws, nowISO) => {
            control.built++;
            if (control.failBuildFor.has(profile.name)) throw new Error("perfil roto");
            return { worker: profile.name, updatedAtISO: nowISO };
        },
        buildSwapCandidatePayload: (link, profile, _ws, primary, nowISO) => ({
            worker: profile.name,
            compatibleWorkerUids: primary.map(item => item.link.uid).filter(uid => uid !== link.uid),
            updatedAtISO: nowISO
        }),
        computeProfileSchedule: () => ({}),
        computeProfileScheduleCooperative: async () => ({}),
        commitWorkerDocBatches: async (documents, workspaceId) => {
            if (control.duringCommit) control.duringCommit();
            if (control.failCommit) throw new Error("sin conexion");
            commits.push(documents.map(d => `${d.collection}/${d.uid}`));
            documents.forEach(d => stored.set(`${d.collection}/${d.uid}`, d.payload));
            return documents.length;
        },
        getFirebaseServices: async () => ({
            db: {},
            firestoreModule: {
                collection: (_db, ..._path) => _path[_path.length - 1],
                getDocs: async name => {
                    if (control.duringRead) control.duringRead();
                    const docs = [...stored.entries()]
                        .filter(([key]) => key.startsWith(`${name}/`))
                        .map(([key, data]) => ({
                            id: key.split("/")[1],
                            // Un documento "viejo": lo que hay en Firestore difiere.
                            data: () => (control.storedOverride?.includes(key)
                                ? { ...data, days: { "2026-12-08": { turno: 4, label: "Diurno" } } }
                                : data)
                        }));
                    return { forEach: fn => docs.forEach(fn) };
                }
            }
        })
    });
    vm.runInContext(tramo, context);

    const run = code => vm.runInContext(code, context);
    return {
        control,
        commits,
        rotativas,
        run,
        publish: names => run(`publishLinkedWorkerDocsNow(${names ? `new Set(${JSON.stringify(names)})` : "null"})`),
        verify: () => run("verifyLinkedWorkerDocs()"),
        signature: () => run("lastSwapCompatibilitySignature"),
        lastCommitSize: () => commits.at(-1)?.length ?? 0
    };
}

test("una publicacion completa que envia todo confirma la firma y la edicion siguiente va solo al tocado", async () => {
    const s = escenario();
    await s.publish(null);
    assert.equal(s.lastCommitSize(), 6);
    assert.notEqual(s.signature(), "");
    await s.publish(["Ana Ficticia"]);
    assert.deepEqual([...s.commits.at(-1)], ["workerMessageDirectory/uid-0", "workerSwapCandidates/uid-0"]);
});

test("una publicacion completa con un trabajador que no se pudo preparar no confirma y la siguiente repara a todos", async () => {
    const s = escenario();
    s.control.failBuildFor.add("Bruno Ficticio");
    await s.publish(null);
    assert.equal(s.lastCommitSize(), 5, "el resto si sale");
    assert.equal(s.signature(), "");
    s.control.failBuildFor.clear();
    await s.publish(["Ana Ficticia"]);
    assert.equal(s.lastCommitSize(), 6, "sin firma confirmada se publica completo");
    assert.notEqual(s.signature(), "");
});

test("si el envio falla no se confirma y la siguiente edicion publica completo", async () => {
    const s = escenario();
    s.control.failCommit = true;
    await s.publish(null);
    assert.equal(s.signature(), "");
    s.control.failCommit = false;
    await s.publish(["Ana Ficticia"]);
    assert.equal(s.lastCommitSize(), 6);
});

test("una publicacion DIRIGIDA que falla invalida la firma ya confirmada", async () => {
    const s = escenario();
    await s.publish(null);
    const confirmed = s.signature();
    assert.notEqual(confirmed, "");

    s.control.failBuildFor.add("Ana Ficticia");
    await s.publish(["Ana Ficticia"]);
    assert.equal(s.signature(), "", "el documento de Ana no llego: queda pendiente");

    s.control.failBuildFor.clear();
    await s.publish(["Bruno Ficticio"]);
    assert.equal(s.lastCommitSize(), 6, "la reparacion alcanza tambien a Ana");

    s.control.failCommit = true;
    await s.publish(["Bruno Ficticio"]);
    assert.equal(s.signature(), "", "un envio dirigido fallido tambien invalida");
});

test("cambiar SOLO el inicio de la rotativa (misma clase) tambien cuenta como cambio de compatibilidad", async () => {
    // canSwapProfiles compara la BASE de la rotativa (haveSameBaseRotation), no
    // solo si es diurno: un inicio distinto puede volver compatibles a dos.
    const s = escenario();
    await s.publish(null);
    s.rotativas["Carla Ficticia"] = { type: "4turno", start: "2026-01-06" };
    await s.publish(["Ana Ficticia"]);
    assert.equal(s.lastCommitSize(), 6);
});

test("un cambio real de compatibilidad publica a todos aunque se pida uno", async () => {
    const s = escenario();
    await s.publish(null);
    s.rotativas["Carla Ficticia"] = { type: "diurno", start: "2026-01-05" };
    await s.publish(["Ana Ficticia"]);
    assert.equal(s.lastCommitSize(), 6);
});

for (const [nombre, cambio] of [
    ["otra unidad", s => { s.control.workspace = { id: "otra-unidad", name: "Otra" }; }],
    ["otra sesion de sincronizacion", s => s.run("syncGeneration++")],
    ["otra compatibilidad", s => { s.rotativas["Bruno Ficticio"] = { type: "diurno", start: "2026-01-05" }; }],
    ["una reparacion pedida por otra publicacion", s => s.run("invalidateSwapCompatibilitySignature()")]
]) {
    test(`si durante el envio cambia ${nombre} no se confirma`, async () => {
        const s = escenario();
        s.control.duringCommit = () => { s.control.duringCommit = null; cambio(s); };
        await s.publish(null);
        assert.equal(s.signature(), "");
    });

    test(`si durante la verificacion cambia ${nombre} no se confirma`, async () => {
        const s = escenario();
        await s.publish(null);
        s.run('lastSwapCompatibilitySignature = ""');
        s.control.duringRead = () => { s.control.duringRead = null; cambio(s); };
        await s.verify();
        assert.equal(s.signature(), "");
    });
}

test("la verificacion confirma cuando todo lo publicado coincide, y no si falta un trabajador", async () => {
    const s = escenario();
    await s.publish(null);
    s.run('lastSwapCompatibilitySignature = ""');
    await s.verify();
    assert.notEqual(s.signature(), "");

    s.run('lastSwapCompatibilitySignature = ""');
    s.control.failBuildFor.add("Carla Ficticia");
    await s.verify();
    assert.equal(s.signature(), "", "Carla no se pudo comparar: no se confirma");
});

// ───────── Reparacion del arranque (2026-12-01) ─────────
// En produccion cada arranque reponia 23 documentos y, como la regla exigia
// "0 pendientes", la firma nunca se confirmaba: la primera edicion volvia a
// publicar a los 46. Ahora una reparacion COMPLETA y exitosa tambien confirma.
test("la verificacion repone SOLO lo distinto y, si lo repuso todo, confirma la firma", async () => {
    const s = escenario();
    await s.publish(null);
    s.run('lastSwapCompatibilitySignature = ""');
    // El servidor reescribio mal el candidato de Bruno (un feriado como Diurno).
    s.commits.length = 0;
    s.control.storedOverride = ["workerSwapCandidates/uid-1"];
    await s.verify();
    assert.deepEqual(s.commits.map(c => [...c]), [["workerSwapCandidates/uid-1"]], "repone solo el distinto");
    assert.notEqual(s.signature(), "", "reparacion completa: la firma queda confirmada");

    await s.publish(["Ana Ficticia"]);
    assert.equal(s.lastCommitSize(), 2, "la primera edicion ya no publica a todos");
});

test("si la reparacion falla no confirma y cae en la red (publicacion completa)", async () => {
    const s = escenario();
    await s.publish(null);
    s.run('lastSwapCompatibilitySignature = ""');
    s.control.storedOverride = ["workerSwapCandidates/uid-1"];
    s.control.failCommit = true;
    await s.verify();
    assert.equal(s.signature(), "");
    assert.equal(s.control.fullRepublish, 1);
});

for (const [nombre, cambio] of [
    ["otra unidad", s => { s.control.workspace = { id: "otra-unidad", name: "Otra" }; }],
    ["otra sesion de sincronizacion", s => s.run("syncGeneration++")],
    ["otra compatibilidad", s => { s.rotativas["Bruno Ficticio"] = { type: "diurno", start: "2026-01-05" }; }],
    ["una reparacion pedida por otra publicacion", s => s.run("invalidateSwapCompatibilitySignature()")]
]) {
    test(`si durante la REPARACION cambia ${nombre} no se confirma`, async () => {
        const s = escenario();
        await s.publish(null);
        s.run('lastSwapCompatibilitySignature = ""');
        s.control.storedOverride = ["workerSwapCandidates/uid-1"];
        s.control.duringCommit = () => { s.control.duringCommit = null; cambio(s); };
        await s.verify();
        assert.equal(s.signature(), "");
    });
}

test("los feriados se calientan ANTES de armar documentos, al verificar y al publicar", async () => {
    const s = escenario();
    await s.publish(null);
    assert.equal(s.control.primed, 1);
    assert.equal(s.control.builtAtPrime, 0, "publicar: se calienta antes del primer documento");

    const antes = s.control.built;
    await s.verify();
    assert.equal(s.control.primed, 2);
    assert.equal(s.control.builtAtPrime, antes, "verificar: se calienta antes del primer documento");
});
