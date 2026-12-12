import {
    keyFromDate,
    keyFromISO,
    isoFromKey,
    keyToDate as parseKey
} from "./dateUtils.js";
import { fetchHolidays } from "./holidays.js";
import { isBusinessDay } from "./calculations.js";

import {
    getBlockedDays,
    saveBlockedDays,

    getAdminDays,
    saveAdminDays,

    getLegalDays,
    saveLegalDays,

    getCompDays,
    saveCompDays,

    getAbsences,
    saveAbsences,

    getShiftAssigned,
    getCurrentProfile,
    getRotativa,
    getManualLeaveBalances,
    getProfileData,
    getReplacementRequestConfig,
    getTurnChangeConfig,
    isNoCoverageDay,
    saveManualLeaveBalances,
    setNoCoverageDay,
    assertReplacementsWritable
} from "./storage.js";

import {
    addAuditLog,
    AUDIT_CATEGORY
} from "./auditLog.js";
import {
    getTurnoBase,
    getTurnoReal
} from "./turnEngine.js";
import {
    cancelSwapsForProfileKeys,
    getActiveSwapsForProfileKeys
} from "./swaps.js";
import {
    cancelReplacementById,
    cancelReplacementsForWorkerKeys,
    getActiveReplacementsCoveringKeys,
    getActiveReplacementsForWorkerKeys,
    setReplacementsAbsenceType
} from "./replacements.js";
import {
    esAusenciaInjustificada,
    getAbsenceType,
    puedeAplicarAdministrativo,
    puedeAplicarHalfAdministrativoInhabil,
    puedeAplicarAusenciaInjustificada,
    puedeAplicarCompensatorioDesde,
    puedeAplicarLegalDesde,
    puedeReemplazarAusencia,
    tieneTurnoExtraAgregado,
    esTurnoCapacitacionValido
} from "./rulesEngine.js";
import { holdLeaveApplication } from "./leaveHold.js";
import { createLeaveMemoTask } from "./memos.js";
import { showConfirm } from "./dialogs.js";
import { getClockMarks } from "./clockMarks.js";
import { suspendClockMarksForLeave } from "./leaveClockMarks.js";
import { normalizeSpecialLeaveDetail, specialLeaveLabel } from "./specialLeave.js";

/* =========================================
HELPERS
========================================= */

