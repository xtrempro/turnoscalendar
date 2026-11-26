// Un flush puede terminar sin lanzar un error y aun asi NO haber guardado
// (sin unidad activa, sin permiso o con entradas rechazadas).
export function requireConfirmedStateSave(result) {
    if (result?.flushed === true) return result;

    const error = new Error(
        "No se pudo confirmar el guardado en el servidor. " +
        "Los cambios siguen en este equipo: conserva el archivo y vuelve a intentar la carga."
    );
    error.code = "state-save-unconfirmed";
    error.reason = result?.reason || "missing-confirmation";
    throw error;
}
