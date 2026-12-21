#!/usr/bin/env node
/**
 * Catalogue France : construit le catalogue des médicaments (SQLite) à partir des fichiers
 * de la Base de données publique des médicaments (BDPM, ANSM/HAS/UNCAM, Licence Ouverte).
 *
 * Usage :
 *   node catalog/fr/build.mjs --download [--out build/catalog-fr.db]
 *   node catalog/fr/build.mjs --input dossier/avec/fichiers [--out …]
 *
 * Structure produite : catalog/schema.json (attendue par l'app, vérifiée par checks.mjs).
 *
 * Fichiers utilisés (texte, séparés par tabulations, sans en-tête) :
 *   CIS_bdpm.txt        spécialités
 *   CIS_CIP_bdpm.txt    présentations (boîtes, code CIP13)
 *   CIS_COMPO_bdpm.txt  compositions (substances actives)
 *   CIS_GENER_bdpm.txt  groupes génériques (princeps et génériques substituables)
 *
 * Licence des données : mentionner la source et la date de mise à jour, ne pas
 * les altérer. La date de génération est stockée dans la table meta.
 *
 * Codes partagés (homéopathie unitaire) : les codes des tubes 34001… à 34005… ne sont pas dans
 * la BDPM. Les téléphones qui ont reconnu un tube les envoient au serveur central PharmAI
 * (avec l'accord de l'utilisateur), qui publie les couples confirmés « code → CIS, dilution »
 * (`--codes-url`). Ils sont ajoutés aux présentations après vérification (voir addSharedCodes).
 *
 * Note : la BDPM devient « Info Médicament » en janvier 2027 (nouveaux formats
 * sur data.gouv.fr) ; ce script devra être adapté à ce moment-là.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const FILES = ['CIS_bdpm.txt', 'CIS_CIP_bdpm.txt', 'CIS_COMPO_bdpm.txt', 'CIS_GENER_bdpm.txt'];
const BASE_URLS = [
  'https://base-donnees-publique.medicaments.gouv.fr/download/file/',
  'https://base-donnees-publique.medicaments.gouv.fr/telechargement.php?fichier=',
];

function parseArgs(argv) {
  const args = { out: 'build/catalog-fr.db', input: null, download: false, codesUrl: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--input') args.input = argv[++i];
    else if (argv[i] === '--download') args.download = true;
    else if (argv[i] === '--codes-url') args.codesUrl = argv[++i];
  }
  if (!args.input && !args.download) throw new Error('Préciser --input <dossier> ou --download');
  return args;
}

/** Les fichiers BDPM sont historiquement en Windows-1252 ; on accepte aussi l'UTF-8. */
export function decode(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

export function parseTsv(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split('\t').map((c) => c.trim()));
}

/** Texte de recherche : minuscules, sans accents. */
export function searchKey(s) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

async function download(name) {
  const errors = [];
  for (const base of BASE_URLS) {
    const url = base + name;
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'PharmAI-Data (+https://github.com/TonioBDS/PharmAI-Data)' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const head = buf.subarray(0, 200).toString('latin1');
      if (/<html/i.test(head)) throw new Error('page HTML reçue au lieu du fichier');
      return buf;
    } catch (err) {
      errors.push(`${url} : ${err.message}`);
    }
  }
  throw new Error(`Téléchargement impossible de ${name}\n${errors.join('\n')}`);
}

/** Laboratoire désigné par le 5e chiffre d'un code d'homéopathie (Club Inter Pharmaceutique). */
const HOMEOPATHY_LABS = { 1: 'WELEDA', 2: 'LEHNING', 3: 'BOIRON', 4: 'ROCAL', 5: null };
const DILUTION = /^(?:\d{1,4} (?:CH|DH|K|MK)|LM\d{1,2})$/;
export const SHARED_CODE_STATUS = 'Code partagé par les utilisateurs';