function formatKey(key) {
    const iso = isoFromKey(key);
    const parts = iso.split("-");

    return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

/**
 * Deja el bloque recien aplicado a la espera de cobertura, si quien lo aplica lo
 * pide (hoy solo el calendario del supervisor: la aprobacion de una solicitud del
 * propio trabajador no espera, porque el ya sabe que la pidio).
 *
 * Se anota ANTES de guardar el mapa del permiso: el aviso a la PWA se decide en
 * el mismo instante en que `admin_`/`legal_`/`comp_` cambian. Ver js/leaveHold.js.
 */
function holdLeaveIfRequested(options, profile, keys) {
    if (options?.holdUntilCovered !== true) return;

    holdLeaveApplication(profile, keys);
}

function replacementConflictLine(replacement) {
    const target = replacement.replaced
        ? `, cubriendo a ${replacement.replaced}`
        : "";
    const turn = replacement.turno || replacement.clockLabel || "turno";

    return `- ${formatKey(keyFromISO(replacement.date))}: ${turn}${target}`;
}

function swapConflictLine(swap) {
    return `- ${swap.from} -> ${swap.to}: cambio ${swap.fecha}, devoluci\u00f3n ${swap.devolucion}`;
}

function scheduleConflictMessage({
    label,
    replacements,
    swaps,
    clockMarkKeys = []
}) {
    const sections = [
        `La aplicaci\u00f3n de ${label} se cruza con asignaciones vigentes que deben anularse antes de continuar.`
    ];

    if (replacements.length) {
        sections.push(
            "",
            `Turnos extra/reemplazos (${replacements.length}):`,
            replacements.map(replacementConflictLine).join("\n")
        );
    }

    if (swaps.length) {
        sections.push(
            "",
            `Cambios de turno (${swaps.length}):`,
            swaps.map(swapConflictLine).join("\n")
        );
    }

    if (clockMarkKeys.length) {
        sections.push(
            "",
            `Ajustes de horario (${clockMarkKeys.length}):`,
            clockMarkKeys.map(key => `- ${formatKey(key)}`).join("\n"),
            "Se retirarán estos ajustes del calendario y se respaldarán completos, incluidos sus documentos. Al anular la licencia se recuperarán si no hay un horario nuevo para ese día."
        );
    }

    sections.push(
        "",
        `Si contin\u00faas, estas asignaciones se marcar\u00e1n como anuladas y luego se aplicar\u00e1 ${label}.`,
        "\u00bfDeseas continuar?"
    );

    return sections.join("\n");
}

async function confirmAndCancelScheduleConflicts(
    profile,
    keys,
    label,
    {
        cancelReplacements = false,
        confirmDialog = showConfirm,
        beforeCancellation = null
    } = {}
) {
    if (cancelReplacements) assertReplacementsWritable();
    const swaps = getActiveSwapsForProfileKeys(profile, keys);
    const replacements = cancelReplacements
        ? getActiveReplacementsForWorkerKeys(profile, keys)
        : [];
    const clockMarks = cancelReplacements ? getClockMarks(profile) : {};
    const clockMarkKeys = keys.filter(key =>
        Object.prototype.hasOwnProperty.call(clockMarks, key)
    );

    if (!swaps.length && !replacements.length && !clockMarkKeys.length) {
        return {
            canceledReplacements: [],
            canceledSwaps: []
        };
    }

    const accepted =
        typeof window === "undefined" ||
        await confirmDialog(scheduleConflictMessage({
            label,
            replacements,
            swaps,
            clockMarkKeys
        }), {
            title: "Asignaciones que ser\u00e1n anuladas",
            tone: "warning",
            confirmText: "Aplicar y anular asignaciones"
        });

    if (!accepted) return null;

    if (typeof beforeCancellation === "function") {
        await beforeCancellation();
    }

    const canceledReplacements = cancelReplacements
        ? cancelReplacementsForWorkerKeys(
            profile,
            keys,
            {
                reason: "medical_leave_applied",
                details: `${label} aplicada a ${profile}.`
            }
        )
        : [];
    const canceledSwaps = cancelSwapsForProfileKeys(profile, keys);

    if (
        canceledReplacements.length &&
        typeof window !== "undefined"
    ) {
        window.dispatchEvent(
            new CustomEvent(
                "proturnos:leaveScheduleConflictsCanceled",
                {
                    detail: {
                        profile,
                        label,
                        canceledReplacements,
                        canceledSwaps
                    }
                }
            )
        );
    }

    return {
        canceledReplacements,
        canceledSwaps
    };
}

function absenceLabel(type, absence = null) {
    // El Permiso Especial se nombra por su detalle ("Permiso Maternal").
    if (type === "special_leave") return specialLeaveLabel(absence);
    if (type === "training") return "Capacitaci\u00f3n";
    if (type === "professional_license") return "LM Profesional";
    if (type === "union_leave") return "Permiso Gremial";
    if (type === "unpaid_leave") return "Permiso sin Goce";
    if (type === "unjustified_absence") return "Ausencia Injustificada";

    return "Licencia M\u00e9dica";
}

function diasEntre(a,b){
    return Math.floor((a-b)/86400000);
}

function isSameYearKey(key, year){
    return key.startsWith(year + "-");
}

function contarHabiles(obj){

    const year = new Date().getFullYear();
    let total = 0;

    Object.keys(obj).forEach(k=>{

        if(!k.startsWith(year + "-")) return;

        const d = parseKey(k);
        const dow = d.getDay();

        if(dow !== 0 && dow !== 6){
            total++;
        }
    });

    return total;
}

/**
 * .Lleva alguno de estos dias un turno extra encima de su base?
 *
 * Un P. Administrativo, un F. Legal o un F. Compensatorio dejan el dia libre
 * COMPLETO: sobre un dia con turno extra el permiso no corresponde.
 *
 * Mirar solo el turno base no alcanzaba. En un 24 la base es Larga y la Noche
 * va como extra, asi que el permiso pasaba la validacion y dejaba la Larga
 * cubierta con el permiso y la Noche en pie, que es justo lo que no puede ser.
 */
function algunDiaTieneTurnoExtra(profile, keys) {
    const data = getProfileData(profile);

    return keys.some(key => tieneTurnoExtraAgregado(
        getTurnoBase(profile, key),
        data[key]
    ));
}

function validarRangoAusencias(fechas){

    const admin = getAdminDays();
    const legal = getLegalDays();
    const comp = getCompDays();
    const abs = getAbsences();

    for(const key of fechas){

        if(admin[key]) return false;
        if(legal[key]) return false;
        if(comp[key]) return false;
        if(
            abs[key] &&
            !esAusenciaInjustificada(abs[key])
        ) return false;
    }

    return true;
}

/**
 * Borra el "no requiere cobertura" que quedo de un permiso ANTERIOR.
 *
 * La marca vive en `noCoverage_{trabajador}` por dia, aparte del permiso que la
 * motivo, asi que sobrevivia a su anulacion: volver a poner un permiso en ese
 * mismo dia lo daba por "sin cobertura" sin preguntar, y el turno se quedaba
 * sin el "!" que pide reemplazo.
 *
 * Se limpia al APLICAR y no al anular porque no hay un solo camino para quitar
 * un permiso -la anulacion desde el calendario, la del trabajador, la que
 * arrastra un reemplazo- y olvidar uno deja el mismo agujero. Aqui es seguro:
 * un dia solo admite un permiso a la vez, asi que si esta recibiendo uno nuevo
 * es que no tenia ninguno, y una marca sobre un dia sin permiso no significa
 * nada.
 */
function clearStaleNoCoverage(profile, keys = []) {
    if (!profile) return;

    keys.forEach(key => {
        if (!key || !isNoCoverageDay(profile, key)) return;

        setNoCoverageDay(profile, key, false);
        addAuditLog(
            AUDIT_CATEGORY.CALENDAR,
            "Cobertura vuelve a pedirse",
            `${profile}: el ${key} recibio un permiso nuevo, asi que la marca `
            + "de \"no requiere cobertura\" del permiso anterior se descarto.",
            { profile, keyDay: key }
        );
    });
}

export async function aplicarAusenciaInjustificada(fecha){
    const currentProfile = getCurrentProfile();

    if (!currentProfile) return false;

    const key = keyFromDate(fecha);
    const admin = getAdminDays();
    const legal = getLegalDays();
    const comp = getCompDays();
    const absences = getAbsences();
    const blocked = getBlockedDays();
    const turno = getTurnoReal(currentProfile, key);

    if (
        !puedeAplicarAusenciaInjustificada(
            key,
            turno,
            admin,
            legal,
            comp,
            absences
        )
    ) {
        return false;
    }

    if (
        !await confirmAndCancelScheduleConflicts(
            currentProfile,
            [key],
            "Ausencia Injustificada"
        )
    ) {
        return false;
    }

    absences[key] = {
        type: "unjustified_absence"
    };
    blocked[key] = true;

    clearStaleNoCoverage(currentProfile, [key]);
    saveAbsences(absences);
    saveBlockedDays(blocked);

    addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        "Aplic\u00f3 ausencia injustificada",
        `${currentProfile}: ${formatKey(key)}.`,
        {
            profile: currentProfile,
            date: isoFromKey(key),
            keys: [key],
            type: "unjustified_absence"
        }
    );

    return true;
}

