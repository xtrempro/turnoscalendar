import { keyFromDate } from "./dateUtils.js";
import { escapeHTML } from "./htmlUtils.js";
import { auditLogWriterMeta } from "./auditLogVersion.js";
import { getJSON, getRaw, setJSON } from "./persistence.js";
import {
    asRecordList,
    getAdminDisplayName,
    getCurrentProfile,
    getProfiles,
    getReplacementRequests,
    getReplacements,
    saveReplacementRequests,
    saveReplacements,
    assertReplacementsWritable
} from "./storage.js";
import {
    clearLeaveCancellation,
    markLeaveCancellation
} from "./leaveCancellationBarrier.js";
import { cancelReplacementContractsForLeave } from "./contracts.js";
import { fetchHolidays } from "./holidays.js";
import { isBusinessDay } from "./calculations.js";
import { getCurrentFirebaseUser } from "./firebaseClient.js";
import { showConfirm } from "./dialogs.js";
import { restoreClockMarksForLeave } from "./leaveClockMarks.js";
import { auditLogDisplayMonth } from "./auditLogShardStore.js";
import {
    auditLogShardReadEnabled,
    getAuditLogShardEntryCacheVersion,
    getCachedAuditLogShardEntries,
    getCachedAuditLogShardEntry,
    getCachedAuditLogShardMonth,
    readFirebaseAuditLogShardEntry,
    readFirebaseAuditLogShardMonth,
    stopFirebaseAuditLogShardMonthWatch,
    watchFirebaseAuditLogShardMonth
} from "./firebaseAuditLogShardReader.js";
import { normalizeSpecialLeaveDetail, specialLeaveDetail } from "./specialLeave.js";

const KEY = "auditLog";
const MAX_LOGS = 1500;
// Tope de TAMAÑO, ademas del de cantidad.
//
// La bitacora viaja a Firestore como un solo valor y las reglas lo limitan a
// 900.000 caracteres. Con el tope por cantidad solamente, una unidad activa la
// llevaba al limite: al llegar ahi, CUALQUIER guardado que sumara una entrada
// era rechazado con "Missing or insufficient permissions", y como la bitacora
// viaja en la misma tanda que el resto del cambio, arrastraba consigo lo demas
// -el cambio se guardaba en el equipo pero no llegaba nunca a los otros-.
//
// Se deja margen sobre el tope de la regla: entre una poda y la siguiente
// pueden entrar varias entradas, y una sola puede ser larga.
const MAX_LOG_CHARS = 450000;

/**
 * Deja la bitacora dentro de los dos topes, botando siempre lo mas viejo.
 */
function trimLogs(logs) {
    const trimmed = (Array.isArray(logs) ? logs : []).slice(-MAX_LOGS);

    while (
        trimmed.length > 1 &&
        JSON.stringify(trimmed).length > MAX_LOG_CHARS
    ) {
        // De a poco al final y a saltos cuando sobra mucho: serializar la lista
        // entera en cada vuelta seria caro con miles de entradas.
        const sobra = JSON.stringify(trimmed).length - MAX_LOG_CHARS;
        const promedio = Math.max(
            1,
            Math.round(JSON.stringify(trimmed).length / trimmed.length)
        );
        const botar = Math.min(
            trimmed.length - 1,
            Math.max(1, Math.ceil(sobra / promedio))
        );

        trimmed.splice(0, botar);
    }

    return trimmed;
}
let selectedMonth = "";
const selectedCategories = new Set();
let expandedLogId = "";
let leaveApplicationLogCacheRaw = null;
let leaveApplicationLogCache = [];
let requestedShardMonth = "";
let shardMonthError = "";

export const AUDIT_CATEGORY = {
    TURN_CHANGES: "turn_changes",
    OVERTIME: "overtime",
    LEAVE_ABSENCE: "leave_absence",
    CALENDAR: "calendar",
    COLLABORATOR_CREATED: "collaborator_created",
    COLLABORATOR_UPDATED: "collaborator_updated",
    PROFILE_STATUS: "profile_status",
    STAFFING: "staffing",
    SYSTEM_SETTINGS: "system_settings",
    WORKER_REQUESTS: "worker_requests",
    TASKS: "tasks"
};

const CATEGORY_DEFS = [
    {
        key: AUDIT_CATEGORY.TURN_CHANGES,
        title: "Cambios de Turno",
        tone: "orange"
    },
    {
        key: AUDIT_CATEGORY.OVERTIME,
        title: "Horas Extras",
        tone: "green"
    },
    {
        key: AUDIT_CATEGORY.LEAVE_ABSENCE,
        title: "Aplicacion de Vacaciones/Ausencias",
        tone: "cyan"
    },
    {
        key: AUDIT_CATEGORY.CALENDAR,
        title: "Modificaciones del Calendario",
        tone: "blue"
    },
    {
        key: AUDIT_CATEGORY.COLLABORATOR_CREATED,
        title: "Creacion de Nuevos Colaboradores",
        tone: "violet"
    },
    {
        key: AUDIT_CATEGORY.COLLABORATOR_UPDATED,
        title: "Modificacion de Datos de los Colaboradores",
        tone: "yellow"
    },
    {
        key: AUDIT_CATEGORY.PROFILE_STATUS,
        title: "Inactivacion y Reactivacion de Perfiles",
        tone: "red"
    },
    {
        key: AUDIT_CATEGORY.STAFFING,
        title: "Modificacion de Dotacion Requerida",
        tone: "muted"
    },
    {
        key: AUDIT_CATEGORY.SYSTEM_SETTINGS,
        title: "Ajustes del Sistema",
        tone: "blue"
    },
    {
        key: AUDIT_CATEGORY.WORKER_REQUESTS,
        title: "Solicitudes de Trabajadores",
        tone: "green"
    },
    // Hasta el 2026-09-10 la asignacion de tareas no dejaba rastro: dos
    // supervisores editaban la misma semana y no habia forma de saber quien
    // habia cambiado que sin ir a la nube con Point-in-Time Recovery.
    {
        key: AUDIT_CATEGORY.TASKS,
        title: "Asignacion de Tareas",
        tone: "violet"
    }
];

function categoryDef(category) {
    return CATEGORY_DEFS.find(item => item.key === category) ||
        CATEGORY_DEFS[0];
}

function normalizeLogs(logs) {
    return Array.isArray(logs)
        ? logs.filter(log => log && log.createdAt)
        : [];
}

function formatTimestamp(value) {
    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "Sin fecha";

    return [
        [
            String(date.getDate()).padStart(2, "0"),
            String(date.getMonth() + 1).padStart(2, "0"),
            date.getFullYear()
        ].join("-"),
        [
            String(date.getHours()).padStart(2, "0"),
            String(date.getMinutes()).padStart(2, "0"),
            String(date.getSeconds()).padStart(2, "0")
        ].join(":")
    ].join(" ");
}

function monthValue(date = new Date()) {
    return auditLogDisplayMonth(date.toISOString());
}

function logMonthValue(log) {
    return auditLogDisplayMonth(log?.createdAt);
}

function isoToDateKey(value) {
    const match = String(value || "")
        .match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);

    if (!match) return "";

    return `${Number(match[1])}-${Number(match[2]) - 1}-${Number(match[3])}`;
}

function keyToDate(keyDay) {
    const [year, month, day] = String(keyDay || "")
        .split("-")
        .map(Number);

    if (
        !Number.isFinite(year) ||
        !Number.isFinite(month) ||
        !Number.isFinite(day)
    ) {
        return null;
    }

    return new Date(year, month, day);
}

