const LOCAL_DRIVER = "local";
const INTERNAL_KEYS = new Set([
    "proturnos_theme",
    "firebaseActiveWorkspace",
    "proturnos_firebase_client_id",
    "proturnos_appstate_dirty_at",
    "proturnos_state_modules_dirty",
    // Cuando trajo datos del servidor por ultima vez ESTE computador (ver
    // js/syncFreshness.js). Es del equipo, no de la unidad.
    "proturnos_last_server_sync",
    "shiftMovesAuditMigrationV1",
    // Escrituras que este computador todavia no pudo mandar al servidor (ver
    // js/pendingDocWrites.js). Son de ESTE equipo: si viajaran en la foto de la
    // unidad, otro supervisor las reintentaria por su cuenta.
    "proturnos_pending_doc_writes_v1",
    // La agenda es local por supervisor (no se sincroniza entre usuarios del
    // mismo entorno): cada uno edita/borra su propia copia.
    "agenda_contacts",
    "agenda_seeded_v1",
    // Copia local de las campañas de cobertura automatica. Viven en su propia
    // coleccion (workspaces/{ws}/autoCoverageCampaigns) porque quien hace
    // avanzar las etapas es la Cloud Function. Si ademas viajaran dentro de la
    // foto del modulo compartido, un navegador con una copia de hace un rato
    // devolveria la campaña a la etapa anterior al subir la suya.
    "autoCoverageCampaigns"
]);
const INTERNAL_KEY_PREFIXES = [
    "firebase:",
    "firebase-",
    "kanban_private_",
    "holidaysCache_",
    // Copia local de las tareas del inicio. Son de UN usuario (viven en
    // users/{uid}/workspaces/{wid}), asi que no pueden viajar por el estado
    // compartido de la unidad: alli las verian los demas supervisores y, peor,
    // replaceLocalSnapshot las borraria o las devolveria a una version vieja
    // segun lo ultimo que hubiera subido cualquier otro equipo.
    "homeTasks_",
    "homeTasksDone_",
    // Orden de las tarjetas del inicio: tambien es de UN usuario (vive en el
    // mismo documento). Si viajara por la unidad, mover una tarjeta le
    // reordenaria el inicio a todos los administradores.
    "homeLayout_",
    "proturnos_ui_cache_"
];

let activeDriver = LOCAL_DRIVER;
let suppressChangeEvents = 0;

// ───────── Copia en memoria del almacen (auditoria de rendimiento H-1) ─────────
//
// Cada localStorage.getItem entrega una cadena NUEVA, asi que la cache de
// parseo tenia que volver a recorrerla entera en cada lectura: 40-62 % de la
// CPU de la app era releer el almacen. La copia guarda la cadena que se leyo y
// la entrega tal cual mientras nadie la cambie.
//
// Solo se activa con el localStorage REAL del navegador (o a pedido, con
// enableStateCache). El motor del servidor y las pruebas usan un almacen falso
// al que a veces escriben por fuera: alli todo sigue leyendo directo.
//
// Como se mantiene al dia:
//   - toda escritura de la app pasa por aqui (writeItem/removeKey/replace*);
//   - lo que escribe OTRA pestana llega por el evento `storage`;
//   - si cambia el objeto localStorage (otra unidad en el servidor, pruebas),
//     se descarta todo.
// Las claves que escriben otros por su cuenta (Firebase, el monitor de
// rendimiento, el login con Google) nunca se copian.
// Copias de pantalla: se rehacen solas, nunca son el unico lugar de un dato.
const REGENERABLE_KEY_PREFIX = "proturnos_ui_cache_";
const UNMIRRORED_KEY_PREFIXES = ["firebase", "proturnos_perf_", "turnoplus_google_"];
const STATE_VERSION_IGNORED_PREFIXES = [REGENERABLE_KEY_PREFIX, "proturnos_perf_"];

let stateCacheForced = false;
let mirroredBackend = null;
let mirroredStore = null;
const mirror = new Map();
let stateVersion = 0;
let storageListenerInstalled = false;

function isRealBrowserStorage(store) {
    return typeof Storage !== "undefined" && store instanceof Storage;
}

function isMirroredKey(key) {
    const text = String(key);
    return !UNMIRRORED_KEY_PREFIXES.some(prefix => text.startsWith(prefix));
}

// Version del estado: sube con cada cambio de un DATO (no de una copia de
// pantalla). Las memorias de calculo (contratos, historial de contrato) se
// rehacen cuando cambia.
function bumpStateVersion(key = "") {
    const text = String(key || "");

    if (text && STATE_VERSION_IGNORED_PREFIXES.some(prefix => text.startsWith(prefix))) return;

    stateVersion++;
}