export async function aplicarCapacitacion(
    fecha,
    record = {},
    options = {}
) {
    const currentProfile = getCurrentProfile();

    if (!currentProfile) return false;

    const key = keyFromDate(fecha);
    const turno = getTurnoBase(currentProfile, key);
    const absences = getAbsences();
    const blocked = getBlockedDays();
    const admin = getAdminDays();
    const legal = getLegalDays();
    const comp = getCompDays();

    if (
        !esTurnoCapacitacionValido(
            turno,
            getReplacementRequestConfig().allowNightTrainingReplacement === true
        ) ||
        admin[key] ||
        legal[key] ||
        comp[key] ||
        absences[key]
    ) {
        return false;
    }

    const startTime = String(record.startTime || "").trim();
    const endTime = String(record.endTime || "").trim();
    const overtimeHours = record.overtimeHours || {};
    let mutationPrepared = false;
    const prepareMutation = async () => {
        if (mutationPrepared) return;

        mutationPrepared = true;

        if (typeof options.beforeMutation === "function") {
            await options.beforeMutation();
        }
    };
    const conflictCancellation =
        await confirmAndCancelScheduleConflicts(
            currentProfile,
            [key],
            "Capacitaci\u00f3n",
            {
                confirmDialog: options.confirmConflicts || showConfirm,
                beforeCancellation: prepareMutation
            }
        );

    if (!conflictCancellation) {
        return null;
    }

    await prepareMutation();

    absences[key] = {
        type: "training",
        startTime,
        endTime,
        scheduledStart: String(record.scheduledStart || "").trim(),
        scheduledEnd: String(record.scheduledEnd || "").trim(),
        overtimeHours: {
            d: Number(overtimeHours.d) || 0,
            n: Number(overtimeHours.n) || 0
        }
    };
    blocked[key] = true;

    clearStaleNoCoverage(currentProfile, [key]);
    saveAbsences(absences);
    saveBlockedDays(blocked);

    addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        "Aplic\u00f3 Capacitaci\u00f3n",
        `${currentProfile}: ${formatKey(key)} ${startTime || ""}-${endTime || ""}.`,
        {
            profile: currentProfile,
            date: isoFromKey(key),
            keys: [key],
            amount: 1,
            type: "training",
            startTime,
            endTime,
            overtimeHours: {
                d: Number(overtimeHours.d) || 0,
                n: Number(overtimeHours.n) || 0
            },
            canceledSwapIds:
                conflictCancellation.canceledSwaps.map(swap => swap.id)
        }
    );

    return true;
}

/* =========================================
ADMINISTRATIVO
========================================= */

export function totalAdministrativosUsados(
    year = new Date().getFullYear()
){

    const admin = getAdminDays();
    let total = 0;
    const selectedYear = year + "-";

    Object.entries(admin).forEach(([key, value])=>{
        if (!key.startsWith(selectedYear)) return;

        if(value === 1) total += 1;
        else total += 0.5;
    });

    return total;
}

function contarHabilesEnAno(obj, year, holidays){
    let total = 0;

    Object.keys(obj).forEach(key => {
        if (!isSameYearKey(key, year)) return;

        if (isBusinessDay(parseKey(key), holidays)) {
            total++;
        }
    });

    return total;
}

