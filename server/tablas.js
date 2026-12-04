// Cálculo de tablas de posiciones y de quiénes clasifican a la fase de
// eliminación directa. Vive fuera de las rutas porque lo usan tanto
// /api/posiciones (para mostrar la tabla) como /api/playoffs (para sembrar
// el cuadro de cuartos de final).
const db = require('./db');
const { ajustesVigentes } = require('./resoluciones');
const { jornadasPorDia, jornadaDe } = require('./jornadas');

// Orden estándar de desempate: puntos, diferencia de gol, goles a favor,
// goles en contra (menos es mejor), y por último alfabético.
function compararEquipos(a, b) {
  if (b.pts !== a.pts) return b.pts - a.pts;
  if (b.dg !== a.dg) return b.dg - a.dg;
  if (b.gf !== a.gf) return b.gf - a.gf;
  if (a.gc !== b.gc) return a.gc - b.gc;
  return a.nombre.localeCompare(b.nombre);
}

// Un equipo descalificado por WO sigue apareciendo en la tabla, pero siempre al
// final. Dejarlo en el puesto que traía mostraría un 2º lugar que no clasifica,
// que es justo lo que confunde a cualquiera que mire la tabla de reojo.
function compararConDescalificados(a, b) {
  if (!a.descalificado !== !b.descalificado) return a.descalificado ? 1 : -1;
  return compararEquipos(a, b);
}

// Solo la fase de grupos cuenta para la tabla: los partidos de cuartos en
// adelante no suman puntos.
//
// Los ajustes del tribunal se aplican aquí, al calcular, y nunca sobre los
// datos guardados: un partido homologado conserva su marcador de cancha en la
// base y se computa con el homologado; un descuento de puntos se resta al
// final y queda anotado en el equipo para poder mostrarlo aparte.
//
// Con hastaFecha se calcula la tabla como quedó al cerrar esa fecha (para la
// hoja de resultados de cada fecha): los partidos que se juegan después no
// cuentan, aunque ya tengan resultado. Se cuenta por el fin de semana en que
// se jugó (jornada), así un adelantado entra en la tabla de cuando se jugó.
// Las sanciones se aplican igual: la hoja muestra la situación vigente.
async function calcularTabla(campeonatoId, serie, grupo, ajustes, hastaFecha = null, porDia = null) {
  const inscritos = await db.all(
    'SELECT * FROM equipos WHERE campeonato_id = ? AND serie = ? AND grupo = ? ORDER BY orden',
    [campeonatoId, serie, grupo]
  );

  // Se traen todos los partidos del grupo, no solo los jugados: uno homologado
  // por no presentarse nunca llegó a jugarse y aun así tiene que computar.
  // Los partidos no guardan el campeonato: se sabe por el equipo local.
  const todos = await db.all(
    `SELECT p.* FROM partidos p JOIN equipos l ON l.id = p.local_id
     WHERE l.campeonato_id = ? AND p.serie = ? AND p.grupo = ? AND p.fase = 'grupos'`,
    [campeonatoId, serie, grupo]
  );

  // Un equipo sin ningún partido en el fixture de un grupo que sí lo tiene no
  // compite: es un registro de jugadores de un club que no juega esa serie
  // (pasó con Pichanga Sub-13 al cargar sus listas). Se deja fuera de la tabla
  // para que no figure como eliminado con 0 partidos. Si todavía no hay
  // fixture, se muestran todos.
  const conPartidos = new Set(todos.flatMap(p => [p.local_id, p.visita_id]));
  const equipos = conPartidos.size ? inscritos.filter(e => conPartidos.has(e.id)) : inscritos;
  const stats = {};
  equipos.forEach(e => {
    stats[e.id] = {
      id: e.id, nombre: e.nombre, serie: e.serie, grupo: e.grupo,
      pts: 0, pj: 0, pg: 0, pe: 0, pp: 0, gf: 0, gc: 0, dg: 0,
      ptsCancha: 0, ajustePuntos: 0, sanciones: []
    };
  });

  const partidos = todos.filter(p => !hastaFecha || jornadaDe(p, porDia || {}) <= hastaFecha);

  partidos.forEach(p => {
    // Un WO puede dejar sin efecto los partidos del infractor: no computan
    // para nadie, ni siquiera para el rival que se los ganó en la cancha.
    if (ajustes.anulados[p.id]) return;

    // WO mutuo: perdido para los dos, sin puntos ni goles. Cuenta como jugado
    // para que ambos queden con la misma cantidad de partidos que el resto.
    if (ajustes.mutuos && ajustes.mutuos[p.id]) {
      const L = stats[p.local_id];
      const V = stats[p.visita_id];
      if (L) { L.pj++; L.pp++; }
      if (V) { V.pj++; V.pp++; }
      return;
    }

    const homologado = ajustes.porPartido[p.id];
    const cuenta = homologado || p.estado === 'jugado';
    if (!cuenta) return;

    const L = stats[p.local_id];
    const V = stats[p.visita_id];
    if (!L || !V) return; // por si acaso

    const gl = homologado ? homologado.golesLocal : p.goles_local;
    const gv = homologado ? homologado.golesVisita : p.goles_visita;
    if (gl === null || gl === undefined || gv === null || gv === undefined) return;

    L.pj++; V.pj++;
    L.gf += gl; L.gc += gv;
    V.gf += gv; V.gc += gl;
    if (gl > gv) { L.pg++; L.pts += 3; V.pp++; }
    else if (gl < gv) { V.pg++; V.pts += 3; L.pp++; }
    else { L.pe++; V.pe++; L.pts += 1; V.pts += 1; }
    L.dg = L.gf - L.gc;
    V.dg = V.gf - V.gc;
  });

  // Partidos aplazados pendientes de reprogramar (informativo). Uno homologado
  // ya quedó resuelto, así que deja de contar como pendiente.
  partidos
    .filter(p => p.estado === 'aplazado' && !ajustes.porPartido[p.id] && !ajustes.anulados[p.id] && !(ajustes.mutuos && ajustes.mutuos[p.id]))
    .forEach(p => {
      if (stats[p.local_id]) stats[p.local_id].pa = (stats[p.local_id].pa || 0) + 1;
      if (stats[p.visita_id]) stats[p.visita_id].pa = (stats[p.visita_id].pa || 0) + 1;
    });

  Object.values(stats).forEach(e => {
    if (!e.pa) e.pa = 0;
    // Se guarda el puntaje deportivo antes de sanciones para poder mostrar
    // "14 − 3 = 11" en vez de un 11 sin explicación.
    e.ptsCancha = e.pts;
    const ajuste = ajustes.porEquipo[e.id];
    if (ajuste) {
      e.ajustePuntos = ajuste.puntos;
      e.sanciones = ajuste.detalle;
      e.pts += ajuste.puntos;
    }
    // La descalificación viaja completa (artículo, acta, alcance) para que la
    // tabla pueda explicar por qué ese equipo quedó fuera sin mandar a nadie a
    // buscarlo a otra pestaña.
    const fuera = ajustes.descalificados[e.id];
    e.descalificado = !!fuera;
    e.descalificacion = fuera || null;
  });

  return Object.values(stats).sort(compararConDescalificados);
}

