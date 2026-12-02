// Ajuste "El 3er turno cubre los cupos del 4to turno".
//
// Un grupo del 4to turno con cupo disponible: si un 3er turno cae en ese turno
// por su rotativa, el conteo de la Brecha lo sumaba y el cupo desaparecia.
// Encendido (por omision) sigue asi. Apagado, el 3er turno trabaja igual pero
// el cupo queda abierto para agregar a alguien mas. Datos ficticios.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = async name => (await readFile(
    new URL(`../js/${name}`, import.meta.url),
    "utf8"
)).replace(/\r\n/g, "\n");

const staffing = await read("staffing.js");
const settings = await read("systemSettings.js");

function grab(source, name) {
    const start = source.search(
        new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m")
    );

    assert.notEqual(start, -1, `no se encontro: ${name}`);

    let depth = 0;
    let i = source.indexOf("(", start);

    for (; i < source.length; i += 1) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") {
            depth -= 1;
            if (!depth) break;
        }
    }

    depth = 0;

    for (i = source.indexOf("{", i); i < source.length; i += 1) {
        if (source[i] === "{") depth += 1;
        else if (source[i] === "}") {
            depth -= 1;
            if (!depth) return source.slice(start, i + 1);
        }
    }

    throw new Error(`sin cierre: ${name}`);
}

function grabConst(source, name) {
    const start = source.indexOf(`const ${name} = {`);

    assert.notEqual(start, -1, `no se encontro: ${name}`);

    return source.slice(start, source.indexOf("};", start) + 2);
}

// Estado ficticio que leen las funciones reales de staffing.js.
const state = {
    rotativas: {},
    // Turno de la base ese dia (1 = Larga) y contratos de reemplazo vigentes.
    base: {},
    contracts: {},
    replacements: [],
    config: { thirdShiftCoversRotaGap: true }
};

const build = new Function(
    "getRotativa",
    "getReplacements",
    "getTurnChangeConfig",
    "replacementActive",
    "key",
    "getTurnoBase",
    "getReplacedProfileForDate",
    "TURNO",
    "localDateISO",
    "getShiftGroupGaps",
    "normalizeStaffingEstamento",
    [
        grabConst(staffing, "ROTA_SHIFT_CODES"),
        grab(staffing, "hheeMotiveWorkers"),
        grab(staffing, "isThirdShiftProfile"),
        grab(staffing, "thirdShiftOccupants"),
        grab(staffing, "baseTurnoCoversShift"),
        grab(staffing, "rotaRoster"),
        grab(staffing, "weeklyRotaGapsForCell"),
        "return { rotaRoster, weeklyRotaGapsForCell };"
    ].join("\n")
);

