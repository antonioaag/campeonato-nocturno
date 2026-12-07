# Campeonato Nocturno 2026 — guía para Claude

App de gestión de un campeonato de fútbol amateur: fixture, resultados, tabla de
posiciones, eliminatorias y sanciones. Backend Node/Express, frontend en un solo
HTML (`public/index.html`) con Tailwind.

**Tailwind se compila, no viene de un CDN.** `public/styles.css` está versionado y
es lo único que se sirve; el CSP de `server/server.js` bloquea cualquier CDN. El
deploy NO compila nada: Render solo corre `npm start`. Por lo tanto, **si tocas
una clase de Tailwind en el HTML tienes que correr `npm run build:css` y
versionar el `styles.css` resultante**, o la clase sencillamente no existirá en
producción y el elemento quedará con los estilos por defecto del navegador.
Esto ya rompió la tabla de partidos una vez: `w-10` no estaba compilada, los
inputs del marcador cayeron a 180px y se apilaron.

## Infraestructura (leer antes de opinar sobre la arquitectura)

- **Producción:** https://campeonato-nocturno.onrender.com (sin sufijos en el nombre).
- **Hosting:** Render, despliega solo al hacer `git push` a `main`.
- **Base de datos: Turso** (libSQL en la nube), NO SQLite local. Ver `server/db.js`:
  si existe `TURSO_DATABASE_URL` usa Turso, si no cae a `data/campeonato.db`.
  Turso ya resuelve nube, réplicas y backups — **no proponer migrar a otro
  hosting o motor de base de datos** salvo que el usuario lo pida.
- **El `.env` local apunta a la base de PRODUCCIÓN.** Correr `npm start` en la
  máquina del usuario lee y escribe datos reales del campeonato.
- El disco de Render es efímero: `data/` se borra en cada deploy. Por eso
  `JWT_SECRET` va en variables de entorno, no en disco.

### Probar sin tocar producción

```bash
TURSO_DATABASE_URL= TURSO_AUTH_TOKEN= PORT=3100 ADMIN_PASSWORD=testpass123 JWT_SECRET=fijo123 node server/server.js
```

Levanta en el puerto 3100 con una base local que se auto-siembra con los equipos
y el fixture completo. Al terminar, borrar `data/campeonato.db*`.

## Estructura

```
server/
  server.js         monta las rutas y sirve public/
  db.js             conexión (Turso o local) + migraciones idempotentes en init()
  auth.js           JWT. requireAuth / requireAdmin / authOpcional
  series.js         catálogo de series y sus grupos
  tablas.js         cálculo de posiciones y de clasificados
  playoffs.js       siembra y cruces de la eliminación directa
  resoluciones.js   sanciones -> ajustes sobre la tabla
  walkover.js       regla del WO: 3-0, descalificación y qué pasa con el resto
  configuracion.js  ajustes clave/valor que el admin cambia sin deploy
  fixtureGenerator.js  round robin
  routes/           una por recurso
public/index.html   TODO el frontend (HTML + CSS + JS en un archivo)
```

## Reglas del campeonato (definidas por la asociación, no inventar)

- **Series:** `ADULTO` (grupos A de 7 equipos y B de 6) y `SENIOR` (grupos 1, 2 y 3, de 4).
- **Clasificación a cuartos:**
  - ADULTO: los 4 primeros de cada grupo. Cruce cruzado: 1ºA-4ºB, 2ºB-3ºA, 1ºB-4ºA, 2ºA-3ºB.
  - SENIOR: 2 primeros de cada grupo + 2 mejores terceros. Ranking global de los 8
    (líderes 1-3, segundos 4-6, terceros 7-8) y cruce 1v8, 2v7, 3v6, 4v5.
- **Eliminatorias a partido único.** Si empatan, se define por penales
  (`penales_local` / `penales_visita`), conservando el marcador de los 90 minutos.
- **Desempate en la tabla:** puntos, diferencia de gol, goles a favor, goles en
  contra (menos es mejor), alfabético.
