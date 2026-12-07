/**
 * Quién ya está clasificado a semifinales (o a cuartos) en cada serie, quién
 * está eliminado y quién sigue dependiendo de los partidos que faltan.
 *
 *   node analisis-clasificacion.js
 *   node analisis-clasificacion.js --retirados "PRIMERA_ADULTO:PLATENSE;PRIMERA_ADULTO:J. OVALLE;SUB15:10 DE MARZO"
 *
 * Solo lee la base (la que apunte el .env: producción). Parte de la tabla
 * oficial, con las resoluciones vigentes ya aplicadas, y recorre todos los
 * resultados posibles (ganar, empatar o perder) de los partidos que faltan.
 *
 * --retirados simula retiros de serie que el tribunal ya decidió pero que
 * todavía no están registrados en la pestaña Resoluciones, con la misma regla
 * de la mitad que aplica el sistema (ANFA art. 183). Un partido entre dos
 * equipos retirados se toma como el partido del hecho: no cuenta como jugado.
 * Si el retiro ya está registrado, la opción no hace nada para ese equipo.
 *
 * Para cada partido que falta indica si decide quién clasifica, si solo
 * cambia el orden de los clasificados (los cruces de semifinal) o si no
 * cambia nada.
 *
 * Criterio, solo por puntos (los goles de los partidos que faltan no se
 * pueden adivinar):
 * - Clasificado: en cualquier resultado posible termina entre los cupos, aun
 *   perdiendo todos los desempates.
 * - Clasificado salvo desempate: solo un empate en puntos podría dejarlo
 *   fuera (lo define la diferencia de gol).
 * - Eliminado: en cualquier resultado posible terminan más equipos que cupos
 *   con más puntos que él.
 * - En carrera: depende de los resultados.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('./server/db');
const { ajustesVigentes } = require('./server/resoluciones');
const { calcularTabla } = require('./server/tablas');
const { contarPartidosParaRetiro, efectosDeRetiro, GOLES_PENDIENTE } = require('./server/walkover');

const SERIES = { SUB13: 'Sub-13', SUB15: 'Sub-15', SUB17: 'Sub-17', SENIOR: 'Seniors', SEGUNDA_ADULTO: 'Segunda', PRIMERA_ADULTO: 'Primera', ADULTO: 'Adulto' };
const ORDEN = Object.keys(SERIES);
// Recorrer 3^n resultados es exacto pero crece rápido: sobre este número de
// partidos se usa una cota (más prudente, pero nunca da un clasificado falso).
const MAX_EXACTO = 13;

function leerRetirados() {
  const i = process.argv.indexOf('--retirados');
  if (i < 0 || !process.argv[i + 1]) return [];
  return process.argv[i + 1].split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const [serie, ...club] = s.split(':');
    return { serie: serie.trim().toUpperCase(), club: club.join(':').trim().toUpperCase() };
  });
}

// Agrega a los ajustes oficiales un retiro que aún no está registrado, con el
// mismo orden que usa ajustesVigentes: anulaciones antes que los 1-0.
async function simularRetiros(ajustes, equipos, retiros) {
  const simulados = [];
  const ids = retiros.map(r => equipos.find(e => e.nombre.toUpperCase() === r.club)).filter(Boolean);
  for (const eq of ids) {
    if (ajustes.descalificados[eq.id]) continue; // ya registrado: manda la resolución
    // El partido entre dos retirados es el del hecho: no cuenta como jugado.
    const delHecho = await db.get(
      `SELECT id FROM partidos WHERE fase = 'grupos' AND ((local_id = ? AND visita_id IN (${ids.map(() => '?').join(',')}))
        OR (visita_id = ? AND local_id IN (${ids.map(() => '?').join(',')})))`,
      [eq.id, ...ids.map(x => x.id), eq.id, ...ids.map(x => x.id)]
    );
    const partidoId = delHecho ? delHecho.id : 0;
    const conteo = await contarPartidosParaRetiro(eq.id, partidoId);
    const efectos = await efectosDeRetiro({ equipoId: eq.id, partidoId, woJugados: conteo.jugados, woTotal: conteo.total, woCorte: conteo.corte });
    ajustes.descalificados[eq.id] = { retiro: true, simulado: true };
    efectos.anulados.forEach(id => { if (!ajustes.porPartido[id]) ajustes.anulados[id] = { simulado: true }; });
    efectos.homologaciones.forEach(h => {
      if (ajustes.porPartido[h.partidoId] || ajustes.anulados[h.partidoId]) return;
      ajustes.porPartido[h.partidoId] = { golesLocal: h.golesLocal, golesVisita: h.golesVisita, simulado: true };
    });
    simulados.push(`${eq.nombre}: jugó ${conteo.jugados} de ${conteo.total} (la mitad es ${conteo.corte}) → ${efectos.validos
      ? `sus resultados quedan firmes y sus rivales pendientes ganan ${GOLES_PENDIENTE}-0`
      : 'se anulan todos sus partidos'}`);
  }
  return simulados;
}

// Recorre todos los resultados de los partidos que faltan y anota, para cada
// equipo, el peor y el mejor caso de cuántos rivales terminan arriba.
function recorrer(equipos, faltan) {
  const n = equipos.length;
  const idx = new Map(equipos.map((e, i) => [e.id, i]));
  const pts = equipos.map(e => e.pts);
  const peorMayorIgual = new Array(n).fill(0);  // máx. de otros con pts >= los suyos
  const peorMayor = new Array(n).fill(0);       // máx. de otros con pts > los suyos
  const mejorMayor = new Array(n).fill(Infinity); // mín. de otros con pts > los suyos
  const pares = faltan.map(p => [idx.get(p.local_id), idx.get(p.visita_id)]);
  const hoja = () => {
    for (let i = 0; i < n; i++) {
      let mayorIgual = 0, mayor = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        if (pts[j] >= pts[i]) mayorIgual++;
        if (pts[j] > pts[i]) mayor++;
      }
      if (mayorIgual > peorMayorIgual[i]) peorMayorIgual[i] = mayorIgual;
      if (mayor > peorMayor[i]) peorMayor[i] = mayor;
      if (mayor < mejorMayor[i]) mejorMayor[i] = mayor;
    }
  };
  const paso = k => {
    if (k === pares.length) return hoja();
    const [l, v] = pares[k];
    pts[l] += 3; paso(k + 1); pts[l] -= 3;
    pts[l] += 1; pts[v] += 1; paso(k + 1); pts[l] -= 1; pts[v] -= 1;
    pts[v] += 3; paso(k + 1); pts[v] -= 3;
  };
  paso(0);
  return { peorMayorIgual, peorMayor, mejorMayor };
}

// Para cada partido que falta, dice si su resultado puede cambiar quién
// clasifica, solo el orden de los clasificados (los cruces de semifinal) o
// nada. Se prueba cada resultado del partido contra todas las combinaciones
// de los demás: si alguna vez la "foto" final cambia, el partido importa.
// La foto es por puntos: un empate en puntos en el corte o entre
// clasificados queda como "depende de la diferencia de gol", que también
// cuenta como cambio.
function importanciaDePartidos(equipos, faltan, cupos) {
  const n = equipos.length;
  const idx = new Map(equipos.map((e, i) => [e.id, i]));
  const pares = faltan.map(p => [idx.get(p.local_id), idx.get(p.visita_id)]);
  const pts = equipos.map(e => e.pts);
  const foto = () => {
    const estado = [], orden = [];
    for (let i = 0; i < n; i++) {
      let mayor = 0, mayorIgual = 0;
      for (let j = 0; j < n; j++) { if (j === i) continue; if (pts[j] > pts[i]) mayor++; if (pts[j] >= pts[i]) mayorIgual++; }
      const dentro = mayorIgual < cupos, fuera = mayor >= cupos;
      estado.push(dentro ? 'D' : fuera ? 'F' : 'E');
      orden.push(dentro || !fuera ? `${mayor}-${mayorIgual}` : '-');
    }
    return { clasif: estado.join(''), orden: orden.join('|') };
  };
  const resultado = faltan.map(() => ({ clasif: false, orden: false }));
  const aplicar = (k, r, signo) => {
    const [l, v] = pares[k];
    if (r === 0) pts[l] += 3 * signo; else if (r === 1) { pts[l] += signo; pts[v] += signo; } else pts[v] += 3 * signo;
  };
  // Recorre las combinaciones de los demás partidos y, en cada una, compara
  // las tres fotos posibles del partido k.
  for (let k = 0; k < pares.length; k++) {
    const otros = pares.map((_, i) => i).filter(i => i !== k);
    const paso = m => {
      if (resultado[k].clasif && resultado[k].orden) return;
      if (m === otros.length) {
        const fotos = [0, 1, 2].map(r => { aplicar(k, r, 1); const f = foto(); aplicar(k, r, -1); return f; });
        if (new Set(fotos.map(f => f.clasif)).size > 1) resultado[k].clasif = true;
        if (new Set(fotos.map(f => f.orden)).size > 1) resultado[k].orden = true;
        return;
      }
      for (let r = 0; r < 3; r++) { aplicar(otros[m], r, 1); paso(m + 1); aplicar(otros[m], r, -1); }
    };
    paso(0);
  }
  return resultado;
}

// Cota cuando hay demasiados partidos para recorrerlos todos: compara los
// puntos actuales de cada uno con el máximo que pueden alcanzar los demás.
function acotar(equipos, faltan) {
  const restan = new Map(equipos.map(e => [e.id, 0]));
  faltan.forEach(p => { restan.set(p.local_id, restan.get(p.local_id) + 1); restan.set(p.visita_id, restan.get(p.visita_id) + 1); });
  const max = e => e.pts + 3 * restan.get(e.id);
  return {
    peorMayorIgual: equipos.map(e => equipos.filter(o => o !== e && max(o) >= e.pts).length),
    peorMayor: equipos.map(e => equipos.filter(o => o !== e && max(o) > e.pts).length),
    mejorMayor: equipos.map(e => equipos.filter(o => o !== e && o.pts > max(e)).length),
  };
}

async function main() {
  await db.init();
  const campeonato = await db.get("SELECT id, nombre, formato FROM campeonatos WHERE estado = 'activo' ORDER BY id DESC LIMIT 1");
  if (!campeonato) throw new Error('No hay un campeonato activo');
  const retiros = leerRetirados();
  const cupos = 4; // Clausura: 4 a semifinales. ADULTO del Nocturno: 4 por grupo a cuartos.
  const salida = [];
  const log = (t = '') => { salida.push(t); console.log(t); };
  log(`${campeonato.nombre} — análisis de clasificación al ${new Date().toLocaleDateString('es-CL')}`);
  log(`Clasifican los ${cupos} primeros. Análisis solo por puntos: un empate en puntos lo define la diferencia de gol.`);

  const series = (await db.all('SELECT DISTINCT serie FROM equipos WHERE campeonato_id = ?', [campeonato.id]))
    .map(r => r.serie).sort((a, b) => ORDEN.indexOf(a) - ORDEN.indexOf(b));
  for (const serie of series) {
    const ajustes = await ajustesVigentes(campeonato.id, serie);
    const grupos = (await db.all('SELECT DISTINCT grupo FROM equipos WHERE campeonato_id = ? AND serie = ? ORDER BY grupo', [campeonato.id, serie])).map(r => r.grupo);
    for (const grupo of grupos) {
      const equipos = await db.all('SELECT id, nombre FROM equipos WHERE campeonato_id = ? AND serie = ? AND grupo = ?', [campeonato.id, serie, grupo]);
      const simulados = await simularRetiros(ajustes, equipos, retiros.filter(r => r.serie === serie));
      const tabla = await calcularTabla(campeonato.id, serie, grupo, ajustes);
      const enCarrera = tabla.filter(e => !e.descalificado);
      const fuera = new Set(tabla.filter(e => e.descalificado).map(e => e.id));
      const partidos = await db.all(
        `SELECT p.id, p.fecha, p.estado, p.local_id, p.visita_id, l.nombre AS local, v.nombre AS visita
         FROM partidos p JOIN equipos l ON l.id = p.local_id JOIN equipos v ON v.id = p.visita_id
         WHERE l.campeonato_id = ? AND p.serie = ? AND p.grupo = ? AND p.fase = 'grupos' ORDER BY p.fecha`,
        [campeonato.id, serie, grupo]
      );
      const faltan = partidos.filter(p => p.estado !== 'jugado' && !ajustes.porPartido[p.id] && !ajustes.anulados[p.id]
        && !(ajustes.mutuos && ajustes.mutuos[p.id]) && !fuera.has(p.local_id) && !fuera.has(p.visita_id));
      const exacto = faltan.length <= MAX_EXACTO;
      const r = exacto ? recorrer(enCarrera, faltan) : acotar(enCarrera, faltan);
      const restan = id => faltan.filter(p => p.local_id === id || p.visita_id === id).length;

      log();
      log(`═══ ${SERIES[serie] || serie}${grupos.length > 1 ? ` grupo ${grupo}` : ''} — faltan ${faltan.length} partidos${exacto ? '' : ' (análisis aproximado: demasiados partidos para recorrerlos todos)'}`);
      simulados.forEach(s => log(`  Retiro simulado (no registrado): ${s}`));
      log('  Pos  Equipo            PJ  Pts  Faltan  Máx  Situación');
      enCarrera.forEach((e, i) => {
        let estado;
        if (enCarrera.length <= cupos) estado = 'CLASIFICADO (no hay más equipos que cupos)';
        else if (r.peorMayorIgual[i] < cupos) estado = r.peorMayorIgual[i] === 0 ? 'CLASIFICADO y asegura el 1º lugar' : 'CLASIFICADO';
        else if (r.peorMayor[i] < cupos) estado = 'CLASIFICADO salvo desempate (diferencia de gol)';
        else if (r.mejorMayor[i] >= cupos) estado = 'ELIMINADO';
        else estado = 'En carrera';
        const pa = restan(e.id);
        log(`  ${String(i + 1).padStart(2)}º  ${e.nombre.padEnd(16)} ${String(e.pj).padStart(3)} ${String(e.pts).padStart(4)} ${String(pa).padStart(6)} ${String(e.pts + 3 * pa).padStart(5)}  ${estado}`);
      });
      tabla.filter(e => e.descalificado).forEach(e => log(`   —   ${e.nombre.padEnd(16)} retirado / descalificado${ajustes.descalificados[e.id] && ajustes.descalificados[e.id].simulado ? ' (simulado)' : ''}`));
      // Un partido de un retirado que su resolución no alcanza (el partido del
      // hecho) no cambia la tabla, pero sin resolución propia no deja generar
      // las eliminatorias. Se avisa aparte porque no figura entre los que faltan.
      const sinResolver = partidos.filter(p => p.estado !== 'jugado' && !ajustes.porPartido[p.id] && !ajustes.anulados[p.id]
        && !(ajustes.mutuos && ajustes.mutuos[p.id])
        && [p.local_id, p.visita_id].some(id => ajustes.descalificados[id] && !ajustes.descalificados[id].simulado));
      if (sinResolver.length) log(`  ⚠ Sin resolución (bloquean las eliminatorias; homologar o WO mutuo): ${sinResolver.map(p => `F${p.fecha} ${p.local}-${p.visita}`).join(' · ')}`);
      if (faltan.length) log(`  Faltan: ${faltan.map(p => `F${p.fecha} ${p.local}-${p.visita}${p.estado === 'aplazado' ? ' (pendiente)' : ''}`).join(' · ')}`);
      if (faltan.length && exacto && enCarrera.length > cupos) {
        const imp = importanciaDePartidos(enCarrera, faltan, cupos);
        const nombre = p => `F${p.fecha} ${p.local}-${p.visita}`;
        const deciden = faltan.filter((p, i) => imp[i].clasif);
        const orden = faltan.filter((p, i) => !imp[i].clasif && imp[i].orden);
        const nada = faltan.filter((p, i) => !imp[i].clasif && !imp[i].orden);
        if (deciden.length) log(`  ► Deciden quién clasifica: ${deciden.map(nombre).join(' · ')}`);
        if (orden.length) log(`  ► Solo cambian el orden de los clasificados (cruces de semifinal): ${orden.map(nombre).join(' · ')}`);
        if (nada.length) log(`  ► No cambian nada (completan el fixture): ${nada.map(nombre).join(' · ')}`);
      }
    }
  }
  const dir = path.join(__dirname, 'informes');
  fs.mkdirSync(dir, { recursive: true });
  const archivo = path.join(dir, `clasificacion-${new Date().toISOString().slice(0, 10)}.txt`);
  fs.writeFileSync(archivo, salida.join('\n') + '\n');
  console.log(`\n✅ Guardado en ${archivo}`);
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('ERROR:', e.message); process.exit(1); });
