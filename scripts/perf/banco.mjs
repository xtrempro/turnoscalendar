// Banco de rendimiento: abre el sitio de construir-banco.mjs en Edge headless,
// recorre la app con datos FICTICIOS y mide cada escenario de tres formas:
//
//   respuesta  - del clic a la primera oportunidad de pintar (requestAnimationFrame);
//   terminada  - hasta la ultima tarea larga antes de un periodo de quietud
//                (por omision 8 s: mas que los 4 s que la propia app espera
//                antes de su trabajo diferido, TIMELINE_METRICS_USER_QUIET_MS);
//   cpu        - suma de las tareas largas (> 50 ms) entre el clic y "terminada".
//
// No toca Firebase ni ningun dato real: Firebase va apagado en el bundle y el
// navegador bloquea toda salida que no sea el servidor local.
//
// Uso:
//   node scripts/perf/banco.mjs [--cpu 4] [--corridas 3] [--etiqueta nombre]
//                               [--quietud 8000] [--sin-construir] [--sin-ofuscar]
//                               [--textos]
//
//   --cpu 4        CPU 4 veces mas lenta (equipo modesto). 1 = sin limitar.
//   --textos       guarda la firma del texto visible de cada vista, para
//                  comprobar con comparar.mjs que dos builds muestran lo mismo.
//
// Resultado: .tools/perf/resultados/<etiqueta>.json y una tabla por consola.

import http from "node:http";
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { construirBanco, SITIO } from "./construir-banco.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "../..");
const RESULTADOS = path.join(RAIZ, ".tools/perf/resultados");

function argumento(nombre, porOmision) {
    const i = process.argv.indexOf(`--${nombre}`);
    return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : porOmision;
}
const bandera = nombre => process.argv.includes(`--${nombre}`);

const CPU = Number(argumento("cpu", 4));
const CORRIDAS = Number(argumento("corridas", 3));
const QUIETUD = Number(argumento("quietud", 8000));
const ETIQUETA = argumento("etiqueta", `cpu${CPU}`);
const TEXTOS = bandera("textos");

const NAVEGADORES = [
    process.env.PERF_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"
].filter(Boolean);
const NAVEGADOR = NAVEGADORES.find(existsSync);

if (!NAVEGADOR) {
    console.error("No se encontro Edge ni Chrome. Indica la ruta con PERF_BROWSER.");
    process.exit(2);
}

const TIPOS = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const dormir = ms => new Promise(r => setTimeout(r, ms));
const mediana = xs => {
    const v = xs.filter(x => typeof x === "number").sort((a, b) => a - b);
    if (!v.length) return null;
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
};

function servir() {
    const servidor = http.createServer((req, res) => {
        let ruta = decodeURIComponent(new URL(req.url, "http://x").pathname);
        if (ruta === "/") ruta = "/index.html";
        // Sin service worker: cada corrida mide la app, no la cache del SW.
        const archivo = [path.join(SITIO, ruta), path.join(RAIZ, ruta)]
            .find(f => !ruta.startsWith("/sw.js") && existsSync(f) && statSync(f).isFile());

        if (!archivo) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { "content-type": TIPOS[path.extname(archivo)] || "application/octet-stream", "cache-control": "no-store" });
        res.end(readFileSync(archivo));
    });

    return new Promise(resolve => servidor.listen(0, "127.0.0.1", () => resolve(servidor)));
}

