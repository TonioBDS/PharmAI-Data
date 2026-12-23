#!/usr/bin/env node
/**
 * Contrôles de cohérence d'une base étrangère avant publication. Un seul échec = rien n'est publié.
 *
 *   node scripts/check-foreign.mjs --country it --db build/foreign-it.db --gz build/foreign-it.db.gz
 *        [--previous build/previous/manifest.json] [--accept-variation] [--counts-out build/counts.json]
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readPayload } from './sign.mjs';

const ROOT = join(import.meta.dirname, '..');

export function checkForeign({ db, known, maxVariation, schema, compressedSize, previous, acceptVariation = false }) {
  const errors = [];
  const integrity = db.prepare('PRAGMA integrity_check').get();
  if (Object.values(integrity)[0] !== 'ok') errors.push(`Base corrompue : ${JSON.stringify(integrity)}`);
  for (const [table, columns] of Object.entries(schema.tables)) {
    const actual = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    const missing = columns.filter((c) => !actual.includes(c));
    if (missing.length) errors.push(`${table} : ${missing.join(', ')} absent`);
  }
  if (errors.length) return { counts: {}, errors };

  const counts = {};
  for (const [table, min] of Object.entries(known.minimum)) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    if (counts[table] < min) errors.push(`${table} : ${counts[table]} lignes, minimum ${min}`);
    const before = previous?.[table];
    if (!before || acceptVariation) continue;
    const change = (counts[table] - before) / before;
    if (Math.abs(change) > maxVariation[table]) errors.push(`${table} : ${before} → ${counts[table]} lignes (${(change * 100).toFixed(1)} %, maximum ± ${maxVariation[table] * 100} %)`);
  }

  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]));
  const medicines = Number(meta.boites) - Number(meta.homeopathie);
  const matched = medicines > 0 ? Number(meta.rapprochees) / medicines : 0;
  if (matched < known.matched) errors.push(`Substances rapprochées du français : ${(matched * 100).toFixed(1)} % des boîtes, minimum ${known.matched * 100} %`);

  const box = db.prepare('SELECT p.nom, p.substances, b.unite, b.nombre FROM boites b JOIN produits p ON p.id = b.produit WHERE b.code = ?');
  const substance = db.prepare('SELECT fr FROM substances WHERE id = ?');
  for (const k of known.boxes) {
    const row = box.get(k.code);
    if (!row) {
      errors.push(`Boîte ${k.code} (${k.name}) introuvable`);
      continue;
    }
    const french = row.substances.split(';').map((s) => substance.get(Number(s.split('=')[0]))?.fr ?? '');
    if (!row.nom.toLowerCase().includes(k.name.toLowerCase())) errors.push(`Boîte ${k.code} : « ${row.nom} » au lieu de ${k.name}`);
    if (!french.some((f) => f.includes(k.fr))) errors.push(`Boîte ${k.code} (${k.name}) : ${k.fr} absent (${french.join(', ')})`);
    if (row.unite !== k.unit || row.nombre !== k.count) errors.push(`Boîte ${k.code} (${k.name}) : ${row.nombre} ${row.unite} au lieu de ${k.count} ${k.unit}`);
  }

  const { min, max } = known.compressedSize;
  if (compressedSize < min || compressedSize > max) errors.push(`Taille compressée ${compressedSize} octets hors de [${min}, ${max}]`);
  return { counts, errors };
}

function main() {
  const argv = process.argv.slice(2);
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const country = value('--country');
  const known = JSON.parse(readFileSync(join(ROOT, 'catalog', 'etranger', 'known.json'), 'utf8'));
  const schema = JSON.parse(readFileSync(join(ROOT, 'catalog', 'etranger', 'schema.json'), 'utf8'));
  let previous = null;
  try {
    previous = readPayload(JSON.parse(readFileSync(value('--previous'), 'utf8'))).files?.[`foreign-${country}`]?.counts ?? null;
  } catch {
    // premier lancement : pas de base publiée
  }
  const db = new DatabaseSync(value('--db'), { readOnly: true });
  const { counts, errors } = checkForeign({
    db,
    known: known[country],
    maxVariation: known.maxVariation,
    schema,
    compressedSize: statSync(value('--gz')).size,
    previous,
    acceptVariation: argv.includes('--accept-variation'),
  });
  db.close();
  console.log('Lignes :', counts, previous ? `(précédent : ${JSON.stringify(previous)})` : '(première base)');
  if (errors.length) {
    console.error(`${errors.length} contrôle(s) en échec :\n- ${errors.join('\n- ')}`);
    process.exit(1);
  }
  if (value('--counts-out')) writeFileSync(value('--counts-out'), JSON.stringify(counts));
  console.log('Tous les contrôles sont passés.');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
