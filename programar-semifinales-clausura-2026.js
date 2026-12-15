/**
 * Carga el día, la hora y el turno de las semifinales de Clausura 2026
 * (sábado 19 y domingo 20 de diciembre), según la programación acordada con
 * los clubes. Uso puntual, contra la base que apunte el .env (¡producción!).
 *
 *   node programar-semifinales-clausura-2026.js           muestra lo que haría
 *   node programar-semifinales-clausura-2026.js --aplicar guarda los horarios
 *
 * Solo cambia fecha_partido, hora y turno: no toca equipos ni resultados.
 * Las semifinales tienen que estar generadas desde la pestaña Eliminatorias.
 * Una serie que todavía no las tiene (Seniors, hasta que se juegue su último
 * partido de grupo) se salta con un aviso: basta volver a correr el script
 * después de generarlas.
 *
 * Cada llave se reconoce por su número (llave 1 = 1º vs 4º, llave 2 = 2º vs
 * 3º) y, donde ya se conocen, por los dos equipos. Si los equipos de la base
 * no son los esperados, no guarda nada: significa que el cuadro cambió desde
 * que se armó la programación y hay que revisarla antes.
 */
require('dotenv').config();
const db = require('./server/db');

const CAMPEONATO = 'Campeonato Clausura 2026';

// equipos: null cuando todavía no se conocen (Seniors).
const SEMIFINALES = [
  { serie: 'SUB15', llave: 1, equipos: ['BOROA', 'INDEPENDIENTE'], dia: '2026-12-19', hora: '10:50', turno: 'FLAMENGO' },
  { serie: 'SUB15', llave: 2, equipos: ['ESTOCOLMO', 'VECINAL'], dia: '2026-12-19', hora: '11:50', turno: 'FLAMENGO' },
  { serie: 'SENIOR', llave: 1, equipos: null, dia: '2026-12-19', hora: '17:30', turno: 'BOROA' },
  { serie: 'SUB17', llave: 2, equipos: ['10 DE MARZO', 'FLAMENGO'], dia: '2026-12-19', hora: '18:30', turno: 'BOROA' },
  { serie: 'SENIOR', llave: 2, equipos: null, dia: '2026-12-19', hora: '19:45', turno: 'BOROA' },
  { serie: 'SUB17', llave: 1, equipos: ['INDEPENDIENTE', 'CHAYAIHUE'], dia: '2026-12-19', hora: '21:00', turno: 'VECINAL' },
  { serie: 'SUB13', llave: 1, equipos: ['FLAMENGO', 'ESTOCOLMO'], dia: '2026-12-20', hora: '10:50', turno: '10 DE MARZO' },
  { serie: 'SUB13', llave: 2, equipos: ['BOROA', 'VECINAL'], dia: '2026-12-20', hora: '11:40', turno: 'CHAYAIHUE' },
  { serie: 'SEGUNDA_ADULTO', llave: 2, equipos: ['VECINAL', 'FLAMENGO'], dia: '2026-12-20', hora: '17:30', turno: 'INDEPENDIENTE' },
  { serie: 'PRIMERA_ADULTO', llave: 2, equipos: ['CHAYAIHUE', 'SAO PAULO'], dia: '2026-12-20', hora: '18:30', turno: 'FLAMENGO' },
  { serie: 'SEGUNDA_ADULTO', llave: 1, equipos: ['BOROA', '10 DE MARZO'], dia: '2026-12-20', hora: '19:30', turno: 'SAO PAULO' },
  { serie: 'PRIMERA_ADULTO', llave: 1, equipos: ['PICHANGA', 'BOROA'], dia: '2026-12-20', hora: '20:30', turno: 'ESTOCOLMO' },
];

const mismoPar = (a, b) => [...a].sort().join('|') === [...b].sort().join('|');

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  await db.init();

  const c = await db.get('SELECT id, estado FROM campeonatos WHERE nombre = ?', [CAMPEONATO]);
  if (!c) throw new Error(`No existe "${CAMPEONATO}"`);
  if (c.estado !== 'activo') throw new Error(`"${CAMPEONATO}" no está activo`);
  console.log(`${CAMPEONATO} (#${c.id})${aplicar ? '' : '  — SIMULACIÓN, no se escribe nada (usa --aplicar)'}\n`);

  const enBase = await db.all(`
    SELECT p.id, p.serie, p.llave, p.estado, l.nombre AS local, v.nombre AS visita
    FROM partidos p JOIN equipos l ON l.id = p.local_id JOIN equipos v ON v.id = p.visita_id
    WHERE l.campeonato_id = ? AND p.fase = 'semifinal'
  `, [c.id]);

  const sentencias = [];
  const sinGenerar = new Set();
  const errores = [];
  for (const s of SEMIFINALES) {
    const p = enBase.find(x => x.serie === s.serie && Number(x.llave) === s.llave);
    if (!p) { sinGenerar.add(s.serie); continue; }
    if (s.equipos && !mismoPar([p.local, p.visita], s.equipos)) {
      errores.push(`${s.serie} llave ${s.llave}: en la base es ${p.local} vs ${p.visita}, la programación dice ${s.equipos.join(' vs ')}`);
      continue;
    }
    if (p.estado === 'jugado') {
      console.log(`  YA JUGADO          ${s.serie.padEnd(15)} ${p.local} vs ${p.visita}: no se toca`);
      continue;
    }
    sentencias.push({ sql: 'UPDATE partidos SET fecha_partido = ?, hora = ?, turno = ? WHERE id = ?', args: [s.dia, s.hora, s.turno, p.id] });
    console.log(`  ${s.dia} ${s.hora}  ${s.serie.padEnd(15)} llave ${s.llave}  ${p.local} vs ${p.visita}  (turno ${s.turno})`);
  }

  for (const serie of sinGenerar) console.log(`  ⚠ ${serie}: las semifinales todavía no están generadas. Genéralas y vuelve a correr el script.`);
  if (errores.length) {
    throw new Error(`Los cruces de la base no coinciden con la programación, no se guarda nada:\n  ${errores.join('\n  ')}`);
  }
  console.log(`\n${sentencias.length} semifinal(es) a programar.`);

  if (!aplicar || !sentencias.length) return;
  await db.batch(sentencias);
  console.log('✅ Horarios de semifinales guardados.');
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('ERROR:', e.message); process.exit(1); });
