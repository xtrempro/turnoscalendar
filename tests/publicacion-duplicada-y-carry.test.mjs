import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runtime, runMenuSelection, actualFunction, calendarSource } from "./helpers/linked-publication-runtime.mjs";

test("menu: el motivo tardio repite los dos documentos aunque su contenido sea identico", async () => {
    const s = await runtime({ rotationType: "libre" });
    await runMenuSelection(s);
    const { linkedDocChanged } = await import("../js/serverLinkedDocs.js");
    assert.equal(s.builtPayloads.length, 4);
    for (let i = 0; i < 2; i++) assert.equal(linkedDocChanged(s.builtPayloads[i].payload, s.builtPayloads[i + 2].payload), false);
    const decisions = s.trace.filter(e => e.type === "worker-app:publish-linked-docs");
    assert.deepEqual(decisions.map(e => [e.at, e.detail.origins, e.detail.keyPrefixes]), [
        [3000, "cambio-local", "data"], [4500, "evento-calendario", ""]
    ]);
    const counts = { publications: s.commits.length, documents: s.commits.flat().length, projections: s.trace.filter(e => e.type === "projection").length, flushes: s.trace.filter(e => e.type === "flush").length };
    console.info("menu-delayed-reason", counts);
    assert.equal(counts.projections, 2, "el motivo es un cambio REAL del insumo para reportes: necesita proyeccion nueva");
    assert.equal(counts.flushes, 2, "tambien la mutacion data_ debe llegar al servidor ANTES de su proyeccion");
    assert.equal(counts.documents, 2, "la repeticion identica no debe reescribir docs PWA");
    assert.ok(s.notifications.some(e => e.source === "main_calendar_manual_edit"));
    assert.ok(s.notifications.some(e => e.source === "manual_extra"));
    const options = { workspace: s.workspace, link: s.links[0] };
    const withReason = await s.engine.buildFullProjection(s.profile.name, options, new Date(2026, 11, 1));
    const rawReplacements = s.values.get("replacements");
    s.values.set("replacements", "[]");
    const withoutReason = await s.engine.buildFullProjection(s.profile.name, options, new Date(2026, 11, 1));
    s.values.set("replacements", rawReplacements);
    const { withoutVolatileFields } = await import("../js/serverLinkedDocs.js");
    assert.notDeepEqual(withoutVolatileFields(withReason), withoutVolatileFields(withoutReason), "el motivo cambia el resultado real de la proyeccion");
    assert.ok(JSON.stringify(withReason).includes("Motivo ficticio"));
});

test("menu: cancelar el motivo conserva la publicacion del turno y su aviso", async () => {
    const s = await runtime({ rotationType: "libre" });
    await runMenuSelection(s, { cancel: true });
    assert.equal(s.commits.flat().length, 2);
    assert.equal(s.trace.filter(e => e.type === "projection").length, 1);
    assert.ok(s.notifications.some(e => e.source === "main_calendar_manual_edit"));
});

test("recibos: un cambio real se envia, el repetido se omite y al vencer se reescribe", async () => {
    const s = await runtime();
    s.storage.saveProfileDayTurn("2026-11-15", 2, s.profile.name);
    await s.advance(3000);
    assert.equal(s.commits.flat().length, 2);
    await s.run(`publishLinkedWorkerDocsNow(new Set([${JSON.stringify(s.profile.name)}]))`);
    assert.equal(s.commits.flat().length, 2);
    s.storage.saveProfileDayTurn("2026-11-15", 1, s.profile.name);
    await s.advance(3000);
    assert.equal(s.commits.flat().length, 3, "cambio de calendario: solo candidato, el directorio es identico");
    await s.advance(10001);
    await s.run(`publishLinkedWorkerDocsNow(new Set([${JSON.stringify(s.profile.name)}]))`);
    assert.equal(s.commits.flat().length, 5, "no se confia indefinidamente en el recibo local");
});

test("recibos: una reparacion completa fuerza escritura y un fallo no confirma", async () => {
    const s = await runtime();
    await s.run(`publishLinkedWorkerDocsNow(new Set([${JSON.stringify(s.profile.name)}]))`);
    const commit = s.context.commitWorkerDocBatches;
    s.context.commitWorkerDocBatches = async () => { throw new Error("fallo ficticio"); };
    s.run("invalidateSwapCompatibilitySignature()");
    await s.run("publishLinkedWorkerDocsNow(null)");
    assert.equal(s.run("lastSwapCompatibilitySignature"), "");
    s.context.commitWorkerDocBatches = commit;
    await s.run(`publishLinkedWorkerDocsNow(new Set([${JSON.stringify(s.profile.name)}]))`);
    assert.equal(s.commits.flat().length, 4, "fallo obliga a reparar sin omitir docs");
});

test("vaciado sin confirmacion no crea solicitud de proyeccion y conserva reintento", async () => {
    const s = await runtime();
    s.context.flushPendingFirebaseAppStateEntries = async () => ({ flushed: false, reason: "offline" });
    s.storage.saveProfileDayTurn("2026-11-15", 2, s.profile.name);
    await s.advance(3000);
    assert.equal(s.trace.filter(e => e.type === "projection").length, 0);
    assert.equal(s.run("dirtyProfileNames.size"), 1);
    assert.equal(s.run("hotPublishNeedsLocalStateFlush"), true);
});

