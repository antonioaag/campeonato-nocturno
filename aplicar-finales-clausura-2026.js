/**
 * Deja las finales de Clausura 2026 como quedaron después de los reclamos y
 * apelaciones de semifinales, con su día y hora (sábado 26 de diciembre).
 * Uso puntual, contra la base que apunte el .env (¡producción!).
 *
 *   node aplicar-finales-clausura-2026.js           muestra lo que haría
 *   node aplicar-finales-clausura-2026.js --aplicar guarda los cambios
 *
 * Hace tres cosas, en una sola escritura (o todo o nada):
 *  1. Registra las dos homologaciones de semifinal (Resoluciones N° 23122026 y
 *     N° 24122026). No toca el marcador de cancha: la homologación va encima,
 *     como cualquier resolución. Si el partido ya tiene una vigente, no la
 *     repite.
 *  2. Rehace la final de cada serie cuyos finalistas no coinciden con los de
 *     las semifinales (contando las homologaciones). Una final ya jugada no se
 *     toca.
 *  3. Carga el día y la hora de las seis finales.
 *
 * Si las semifinales de la base no son las esperadas, no guarda nada: el
 * cuadro cambió y hay que revisarlo antes.
 */
require('dotenv').config();
const db = require('./server/db');
const { validar } = require('./server/resoluciones');
const { ganadorDe, cruzarGanadores, GRUPO_PLAYOFF, JORNADA_POR_FASE } = require('./server/playoffs');

const CAMPEONATO = 'Campeonato Clausura 2026';
const DIA_FINALES = '2026-12-26';

// Homologaciones de semifinal. ganador: el equipo que pasa a la final.
const HOMOLOGACIONES = [
  {
    serie: 'SUB17', equipos: ['10 DE MARZO', 'FLAMENGO'], ganador: 'FLAMENGO', origen: 'oficio',
    articulo: 'Liga arts. 38, 39, 150, 151, 152, 169, 170, 191 y 199; ANFA art. 185',
    motivo: 'Actuó un jugador de 10 de Marzo (dorsal N° 3) sin identificarse ni firmar y sin figurar en la nómina, según la papeleta oficial. El reclamo de Flamengo quedó fuera por no traer timbre ni membrete; la infracción se sanciona de oficio.',
    numeroActa: '24122026', fechaResolucion: '2026-12-25',
  },
  {
    serie: 'SEGUNDA_ADULTO', equipos: ['VECINAL', 'FLAMENGO'], ganador: 'VECINAL', origen: 'reclamo',
    articulo: 'Liga arts. 41, 152 y 199',
    motivo: 'Un jugador juvenil de Flamengo actuó en la serie adulta sin el poder simple de su tutor (art. 41). Reclamo de Juventud Vecinal acogido; apelación de Flamengo rechazada.',
    numeroActa: '23122026', fechaResolucion: '2026-12-24',
  },
];

const FINALES = [
  { serie: 'SUB13', equipos: ['ESTOCOLMO', 'VECINAL'], hora: '10:30' },
  { serie: 'SUB15', equipos: ['BOROA', 'ESTOCOLMO'], hora: '11:45' },
  { serie: 'SUB17', equipos: ['CHAYAIHUE', 'FLAMENGO'], hora: '13:00' },
  { serie: 'SENIOR', equipos: ['10 DE MARZO', 'VECINAL'], hora: '17:00' },
  { serie: 'SEGUNDA_ADULTO', equipos: ['VECINAL', 'BOROA'], hora: '18:30' },
  { serie: 'PRIMERA_ADULTO', equipos: ['SAO PAULO', 'PICHANGA'], hora: '20:00' },
];