function installStorageListener() {
    if (storageListenerInstalled) return;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;

    storageListenerInstalled = true;
    window.addEventListener("storage", event => {
        if (event?.storageArea && mirroredBackend && event.storageArea !== mirroredBackend) return;

        if (event?.key === null || event?.key === undefined) {
            mirror.clear();
            regenerableIndex = null;
            bumpStateVersion();
            return;
        }

        // Otra pestana escribio o borro una copia de pantalla: el presupuesto
        // se lleva con su tamano real.
        if (String(event.key).startsWith(REGENERABLE_KEY_PREFIX)) {
            if (typeof event.newValue === "string") {
                noteRegenerableEntry(event.key, event.key.length + event.newValue.length);
            } else {
                forgetRegenerableEntry(event.key);
            }
        }

        mirror.delete(event.key);
        bumpStateVersion(event.key);
    });
}

function makeMirroredStore(backend) {
    return {
        get length() { return backend.length; },
        key(index) { return backend.key(index); },
        getItem(key) {
            if (!isMirroredKey(key)) return backend.getItem(key);
            if (mirror.has(key)) return mirror.get(key);

            const value = backend.getItem(key);
            mirror.set(key, value);
            return value;
        },
        setItem(key, value) {
            const text = String(value);

            try {
                backend.setItem(key, text);
            } catch (error) {
                // No se sabe que quedo: la proxima lectura va al almacen.
                mirror.delete(key);
                throw error;
            }

            if (isMirroredKey(key)) mirror.set(key, text);
            bumpStateVersion(key);
        },
        removeItem(key) {
            backend.removeItem(key);
            mirror.delete(key);
            bumpStateVersion(key);
        },
        clear() {
            backend.clear();
            mirror.clear();
            regenerableIndex = null;
            bumpStateVersion();
        }
    };
}

// Para la prueba de equivalencia y las pruebas: activa la copia y la version
// aunque el almacen no sea el del navegador.
export function enableStateCache(enabled = true) {
    stateCacheForced = Boolean(enabled);
    mirroredBackend = null;
    mirroredStore = null;
    mirror.clear();
    bumpStateVersion();
}

/**
 * Version del estado guardado, o null si la copia en memoria no esta activa
 * (servidor, pruebas): entonces quien memoriza debe calcular siempre.
 */
export function getStateVersion() {
    storage();
    return mirroredStore ? stateVersion : null;
}

// Persistence boundary: Firebase can later hydrate a cache and keep this API sync.
function storage() {
    if (typeof globalThis === "undefined") return null;

    const backend = globalThis.localStorage || null;

    if (!backend) return null;
    if (backend === mirroredBackend) return mirroredStore;

    if (!stateCacheForced && !isRealBrowserStorage(backend)) {
        if (mirroredBackend) {
            mirroredBackend = null;
            mirroredStore = null;
            mirror.clear();
            bumpStateVersion();
        }
        return backend;
    }

    // Almacen nuevo (o el primero): nada de lo copiado vale.
    mirror.clear();
    bumpStateVersion();
    mirroredBackend = backend;
    mirroredStore = makeMirroredStore(backend);
    installStorageListener();

    return mirroredStore;
}

export const STORAGE_FULL_EVENT = "proturnos:storageFull";

function isQuotaError(error) {
    return Boolean(error) && (
        error.name === "QuotaExceededError" ||
        error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
        error.code === 22 ||
        error.code === 1014
    );
}

// Borra las copias de pantalla, salvo `keepKey`. Va directo al almacen y sin
// avisos: son claves locales (isInternalKey) que no viajan a la nube, y las
// copias en memoria de cada pantalla siguen sirviendo hasta que se rehagan.
function freeRegenerableSpace(store, keepKey = "") {
    const keys = [];

    for (let index = 0; index < store.length; index++) {
        const key = store.key(index);
        if (key && key !== keepKey && key.startsWith(REGENERABLE_KEY_PREFIX)) {
            keys.push(key);
        }
    }

    keys.forEach(key => {
        store.removeItem(key);
        forgetRegenerableEntry(key);
    });
    return keys.length;
}