async function calcularTodasLasTablas(campeonatoId, serie, hastaFecha = null) {
  // Los grupos se descubren desde los equipos ya cargados (no de una lista
  // fija): la composición de grupos la define el sorteo de cada campeonato,
  // no este módulo.
  const filas = await db.all(
    'SELECT DISTINCT grupo FROM equipos WHERE campeonato_id = ? AND serie = ? ORDER BY grupo',
    [campeonatoId, serie]
  );
  const ajustes = await ajustesVigentes(campeonatoId, serie);
  const porDia = hastaFecha ? await jornadasPorDia(campeonatoId) : null;
  const resultado = {};
  for (const { grupo } of filas) {
    resultado[grupo] = await calcularTabla(campeonatoId, serie, grupo, ajustes, hastaFecha, porDia);
  }
  return resultado;
}

// Los descalificados no compiten por un puesto: se los saca antes de contar,
// así el que venía detrás pasa a ocupar su lugar entre los clasificados.
function enCarrera(tabla) {
  return tabla.filter(eq => !eq.descalificado);
}

// SENIOR (3 grupos de 4): clasifican los 2 primeros de cada grupo más los 2
// mejores terceros comparados entre sí. Modifica tablasPorGrupo en el lugar.
function marcarClasificadosSenior(tablasPorGrupo) {
  Object.values(tablasPorGrupo).forEach(tabla => {
    tabla.forEach(eq => { eq.clasificado = false; eq.clasificaVia = null; });
    enCarrera(tabla).slice(0, 2).forEach(eq => {
      eq.clasificado = true;
      eq.clasificaVia = 'grupo';
    });
  });

  const terceros = Object.values(tablasPorGrupo)
    .map(tabla => enCarrera(tabla)[2])
    .filter(Boolean)
    .sort(compararEquipos);

  terceros.slice(0, 2).forEach(eq => {
    eq.clasificado = true;
    eq.clasificaVia = 'mejor-tercero';
  });

  return tablasPorGrupo;
}

// ADULTO (grupos A de 7 y B de 6): clasifican los 4 primeros de cada grupo.
// Lo mismo vale para el formato 'semis' de Liga Dávila, que tiene un solo
// grupo por serie y manda a sus 4 primeros a semifinales.
function marcarCuatroPrimeros(tablasPorGrupo) {
  Object.values(tablasPorGrupo).forEach(tabla => {
    tabla.forEach(eq => { eq.clasificado = false; eq.clasificaVia = null; });
    enCarrera(tabla).slice(0, 4).forEach(eq => {
      eq.clasificado = true;
      eq.clasificaVia = 'grupo';
    });
  });
  return tablasPorGrupo;
}

// La regla depende del formato del campeonato y no solo de la serie: SENIOR
// clasifica con mejores terceros en el Nocturno 2026 y con los 4 primeros de
// un grupo único en Clausura 2026.
function marcarClasificados(formato, serie, tablasPorGrupo) {
  return formato === 'cuartos' && serie === 'SENIOR'
    ? marcarClasificadosSenior(tablasPorGrupo)
    : marcarCuatroPrimeros(tablasPorGrupo);
}

module.exports = {
  compararEquipos,
  enCarrera,
  calcularTabla,
  calcularTodasLasTablas,
  marcarClasificados,
};