function keyToISO(keyDay) {
    const date = keyToDate(keyDay);

    if (!date) return "";

    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

function formatISODate(value) {
    const match = String(value || "")
        .match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);

    if (!match) return value || "";

    return [
        String(Number(match[3])).padStart(2, "0"),
        String(Number(match[2])).padStart(2, "0"),
        match[1]
    ].join("-");
}

function formatDatesInText(value) {
    return String(value || "").replace(
        /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g,
        (_match, year, month, day) =>
            `${String(Number(day)).padStart(2, "0")}-${String(Number(month)).padStart(2, "0")}-${year}`
    );
}

function addDaysKey(keyDay, offset = 1) {
    const date = keyToDate(keyDay);

    if (!date) return "";

    date.setDate(date.getDate() + offset);
    return keyFromDate(date);
}

function profileMapKey(prefix, profile) {
    return `${prefix}_${profile}`;
}

function getProfileMap(prefix, profile) {
    return getJSON(profileMapKey(prefix, profile), {});
}

function saveProfileMap(prefix, profile, map) {
    setJSON(profileMapKey(prefix, profile), map);
}

function getCurrentActorLabel() {
    const user = getCurrentFirebaseUser();

    // El nombre visible que el supervisor puso en AJUSTES > USUARIOS manda
    // sobre el de la cuenta de Google, igual que en la lista de usuarios: el de
    // Google suele ser el del servicio y no el de la persona ("Tecnologo
    // Supervisor"), y con el la bitacora no dice quien hizo cada cosa.
    return getAdminDisplayName(user?.email) ||
        user?.displayName ||
        user?.email ||
        document.getElementById("authUserName")?.textContent?.trim() ||
        getCurrentProfile() ||
        "Usuario";
}

export function getCurrentActor() {
    const user = getCurrentFirebaseUser();
    const name = getCurrentActorLabel();

    return {
        name,
        email: user?.email || "",
        uid: user?.uid || ""
    };
}

// Correo de la cuenta que hizo la accion. Es lo unico que identifica sin
// ambiguedad: el nombre puede repetirse entre dos cuentas, o ser el generico de
// un servicio compartido.
function logActorEmail(log) {
    return String(
        log?.actor?.email ||
        log?.meta?.actorEmail ||
        ""
    ).trim();
}

// El nombre guardado en el registro es el que tenia la cuenta CUANDO se hizo la
// accion. Si ese correo tiene hoy un nombre visible en AJUSTES > USUARIOS, ese
// gana: asi los registros viejos -escritos con el alias de Google- tambien
// pasan a decir quien fue, porque se resuelve al mostrar y no al guardar.
function logActorName(log) {
    const email = logActorEmail(log);

    return String(
        getAdminDisplayName(email) ||
        log?.actor?.name ||
        log?.actorName ||
        log?.createdBy ||
        log?.meta?.actorName ||
        email ||
        ""
    ).trim();
}

function actorParts(info) {
    const name = String(info?.actorName || "").trim();
    const email = String(info?.actorEmail || "").trim();

    return {
        name: name || email || "No registrado",
        email: name && email.toLowerCase() !== name.toLowerCase() ? email : ""
    };
}

/**
 * Usuario que hizo la accion, para los tooltips (texto plano).
 */
export function actorLabelText(info) {
    const { name, email } = actorParts(info);

    return email ? `${name} (${email})` : name;
}

/**
 * Usuario que hizo la accion, para la fila "Por" de los modales de detalle. El
 * correo va en una segunda linea y no dentro del nombre: las filas capitalizan
 * su valor, y un correo capitalizado se lee como si estuviera mal escrito.
 */
export function actorLabelHTML(info) {
    const { name, email } = actorParts(info);

    return `${escapeHTML(name)}${email
        ? `<small class="detail-actor-email">${escapeHTML(email)}</small>`
        : ""}`;
}

function getProfileByName(profileName) {
    return getProfiles().find(profile =>
        profile.name === profileName
    ) || null;
}

function hasWorkerApp(profile = {}) {
    return Boolean(
        profile.appUid ||
        profile.mobileAppUid ||
        profile.workerAppUid
    );
}

function queueWorkerNotification(profileName, message, meta = {}) {
    if (!profileName || !message) return;

    const profile = getProfileByName(profileName);
    const notifications = getJSON("workerNotifications", []);
    const channel = hasWorkerApp(profile)
        ? "app"
        : "whatsapp";

    notifications.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
        profile: profileName,
        profileId: profile?.id || "",
        channel,
        phone: profile?.phone || "",
        message,
        status: channel === "app" ? "app_pending" : "whatsapp_pending",
        createdAt: new Date().toISOString(),
        meta: {
            ...meta
        }
    });

    setJSON(
        "workerNotifications",
        notifications.slice(-1000)
    );
}

function getLeaveUndoType(log) {
    const metaType = String(log?.meta?.type || "").trim();
    const action = String(log?.action || "").toLowerCase();

    if (metaType) return metaType;
    if (
        action.includes("1/2 adm") &&
        (action.includes("manana") || action.includes("mañana"))
    ) {
        return "half_admin_morning";
    }
    if (action.includes("1/2 adm") && action.includes("tarde")) {
        return "half_admin_afternoon";
    }
    if (action.includes("p. administrativo")) return "admin";
    if (action.includes("f. legal")) return "legal";
    if (action.includes("f. compensatorio")) return "comp";
    if (action.includes("lm profesional")) return "professional_license";
    if (action.includes("permiso gremial")) return "union_leave";
    if (action.includes("permiso sin goce")) return "unpaid_leave";
    if (action.includes("permiso especial")) return "special_leave";
    if (action.includes("ausencia injustificada")) {
        return "unjustified_absence";
    }
    if (action.includes("licencia")) return "license";

    return "";
}

function sortedLeaveApplicationLogs() {
    const raw = getRaw(KEY, "[]");

    if (raw === leaveApplicationLogCacheRaw) {
        return leaveApplicationLogCache;
    }

    let parsed = [];

    try {
        parsed = JSON.parse(raw || "[]");
    } catch {
        parsed = [];
    }

    leaveApplicationLogCacheRaw = raw;
    leaveApplicationLogCache = normalizeLogs(parsed)
        .filter(log =>
            log.category === AUDIT_CATEGORY.LEAVE_ABSENCE &&
            !log.canceledAt
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(String(a.createdAt))
        );

    return leaveApplicationLogCache;
}

// Los permisos aplicados vigentes: los de la bitacora local mas los que solo
// quedan en los fragmentos (los ya podados de la local).
//
// Se guarda en cache: el timeline la consulta por cada casilla con permiso, y
// rehacerla en cada llamada la hacia ~4 veces mas lenta (2026-10-02). Se rehace
// solo si cambia la bitacora local o lo que se trajo de los fragmentos.
//
// Para un mismo id manda la bitacora LOCAL (la autoritativa mientras conviven
// los dos formatos): la copia del fragmento puede venir atrasada, y un permiso
// que otra sesion acaba de anular volvia a salir vigente.
let availableLeaveLogsCache = null;
let availableLeaveLogsRaw = null;
let availableLeaveLogsShardVersion = -1;

