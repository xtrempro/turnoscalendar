// "Brecha RRHH": los cargos que le faltan a cada turno, en el inicio.
//
// Un grupo del 4to turno puede estar constituido con menos gente que los otros
// tres: no es que alguien falte hoy, es que ese cargo NO EXISTE en la rotativa,
// y la carencia vuelve cada vez que ese grupo entra. La detecta Titulares de
// Turnos comparando los cuatro grupos.
//
// Aca se listan los turnos proximos que van a entrar cortos, para cubrirlos sin
// salir del inicio, con el mismo modal del calendario.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = async name => (await readFile(
    new URL(`../js/${name}`, import.meta.url),
    "utf8"
)).replace(/\r\n/g, "\n");

const home = await read("home.js");
const staffing = await read("staffing.js");

/** Extrae una funcion por llaves equilibradas, saltando los parametros. */
function grab(source, name) {
    const start = source.search(
        // `export` va ANTES de `async`: al orden contrario no lo acepta el
        // lenguaje, y tal como estaba esto no encontraba una
        // `export async function`.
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

/* ======================================================================
   Lo que falta se mide contra el turno, no contra el padron
   ====================================================================== */

const weeklyRotaGapsForCell = new Function(
    "getShiftGroupGaps",
    "currentDate",
    "normalizeStaffingEstamento",
    `${grab(staffing, "weeklyRotaGapsForCell")}\nreturn weeklyRotaGapsForCell;`
);

/** El grupo C con 2 tecnicos frente a los 3 del mejor dotado. */
const CARENCIA = [{ estamento: "Técnico", count: 2, reference: 3, missing: 1 }];

function faltan(gente) {
    return weeklyRotaGapsForCell(
        () => new Map([["C", CARENCIA]]),
        new Date(2026, 8, 1),
        value => String(value || "").trim()
    )("C", gente);
}

const tecnico = () => ({ type: "profile", profile: { estamento: "Técnico" } });
const ausente = () => ({
    type: "replacement-slot",
    profile: { estamento: "Técnico" }
});
const profesional = () => ({
    type: "profile",
    profile: { estamento: "Profesional" }
});

test("con la dotacion de siempre, falta uno", () => {
    const gaps = faltan([tecnico(), tecnico(), profesional()]);

    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].missing, 1);
    assert.equal(gaps[0].count, 2);
});

test("al cubrirlo, la carencia DESAPARECE", () => {
    // Era el defecto: salia del padron del grupo, y el padron no cambia porque
    // alguien tome un turno extra, asi que la casilla se quedaba ahi.
    assert.deepEqual(faltan([tecnico(), tecnico(), tecnico()]), []);
});

test("un ausente no cuenta dos veces", () => {
    // Ya tiene su propio hueco por la ausencia: si ademas engordara la brecha
    // de rotativa, el mismo turno pediria dos personas por una sola falta.
    const gaps = faltan([tecnico(), ausente(), profesional()]);

    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].missing, 1);
});

test("y si ademas falta el cargo, se piden los dos", () => {
    // Un tecnico asignado -el otro esta ausente con su hueco- contra tres de
    // referencia: faltan dos.
    const gaps = faltan([tecnico(), profesional()]);

    assert.equal(gaps[0].missing, 2);
});

test("quien cubre desde otro grupo tambien cuenta", () => {
    // El turno necesita tres tecnicos; de que grupo vengan da igual.
    assert.deepEqual(
        faltan([tecnico(), tecnico(), { type: "profile", profile: { estamento: "Técnico" }, group: "A" }]),
        []
    );
});

/* ======================================================================
   Y lo mismo abierto por profesion

   La dotacion del turno es la que manda: si ese dia ya hay alguien de la
   profesion que falta -un 3er turno al que le toca, o alguien que el
   supervisor agrego a mano-, el turno esta cubierto y no hay brecha que
   avisar.
   ====================================================================== */

/** Al grupo C le falta una enfermera: tiene 1 y el mejor dotado tiene 2. */
const CARENCIA_PROFESION = [{
    estamento: "Profesional",
    profession: "Enfermería",
    label: "Enfermería",
    count: 1,
    reference: 2,
    missing: 1
}];

