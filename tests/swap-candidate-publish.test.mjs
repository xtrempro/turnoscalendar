// Regresion: al retirar el pipeline hot legacy se perdio la publicacion de dos
// docs livianos por trabajador enlazado — workerMessageDirectory (listado de
// Mensajes) y workerSwapCandidates (compatibilidad de cambio de turno). Sin ellos,
// el trabajador no aparecia en Mensajes y compatibleWorkerUids quedaba vacio. Se
// restauro en publishLinkedWorkerDocs (bootstrap + cada publicacion).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const src = await readFile(new URL("../js/workerAppDataSync.js", import.meta.url), "utf8");
// Los constructores de los dos documentos ya no viven en el cliente: se
// comparten con la Cloud Function que ahora los publica, para no tener que
// cablear cada campo nuevo en dos sitios.
const compartido = await readFile(new URL("../js/serverLinkedDocs.js", import.meta.url), "utf8");

function grabFrom(source, name) {
  let start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `no se encontro ${name}`);
  if (source.slice(start - 6, start) === "async ") start -= 6;
  if (source.slice(start - 7, start) === "export ") start -= 7;
  let paren = 0, i = source.indexOf("(", start);
  for (; i < source.length; i += 1) { if (source[i] === "(") paren++; else if (source[i] === ")") { paren--; if (!paren) { i++; break; } } }
  let depth = 0;
  for (let j = source.indexOf("{", i); j < source.length; j += 1) {
    if (source[j] === "{") depth += 1;
    else if (source[j] === "}") { depth -= 1; if (!depth) return source.slice(start, j + 1); }
  }
  throw new Error(`sin cierre: ${name}`);
}

const grab = (name) => grabFrom(src, name);