// ───────── Presupuesto de las copias de pantalla ─────────
//
// Las copias (Brecha, Timeline, Calendario) tenian tope de CANTIDAD por
// pantalla pero no de tamano, y llegaron a 1,7 M caracteres en el PC de
// supervision (almacen ~93 % lleno, 2026-11-30). Todas comparten un
// presupuesto: antes de escribir una se borran las mas antiguas hasta que
// quepa.
//
// Para no recorrer el almacen en cada escritura (el Timeline escribe una copia
// por fila) se lleva un indice en memoria: clave -> tamano, en orden de
// escritura. Se arma UNA vez por almacen, leyendo `savedAt` de cada copia, y
// despues se mantiene con cada escritura y borrado (tambien los que llegan de
// otra pestana por el evento `storage`).
export const REGENERABLE_BUDGET_CHARS = 1_000_000;

let regenerableIndex = null;

function regenerableIndexFor(store) {
    const backend = globalThis.localStorage || store;

    if (regenerableIndex && regenerableIndex.backend === backend) return regenerableIndex;

    const found = [];

    for (let index = 0; index < backend.length; index++) {
        const key = backend.key(index);

        if (!key || !key.startsWith(REGENERABLE_KEY_PREFIX)) continue;

        // Directo al almacen: no se copian a memoria solo para medirlas.
        const value = backend.getItem(key) || "";
        const savedAt = Number(/"savedAt":(\d+)/.exec(value)?.[1]) || 0;

        found.push({ key, size: key.length + value.length, savedAt });
    }

    found.sort((a, b) => a.savedAt - b.savedAt);

    regenerableIndex = {
        backend,
        entries: new Map(found.map(entry => [entry.key, entry.size])),
        total: found.reduce((sum, entry) => sum + entry.size, 0)
    };

    return regenerableIndex;
}

function forgetRegenerableEntry(key) {
    if (!regenerableIndex || !regenerableIndex.entries.has(key)) return;

    regenerableIndex.total -= regenerableIndex.entries.get(key);
    regenerableIndex.entries.delete(key);
}

function noteRegenerableEntry(key, size) {
    if (!regenerableIndex) return;

    forgetRegenerableEntry(key);
    regenerableIndex.entries.set(key, size);
    regenerableIndex.total += size;
}

/** Tamano que el indice cree que ocupan las copias de pantalla (pruebas). */
export function regenerableUsage() {
    const store = storage();
    if (!store) return { total: 0, entries: 0 };

    const index = regenerableIndexFor(store);
    return { total: index.total, entries: index.entries.size };
}

function writeRegenerableItem(store, key, value) {
    const index = regenerableIndexFor(store);
    const size = key.length + value.length;

    // No cabe ni sola: no se guarda. La pantalla funciona igual (se calcula), y
    // una version anterior de esa misma copia se quita para no servirla.
    if (size > REGENERABLE_BUDGET_CHARS) {
        if (index.entries.has(key)) {
            store.removeItem(key);
            forgetRegenerableEntry(key);
        }
        return;
    }

    // Una actualizacion libera lo que ocupaba su version anterior.
    const previous = index.entries.get(key) || 0;

    for (const [oldKey] of index.entries) {
        if (index.total - previous + size <= REGENERABLE_BUDGET_CHARS) break;
        if (oldKey === key) continue;

        store.removeItem(oldKey);
        forgetRegenerableEntry(oldKey);
    }

    try {
        store.setItem(key, value);
    } catch (error) {
        // No se sabe que quedo: se vuelve a medir en la proxima escritura.
        regenerableIndex = null;
        throw error;
    }

    noteRegenerableEntry(key, size);
}

function announceStorageFull(detail) {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    if (typeof CustomEvent !== "function") return;

    try {
        window.dispatchEvent(new CustomEvent(STORAGE_FULL_EVENT, { detail }));
    } catch {
        // Solo es un aviso.
    }
}

// Unica puerta de escritura al almacen. Con el navegador lleno, un DATO tiene
// prioridad sobre las copias de pantalla: se borran y se reintenta una vez. Si
// aun no cabe se lanza el error (nunca se descarta en silencio), con un texto
// que se pueda mostrar. Una copia de pantalla que no cabe solo falla: quien la
// escribe ya lo atrapa y la pantalla se calcula normal.
function writeItem(store, key, value) {
    if (String(key).startsWith(REGENERABLE_KEY_PREFIX)) {
        writeRegenerableItem(store, key, value);
        return;
    }

    try {
        store.setItem(key, value);
        return;
    } catch (error) {
        if (!isQuotaError(error) || String(key).startsWith(REGENERABLE_KEY_PREFIX)) {
            throw error;
        }
    }

    const freed = freeRegenerableSpace(store, key);

    try {
        store.setItem(key, value);
        announceStorageFull({ key, freed, saved: true });
    } catch (error) {
        announceStorageFull({ key, freed, saved: false });

        if (!isQuotaError(error)) throw error;

        const full = new Error(
            "El navegador de este computador no tiene espacio para guardar este cambio y no se guardo. " +
            "Cierra las otras pestanas de TurnoPlus, recarga la pagina y vuelve a intentarlo."
        );
        full.code = "storage-full";
        full.cause = error;
        throw full;
    }
}