function availableLeaveApplicationLogs() {
    const raw = getRaw(KEY, "[]");
    const shardVersion = getAuditLogShardEntryCacheVersion();

    if (
        availableLeaveLogsCache &&
        raw === availableLeaveLogsRaw &&
        shardVersion === availableLeaveLogsShardVersion
    ) {
        return availableLeaveLogsCache;
    }

    const active = sortedLeaveApplicationLogs();
    const shardLogs = getCachedAuditLogShardEntries();

    if (!shardLogs.length) {
        availableLeaveLogsCache = active;
    } else {
        const localIds = new Set(
            getAuditLogs().map(log => String(log?.id || ""))
        );
        const archived = shardLogs.filter(log =>
            log?.category === AUDIT_CATEGORY.LEAVE_ABSENCE &&
            !log?.canceledAt &&
            !localIds.has(String(log?.id || ""))
        );

        availableLeaveLogsCache = archived.length
            ? [...active, ...normalizeLogs(archived)].sort((a, b) =>
                String(b.createdAt).localeCompare(String(a.createdAt))
            )
            : active;
    }

    availableLeaveLogsRaw = raw;
    availableLeaveLogsShardVersion = shardVersion;

    return availableLeaveLogsCache;
}

function normalizeKeyList(value) {
    const source = Array.isArray(value)
        ? value
        : String(value || "")
            .split(",");

    return source
        .map(item => String(item || "").trim())
        .filter(Boolean);
}

function logProfileName(log) {
    return String(
        log?.profile ||
        log?.meta?.profile ||
        ""
    ).trim();
}

function sameProfileName(a, b) {
    return String(a || "").trim() === String(b || "").trim();
}

function leaveMapValueMatchesType(value, type) {
    if (!value) return false;

    if (type === "admin") return value === 1;
    if (type === "half_admin_morning") return value === "0.5M";
    if (type === "half_admin_afternoon") return value === "0.5T";
    if (type === "legal" || type === "comp") return Boolean(value);

    return absenceTypeOf(value) === type;
}

function dateKeyIsBefore(a, b) {
    const first = keyToDate(a);
    const second = keyToDate(b);

    if (!first || !second) return false;

    return first < second;
}

function calendarSpanIncludes(startKey, keyDay, days) {
    if (!startKey || !keyDay) return false;
    if (dateKeyIsBefore(keyDay, startKey)) return false;

    let cursor = startKey;
    const total = Math.max(1, Math.round(Number(days) || 1));

    for (let i = 0; i < total; i++) {
        if (cursor === keyDay) return true;

        cursor = addDaysKey(cursor, 1);
    }

    return false;
}

function contiguousAbsenceKeys(absences, keyDay, type) {
    if (!keyDay || absenceTypeOf(absences[keyDay]) !== type) return [];

    let start = keyDay;
    let previous = addDaysKey(start, -1);

    while (previous && absenceTypeOf(absences[previous]) === type) {
        start = previous;
        previous = addDaysKey(start, -1);
    }

    const keys = [];
    let cursor = start;
    let guard = 0;

    while (
        cursor &&
        guard < 750 &&
        absenceTypeOf(absences[cursor]) === type
    ) {
        keys.push(cursor);
        cursor = addDaysKey(cursor, 1);
        guard++;
    }

    return keys;
}

function logTypeCanUseMapSpan(type) {
    return (
        type === "legal" ||
        type === "comp" ||
        type === "license" ||
        type === "union_leave" ||
        type === "professional_license" ||
        type === "special_leave" ||
        type === "unpaid_leave" ||
        type === "training" ||
        type === "unjustified_absence"
    );
}

function mapSpanIncludes(sourceMap, type, startKey, keyDay) {
    if (
        !sourceMap ||
        typeof sourceMap !== "object" ||
        !startKey ||
        !keyDay ||
        dateKeyIsBefore(keyDay, startKey)
    ) {
        return false;
    }

    let cursor = startKey;
    let guard = 0;

    while (cursor && guard < 750) {
        if (!leaveMapValueMatchesType(sourceMap[cursor], type)) {
            return false;
        }

        if (cursor === keyDay) return true;

        cursor = addDaysKey(cursor, 1);
        guard++;
    }

    return false;
}

function leaveLogCoversKey(log, type, keyDay, sourceMap) {
    const explicitKeys = normalizeKeyList(log?.meta?.keys);

    if (explicitKeys.length) {
        return explicitKeys.includes(keyDay);
    }

    const metaKey = String(log?.meta?.keyDay || "").trim();

    if (metaKey) {
        return metaKey === keyDay;
    }

    const startKey = isoToDateKey(log?.meta?.date);

    if (!startKey) return false;

    if (
        logTypeCanUseMapSpan(type) &&
        mapSpanIncludes(sourceMap, type, startKey, keyDay)
    ) {
        return true;
    }

    return calendarSpanIncludes(
        startKey,
        keyDay,
        log?.meta?.amount || 1
    );
}

export function getLeaveApplicationInfo({
    profile,
    keyDay,
    type,
    sourceMap = null
} = {}) {
    const normalizedType = String(type || "").trim();

    if (!profile || !keyDay || !normalizedType) {
        return null;
    }

    const log = availableLeaveApplicationLogs()
        .find(item =>
            sameProfileName(logProfileName(item), profile) &&
            getLeaveUndoType(item) === normalizedType &&
            // El registro del Permiso Especial que lleva el nombre de ese dia.
            (
                !sourceMap ||
                specialLeaveDetailMatches(
                    normalizedType,
                    item?.meta?.detail,
                    sourceMap[keyDay]
                )
            ) &&
            leaveLogCoversKey(
                item,
                normalizedType,
                keyDay,
                sourceMap
            )
        );

    if (!log) return null;

    const actorName = logActorName(log);

    return {
        logId: log.id,
        canUndo: canUndoAuditLog(log),
        createdAt: log.createdAt,
        createdAtLabel: formatTimestamp(log.createdAt),
        actorName: actorName || "No registrado",
        actorEmail: logActorEmail(log),
        keys: normalizeKeyList(log?.meta?.keys),
        amount: Number(log?.meta?.amount) || 0,
        date: String(log?.meta?.date || ""),
        // Que clase de permiso es. Lo necesita el calendario para saber si
        // corresponde ofrecer adjuntar un documento de respaldo: una licencia
        // medica lo lleva, un administrativo no.
        leaveType: getLeaveUndoType(log)
    };
}

function historicalLeaveApplicationInfo(createdAt) {
    const timestamp = String(createdAt || "").trim();
    const date = new Date(timestamp);

    if (!timestamp || Number.isNaN(date.getTime())) return null;

    return {
        logId: "",
        canUndo: false,
        createdAt: timestamp,
        createdAtLabel: formatTimestamp(timestamp),
        actorName: "No registrado",
        actorEmail: "",
        keys: [],
        amount: 0,
        date: "",
        leaveType: ""
    };
}

export async function loadLeaveApplicationInfo(options = {}) {
    let info = getLeaveApplicationInfo(options);
    const historicalInfo = historicalLeaveApplicationInfo(
        options.fallbackCreatedAt
    );

    if (info) return info;
    if (!auditLogShardReadEnabled()) return historicalInfo;

    const logId = String(options.logId || "").trim();
    const createdAt = String(options.createdAt || "").trim();

    if (logId) {
        await readFirebaseAuditLogShardEntry(logId, createdAt)
            .catch(() => null);
        info = getLeaveApplicationInfo(options);
        if (info) return info;
    }

    const createdMonth = auditLogDisplayMonth(createdAt);

    if (createdMonth) {
        await readFirebaseAuditLogShardMonth(createdMonth)
            .catch(() => []);
        info = getLeaveApplicationInfo(options);
    }

    return info || historicalInfo;
}

export function getActiveLeaveLogId(profile, keyDay) {
    if (!profile || !keyDay) return "";

    const log = availableLeaveApplicationLogs().find(item => {
        const type = getLeaveUndoType(item);

        return (
            type &&
            sameProfileName(logProfileName(item), profile) &&
            leaveLogCoversKey(item, type, keyDay, null)
        );
    });

    return String(log?.id || "");
}

