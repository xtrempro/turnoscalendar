// Arma el sitio del banco de rendimiento en .tools/perf/sitio/:
//
//   - el MISMO bundle que build.mjs (esbuild, minificado y con la ofuscacion
//     selectiva de los motores de scripts/obfuscate-engine.mjs);
//   - con UNA sola diferencia: js/firebaseConfig.js se reemplaza por uno con
//     Firebase APAGADO. La app corre en modo local, sin login y sin tocar ningun
//     proyecto real;
//   - una fecha fija (la de entorno-node.mjs) y los datos ficticios de
//     datos-ficticios.mjs, que se cargan en localStorage con ?sembrar=1.
//
// Uso: node scripts/perf/construir-banco.mjs [--sin-ofuscar]
//
// No escribe nada fuera de .tools/perf/ (ignorado por git).

import { createRequire } from "node:module";
import { writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resumirEstado } from "./datos-ficticios.mjs";
import { FECHA_FIJA } from "./entorno-node.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "../..");
export const SITIO = path.join(RAIZ, ".tools/perf/sitio");
const ARBOL = path.join(RAIZ, ".tools/perf/arbol-ofuscado");

const FIREBASE_APAGADO = `
export const FIREBASE_ENABLED = false;
export const FIREBASE_SDK_BASE_URL = "http://127.0.0.1:1/sin-firebase";
export const FIREBASE_REQUIRE_PRIVILEGED_MFA = false;
export const IS_TEST_ENVIRONMENT = false;
export const FIREBASE_APP_CHECK_SITE_KEY = "";
export const FIREBASE_CONFIG = {};
export const FIREBASE_PUBLIC_APP_URL = "http://127.0.0.1/";
`;

const sinFirebase = {
    name: "firebase-apagado",
    setup(build) {
        build.onResolve({ filter: /firebaseConfig\.js$/ }, () => ({ path: "firebaseConfig", namespace: "banco" }));
        build.onLoad({ filter: /.*/, namespace: "banco" }, () => ({ contents: FIREBASE_APAGADO, loader: "js" }));
    }
};

// Script clasico que corre ANTES de la app: fecha fija (el reloj avanza desde
// ahi), monitor de rendimiento encendido y, con ?sembrar=1, el estado ficticio.
function scriptPrevio() {
    const { year, month, day, hour } = FECHA_FIJA;

    return `(function () {
  var RealDate = Date;
  var desfase = new RealDate(${year}, ${month}, ${day}, ${hour || 0}, 0, 0).getTime() - RealDate.now();
  class FechaFija extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + desfase); }
    static now() { return RealDate.now() + desfase; }
  }
  FechaFija.UTC = RealDate.UTC;
  FechaFija.parse = RealDate.parse;
  window.Date = FechaFija;

  var q = new URLSearchParams(location.search);
  if (q.get("sembrar") === "1") {
    localStorage.clear();
    var datos = window.__DATOS_BANCO__ || {};
    for (var k in datos) localStorage.setItem(k, datos[k]);
  }
  localStorage.setItem("proturnos_perf_monitor", "1");
})();`;
}

export async function construirBanco({ ofuscar = true } = {}) {
    const require = createRequire(path.join(RAIZ, "package.json"));
    const esbuild = require("esbuild");

    rmSync(SITIO, { recursive: true, force: true });
    mkdirSync(SITIO, { recursive: true });

    let fuente = path.join(RAIZ, "js");

    if (ofuscar) {
        // buildObfuscatedTree trabaja con rutas relativas a la raiz del repo.
        const antes = process.cwd();
        process.chdir(RAIZ);
        try {
            const { buildObfuscatedTree } = await import(pathToFileURL(path.join(RAIZ, "scripts/obfuscate-engine.mjs")).href);
            buildObfuscatedTree(ARBOL);
        } finally {
            process.chdir(antes);
        }
        fuente = path.join(ARBOL, "js");
    }

    const comunes = {
        bundle: true, minify: true, format: "esm", charset: "utf8",
        target: ["es2020"], legalComments: "none", write: false,
        plugins: [sinFirebase]
    };

    const worker = await esbuild.build({ ...comunes, entryPoints: [path.join(fuente, "workers/scheduleWorker.js")] });
    writeFileSync(path.join(SITIO, "worker.js"), worker.outputFiles[0].contents);

    const app = await esbuild.build({
        ...comunes,
        entryPoints: [path.join(fuente, "main.js")],
        define: {
            __SCHEDULE_WORKER_URL__: JSON.stringify("/worker.js"),
            __TURNOPLUS_AUDIT_BUILD_ID__: JSON.stringify("banco")
        }
    });
    writeFileSync(path.join(SITIO, "app.js"), app.outputFiles[0].contents);

    // Los datos ficticios, como script clasico: se cargan antes que la app.
    // Se generan en OTRO proceso: el generador instala su propio entorno
    // (fecha congelada, fetch sin red, window de mentira) y en este proceso
    // romperia el servidor y la conexion con el navegador.
    const archivoDatos = path.join(SITIO, "datos-ficticios.json");
    execFileSync(process.execPath, [path.join(AQUI, "datos-ficticios.mjs"), archivoDatos], { stdio: "ignore" });
    const estado = JSON.parse(readFileSync(archivoDatos, "utf8"));
    writeFileSync(path.join(SITIO, "datos-banco.js"), `window.__DATOS_BANCO__ = ${JSON.stringify(estado)};`);

    let html = readFileSync(path.join(RAIZ, "index.html"), "utf8");
    if (!html.includes('src="js/main.js"')) throw new Error("index.html ya no carga js/main.js");
    html = html
        .replace("<head>", `<head><script src="/datos-banco.js"></script><script>${scriptPrevio()}</script>`)
        .replace('src="js/main.js"', 'src="/app.js"');
    writeFileSync(path.join(SITIO, "index.html"), html);

    if (ofuscar) rmSync(ARBOL, { recursive: true, force: true });

    return {
        bytes: app.outputFiles[0].contents.length,
        ofuscado: ofuscar,
        datos: resumirEstado(estado)
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const r = await construirBanco({ ofuscar: !process.argv.includes("--sin-ofuscar") });
    console.log(`Sitio del banco en ${SITIO}: app.js ${r.bytes} bytes (${r.ofuscado ? "ofuscado como produccion" : "SIN ofuscar"}), ${r.datos.perfiles} perfiles ficticios, ${r.datos.caracteres} caracteres de estado.`);
    process.exit(0);
}
