import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("observador carry: solo conteos, detecta ABA local/otra pestana/remoto, sin escrituras", async () => {
    const code = await readFile(new URL("../scripts/perf/diagnostico-carry.js", import.meta.url), "utf8");
    const listeners = new Map(), writes = [];
    const key = "carry_PERSONA FICTICIA_2026_11";
    const values = new Map([[key, '{"d":1,"n":7}']]);
    const window = {
        addEventListener: (type, fn) => listeners.set(type, fn),
        removeEventListener: type => listeners.delete(type)
    };
    const context = vm.createContext({ window, Date, localStorage: {
        get length() { return values.size; }, key: i => [...values.keys()][i],
        getItem: k => values.get(k) ?? null,
        setItem: (...args) => writes.push(args), removeItem: (...args) => writes.push(args)
    } });
    vm.runInContext(code, context);
    listeners.get("proturnos:persistenceChanged")({ detail: { keys: [key], changes: { [key]: { previous: '{"d":1,"n":7}', next: '{"d":0,"n":8}' } } } });
    listeners.get("storage")({ key, oldValue: '{"d":0,"n":8}', newValue: '{"d":1,"n":7}' });
    values.set(key, '{"n":7,"d":1}');
    listeners.get("proturnos:firebaseAppState")({ detail: { type: "app-state-entries-applied", keys: [key] } });
    listeners.get("proturnos:calendarProfilesChanged")({ detail: { metadata: { source: "UID-FICTICIO-QUE-NO-DEBE-SALIR" } } });
    const result = JSON.stringify(window.TurnoPlusCarryReadOnly.read());
    assert.equal(result.includes("PERSONA FICTICIA"), false);
    assert.equal(result.includes("UID-FICTICIO"), false);
    assert.equal(result.includes('"d":'), false);
    assert.equal(result.includes('"n":'), false);
    const { counts } = JSON.parse(result);
    assert.equal(counts.local, 1);
    assert.equal(counts.otherTab, 1);
    assert.equal(counts.remoteApplied, 1);
    assert.equal(counts.alternations, 1);
    assert.equal(counts.semanticEqual, 1);
    assert.deepEqual(writes, []);
    window.TurnoPlusCarryReadOnly.stop();
    assert.equal(listeners.size, 0);
});
