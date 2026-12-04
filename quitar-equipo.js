/**
 * Da de baja un equipo inscrito por error en el campeonato activo (por
 * ejemplo, una serie que el club no juega y que apareció al cargar listas).
 *
 *   node quitar-equipo.js "PICHANGA" SUB13             simula, no escribe
 *   node quitar-equipo.js "PICHANGA" SUB13 --aplicar   lo elimina
 *
 * Usa la base que apunte el .env (¡producción!): correr antes backup-bd.js.
 *
 * Misma regla que DELETE /api/equipos/:id: solo se borra un equipo que no
 * participó de nada. Si tiene partidos, jugadores, resoluciones, reclamos o
 * listas de inscripción, no se toca y se informa qué tiene, porque borrarlo
 * dejaría esos registros huérfanos. Las fechas libres (byes) sí se borran con
 * él: solo dicen que el equipo descansaba, y sin equipo no significan nada.
 */
require('dotenv').config();
const db = require('./server/db');

async function contar(sql, params) {
  try { return Number((await db.get(sql, params)).n || 0); } catch (e) { return 0; } // tabla que no existe en esta base
}

async function main() {
  const [club, serie] = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const aplicar = process.argv.includes('--aplicar');
  if (!club || !serie) throw new Error('Uso: node quitar-equipo.js "CLUB" SERIE [--aplicar]   (ej.: "PICHANGA" SUB13)');
  await db.init();
  const campeonato = await db.get("SELECT id, nombre FROM campeonatos WHERE estado = 'activo' ORDER BY id DESC LIMIT 1");
  if (!campeonato) throw new Error('No hay un campeonato activo');
  const equipos = await db.all('SELECT * FROM equipos WHERE campeonato_id = ? AND upper(nombre) = upper(?) AND upper(serie) = upper(?)',
    [campeonato.id, club.trim(), serie.trim()]);
  if (!equipos.length) { console.log(`No hay un equipo ${club} en ${serie} en ${campeonato.nombre}. Nada que hacer.`); return; }

  for (const e of equipos) {
    const uso = {
      partidos: await contar('SELECT COUNT(*) AS n FROM partidos WHERE local_id = ? OR visita_id = ?', [e.id, e.id]),
      jugadores: await contar('SELECT COUNT(*) AS n FROM jugadores WHERE equipo_id = ?', [e.id]),
      resoluciones: await contar('SELECT COUNT(*) AS n FROM resoluciones WHERE equipo_id = ?', [e.id]),
      reclamos: await contar('SELECT COUNT(*) AS n FROM reclamos WHERE club_id = ?', [e.id]),
      listas: await contar('SELECT COUNT(*) AS n FROM listas_inscripcion WHERE equipo_id = ?', [e.id]),
    };
    const byes = await contar('SELECT COUNT(*) AS n FROM byes WHERE equipo_id = ?', [e.id]);
    console.log(`${campeonato.nombre} · ${e.nombre} · ${e.serie} (grupo ${e.grupo}, id ${e.id})`);
    Object.entries(uso).forEach(([k, n]) => console.log(`  ${k.padEnd(13)} ${n}`));
    console.log(`  ${'fechas libres'.padEnd(13)} ${byes}`);

    const ocupado = Object.entries(uso).filter(([, n]) => n > 0);
    if (ocupado.length) {
      console.log(`\n✋ No se elimina: tiene ${ocupado.map(([k, n]) => `${n} ${k}`).join(', ')}.`);
      if (uso.jugadores) {
        const lista = await db.all('SELECT nombre, rut FROM jugadores WHERE equipo_id = ? ORDER BY nombre', [e.id]);
        console.log('  Jugadores inscritos en este equipo (hay que decidir dónde van antes de darlo de baja):');
        lista.forEach(j => console.log(`   - ${j.nombre} (${j.rut || 'sin documento'})`));
      }
      continue;
    }
    if (!aplicar) { console.log('\nSIMULACIÓN: se puede eliminar. Corre de nuevo con --aplicar para borrarlo.'); continue; }
    await db.run('DELETE FROM byes WHERE equipo_id = ?', [e.id]);
    await db.run('DELETE FROM equipos WHERE id = ?', [e.id]);
    console.log('\n✅ Equipo eliminado.');
  }
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('ERROR:', e.message); process.exit(1); });
