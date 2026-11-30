// Prueba de equivalencia de los motores: una "foto" de lo que la app CALCULA
// sobre los datos ficticios (datos-ficticios.mjs), comparada cifra por cifra con
// la foto de referencia guardada en el repo.
//
// Para que sirve: cualquier cambio de rendimiento (caches, memorias, troceo)
// tiene que dejar los resultados IDENTICOS. Si la foto cambia, el cambio no se
// despliega hasta explicar la diferencia.
//
// Que fotografia, para cada trabajador y cada mes de nov-2025 a ene-2027:
//   - turnos: el turno real de cada dia (getTurnoReal), base del calendario,
//     del Timeline y del Calendario Mensual;
//   - horas: calcularHorasMesPerfil, con y sin dias bloqueados (las dos formas
//     en que lo llaman el Dashboard y el Timeline);
//   - honorarios: el resumen mensual de quienes tienen ese contrato;
//   - anexo2: el Anexo 2 de cada trabajador con horas (computeHoursValidationBase);
//   - analizarMes: los ausentes sin cubrir de la unidad;
//   - brecha: la Brecha RRHH de 30 dias desde la fecha fija.
//
// Uso:
//   node scripts/perf/equivalencia.mjs              compara con la referencia
//   node scripts/perf/equivalencia.mjs --actualizar reescribe la referencia
//   node scripts/perf/equivalencia.mjs --sin-cache  sin la copia en memoria del
//                                                   almacen ni las memorias
//
// La referencia depende de la zona horaria del equipo (America/Santiago): se
// genera y se compara en el mismo tipo de equipo.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { construirEstadoFicticio } from "./datos-ficticios.mjs";
import { FECHA_FIJA } from "./entorno-node.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "../..");
const REFERENCIA = path.join(AQUI, "foto-referencia.json");
const ACTUAL = path.join(RAIZ, ".tools/perf/foto-actual.json");

const MESES = [];
for (let d = new Date(2025, 10, 1); d <= new Date(2027, 0, 1); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    MESES.push([d.getFullYear(), d.getMonth()]);
}

// Por omision la foto se toma con la copia en memoria del almacen y las
// memorias de calculo ACTIVAS, como corren en el navegador (en Node vienen
// apagadas porque el almacen no es el real). --sin-cache las deja apagadas.
export async function tomarFoto({ cache = true } = {}) {
    const estado = await construirEstadoFicticio();
    const { getJSON, enableStateCache } = await import("../../js/persistence.js");
    enableStateCache(cache);
    const storage = await import("../../js/storage.js");
    const { getTurnoReal } = await import("../../js/turnEngine.js");
    const { calcularHorasMesPerfil } = await import("../../js/hoursEngine.js");
    const { fetchHolidays } = await import("../../js/holidays.js");
    const { getHonorariaMonthlySummary } = await import("../../js/honoraria.js");
    const { computeHoursValidationBase } = await import("../../js/hoursValidationPanel.js");
    const { analizarMes, getRotaGapShifts } = await import("../../js/staffing.js");

    const perfiles = storage.getProfiles();
    const foto = {
        meta: {
            fecha: `${FECHA_FIJA.year}-${FECHA_FIJA.month + 1}-${FECHA_FIJA.day}`,
            perfiles: perfiles.length,
            claves: Object.keys(estado).length
        },
        turnos: {},
        horas: {},
        honorarios: {},
        anexo2: {},
        analizarMes: {},
        brecha: null
    };

    for (const [y, m] of MESES) {
        const mes = `${y}-${String(m + 1).padStart(2, "0")}`;
        const dias = new Date(y, m + 1, 0).getDate();
        const feriados = await fetchHolidays(y);

        for (const perfil of perfiles) {
            const nombre = perfil.name;
            let turnos = "";

            for (let d = 1; d <= dias; d++) {
                turnos += `${getTurnoReal(nombre, `${y}-${m}-${d}`) ?? "_"},`;
            }

            (foto.turnos[nombre] ||= {})[mes] = turnos;
            (foto.horas[nombre] ||= {})[mes] = {
                simple: calcularHorasMesPerfil(nombre, y, m, dias, feriados, storage.getProfileData(nombre), {}, { d: 0, n: 0 }),
                conBloqueos: calcularHorasMesPerfil(nombre, y, m, dias, feriados, storage.getProfileData(nombre), storage.getBlockedDays(nombre), { d: 0, n: 0 })
            };

            if (String(perfil.contractType || "").toLowerCase() === "honorarios") {
                (foto.honorarios[nombre] ||= {})[mes] = getHonorariaMonthlySummary(nombre, y, m, feriados);
            }
        }

        const base = await computeHoursValidationBase(new Date(y, m, 1), { workspaceName: "Unidad de banco" });
        foto.anexo2[mes] = (base || []).map(fila => ({ nombre: fila.name, totales: fila.totals, firma: fila.signature }));
        foto.analizarMes[mes] = analizarMes(y, m, feriados);
    }

    foto.brecha = getRotaGapShifts({
        days: 30,
        today: new Date(FECHA_FIJA.year, FECHA_FIJA.month, FECHA_FIJA.day)
    });

    void getJSON;
    // Ida y vuelta por JSON: lo que se compara es exactamente lo que se guarda.
    return JSON.parse(JSON.stringify(foto));
}