// Fecha y usuario de la ultima modificacion de marcaje reloj control para un
// dia/perfil (para el modal de detalle). Se apoya en el registro del LOG que crea
// el flujo de marcaje; si fue evicto, actorName cae a "No registrado".
// Ultimo registro del LOG de una accion de calendario para un dia/perfil
// (fecha + usuario). Sirve para los modales de detalle (marcaje, sin cobertura).
function latestCalendarActionInfo(profile, keyDay, action) {
    if (!profile || !keyDay) return null;

    const target = String(keyDay);
    const log = getAuditLogs()
        .filter(item =>
            item?.category === AUDIT_CATEGORY.CALENDAR &&
            String(item?.action || "") === action &&
            sameProfileName(String(item?.meta?.profile || ""), profile) &&
            String(item?.meta?.keyDay || "") === target
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(String(a.createdAt))
        )[0];

    if (!log) return null;

    const actorName = logActorName(log);

    return {
        createdAt: log.createdAt,
        createdAtLabel: formatTimestamp(log.createdAt),
        actorName: actorName || "No registrado",
        actorEmail: logActorEmail(log)
    };
}

export function getClockMarkAuditInfo(profile, keyDay) {
    return latestCalendarActionInfo(
        profile,
        keyDay,
        "Modifico marcaje reloj control"
    );
}

export function getNoCoverageAuditInfo(profile, keyDay) {
    return latestCalendarActionInfo(profile, keyDay, "Marco sin cobertura");
}

export function getPreassignmentAuditInfo(profile, keyDay) {
    return latestCalendarActionInfo(profile, keyDay, "Preasigno turno");
}

// Quien registro el cambio de turno, para el modal de "Cambio de turno
// aplicado". Se busca por el id del cambio, que es lo unico estable: las fechas
// del swap pueden coincidir con las de otro.
export function getSwapAuditInfo(swapId) {
    const id = String(swapId || "");

    if (!id) return null;

    const log = getAuditLogs()
        .filter(item =>
            item?.category === AUDIT_CATEGORY.TURN_CHANGES &&
            String(item?.action || "") === "Registro cambio de turno" &&
            String(item?.meta?.swapId || "") === id
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(String(a.createdAt))
        )[0];

    if (!log) return null;

    return {
        createdAt: log.createdAt,
        createdAtLabel: formatTimestamp(log.createdAt),
        actorName: logActorName(log) || "No registrado",
        actorEmail: logActorEmail(log)
    };
}

// Quien movio el turno, para el modal de "Turno movido". No sirve
// `latestCalendarActionInfo`: el traslado no guarda `meta.keyDay` sino el par
// `sourceKey`/`targetKey`, y el modal se abre desde cualquiera de los dos dias.
export function getShiftMoveAuditInfo(profile, sourceKey, targetKey) {
    if (!profile || (!sourceKey && !targetKey)) return null;

    const source = String(sourceKey || "");
    const target = String(targetKey || "");
    const log = getAuditLogs()
        .filter(item =>
            item?.category === AUDIT_CATEGORY.CALENDAR &&
            String(item?.action || "") === "Movio turno base" &&
            sameProfileName(String(item?.meta?.profile || ""), profile) &&
            String(item?.meta?.sourceKey || "") === source &&
            String(item?.meta?.targetKey || "") === target
        )
        .sort((a, b) =>
            String(b.createdAt).localeCompare(String(a.createdAt))
        )[0];

    if (!log) return null;

    return {
        createdAt: log.createdAt,
        createdAtLabel: formatTimestamp(log.createdAt),
        actorName: logActorName(log) || "No registrado",
        actorEmail: logActorEmail(log)
    };
}

function canUndoAuditLog(log) {
    if (log?.canceledAt) return false;

    if (log?.category === AUDIT_CATEGORY.LEAVE_ABSENCE) {
        return Boolean(
            log?.profile &&
            log?.meta?.date &&
            getLeaveUndoType(log)
        );
    }

    if (log?.category === AUDIT_CATEGORY.OVERTIME) {
        return Boolean(log?.meta?.replacementId);
    }

    return false;
}

export function equivalentActiveLeaveLogs(logs, sourceLog) {
    if (sourceLog?.category !== AUDIT_CATEGORY.LEAVE_ABSENCE) return [];

    const profile = String(
        sourceLog.profile || sourceLog.meta?.profile || ""
    );
    const date = String(sourceLog.meta?.date || "");
    const type = getLeaveUndoType(sourceLog);

    if (!profile || !date || !type) return [];

    return normalizeLogs(logs).filter(log =>
        log.category === AUDIT_CATEGORY.LEAVE_ABSENCE &&
        !log.canceledAt &&
        sameProfileName(
            String(log.profile || log.meta?.profile || ""),
            profile
        ) &&
        String(log.meta?.date || "") === date &&
        getLeaveUndoType(log) === type
    );
}

function cancelEquivalentLeaveLogs(sourceLog, cancellation) {
    const localLogs = getAuditLogs();
    const availableLogs = new Map(
        getCachedAuditLogShardEntries().map(log => [log.id, log])
    );

    localLogs.forEach(log => availableLogs.set(log.id, log));

    const matchingIds = new Set(
        equivalentActiveLeaveLogs(
            [...availableLogs.values()],
            sourceLog
        ).map(log => log.id)
    );

    if (!matchingIds.size) return;

    const nextLogs = new Map(localLogs.map(log => [log.id, log]));

    matchingIds.forEach(id => {
        const current = nextLogs.get(id) || availableLogs.get(id);

        if (current) nextLogs.set(id, { ...current, ...cancellation });
    });

    setJSON(KEY, trimLogs([...nextLogs.values()]));
}

function updateLog(logId, updater) {
    const logs = getAuditLogs();
    const index = logs.findIndex(log => log.id === logId);
    const current = index >= 0
        ? logs[index]
        : getCachedAuditLogShardEntry(logId);

    if (!current) return;

    const updated = updater(current);
    const nextLogs = logs.slice();

    if (index >= 0) {
        nextLogs[index] = updated;
    } else {
        nextLogs.push(updated);
    }

    setJSON(KEY, trimLogs(nextLogs));
}

function cleanBlockedDays(profile, keys) {
    const blocked = getProfileMap("blocked", profile);
    const admin = getProfileMap("admin", profile);
    const legal = getProfileMap("legal", profile);
    const comp = getProfileMap("comp", profile);
    const absences = getProfileMap("absences", profile);

    keys.forEach(keyDay => {
        if (
            !admin[keyDay] &&
            !legal[keyDay] &&
            !comp[keyDay] &&
            !absences[keyDay]
        ) {
            delete blocked[keyDay];
        }
    });

    saveProfileMap("blocked", profile, blocked);
}

function removeAdminLog(profile, startKey, type, amount, explicitKeys = []) {
    const admin = getProfileMap("admin", profile);
    const removed = [];

    if (explicitKeys.length) {
        const expected =
            type === "half_admin_morning" ? "0.5M" :
            type === "half_admin_afternoon" ? "0.5T" :
            1;

        explicitKeys.forEach(keyDay => {
            if (
                admin[keyDay] === expected ||
                (
                    (
                        type === "half_admin_morning" ||
                        type === "half_admin_afternoon"
                    ) &&
                    admin[keyDay] === 0.5
                )
            ) {
                delete admin[keyDay];
                removed.push(keyDay);
            }
        });
    } else if (
        type === "half_admin_morning" ||
        type === "half_admin_afternoon"
    ) {
        const expected =
            type === "half_admin_morning" ? "0.5M" : "0.5T";

        if (admin[startKey] === expected || admin[startKey] === 0.5) {
            delete admin[startKey];
            removed.push(startKey);
        }
    } else {
        const days = Math.max(1, Math.round(Number(amount) || 1));
        let keyDay = startKey;

        for (let i = 0; i < days; i++) {
            if (admin[keyDay] === 1) {
                delete admin[keyDay];
                removed.push(keyDay);
            }

            keyDay = addDaysKey(keyDay, 1);
        }
    }

    if (!removed.length) return [];

    saveProfileMap("admin", profile, admin);
    cleanBlockedDays(profile, removed);
    return removed;
}