function faltanPorProfesion(gente) {
    return weeklyRotaGapsForCell(
        () => new Map([["C", CARENCIA_PROFESION]]),
        new Date(2026, 8, 1),
        value => String(value || "").trim()
    )("C", gente);
}

const enfermera = () => ({
    type: "profile",
    profile: { estamento: "Profesional", profession: "Enfermería" }
});
const kinesiologo = () => ({
    type: "profile",
    profile: { estamento: "Profesional", profession: "Kinesiología" }
});

test("un kinesiologo NO tapa la falta de una enfermera", () => {
    // Los dos son "Profesional": si se contara por estamento, el turno se
    // veria completo y la brecha desapareceria sin que nadie la cubra.
    const gaps = faltanPorProfesion([enfermera(), kinesiologo()]);

    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].missing, 1);
});

test("una segunda enfermera SI la tapa, venga de donde venga", () => {
    // Es el caso que importa: da igual si es de otro grupo, si hace 3er turno
    // y le toco ese dia, o si la agregaron a mano. La brecha se mide contra la
    // dotacion del TURNO, no contra el padron del grupo.
    assert.deepEqual(faltanPorProfesion([enfermera(), enfermera()]), []);
});

test("y el ausente con su hueco SI cuenta, para no pedirlo dos veces", () => {
    // Regla deliberada del modulo, la misma que ya fija "un ausente no cuenta
    // dos veces" para el estamento: el ausente ya tiene su propia casilla por
    // la ausencia, asi que si ademas engordara la brecha de rotativa el mismo
    // turno pediria dos personas por una sola falta.
    assert.deepEqual(
        faltanPorProfesion([
            enfermera(),
            {
                type: "replacement-slot",
                profile: { estamento: "Profesional", profession: "Enfermería" }
            }
        ]),
        []
    );
});

test("una celda sin grupo no tiene carencia de rotativa", () => {
    // El diurno no pertenece a ningun grupo del 4to turno.
    const sinGrupo = weeklyRotaGapsForCell(
        () => new Map([["C", CARENCIA]]),
        new Date(2026, 8, 1),
        value => String(value || "").trim()
    )("", [tecnico()]);

    assert.deepEqual(sinGrupo, []);
});

/* ======================================================================
   Los turnos que vienen
   ====================================================================== */

test("solo se miran Larga y Noche", () => {
    // El barrido de un dia vive en `rotaGapRowsForDate` desde que la version
    // cooperativa y la de una tirada comparten calculo. El filtro no cambio.
    assert.match(
        grab(staffing, "rotaGapRowsForDate"),
        /\.filter\(shift => shift\.key !== "diurno"\)/
    );
});

/* ======================================================================
   Los proximos 30 dias son los de HOY

   Reportado por el usuario el 2026-09-22: la tarjeta mostraba turnos de
   noviembre, y el dia anterior fechas de diciembre.
   ====================================================================== */

test("la brecha se mide desde hoy, no desde el mes que se esta mirando", () => {
    // `getRotaGapShifts` usa por omision `currentDate`, que NO es hoy: es el mes
    // abierto en el calendario, y se MUTA al cambiar de mes
    // (calendar.js: `currentDate.setFullYear(year, month, 1)`). Sin pasar
    // `today`, abrir noviembre en Turnos hacia que Inicio barriera desde el 1 de
    // noviembre. Por eso aparecian fechas de meses siguientes.
    assert.match(grab(home, "getBrechaRows"), /today: new Date\(\)/);
});

test("y quien calcula en segundo plano usa la misma fecha", () => {
    // Si una mitad mirara `currentDate` y la otra hoy, la clave de la cache y lo
    // que se pinta serian de dias distintos: la tarjeta no se llenaria nunca.
    assert.match(
        grab(home, "calcularBrechaEnSegundoPlano"),
        /today: new Date\(\)/
    );
});

/* ======================================================================
   No bloquear el hilo
   ====================================================================== */