export async function aplicarAdministrativo(fecha, cantidad = 1, options = {}){

    const admin = getAdminDays();
    const legal = getLegalDays();
    const comp = getCompDays();
    const absences = getAbsences();
    const shiftAssigned =
        getShiftAssigned(getCurrentProfile(), fecha);
    const currentProfile =
        getCurrentProfile();

    const holidays =
        await fetchHolidays(fecha.getFullYear());

    let d = new Date(fecha);
    let changedAbsences = false;
    const keys = [];

    for(let i=0;i<cantidad;i++){

        const key = keyFromDate(d);

        const habil =
            isBusinessDay(d, holidays);

        const turno = getTurnoBase(
            currentProfile,
            key
        );

        if (
            !puedeAplicarAdministrativo(
                key,
                turno,
                habil,
                admin,
                legal,
                comp,
                absences,
                shiftAssigned,
                getRotativa(currentProfile)
            )
        ) {
            return false;
        }

        keys.push(key);
        d.setDate(d.getDate()+1);
    }

    if (algunDiaTieneTurnoExtra(currentProfile, keys)) return false;

    if (
        !await confirmAndCancelScheduleConflicts(
            currentProfile,
            keys,
            "P. Administrativo"
        )
    ) {
        return false;
    }

    keys.forEach(key => {
        if (esAusenciaInjustificada(absences[key])) {
            delete absences[key];
            changedAbsences = true;
        }

        admin[key] = 1;
    });

    clearStaleNoCoverage(currentProfile, keys);
    holdLeaveIfRequested(options, currentProfile, keys);
    saveAdminDays(admin);

    if (changedAbsences) {
        saveAbsences(absences);
    }

    const applicationLog = addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        "Aplic\u00f3 P. Administrativo",
        `${currentProfile}: ${cantidad} d\u00eda desde ${formatKey(keyFromDate(fecha))}.`,
        {
            profile: currentProfile,
            date: isoFromKey(keyFromDate(fecha)),
            keys,
            type: "admin",
            amount: cantidad
        }
    );

    createLeaveMemoTask({
        profile: currentProfile,
        typeLabel: "P. Administrativo",
        amount: cantidad,
        startKey: keys[0],
        endKey: keys[keys.length - 1],
        sourceType: "admin",
        keys,
        logId: applicationLog?.id || ""
    });

    return true;
}

export async function aplicarHalfAdministrativo(fecha, tipo="M"){

    const admin = getAdminDays();
    const currentProfile = getCurrentProfile();

    const holidays =
        await fetchHolidays(fecha.getFullYear());

    const key = keyFromDate(fecha);

    if (
        !isBusinessDay(fecha, holidays) &&
        !puedeAplicarHalfAdministrativoInhabil({
            allowed:
                getTurnChangeConfig().allowHalfAdminOffHoursForShiftAssigned === true,
            shiftAssigned: getShiftAssigned(currentProfile, fecha),
            turno: getTurnoReal(currentProfile, key)
        })
    ) {
        return false;
    }

    if(admin[key]) return false;

    if (
        !await confirmAndCancelScheduleConflicts(
            currentProfile,
            [key],
            tipo === "M"
                ? "1/2 ADM Ma\u00f1ana"
                : "1/2 ADM Tarde"
        )
    ) {
        return false;
    }

    admin[key] =
        tipo === "M" ? "0.5M" : "0.5T";

    clearStaleNoCoverage(currentProfile, [key]);
    saveAdminDays(admin);

    const applicationLog = addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        tipo === "M"
            ? "Aplic\u00f3 1/2 ADM Ma\u00f1ana"
            : "Aplic\u00f3 1/2 ADM Tarde",
        `${getCurrentProfile()}: ${formatKey(key)}.`,
        {
            profile: getCurrentProfile(),
            date: isoFromKey(key),
            keys: [key],
            type: tipo === "M"
                ? "half_admin_morning"
                : "half_admin_afternoon",
            amount: 0.5
        }
    );

    createLeaveMemoTask({
        profile: getCurrentProfile(),
        typeLabel: tipo === "M"
            ? "1/2 ADM Ma\u00f1ana"
            : "1/2 ADM Tarde",
        amount: 0.5,
        startKey: key,
        endKey: key,
        sourceType: tipo === "M"
            ? "half_admin_morning"
            : "half_admin_afternoon",
        keys: [key],
        logId: applicationLog?.id || ""
    });

    return true;
}

/* =========================================
FERIADO LEGAL
========================================= */

export async function existeBloque10Legal(year = new Date().getFullYear()){
    const legal = getLegalDays();
    const holidays = await fetchHolidays(year);

    let max = 0;
    let actual = 0;
    const cursor = new Date(year, 0, 1);

    while (cursor.getFullYear() === year) {
        const key = keyFromDate(cursor);
        const isHab = isBusinessDay(cursor, holidays);

        if (isHab && legal[key]) {
            actual++;
            if (actual > max) max = actual;
        } else if (isHab) {
            actual = 0;
        }

        cursor.setDate(cursor.getDate() + 1);
    }

    return max >= 10;
}

export async function validarCantidadLegalAnual(cantidad, year = new Date().getFullYear()){
    const legal = getLegalDays();
    const holidays = await fetchHolidays(year);
    const saldoCalculado = Math.max(
        0,
        15 - contarHabilesEnAno(legal, year, holidays)
    );
    const saldoManual = Number(
        getManualLeaveBalances(year).legal
    );
    const saldo = Number.isFinite(saldoManual)
        ? Math.max(0, saldoManual)
        : saldoCalculado;

    if (
        !cantidad ||
        cantidad <= 0 ||
        !Number.isInteger(Number(cantidad))
    ) {
        return {
            ok: false,
            saldo,
            message: "Ingresa una cantidad valida de feriado legal."
        };
    }

    if (cantidad > saldo) {
        return {
            ok: false,
            saldo,
            message: "La cantidad supera el saldo disponible."
        };
    }

    const yaTieneBloque10 = await existeBloque10Legal(year);
    const solicitudCumpleBloque10 = cantidad >= 10;
    const dejaReserva10 = saldo - cantidad >= 10;

    if (
        !yaTieneBloque10 &&
        !solicitudCumpleBloque10 &&
        !dejaReserva10
    ) {
        return {
            ok: false,
            saldo,
            message: "El trabajador a\u00fan debe reservar saldo para solicitar 10 F. Legales continuos. Reduce la cantidad o solicita ahora un bloque de al menos 10 d\u00edas h\u00e1biles."
        };
    }

    return {
        ok: true,
        saldo,
        message: ""
    };
}