async function abrirNavegador() {
    const puerto = 9300 + Math.floor(Math.random() * 600);
    const perfil = path.join(os.tmpdir(), `turnoplus-banco-${process.pid}-${Date.now()}`);
    mkdirSync(perfil, { recursive: true });

    const proceso = spawn(NAVEGADOR, [
        "--headless=new", "--disable-gpu", `--remote-debugging-port=${puerto}`,
        `--user-data-dir=${perfil}`, "--window-size=1440,900", "--no-first-run", "about:blank"
    ], { stdio: "ignore" });

    let pagina;
    for (let i = 0; i < 80 && !pagina; i++) {
        try {
            const lista = await (await fetch(`http://127.0.0.1:${puerto}/json/list`)).json();
            pagina = lista.find(t => t.type === "page");
        } catch { /* todavia arrancando */ }
        if (!pagina) await dormir(250);
    }
    if (!pagina) throw new Error("El navegador no abrio la pagina de depuracion.");

    const ws = new WebSocket(pagina.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject); });

    let secuencia = 0;
    const pendientes = new Map();
    ws.addEventListener("message", evento => {
        const mensaje = JSON.parse(evento.data);
        if (mensaje.id && pendientes.has(mensaje.id)) {
            pendientes.get(mensaje.id)(mensaje);
            pendientes.delete(mensaje.id);
        }
    });

    const enviar = (method, params = {}) => new Promise(resolve => {
        const id = ++secuencia;
        pendientes.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluar = async (expression, awaitPromise = true) => {
        const r = await enviar("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
        if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600));
        return r.result?.result?.value;
    };
    const cerrar = async () => {
        try { await enviar("Browser.close"); } catch { /* ya cerrado */ }
        proceso.kill();
        await dormir(500);
        try { rmSync(perfil, { recursive: true, force: true }); } catch { /* Edge puede retener archivos un momento */ }
    };

    await enviar("Page.enable");
    await enviar("Runtime.enable");
    // Ningun proyecto real: todo lo que no sea el servidor local se bloquea.
    await enviar("Network.enable");
    await enviar("Network.setBlockedURLs", { urls: ["*gstatic.com*", "*googleapis.com*", "*firebase*", "*nager.at*", "*google.com*", "*cloudfunctions.net*"] });
    if (CPU > 1) await enviar("Emulation.setCPUThrottlingRate", { rate: CPU });

    return { enviar, evaluar, cerrar };
}

const OBSERVAR_TAREAS = `(() => { if (!window.__tl) { window.__tl = []; new PerformanceObserver(l => l.getEntries().forEach(e => window.__tl.push([e.startTime, e.duration]))).observe({ type: "longtask", buffered: true }); } if (!window.__lotes) { window.__lotes = { n: 0 }; window.__fases = {}; window.addEventListener("proturnos:performance-event", e => { const d = e.detail || {}; if (d.label === "timeline:build-batch") window.__lotes.n++; if (!d.label || d.label === "browser:long-task") return; const f = window.__fases[d.label] || (window.__fases[d.label] = { n: 0, ms: 0 }); f.n++; f.ms += Number(d.duration) || 0; }); } return true; })()`;
// Fases: suma de duraciones que la PROPIA app registra en su monitor, por
// etiqueta. Las mediciones pueden anidarse (una fase dentro de otra), asi que no
// se suman entre si: sirven para ver DONDE se va el tiempo, no para cuadrar el total.
const LEER_FASES = `JSON.parse(JSON.stringify(window.__fases || {}))`;
function restarFases(antes, despues) {
    return Object.fromEntries(Object.entries(despues)
        .map(([label, f]) => [label, { n: f.n - (antes[label]?.n || 0), ms: Math.round(f.ms - (antes[label]?.ms || 0)) }])
        .filter(([, f]) => f.n > 0));
}
const TIMELINE_LISTO = `(() => { const d = document.getElementById("teamTimeline"); return Boolean(d && d.dataset.timelineState === "ready" && d.querySelector("[data-timeline-row]")); })()`;
const CALENDARIO_LISTO = `document.querySelectorAll("#calendar > *").length > 20`;
const INICIO_LISTO = `document.querySelectorAll("#homePanel .hm-card").length > 2`;

async function esperar(evaluar, condicion, limite = 120000) {
    const t0 = Date.now();
    while (Date.now() - t0 < limite) {
        if (await evaluar(condicion, false)) return Date.now() - t0;
        await dormir(50);
    }
    return null;
}

