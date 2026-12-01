// Cuando publicar a TODOS los enlazados (directorio de mensajes y candidatos de
// cambio de turno) y cuando solo a los tocados.
//
// La compatibilidad para cambios de turno (`compatibleWorkerUids`) depende de
// todos, asi que si cambia hay que republicar a todos. Para saberlo se compara
// una firma de sus insumos con la ultima CONFIRMADA. Esa firma vivia solo en
// memoria y empezaba vacia, asi que la primera edicion de cada sesion
// republicaba a todos (~90 documentos) aunque la verificacion del arranque
// acabara de probar que estaban al dia (diagnostico 2026-11-30).
//
// La verificacion puede confirmar la firma SOLO si:
//   - no quedo nada pendiente, o se repusieron con exito TODOS los pendientes
//     (2026-12-01: en produccion cada arranque reparaba 23 documentos y la
//     firma nunca llegaba a confirmarse);
//   - armo y comparo TODOS los documentos esperados (ninguno fallo);
//   - al terminar siguen la misma unidad, la misma sesion de sincronizacion y
//     la misma firma que al empezar (nada cambio mientras se esperaba).
// En cualquier otro caso no confirma nada y se conserva la reparacion completa.
// `repairs` cuenta las veces que una publicacion fallida invalido la firma: si
// cambia mientras se espera, la confirmacion ya no corresponde.

/**
 * @returns {string} la firma a confirmar, o "" si no se puede confirmar.
 */
export function confirmableVerifiedSignature({
    before = {},
    after = {},
    expectedCount = 0,
    checkedCount = 0,
    failedCount = 0,
    pendingCount = 0,
    repairedCount = 0
} = {}) {
    if (!before.signature) return "";
    // Con pendientes, solo si se repusieron TODOS (y el envio salio bien: quien
    // llama solo pasa repairedCount despues de un envio sin error).
    if (pendingCount !== 0 && repairedCount !== pendingCount) return "";
    if (failedCount !== 0) return "";
    if (!(expectedCount > 0) || checkedCount !== expectedCount) return "";
    if (!before.workspaceId || before.workspaceId !== after.workspaceId) return "";
    if (before.generation !== after.generation) return "";
    if ((before.repairs || 0) !== (after.repairs || 0)) return "";
    if (before.signature !== after.signature) return "";

    return before.signature;
}

/**
 * Que hacer con la firma confirmada despues de una PUBLICACION (2026-11-30).
 *
 * Solo una publicacion COMPLETA (a todos los enlazados) puede confirmar, y solo
 * si preparo y envio TODOS los documentos esperados y al terminar siguen la
 * misma unidad, sesion, firma y nadie pidio reparar mientras tanto.
 *
 * Si algo fallo (un trabajador que no se pudo armar, o el envio), la firma se
 * INVALIDA: la proxima publicacion vuelve a ser completa y repara. Eso vale
 * tambien para una publicacion dirigida: el documento que no llego tiene que
 * volver a salir aunque la compatibilidad no haya cambiado.
 *
 * @returns {{ confirm: string, invalidate: boolean }}
 */
export function settlePublishedSignature({
    before = {},
    after = {},
    fullPublish = false,
    expectedCount = 0,
    preparedCount = 0,
    sent = false
} = {}) {
    const failed = !sent || preparedCount !== expectedCount;

    if (failed) return { confirm: "", invalidate: true };
    if (!fullPublish) return { confirm: "", invalidate: false };

    return {
        confirm: confirmableVerifiedSignature({
            before,
            after,
            expectedCount,
            checkedCount: preparedCount
        }),
        invalidate: false
    };
}

/**
 * A quien publicar.
 * @returns {{ compatibilityChanged: boolean, wanted: Set<string>|null }}
 *   `wanted` null = a todos.
 */
export function linkedDocsPublishScope({
    signature = "",
    confirmedSignature = "",
    targetNames = null,
    normalize = value => String(value || "")
} = {}) {
    const compatibilityChanged = signature !== confirmedSignature;
    const wanted = targetNames?.size && !compatibilityChanged
        ? new Set([...targetNames].map(normalize))
        : null;

    return { compatibilityChanged, wanted };
}