- **WO (walkover):** el equipo que no se presenta, o llega sin la base mínima de
  jugadores, pierde 3-0 y queda **descalificado del campeonato**. Deja de contar
  para la clasificación aunque fuera puntero, y los que venían detrás corren un
  puesto. Con él fuera, el resto de sus partidos se resuelve según cuántos
  partidos alcanzó a jugar de verdad (un aplazado no cuenta hasta que se juega).
  El corte lo fija la asociación **grupo por grupo** y no sale de una fórmula:

  | Serie y grupo | Partidos por equipo | Corte |
  |---|---|---|
  | Adulto A (7 equipos, con libre) | 6 | 3 |
  | Adulto B (6 equipos) | 5 | 2 |
  | Senior 1, 2 y 3 (4 equipos) | 3 | 2 |

  - Jugó el corte o más: lo jugado queda firme y los rivales que todavía no lo
    enfrentaban ganan 1-0.
  - Jugó menos: se anulan todos sus partidos y nadie recibe puntos por haberlo
    enfrentado, porque con tan pocas fechas repartiría ventajas según a quién le
    tocó enfrentarlo antes.

  El 3-0 del partido del WO no se toca en ninguno de los dos casos: el equipo
  que sí fue a la cancha no pierde lo que ganó ahí. Por ahora el WO solo se
  registra en fase de grupos; en una llave de eliminatorias se homologa el
  partido a mano.

## Multi-campeonato (Asociación Liga Dávila)

La portada lista los campeonatos de la asociación; cada uno se abre en
`#campeonato/<id>`. El front manda el campeonato en la cabecera
`X-Campeonato-Id` y el backend lo resuelve con `campeonatoDeLaPeticion`
(`server/campeonatos.js`). **Todo filtro por `serie` va también por
campeonato**: SENIOR existe en el Nocturno 2026 y en Clausura 2026.
`partidos` y `byes` no guardan el campeonato: se filtra por el equipo
(`DEL_CAMPEONATO`).

- Un campeonato finalizado es de solo lectura (`exigirEditable` en cada escritura) y siempre público.
- Uno en curso nace oculto (`campeonato_<id>_publico`): para quien no es admin, responde 404.
- `campeonatos.formato`: `cuartos` (Nocturno 2026, reglas de arriba) o `semis` (Liga Dávila).
- `campeonato_<id>_fechas_visibles`: hasta qué fecha de la fase de grupos ve el
  público el fixture (vacío = todas). El filtro es del servidor en `/partidos`
  y `/partidos/libres`; el admin ve siempre todo. Se publica semana a semana
  desde el selector de la pestaña Partidos.
- Pestaña Partidos (solo admin): "Resultados para redes y respaldo". Genera
  las imágenes de una fecha (resultados de todas las series + tabla de cada
  serie al cierre de esa fecha, 1080×1920) dibujándolas en `<canvas>` en el
  navegador, y descarga el respaldo del campeonato (Excel y JSON). Datos en
  `server/routes/reportes.js`. Las sanciones solo salen en la imagen si su
  registro está publicado.
- Un partido es de su fecha del fixture (`partidos.fecha`) pero se puede jugar
  en el fin de semana de otra (adelantado). La "jornada" de cada partido sale
  del día en que se juega (`server/jornadas.js`: cada día pertenece a la fecha
  que más partidos juega ese día) y es la que usan las fechas publicadas,
  "Esta fecha", la hoja de resultados y la tabla al cierre de una fecha. En
  `clausura-2026-horarios.json` se marca con `seJuegaEnFecha`.

### Clausura 2026 (formato `semis`)

- Series SUB13, SUB15, SUB17, SENIOR, SEGUNDA_ADULTO, PRIMERA_ADULTO, cada una en grupo único (`grupo = 'U'`).
- Cada equipo juega **6 partidos en 7 fechas y queda libre una**. No es todos
  contra todos. El fixture vigente está en `fixtures/clausura-2026.json` y los
  horarios en `fixtures/clausura-2026-horarios.json` (se cargan con
  `reemplazar-fixture-clausura-2026.js` y `programar-horarios-clausura-2026.js`).
- Cada fecha va de viernes a domingo, con la grilla del estadio: viernes
  Sub-17, Segunda y Primera; sábado Sub-15/Sub-17 en la mañana, Seniors de 15
  a 19 h, Segunda y Primera; domingo Sub-13 en la mañana y Segunda y Primera en
  la tarde. Se busca que un mismo par de clubes juegue seguido (Segunda y
  Primera, Sub-15 y Sub-17) y que ningún club tenga libres en fechas seguidas.