const { rotaRoster, weeklyRotaGapsForCell } = build(
    name => ({ type: state.rotativas[name] || "" }),
    () => state.replacements,
    () => state.config,
    record => record.status !== "canceled",
    (year, month, day) => `${year}-${month}-${day}`,
    name => state.base[name] || 0,
    name => state.contracts[name] || "",
    { LIBRE: 0, LARGA: 1, NOCHE: 2, TURNO24: 3, DIURNO: 4, DIURNO_NOCHE: 5, TURNO18: 8 },
    date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`,
    // El grupo B tiene 2 tecnologos frente a los 3 del mejor dotado.
    () => new Map([["B", [{ estamento: "Técnico", profession: "", count: 2, reference: 3, missing: 1 }]]]),
    value => String(value || "").trim()
);

const DIA = new Date(2026, 11, 7);
const tecnico = (name, type = "profile") => ({ type, profile: { name, estamento: "Técnico" } });
const cupos = people => weeklyRotaGapsForCell("B", rotaRoster(people, DIA, "larga"), DIA);
const faltan = people => cupos(people).reduce((total, gap) => total + gap.missing, 0);

beforeEach(() => {
    state.rotativas = { Ana: "4turno", Bruno: "4turno", Carla: "3turno", Dario: "4turno", Elisa: "3turno" };
    // Ana, Bruno y Carla tienen la Larga por su base; Dario y Elisa no.
    state.base = { Ana: 1, Bruno: 1, Carla: 1 };
    state.contracts = {};
    state.replacements = [];
    state.config = { thirdShiftCoversRotaGap: true };
});

test("encendido (como siempre): el 3er turno en su rotativa cubre el cupo", () => {
    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Carla")]), 0);
});

test("apagado: el 3er turno trabaja, pero el cupo sigue disponible", () => {
    state.config = { thirdShiftCoversRotaGap: false };

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Carla")]), 1);
});

test("apagado: quien viene a completar la rotativa SI cubre el cupo", () => {
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{
        date: "2026-12-07", worker: "Dario", turno: "L", replaced: "",
        reason: "Completar rotativa de tecnicos del grupo B"
    }];

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Carla"), tecnico("Dario")]), 0);
});

test("apagado: un 3er turno que viene a completar la rotativa tambien cubre", () => {
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{
        date: "2026-12-07", worker: "Elisa", turno: "L", replaced: "",
        reason: "Completar rotativa de tecnicos del grupo B"
    }];

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Elisa")]), 0);
});

test("apagado: quien reemplaza a un 3er turno ocupa su lugar, no el cupo", () => {
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{ date: "2026-12-07", worker: "Dario", turno: "L", replaced: "Carla" }];

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Dario")]), 1);
});

test("apagado: el hueco de un 3er turno ausente tampoco tapa el cupo", () => {
    state.config = { thirdShiftCoversRotaGap: false };

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Carla", "replacement-slot")]), 1);
});

test("apagado: quien reemplaza a uno del grupo sigue contando", () => {
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{ date: "2026-12-07", worker: "Elisa", turno: "L", replaced: "Bruno" }];

    // Bruno falta y Elisa (3er turno) lo cubre: el grupo queda como siempre.
    assert.equal(faltan([tecnico("Ana"), tecnico("Elisa")]), 1);
    assert.equal(faltan([tecnico("Ana"), tecnico("Elisa"), tecnico("Dario")]), 0);
});

test("un registro de otro turno no cuenta para este", () => {
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{ date: "2026-12-07", worker: "Carla", turno: "N", replaced: "", reason: "Completar rotativa de tecnicos del grupo B" }];

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Carla")]), 1);
});

test("apagado: un reemplazo por contrato de un 3er turno no tapa el cupo", () => {
    // El contrato hereda la rotativa de Carla y no deja registros diarios.
    state.config = { thirdShiftCoversRotaGap: false };
    state.rotativas.Reemplazante = "";
    state.base.Reemplazante = 1;
    state.contracts.Reemplazante = "Carla";

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno"), tecnico("Reemplazante")]), 1);

    // Si el contrato es por uno del grupo, ocupa ese lugar y cuenta.
    state.contracts.Reemplazante = "Bruno";
    assert.equal(faltan([tecnico("Ana"), tecnico("Reemplazante")]), 1);
    assert.equal(faltan([tecnico("Ana"), tecnico("Reemplazante"), tecnico("Dario")]), 0);
});

test("apagado: un titular en su base sigue contando aunque tenga un registro por un 3er turno", () => {
    // Respaldo que no agrega turno: Ana ya trabajaba la Larga por su base.
    state.config = { thirdShiftCoversRotaGap: false };
    state.replacements = [{ date: "2026-12-07", worker: "Ana", turno: "L", replaced: "Carla", addsShift: false }];

    assert.equal(faltan([tecnico("Ana"), tecnico("Bruno")]), 1);
});

test("apagado desde una fecha: antes de ella el 3er turno sigue cubriendo", () => {
    const gente = [tecnico("Ana"), tecnico("Bruno"), tecnico("Carla")];

    state.config = { thirdShiftCoversRotaGap: false, thirdShiftCoversRotaGapFrom: "2026-12-08" };
    assert.equal(faltan(gente), 0, "el 7-12 es anterior: cubre");

    state.config = { thirdShiftCoversRotaGap: false, thirdShiftCoversRotaGapFrom: "2026-12-07" };
    assert.equal(faltan(gente), 1, "desde ese mismo dia ya no cubre");

    state.config = { thirdShiftCoversRotaGap: false, thirdShiftCoversRotaGapFrom: "2026-11-01" };
    assert.equal(faltan(gente), 1);
});

test("el ajuste vive en Reglas de turnos y se guarda con la config de turnos", () => {
    assert.match(grab(settings, "renderShiftRulesPanel"), /id: "settingsThirdShiftCoversRotaGap"/);
    assert.match(grab(settings, "readTurnChangeConfig"), /thirdShiftCoversRotaGap:\s*\n\s*hasInput\("settingsThirdShiftCoversRotaGap"\)/);
});

test("por omision esta encendido, y apagado se conserva", async () => {
    class MemoryStorage {
        constructor() { this.values = new Map(); }
        get length() { return this.values.size; }
        clear() { this.values.clear(); }
        getItem(k) { return this.values.has(k) ? this.values.get(k) : null; }
        key(i) { return [...this.values.keys()][i] ?? null; }
        removeItem(k) { this.values.delete(k); }
        setItem(k, v) { this.values.set(k, String(v)); }
    }

    globalThis.localStorage ||= new MemoryStorage();

    const { getTurnChangeConfig, saveTurnChangeConfig } = await import("../js/storage.js");

    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGap, true);

    saveTurnChangeConfig({ ...getTurnChangeConfig(), thirdShiftCoversRotaGap: false });
    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGap, false);

    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGapFrom, "");
    saveTurnChangeConfig({ ...getTurnChangeConfig(), thirdShiftCoversRotaGapFrom: "2026-11-01" });
    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGapFrom, "2026-11-01");
    saveTurnChangeConfig({ ...getTurnChangeConfig(), thirdShiftCoversRotaGapFrom: "noviembre" });
    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGapFrom, "");

    saveTurnChangeConfig({ ...getTurnChangeConfig(), thirdShiftCoversRotaGap: true });
    assert.equal(getTurnChangeConfig().thirdShiftCoversRotaGap, true);
});
