// Estado FICTICIO de una unidad grande, para el banco de rendimiento y la
// prueba de equivalencia. Ninguna persona real: nombres inventados, RUT en un
// rango alto con digito verificador valido y correos @ejemplo.invalid.
//
// Se arma con las funciones de la propia app (saveReplacement,
// addReplacementContract, addContractHistoryEntry, saveClockMarks,
// addAuditLog...), asi que el formato de cada clave es exactamente el de
// siempre. Es determinista: misma fecha fija (entorno-node.mjs) y mismo azar,
// mismo resultado.
//
// Uso:
//   node scripts/perf/datos-ficticios.mjs [archivo-salida.json]
//   (por omision: .tools/perf/datos-ficticios.json)

import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { instalarEntornoNode, FECHA_FIJA, azarDeterminista } from "./entorno-node.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Rango de datos: un año hacia atras y dos meses hacia adelante de la fecha fija.
const DESDE = new Date(2025, 10, 1);
const HASTA = new Date(2027, 0, 31);

const NOMBRES = [
    "Camila", "Matías", "Valentina", "Benjamín", "Catalina", "Tomás", "Javiera",
    "Diego", "Fernanda", "Sebastián", "Constanza", "Nicolás", "Antonia", "Felipe",
    "Isidora", "Joaquín", "Martina", "Cristóbal", "Florencia", "Vicente",
    "Josefa", "Ignacio", "Daniela", "Gabriel", "Paula", "Andrés", "Carolina", "Pablo",
    "Renata", "Simón", "Amanda", "Lucas"
];
const APELLIDOS = [
    "Araya", "Bravo", "Cárdenas", "Díaz", "Espinoza", "Fuentes", "Gallardo",
    "Herrera", "Ibáñez", "Jara", "Lagos", "Morales", "Navarro", "Orellana",
    "Paredes", "Quiroz", "Riquelme", "Salinas", "Toledo", "Urrutia", "Valdés",
    "Yáñez", "Zamora", "Castillo", "Pizarro", "Molina", "Soto", "Vera",
    "Aguilera", "Bustos", "Cáceres", "Donoso"
];
const MOTIVOS = [
    "Apoyo Urgencia", "Apoyo Pabellón", "Demanda espontánea", "Apoyo Imagenología",
    "Capacitación", "Operativo especial"
];

// Feriados fijos del banco (aproximados; no es un calendario oficial). Van en la
// cache que usa holidays.js, asi el banco nunca sale a la red.
function feriados(year) {
    const pascua = { 2025: [3, 18], 2026: [3, 3], 2027: [2, 26] }[year] || [3, 10];
    const lista = [
        [0, 1, "Año Nuevo"], [pascua[0], pascua[1], "Viernes Santo"],
        [pascua[0], pascua[1] + 1, "Sábado Santo"], [4, 1, "Día del Trabajo"],
        [4, 21, "Glorias Navales"], [5, 21, "Pueblos Indígenas"],
        [5, 29, "San Pedro y San Pablo"], [6, 16, "Virgen del Carmen"],
        [7, 15, "Asunción"], [8, 18, "Independencia"], [8, 19, "Glorias del Ejército"],
        [9, 12, "Encuentro de Dos Mundos"], [9, 31, "Iglesias Evangélicas"],
        [10, 1, "Todos los Santos"], [11, 8, "Inmaculada Concepción"], [11, 25, "Navidad"]
    ];

    return Object.fromEntries(lista.map(([m, d, nombre]) => [`${year}-${m}-${d}`, nombre]));
}

const pad = n => String(n).padStart(2, "0");
const keyOf = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const esFinde = d => d.getDay() === 0 || d.getDay() === 6;

function digitoVerificador(numero) {
    let suma = 0;
    let factor = 2;

    for (const digito of String(numero).split("").reverse()) {
        suma += Number(digito) * factor;
        factor = factor === 7 ? 2 : factor + 1;
    }

    const resto = 11 - (suma % 11);
    return resto === 11 ? "0" : resto === 10 ? "K" : String(resto);
}