export async function aplicarLegal(fecha, cantidad, options = {}){

    const legal = getLegalDays();
    const blocked = getBlockedDays();
    const admin = getAdminDays();
    const comp = getCompDays();
    const absences = getAbsences();

    const year = fecha.getFullYear();

    const holidays =
        await fetchHolidays(year);

    const startKey = keyFromDate(fecha);
    const cantidadValida =
        await validarCantidadLegalAnual(cantidad, year);

    if (!cantidadValida.ok) return false;

    if (
        !puedeAplicarLegalDesde(
            startKey,
            cantidad,
            holidays,
            admin,
            legal,
            comp,
            absences
        )
    ) {
        return false;
    }

    let usados = 0;
    let d = new Date(fecha);

    const nuevos = [];

    while(usados < cantidad){

        const key = keyFromDate(d);

        nuevos.push(key);

        if(isBusinessDay(d, holidays)){
            usados++;
        }

        d.setDate(d.getDate()+1);
    }

    if(!validarRangoAusencias(nuevos)) return false;

    if (algunDiaTieneTurnoExtra(getCurrentProfile(), nuevos)) return false;

    if (
        !await confirmAndCancelScheduleConflicts(
            getCurrentProfile(),
            nuevos,
            "F. Legal"
        )
    ) {
        return false;
    }

    let changedAbsences = false;

    nuevos.forEach(k=>{
        if (esAusenciaInjustificada(absences[k])) {
            delete absences[k];
            changedAbsences = true;
        }

        legal[k] = true;
        blocked[k] = true;
    });

    clearStaleNoCoverage(getCurrentProfile(), nuevos);
    holdLeaveIfRequested(options, getCurrentProfile(), nuevos);
    saveLegalDays(legal);
    saveBlockedDays(blocked);

    if (changedAbsences) {
        saveAbsences(absences);
    }

    const applicationLog = addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        "Aplic\u00f3 F. Legal",
        `${getCurrentProfile()}: ${cantidad} d\u00eda(s) h\u00e1biles desde ${formatKey(startKey)}.`,
        {
            profile: getCurrentProfile(),
            date: isoFromKey(startKey),
            keys: nuevos,
            type: "legal",
            amount: cantidad
        }
    );

    createLeaveMemoTask({
        profile: getCurrentProfile(),
        typeLabel: "F. Legal",
        amount: cantidad,
        startKey,
        endKey: nuevos[nuevos.length - 1],
        sourceType: "legal",
        keys: nuevos,
        logId: applicationLog?.id || ""
    });

    return true;
}

/* =========================================
COMPENSATORIO
========================================= */

const COMPENSATORY_BLOCK_OPTIONS = new Set([10, 20]);

function ultimoLegalHasta(fechaLimite){

    const legal = getLegalDays();

    let ult = null;

    Object.keys(legal).forEach(k=>{

        const d = parseKey(k);

        if (fechaLimite && d > fechaLimite) {
            return;
        }

        if(!ult || d > ult){
            ult = d;
        }
    });

    return ult;
}

export async function aplicarComp(fecha, cantidad = 10, options = {}){
    const total = Number(cantidad);

    if (
        !total ||
        total <= 0 ||
        !Number.isInteger(total) ||
        !COMPENSATORY_BLOCK_OPTIONS.has(total)
    ) {
        return false;
    }

    const ult = ultimoLegalHasta(fecha);

    if(ult){

        const dias = diasEntre(fecha, ult);

        if(dias < 90) return false;
    }

    const comp = getCompDays();
    const blocked = getBlockedDays();
    const admin = getAdminDays();
    const legal = getLegalDays();
    const absences = getAbsences();

    const holidays =
        await fetchHolidays(fecha.getFullYear());
    const startKey = keyFromDate(fecha);
    const saldoCalculado = Math.max(
        0,
        10 - contarHabilesEnAno(
            comp,
            fecha.getFullYear(),
            holidays
        )
    );
    const saldoManual = Number(
        getManualLeaveBalances(fecha.getFullYear()).comp
    );
    const saldo = Number.isFinite(saldoManual)
        ? Math.max(0, saldoManual)
        : saldoCalculado;

    if (total > saldo) {
        return false;
    }

    if (
        !puedeAplicarCompensatorioDesde(
            startKey,
            total,
            holidays,
            admin,
            legal,
            comp,
            absences
        )
    ) {
        return false;
    }

    let usados = 0;
    let d = new Date(fecha);
    let changedAbsences = false;

    const nuevos = [];

    while(usados < total){

        const key = keyFromDate(d);

        nuevos.push(key);

        if(isBusinessDay(d, holidays)){
            usados++;
        }

        d.setDate(d.getDate()+1);
    }

    if (algunDiaTieneTurnoExtra(getCurrentProfile(), nuevos)) return false;

    if (
        !await confirmAndCancelScheduleConflicts(
            getCurrentProfile(),
            nuevos,
            "F. Compensatorio"
        )
    ) {
        return false;
    }

    nuevos.forEach(k=>{
        if (esAusenciaInjustificada(absences[k])) {
            delete absences[k];
            changedAbsences = true;
        }

        comp[k] = true;
        blocked[k] = true;
    });

    clearStaleNoCoverage(getCurrentProfile(), nuevos);
    holdLeaveIfRequested(options, getCurrentProfile(), nuevos);
    saveCompDays(comp);
    saveBlockedDays(blocked);

    if (changedAbsences) {
        saveAbsences(absences);
    }

    const applicationLog = addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        "Aplic\u00f3 F. Compensatorio",
        `${getCurrentProfile()}: bloque de ${total} d\u00eda(s) h\u00e1biles desde ${formatKey(startKey)}.`,
        {
            profile: getCurrentProfile(),
            date: isoFromKey(startKey),
            keys: nuevos,
            type: "comp",
            amount: total
        }
    );

    createLeaveMemoTask({
        profile: getCurrentProfile(),
        typeLabel: "F. Compensatorio",
        amount: total,
        startKey,
        endKey: nuevos[nuevos.length - 1],
        sourceType: "comp",
        keys: nuevos,
        logId: applicationLog?.id || ""
    });

    return true;
}

