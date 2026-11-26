// Entorno minimo para correr los modulos REALES de la app en Node, sin
// navegador ni Firebase: localStorage en memoria, una fecha fija y un azar
// determinista. Lo usan el generador de datos ficticios y la prueba de
// equivalencia, para que dos corridas den exactamente lo mismo.
//
// Hay que llamarlo ANTES de importar cualquier modulo de js/: varios guardan
// `new Date()` al cargarse (por ejemplo el mes que mira el calendario).

/** Lunes 16 de noviembre de 2026, 10:00 (hora local). */
export const FECHA_FIJA = Object.freeze({ year: 2026, month: 10, day: 16, hour: 10 });

export class MemoryStorage {
    constructor() { this.values = new Map(); }
    get length() { return this.values.size; }
    clear() { this.values.clear(); }
    getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
    key(index) { return [...this.values.keys()][index] ?? null; }
    removeItem(key) { this.values.delete(key); }
    setItem(key, value) { this.values.set(key, String(value)); }
}

// mulberry32: rapido, determinista y suficiente para elegir datos ficticios.
export function azarDeterminista(semilla = 20261116) {
    let a = semilla >>> 0;

    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Fija la fecha: `new Date()` y `Date.now()` arrancan en FECHA_FIJA.
 *
 * - Por omision el reloj AVANZA desde ahi (los temporizadores y las duraciones
 *   siguen funcionando): es lo que usa el banco en el navegador.
 * - Con `congelar` el reloj queda QUIETO, salvo un milisegundo por consulta para
 *   que los ids hechos con la hora no choquen: es lo que hace falta para que dos
 *   corridas del generador o de la equivalencia den el mismo texto.
 */
export function fijarFecha(fecha = FECHA_FIJA, scope = globalThis, { congelar = false } = {}) {
    const RealDate = scope.Date;
    const inicio = new RealDate(fecha.year, fecha.month, fecha.day, fecha.hour || 0, 0, 0).getTime();
    const desfase = inicio - RealDate.now();
    let tic = 0;
    const ahora = () => congelar ? inicio + tic++ : RealDate.now() + desfase;

    class FechaFija extends RealDate {
        constructor(...args) {
            if (args.length) super(...args);
            else super(ahora());
        }

        static now() {
            return ahora();
        }
    }

    FechaFija.UTC = RealDate.UTC;
    FechaFija.parse = RealDate.parse;
    scope.Date = FechaFija;

    return () => { scope.Date = RealDate; };
}

export function instalarEntornoNode({ fecha = FECHA_FIJA, semilla = 20261116, congelar = true } = {}) {
    const noopEl = {
        addEventListener() {}, removeEventListener() {}, appendChild() {},
        setAttribute() {}, removeAttribute() {}, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        click() {}, remove() {}, dataset: {}, querySelector: () => null,
        querySelectorAll: () => []
    };

    fijarFecha(fecha, globalThis, { congelar });
    Math.random = azarDeterminista(semilla);

    globalThis.localStorage = new MemoryStorage();
    globalThis.window = Object.assign(new EventTarget(), {
        location: { hostname: "localhost", href: "http://localhost/", search: "" },
        matchMedia: () => ({ matches: false, addEventListener() {} }),
        setTimeout: (...args) => setTimeout(...args),
        clearTimeout: id => clearTimeout(id),
        requestAnimationFrame: callback => setTimeout(callback, 0),
        localStorage: globalThis.localStorage
    });
    globalThis.CustomEvent ??= class CustomEvent extends Event {
        constructor(type, init = {}) { super(type); this.detail = init.detail; }
    };
    globalThis.document = {
        addEventListener() {}, removeEventListener() {},
        visibilityState: "hidden", hidden: true,
        body: noopEl, documentElement: noopEl,
        createElement: () => ({ ...noopEl }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
    };
    globalThis.alert = () => {};
    // Sin red: los feriados salen del estado sembrado (holidaysCache_<anio>).
    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });

    return globalThis.localStorage;
}