function rut(numero) {
    return `${String(numero).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}-${digitoVerificador(numero)}`;
}

/**
 * Arma el estado en un localStorage en memoria y lo devuelve como objeto
 * { clave: texto }.
 */
export async function construirEstadoFicticio({ copias = 3 } = {}) {
    const store = instalarEntornoNode();
    const azar = azarDeterminista(4242);
    const elegir = lista => lista[Math.floor(azar() * lista.length)];
    const entre = (min, max) => min + Math.floor(azar() * (max - min + 1));

    const { setRaw, setJSON, getJSON } = await import("../../js/persistence.js");
    const { buildPracticeBaseState } = await import("../../js/practiceSeed.js");
    const storage = await import("../../js/storage.js");
    const { saveReplacement } = await import("../../js/replacements.js");
    const { getTurnoReal } = await import("../../js/turnEngine.js");
    const { addAuditLog, AUDIT_CATEGORY } = await import("../../js/auditLog.js");
    const { addReplacementContract } = await import("../../js/contracts.js");
    const { saveClockMarks } = await import("../../js/clockMarks.js");
    const { TURNO } = await import("../../js/constants.js");

    const hoy = new Date(FECHA_FIJA.year, FECHA_FIJA.month, FECHA_FIJA.day);
    const base = buildPracticeBaseState({ today: hoy });
    const plantilla = JSON.parse(base.profiles);

    // --- Perfiles: la plantilla de la unidad de practica, `copias` veces, con
    // nombres, ids y RUT propios. Sin la marca `practice`.
    const perfiles = [];
    const usados = new Set();

    for (let copia = 0; copia < copias; copia++) {
        plantilla.forEach((perfil, i) => {
            let nombre = `${NOMBRES[(i + copia * 5) % NOMBRES.length]} ${APELLIDOS[(i * 3 + copia * 11) % APELLIDOS.length]} ${APELLIDOS[(i * 7 + 3 + copia * 13) % APELLIDOS.length]}`;

            for (let extra = 2; usados.has(nombre); extra++) nombre = `${nombre} ${extra}`;
            usados.add(nombre);

            const numero = 32000000 + copia * 1000 + i * 17;
            const { practice, ...resto } = perfil;

            perfiles.push({
                ...resto,
                id: `banco_${copia}_${pad(i + 1)}`,
                name: nombre,
                email: `banco.${copia}.${pad(i + 1)}@ejemplo.invalid`,
                rut: rut(numero),
                appUid: perfil.appUid ? `banco-app-${copia}-${i}` : ""
            });

            // Rotativa y asignacion de turno de la plantilla, con un año de historia.
            const rotativa = JSON.parse(base[`rotativa_${perfil.name}`]);
            rotativa.start = "2025-11-01";
            setRaw(`rotativa_${nombre}`, JSON.stringify(rotativa));
            setRaw(`shift_${nombre}`, base[`shift_${perfil.name}`]);
        });
    }

    setJSON("profiles", perfiles);
    [2025, 2026, 2027].forEach(year => setJSON(`holidaysCache_${year}`, feriados(year)));

    const dias = [];
    for (let d = new Date(DESDE); d <= HASTA; d = addDays(d, 1)) dias.push(d);
    const diasHabiles = dias.filter(d => !esFinde(d));
    const ocupados = new Map(perfiles.map(p => [p.name, new Set()]));
    const libreDePermisos = (nombre, d) => !ocupados.get(nombre).has(keyOf(d));
    const licencias = [];

    // --- Permisos y ausencias, sin encimarse para una misma persona.
    perfiles.forEach(perfil => {
        const nombre = perfil.name;
        const admin = {};
        const legal = {};
        const comp = {};
        const absences = {};
        const blocked = {};
        const marcar = (mapa, d, valor) => {
            mapa[keyOf(d)] = valor;
            blocked[keyOf(d)] = true;
            ocupados.get(nombre).add(keyOf(d));
        };

        // Feriado legal: un bloque de 5 a 10 dias habiles, al 60 %.
        if (azar() < 0.6) {
            let i = entre(0, diasHabiles.length - 15);
            const largo = entre(5, 10);
            for (let n = 0; n < largo; n++, i++) marcar(legal, diasHabiles[i], true);
        }

        // Administrativos: de 2 a 4 dias sueltos.
        for (let n = entre(2, 4); n > 0; n--) {
            const d = elegir(diasHabiles);
            if (libreDePermisos(nombre, d)) marcar(admin, d, 1);
        }

        // Compensatorio: al 25 %, uno o dos dias.
        if (azar() < 0.25) {
            for (let n = entre(1, 2); n > 0; n--) {
                const d = elegir(diasHabiles);
                if (libreDePermisos(nombre, d)) marcar(comp, d, true);
            }
        }

        // Licencia medica: al 18 %, un bloque de 5 a 20 dias corridos.
        if (azar() < 0.18) {
            const inicio = entre(0, dias.length - 25);
            const largo = entre(5, 20);
            const tramo = dias.slice(inicio, inicio + largo).filter(d => libreDePermisos(nombre, d));

            tramo.forEach(d => marcar(absences, d, { type: "license", previousType: "" }));
            if (tramo.length) licencias.push({ nombre, perfil, desde: tramo[0], hasta: tramo.at(-1), dias: tramo });
        }

        // Ausencia injustificada: al 6 %, un dia.
        if (azar() < 0.06) {
            const d = elegir(diasHabiles);
            if (libreDePermisos(nombre, d)) marcar(absences, d, { type: "unjustified_absence", previousType: "" });
        }

        storage.setCurrentProfile(nombre);
        if (Object.keys(admin).length) storage.saveAdminDays(admin);
        if (Object.keys(legal).length) storage.saveLegalDays(legal);
        if (Object.keys(comp).length) storage.saveCompDays(comp);
        if (Object.keys(absences).length) storage.saveAbsences(absences);
        if (Object.keys(blocked).length) storage.saveBlockedDays(blocked, nombre);
    });

    // --- Historial de contrato: cambios de tipo durante el año.
    const conCambio = perfiles.filter((p, i) => i % 11 === 3).slice(0, 8);
    conCambio.forEach((perfil, n) => {
        const desde = perfil.contractType || "Contrata";
        const hacia = desde === "Planta" ? "Contrata" : "Planta";
        const efectivo = isoOf(new Date(2026, 1 + n, 1));

        storage.addContractHistoryEntry(perfil.name, {
            createdAt: `${efectivo}T09:00:00.000Z`,
            effectiveDate: efectivo,
            summary: "Cambio de tipo de contrato (banco)",
            changes: [{ field: "contractType", from: desde, to: hacia, effectiveDate: efectivo }]
        });
        perfil.contractType = hacia;
    });

    // Dos reemplazos que pasan a Contrata MAÑANA respecto de la fecha fija: el
    // caso de "cambia la clasificacion a medianoche sin que nadie escriba".
    const reemplazos = perfiles.filter(p => p.contractType === "Reemplazo");
    reemplazos.slice(0, 2).forEach(perfil => {
        const efectivo = isoOf(addDays(hoy, 1));

        storage.addContractHistoryEntry(perfil.name, {
            createdAt: `${isoOf(hoy)}T09:00:00.000Z`,
            effectiveDate: efectivo,
            summary: "Pasa a contrata (banco)",
            changes: [{ field: "contractType", from: "Reemplazo", to: "Contrata", effectiveDate: efectivo }]
        });
    });
    setJSON("profiles", perfiles);

    // --- Contratos de reemplazo: cada reemplazo cubre licencias de su estamento,
    // con un dia excluido en algunos.
    reemplazos.forEach((reemplazante, n) => {
        licencias
            .filter(l => l.perfil.estamento === reemplazante.estamento && l.nombre !== reemplazante.name)
            .slice(n, n + 3)
            .forEach((licencia, k) => {
                const excluido = licencia.dias.length > 6 ? [isoOf(licencia.dias[3])] : [];

                addReplacementContract(reemplazante.name, {
                    start: isoOf(licencia.desde),
                    end: isoOf(licencia.hasta),
                    replaces: licencia.nombre,
                    reason: "Licencia médica",
                    leaveType: "license",
                    leaveStart: isoOf(licencia.desde),
                    leaveEnd: isoOf(licencia.hasta),
                    excludedDates: k % 2 === 0 ? excluido : [],
                    createdAt: `${isoOf(licencia.desde)}T08:00:00.000Z`
                });
            });
    });

    const turnoDe = (nombre, d) => Number(getTurnoReal(nombre, keyOf(d))) || TURNO.LIBRE;
    const companeros = perfil => perfiles.filter(p =>
        p.name !== perfil.name && p.estamento === perfil.estamento
    );

    // --- Coberturas de licencias y feriados legales (55 %), con un trabajador
    // libre del mismo estamento.
    const ausencias = [];
    perfiles.forEach(perfil => {
        ocupados.get(perfil.name).forEach(key => {
            const [y, m, d] = key.split("-").map(Number);
            ausencias.push({ perfil, fecha: new Date(y, m, d) });
        });
    });

    for (const { perfil, fecha } of ausencias) {
        if (azar() > 0.55) continue;

        const turno = turnoDe(perfil.name, fecha);
        if (turno === TURNO.LIBRE) continue;

        const candidato = companeros(perfil).find(p =>
            libreDePermisos(p.name, fecha) && turnoDe(p.name, fecha) === TURNO.LIBRE && azar() < 0.5
        );
        if (!candidato) continue;

        saveReplacement({
            worker: candidato.name,
            replaced: perfil.name,
            keyDay: keyOf(fecha),
            turno,
            source: "replacement"
        });
    }

    // --- Horas extras con motivo y prestamos de otra unidad, cada mes.
    for (let mes = new Date(DESDE); mes <= HASTA; mes = new Date(mes.getFullYear(), mes.getMonth() + 1, 1)) {
        const delMes = dias.filter(d => d.getMonth() === mes.getMonth() && d.getFullYear() === mes.getFullYear());

        for (let n = 0; n < 14; n++) {
            const d = elegir(delMes);
            const perfil = elegir(perfiles);

            if (!libreDePermisos(perfil.name, d) || turnoDe(perfil.name, d) !== TURNO.LIBRE) continue;

            saveReplacement({
                worker: perfil.name,
                replaced: "",
                reason: elegir(MOTIVOS),
                keyDay: keyOf(d),
                turno: azar() < 0.7 ? TURNO.LARGA : TURNO.NOCHE,
                source: n % 3 === 0 ? "rota_gap" : "manual_extra"
            });
        }

        for (let n = 0; n < 3; n++) {
            const ausencia = elegir(ausencias);
            const turno = turnoDe(ausencia.perfil.name, ausencia.fecha);
            if (turno === TURNO.LIBRE) continue;

            saveReplacement({
                worker: `Externo Ficticio ${pad(n + 1)}`,
                replaced: ausencia.perfil.name,
                keyDay: keyOf(ausencia.fecha),
                turno,
                source: "replacement",
                isLoan: true,
                interUnitLoanId: `prestamo-banco-${keyOf(mes)}-${n}`,
                workerWorkspaceId: "unidad-ficticia-dos",
                workerWorkspaceName: "Unidad Ficticia Dos",
                hostWorkspaceId: "unidad-banco"
            });
        }
    }

    // --- Ediciones directas del calendario (data_): algunos dias por persona.
    perfiles.forEach(perfil => {
        if (azar() > 0.35) return;

        for (let n = entre(2, 6); n > 0; n--) {
            const d = elegir(dias);
            if (!libreDePermisos(perfil.name, d)) continue;

            const actual = turnoDe(perfil.name, d);
            storage.saveProfileDayTurn(
                keyOf(d),
                actual === TURNO.LIBRE ? TURNO.LARGA : TURNO.LIBRE,
                perfil.name
            );
        }
    });

    // --- Marcajes de los dos ultimos meses para un tercio de la unidad: atrasos
    // ocasionales y alguna salida sin marcar.
    const hora = (h, m) => `${pad(h)}:${pad(m)}`;
    perfiles.filter((p, i) => i % 3 === 0).forEach(perfil => {
        const marcas = {};

        for (let d = addDays(hoy, -60); d < hoy; d = addDays(d, 1)) {
            const turno = turnoDe(perfil.name, d);
            const atraso = azar() < 0.08 ? entre(6, 40) : 0;
            const sinSalida = azar() < 0.04;
            let segmento = null;

            if (turno === TURNO.LARGA) segmento = ["larga", hora(7, 50 + entre(0, 9)), hora(20, entre(0, 10))];
            if (turno === TURNO.NOCHE) segmento = ["noche", hora(19, 50 + entre(0, 9)), hora(8, entre(0, 10))];
            if (turno === TURNO.DIURNO && !esFinde(d)) segmento = ["diurno", hora(7, 50 + entre(0, 9)), hora(17, entre(0, 15))];
            if (!segmento) continue;

            const [id, entrada, salida] = segmento;
            const [eh, em] = entrada.split(":").map(Number);
            const entradaReal = atraso ? hora(eh + Math.floor((em + atraso) / 60), (em + atraso) % 60) : entrada;

            marcas[keyOf(d)] = {
                segments: {
                    [id]: sinSalida ? { entryTime: entradaReal } : { entryTime: entradaReal, exitTime: salida }
                }
            };
        }

        saveClockMarks(perfil.name, marcas);
    });

    // --- Bitacora de tamaño realista.
    const categorias = Object.values(AUDIT_CATEGORY);
    for (let n = 0; n < 1400; n++) {
        const perfil = elegir(perfiles);
        addAuditLog(
            elegir(categorias),
            "Registro de banco",
            `Accion ficticia ${n + 1} sobre ${perfil.name}.`,
            { profile: perfil.name, keyDay: keyOf(elegir(dias)) }
        );
    }

    storage.setCurrentProfile(perfiles[0].name);
    setRaw("currentProfile", perfiles[0].name);

    const estado = {};
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (!key.startsWith("proturnos_ui_cache_")) estado[key] = store.getItem(key);
    }

    void getJSON;
    return estado;
}

