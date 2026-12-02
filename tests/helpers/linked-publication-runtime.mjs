// Real application functions, fictitious storage, deterministic timers and a
// Firestore boundary in memory. No network and no production data.
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { execFileSync } from "node:child_process";

const baseline = process.env.PROTURNOS_REPRO_BASELINE === "1";
const original = path => execFileSync("git", ["show", `c33f9e0:${path}`], { encoding: "utf8" });
export const syncSource = baseline ? original("js/workerAppDataSync.js") : await readFile(new URL("../../js/workerAppDataSync.js", import.meta.url), "utf8");
export const calendarSource = await readFile(new URL("../../js/calendar.js", import.meta.url), "utf8");
export function actualFunction(source, name) {
    const match = source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}\\r?$`, "m"));
    if (!match) throw new Error(`Missing function ${name}`);
    return match[0].replace(/^export /, "");
}

export async function runtime({ rotationType = "4turno" } = {}) {
    const values = new Map();
    const diskWrites = [];
    globalThis.localStorage = {
        get length() { return values.size; }, key: i => [...values.keys()][i] ?? null,
        getItem: k => values.get(k) ?? null,
        setItem: (k, v) => { diskWrites.push(k); values.set(k, String(v)); },
        removeItem: k => values.delete(k), clear: () => values.clear()
    };
    const listeners = new Map();
    const win = {
        location: { search: "", hostname: "localhost" },
        addEventListener: (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
        removeEventListener() {},
        dispatchEvent: event => { for (const fn of listeners.get(event.type) || []) fn(event); return true; },
        calendarDirectEditEnabled: () => false
    };
    globalThis.window = win;
    globalThis.CustomEvent = class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
    const el = { addEventListener() {}, style: {}, dataset: {}, classList: { add() {}, remove() {} } };
    globalThis.document = { body: el, documentElement: el, addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ ...el }) };
    win.document = document;
    globalThis.fetch = async () => { throw new Error("Network disabled in fixture"); };
    const persistence = await import("../../js/persistence.js");
    const storage = { ...await import("../../js/storage.js") };
    if (baseline) {
        const legacy = vm.createContext({ ...persistence, getCarryKey: storage.getCarryKey });
        const source = original("js/storage.js");
        vm.runInContext(actualFunction(source, "roundCarryHour") + "\n" + actualFunction(source, "saveCarry"), legacy);
        storage.saveCarry = vm.runInContext("saveCarry", legacy);
    }
    const linked = await import("../../js/serverLinkedDocs.js");
    const signatures = await import("../../js/linkedDocsSignature.js");
    const engine = await import("../../js/serverEngine.js");
    const eventsModule = await import("../../js/calendarChangeEvents.js");
    const hours = await import("../../js/hoursEngine.js");
    const { requireConfirmedStateSave } = await import("../../js/firebaseStateConfirmation.js");
    const { normalizeProfileTargets } = await import("../../js/workerAppMonths.js");
    const { findProfileForLink } = await import("../../js/workerAppLinks.js");
    const { normalizeText } = await import("../../js/stringUtils.js");
    const profile = { id: "fictitious-profile", name: "PERSONA FICTICIA", estamento: "Auxiliar", active: true, contractType: "Planta" };
    const workspace = { id: "fictitious-workspace", name: "Unidad ficticia" };
    const links = [{ uid: "fictitious-link", profileName: profile.name }];
    values.set("profiles", JSON.stringify([profile]));
    values.set(`rotativa_${profile.name}`, JSON.stringify({ type: rotationType, start: "2026-01-01" }));
    values.set(`shift_${profile.name}`, "true");
    values.set("turnChangeConfig", JSON.stringify({ allowSwaps: true }));
    for (let year = 2025; year <= 2028; year++) values.set(`holidaysCache_${year}`, JSON.stringify({ [`${year}-0-1`]: "Feriado ficticio" }));
    storage.setCurrentProfile(profile.name);
    engine.clearHolidaysCache();
    let now = 0, timerId = 0;
    const timers = new Map(), trace = [], commits = [], stored = new Map(), notifications = [], builtPayloads = [];
    const FakeDate = class extends Date { constructor(...args) { super(...(args.length ? args : [new Date(2026, 11, 1).getTime() + now])); } static now() { return now; } };
    const setTimer = (fn, delay = 0) => { timers.set(++timerId, { at: now + delay, fn }); return timerId; };
    const drain = async () => { for (let n = 0; n < 100; n++) await Promise.resolve(); };
    const advance = async ms => {
        const end = now + ms;
        for (let n = 0; n < 1000; n++) {
            const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!next) { now = end; await drain(); return; }
            timers.delete(next[0]); now = next[1].at; await next[1].fn(); await drain();
        }
        throw new Error("Timer loop");
    };
    const firestoreModule = {
        collection: (_db, ...path) => path.join("/"),
        doc: (...path) => path.filter(x => typeof x === "string").join("/"),
        serverTimestamp: () => "fake-timestamp",
        setDoc: async (ref, payload) => { trace.push({ at: now, type: "projection", saved: values.get(`data_${profile.name}`), payload }); },
        getDocs: async collection => ({ forEach: fn => [...stored].filter(([key]) => key.startsWith(collection.split("/").at(-1) + "/")).forEach(([key, data]) => fn({ id: key.split("/").at(-1), data: () => data })) })
    };
    const context = vm.createContext({
        console: { ...console, warn() {} }, Date: FakeDate, window: win, document, CustomEvent, Set, Map, JSON,
        setTimeout: setTimer, clearTimeout: id => timers.delete(id),
        ...storage, ...linked, ...signatures, ...persistence,
        buildWorkerMessageDirectoryPayload: (...args) => {
            const payload = linked.buildWorkerMessageDirectoryPayload(...args);
            builtPayloads.push({ collection: "workerMessageDirectory", payload }); return payload;
        },
        buildSwapCandidatePayload: (...args) => {
            const payload = linked.buildSwapCandidatePayload(...args);
            builtPayloads.push({ collection: "workerSwapCandidates", payload }); return payload;
        },
        findProfileForLink, normalizeProfileTargets, normalizeText, requireConfirmedStateSave,
        buildCalendarChangeEventFromStorageMutation: eventsModule.buildCalendarChangeEventFromStorageMutation,
        heldLeaveKeys: () => [],
        getWorkerAppLinkList: () => links,
        getActiveWorkspace: () => workspace,
        currentWorkspace: () => workspace,
        publishSharedScheduleNow: async () => {},
        getFirebaseServices: async () => ({ db: {}, firestoreModule }),
        flushPendingFirebaseAppStateEntries: async ({ keys }) => { trace.push({ at: now, type: "flush", keys }); return { flushed: true }; },
        registerWorkerCalendarChange: data => { notifications.push(data); return true; },
        flushCalendarChangeEvents: async () => {},
        primeScheduleHolidays: () => engine.primeEngineHolidays(new FakeDate()),
        computeProfileSchedule: p => engine.computeProfileSchedule(p, new FakeDate()),
        recordPerformanceEvent: (label, detail) => trace.push({ at: now, type: label, detail }),
        waitWorkerAppIdle: async () => {}, retireDuplicateWorkerLinkDocs: async () => {},
        commitWorkerDocBatches: async documents => {
            commits.push(documents.map(d => structuredClone(d)));
            documents.forEach(d => stored.set(`${d.collection}/${d.uid}`, structuredClone(d.payload)));
            return documents.length;
        }
    });
    const constants = syncSource.slice(syncSource.indexOf("const HOT_PUBLISH_DELAY_MS"), syncSource.indexOf("let activeWorkspace"));
    const heldStart = syncSource.indexOf("const HELDABLE_LEAVE_EVENT_SOURCES");
    const heldConstants = syncSource.slice(heldStart, syncSource.indexOf("// Un permiso EN ESPERA", heldStart));
    vm.runInContext(constants + heldConstants + `\nlet activeWorkspace = ${JSON.stringify(workspace)};
        let syncGeneration = 1, dirtyProfileNames = new Set(), dirtyWorkerUids = new Set();
        let hotPublishTimer = null, hotPublishRequested = false, hotPublishNeedsLocalStateFlush = false;
        let hotPublishExtraStateKeys = new Set();`, context);
    const names = ["resolveProfileName", "classifyChangedKey", "shouldDeferDirectEditCalendarEvent", "shouldSilenceHeldLeaveCalendarEvent", "applyDirtyFromKeys", "linkedProfilePairs", "registerCalendarEventForLinkedProfile", "scheduleHotPublish", "workerAppProjectionStateKeysForProfiles", "flushWorkerAppProjectionState", "publishHotNow", "scheduleWorkerAppDataPublish"];
    const publishing = syncSource.slice(syncSource.indexOf("let linkedWorkerDocsRun"), syncSource.indexOf("// API publica: siempre exige perfiles concretos."));
    vm.runInContext(names.map(name => actualFunction(syncSource, name)).join("\n") + publishing, context);
    const run = code => vm.runInContext(code, context);
    win.addEventListener("proturnos:persistenceChanged", event => { context.mutation = event.detail; run("applyDirtyFromKeys(mutation.keys, mutation.changes)"); });
    win.addEventListener("proturnos:calendarProfilesChanged", event => { context.metadataEvent = event.detail; run("scheduleWorkerAppDataPublish(Number(metadataEvent.delay) || 300, metadataEvent.profiles, metadataEvent.metadata)"); });
    await run("publishLinkedWorkerDocsNow(null)");
    commits.length = 0; trace.length = 0; notifications.length = 0; diskWrites.length = 0; builtPayloads.length = 0;
    return { context, run, profile, workspace, links, values, diskWrites, trace, commits, stored, notifications, builtPayloads, advance, drain, persistence, storage, engine, hours, win };
}

// Run the actual menu handler, addTurnToDay and commitCalendarTurnChange. The
// DOM, history display and reason modal are boundaries; the modal accepts or
// cancels after a deterministic human delay. Its saveReplacement is real too.
export async function runMenuSelection(s, { cancel = false } = {}) {
    const mainSource = await readFile(new URL("../../js/main.js", import.meta.url), "utf8");
    const turnEngine = await import("../../js/turnEngine.js");
    const { TURNO } = await import("../../js/constants.js");
    const { keyFromDate } = await import("../../js/dateUtils.js");
    const { saveReplacement } = await import("../../js/replacements.js");
    const { getTurnoExtraAgregado } = await import("../../js/rulesEngine.js");
    s.values.set(`rotativa_${s.profile.name}`, '{"type":"libre","start":"2026-01-01"}');
    s.win.pendingAddTurn = TURNO.NOCHE;
    Object.assign(s.context, turnEngine, {
        TURNO, keyFromDate, getTurnoExtraAgregado, fetchHolidays: async () => ({}), isBusinessDay: () => true,
        pushHistory() {}, clearSelectionMode() {}, alert: message => { throw new Error(message); },
        getActualState: turnEngine.getTurnoProgramado,
        getEditableCalendarBaseTurn: (_p, _k, base) => base,
        previewDirectTurnChange() {}, keepCalendarDirectEditHistoryOpen() {},
        cancelManualExtraBackupsForTurnChange() {}, dropClockMarkForTurnChange() {},
        scheduleCalendarAuditLog() {}, scheduleCalendarDirectEditRefresh() {},
        calendarDirectEditPendingChanges: new Map(),
        openManualExtraReasonForDay: async (worker, keyDay) => {
            await s.advance(4200);
            if (!cancel) saveReplacement({ worker, keyDay, turno: TURNO.NOCHE, source: "manual_extra", addsShift: false, reason: "Motivo ficticio" });
        }
    });
    vm.runInContext([
        actualFunction(calendarSource, "recordCalendarDirectEditChange"),
        actualFunction(calendarSource, "commitCalendarTurnChange"),
        actualFunction(calendarSource, "addTurnToDay"),
        actualFunction(mainSource, "handleAddTurnSelection")
    ].join("\n"), s.context);
    await s.run("handleAddTurnSelection(new Date(2026, 11, 15))");
    await s.advance(300);
}