- Los 4 primeros van a semifinales (1º-4º, 2º-3º) y después la final, a
  partido único con penales. Mismo puntaje y desempate que arriba.
  `node analisis-clasificacion.js` (solo lee) dice por serie quién ya está
  clasificado, eliminado o en carrera, recorriendo todos los resultados
  posibles de lo que falta; `--retirados "SERIE:CLUB;..."` simula retiros
  aún no registrados con la regla de la mitad. Para cada partido que falta dice si
  decide quién clasifica, si solo cambia el orden (los cruces de semifinal)
  o si no cambia nada.
- WO: el reglamento de la liga no descalifica (art. 57: 2 seguidos o 3 por
  rueda bajan de serie; pendiente). Mientras tanto el WO automático está
  bloqueado en este formato y el partido se homologa a mano.
- Edades 2026 (confirmadas por la asociación, `server/series.js`): Sub-13
  nacidos en 2013 o después; Sub-15 en 2011 o después; Sub-17 en 2008 o
  después **y solo hasta cumplir 18**: desde ese día pasa a adultos con oficio
  del club. Adultos desde 18; Seniors desde 40 años **cumplidos** (edad exacta,
  no por año); el paso de adultos a Seniors también se informa por oficio.
  `informe-jugadores.js` lista ambos cambios en la hoja "Oficios de cambio".
- Acuerdos de asamblea: carnet vencido se acepta hasta 1 año; en Sub-17,
  además de los 5 inscritos por serie, se pueden reponer los jugadores que
  suban a adultos.

## Jugadores: carga de listas (pegada o desde foto)

- **Forma principal (gratis):** el admin pega la lista en la pestaña Jugadores
  (`Nombre;RUT;Fecha`, o columnas de Excel; una línea `Equipo: PLATENSE
  Sub-13` elige el equipo). El usuario prefiere no pagar la API: las fotos se
  transcriben en el chat con Claude Code y él pega el texto. `POST
  /jugadores/validar` calcula los avisos antes de guardar.
- **Carga por script (cuando el usuario pide "ingresar" las fotos):** se
  transcriben a `data/listas/<club>-<año>.json` (no versionado: trae RUT) y se
  corre `node cargar-listas.js <archivo>` (simula) y luego con `--aplicar`
  (escribe en producción; antes `node backup-bd.js`). Reglas acordadas: un
  jugador una sola vez por club, gana la lista de fecha de ingreso más
  reciente; planillas marcadas 2026 → 14/04/2026, 2025 o sin año → 01/10/2025;
  filas tapadas con corrector o en dos series con la misma fecha se cargan
  marcadas "a revisar". Una lista con `"inscripcionAdicional": true` inscribe a sus
  jugadores en esa serie además de la suya (Seniors que también se inscriben
  en Segunda para jugar en adultos, acuerdo de la asociación). El informe queda en `data/listas/<club>-<año>-informe.txt`.
  La validación es la misma de la API (`server/inscripcion.js`).
- **Opcional, de pago:** si hay `ANTHROPIC_API_KEY`, aparece además "Leer
  fotos". El admin sube fotos de las planillas impresas. El
  servidor las lee con Claude (`server/lectorPlanillas.js`, modelo
  `claude-opus-5-5`) y devuelve una vista previa editable: no se guarda nada
  hasta que el admin confirma club, serie y filas (`POST /jugadores/lote`).
- Requiere la variable de entorno `ANTHROPIC_API_KEY` en Render. Sin ella la
  ruta `/jugadores/leer-foto` responde 503 y el resto de la app sigue igual.
- RUT inválido, fecha ilegible, edad fuera de la serie o lectura dudosa **no
  rechazan la fila**: se guarda con `jugadores.revisar = 1` y el motivo en
  `motivo_revision`, para corregirla después. El alta manual y el CSV siguen
  rechazando como antes.
- Quien sube la lista escribe su **fecha de ingreso** (obligatoria, no futura),
  que queda en `jugadores.fecha_ingreso` y es la base del control de pases.
  Volver a subir una lista no pisa la fecha de un jugador que ya la tenía; se
  corrige a mano desde la tabla (solo admin).
