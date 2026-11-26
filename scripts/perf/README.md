# Banco de rendimiento y prueba de equivalencia

Etapa 0 de la auditoría de rendimiento (`reports/auditoria-rendimiento-2026-11-21.md`).
Sirve para medir antes y después de cada cambio de rendimiento, y para
asegurar que ese cambio **no altera ningún resultado**.

Todo corre en este computador, con **datos ficticios**. No toca Firebase ni
ningún dato real, y no corre en GitHub Actions. Las salidas van a `.tools/perf/`,
que git ignora y nunca se publica.

## Los tres comandos

| Comando | Para qué | Tiempo aprox. |
|---|---|---|
| `npm run perf:equivalencia` | Compara, cifra por cifra, lo que calculan los motores con la foto de referencia. **Debe decir IDÉNTICA** antes de desplegar un cambio de rendimiento. | 5 min |
| `npm run perf:banco` | Mide el recorrido completo (CPU ×4, 3 corridas, medianas). | 25–40 min |
| `npm run perf:comparar -- <antes> <después>` | Tabla antes/después de dos mediciones. | instantáneo |

### Flujo para un cambio de rendimiento

1. **Antes de tocar nada**, sobre el código actual, mide la línea base:
   `npm run perf:banco -- --etiqueta antes --textos`
2. Haz el cambio.
3. Comprueba que los cálculos no cambiaron: `npm run perf:equivalencia`.
4. Vuelve a medir: `npm run perf:banco -- --etiqueta despues --textos`.
5. Compara: `npm run perf:comparar -- antes despues`. Con `--textos`, además avisa
   si alguna vista muestra un texto distinto.

## Archivos

- **`entorno-node.mjs`.** Entorno mínimo para correr los módulos reales de `js/` en Node:
  - `localStorage` en memoria;
  - **fecha fija** (lunes 16-11-2026, 10:00);
  - azar determinista.
- **`datos-ficticios.mjs`.** El estado de una unidad grande inventada, armado con las propias funciones de la app, así que el formato es el real. Es determinista: dos corridas dan el mismo texto. Contiene:
  - 84 trabajadores con 3er turno, 4to turno, diurnos, reemplazos y honorarios;
  - un año de historia y dos meses hacia adelante;
  - feriados legales, administrativos, compensatorios, licencias e injustificadas;
  - coberturas, horas extra con motivo y préstamos de otra unidad;
  - contratos de reemplazo con días excluidos;
  - cambios de tipo de contrato, incluidos dos que cambian **al día siguiente** de la fecha fija;
  - ediciones directas del calendario;
  - marcajes con atrasos y salidas sin marcar;
  - una bitácora de tamaño real.
- **`equivalencia.mjs`** y **`foto-referencia.json`.** La foto de lo que la app **calcula**:
  - turnos día a día;
  - horas del mes, con y sin bloqueos;
  - honorarios;
  - Anexo 2;
  - ausentes sin cubrir;
  - Brecha.

  Cubre cada trabajador y cada mes de nov-2025 a ene-2027.
- **`construir-banco.mjs`.** Arma en `.tools/perf/sitio/` el **mismo bundle que `build.mjs`**, con la ofuscación selectiva de los motores. La única diferencia es que Firebase va apagado. Con `--sin-ofuscar`, el bundle sale sin ofuscar.
- **`banco.mjs`.** Recorre la app en Edge headless. Por escenario mide tres cosas:
  - **respuesta:** del clic a que el navegador puede pintar;
  - **terminada:** la última tarea larga antes de 8 s de quietud;
  - **CPU:** la suma de tareas largas.

  Opciones: `--cpu`, `--corridas`, `--etiqueta`, `--quietud`, `--textos`, `--sin-construir`, `--sin-ofuscar`.
- **`comparar.mjs`.** Compara dos resultados.
- **`medicion-produccion.js`.** Fragmento de solo lectura para medir en producción (ver abajo).

### Por qué "terminada" espera 8 segundos

La app posterga parte de su trabajo hasta 4 s sin actividad del usuario
(`TIMELINE_METRICS_USER_QUIET_MS` en `js/timeline.js`). Con una espera menor, ese
trabajo se atribuye al escenario siguiente. En la auditoría pasó: con 3 s salió
una "regresión" que no existía. Si se agrega otro temporizador de más de 8 s,
hay que subir `--quietud`.

### Cuándo actualizar la foto de referencia

**Solo** cuando un cambio modifica a propósito lo que la app calcula (una regla
de negocio nueva, una corrección de horas). En ese caso hay que generarla con
`node scripts/perf/equivalencia.mjs --actualizar` y explicar la diferencia en el
commit. **Un cambio de rendimiento nunca debe necesitarlo.**

La foto depende de la zona horaria del equipo (America/Santiago).

## Medir en producción (solo lectura)

Lee lo que el monitor `TurnoPlusPerf` ya registra y los **tamaños** de
`localStorage`. No escribe nada, no envía nada a ningún servidor y no incluye
nombres ni contenido: de cada clave sale solo su prefijo (`data`, `replacements`…)
y su largo.

1. En el PC de supervisión, abre `https://www.turnoplus.cl/?perf=1`. Si la red del hospital bloquea ese dominio, usa `https://calendarioturnos-7c4d9.web.app/?perf=1`, que es el mismo sitio.
2. Espera a que cargue la unidad y usa la app 2 o 3 minutos como siempre: Inicio, Turnos (cambia de mes una vez), HHEE, Calendario Mensual.
3. Abre la consola (F12 > Consola). Pega el contenido de `medicion-produccion.js` y presiona Enter. El resumen queda copiado al portapapeles.
4. Pégalo en el chat. Indica también **cuántas pestañas de TurnoPlus** sueles tener abiertas.

Para la carga en frío por red (pestaña **Red** / Network):

1. Marca "Deshabilitar caché" y escribe `firestore` en el filtro.
2. Recarga y espera a que termine de cargar.
3. Anota los dos números de la barra inferior: transferido y tiempo hasta "Finish".
4. Haz lo mismo con el filtro `app-`, que es el bundle.

El monitor se apaga solo al abrir la app sin `?perf=1`.