/* =========================================
LICENCIA
========================================= */

function previousKey(key) {
    const date = parseKey(key);

    date.setDate(date.getDate() - 1);

    return keyFromDate(date);
}

function nextKey(key) {
    const date = parseKey(key);

    date.setDate(date.getDate() + 1);

    return keyFromDate(date);
}

function isBeforeKey(a, b) {
    return parseKey(a) < parseKey(b);
}

function blockStartKey(map, key) {
    if (!map[key]) return "";

    let cursor = key;

    while (map[previousKey(cursor)]) {
        cursor = previousKey(cursor);
    }

    return cursor;
}

function blockKeys(map, key) {
    const start = blockStartKey(map, key);
    const keys = [];

    if (!start) return keys;

    let cursor = start;

    while (map[cursor]) {
        keys.push(cursor);
        cursor = nextKey(cursor);
    }

    return keys;
}

const OVERWRITE_LABELS = {
    legal: "Feriado legal",
    comp: "Feriado compensatorio",
    admin: "P. administrativo",
    halfAdmin: "1/2 administrativo"
};

/**
 * Que permisos pisa una licencia que cubre `keys` (dias corridos desde
 * `startKey`). Antes solo se anulaban los bloques que partian DESPUES del
 * inicio de la licencia: uno que partia el mismo dia o antes quedaba encimado
 * con ella (feriado y licencia a la vez, y su cobertura como si nada).
 *
 * - Feriado legal / compensatorio que parte dentro de la licencia: el bloque
 *   entero (sus dias posteriores tambien, como antes).
 * - El que partio antes: solo los dias que se cruzan con la licencia.
 * - Administrativo o medio: el de cada dia de la licencia.
 * - Otra ausencia que la licencia puede reemplazar (injustificada, otra
 *   licencia): se informa.
 *
 * @returns {{ legalKeys: Set, compKeys: Set, adminKeys: Set,
 *   entries: Array<{label: string, keys: string[]}> }}
 */
export function planLeaveOverwrite(keys, startKey, { legal = {}, comp = {}, admin = {}, abs = {}, type = "", detail = "" } = {}) {
    const licenseKeys = new Set(keys);
    const entries = [];
    const collect = (map, label) => {
        const removed = new Set();
        const seenBlocks = new Set();

        keys.forEach(key => {
            if (!map[key]) return;

            const start = blockStartKey(map, key);
            const block = blockKeys(map, key);

            if (seenBlocks.has(start)) return;
            seenBlocks.add(start);

            const taken = isBeforeKey(start, startKey)
                ? block.filter(blockKey => licenseKeys.has(blockKey))
                : block;

            taken.forEach(blockKey => removed.add(blockKey));
            entries.push({ label, keys: taken });
        });

        return removed;
    };
    const legalKeys = collect(legal, OVERWRITE_LABELS.legal);
    const compKeys = collect(comp, OVERWRITE_LABELS.comp);
    const adminKeys = new Set(keys.filter(key => admin[key]));

    adminKeys.forEach(key => entries.push({
        label: admin[key] === 1 ? OVERWRITE_LABELS.admin : OVERWRITE_LABELS.halfAdmin,
        keys: [key]
    }));

    // Otra ausencia distinta que la licencia reemplaza (dias seguidos juntos).
    let run = null;

    keys.forEach(key => {
        const current = abs[key] ? getAbsenceType(abs[key]) : "";
        // Un Permiso Especial con OTRO nombre tambien se reemplaza (y se avisa).
        const otherSpecialLeave = current === "special_leave" &&
            type === "special_leave" &&
            specialLeaveLabel(abs[key]) !== normalizeSpecialLeaveDetail(detail);
        const replaced = current && (current !== type || otherSpecialLeave)
            ? (esAusenciaInjustificada(abs[key]) ? "Ausencia injustificada" : absenceLabel(current, abs[key]))
            : "";

        if (replaced && run?.label === replaced) {
            run.keys.push(key);
            return;
        }

        run = replaced ? { label: replaced, keys: [key] } : null;
        if (run) entries.push(run);
    });

    return { legalKeys, compKeys, adminKeys, entries };
}

function formatKeyRange(keys = []) {
    const sorted = [...keys].sort((a, b) => parseKey(a) - parseKey(b));

    if (!sorted.length) return "";
    if (sorted.length === 1) return formatKey(sorted[0]);

    return `${formatKey(sorted[0])} al ${formatKey(sorted.at(-1))}`;
}

