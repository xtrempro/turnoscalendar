// Diagnostico de los envios a la app de trabajadores (SOLO LECTURA).
//
// Al arrancar, verifyLinkedWorkerDocs (js/workerAppDataSync.js) arma los
// documentos de cada enlazado, los compara con los que publico el servidor y
// repone los distintos. Cuando hay diferencias deja en el monitor el evento
// `worker-app:linked-doc-differences` con QUE campos difieren. Cada publicacion
// deja `worker-app:publish-linked-docs` (decidido) y `worker-app:linked-docs-sent`
// (enviado). Este fragmento los resume.
//
// Que puede salir: conteos, y SOLO valores de LISTAS EXPLICITAS:
//   - origenes y prefijos de claves conocidos (los mismos que js/workerAppDataSync.js);
//   - rutas de campos validadas contra la ESTRUCTURA conocida de los dos
//     documentos. Una fecha o un indice se conservan solo donde la estructura
//     los espera (`days.<fecha>`, `compatibleWorkerUids.<indice>`...).
// Cualquier otro valor -aunque parezca un nombre de campo, como "ana"- sale "*".
// Nunca se lee `unmatched` (nombres) ni ningun contenido.
//
// Uso: en TurnoPlus abierto con ?perf=1, F12 > Consola, pegar y Enter.
(() => {
    const perf = window.TurnoPlusPerf;

    if (!perf || perf.disabled || typeof perf.events !== "function") {
        return "El monitor no esta activo. Abre TurnoPlus con ?perf=1 al final de la direccion y vuelve a intentar.";
    }

    // Deben coincidir con PUBLISH_ORIGIN_NAMES, PROFILE_KEY_PREFIXES,
    // GLOBAL_RELEVANT_KEYS y PUBLISH_EXTRA_STATE_KEYS (una prueba lo comprueba).
    const ORIGENES = new Set([
        "cambio-local", "aplazado", "evento-calendario", "pedido-explicito",
        "publicacion-inmediata", "reintento", "verificacion-fallida",
        "reparacion-pendiente", "otro", "sin-origen"
    ]);
    const PREFIJOS = new Set([
        // de perfil (sin el guion bajo final)
        "data", "baseData", "blocked", "admin", "legal", "comp", "absences",
        "rotativa", "shift", "shiftAssignmentHistory", "leaveBalances",
        "hourReturns", "hheeReturnTransfers", "baseShiftRemovals", "clockMarks",
        "gradeHistory", "contractHistory", "noCoverage", "leaveHold",
        // globales
        "replacements", "swaps", "manualHolidays", "turnoColorConfig",
        "turnChangeConfig", "staffing_custom_reminders",
        "weekly_task_assignment_tasks", "weekly_task_assignment_entries",
        "weekly_task_assignment_updated", "gradeHourConfig", "profiles",
        "attendanceMarks", "attendanceMarksImportedAt", "shiftMoves",
        "monthlyCalendarBrechaTitle", "otro"
    ]);
    // Poder leer registros de c33f9e0, donde carry_ aun disparaba publicaciones.
    const PREFIJOS_HISTORICOS = new Set([...PREFIJOS, "carry"]);

    // Estructura de los documentos (js/serverLinkedDocs.js). `true` = hoja;
    // "fechas"/"indices" = mapa cuyas claves son fechas/indices.
    const DIA = {
        iso: true, keyDay: true, turno: true, programmedTurn: true, baseTurn: true,
        label: true, displayLabel: true, className: true, colorGradient: true,
        isManualExtra: true, hasLeave: true, leaveCancelType: true,
        marks: true, taskAssignments: true,
        swapMarker: { type: true, label: true, counterpart: true }
    };
    const TRABAJADOR = {
        name: true, email: true, phone: true, rut: true, role: true,
        profession: true, unit: true, active: true
    };
    const COMUN = {
        uid: true, workspaceId: true, workspaceName: true, profileName: true,
        profileRut: true, status: true, worker: TRABAJADOR, updatedAtISO: true
    };
    const ESTRUCTURA = {
        workerMessageDirectory: COMUN,
        workerSwapCandidates: {
            ...COMUN,
            rotativa: true, shiftAssigned: true,
            allowTwentyFourHourShifts: true, allowInvertedTwentyFourHourShifts: true,
            compatibleWorkerUids: { indices: true },
            blockedDayDates: { indices: true },
            scheduleStart: true, scheduleEnd: true,
            days: { fechas: DIA }
        }
    };
    const FECHA = /^\d{4}-\d{1,2}-\d{1,2}$/;
    const INDICE = /^\d{1,4}$/;

    // Recorre la ruta por la estructura. En el primer tramo desconocido corta:
    // ese tramo y todo lo que sigue salen como un solo "*".
    const limpiarRuta = ruta => {
        const tramos = String(ruta || "").split(".");
        const salida = [];
        let nodo = ESTRUCTURA;

        if (tramos.length === 1 && tramos[0] === "(raiz)") return "(raiz)";

        for (const tramo of tramos) {
            let siguiente;

            if (nodo && typeof nodo === "object") {
                if (Object.prototype.hasOwnProperty.call(nodo, tramo) && tramo !== "fechas" && tramo !== "indices") {
                    siguiente = nodo[tramo];
                } else if (nodo.fechas && FECHA.test(tramo)) {
                    siguiente = nodo.fechas;
                } else if (nodo.indices && INDICE.test(tramo)) {
                    siguiente = true;
                }
            }

            if (siguiente === undefined) {
                salida.push("*");
                break;
            }

            salida.push(tramo);
            nodo = siguiente;
        }

        return salida.join(".");
    };
    const limpiarLista = texto => [...new Set(
        String(texto || "").split(",").filter(Boolean).map(limpiarRuta)
    )].sort();
    const limpiarConteos = texto => String(texto || "")
        .split(",")
        .filter(Boolean)
        .map(par => {
            const [coleccion, cantidad] = par.split(":");
            return `${ESTRUCTURA[coleccion] ? coleccion : "*"}:${Number(cantidad) || 0}`;
        });
    const limpiarTokens = (texto, permitidos) => [...new Set(
        String(texto || "").split(",").filter(Boolean).map(t => (permitidos.has(t) ? t : "*"))
    )].sort();
    const numero = valor => (valor !== null && valor !== undefined && valor !== "" && Number.isFinite(Number(valor)) ? Number(valor) : null);
    // `at` es la fecha ISO que pone el monitor; cualquier otra cosa no sale.
    const hora = valor => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(String(valor || "")) ? valor : null);
    const booleano = valor => (typeof valor === "boolean" ? valor : null);

    // recordPerformanceEvent guarda sus campos dentro de `detail`;
    // measurePerformance, arriba. Se leen los dos.
    const eventos = perf.events().map(e => (e && e.detail && typeof e.detail === "object" ? { ...e, ...e.detail, at: e.at } : e));
    const verificaciones = eventos
        .filter(e => e.label === "worker-app:verify-linked-docs")
        .map(e => ({
            at: hora(e.at),
            pendientes: Number(e.pendingCount) || 0,
            reparados: numero(e.repairedCount),
            esperados: numero(e.expectedCount),
            comprobados: numero(e.checkedCount),
            fallidos: numero(e.failedCount),
            firmaConfirmada: booleano(e.signatureConfirmed)
        }));
    const publicaciones = eventos
        .filter(e => e.label === "worker-app:publish-linked-docs" || e.label === "worker-app:linked-docs-sent")
        .map(e => ({
            at: hora(e.at),
            paso: e.label === "worker-app:linked-docs-sent" ? "enviado" : "decidido",
            ok: booleano(e.ok),
            compatibilidadCambio: booleano(e.compatibilityChanged),
            enlazados: numero(e.linkedCount),
            pedidos: numero(e.requestedCount),
            objetivos: numero(e.targetCount),
            documentos: numero(e.documentCount),
            sinCambios: numero(e.unchangedCount),
            fallidos: numero(e.failedCount),
            origenes: limpiarTokens(e.origins, ORIGENES),
            prefijos: limpiarTokens(e.keyPrefixes, PREFIJOS_HISTORICOS)
        }));
    const diferencias = eventos
        .filter(e => e.label === "worker-app:linked-doc-differences")
        .map(e => ({
            at: hora(e.at),
            pendientes: Number(e.pendingCount) || 0,
            porColeccion: limpiarConteos(e.collectionCounts),
            campos: limpiarLista(e.differingFields),
            rutas: limpiarLista(e.differingPaths)
        }));
    const envios = eventos
        .filter(e => e.label === "worker-app:commit-worker-docs")
        .map(e => ({ at: hora(e.at), documentos: Number(e.documentCount) || 0, ms: Math.round(Number(e.duration) || 0) }));

    const informe = {
        tomado: new Date().toISOString(),
        version: [...document.scripts].map(s => (s.src.match(/app-[A-Z0-9]+\.js/) || [])[0]).find(Boolean) || null,
        verificaciones,
        diferencias,
        publicaciones,
        proyeccionesPedidas: eventos.filter(e => e.label === "worker-app:request-projection").length,
        envios: {
            veces: envios.length,
            documentos: envios.reduce((s, e) => s + e.documentos, 0),
            detalle: envios
        }
    };

    const texto = JSON.stringify(informe, null, 1);
    try { copy(texto); } catch { /* copy() solo existe en la consola de DevTools */ }
    console.log(texto);
    return "Resumen copiado al portapapeles (y mostrado arriba). Solo nombres de campos de listas conocidas: sin nombres, uid ni RUT.";
})();