const mismoPar = (a, b) => [...a].sort().join('|') === [...b].sort().join('|');

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  await db.init();

  const c = await db.get('SELECT id, estado FROM campeonatos WHERE nombre = ?', [CAMPEONATO]);
  if (!c) throw new Error(`No existe "${CAMPEONATO}"`);
  if (c.estado !== 'activo') throw new Error(`"${CAMPEONATO}" no está activo`);
  console.log(`${CAMPEONATO} (#${c.id})${aplicar ? '' : '  — SIMULACIÓN, no se escribe nada (usa --aplicar)'}\n`);

  const admin = await db.get("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1");
  const playoffs = await db.all(`
    SELECT p.id, p.serie, p.fase, p.llave, p.estado, p.local_id, p.visita_id,
           p.goles_local, p.goles_visita, p.penales_local, p.penales_visita,
           p.fecha_partido, p.hora, l.nombre AS local, v.nombre AS visita
    FROM partidos p JOIN equipos l ON l.id = p.local_id JOIN equipos v ON v.id = p.visita_id
    WHERE l.campeonato_id = ? AND p.fase IN ('semifinal', 'final')
  `, [c.id]);
  const vigentes = await db.all(`
    SELECT partido_id, goles_local_hom, goles_visita_hom FROM resoluciones
    WHERE campeonato_id = ? AND tipo = 'partido_homologado' AND estado = 'vigente'
  `, [c.id]);
  const homPorPartido = {};
  vigentes.forEach(r => { homPorPartido[r.partido_id] = { golesLocal: r.goles_local_hom, golesVisita: r.goles_visita_hom }; });

  const sentencias = [];
  const errores = [];

  // 1. Homologaciones
  console.log('Homologaciones de semifinal:');
  for (const h of HOMOLOGACIONES) {
    const p = playoffs.find(x => x.serie === h.serie && x.fase === 'semifinal' && mismoPar([x.local, x.visita], h.equipos));
    if (!p) { errores.push(`${h.serie}: no está la semifinal ${h.equipos.join(' vs ')}`); continue; }
    const golesLocal = p.local === h.ganador ? 3 : 0;
    const golesVisita = p.visita === h.ganador ? 3 : 0;
    if (homPorPartido[p.id]) {
      const ya = homPorPartido[p.id];
      const coincide = ya.golesLocal === golesLocal && ya.golesVisita === golesVisita;
      console.log(`  ${coincide ? 'YA REGISTRADA' : '⚠ YA HAY OTRA'}  ${h.serie.padEnd(15)} ${p.local} vs ${p.visita}: homologado ${ya.golesLocal}-${ya.golesVisita}`);
      if (!coincide) errores.push(`${h.serie}: la semifinal ya tiene una homologación ${ya.golesLocal}-${ya.golesVisita} distinta; revócala antes desde Resoluciones`);
      continue;
    }
    const problema = validar({ tipo: 'partido_homologado', origen: h.origen, partidoId: p.id, golesLocalHom: golesLocal, golesVisitaHom: golesVisita, articulo: h.articulo, motivo: h.motivo, fechaResolucion: h.fechaResolucion });
    if (problema) { errores.push(`${h.serie}: ${problema}`); continue; }
    homPorPartido[p.id] = { golesLocal, golesVisita };
    sentencias.push({
      sql: `INSERT INTO resoluciones
              (campeonato_id, serie, tipo, origen, partido_id, goles_local_hom, goles_visita_hom,
               articulo, motivo, numero_acta, fecha_resolucion, estado, creada_por)
            VALUES (?, ?, 'partido_homologado', ?, ?, ?, ?, ?, ?, ?, ?, 'vigente', ?)`,
      args: [c.id, h.serie, h.origen, p.id, golesLocal, golesVisita, h.articulo, h.motivo, h.numeroActa, h.fechaResolucion, admin ? admin.id : null],
    });
    console.log(`  NUEVA          ${h.serie.padEnd(15)} ${p.local} ${p.goles_local}-${p.goles_visita} ${p.visita} (cancha) → homologado ${golesLocal}-${golesVisita}`);
  }

  // 2 y 3. Finales
  console.log('\nFinales del sábado 26:');
  for (const f of FINALES) {
    const semis = playoffs.filter(x => x.serie === f.serie && x.fase === 'semifinal')
      .map(x => (homPorPartido[x.id] ? { ...x, homologacion: homPorPartido[x.id] } : x));
    const final = playoffs.find(x => x.serie === f.serie && x.fase === 'final');
    if (semis.length !== 2 || semis.some(s => ganadorDe(s) === null)) {
      errores.push(`${f.serie}: las semifinales no están completas o falta un ganador`);
      continue;
    }
    const [cruce] = cruzarGanadores(semis);
    const nombre = id => { const s = semis.find(x => x.local_id === id || x.visita_id === id); return s.local_id === id ? s.local : s.visita; };
    const finalistas = [nombre(cruce.localId), nombre(cruce.visitaId)];
    if (!mismoPar(finalistas, f.equipos)) {
      errores.push(`${f.serie}: según las semifinales la final es ${finalistas.join(' vs ')}, el afiche dice ${f.equipos.join(' vs ')}`);
      continue;
    }
    if (final && final.estado === 'jugado') {
      console.log(`  YA JUGADA   ${f.serie.padEnd(15)} ${final.local} vs ${final.visita}: no se toca`);
      continue;
    }
    if (final && mismoPar([final.local, final.visita], finalistas)) {
      sentencias.push({ sql: 'UPDATE partidos SET fecha_partido = ?, hora = ? WHERE id = ?', args: [DIA_FINALES, f.hora, final.id] });
      console.log(`  ${DIA_FINALES} ${f.hora}  ${f.serie.padEnd(15)} ${final.local} vs ${final.visita}`);
      continue;
    }
    if (final) sentencias.push({ sql: 'DELETE FROM partidos WHERE id = ?', args: [final.id] });
    sentencias.push({
      sql: `INSERT INTO partidos (serie, grupo, fase, llave, fecha, local_id, visita_id, estado, fecha_partido, hora)
            VALUES (?, ?, 'final', 1, ?, ?, ?, 'programado', ?, ?)`,
      args: [f.serie, GRUPO_PLAYOFF, JORNADA_POR_FASE.final, cruce.localId, cruce.visitaId, DIA_FINALES, f.hora],
    });
    const antes = final ? `(antes ${final.local} vs ${final.visita})` : '(no estaba generada)';
    console.log(`  ${DIA_FINALES} ${f.hora}  ${f.serie.padEnd(15)} ${finalistas.join(' vs ')}  ← SE REHACE ${antes}`);
  }

  if (errores.length) throw new Error(`No se guarda nada:\n  ${errores.join('\n  ')}`);
  console.log(`\n${sentencias.length} cambio(s).`);
  if (!aplicar || !sentencias.length) return;
  await db.batch(sentencias);
  console.log('✅ Homologaciones y finales guardadas. No se publicó nada: la visibilidad de Eliminatorias y Resoluciones sigue igual.');
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('ERROR:', e.message); process.exit(1); });