- **Documentos extranjeros** (pasaporte, DNI: llevan letras o son un número
  largo sin guion) son válidos para la asociación: no se marcan como RUT
  inválido y se guardan tal cual (`esDocumentoExtranjero` en `server/rut.js`;
  antes `limpiarRut` les borraba las letras).
- `node buscar-jugador.js <nombre o RUT>` (solo lee) busca en todos los
  campeonatos por nombre aproximado (Caldera ~ Calderón) o por RUT: para
  ubicar a un jugador mal escrito en un informe arbitral.
- `node informe-jugadores.js` (solo lee) arma `informes/jugadores-<fecha>.xlsx`
  (no versionado): mismo documento en otro club o en otra serie, mismo nombre
  con distinto documento, RUT inválido, extranjeros, observaciones de la
  carga y jugadores de clubes sancionados inscritos en otro club. También deja
  `informes/consultas-<fecha>/`: un Excel por club con cada caso, lo que se
  le pide al club y una columna para su respuesta.
- **Club sancionado** (José Pistono, hasta agosto 2027): sus listas no se
  inscriben. Se transcriben a `data/listas/<club>-registro.json` con
  `"registroSinInscripcion": true` (cargar-listas.js las rechaza) y se cruzan
  con `node cruzar-registro.js <archivo>` (solo lee) para detectar si alguno
  se inscribe en otro club: según ANFA art. 203 eso requiere autorización del
  directorio.
- `node quitar-equipo.js "CLUB" SERIE` (simula; `--aplicar` borra) da de baja
  un equipo inscrito por error en el campeonato activo, solo si no tiene
  partidos, jugadores, resoluciones, reclamos ni listas (misma regla que
  `DELETE /api/equipos/:id`, que no tiene botón en la página).
- Un equipo sin ningún partido en el fixture de su grupo (registro de
  jugadores de un club que no juega esa serie, como Pichanga Sub-13 en el
  Clausura) no aparece en la tabla de posiciones (`calcularTabla`), siempre
  que el grupo ya tenga fixture. Sus jugadores siguen inscritos.
- Un mismo RUT puede estar en varios equipos (acuerdo de la asociación);
  `GET /jugadores/repetidos` arma el informe (mismo RUT en otro club u otra
  serie, y mismo nombre con distinto RUT).

## Castigados (registro de la asociación)

- Tabla `castigados`, **no** por campeonato: un castigo largo cruza
  campeonatos y alcanza a clubes que ya no juegan. La tabla vieja `castigos`
  (por campeonato) queda intacta; sus filas se copiaron una vez al registro.
- Reglas de la asociación (`server/castigados.js`): el castigado no juega en
  ninguna serie; las sanciones en fechas se cuentan por **fechas de
  competencia** (cada fin de semana con partidos de la asociación desde el
  inicio, aunque su club quede libre); las de meses/años vencen por
  calendario; "Expulsado liga" no vence. Con multa pendiente sigue
  inhabilitado aunque haya cumplido. El admin puede forzar el estado y
  cargar "fechas ya cumplidas" de antes del sistema.
- **Nace oculta** (`castigados_publicos` en `configuracion`, uno para toda la
  asociación): el admin la publica desde la pestaña. Publicada, el público ve
  solo a los no habilitados, sin RUT, observación ni multa.
- La expulsión se muestra como "Expulsado de la asociación" (así lo pidió la
  asociación), aunque el informe diga "Expulsado Liga".
- El informe del comité se carga con `node cargar-castigados.js <xlsx>`
  (simula) y `--aplicar`. No duplica si se vuelve a correr. Si trae otra
  sanción para un castigo ya cargado (mismo nombre y fecha de inicio), lo
  reevalúa en vez de duplicarlo, y corrige el RUT si viene uno válido distinto.

## Principio de diseño: el resultado de cancha es intocable

Las sanciones del tribunal (descuentos de puntos, partidos ganados por
secretaría) **no editan el marcador**. Lo que se jugó queda guardado tal cual y
la resolución se aplica encima al calcular, con su artículo, motivo y acta.

Un partido que terminó 5-3 sigue diciendo 5-3, y aparte muestra "homologado
0-3, Art. 78". Si se pudiera editar el marcador, nadie podría distinguir una
sanción de un error de carga.

Las resoluciones son **append-only**: no hay UPDATE de contenido ni DELETE. Si
una queda sin efecto se marca `revocada` con su motivo y se emite otra.