async function removeBusinessBlock(
    profile,
    prefix,
    startKey,
    amount,
    explicitKeys = []
) {
    const map = getProfileMap(prefix, profile);
    const removed = [];

    if (explicitKeys.length) {
        explicitKeys.forEach(keyDay => {
            if (!map[keyDay]) return;

            delete map[keyDay];
            removed.push(keyDay);
        });
    } else {
        const target = Math.max(1, Math.round(Number(amount) || 1));
        let counted = 0;
        let keyDay = startKey;
        let guard = 0;
        const holidayCache = new Map();

        while (counted < target && guard < 370) {
            const date = keyToDate(keyDay);

            if (!date || !map[keyDay]) break;

            if (!holidayCache.has(date.getFullYear())) {
                holidayCache.set(
                    date.getFullYear(),
                    await fetchHolidays(date.getFullYear())
                );
            }

            delete map[keyDay];
            removed.push(keyDay);

            if (
                isBusinessDay(
                    date,
                    holidayCache.get(date.getFullYear())
                )
            ) {
                counted++;
            }

            keyDay = addDaysKey(keyDay, 1);
            guard++;
        }
    }

    if (!removed.length) return [];

    saveProfileMap(prefix, profile, map);
    cleanBlockedDays(profile, removed);
    return removed;
}

function absenceTypeOf(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    return String(value.type || value.previousType || "");
}

// Si el dia guardado es el mismo Permiso Especial que el del registro (mismo
// nombre). Otros tipos, o un registro sin nombre (anterior al campo), no se
// distinguen por nombre.
function specialLeaveDetailMatches(type, logDetail, value) {
    if (type !== "special_leave") return true;

    const expected = normalizeSpecialLeaveDetail(logDetail);

    return !expected || specialLeaveDetail(value) === expected;
}

function spanKeys(startKey, amount) {
    const keys = [];
    const days = Math.max(1, Math.round(Number(amount) || 1));
    let keyDay = startKey;

    for (let i = 0; i < days; i++) {
        keys.push(keyDay);
        keyDay = addDaysKey(keyDay, 1);
    }

    return keys;
}

function removeAbsenceBlock(
    profile,
    startKey,
    amount,
    type,
    explicitKeys = [],
    detail = ""
) {
    const absences = getProfileMap("absences", profile);
    const removed = [];
    const targetKeys = explicitKeys.length
        ? explicitKeys
        : (
            Number(amount) > 1
                ? spanKeys(startKey, amount)
                : contiguousAbsenceKeys(absences, startKey, type)
        );

    targetKeys.forEach(keyDay => {
        // Un Permiso Especial es SU nombre: anular "Permiso A" no borra los
        // dias que despues se reemplazaron por "Permiso B".
        if (
            absenceTypeOf(absences[keyDay]) === type &&
            specialLeaveDetailMatches(type, detail, absences[keyDay])
        ) {
            delete absences[keyDay];
            removed.push(keyDay);
        }
    });

    if (!removed.length) return [];

    saveProfileMap("absences", profile, absences);
    cleanBlockedDays(profile, removed);
    return removed;
}

async function undoLeaveAbsenceLog(log) {
    // Deshace ausencias antes de anular sus coberturas: si la copia local de
    // reemplazos no se puede guardar, que no se toque nada.
    assertReplacementsWritable();
    const profile = String(log.profile || log.meta?.profile || "");
    const startKey = isoToDateKey(log.meta?.date);
    const type = getLeaveUndoType(log);
    const amount = Number(log.meta?.amount || 1);
    const explicitKeys = normalizeKeyList(log?.meta?.keys);

    if (!profile || !startKey || !type) {
        return { ok: false, canceledReplacements: [] };
    }

    let removedKeys = [];

    if (
        type === "admin" ||
        type === "half_admin_morning" ||
        type === "half_admin_afternoon"
    ) {
        removedKeys = removeAdminLog(
            profile,
            startKey,
            type,
            amount,
            explicitKeys
        );
    } else if (type === "legal") {
        removedKeys = await removeBusinessBlock(
            profile,
            "legal",
            startKey,
            amount,
            explicitKeys
        );
    } else if (type === "comp") {
        removedKeys = await removeBusinessBlock(
            profile,
            "comp",
            startKey,
            amount,
            explicitKeys
        );
    } else if (
        type === "license" ||
        type === "union_leave" ||
        type === "professional_license" ||
        type === "special_leave" ||
        type === "unpaid_leave" ||
        type === "training" ||
        type === "unjustified_absence"
    ) {
        removedKeys = removeAbsenceBlock(
            profile,
            startKey,
            amount,
            type,
            explicitKeys,
            log?.meta?.detail
        );
    }

    if (!removedKeys.length) {
        return { ok: false, canceledReplacements: [] };
    }

    markLeaveCancellation(profile, removedKeys, log.id);

    if (
        type === "license" ||
        type === "professional_license" ||
        type === "special_leave"
    ) {
        restoreClockMarksForLeave(profile, removedKeys, log.meta?.clockMarkBackupId || log.id);
    }

    const canceledReplacements =
        cancelReplacementsForAbsence(profile, removedKeys, log);
    // Y el CONTRATO de reemplazo que nacio de este permiso: sin esto seguia
    // heredando los turnos del ausente, y un permiso nuevo esos dias salia
    // cubierto sin preguntar quien cubre (ver contracts.js).
    const canceledContracts = cancelContractsForCanceledLeave({
        profile,
        leaveType: type,
        keys: removedKeys
    });

    // El memorandum que pedia el documento de este permiso ya no corresponde.
    // memos.js escucha el aviso: importarlo aca seria circular (el importa la
    // bitacora).
    if (typeof window !== "undefined" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent("proturnos:leaveCanceled", {
            detail: {
                profile,
                leaveType: type,
                keys: removedKeys,
                logId: log.id,
                canceledContracts
            }
        }));
    }

    queueWorkerNotification(
        profile,
        `Se anuló ${log.action || "una ausencia/permiso"} desde el sistema. Revisa tu calendario actualizado.`,
        {
            source: "audit_undo",
            logId: log.id,
            type: "leave_absence_canceled"
        }
    );

    return {
        ok: true,
        canceledReplacements
    };
}

/**
 * Anula los contratos de reemplazo que nacieron del permiso anulado, deja su
 * registro en la bitacora y avisa al calendario de quien los tenia. La usan la
 * anulacion desde el LOG (calendario, LOG y app del trabajador pasan por
 * aqui) y la limpieza manual del calendario.
 */
