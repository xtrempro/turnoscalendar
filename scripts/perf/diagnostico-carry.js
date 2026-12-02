// Observador temporal SOLO LECTURA. Pegar en DevTools; no cambia datos, no
// envuelve escritores y no hace peticiones. Luego TurnoPlusCarryReadOnly.read()
// devuelve SOLO conteos/horas. stop() retira los oyentes y borra la memoria.
// No puede reconstruir eventos ocurridos antes de instalarlo, ni identificar
// otro cliente Firebase: el evento publico no expone su identidad.
(() => {
    window.TurnoPlusCarryReadOnly?.stop();
    const history = new Map();
    const counts = { local: 0, otherTab: 0, remoteApplied: 0, rawChanged: 0, rawEqual: 0, created: 0, semanticEqual: 0, alternations: 0 };
    const entries = [];
    const sources = { manual_extra: 0, clock_extra: 0, main_calendar_manual_edit: 0, other: 0 };
    const isCarry = key => typeof key === "string" && key.startsWith("carry_");
    const canonical = raw => {
        try {
            const value = JSON.parse(raw);
            return JSON.stringify(value && typeof value === "object"
                ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
        } catch { return null; }
    };
    const observe = (key, previous, next, origin) => {
        const h = history.get(key) || { last: previous, older: undefined };
        const rawChanged = previous !== next;
        const alternation = rawChanged && h.older !== undefined && h.last === previous && h.older === next;
        const semanticEqual = rawChanged && previous !== null && next !== null && canonical(previous) !== null && canonical(previous) === canonical(next);
        counts[origin]++;
        counts[rawChanged ? "rawChanged" : "rawEqual"]++;
        if (previous === null && next !== null) counts.created++;
        if (semanticEqual) counts.semanticEqual++;
        if (alternation) counts.alternations++;
        if (rawChanged) history.set(key, { older: previous, last: next });
        entries.push({ at: new Date().toISOString(), origin, rawChanged, semanticEqual, alternation });
        if (entries.length > 200) entries.shift();
    };
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isCarry(key)) history.set(key, { last: localStorage.getItem(key), older: undefined });
    }
    const local = event => {
        for (const key of event.detail?.keys || []) {
            if (!isCarry(key)) continue;
            const change = event.detail.changes?.[key];
            if (change && Object.hasOwn(change, "previous") && Object.hasOwn(change, "next")) {
                observe(key, change.previous, change.next, "local");
            }
        }
    };
    const otherTab = event => {
        if (isCarry(event.key)) observe(event.key, event.oldValue, event.newValue, "otherTab");
    };
    const remote = event => {
        if (event.detail?.type !== "app-state-entries-applied") return;
        for (const key of event.detail.keys || []) {
            if (isCarry(key)) observe(key, history.get(key)?.last ?? null, localStorage.getItem(key), "remoteApplied");
        }
    };
    const calendar = event => {
        const source = event.detail?.metadata?.source;
        sources[Object.hasOwn(sources, source) ? source : "other"]++;
    };
    const bindings = [["proturnos:persistenceChanged", local], ["storage", otherTab], ["proturnos:firebaseAppState", remote], ["proturnos:calendarProfilesChanged", calendar]];
    bindings.forEach(([type, fn]) => window.addEventListener(type, fn));
    window.TurnoPlusCarryReadOnly = {
        read: () => ({ counts: { ...counts }, calendarSources: { ...sources }, events: entries.map(e => ({ ...e })) }),
        stop: () => { bindings.forEach(([type, fn]) => window.removeEventListener(type, fn)); history.clear(); entries.length = 0; }
    };
    return "Observador de solo lectura instalado. Leer: TurnoPlusCarryReadOnly.read(). Terminar: TurnoPlusCarryReadOnly.stop(). Solo conteos, horas y categorias conocidas.";
})();