Si alguna vez se pide "dejar que el admin corrija el marcador de un partido
sancionado", esa es justamente la funcionalidad que este diseño evita: proponer
una resolución en su lugar.

El WO sigue la misma regla y es una resolución más (`tipo = 'walkover'`): no
edita ningún partido. Un partido anulado por WO conserva su marcador en el
fixture y aparece tachado con el motivo. Como de cuántos partidos había jugado
el infractor depende que se anule media fase, ese conteo se **congela** en la
resolución (`wo_jugados` / `wo_total` / `wo_corte`) en vez de recalcularse: si se
recalculara, cargar un resultado atrasado podría dar vuelta la tabla en silencio
meses después. El corte va congelado por el mismo motivo: si la asociación lo
cambia en otra temporada, las resoluciones ya emitidas tienen que seguir
significando lo mismo (una fila sin `wo_corte` cae a la mitad hacia arriba, que
era el criterio vigente cuando se emitió). Por lo mismo, una vez descalificado un equipo, sus partidos ya no
aceptan resultados.

**WO mutuo** (`tipo = 'wo_mutuo'`): ninguno de los dos se presentó. El partido
queda perdido para ambos (1 PJ y 1 PP a cada uno, 0 puntos, sin goles) y cuenta
como resuelto para generar las eliminatorias. Tampoco edita el partido ni
descalifica a nadie; las multas o el art. 57 se manejan aparte. Un partido
admite una sola resolución que lo resuelva (homologación o WO mutuo).

**Retiro de serie** (`tipo = 'retiro_serie'`): el tribunal saca a un equipo del
campeonato por un hecho grave (por ejemplo, una batalla campal), en cualquier
formato. Misma regla de la mitad que el WO (ANFA art. 183, Liga art. 221), con
lo jugado congelado en `wo_jugados` / `wo_total` / `wo_corte`, pero sin 3-0. El
partido del hecho (opcional, `partido_id`) no cuenta como jugado ni da 1-0: se
resuelve con su propia resolución (homologación o WO mutuo): mientras no la tenga,
las eliminatorias de esa serie no se pueden generar. El error de "Generar" y
`analisis-clasificacion.js` nombran el partido que falta. Revocarlo deja todo como estaba.

## Pestañas que se publican

`Eliminatorias` y `Resoluciones` nacen ocultas y el admin las publica cuando
quiere, por serie, desde un interruptor en la propia pestaña. El filtrado es
del servidor: quien no sea admin recibe vacío. Se guarda en la tabla
`configuracion` (`playoffs_publicos_<serie>`, `resoluciones_publicas_<serie>`).

Ojo: el interruptor oculta el **registro**, no el efecto. Un descuento se aplica
a la tabla apenas se registra, esté publicado o no.

## Convenciones

- Comentarios y textos de interfaz **en español**.
- Migraciones: funciones idempotentes en `db.js` llamadas desde `init()`, siempre
  aditivas (`ALTER TABLE ... ADD COLUMN` con default). Nunca borrar columnas ni datos.
- Los comentarios explican **por qué**, no qué hace la línea.
- El frontend cachea los partidos en `PARTIDOS_CACHE` por id. **No leer datos
  raspando celdas del DOM** — eso causó bugs intermitentes en el pasado.
- Las rutas públicas que cambian según el rol usan `authOpcional`, que nunca
  rechaza: un token vencido se atiende como visitante anónimo.
- En las tablas, el `flex` va en un `<div>` dentro de la celda, nunca en el
  `<td>`: un `<td>` con `display:flex` deja de ser `table-cell` y su columna se
  desalinea del resto de la tabla. Y toda tabla ancha lleva su `min-w-[...]`
  dentro del contenedor con `overflow-x-auto`, para que scrollee en vez de
  comprimir las columnas.

## Al terminar un cambio

1. Si tocaste clases de Tailwind en el HTML: `npm run build:css` y versionar
   `public/styles.css`. Para verificarlo: `grep -c '\.la-clase{' public/styles.css`.
2. Probar contra el puerto 3100 (nunca escribir en producción para probar).
3. Borrar `data/campeonato.db*` al terminar.
4. Commit y push solo si el usuario lo pide; Render despliega automáticamente.
5. Si el cambio agrega algo visible al público, preguntar antes si debe nacer oculto.