export function cancelContractsForCanceledLeave({ profile, leaveType, keys }) {
    const results = cancelReplacementContractsForLeave({
        profile,
        leaveType,
        keys
    });

    results.forEach(({ worker, contract, action, dates }) => {
        addAuditLog(
            AUDIT_CATEGORY.LEAVE_ABSENCE,
            action === "removed"
                ? "Anulo contrato de reemplazo"
                : "Quito dias de contrato de reemplazo",
            action === "removed"
                ? `${worker} dejo de reemplazar a ${profile} (${contract.start} al ${contract.end}): se anulo el permiso que lo originaba.`
                : `${worker} deja de reemplazar a ${profile} el ${dates.join(", ")}: se anulo ese permiso.`,
            {
                profile: worker,
                replaced: profile,
                contractId: String(contract.id || ""),
                action
            }
        );
    });

    if (
        results.length &&
        typeof window !== "undefined" &&
        typeof CustomEvent === "function"
    ) {
        window.dispatchEvent(new CustomEvent("proturnos:calendarProfilesChanged", {
            detail: {
                profiles: [...new Set([profile, ...results.map(item => item.worker)])],
                metadata: {
                    changeType: "replacement_contract_canceled",
                    source: "leave_cancellation",
                    title: "Contrato de reemplazo anulado",
                    message: "Se anulo el permiso que originaba tu contrato de reemplazo.",
                    affectedDates: [...new Set(results.flatMap(item => item.dates))],
                    notifyProfiles: [...new Set(results.map(item => item.worker))]
                }
            }
        }));
    }

    return results;
}

/**
 * Un permiso nuevo sobre dias que tenian la barrera de uno anulado la deja
 * superada.
 *
 * La barrera rechaza en la transaccion las coberturas del permiso anulado, y a
 * las que no traen `leaveLogId` -el LOG del permiso nuevo puede estar archivado
 * y no resolverse- las rechaza por fecha. Sin esto, anular una LM Profesional y
 * poner enseguida la Licencia Medica correcta dejaba esos dias sin poder
 * cubrirse: cada cobertura se anulaba sola (Paloma Armijo, 29-10-2026).
 */
function supersedeLeaveCancellationBarriers(profile, keys, leaveLogId) {
    const isoDates = new Set(keys.map(keyToISO).filter(Boolean));

    if (!profile || !leaveLogId || !isoDates.size) return;

    let changed = false;
    const replacements = getReplacements().map(item => {
        if (
            item?.source !== "leave_cancellation_barrier" ||
            item.replaced !== profile ||
            !isoDates.has(item.date) ||
            item.supersededByLeaveLogId ||
            item.leaveLogId === leaveLogId
        ) {
            return item;
        }

        changed = true;

        return { ...item, supersededByLeaveLogId: leaveLogId };
    });

    if (changed) saveReplacements(replacements);
}

function cancelReplacementsForAbsence(profile, removedKeys, sourceLog) {
    const isoDates = new Set(
        removedKeys.map(keyToISO).filter(Boolean)
    );
    const now = new Date().toISOString();
    const actor = getCurrentActorLabel();
    const canceled = [];
    const nextReplacements = getReplacements().map(replacement => {
        if (
            !replacement ||
            replacement.canceled ||
            replacement.replaced !== profile ||
            !isoDates.has(replacement.date)
        ) {
            return replacement;
        }

        const nextReplacement = {
            ...replacement,
            canceled: true,
            canceledAt: now,
            canceledBy: actor,
            cancelReason: "leave_absence_canceled",
            cancellationDetails:
                `Asociado a anulacion desde LOG: ${sourceLog.action || "permiso/ausencia"}.`
        };

        canceled.push(nextReplacement);
        return nextReplacement;
    });

    isoDates.forEach(date => {
        const id = `leave-barrier:${sourceLog.id}:${date}`;

        if (nextReplacements.some(item => item?.id === id)) return;

        nextReplacements.push({
            id,
            source: "leave_cancellation_barrier",
            replaced: profile,
            date,
            leaveLogId: sourceLog.id,
            canceled: true,
            canceledAt: now,
            canceledBy: actor,
            cancelReason: "leave_absence_canceled"
        });
    });

    saveReplacements(nextReplacements);

    if (!canceled.length) return [];
    cancelLinkedReplacementRequests(canceled, sourceLog);
    cancelReplacementAuditLogs(canceled, sourceLog, now, actor);

    canceled.forEach(replacement => {
        const date = replacement.date || "fecha sin detalle";
        const turn = replacement.turno || "turno";

        queueWorkerNotification(
            replacement.worker,
            `Se anularon las horas extras del ${formatISODate(date)} (${turn}) porque se anulo el permiso/ausencia de ${profile}.`,
            {
                source: "audit_undo",
                logId: sourceLog.id,
                replacementId: replacement.id,
                type: "overtime_canceled"
            }
        );
    });

    return canceled;
}

function cancelReplacementAuditLogs(
    replacements,
    sourceLog,
    canceledAt,
    canceledBy
) {
    const replacementIds = new Set(
        replacements
            .map(replacement => String(replacement?.id || ""))
            .filter(Boolean)
    );

    if (!replacementIds.size) return;

    let changed = false;
    const nextLogs = getAuditLogs().map(log => {
        const replacementId = String(
            log?.meta?.replacementId || ""
        );

        if (
            log.id === sourceLog.id ||
            log.canceledAt ||
            log.category !== AUDIT_CATEGORY.OVERTIME ||
            !replacementIds.has(replacementId)
        ) {
            return log;
        }

        changed = true;
        return {
            ...log,
            canceledAt,
            canceledBy,
            cancellationDetails:
                `Reemplazo anulado automaticamente al deshacer desde LOG: ${sourceLog.action || "permiso/ausencia"}.`
        };
    });

    if (changed) {
        setJSON(KEY, trimLogs(nextLogs));
    }
}

function cancelReplacementFromLog(log) {
    const replacementId = String(log?.meta?.replacementId || "");

    if (!replacementId) {
        return { ok: false, canceledReplacements: [] };
    }

    const now = new Date().toISOString();
    const actor = getCurrentActorLabel();
    const canceled = [];
    const nextReplacements = getReplacements().map(replacement => {
        if (
            !replacement ||
            replacement.canceled ||
            String(replacement.id) !== replacementId
        ) {
            return replacement;
        }

        const nextReplacement = {
            ...replacement,
            canceled: true,
            canceledAt: now,
            canceledBy: actor,
            cancelReason: "overtime_canceled_from_log",
            cancellationDetails:
                `Horas extras anuladas desde LOG: ${log.action || ""}.`
        };

        canceled.push(nextReplacement);
        return nextReplacement;
    });

    if (!canceled.length) {
        return { ok: false, canceledReplacements: [] };
    }

    saveReplacements(nextReplacements);
    cancelLinkedReplacementRequests(canceled, log);

    canceled.forEach(replacement => {
        const date = replacement.date || "fecha sin detalle";
        const turn = replacement.turno || "turno";

        queueWorkerNotification(
            replacement.worker,
            `Se anularon tus horas extras del ${formatISODate(date)} (${turn}). Revisa tu calendario actualizado.`,
            {
                source: "audit_undo",
                logId: log.id,
                replacementId: replacement.id,
                type: "overtime_canceled"
            }
        );

        if (replacement.replaced) {
            queueWorkerNotification(
                replacement.replaced,
                `Se anuló la cobertura de ${replacement.worker} para el ${formatISODate(date)} (${turn}).`,
                {
                    source: "audit_undo",
                    logId: log.id,
                    replacementId: replacement.id,
                    type: "replacement_canceled"
                }
            );
        }
    });

    return {
        ok: true,
        canceledReplacements: canceled
    };
}