/** Diferencias entre dos fotos, como rutas legibles. */
export function diferencias(a, b, ruta = "", salida = [], limite = 40) {
    if (salida.length >= limite) return salida;
    if (Object.is(a, b)) return salida;

    const tipoA = Array.isArray(a) ? "array" : typeof a;
    const tipoB = Array.isArray(b) ? "array" : typeof b;

    if (tipoA !== tipoB || tipoA !== "object" && tipoA !== "array" || a === null || b === null) {
        salida.push(`${ruta || "(raiz)"}: ${JSON.stringify(a)?.slice(0, 120)} -> ${JSON.stringify(b)?.slice(0, 120)}`);
        return salida;
    }

    const claves = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const clave of claves) {
        diferencias(a[clave], b[clave], ruta ? `${ruta}.${clave}` : clave, salida, limite);
        if (salida.length >= limite) break;
    }

    return salida;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const inicio = Date.now();
    const foto = await tomarFoto({ cache: !process.argv.includes("--sin-cache") });
    const segundos = ((globalThis.performance?.now?.() ?? 0) / 1000).toFixed(1);

    mkdirSync(path.dirname(ACTUAL), { recursive: true });
    writeFileSync(ACTUAL, JSON.stringify(foto));

    if (process.argv.includes("--actualizar")) {
        writeFileSync(REFERENCIA, JSON.stringify(foto));
        console.log(`Referencia actualizada: ${REFERENCIA} (${foto.meta.perfiles} perfiles, ${MESES.length} meses, ${segundos} s)`);
        process.exit(0);
    }

    if (!existsSync(REFERENCIA)) {
        console.error("No hay foto de referencia. Generala con --actualizar sobre el codigo SIN cambios.");
        process.exit(2);
    }

    const referencia = JSON.parse(readFileSync(REFERENCIA, "utf8"));
    const lista = diferencias(referencia, foto);

    if (!lista.length) {
        console.log(`IDENTICA: ${foto.meta.perfiles} perfiles x ${MESES.length} meses (turnos, horas, honorarios, Anexo 2, analizarMes, Brecha). ${segundos} s`);
        process.exit(0);
    }

    console.error(`DISTINTA: ${lista.length}${lista.length >= 40 ? "+" : ""} diferencias. Las primeras:`);
    lista.forEach(linea => console.error(`  ${linea}`));
    console.error(`Foto actual en ${ACTUAL}`);
    void inicio;
    process.exit(1);
}