// Ultima tarea larga antes de QUIETUD ms sin ninguna; CPU = suma de las tareas.
async function hastaQuietud(evaluar, desde) {
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
        const q = await evaluar(`(() => { const l = (window.__tl || []).filter(e => e[0] >= ${desde}); const fin = l.length ? Math.max(...l.map(e => e[0] + e[1])) : ${desde}; return { quieto: performance.now() - fin, terminadaMs: Math.round(fin - ${desde}), cpuMs: Math.round(l.reduce((s, e) => s + e[1], 0)), tareasLargas: l.length, mayorTareaMs: Math.round(Math.max(0, ...l.map(e => e[1]))) }; })()`);
        if (q.quieto >= QUIETUD) { delete q.quieto; return q; }
        await dormir(250);
    }
    return { terminadaMs: null, cpuMs: null, tareasLargas: null, mayorTareaMs: null };
}

async function firmaTexto(evaluar, selector) {
    if (!TEXTOS) return undefined;
    return evaluar(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const copia = el.cloneNode(true); copia.querySelectorAll('[data-hm="nota"]').forEach(n => n.remove()); const tx = (copia.innerText || copia.textContent || "").replace(/\\s+/g, " ").trim(); let h = 2166136261; for (let i = 0; i < tx.length; i++) { h ^= tx.charCodeAt(i); h = Math.imul(h, 16777619); } return { largo: tx.length, firma: (h >>> 0).toString(36) }; })()`);
}

async function correr(base) {
    const { enviar, evaluar, cerrar } = await abrirNavegador();
    const r = {};

    const arranque = async (nombre, url) => {
        await enviar("Page.navigate", { url });
        await esperar(evaluar, `document.readyState === "complete"`);
        await evaluar(OBSERVAR_TAREAS, false);
        await esperar(evaluar, INICIO_LISTO);
        const respuestaMs = await evaluar(`Math.round(performance.now())`);
        // En modo local el cargador espera a Firebase y no se retira solo: se
        // quita a mano para poder navegar (no afecta lo medido).
        await evaluar(`(() => { document.body.classList.remove("app-is-starting"); document.getElementById("appStartupLoader")?.remove(); return true; })()`, false);
        const q = await hastaQuietud(evaluar, 0);
        const nav = await evaluar(`(() => { const n = performance.getEntriesByType("navigation")[0]; return { domContentLoadedMs: Math.round(n.domContentLoadedEventEnd) }; })()`);
        r[nombre] = { respuestaMs, ...nav, ...q };
    };

    const paso = async (nombre, accion, listo = null, selectorTexto = null) => {
        const desde = await evaluar(`performance.now()`);
        const medida = await evaluar(`new Promise(resolve => { const t0 = performance.now(); (${accion})(); requestAnimationFrame(() => { const respuestaMs = Math.round(performance.now() - t0); setTimeout(() => resolve({ respuestaMs, libreMs: Math.round(performance.now() - t0) }), 0); }); })`);
        const listaMs = listo ? await esperar(evaluar, listo) : null;
        const q = await hastaQuietud(evaluar, desde);
        const texto = selectorTexto ? await firmaTexto(evaluar, selectorTexto) : undefined;
        r[nombre] = { ...medida, ...(listo ? { listaMs } : {}), ...q, ...(texto !== undefined ? { texto } : {}) };
    };
    const ir = destino => `() => document.querySelector('.nav-tile[data-target="${destino}"]').click()`;
    const mesTimeline = () => evaluar(`document.getElementById("teamTimeline")?.dataset.timelineMonthKey || ""`);
    // Cuanto ocupan las copias (solo largos) y cuantos lotes de filas del
    // Timeline se han armado: un lote armado = filas que no salieron de copia.
    const copiasYConstrucciones = () => evaluar(`(() => { let timeline = 0, brecha = 0, total = 0; const claves = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!k.startsWith("proturnos_ui_cache_")) continue; claves.push(k); const n = k.length + (localStorage.getItem(k) || "").length; total += n; if (k.startsWith("proturnos_ui_cache_timeline")) timeline += n; if (k.startsWith("proturnos_ui_cache_staffing")) brecha += n; } return { timeline, brecha, total, claves, lotes: window.__lotes?.n || 0 }; })()`);

    try {
        await arranque("Arranque en frio", `${base}/?sembrar=1`);
        await arranque("Recarga", `${base}/`);
        await paso("Turnos (calendario + Timeline)", ir("calendarPanel"), TIMELINE_LISTO, "#teamTimeline");
        let mes = await mesTimeline();
        await paso("Turnos: mes siguiente", `() => document.getElementById("nextBtn").click()`, `(${TIMELINE_LISTO}) && document.getElementById("teamTimeline").dataset.timelineMonthKey !== ${JSON.stringify(mes)}`, "#teamTimeline");
        mes = await mesTimeline();
        await paso("Turnos: mes anterior", `() => document.getElementById("prevBtn").click()`, `(${TIMELINE_LISTO}) && document.getElementById("teamTimeline").dataset.timelineMonthKey !== ${JSON.stringify(mes)}`, "#teamTimeline");
        await paso("Turnos: cambiar de perfil", `() => document.querySelectorAll("#profiles .profile-item")[5]?.click()`, CALENDARIO_LISTO, "#calendar");
        await paso("Inicio", ir("homePanel"), INICIO_LISTO, "#homePanel");
        await paso("HHEE", ir("hoursPanel"), null, "#hoursView");
        await paso("Calendario Mensual", ir("monthlyCalendarPanel"), null, "#monthlyCalendarPanel");
        await paso("Dashboard", ir("dashboardPanel"), null, "#dashboardPanel");
        await paso("Semanal RRHH", ir("staffingWeeklyCalendar"), null, "#staffingWeeklyCalendar");
        await paso("Reportes", ir("reportsPanel"));
        await paso("Programacion", ir("taskAssignmentsPanel"));
        await paso("LOG", ir("auditLogPanel"));
        await paso("Perfil", ir("profileSection"));
        await paso("Inicio (vuelta)", ir("homePanel"), INICIO_LISTO, "#homePanel");

        // Navegacion entre meses con VUELTAS a meses ya visitados: es donde se
        // nota si una copia del Timeline sobrevivio o hubo que rehacerla. Va al
        // final para no mover los escenarios de arriba.
        await paso("Meses: Turnos de nuevo", ir("calendarPanel"), TIMELINE_LISTO, "#teamTimeline");
        const pasosMes = [
            ["Meses: +1 (visitado)", "nextBtn"],
            ["Meses: +2 (nuevo)", "nextBtn"],
            ["Meses: +1 (vuelta)", "prevBtn"],
            ["Meses: inicial (vuelta)", "prevBtn"],
            ["Meses: +1 (otra vuelta)", "nextBtn"]
        ];
        for (const [nombre, boton] of pasosMes) {
            const actual = await mesTimeline();
            const antes = await copiasYConstrucciones();
            const fasesAntes = await evaluar(LEER_FASES);
            await paso(nombre, `() => document.getElementById("${boton}").click()`, `(${TIMELINE_LISTO}) && document.getElementById("teamTimeline").dataset.timelineMonthKey !== ${JSON.stringify(actual)}`, "#teamTimeline");
            const despues = await copiasYConstrucciones();
            const fases = restarFases(fasesAntes, await evaluar(LEER_FASES));
            const habia = new Set(antes.claves);
            const hay = new Set(despues.claves);
            Object.assign(r[nombre], {
                fases,
                copiasExpulsadas: antes.claves.filter(k => !hay.has(k)).length,
                copiasNuevas: despues.claves.filter(k => !habia.has(k)).length,
                lotesTimeline: despues.lotes - antes.lotes,
                copiasTimeline: despues.timeline,
                copiasBrecha: despues.brecha,
                copiasTotal: despues.total
            });
        }

        // Tamaño de localStorage por prefijo (solo largos, nunca valores).
        r.almacenamiento = await evaluar(`(() => { const por = {}; let total = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); const n = k.length + (localStorage.getItem(k) || "").length; const p = k.startsWith("proturnos_ui_cache_") ? k.split("_").slice(0, 4).join("_") : (k.match(/^[a-zA-Z]+/) || ["?"])[0]; por[p] = (por[p] || 0) + n; total += n; } return { total, claves: localStorage.length, porPrefijo: Object.entries(por).sort((a, b) => b[1] - a[1]).slice(0, 15) }; })()`);
        r.memoria = await evaluar(`(() => ({ heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, nodos: document.getElementsByTagName("*").length }))()`);
    } finally {
        await cerrar();
    }

    return r;
}

function commitActual() {
    try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: RAIZ, encoding: "utf8" }).trim(); }
    catch { return ""; }
}

function cambiosSinCommit() {
    try { return execFileSync("git", ["status", "--porcelain", "--", "js", "index.html", "styles.css", "build.mjs"], { cwd: RAIZ, encoding: "utf8" }).trim().split("\n").filter(Boolean).length; }
    catch { return null; }
}

const s = ms => typeof ms === "number" ? (ms / 1000).toFixed(1) : "–";

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    let construccion = null;
    if (!bandera("sin-construir") || !existsSync(path.join(SITIO, "app.js"))) {
        construccion = await construirBanco({ ofuscar: !bandera("sin-ofuscar") });
        console.log(`Bundle de banco: ${construccion.bytes} bytes (${construccion.ofuscado ? "ofuscado como produccion" : "SIN ofuscar"}), ${construccion.datos.perfiles} perfiles ficticios.`);
    }

    const servidor = await servir();
    const base = `http://127.0.0.1:${servidor.address().port}`;
    const corridas = [];

    for (let i = 0; i < CORRIDAS; i++) {
        console.log(`Corrida ${i + 1} de ${CORRIDAS} (CPU x${CPU})...`);
        corridas.push(await correr(base));
    }
    servidor.close();

    const nombres = Object.keys(corridas[0]).filter(n => !["almacenamiento", "memoria"].includes(n));
    const escenarios = {};
    for (const nombre of nombres) {
        const filas = corridas.map(c => c[nombre]).filter(Boolean);
        const campos = ["respuestaMs", "libreMs", "listaMs", "terminadaMs", "cpuMs", "tareasLargas", "mayorTareaMs", "domContentLoadedMs", "lotesTimeline", "copiasTimeline", "copiasBrecha", "copiasTotal", "copiasExpulsadas", "copiasNuevas"];
        const etiquetas = [...new Set(filas.flatMap(f => Object.keys(f.fases || {})))];
        const fases = Object.fromEntries(etiquetas
            .map(label => [label, mediana(filas.map(f => f.fases?.[label]?.ms ?? 0))])
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12));
        escenarios[nombre] = {
            mediana: {
                ...Object.fromEntries(campos.map(c => [c, mediana(filas.map(f => f[c]))]).filter(([, v]) => v !== null)),
                ...(etiquetas.length ? { fases } : {})
            },
            corridas: filas
        };
    }

    const resultado = {
        meta: {
            etiqueta: ETIQUETA,
            fecha: new Date().toISOString(),
            commit: commitActual(),
            archivosAppSinCommit: cambiosSinCommit(),
            cpu: CPU,
            corridas: CORRIDAS,
            quietudMs: QUIETUD,
            navegador: path.basename(NAVEGADOR),
            bundleBytes: construccion?.bytes ?? (existsSync(path.join(SITIO, "app.js")) ? statSync(path.join(SITIO, "app.js")).size : null),
            ofuscado: construccion ? construccion.ofuscado : null
        },
        escenarios,
        almacenamiento: corridas.at(-1).almacenamiento,
        memoria: corridas.at(-1).memoria
    };

    mkdirSync(RESULTADOS, { recursive: true });
    const archivo = path.join(RESULTADOS, `${ETIQUETA}.json`);
    writeFileSync(archivo, JSON.stringify(resultado, null, 1));

    console.log(`\nMedianas de ${CORRIDAS} corridas, CPU x${CPU} (segundos): respuesta / terminada / CPU en tareas largas / mayor tarea`);
    for (const [nombre, { mediana: m }] of Object.entries(escenarios)) {
        console.log(`${nombre.padEnd(34)} ${s(m.respuestaMs).padStart(6)} ${s(m.terminadaMs).padStart(7)} ${s(m.cpuMs).padStart(7)} ${s(m.mayorTareaMs).padStart(6)}`);
    }
    console.log(`localStorage: ${resultado.almacenamiento?.total} caracteres en ${resultado.almacenamiento?.claves} claves`);
    console.log(`\nResultado: ${archivo}`);
    process.exit(0);
}