/**
 * Ajoute les codes d'homéopathie confirmés par les téléphones (réponse de /v1/codes/confirmed).
 * Retenus seulement si : code d'homéopathie valide, absent de la BDPM (elle prime), fiche CIS
 * existante, du laboratoire que désigne le code (sauf 34005… : homéopathie générale).
 * Renvoie le nombre de codes ajoutés.
 */
export function addSharedCodes(db, body) {
  const codes = Array.isArray(body?.codes) ? body.codes : [];
  const spec = db.prepare('SELECT titulaire FROM specialites WHERE cis = ?');
  const known = db.prepare('SELECT 1 AS x FROM presentations WHERE cip13 = ?');
  const ins = db.prepare('INSERT INTO presentations (cip13, cip7, cis, libelle, commercialisation, taux_remboursement) VALUES (?, NULL, ?, ?, ?, NULL)');
  let n = 0;
  for (const c of codes) {
    const m = /^3400([1-5])\d{8}$/.exec(String(c?.code ?? ''));
    if (!m || !/^\d{8}$/.test(String(c?.cis ?? '')) || known.get(c.code)) continue;
    const s = spec.get(c.cis);
    const lab = HOMEOPATHY_LABS[m[1]];
    if (!s || (lab && s.titulaire !== lab)) continue;
    const dilution = typeof c.dilution === 'string' && DILUTION.test(c.dilution) ? c.dilution : null;
    ins.run(c.code, c.cis, dilution ? `${dilution} (code partagé par les utilisateurs de PharmAI)` : 'code partagé par les utilisateurs de PharmAI', SHARED_CODE_STATUS);
    n++;
  }
  return n;
}