test("publishLinkedWorkerDocs publica directorio de mensajes Y candidato por enlazado", () => {
  const fn = grab("publishLinkedWorkerDocsNow");
  assert.match(fn, /getWorkerAppLinkList\(\)\s*\n?\s*\.map\(link => \(\{ link, profile: findProfileForLink\(link, profiles\) \}\)\)/);
  // Directorio de mensajes.
  assert.match(fn, /collection: "workerMessageDirectory",[\s\S]{0,120}payload: buildWorkerMessageDirectoryPayload\(/);
  // Candidato de cambio de turno.
  assert.match(fn, /collection: "workerSwapCandidates",[\s\S]{0,120}payload: buildSwapCandidatePayload\(/);
  // El universo de compatibilidad va deduplicado.
  assert.match(fn, /primaryProfiles,\s*\n/);
  // Y el armador compartido resuelve lo mismo del lado servidor.
  assert.match(compartido, /findProfileForLink\(link, profiles\)/);
});

// Publicarlos de a uno costaba ~132 `setDoc` y mas de 60 s por una sola edicion
// de turno, y terminaba en `resource-exhausted: Write stream exhausted maximum
// allowed queued writes`. Tienen que viajar agrupados.
test("los docs de los enlazados se envian por lotes, no de a uno", () => {
  const fn = grab("publishLinkedWorkerDocsNow");
  assert.match(fn, /await commitWorkerDocBatches\(documentsToSend, workspace\.id\)/);
  assert.doesNotMatch(fn, /await writeWorker/);

  const commit = grab("commitWorkerDocBatches");
  assert.match(commit, /firestoreModule\.writeBatch\(db\)/);
  assert.match(commit, /offset \+= WORKER_DOC_BATCH_SIZE/);
  // Son documentos derivados y de propiedad completa del publicador. Deben
  // reemplazarse para retirar campos viejos que, con merge, quedaban eternos.
  assert.doesNotMatch(commit, /\{ merge: true \}/);
  // Se cede el hilo entre lotes, nunca por documento.
  assert.match(commit, /waitWorkerAppIdle\(/);
});

// Se llama con `void` desde dos sitios y la corrida tarda segundos: dos
// ediciones seguidas dejaban dos bucles escribiendo a la vez.
test("no puede haber dos publicaciones de enlazados a la vez", () => {
  const fn = grab("publishLinkedWorkerDocs");
  assert.match(fn, /if \(linkedWorkerDocsRun\)/);
  // Una edicion durante la corrida no se descarta: se repite al terminar.
  assert.match(fn, /linkedWorkerDocsRerun = true/);
  assert.match(fn, /while \(linkedWorkerDocsRerun\)/);
  assert.match(fn, /finally \{[\s\S]{0,160}linkedWorkerDocsRun = null/);
});

test("dedup por perfil: conserva el enlace mas reciente y retira los duplicados", () => {
  const fn = grab("publishLinkedWorkerDocsNow");
  // Agrupa por perfil eligiendo el mas reciente.
  // La seleccion vive en serverLinkedDocs.selectPrimaryLinkedProfiles, la
  // MISMA que usa la verificacion: asi sus firmas se pueden comparar.
  assert.match(fn, /selectPrimaryLinkedProfiles\(linkedProfiles, workerLinkRecency\)/);
  assert.match(fn, /duplicates\s*\} = selectPrimaryLinkedProfiles/);
  assert.match(fn, /retireDuplicateWorkerLinkDocs\(item\.link\.uid, workspace\.id\)/);

  const retire = grab("retireDuplicateWorkerLinkDocs");
  assert.match(retire, /"workerMessageDirectory", uid/);
  assert.match(retire, /status: "unlinked"/);
  assert.match(retire, /"workerSwapCandidates", uid/);
  assert.match(retire, /status: "inactive"/);
});

test("se dispara en el arranque (primer snapshot) y en cada publicacion", () => {
  // En el arranque tambien se republica la programacion del workspace, para
  // que un documento publicado con el formato anterior se corrija solo, sin
  // obligar al supervisor a editar el tablero.
  // Desde que los publica la Cloud Function, el arranque ya no reescribe los
  // 132 documentos: comprueba y repone SOLO lo que falte. Sigue siendo la red de
  // reparacion que motivo este bootstrap, pero en regimen normal no escribe.
  assert.match(
    src,
    /if \(initial\) \{\s*\n\s*void verifyLinkedWorkerDocs\(\);[\s\S]{0,700}void publishSharedScheduleNow\(\);\s*\n\s*return;\s*\n\s*\}/
  );
  // El arranque publica a TODOS (sin objetivos); la publicacion caliente solo a
  // los perfiles tocados. Republicar los 66 enlazados por editar un turno
  // costaba ~132 documentos y tumbaba el stream de escritura.
  assert.match(grab("publishHotNow"), /void publishLinkedWorkerDocs\(dirtyNames\);/);
  assert.match(grab("publishHotNow"), /void publishSharedScheduleNow\(\);/);
});

test("solo se republica a quien cambio, salvo que cambie la compatibilidad", async () => {
  const fn = grab("publishLinkedWorkerDocsNow");
  // El universo para compatibleWorkerUids sigue siendo TODOS...
  assert.match(fn, /computeCompatibilityLists\(primaryProfiles\)/);
  assert.match(fn, /swapCompatibilitySignature\(\s*workspace,\s*primaryProfiles,\s*compatibilityLists\s*\)/);
  // La lista que se firmo es la que va en el documento.
  assert.match(fn, /compatibilityLists\.get\(item\.link\.uid\)/);
  assert.match(fn, /payload: buildSwapCandidatePayload\([\s\S]{0,400}primaryProfiles/);
  // ...pero solo se escriben los objetivos.
  assert.match(fn, /const targets = wanted/);
  assert.match(fn, /documents\.push/);
  assert.match(fn, /targets\.forEach/);
  // Sin objetivos, o si la compatibilidad cambio, se publica completo. La
  // decision vive en linkedDocsSignature.js (probada en
  // linked-docs-signature.test.mjs) y se compara con la ultima firma CONFIRMADA.
  assert.match(fn, /linkedDocsPublishScope\(\{[\s\S]{0,120}confirmedSignature: lastSwapCompatibilitySignature/);
  const firmaModulo = await readFile(new URL("../js/linkedDocsSignature.js", import.meta.url), "utf8");
  assert.match(firmaModulo, /targetNames\?\.size && !compatibilityChanged/);

  // La firma cubre el RESULTADO de canSwapProfiles (las listas de compatibles),
  // ademas de la config y los datos del perfil (probado con el motor real en
  // firma-compatibilidad-real.test.mjs).
  const firma = grab("swapCompatibilitySignature");
  assert.match(firma, /compatibilityLists\.get\(item\.link\.uid\)/);
  assert.match(grab("computeCompatibilityLists"), /compatibleWorkerUidsFor\(/);
  ["estamento", "profession", "getRotativa", "allowSwaps"].forEach(campo => {
    assert.match(firma, new RegExp(campo), `la firma ignora ${campo}`);
  });

  // Y solo se da por cubierta si una publicacion completa preparo y envio todo
  // (el flujo real se ejecuta en linked-docs-publish-flow.test.mjs).
  assert.match(
    fn,
    /await commitWorkerDocBatches\([\s\S]{0,800}settlePublishedSignature\(\{/
  );
  assert.doesNotMatch(fn, /lastSwapCompatibilitySignature = signature/);
});

test("buildSwapCandidatePayload sigue publicando compatibilidad y la config del 24", () => {
  const fn = grabFrom(compartido, "buildSwapCandidatePayload");
  assert.match(fn, /compatibleWorkerUids/);
  assert.match(fn, /compatibleWorkerUidsFor\(link, profile, linkedProfiles\)/);
  assert.match(grabFrom(compartido, "compatibleWorkerUidsFor"), /canSwapProfiles\(profile\.name, item\.profile\.name\)/);
  assert.match(fn, /allowTwentyFourHourShifts:\s*\n\s*turnChange\.allowTwentyFourHourShifts !== false/);
});

test("buildWorkerMessageDirectoryPayload arma el doc del directorio", () => {
  const fn = grabFrom(compartido, "buildWorkerMessageDirectoryPayload");
  assert.match(fn, /uid/);
  assert.match(fn, /profileName/);
});
