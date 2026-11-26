// Medicion de produccion, SOLO LECTURA. Se pega en la consola del navegador
// (F12 > Consola) con TurnoPlus abierto con ?perf=1 y despues de usarlo un rato.
//
// Que hace: lee lo que el monitor TurnoPlusPerf YA registro y los TAMAÑOS de
// localStorage. No escribe nada, no envia nada a ningun servidor y no agrega
// telemetria: arma un resumen y lo copia al portapapeles para pegarlo en el chat.
//
// Que NO incluye, a proposito: nombres de trabajadores, contenido de ninguna
// clave ni nombres completos de claves (algunas llevan el nombre de una persona,
// como data_<nombre>). De cada evento solo pasan los campos de la lista blanca.
//
// Pasos: ver scripts/perf/README.md, seccion "Medir en produccion".

(() => {
    const perf = window.TurnoPlusPerf;

    if (!perf || perf.disabled || typeof perf.events !== "function") {
        return "El monitor no esta activo. Abre TurnoPlus con ?perf=1 al final de la direccion y vuelve a intentar.";
    }

    // Campos de los eventos que pueden salir: tiempos, cantidades y nombres de
    // vistas o modulos. Nada que identifique a una persona.
    const PERMITIDOS = new Set([
        "label", "type", "duration", "at",
        "moduleId", "moduleCount", "documentCount", "entryCount", "accumulatedEntryCount",
        "page", "pedidos", "existen", "keyCount", "partial", "changeCount", "queuedCount",
        "skippedCount", "pendingCount", "delay",
        "targetId", "previousView", "nextView", "activeView", "view", "card", "visibility"
    ]);
    const limpiar = evento => Object.fromEntries(
        Object.entries(evento).filter(([clave, valor]) =>
            PERMITIDOS.has(clave) && (typeof valor === "number" || typeof valor === "boolean" || (typeof valor === "string" && valor.length <= 60))
        )
    );

    const eventos = perf.events().map(limpiar);
    const dur = e => Number(e.duration) || 0;
    const resumen = (lista) => {
        const d = lista.map(dur).sort((a, b) => a - b);
        const total = d.reduce((s, x) => s + x, 0);
        return {
            veces: d.length,
            totalMs: Math.round(total),
            medianaMs: d.length ? Math.round(d[Math.floor(d.length / 2)]) : 0,
            maxMs: d.length ? Math.round(d[d.length - 1]) : 0
        };
    };

    // Arranque: la sincronizacion inicial y sus fases.
    const arranque = {};
    eventos
        .filter(e => /^firebase-app-state:(start-sync|fase-)/.test(e.label))
        .forEach(e => { (arranque[e.label] ||= []).push(Math.round(dur(e))); });

    // Navegacion por vista destino.
    const navegacion = {};
    eventos.filter(e => e.label === "navigation:set-active-shortcut").forEach(e => {
        (navegacion[e.nextView || "?"] ||= []).push(e);
    });

    // Lo que mas tiempo suma, por etiqueta.
    const porEtiqueta = {};
    eventos.filter(e => e.type !== "longtask").forEach(e => { (porEtiqueta[e.label] ||= []).push(e); });
    const masCostosos = Object.entries(porEtiqueta)
        .map(([label, lista]) => ({ label, ...resumen(lista) }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 25);

    // localStorage: solo el PREFIJO de cada clave y su largo.
    const almacenamiento = {};
    let totalCaracteres = 0;
    for (let i = 0; i < localStorage.length; i++) {
        const clave = localStorage.key(i) || "";
        const largo = clave.length + (localStorage.getItem(clave) || "").length;
        const prefijo = clave.startsWith("proturnos_ui_cache_")
            ? clave.split("_").slice(0, 4).join("_")
            : (clave.match(/^[a-zA-Z]+/) || ["(otro)"])[0];
        almacenamiento[prefijo] = (almacenamiento[prefijo] || 0) + largo;
        totalCaracteres += largo;
    }

    const informe = {
        tomado: new Date().toISOString(),
        equipo: {
            nucleos: navigator.hardwareConcurrency || null,
            memoriaGB: navigator.deviceMemory || null,
            navegador: (navigator.userAgentData?.brands || []).map(b => `${b.brand} ${b.version}`).join(", ") || null
        },
        version: [...document.scripts].map(s => (s.src.match(/app-[A-Z0-9]+\.js/) || [])[0]).find(Boolean) || null,
        eventosRegistrados: eventos.length,
        arranque,
        navegacion: Object.fromEntries(Object.entries(navegacion).map(([vista, lista]) => [vista, resumen(lista)])),
        tareasLargas: resumen(eventos.filter(e => e.type === "longtask")),
        masCostosos,
        localStorage: {
            totalCaracteres,
            claves: localStorage.length,
            porPrefijo: Object.entries(almacenamiento).sort((a, b) => b[1] - a[1]).slice(0, 25)
        }
    };

    const texto = JSON.stringify(informe, null, 1);
    try { copy(texto); } catch { /* copy() solo existe en la consola de DevTools */ }
    console.log(texto);
    return "Resumen copiado al portapapeles (y mostrado arriba). No contiene nombres ni datos de trabajadores.";
})();