test("una mutacion local exige vaciado confirmado antes de crear projectionRequests", async () => {
    const s = await runtime();
    s.storage.saveProfileDayTurn("2026-11-15", 2, s.profile.name);
    await s.advance(3000);
    const operations = s.trace.filter(e => ["flush", "projection"].includes(e.type));
    assert.deepEqual(operations.map(e => e.type), ["flush", "projection"]);
    assert.ok(operations[0].keys.includes(`data_${s.profile.name}`));
});

test("carry: recalcular sin editar guarda formato viejo pero no publica PWA ni pide proyeccion", async () => {
    const s = await runtime();
    s.context.currentDate = new Date(2026, 11, 1);
    s.context.calculateCarryOver = s.hours.calculateCarryOver;
    s.context.waitCalendarIdle = async () => {};
    s.context.runDeferredTimelineUpdate = async () => {};
    s.context.startPerformanceSpan = () => () => {};
    s.context.measurePerformance = (_name, fn) => fn();
    s.context.calendarDirectEditRefreshTimer = 0;
    s.context.calendarHeavyUpdateRequest = 0;
    s.context.calendarHeavyUpdateTimer = 0;
    s.context.context = { profile: s.profile.name, y: 2026, m: 11, days: 31, holidays: {}, data: {} };
    vm.runInContext(actualFunction(calendarSource, "runCalendarHeavyUpdates"), s.context);
    const key = `carry_${s.profile.name}_2027_0`;
    const before = s.persistence.getRaw(key);
    s.run("runCalendarHeavyUpdates({}, context)");
    await s.drain();
    const after = s.persistence.getRaw(key);
    assert.notEqual(before, after, "abrir un mes materializa carry aunque no haya edicion");
    assert.deepEqual(JSON.parse(after), { d: 0, n: 0 }, "formato compartido legacy");
    await s.advance(3000);
    console.info("carry-without-edit", { changedRaw: before !== after, publications: s.commits.length, documents: s.commits.flat().length, projections: s.trace.filter(e => e.type === "projection").length });
    assert.equal(s.commits.flat().length, 0);
    assert.equal(s.trace.filter(e => e.type === "projection").length, 0);
    // El otro escritor real del calendario llega al mismo valor, sin reabrir
    // un ciclo de escritura, notificacion o publicacion.
    s.context.resolveWorkerId = () => s.profile.id;
    s.context.lastCalendarView = { workerId: s.profile.id, year: 2026, month: 11, holidays: {} };
    s.context.calculateWorkerMonthTotals = s.hours.calculateWorkerMonthTotals;
    vm.runInContext(actualFunction(calendarSource, "updateWorkerSummary"), s.context);
    s.run("updateWorkerSummary()");
    assert.equal(s.persistence.getRaw(key), after);
    assert.equal(s.diskWrites.filter(k => k === key).length, 1);
});

test("carry estable: sin alternancia ni resincronizacion al recalcular el mismo estado", async () => {
    const s = await runtime();
    const key = `carry_${s.profile.name}_2027_0`;
    let changed = 0;
    s.win.addEventListener("proturnos:persistenceChanged", event => { if (event.detail.keys.includes(key)) changed++; });
    s.storage.saveCarry(2027, 0, { d: 1.29999999, n: 7 });
    const first = s.persistence.getRaw(key);
    for (let i = 0; i < 20; i++) s.storage.saveCarry(2027, 0, { d: i % 2 ? 1.3 : 1.29999999, n: 7 });
    assert.equal(s.persistence.getRaw(key), first);
    assert.equal(changed, 1, "solo la primera escritura emite un cambio sincronizable");
    assert.equal(s.diskWrites.filter(k => k === key).length, 1, "no repetir tampoco setItem con texto identico");
});

test("carry no interviene en candidatos ni proyeccion completa, incluidos reportes y HH.EE", async () => {
    const s = await runtime();
    const options = { workspace: s.workspace, link: s.links[0] };
    const first = await s.engine.buildFullProjection(s.profile.name, options, new Date(2026, 11, 1));
    const firstLinked = await s.engine.buildLinkedWorkerDocuments(s.workspace, s.links, "2026-12-01T00:00:00Z");
    s.values.set(`carry_${s.profile.name}_2026_11`, '{"d":999,"n":777}');
    const second = await s.engine.buildFullProjection(s.profile.name, options, new Date(2026, 11, 1));
    const secondLinked = await s.engine.buildLinkedWorkerDocuments(s.workspace, s.links, "2026-12-01T00:00:02Z");
    const { withoutVolatileFields } = await import("../js/serverLinkedDocs.js");
    assert.deepEqual(withoutVolatileFields(second), withoutVolatileFields(first));
    assert.deepEqual(withoutVolatileFields(secondLinked), withoutVolatileFields(firstLinked));
});

test("carry conserva su sincronizacion legacy: dos entradas al crear, cero si es igual", async () => {
    const s = await runtime();
    const { planPartialStateEntries, mergePartialStateEntries } = await import("../js/firebasePartialState.js");
    const { stateModuleForKey } = await import("../js/firebaseStateModules.js");
    const key = `carry_${s.profile.name}_2027_0`;
    const plan = (previous, next) => planPartialStateEntries({ keys: [key], changes: { [key]: { previous, next } }, moduleForKey: stateModuleForKey });
    const raw = '{"d":1.3,"n":7}';
    const entries = plan(null, raw);
    assert.equal(entries.length, 2);
    assert.ok(entries.every(e => e.moduleId === "hours"));
    assert.deepEqual(JSON.parse(mergePartialStateEntries({}, entries)[key]), JSON.parse(raw));
    assert.equal(plan(raw, raw).length, 0);
    assert.equal(plan(raw, '{"d":1.3,"n":8}').length, 1);
});
