// Que turno puede ir el DIA SIGUIENTE a un 24h (o, visto al reves, que turno
// del dia siguiente deja poner un 24h).
//
// Por omision nada que empiece de dia: un 24 termina a las 08:00 del dia
// siguiente. La unidad puede habilitar dos excepciones en Ajustes > Reglas de
// turnos:
//   - allowDiurnoAfterTwentyFour: solo el Diurno.
//   - allowLongAfterTwentyFour: Larga o D+N (y tambien el Diurno, que es mas
//     corto: permitir la Larga y negar el Diurno no tendria sentido).
// Otro 24 pegado a un 24 sigue prohibido siempre.
//
// Una sola regla para todos los que la aplican (turnEngine, replacementCandidates
// y swaps): antes cada uno repetia la excepcion del Diurno por su cuenta.
//
// Sin DOM: viaja al motor del servidor.

import { TURNO } from "./constants.js";

export function turnoPermitidoTras24(turno, config = {}) {
    const state = Number(turno) || TURNO.LIBRE;
    const larga = config.allowLongAfterTwentyFour === true;

    if (state === TURNO.DIURNO) {
        return larga || config.allowDiurnoAfterTwentyFour === true;
    }

    return larga && (state === TURNO.LARGA || state === TURNO.DIURNO_NOCHE);
}

const EMPIEZA_DE_DIA = [TURNO.LARGA, TURNO.TURNO24, TURNO.DIURNO, TURNO.DIURNO_NOCHE];
const TERMINA_DE_NOCHE = [TURNO.NOCHE, TURNO.TURNO24, TURNO.DIURNO_NOCHE];

/**
 * Choca `turno` con un 24 pegado (el dia anterior o el siguiente)? Devuelve ""
 * si no choca, o "adyacente-24-antes" / "adyacente-24-despues" / "diurno-post-24".
 *
 * Es la misma regla de adyacencia que turnEngine.motivoTurno24, pero con los
 * vecinos dados: "Mover turno" los calcula sin el turno que sale del origen, y
 * por eso no puede usar el estado real del calendario.
 */
export function motivoAdyacencia24(turno, anterior, siguiente, config = {}) {
    const candidate = Number(turno) || TURNO.LIBRE;
    const prev = Number(anterior) || TURNO.LIBRE;
    const next = Number(siguiente) || TURNO.LIBRE;

    if (!candidate) return "";

    if (candidate === TURNO.TURNO24) {
        if (EMPIEZA_DE_DIA.includes(next) && !turnoPermitidoTras24(next, config)) {
            return next === TURNO.DIURNO ? "diurno-post-24" : "adyacente-24-despues";
        }

        if (TERMINA_DE_NOCHE.includes(prev)) return "adyacente-24-antes";
    }

    if (next === TURNO.TURNO24 && TERMINA_DE_NOCHE.includes(candidate)) {
        return "adyacente-24-despues";
    }

    if (
        prev === TURNO.TURNO24 &&
        EMPIEZA_DE_DIA.includes(candidate) &&
        !turnoPermitidoTras24(candidate, config)
    ) {
        return candidate === TURNO.DIURNO ? "diurno-post-24" : "adyacente-24-antes";
    }

    return "";
}
