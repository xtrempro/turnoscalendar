// La verificacion del arranque confirma la firma de compatibilidad solo cuando
// comprobo TODO y nada cambio mientras esperaba; con eso la primera edicion de
// la sesion publica solo al trabajador tocado (antes: ~90 documentos). Datos
// ficticios.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
    confirmableVerifiedSignature,
    linkedDocsPublishScope
} from "../js/linkedDocsSignature.js";

const FIRMA = JSON.stringify(["Unidad Ficticia", true, ["u1|Ana Ficticia|Profesional"]]);
const OTRA_FIRMA = JSON.stringify(["Unidad Ficticia", true, ["u1|Ana Ficticia|Tecnico"]]);
const snapshot = (extra = {}) => ({ workspaceId: "ws-ficticio", generation: 3, signature: FIRMA, ...extra });
const verificacionCompleta = (extra = {}) => ({
    before: snapshot(),
    after: snapshot(),
    expectedCount: 92,
    checkedCount: 92,
    failedCount: 0,
    pendingCount: 0,
    ...extra
});
const normalize = value => String(value || "").toLowerCase();

test("verificacion completa sin pendientes: la primera edicion publica SOLO al trabajador tocado", () => {
    const confirmada = confirmableVerifiedSignature(verificacionCompleta());
    assert.equal(confirmada, FIRMA);

    const { compatibilityChanged, wanted } = linkedDocsPublishScope({
        signature: FIRMA,
        confirmedSignature: confirmada,
        targetNames: new Set(["Ana Ficticia"]),
        normalize
    });

    assert.equal(compatibilityChanged, false);
    assert.deepEqual([...wanted], ["ana ficticia"]);
});

test("sin firma confirmada (comportamiento anterior) la primera edicion publica a todos", () => {
    const { compatibilityChanged, wanted } = linkedDocsPublishScope({
        signature: FIRMA,
        confirmedSignature: "",
        targetNames: new Set(["Ana Ficticia"]),
        normalize
    });

    assert.equal(compatibilityChanged, true);
    assert.equal(wanted, null, "null = a todos");
});

test("un cambio REAL de compatibilidad sigue publicando a todos", () => {
    const { compatibilityChanged, wanted } = linkedDocsPublishScope({
        signature: OTRA_FIRMA,
        confirmedSignature: FIRMA,
        targetNames: new Set(["Ana Ficticia"]),
        normalize
    });

    assert.equal(compatibilityChanged, true);
    assert.equal(wanted, null);
});

test("sin objetivos se publica a todos aunque la firma este confirmada", () => {
    assert.equal(linkedDocsPublishScope({ signature: FIRMA, confirmedSignature: FIRMA, targetNames: null }).wanted, null);
    assert.equal(linkedDocsPublishScope({ signature: FIRMA, confirmedSignature: FIRMA, targetNames: new Set() }).wanted, null);
});

test("verificacion incompleta o fallida: no confirma nada", () => {
    const casos = {
        "un trabajador no se pudo armar": { failedCount: 2, checkedCount: 90 },
        "un solo documento fallo": { failedCount: 1, checkedCount: 91 },
        "se compararon menos de los esperados": { checkedCount: 80 },
        "no habia nada que comprobar": { expectedCount: 0, checkedCount: 0 },
        "quedo algo pendiente": { pendingCount: 3 },
        "sin firma al empezar": { before: snapshot({ signature: "" }), after: snapshot({ signature: "" }) }
    };

    for (const [caso, extra] of Object.entries(casos)) {
        assert.equal(confirmableVerifiedSignature(verificacionCompleta(extra)), "", caso);
    }
});

test("si algo cambio mientras se esperaba la verificacion, no confirma", () => {
    const casos = {
        "otra unidad": { after: snapshot({ workspaceId: "otra-unidad" }) },
        "sin unidad al terminar": { after: snapshot({ workspaceId: "" }) },
        "otra sesion de sincronizacion": { after: snapshot({ generation: 4 }) },
        "cambio la compatibilidad": { after: snapshot({ signature: OTRA_FIRMA }) }
    };

    for (const [caso, extra] of Object.entries(casos)) {
        assert.equal(confirmableVerifiedSignature(verificacionCompleta(extra)), "", caso);
    }
});

// El cableado en workerAppDataSync.js: las fotos se toman antes y despues de
// esperar, la firma solo se fija si se confirmo, y un trabajador fallido cuenta.
const cliente = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");

function grab(name) {
    const start = cliente.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
    assert.notEqual(start, -1, `no se encontro ${name}`);
    const next = cliente.slice(start + 1).search(/^(?:export )?(?:async )?function /m);
    return cliente.slice(start, next === -1 ? undefined : start + 1 + next);
}

test("la verificacion toma la foto ANTES de esperar y otra al terminar", () => {
    const fn = grab("verifyLinkedWorkerDocs");

    assert.match(fn, /const before = verificationSnapshot\(workspace\);[\s\S]*await pendingLinkedWorkerDocs\(workspace\)/);
    assert.match(fn, /after: verificationSnapshot\(currentWorkspace\(\)\)/);
    assert.match(fn, /if \(confirmed\) lastSwapCompatibilitySignature = confirmed;/);
    // Con pendientes se reponen y solo se confirma si se repusieron TODOS (el
    // flujo real se ejecuta en linked-docs-publish-flow.test.mjs).
    assert.match(fn, /await commitWorkerDocBatches\(pending, workspace\.id\);\s*repairedCount = pending\.length;/);
    assert.match(fn, /pendingCount: pending\.length,\s*repairedCount\s*\}\);/);
});

test("la foto incluye unidad, sesion de sincronizacion y firma con el mismo universo que la publicacion", () => {
    const foto = grab("verificationSnapshot");
    assert.match(foto, /workspaceId:/);
    assert.match(foto, /generation: syncGeneration/);
    assert.match(foto, /currentLinkedSwapSignature\(workspace\)/);

    const firma = grab("currentLinkedSwapSignature");
    assert.match(firma, /selectPrimaryLinkedProfiles\(/);
    assert.match(firma, /swapCompatibilitySignature\(workspace, primary\)/);
});

test("un trabajador que no se pudo armar cuenta como fallido", () => {
    const fn = grab("buildLinkedWorkerDocsForWorkspace");
    assert.match(fn, /const expectedCount = primary\.length \* 2;/);
    assert.match(fn, /failedCount \+= 2 - \(documents\.length - built\);/);
    assert.match(fn, /return \{ documents, expectedCount, failedCount \};/);
});

// Reparacion completa (2026-12-01): con pendientes, confirma solo si se
// repusieron TODOS, y siguen valiendo las demas protecciones.
test("con pendientes confirma solo si se repusieron todos", () => {
    const foto = { workspaceId: "u", generation: 3, repairs: 0, signature: "firma" };
    const base = { before: foto, after: { ...foto }, expectedCount: 92, checkedCount: 92, failedCount: 0 };

    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 23 }), "firma");
    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 0 }), "", "envio fallido");
    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 22 }), "", "parcial");
    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 23, failedCount: 2, checkedCount: 90 }), "", "un trabajador sin comparar");
    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 23, after: { ...foto, repairs: 1 } }), "", "reparacion pedida mientras tanto");
    assert.equal(confirmableVerifiedSignature({ ...base, pendingCount: 23, repairedCount: 23, after: { ...foto, generation: 4 } }), "", "otra sesion");
});