function cancelLinkedReplacementRequests(replacements, sourceLog) {
    const requestIds = new Set();
    const groupIds = new Set();

    replacements.forEach(replacement => {
        if (replacement.requestId) {
            requestIds.add(String(replacement.requestId));
        }

        if (replacement.requestGroupId) {
            groupIds.add(String(replacement.requestGroupId));
        }
    });

    if (!requestIds.size && !groupIds.size) return;

    const now = new Date().toISOString();
    let changed = false;
    const requests = getReplacementRequests().map(request => {
        const belongsToCanceledReplacement =
            requestIds.has(String(request.id)) ||
            groupIds.has(String(request.groupId || request.id));

        if (!belongsToCanceledReplacement) return request;

        changed = true;
        return {
            ...request,
            status: "canceled",
            canceledAt: now,
            cancellationReason:
                `Asociada a anulacion desde LOG: ${sourceLog.action || "registro"}.`
        };
    });

    if (changed) {
        saveReplacementRequests(requests);
    }
}

function sortLogs(logs) {
    return normalizeLogs(logs)
        .slice()
        .sort((a, b) =>
            String(b.createdAt).localeCompare(String(a.createdAt))
        );
}

function selectedMonthLogs() {
    if (!auditLogShardReadEnabled()) {
        return sortLogs(getAuditLogs()).filter(log =>
            logMonthValue(log) === selectedMonth
        );
    }

    const archived = getCachedAuditLogShardMonth(selectedMonth);
    const merged = new Map(
        (archived || []).map(log => [log.id, log])
    );

    // Durante la convivencia el estado antiguo sigue recibiendo el mismo
    // cambio. Si la escritura local aun no fue confirmada por el snapshot del
    // fragmento, esa copia evita que el LOG parpadee hacia atras.
    getAuditLogs()
        .filter(log => logMonthValue(log) === selectedMonth)
        .forEach(log => merged.set(log.id, log));

    return sortLogs([...merged.values()]);
}

function ensureSelectedShardMonth() {
    if (
        !auditLogShardReadEnabled() ||
        requestedShardMonth === selectedMonth
    ) {
        return;
    }

    requestedShardMonth = selectedMonth;
    void watchFirebaseAuditLogShardMonth(selectedMonth).catch(() => {
        if (requestedShardMonth === selectedMonth) {
            requestedShardMonth = "";
        }
    });
}

export function stopAuditLogShardView() {
    requestedShardMonth = "";
    shardMonthError = "";
    stopFirebaseAuditLogShardMonthWatch();
}

function latestForCategory(logs, category) {
    return logs.find(log => log.category === category) || null;
}

function summaryCardHTML(logs, def) {
    const count =
        logs.filter(log => log.category === def.key).length;
    const latest = latestForCategory(logs, def.key);
    const isActive = selectedCategories.has(def.key);

    return `
        <button class="audit-summary-card audit-summary-card--${def.tone} ${isActive ? "is-active" : ""}" type="button" data-audit-category="${escapeHTML(def.key)}" aria-pressed="${isActive ? "true" : "false"}">
            <span>${escapeHTML(def.title)}</span>
            <strong>${count}</strong>
            <small>
                ${latest
                    ? `Ultimo: ${escapeHTML(formatTimestamp(latest.createdAt))}`
                    : "Sin registros"}
            </small>
        </button>
    `;
}

function canceledInfoHTML(log) {
    if (!log.canceledAt) return "";

    return `
        <div class="audit-entry__canceled">
            Anulado por ${escapeHTML(log.canceledBy || "Usuario")}
            el ${escapeHTML(formatTimestamp(log.canceledAt))}.
            ${log.cancellationDetails
                ? `<span>${escapeHTML(log.cancellationDetails)}</span>`
                : ""}
        </div>
    `;
}

function undoPanelHTML(log) {
    if (log.canceledAt) return "";
    if (expandedLogId !== log.id) return "";

    if (!canUndoAuditLog(log)) {
        return `
            <div class="audit-entry__actions">
                <small>
                    Este registro no tiene una anulacion automatica disponible.
                </small>
            </div>
        `;
    }

    const buttonText =
        log.category === AUDIT_CATEGORY.OVERTIME
            ? "Anular horas extras"
            : "Deshacer accion";

    return `
        <div class="audit-entry__actions">
            <button class="secondary-button secondary-button--small" type="button" data-audit-undo="${escapeHTML(log.id)}">
                ${buttonText}
            </button>
            <small>
                La accion se marcara como anulada y no desaparecera del log.
            </small>
        </div>
    `;
}

function entryHTML(log) {
    const def = categoryDef(log.category);
    const isExpanded = expandedLogId === log.id;
    const actorName = actorLabelText({
        actorName: logActorName(log),
        actorEmail: logActorEmail(log)
    });

    return `
        <article class="audit-entry ${log.canceledAt ? "is-canceled" : ""} ${isExpanded ? "is-expanded" : ""}" data-audit-entry-id="${escapeHTML(log.id)}">
            <div class="audit-entry__head">
                <span class="audit-chip audit-chip--${def.tone}">
                    ${escapeHTML(def.title)}
                </span>
                <time>${escapeHTML(formatTimestamp(log.createdAt))}</time>
            </div>
            <strong>${escapeHTML(log.action)}</strong>
            ${log.details ? `<p>${escapeHTML(formatDatesInText(log.details))}</p>` : ""}
            <small>Usuario: ${escapeHTML(actorName || "No registrado")}</small>
            ${canceledInfoHTML(log)}
            ${undoPanelHTML(log)}
        </article>
    `;
}

export { trimLogs as trimAuditLogs };

export function getAuditLogs() {
    return normalizeLogs(asRecordList(getJSON(KEY, [])));
}

// Permisos aplicados EN ESTA SESION (esta pestana). Si dos supervisores aplican
// permisos distintos al mismo trabajador el mismo dia casi a la vez, cada
// pestana valida contra lo que tiene y los dos se guardan; leaveConflicts.js
// anula el que llego segundo, y solo lo hace la sesion que lo aplico.
const leaveLogsAppliedHere = new Set();

export function leaveLogsAppliedInThisSession() {
    if (!leaveLogsAppliedHere.size) return [];

    return getAuditLogs().filter(log =>
        leaveLogsAppliedHere.has(log.id) && !log.canceledAt
    );
}

export function forgetSessionLeaveLog(logId) {
    leaveLogsAppliedHere.delete(String(logId || ""));
}

// El tipo de permiso de un registro de la bitacora y sus dias (claves del
// calendario) cuando el registro los trae.
export function leaveLogUndoInfo(log) {
    return {
        type: getLeaveUndoType(log),
        keys: normalizeKeyList(log?.meta?.keys)
    };
}

export function addAuditLog(category, action, details = "", meta = {}) {
    const def = categoryDef(category);
    const logs = getAuditLogs();
    const actor = getCurrentActor();
    const auditEntryId = String(meta.auditEntryId || "").trim();
    const createdAt = new Date();
    const entryMeta = { ...meta };

    delete entryMeta.auditEntryId;

    const entry = {
        id: auditEntryId ||
            `${createdAt.getTime()}_${Math.random().toString(36).slice(2)}`,
        category: def.key,
        action: String(action || def.title),
        details: String(details || ""),
        profile:
            meta.profile !== undefined
                ? String(meta.profile || "")
                : (getCurrentProfile() || ""),
        createdAt: createdAt.toISOString(),
        actor,
        actorName: actor.name,
        meta: {
            ...entryMeta,
            actorName: entryMeta.actorName || actor.name,
            actorEmail: entryMeta.actorEmail || actor.email,
            actorUid: entryMeta.actorUid || actor.uid
        },
        // Version de escritura (esquema + build). Viaja igual al formato viejo
        // y a los fragmentos porque es el mismo objeto.
        writer: auditLogWriterMeta()
    };

    const leaveType = getLeaveUndoType(entry);

    if (leaveType) {
        const leaveKeys = normalizeKeyList(meta.keys);
        const appliedKeys = leaveKeys.length
            ? leaveKeys
            : [isoToDateKey(meta.date)];

        clearLeaveCancellation(entry.profile, appliedKeys);
        supersedeLeaveCancellationBarriers(entry.profile, appliedKeys, entry.id);
    }

    const existingIndex = auditEntryId
        ? logs.findIndex(log => log.id === auditEntryId)
        : -1;

    if (existingIndex === -1) {
        logs.push(entry);
    } else {
        logs[existingIndex] = entry;
    }

    setJSON(KEY, trimLogs(logs));

    if (entry.category === AUDIT_CATEGORY.LEAVE_ABSENCE && canUndoAuditLog(entry)) {
        leaveLogsAppliedHere.add(entry.id);
    }

    if (document.body.dataset.activeView === "log") {
        renderAuditLogPanel();
    }

    // Quien registra puede necesitar el id: la licencia medica cuelga sus
    // documentos (y su memorandum) del registro que la aplico.
    return entry;
}