export function buildDatabase(outPath, sources) {
  const specialites = parseTsv(decode(sources['CIS_bdpm.txt']));
  const presentations = parseTsv(decode(sources['CIS_CIP_bdpm.txt']));
  const compositions = parseTsv(decode(sources['CIS_COMPO_bdpm.txt']));
  const generiques = sources['CIS_GENER_bdpm.txt'] ? parseTsv(decode(sources['CIS_GENER_bdpm.txt'])) : [];

  if (specialites.length < 1 || presentations.length < 1) throw new Error('Fichiers BDPM vides ou illisibles');

  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp`;
  rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(`
    PRAGMA journal_mode = OFF;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE specialites (
      cis TEXT PRIMARY KEY,
      denomination TEXT NOT NULL,
      recherche TEXT NOT NULL,
      forme TEXT,
      voies TEXT,
      statut_amm TEXT,
      commercialisation TEXT,
      titulaire TEXT,
      surveillance_renforcee INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE presentations (
      cip13 TEXT PRIMARY KEY,
      cip7 TEXT,
      cis TEXT NOT NULL,
      libelle TEXT,
      commercialisation TEXT,
      taux_remboursement TEXT
    );
    CREATE TABLE generiques (
      groupe TEXT NOT NULL,
      libelle TEXT,
      cis TEXT NOT NULL,
      type INTEGER
    );
    CREATE TABLE compositions (
      cis TEXT NOT NULL,
      element TEXT,
      substance TEXT NOT NULL,
      dosage TEXT,
      reference_dosage TEXT,
      nature TEXT
    );
  `);

  const insSpec = db.prepare(
    `INSERT OR REPLACE INTO specialites (cis, denomination, recherche, forme, voies, statut_amm, commercialisation, titulaire, surveillance_renforcee)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insPres = db.prepare(
    `INSERT OR REPLACE INTO presentations (cip13, cip7, cis, libelle, commercialisation, taux_remboursement) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insCompo = db.prepare(
    `INSERT INTO compositions (cis, element, substance, dosage, reference_dosage, nature) VALUES (?, ?, ?, ?, ?, ?)`,
  );

  db.exec('BEGIN');
  let nSpec = 0;
  for (const c of specialites) {
    if (!/^\d{8}$/.test(c[0] ?? '') || !c[1]) continue;
    insSpec.run(c[0], c[1], searchKey(c[1]), c[2] || null, c[3] || null, c[4] || null, c[6] || null, c[10] || null, /oui/i.test(c[11] ?? '') ? 1 : 0);
    nSpec++;
  }
  let nPres = 0;
  for (const c of presentations) {
    if (!/^\d{8}$/.test(c[0] ?? '') || !/^\d{13}$/.test(c[6] ?? '')) continue;
    insPres.run(c[6], c[1] || null, c[0], c[2] || null, c[4] || null, c[8] || null);
    nPres++;
  }
  let nCompo = 0;
  for (const c of compositions) {
    if (!/^\d{8}$/.test(c[0] ?? '') || !c[3]) continue;
    insCompo.run(c[0], c[1] || null, c[3], c[4] || null, c[5] || null, c[6] || null);
    nCompo++;
  }
  const insGen = db.prepare('INSERT INTO generiques (groupe, libelle, cis, type) VALUES (?, ?, ?, ?)');
  let nGen = 0;
  for (const c of generiques) {
    if (!c[0] || !/^\d{8}$/.test(c[2] ?? '')) continue;
    insGen.run(c[0], c[1] || null, c[2], Number(c[3]) || 0);
    nGen++;
  }
  const nShared = sources['codes-partages.json'] ? addSharedCodes(db, JSON.parse(sources['codes-partages.json'].toString('utf8'))) : 0;
  nPres += nShared;
  const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  meta.run('source', 'Base de données publique des médicaments (base-donnees-publique.medicaments.gouv.fr)');
  meta.run('generated_at', new Date().toISOString());
  meta.run('specialites', String(nSpec));
  meta.run('presentations', String(nPres));
  meta.run('compositions', String(nCompo));
  meta.run('generiques', String(nGen));
  meta.run('codes_partages', String(nShared));
  db.exec('COMMIT');
  db.exec(`
    CREATE INDEX presentations_cis ON presentations(cis);
    CREATE INDEX compositions_cis ON compositions(cis);
    CREATE INDEX generiques_cis ON generiques(cis);
    CREATE INDEX generiques_groupe ON generiques(groupe);
    CREATE INDEX specialites_recherche ON specialites(recherche);
    VACUUM;
  `);
  db.close();
  renameSync(tmp, outPath);
  return { specialites: nSpec, presentations: nPres, compositions: nCompo, generiques: nGen };
}

/** Codes confirmés par le serveur central ; null s'il ne répond pas (le catalogue part sans eux). */
async function fetchSharedCodes(url) {
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'PharmAI-Data (+https://github.com/TonioBDS/PharmAI-Data)' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.codes)) throw new Error('réponse inattendue');
    return Buffer.from(JSON.stringify({ codes: body.codes }));
  } catch (err) {
    console.warn(`Codes partagés indisponibles (${err.message}) : catalogue sans eux`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sources = {};
  for (const name of FILES) {
    sources[name] = args.download ? await download(name) : readFileSync(join(args.input, name));
    if (args.download && process.env.BDPM_SAVE_DIR) {
      mkdirSync(process.env.BDPM_SAVE_DIR, { recursive: true });
      writeFileSync(join(process.env.BDPM_SAVE_DIR, name), sources[name]);
    }
  }
  if (args.codesUrl) {
    const codes = await fetchSharedCodes(args.codesUrl);
    if (codes) {
      sources['codes-partages.json'] = codes;
      if (process.env.BDPM_SAVE_DIR) writeFileSync(join(process.env.BDPM_SAVE_DIR, 'codes-partages.json'), codes);
    }
  }
  const counts = buildDatabase(args.out, sources);
  console.log(`Catalogue écrit dans ${args.out} :`, counts);
  if (counts.specialites < 1000 && args.download) {
    throw new Error('Moins de 1 000 spécialités : fichier probablement tronqué, catalogue non publié');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