/** Resumen por prefijo de clave (sin valores). */
export function resumirEstado(estado) {
    const porPrefijo = {};
    let total = 0;

    for (const [key, value] of Object.entries(estado)) {
        const prefijo = (key.match(/^[a-zA-Z]+/) || ["?"])[0];
        const largo = key.length + String(value).length;
        porPrefijo[prefijo] = (porPrefijo[prefijo] || 0) + largo;
        total += largo;
    }

    return {
        claves: Object.keys(estado).length,
        caracteres: total,
        perfiles: JSON.parse(estado.profiles || "[]").length,
        porPrefijo: Object.entries(porPrefijo).sort((a, b) => b[1] - a[1])
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const salida = path.resolve(process.argv[2] || path.join(RAIZ, ".tools/perf/datos-ficticios.json"));
    const estado = await construirEstadoFicticio();

    mkdirSync(path.dirname(salida), { recursive: true });
    writeFileSync(salida, JSON.stringify(estado));

    const resumen = resumirEstado(estado);
    console.log(`Datos ficticios: ${resumen.perfiles} perfiles, ${resumen.claves} claves, ${resumen.caracteres} caracteres -> ${salida}`);
    resumen.porPrefijo.slice(0, 14).forEach(([p, n]) => console.log(String(n).padStart(9), p));
    process.exit(0);
}
