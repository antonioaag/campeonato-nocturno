/**
 * Revisa las eliminatorias del campeonato activo, serie por serie. Solo lee
 * la base (la que apunte el .env: producción) y no escribe nada.
 *
 *   node revisar-eliminatorias.js
 *
 * Para cada serie muestra la tabla final y los partidos de grupo sin
 * resolver. También compara los cruces guardados con los que salen hoy de la
 * tabla: si alguien cargó o corrigió un resultado después de generar las
 * semifinales, el cuadro puede haber quedado desfasado. Además muestra el
 * día, la hora y el turno de cada llave, y si está publicada.
 *
 * Avisa de dos casos que la página no muestra a simple vista:
 * - un partido de grupo con homologación vigente que además tiene un
 *   marcador cargado (debería quedar "programado" y resolverse solo por la
 *   resolución, para no confundir la sanción con un resultado de cancha);
 * - una llave empatada sin penales, que deja la siguiente fase sin ganador.
 */
require('dotenv').config();
const db = require('./server/db');
const { ajustesVigentes } = require('./server/resoluciones');
const { calcularTabla } = require('./server/tablas');
const { armarPrimeraFase, fasesDe, NOMBRE_FASE, ganadorDe } = require('./server/playoffs');
const { clavePlayoffsPublicos, leerBooleano } = require('./server/configuracion');

const NOMBRES = { SUB13: 'Sub-13', SUB15: 'Sub-15', SUB17: 'Sub-17', SENIOR: 'Seniors', SEGUNDA_ADULTO: 'Segunda', PRIMERA_ADULTO: 'Primera', ADULTO: 'Adulto' };
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const dia = f => (f ? `${DIAS[new Date(`${f}T12:00:00`).getDay()]} ${f.slice(8, 10)}/${f.slice(5, 7)}` : 'SIN DÍA');

async function main() {
  await db.init();
  const c = await db.get("SELECT id, nombre, formato FROM campeonatos WHERE estado = 'activo' ORDER BY id DESC LIMIT 1");
  if (!c) throw new Error('No hay campeonato activo');
  console.log(`${c.nombre} (#${c.id}, formato ${c.formato}) — solo lectura\n`);
  const fases = fasesDe(c.formato);
  const series = (await db.all(
    "SELECT DISTINCT serie FROM equipos WHERE campeonato_id = ? ORDER BY serie", [c.id]
  )).map(r => r.serie);

  const avisos = [];
  for (const serie of series) {
    const nombre = NOMBRES[serie] || serie;
    console.log(`════════ ${nombre} ════════`);
    const ajustes = await ajustesVigentes(c.id, serie);
    const grupos = (await db.all("SELECT DISTINCT grupo FROM equipos WHERE campeonato_id = ? AND serie = ?", [c.id, serie])).map(g => g.grupo);
    for (const grupo of grupos) {
      const tabla = await calcularTabla(c.id, serie, grupo, ajustes);
      tabla.forEach((e, i) => console.log(`  ${String(i + 1).padStart(2)}º ${e.nombre.padEnd(16)} ${String(e.pts).padStart(2)} pts  PJ ${e.pj}  DG ${e.dg >= 0 ? '+' : ''}${e.dg}  GF ${e.gf}`));
    }

    const grupo = await db.all(`
      SELECT p.id, p.fecha, p.estado, p.goles_local AS gl, p.goles_visita AS gv, l.nombre AS local, v.nombre AS visita
      FROM partidos p JOIN equipos l ON l.id = p.local_id JOIN equipos v ON v.id = p.visita_id
      WHERE l.campeonato_id = ? AND p.serie = ? AND p.fase = 'grupos'`, [c.id, serie]);
    const resuelto = p => p.estado === 'jugado' || ajustes.porPartido[p.id] || ajustes.anulados[p.id] || ajustes.mutuos[p.id];
    const faltan = grupo.filter(p => !resuelto(p));
    if (faltan.length) {
      faltan.forEach(p => avisos.push(`${nombre}: F${p.fecha} ${p.local} vs ${p.visita} sin resultado ni resolución`));
    }
    for (const p of grupo) {
      const h = ajustes.porPartido[p.id];
      if (h && p.estado === 'jugado') {
        avisos.push(`${nombre}: F${p.fecha} ${p.local} vs ${p.visita} tiene marcador ${p.gl}-${p.gv} cargado y además una resolución que lo resuelve. Si no se jugó, déjalo en "Programado".`);
      }
    }

    const elim = await db.all(`
      SELECT p.id, p.fase, p.llave, p.estado, p.fecha_partido, p.hora, p.turno,
             p.goles_local, p.goles_visita, p.penales_local, p.penales_visita,
             p.local_id, p.visita_id, l.nombre AS local, v.nombre AS visita
      FROM partidos p JOIN equipos l ON l.id = p.local_id JOIN equipos v ON v.id = p.visita_id
      WHERE l.campeonato_id = ? AND p.serie = ? AND p.fase != 'grupos'
      ORDER BY p.fecha, p.llave`, [c.id, serie]);
    const publica = await leerBooleano(clavePlayoffsPublicos(c.id, serie), false);
    console.log(`  Eliminatorias: ${elim.length ? '' : 'NO GENERADAS · '}${publica ? 'PÚBLICAS' : 'OCULTAS'}`);

    if (elim.some(p => p.fase === fases[0]) && !faltan.length) {
      let esperados = null;
      try { esperados = await armarPrimeraFase(c, serie); } catch (e) { avisos.push(`${nombre}: no se pudo recalcular el cuadro (${e.message})`); }
      if (esperados) {
        for (const x of esperados) {
          const p = elim.find(e => e.fase === fases[0] && Number(e.llave) === Number(x.llave));
          if (!p) { avisos.push(`${nombre}: falta la llave ${x.llave} de ${NOMBRE_FASE[fases[0]].toLowerCase()}`); continue; }
          if (p.local_id !== x.local.id || p.visita_id !== x.visita.id) {
            avisos.push(`${nombre}: llave ${x.llave} guardada como ${p.local} vs ${p.visita}, pero la tabla de hoy da ${x.local.nombre} vs ${x.visita.nombre}`);
          }
        }
      }
    }
    for (const p of elim) {
      const marcador = p.estado === 'jugado'
        ? `${p.goles_local}-${p.goles_visita}${p.penales_local != null ? ` (pen ${p.penales_local}-${p.penales_visita})` : ''}`
        : 'por jugar';
      console.log(`  ${NOMBRE_FASE[p.fase].padEnd(10)} llave ${p.llave}  ${dia(p.fecha_partido)} ${p.hora || '--:--'}  ${p.local} vs ${p.visita}  [${marcador}]  turno ${p.turno || '—'}`);
      if (!p.fecha_partido || !p.hora) avisos.push(`${nombre}: ${NOMBRE_FASE[p.fase].toLowerCase()} llave ${p.llave} (${p.local} vs ${p.visita}) sin día u hora`);
      if (p.estado === 'jugado' && ganadorDe(p) === null) avisos.push(`${nombre}: ${NOMBRE_FASE[p.fase].toLowerCase()} llave ${p.llave} empatada sin penales cargados`);
    }
    console.log('');
  }

  console.log(avisos.length ? `⚠ REVISAR (${avisos.length}):\n  - ${avisos.join('\n  - ')}` : '✅ Sin observaciones.');
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('ERROR:', e.message); process.exit(1); });