function addManualBalance(
    field,
    amount,
    year,
    createWhenMissing = false
) {
    if (!amount || amount <= 0) return;

    const manual = getManualLeaveBalances(year);
    const current = Number(manual[field]);

    if (!Number.isFinite(current) && !createWhenMissing) {
        return;
    }

    saveManualLeaveBalances(year, {
        [field]: (Number.isFinite(current) ? current : 0) + amount
    });
}

async function countBusinessReturned(keys) {
    const holidaysByYear = {};
    let total = 0;

    for (const key of keys) {
        const date = parseKey(key);
        const year = date.getFullYear();

        if (!holidaysByYear[year]) {
            holidaysByYear[year] = await fetchHolidays(year);
        }

        if (isBusinessDay(date, holidaysByYear[year])) {
            total++;
        }
    }

    return total;
}

async function returnLegalBalance(keysByYear) {
    for (const [year, keys] of Object.entries(keysByYear)) {
        const amount = await countBusinessReturned(keys);
        addManualBalance("legal", amount, Number(year));
    }
}

async function returnCompBalance(keysByYear) {
    for (const [year, keys] of Object.entries(keysByYear)) {
        const amount = await countBusinessReturned(keys);
        addManualBalance("comp", amount, Number(year), true);
    }
}

function returnAdminBalance(amountByYear) {
    Object.entries(amountByYear).forEach(([year, amount]) => {
        addManualBalance("admin", amount, Number(year));
    });
}

function pushKeyByYear(target, key) {
    const year = key.split("-")[0];

    if (!target[year]) target[year] = [];

    target[year].push(key);
}