function cloneFallback(fallback) {
    if (Array.isArray(fallback)) {
        return [...fallback];
    }

    if (fallback && typeof fallback === "object") {
        return { ...fallback };
    }

    return fallback;
}

// Caché de parseo. getJSON re-parseaba las MISMAS cadenas de localStorage
// millones de veces en el loop de render (datos de perfil, mapas de permisos por
// dia/perfil): JSON.parse era ~39% del CPU. Cacheamos `cadena cruda -> valor
// parseado` y devolvemos una COPIA SUPERFICIAL, que:
//  - evita el parse (copiar referencias es mucho mas barato que parsear),
//  - hace seguras las mutaciones de primer nivel (`data[k]=v; setJSON(k,data)`),
//    porque el clon no comparte el objeto raiz con la cache.
// El unico riesgo residual es mutar objetos ANIDADOS in-place (poco comun).
const PARSE_CACHE = new Map();
const PARSE_CACHE_LIMIT = 6000;

function shallowCloneParsed(value) {
    if (Array.isArray(value)) return value.slice();
    if (value && typeof value === "object") return { ...value };
    return value;
}

function parseJSON(raw, fallback) {
    if (raw === null || raw === undefined) {
        return cloneFallback(fallback);
    }

    if (typeof raw === "string") {
        const cached = PARSE_CACHE.get(raw);

        if (cached !== undefined) {
            return shallowCloneParsed(cached);
        }
    }

    try {
        const parsed = JSON.parse(raw);

        if (parsed == null) {
            return cloneFallback(fallback);
        }

        if (typeof raw === "string") {
            if (PARSE_CACHE.size >= PARSE_CACHE_LIMIT) {
                PARSE_CACHE.clear();
            }

            PARSE_CACHE.set(raw, parsed);
        }

        return shallowCloneParsed(parsed);
    } catch {
        return cloneFallback(fallback);
    }
}

export function isInternalKey(key) {
    const cleanKey = String(key || "");

    return (
        INTERNAL_KEYS.has(cleanKey) ||
        INTERNAL_KEY_PREFIXES.some(prefix =>
            cleanKey.startsWith(prefix)
        )
    );
}

function notifyPersistenceChanged(
    keys = [],
    action = "change",
    changes = {}
) {
    if (
        suppressChangeEvents ||
        typeof window === "undefined" ||
        !keys.length
    ) {
        return;
    }

    window.dispatchEvent(
        new CustomEvent("proturnos:persistenceChanged", {
            detail: {
                action,
                keys,
                changes
            }
        })
    );
}

// Ejecuta `fn` sin emitir eventos de persistencia (sin sync a Firebase ni
// re-render). Util para correr pruebas aisladas sobre localStorage. Soporta fn
// sincronica o async; siempre restaura el contador.
export async function runWithoutPersistenceEvents(fn) {
    suppressChangeEvents++;

    try {
        return await fn();
    } finally {
        suppressChangeEvents--;
    }
}

export function getRaw(key, fallback = null) {
    const store = storage();
    if (!store) return fallback;

    const value = store.getItem(key);
    return value === null ? fallback : value;
}

export function setRaw(key, value) {
    const store = storage();
    if (!store) return;

    const nextValue = String(value);
    const previousValue = store.getItem(key);

    writeItem(store, key, nextValue);

    if (previousValue !== nextValue) {
        notifyPersistenceChanged([key], "set", {
            [key]: {
                previous: previousValue,
                next: nextValue
            }
        });
    }
}

export function removeKey(key) {
    const store = storage();
    if (!store) return;

    const previousValue = store.getItem(key);
    const hadKey = previousValue !== null;

    store.removeItem(key);
    forgetRegenerableEntry(key);

    if (hadKey) {
        notifyPersistenceChanged([key], "remove", {
            [key]: {
                previous: previousValue,
                next: null,
                removed: true
            }
        });
    }
}

export function getJSON(key, fallback = {}) {
    return parseJSON(getRaw(key, null), fallback);
}