test("pintar la tarjeta NO dispara el barrido", () => {
    // Medido el 2026-09-22: el barrido costaba ~10 s de hilo bloqueado, y como
    // Inicio se repinta con cada cambio de estado se encadenaban siete.
    const cuerpo = grab(home, "getBrechaRows");

    assert.match(cuerpo, /getCachedRotaGapShifts\(/);
    assert.doesNotMatch(cuerpo, /getRotaGapShifts\(\{/);
    assert.match(cuerpo, /if \(!rows\) return null;/);
});

test("sin datos todavia, la tarjeta sale con un aviso", () => {
    const cuerpo = grab(home, "brechaWidget");

    assert.match(cuerpo, /if \(!body\) \{/);
    assert.match(cuerpo, /calcularBrechaEnSegundoPlano\(\)/);
});

test("el barrido cede el hilo entre dia y dia", () => {
    assert.match(
        grab(staffing, "sweepRotaGapShifts"),
        /await runCooperativeRange\(/
    );
});

test("el barrido cede el hilo ANTES del primer dia (no calcula dentro del pintado)", () => {
    // Una funcion async corre de corrido hasta su primer await: sin esto el
    // dia 0 se calculaba dentro de brechaWidget (auditoria de rendimiento H-3).
    assert.match(
        grab(staffing, "sweepRotaGapShifts"),
        /^\s*await yieldToMainThread\(\);[\s\S]*await runCooperativeRange\(/m
    );
});

test("dos pedidos del mismo barrido comparten un solo calculo", () => {
    const cuerpo = grab(staffing, "ensureRotaGapShifts");

    // Inicio y Calendario Mensual piden el mismo barrido; con la version en la
    // clave, un cambio de datos no reutiliza un calculo viejo.
    assert.match(cuerpo, /const inFlightKey = `\$\{cacheKey\}\|\$\{version\}`;/);
    assert.match(cuerpo, /if \(running\) return running;/);
    assert.match(cuerpo, /ROTA_GAP_IN_FLIGHT\.delete\(inFlightKey\)/);
});

test("un barrido abandonado no se guarda ni repinta", () => {
    // Mezclaria dos fotos distintas de los datos.
    assert.match(
        grab(staffing, "sweepRotaGapShifts"),
        /if \(!result\.completed\) return null;/
    );
    assert.match(
        grab(home, "calcularBrechaEnSegundoPlano"),
        /if \(!rows\) return;/
    );
});

test("el repintado no se puede volver un bucle", () => {
    const cuerpo = grab(home, "calcularBrechaEnSegundoPlano");

    // El segundo pintado encuentra la cache llena, asi que brechaWidget ya no
    // vuelve a pedir el calculo; y dos pintados a la vez no pueden lanzar dos
    // barridos.
    assert.match(cuerpo, /if \(brechaEnCurso\) return;/);
    assert.match(cuerpo, /brechaEnCurso = true;/);
    assert.match(cuerpo, /finally \{/);
});

test("la cache de la brecha se vacia con la del mes", () => {
    // Lo que invalida el analisis del mes invalida esto: son los mismos datos.
    assert.match(
        grab(staffing, "clearAnalizarMesCache"),
        /ROTA_GAP_CACHE\.clear\(\);/
    );
});

test("la ventana mira un mes por delante", () => {
    // Lo pidio el usuario: con una semana solo se veia la carencia mas
    // inmediata, y para planificar la cobertura hacen falta las fechas de todo
    // el mes.
    assert.match(home, /const BRECHA_WINDOW_DAYS = 30;/);
    assert.match(
        grab(home, "getBrechaRows"),
        /se repite cada vez que ese grupo entra/
    );
});

test("y lo que no cabe se resume en una linea", () => {
    // Con un mes la MISMA carencia aparece en varias fechas: sin este tope el
    // recuadro se estira y deja de leerse.
    assert.match(home, /const BRECHA_MAX_ROWS = 8;/);
    assert.match(
        home,
        /rows\.slice\(0, BRECHA_MAX_ROWS\)/
    );
    assert.match(
        home,
        /y \$\{rows\.length - BRECHA_MAX_ROWS\} más en los próximos \$\{BRECHA_WINDOW_DAYS\} días\./
    );
});

test("un turno al que le faltan dos sale como dos filas", () => {
    // Cada fila es un cargo que cubrir, no un turno.
    assert.match(
        grab(home, "getBrechaRows"),
        /flatMap\(row => Array\.from\(\{ length: row\.missing \}/
    );
});

/* ======================================================================
   La tarjeta
   ====================================================================== */

test("está en el inicio, en la columna del turno", async () => {
    // Es una de las tarjetas del inicio, y el orden de fabrica la pone debajo
    // de la cobertura. Cada administrador puede moverla despues (homeLayout.js).
    assert.match(home, /\n    brecha: brechaWidget,?\n/);
    assert.match(
        await read("homeLayout.js"),
        /Object\.freeze\(\["resumen", "minical", "cobertura", "brecha"\]\)/
    );
});

test("se llama Brecha RRHH", () => {
    assert.match(grab(home, "brechaWidget"), /"Brecha RRHH"/);
});

test("el resumen cuenta cargos y turnos, que no son lo mismo", () => {
    // Un cargo faltante afecta a varios turnos de la semana.
    const body = grab(home, "brechaBody");

    assert.match(body, /Cargo faltante/);
    assert.match(body, /Turnos afectados/);
    // El acumulador guarda el CARGO y le va sumando los turnos que arrastra,
    // en vez de contar solo cuantos hay: la lista de cargos necesita el grupo
    // y la profesion para poder abrir el cuadro que lo llena.
    assert.match(body, /previo\.turnos \+= 1;/);
    assert.match(body, /turnos: 1/);
});

test("cuando los grupos estan parejos lo dice", () => {
    assert.match(
        grab(home, "brechaBody"),
        /Los cuatro grupos están parejos/
    );
});

/* ======================================================================
   Llenar el cargo desde el inicio

   Es el MISMO cuadro que un cupo del tablero de Titulares: pasa a alguien del
   turno diurno a esa rotativa. No confundir con el boton CUBRIR de cada turno,
   que registra un turno extra puntual y no toca la rotativa de nadie.
   ====================================================================== */

test("con UN solo cargo la casilla abre el cuadro de una", () => {
    // Sus datos viajan en la propia casilla. Desplegar una lista de un
    // elemento para volver a pulsar lo mismo es un clic de puro tramite.
    const body = grab(home, "brechaBody");

    assert.match(body, /const unico = cargos\.size === 1 \? \[\.\.\.cargos\.values\(\)\]\[0\] : null;/);
    assert.match(body, /\$\{unico \? ` \$\{cargoDataAttrs\(unico\)\}` : ""\}/);
    assert.match(
        grab(home, "wire"),
        /if \(chip\.dataset\.cargoGroup\) \{\s*\n\s*void openGapDialog\(/
    );
});

test("con varios, despliega la lista de cargos para elegir", () => {
    assert.match(
        grab(home, "wire"),
        /brechaView = "cargos";/
    );
});

test("y cada cargo de la lista abre el cuadro", () => {
    assert.match(
        grab(home, "wire"),
        /querySelectorAll\('\[data-hm="brecha-cargo"\]'\)[\s\S]{0,220}openGapDialog\(/
    );
});

test("son DOS listas distintas, no la misma en otro orden", () => {
    // Los cargos y los turnos no son el mismo contenido reordenado, asi que
    // las dos tienen que existir en el DOM y alternarse.
    assert.match(home, /data-hm="brecha-list-cargos"/);
    assert.match(home, /data-hm="brecha-list-turnos"/);

    const render = grab(home, "reRenderBrecha");

    assert.match(render, /cargos\.hidden = !brechaDetail \|\| brechaView !== "cargos";/);
    assert.match(render, /turnos\.hidden = !brechaDetail \|\| brechaView === "cargos";/);
    // Sigue sin repintar: solo alterna `hidden`.
    assert.doesNotMatch(render, /innerHTML/);
});

test("el cuadro es el del tablero, no una copia", async () => {
    // Si se reimplementara aqui, el inicio y Titulares podrian ofrecer
    // candidatos distintos para el mismo cupo.
    const holders = await read("shiftHolders.js");

    assert.match(holders, /export async function openGapDialog\(/);
    assert.match(home, /import \{ openGapDialog \} from "\.\/shiftHolders\.js";/);
});

test("la fila dice de que grupo es y cuantos tiene", () => {
    const row = grab(home, "brechaRow");

    // La profesion cuando la hay, y el estamento cuando no.
    assert.match(row, /Falta 1 \$\{esc\(row\.label \|\| row\.estamento\)\}/);
    assert.match(row, /Grupo \$\{esc\(row\.group\)\}:<\/b> \$\{row\.count\} de \$\{row\.reference\}/);
});

test("va en ambar, con el token del inicio", async () => {
    // No es que alguien falte hoy: es que el cargo no existe en la rotativa.
    const css = (await readFile(
        new URL("../styles.css", import.meta.url),
        "utf8"
    )).replace(/\r\n/g, "\n");

    assert.ok(css.includes(
        ".hm-cob-status--brecha { background: var(--hm-warn-soft); color: var(--hm-warn); }"
    ));
});

/* ======================================================================
   Cubrir desde el inicio
   ====================================================================== */

test("el boton abre el mismo modal del calendario", () => {
    assert.match(home, /window\.openReplacementDialog\?\.\(/);
    assert.match(home, /data-hm="brecha-cubrir"/);
    assert.match(home, /turno: Number\(button\.dataset\.brechaTurno\)/);
});

test("con el mismo motivo que escribe el calendario semanal", () => {
    // Las dos superficies tienen que dejar el registro con el mismo texto.
    assert.match(home, /Completar rotativa de \$\{/);
    // Por la etiqueta: la profesion cuando la hay, y el estamento cuando no.
    // El motivo tiene que decir lo mismo que el recuadro que se apreto.
    assert.match(home, /BRECHA_PLURAL\[etiqueta\]/);
    assert.match(staffing, /Completar rotativa de \$\{weeklyEstamentoPlural\(estamento\)\}/);
});

test("el plural va a mano en las dos", () => {
    assert.match(home, /"Auxiliar": "auxiliares"/);
    assert.match(staffing, /"Auxiliar": "auxiliares"/);
});

test("sin a quien parecerse, el boton no ofrece nada", () => {
    // El modal necesita un perfil de referencia para saber quien puede cubrir.
    assert.match(grab(home, "brechaRow"), /row\.reference_profile \? "" : "disabled/);
});

test("el segundo boton lleva al semanal, a la semana de ese turno", () => {
    // No al mes ni a hoy: a la semana en la que el cargo va a faltar.
    assert.match(home, /data-hm="brecha-semanal"/);
    assert.match(home, /showStaffingWeekFor\(new Date\(year, month - 1, day\)\)/);
    assert.match(staffing, /export function showStaffingWeekFor\(date\)/);
    assert.match(
        grab(staffing, "showStaffingWeekFor"),
        /staffingWeekDate = weekStartMonday\(date\)/
    );
});

test("el cambio de vista lo hace el menu, no una copia de su logica", () => {
    // Y si el usuario no tiene ese menu, el boton no existe y no pasa nada.
    assert.match(
        grab(staffing, "showStaffingWeekFor"),
        /\.nav-tile\[data-target="staffingWeeklyCalendar"\]/
    );
    assert.match(grab(staffing, "showStaffingWeekFor"), /\?\.click\(\)/);
});

test("los dos botones van uno sobre otro", async () => {
    const css = await readFile(
        new URL("../styles.css", import.meta.url),
        "utf8"
    );

    assert.match(home, /class="hm-cob-actions hm-cob-actions--stack"/);
    assert.ok(css.includes(".hm-cob-actions--stack { flex-direction: column; }"));
});

test("el detalle se pliega sin repintar el inicio entero", () => {
    assert.match(home, /function reRenderBrecha\(panel\)/);
    assert.match(grab(home, "reRenderBrecha"), /brecha-detail/);
    // Por el interruptor y no por la columna, que cambia con el ancho.
    assert.match(grab(home, "reRenderBrecha"), /closest\("\.hm-card"\)/);
});