export async function aplicarLicencia(
    fecha,
    cantidad,
    type = "license",
    options = {}
){
    const total = Number(cantidad);

    if (!total || total <= 0 || !Number.isInteger(total)) {
        return false;
    }

    // Permiso Especial: sin nombre no se aplica (es lo que lo identifica en los
    // reportes). Se guarda en cada dia del bloque.
    const isSpecialLeave = type === "special_leave";
    const specialDetail = isSpecialLeave
        ? normalizeSpecialLeaveDetail(options.detail)
        : "";

    if (isSpecialLeave && !specialDetail) {
        return false;
    }

    // Los que se aplican como licencia medica: retiran marcajes, anulan las
    // coberturas que el ausente hacia y piden su documento.
    const licenseLike =
        type === "license" ||
        type === "professional_license" ||
        isSpecialLeave;

    // Antes de cualquier dialogo o mutacion: la licencia retira horarios y
    // marcajes antes de anular reemplazos; si la copia local de reemplazos no
    // se puede guardar, que no se toque nada (auditoria fase 0, P2-2).
    assertReplacementsWritable();

    const abs = getAbsences();
    const blocked = getBlockedDays();
    const admin = getAdminDays();
    const legal = getLegalDays();
    const comp = getCompDays();

    const startKey = keyFromDate(fecha);
    const keys = [];

    let d = new Date(fecha);

    for(let i=0;i<total;i++){

        const key = keyFromDate(d);

        if (!puedeReemplazarAusencia(abs[key], type)) {
            return false;
        }

        keys.push(key);

        d.setDate(d.getDate()+1);
    }

    const profile = getCurrentProfile();
    const label = isSpecialLeave
        ? specialDetail
        : absenceLabel(type);
    // Lo que la licencia pisa, calculado ANTES de tocar nada: sobre los mapas
    // originales (al borrar un bloque, el siguiente dia pareceria empezar uno
    // nuevo) y para poder avisarlo.
    const overwrite = planLeaveOverwrite(keys, startKey, {
        legal,
        comp,
        admin,
        abs,
        type,
        detail: specialDetail
    });
    const interactive = typeof window !== "undefined";

    if (overwrite.entries.length && interactive) {
        const count = overwrite.entries.length;
        const accepted = await (options.confirmConflicts || showConfirm)(
            `Se ${count === 1 ? "quitará 1 permiso" : `quitarán ${count} permisos`} de ${profile} para reemplazarlos por ${label}:\n\n` +
            overwrite.entries.map(entry => `• ${entry.label}: ${formatKeyRange(entry.keys)}`).join("\n") +
            `\n\nLos días de feriado y administrativos que se quiten vuelven a su saldo.`,
            {
                title: "Permisos que serán reemplazados",
                tone: "warning",
                confirmText: `Aplicar ${label}`
            }
        );

        if (!accepted) return null;
    }

    // Turnos suyos que alguien ya estaba cubriendo (p. ej. por el feriado que
    // la licencia pisa): mantener esas coberturas o quitarlas todas.
    const coveredShifts = getActiveReplacementsCoveringKeys(profile, keys);
    let coverageAction = "keep";

    if (coveredShifts.length && interactive) {
        const decision = await (options.confirmCoverage || showConfirm)(
            `${coveredShifts.length === 1 ? "Hay 1 turno" : `Hay ${coveredShifts.length} turnos`} de ${profile} ya ${coveredShifts.length === 1 ? "cubierto" : "cubiertos"} en esas fechas:\n\n` +
            coveredShifts
                .slice()
                .sort((a, b) => String(a.date).localeCompare(String(b.date)))
                .map(record => `• ${formatKey(keyFromISO(record.date))}: ${record.worker}`)
                .join("\n") +
            `\n\n¿Mantener esas coberturas con los mismos trabajadores (ahora por ${label}) o quitar todos los reemplazos programados?`,
            {
                title: "Turnos ya cubiertos",
                tone: "warning",
                confirmText: "Mantener cobertura",
                cancelText: "Volver",
                extraActions: [
                    { text: "Quitar todos los reemplazos", value: "remove", tone: "danger" }
                ]
            }
        );
        const action = decision?.action || "";

        if (action !== "confirm" && action !== "remove") return null;

        coverageAction = action === "remove" ? "remove" : "keep";
    }

    const applicationLogId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    let clearedClockMarkKeys = [];
    let mutationPrepared = false;
    const prepareMutation = async () => {
        if (mutationPrepared) return;

        mutationPrepared = true;

        if (typeof options.beforeMutation === "function") {
            await options.beforeMutation();
        }
        // Respaldar antes de anular reemplazos: algunos tambien retiran sus
        // marcajes de capacitacion. Se conserva el contenido original completo.
        if (licenseLike) {
            clearedClockMarkKeys = suspendClockMarksForLeave(profile, keys, applicationLogId);
        }
    };
    const conflictCancellation =
        await confirmAndCancelScheduleConflicts(
            profile,
            keys,
            label,
            {
                cancelReplacements: licenseLike,
                confirmDialog: options.confirmConflicts || showConfirm,
                beforeCancellation: prepareMutation
            }
        );

    if (!conflictCancellation) {
        return null;
    }

    await prepareMutation();

    const returnedLegal = {};
    const returnedComp = {};
    const returnedAdmin = {};
    const licenseKeys = new Set(keys);

    // Se quita lo que el plan dijo (y el supervisor acepto): los bloques que
    // parten dentro de la licencia enteros, y de los que partieron antes solo
    // los dias que se cruzan con ella.
    overwrite.legalKeys.forEach(key => {
        delete legal[key];
        pushKeyByYear(returnedLegal, key);
        if (!licenseKeys.has(key)) delete blocked[key];
    });
    overwrite.compKeys.forEach(key => {
        delete comp[key];
        pushKeyByYear(returnedComp, key);
        if (!licenseKeys.has(key)) delete blocked[key];
    });
    overwrite.adminKeys.forEach(key => {
        const year = Number(key.split("-")[0]);
        const amount = admin[key] === 1 ? 1 : 0.5;

        delete admin[key];
        returnedAdmin[year] = (returnedAdmin[year] || 0) + amount;
    });

    keys.forEach(key => {
        abs[key] = {
            type,
            previousType: getAbsenceType(abs[key]) || "",
            ...(isSpecialLeave ? { detail: specialDetail } : {})
        };
        blocked[key] = true;
    });

    // Las coberturas de sus turnos: siguen (ahora por la licencia) o se quitan.
    if (coveredShifts.length) {
        if (coverageAction === "remove") {
            coveredShifts.forEach(record => cancelReplacementById(record.id, {
                reason: "leave_replaced",
                details: `${label} aplicada a ${profile}: el supervisor quito los reemplazos programados.`,
                canceledBy: "Calendario"
            }));
        } else {
            setReplacementsAbsenceType(coveredShifts.map(record => record.id), label);
        }
    }

    await returnLegalBalance(returnedLegal);
    await returnCompBalance(returnedComp);
    returnAdminBalance(returnedAdmin);

    clearStaleNoCoverage(getCurrentProfile(), keys);
    saveAdminDays(admin);
    saveLegalDays(legal);
    saveCompDays(comp);
    saveAbsences(abs);
    saveBlockedDays(blocked);

    const applicationLog = addAuditLog(
        AUDIT_CATEGORY.LEAVE_ABSENCE,
        isSpecialLeave
            ? `Aplic\u00f3 Permiso Especial (${specialDetail})`
            : `Aplic\u00f3 ${label}`,
        `${profile}: ${total} d\u00eda(s) corridos desde ${formatKey(startKey)}.`,
        {
            profile,
            date: isoFromKey(startKey),
            keys,
            amount: total,
            type,
            ...(isSpecialLeave ? { detail: specialDetail } : {}),
            clearedClockMarkKeys,
            auditEntryId: applicationLogId,
            clockMarkBackupId: applicationLogId,
            canceledReplacementIds:
                conflictCancellation.canceledReplacements.map(
                    replacement => replacement.id
                ),
            canceledSwapIds:
                conflictCancellation.canceledSwaps.map(swap => swap.id)
        }
    );

    if (type === "unpaid_leave") {
        createLeaveMemoTask({
            profile: getCurrentProfile(),
            typeLabel: "Permiso sin goce",
            amount: total,
            startKey,
            endKey: keys[keys.length - 1],
            sourceType: "unpaid_leave",
            keys,
            logId: applicationLog?.id || ""
        });
    }

    // La licencia medica tambien pide su documento: aparece en Memorandum para
    // escanearla y adjuntarla. Su archivo es el mismo respaldo que se abre desde
    // la casilla (leaveAttachments, por el registro del LOG), no una copia.
    if (licenseLike && applicationLog?.id) {
        createLeaveMemoTask({
            profile,
            typeLabel: label,
            amount: total,
            startKey,
            endKey: keys[keys.length - 1],
            sourceType: type,
            keys,
            logId: applicationLog.id
        });
    }

    return true;
}