export function setJSON(key, value) {
    setRaw(key, JSON.stringify(value));
}

export function getNumber(key, fallback = 0) {
    const raw = getRaw(key, null);
    if (raw === null) return fallback;

    const value = Number(raw);

    return Number.isFinite(value) ? value : fallback;
}

export function listKeys(prefix = "") {
    const store = storage();
    if (!store) return [];

    const keys = [];

    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);

        if (key && (!prefix || key.startsWith(prefix))) {
            keys.push(key);
        }
    }

    return keys;
}

export function exportLocalSnapshot({
    includeInternal = false
} = {}) {
    const store = storage();
    if (!store) return {};

    return listKeys().reduce((snapshot, key) => {
        if (!includeInternal && isInternalKey(key)) {
            return snapshot;
        }

        snapshot[key] = store.getItem(key);
        return snapshot;
    }, {});
}

export function replaceLocalSnapshot(snapshot = {}, {
    includeInternal = false,
    silent = true
} = {}) {
    const store = storage();
    if (!store || !snapshot || typeof snapshot !== "object") return;

    const changedKeys = new Set();
    const snapshotEntries = Object.entries(snapshot)
        .filter(([key, value]) =>
            (includeInternal || !isInternalKey(key)) &&
            value !== null &&
            value !== undefined
        );
    const snapshotKeys = new Set(
        snapshotEntries.map(([key]) => key)
    );

    if (silent) {
        suppressChangeEvents++;
    }

    try {
        listKeys().forEach(key => {
            if (!includeInternal && isInternalKey(key)) return;
            if (snapshotKeys.has(key)) return;

            store.removeItem(key);
            changedKeys.add(key);
        });

        snapshotEntries.forEach(([key, value]) => {
            const nextValue = String(value);

            if (store.getItem(key) !== nextValue) {
                writeItem(store, key, nextValue);
                changedKeys.add(key);
            }
        });
    } finally {
        if (silent) {
            suppressChangeEvents--;
        }
    }

    if (!silent && changedKeys.size) {
        notifyPersistenceChanged([...changedKeys], "replace");
    }
}

export function replaceLocalSnapshotSubset(
    snapshot = {},
    belongsToSubset = () => false,
    { silent = true } = {}
) {
    const store = storage();
    if (!store || !snapshot || typeof snapshot !== "object") return;

    const entries = Object.entries(snapshot)
        .filter(([key, value]) =>
            !isInternalKey(key) &&
            belongsToSubset(key) &&
            value !== null &&
            value !== undefined
        );
    const nextKeys = new Set(entries.map(([key]) => key));
    const changedKeys = new Set();

    if (silent) suppressChangeEvents++;

    try {
        listKeys().forEach(key => {
            if (isInternalKey(key) || !belongsToSubset(key)) return;
            if (nextKeys.has(key)) return;

            store.removeItem(key);
            changedKeys.add(key);
        });

        entries.forEach(([key, value]) => {
            const nextValue = String(value);

            if (store.getItem(key) !== nextValue) {
                writeItem(store, key, nextValue);
                changedKeys.add(key);
            }
        });
    } finally {
        if (silent) suppressChangeEvents--;
    }

    if (!silent && changedKeys.size) {
        notifyPersistenceChanged([...changedKeys], "replace-subset");
    }
}

// Aplica un conjunto pequeño de claves sin reconstruir el snapshot local.
// `null` representa una eliminación (tombstone remoto).
export function applyLocalPatch(patch = {}, { silent = true } = {}) {
    const store = storage();
    if (!store || !patch || typeof patch !== "object") return [];

    const changedKeys = [];

    if (silent) suppressChangeEvents++;

    try {
        Object.entries(patch).forEach(([key, value]) => {
            if (isInternalKey(key)) return;

            if (value === null || value === undefined) {
                if (store.getItem(key) !== null) {
                    store.removeItem(key);
                    changedKeys.push(key);
                }
                return;
            }

            const nextValue = String(value);
            if (store.getItem(key) === nextValue) return;

            writeItem(store, key, nextValue);
            changedKeys.push(key);
        });
    } finally {
        if (silent) suppressChangeEvents--;
    }

    if (!silent && changedKeys.length) {
        notifyPersistenceChanged(changedKeys, "patch");
    }

    return changedKeys;
}

export function moveKey(oldKey, newKey) {
    const value = getRaw(oldKey, null);
    if (value === null) return;

    setRaw(newKey, value);
    removeKey(oldKey);
}