export async function undoAuditLogEntry(logId, options = {}) {
    const log = getAuditLogs().find(item => item.id === logId) ||
        getCachedAuditLogShardEntry(logId);

    if (!log || !canUndoAuditLog(log)) return { ok: false };

    const result = log.category === AUDIT_CATEGORY.OVERTIME
        ? cancelReplacementFromLog(log)
        : await undoLeaveAbsenceLog(log);

    if (!result?.ok) return { ok: false };

    const cancellationSource = options.source === "calendar"
        ? "el calendario"
        : "el menu LOG";

    const cancellation = {
        canceledAt: new Date().toISOString(),
        canceledBy: getCurrentActorLabel(),
        cancellationDetails: result.canceledReplacements?.length
            ? `Accion anulada desde ${cancellationSource}. Se anularon ${result.canceledReplacements.length} reemplazo(s)/HHEE asociado(s).`
            : `Accion anulada desde ${cancellationSource}.`
    };

    if (log.category === AUDIT_CATEGORY.LEAVE_ABSENCE) {
        // Dos supervisores pueden aplicar el mismo permiso casi a la vez. El
        // calendario solo tiene una ausencia, pero ambos registros del LOG
        // describen esa misma accion y deben quedar anulados juntos.
        cancelEquivalentLeaveLogs(log, cancellation);
    } else {
        updateLog(logId, entry => ({ ...entry, ...cancellation }));
    }

    const undoProfile = String(log.profile || log.meta?.profile || "");
    const canceledReplacements = result.canceledReplacements || [];

    window.dispatchEvent(
        new CustomEvent("proturnos:auditUndoApplied", {
            detail: {
                logId,
                category: log.category,
                profile: undoProfile,
                leaveType: log.category === AUDIT_CATEGORY.LEAVE_ABSENCE
                    ? getLeaveUndoType(log)
                    : "",
                leaveAmount: Number(log.meta?.amount) || 0,
                leaveYear:
                    Number(String(log.meta?.date || "").slice(0, 4)) || 0,
                canceledReplacements
            }
        })
    );

    return {
        ok: true,
        profile: undoProfile,
        action: String(log.action || ""),
        canceledReplacements
    };
}

export function renderAuditLogPanel() {
    const box = document.getElementById("auditLogPanel");
    if (!box) return;

    if (!selectedMonth) {
        selectedMonth = auditLogShardReadEnabled()
            ? auditLogDisplayMonth(new Date().toISOString())
            : monthValue();
    }

    ensureSelectedShardMonth();

    const logs = selectedMonthLogs();
    const shardMonthPending =
        auditLogShardReadEnabled() &&
        getCachedAuditLogShardMonth(selectedMonth) === null;
    const activeCategories = Array.from(selectedCategories);
    const visibleLogs = activeCategories.length
        ? logs.filter(log => selectedCategories.has(log.category))
        : logs;

    box.innerHTML = `
        <div class="section-head section-head--with-action">
            <span class="section-head__title">
                <h3>LOG / Bitacora de Modificaciones</h3>
            </span>

            <label class="audit-month-filter">
                <span>Mes</span>
                <input id="auditMonthFilter" type="month" value="${escapeHTML(selectedMonth)}">
            </label>
        </div>

        <div class="audit-summary-grid">
            ${CATEGORY_DEFS.map(def =>
                summaryCardHTML(logs, def)
            ).join("")}
        </div>

        <div class="audit-feed">
            <div class="audit-feed__head">
                <h4>Detalle de registros</h4>
                <span>${visibleLogs.length} de ${logs.length} registros del mes</span>
            </div>
            ${shardMonthError === selectedMonth
                ? `
                    <div class="empty-state empty-state--compact">
                        No se pudo cargar el archivo completo del mes. Se muestran los registros recientes disponibles.
                    </div>
                `
                : ""}
            ${shardMonthPending
                ? `
                    <div class="empty-state empty-state--compact">
                        Cargando registros del mes...
                    </div>
                `
                : visibleLogs.length
                ? visibleLogs.map(entryHTML).join("")
                : `
                    <div class="empty-state empty-state--compact">
                        ${activeCategories.length
                            ? "No hay registros para las tarjetas seleccionadas en este mes."
                            : "Aun no hay modificaciones registradas."}
                    </div>
                `}
        </div>
    `;

    const filter = document.getElementById("auditMonthFilter");

    if (filter) {
        filter.onchange = () => {
            selectedMonth = filter.value || (
                auditLogShardReadEnabled()
                    ? auditLogDisplayMonth(new Date().toISOString())
                    : monthValue()
            );
            requestedShardMonth = "";
            shardMonthError = "";
            renderAuditLogPanel();
        };
    }

    box.querySelectorAll("[data-audit-category]").forEach(card => {
        card.onclick = () => {
            const category = card.dataset.auditCategory;

            if (!category) return;

            if (selectedCategories.has(category)) {
                selectedCategories.delete(category);
            } else {
                selectedCategories.add(category);
            }

            renderAuditLogPanel();
        };
    });

    box.querySelectorAll("[data-audit-entry-id]").forEach(entry => {
        entry.onclick = event => {
            if (event.target.closest("button")) return;

            const logId = entry.dataset.auditEntryId;
            expandedLogId = expandedLogId === logId ? "" : logId;
            renderAuditLogPanel();
        };
    });

    box.querySelectorAll("[data-audit-undo]").forEach(button => {
        button.onclick = async event => {
            event.stopPropagation();

            const confirmed = await showConfirm(
                "El registro quedará marcado como anulado y se intentará revertir la acción en el calendario.",
                {
                    title: "Deshacer acción",
                    tone: "warning",
                    confirmText: "Deshacer"
                }
            );

            if (!confirmed) return;

            const result = await undoAuditLogEntry(button.dataset.auditUndo);

            if (!result?.ok) {
                window.alert(
                    "No se pudo anular automaticamente. Es posible que la accion ya no exista en el calendario o haya sido modificada despues."
                );
            }

            renderAuditLogPanel();
        };
    });
}

if (typeof window !== "undefined") {
    window.renderAuditLogPanel = renderAuditLogPanel;
    window.addEventListener(
        "proturnos:auditLogShardMonthChanged",
        event => {
            if (
                document.body.dataset.activeView === "log" &&
                event?.detail?.month === selectedMonth
            ) {
                if (Object.prototype.hasOwnProperty.call(
                    event.detail,
                    "error"
                )) {
                    shardMonthError = event.detail.error
                        ? selectedMonth
                        : "";
                }
                renderAuditLogPanel();
            }
        }
    );
}
