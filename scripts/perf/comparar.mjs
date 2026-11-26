// Compara dos resultados de banco.mjs (antes / despues).
//
// Uso: node scripts/perf/comparar.mjs <antes> <despues>
//   <antes>/<despues>: etiqueta (busca .tools/perf/resultados/<etiqueta>.json)
//                      o ruta a un archivo de resultados.
//
// Muestra, por escenario, la mediana de respuesta, vista terminada y CPU en
// tareas largas, con el cambio porcentual. Si ambos se corrieron con --textos,
// avisa de cualquier vista cuyo texto visible cambio entre un build y otro.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cargar = x => {
    const ruta = existsSync(x) ? x : path.join(RAIZ, ".tools/perf/resultados", `${x}.json`);
    if (!existsSync(ruta)) throw new Error(`No existe el resultado: ${x}`);
    return JSON.parse(readFileSync(ruta, "utf8"));
};

const [, , a, b] = process.argv;
if (!a || !b) {
    console.error("Uso: node scripts/perf/comparar.mjs <antes> <despues>");
    process.exit(2);
}

const antes = cargar(a);
const despues = cargar(b);
const s = ms => typeof ms === "number" ? (ms / 1000).toFixed(1) : "–";
const pct = (x, y) => typeof x === "number" && typeof y === "number" && x > 0 ? `${y >= x ? "+" : ""}${Math.round(100 * (y - x) / x)}%` : "–";

const describir = r => `${r.meta.etiqueta} (commit ${r.meta.commit}${r.meta.archivosAppSinCommit ? ` + ${r.meta.archivosAppSinCommit} archivos sin commit` : ""}, CPU x${r.meta.cpu}, ${r.meta.corridas} corridas, ${r.meta.ofuscado === false ? "sin ofuscar" : "ofuscado"})`;
console.log(`Antes:   ${describir(antes)}`);
console.log(`Despues: ${describir(despues)}`);
if (antes.meta.cpu !== despues.meta.cpu || antes.meta.quietudMs !== despues.meta.quietudMs) {
    console.log("OJO: distinta CPU o distinta quietud; las cifras no son comparables.");
}

console.log(`\n${"escenario".padEnd(34)} ${"respuesta".padStart(17)} ${"terminada".padStart(19)} ${"CPU tareas largas".padStart(19)}`);
const textosDistintos = [];

for (const [nombre, e] of Object.entries(antes.escenarios)) {
    const d = despues.escenarios[nombre];
    if (!d) continue;

    const x = e.mediana;
    const y = d.mediana;
    console.log(
        `${nombre.padEnd(34)} ${`${s(x.respuestaMs)}→${s(y.respuestaMs)}`.padStart(11)} ${pct(x.respuestaMs, y.respuestaMs).padStart(5)}` +
        ` ${`${s(x.terminadaMs)}→${s(y.terminadaMs)}`.padStart(12)} ${pct(x.terminadaMs, y.terminadaMs).padStart(6)}` +
        ` ${`${s(x.cpuMs)}→${s(y.cpuMs)}`.padStart(12)} ${pct(x.cpuMs, y.cpuMs).padStart(6)}`
    );

    const tx = e.corridas.find(c => c.texto)?.texto;
    const ty = d.corridas.find(c => c.texto)?.texto;
    if (tx && ty && tx.firma !== ty.firma) textosDistintos.push(`${nombre}: ${tx.largo} → ${ty.largo} caracteres`);
}

if (textosDistintos.length) {
    console.log("\nVISTAS CON TEXTO DISTINTO (revisar antes de dar el cambio por bueno):");
    textosDistintos.forEach(linea => console.log(`  ${linea}`));
} else if (Object.values(antes.escenarios).some(e => e.corridas.some(c => c.texto))) {
    console.log("\nTexto visible de las vistas: identico.");
}
