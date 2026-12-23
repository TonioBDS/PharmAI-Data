#!/usr/bin/env node
/**
 * Bases étrangères : reconnaître par son code une boîte achetée en Italie, aux États-Unis ou en
 * Pologne, avec sa substance rapprochée du nom français (voir substances.mjs).
 *
 *   node catalog/etranger/build.mjs --country it --fr build/catalog-fr.db --download [--save dossier] [--out …]
 *   node catalog/etranger/build.mjs --country it --fr build/catalog-fr.db --input dossier [--out …]
 *
 * Codes enregistrés (colonne boites.code), tels que l'app les lit sur la boîte :
 *   it  numéro AIC à 9 chiffres
 *   us  code-barres UPC sur 13 chiffres : 0 + 3 + NDC à 10 chiffres + clé
 *   pl  GTIN sur 13 chiffres
 *
 * Structure produite : schema.json. produits.substances : « id=dosage;id=dosage », où le dosage
 * vaut pour une unité de prise (comprimé, sachet…) ou est écrit avec son volume (« 160 mg/5mL »).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { frenchIndex, substanceKey, toFrench } from './substances.mjs';

const USER_AGENT = 'PharmAI-Data (+https://github.com/TonioBDS/PharmAI-Data)';

export const SOURCES = {
  it: 'AIFA, Agenzia Italiana del Farmaco (CC BY 4.0)',
  us: 'openFDA, National Drug Code Directory (CC0)',
  pl: 'Rejestr Produktów Leczniczych, Centrum e-Zdrowia (CC BY 4.0)',
};

/** Ajoute la clé de contrôle GS1 (modulo 10). */
export function withCheckDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += Number(body[i]) * w;
  return body + String((10 - (sum % 10)) % 10);
}

/** CSV de l'AIFA : séparateur « ; », guillemets facultatifs, un champ peut contenir un retour à la ligne. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ';') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  const [head, ...body] = rows;
  const names = head.map((h) => h.replace(/^\uFEFF/, '').trim());
  return body.filter((r) => r.length >= names.length).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i].trim()])));
}

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

// ---------- Italie ----------

const IT_UNITS = [
  [/^(?:compress[ae]|cpr|comresse|liofilizzati|confetti)$/, 'tablet'],
  [/^(?:capsul[ae]|caspule|cps)$/, 'capsule'],
  [/^(?:pastigli[ae]|caramelle|gomme)$/, 'lozenge'],
  [/^bustin[ae]$/, 'sachet'],
  [/^(?:suppost[ae]|ovul[oi])$/, 'suppository'],
  [/^fial[ae]$/, 'ampoule'],
  [/^cerott[oi]$/, 'patch'],
  [/^siringh?[ae]$/, 'syringe'],
  [/^penn[ae]$/, 'pen'],
  [/^flacon(?:e|i|cino|cini)$/, 'bottle'],
  [/^tub[oi]$/, 'tube'],
];

/** « 500 MG COMPRESSE-20 COMPRESSE » → 20 comprimés. Le dernier nombre suivi d'une unité connue. */
export function italianPack(description) {
  const s = clean(description).toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ');
  let found = null;
  for (const m of s.matchAll(/(?<![\d.,/])(\d{1,4}) (?:x 1 )?([a-z]+)/g)) {
    const unit = IT_UNITS.find(([re]) => re.test(m[2]))?.[1];
    if (unit && Number(m[1]) > 0) found = { unit, count: Number(m[1]) };
  }
  return found;
}

/** Dosage écrit en tête : « 500 MG COMPRESSE… », « bambini 250 mg supposte » ; pas « 120 mg/5 ml ». */
function italianStrength(description) {
  const m = /^\D{0,30}?(\d+(?:[.,]\d+)?) ?(mg|g|mcg|microgrammi)\b(?! ?[/+])/i.exec(clean(description));
  if (!m) return null;
  return `${m[1].replace(',', '.')} ${/^mi?c/i.test(m[2]) ? 'µg' : m[2].toLowerCase()}`;
}

const IT_MASS = { milligrammi: 'mg', grammi: 'g', microgrammi: 'µg' };
const IT_UNKNOWN = /^(?:n\.?d\.?|-|)$/i;

export function* italy({ packs, actives }) {
  const byCode = new Map();
  for (const r of parseCsv(actives)) {
    if (IT_UNKNOWN.test(r.PRINCIPIO_ATTIVO)) continue;
    if (!byCode.has(r.CODICE_AIC)) byCode.set(r.CODICE_AIC, []);
    byCode.get(r.CODICE_AIC).push(r);
  }
  for (const r of parseCsv(packs)) {
    if (!/^\d{9}$/.test(r.CODICE_AIC) || !r.STATO_AMMINISTRATIVO.startsWith('Autorizz')) continue;
    const homeopathy = /omeopat/i.test(`${r.TIPO_PROCEDURA} ${r.DENOMINAZIONE} ${r.DESCRIZIONE} ${r.FORMA}`);
    const rows = byCode.get(r.CODICE_AIC) ?? [];
    let list = rows.map((a) => {
      const n = Number(a.QUANTITA.replace(',', '.'));
      return { name: a.PRINCIPIO_ATTIVO, dosage: n > 0 && IT_MASS[a.UNITA_MISURA] ? `${n} ${IT_MASS[a.UNITA_MISURA]}` : null };
    });
    if (list.length === 0 && !IT_UNKNOWN.test(r.PA_ASSOCIATI)) list = r.PA_ASSOCIATI.split(/ \+ |, |\//).map((name) => ({ name, dosage: null }));
    const strength = italianStrength(r.DESCRIZIONE);
    // Une seule substance : le dosage écrit sur la boîte fait foi
    if (list.length === 1 && strength) list[0].dosage = strength;
    const pack = italianPack(r.DESCRIZIONE);
    yield {
      code: r.CODICE_AIC,
      name: strength && !r.DENOMINAZIONE.includes(strength.split(' ')[0]) ? `${r.DENOMINAZIONE} ${strength}` : r.DENOMINAZIONE,
      form: r.FORMA,
      substances: list,
      homeopathy,
      unit: pack?.unit ?? null,
      count: pack?.count ?? null,
      label: r.DESCRIZIONE,
    };
  }
}

// ---------- États-Unis ----------

const US_UNITS = [
  [/^tablet|^caplet/i, 'tablet'],
  [/^capsule/i, 'capsule'],
  [/^lozenge|^gum|^pastille/i, 'lozenge'],
  [/^suppository/i, 'suppository'],
  [/^patch/i, 'patch'],
  [/^film|^strip/i, 'film'],
];
const US_CONTAINERS = [
  [/^bottle/i, 'bottle'],
  [/^tube/i, 'tube'],
  [/^jar/i, 'jar'],
  [/^(?:packet|pouch)/i, 'sachet'],
  [/^ampule/i, 'ampoule'],
  [/^syringe/i, 'syringe'],
];

/**
 * « 1 BOTTLE in 1 CARTON (51316-890-11)  / 20 CAPSULE, LIQUID FILLED in 1 BOTTLE » → 20 gélules ;
 * « 2 BLISTER PACK in 1 CARTON / 12 TABLET in 1 BLISTER PACK » → 24 comprimés.
 */
export function americanPack(description) {
  const levels = clean(description.replace(/\([^)]*\)/g, ' '))
    .split(' / ')
    .map((l) => /^([\d.]+) (.+?) in (\d+) (.+)$/.exec(l.trim()));
  if (levels.some((l) => !l)) return null;
  const last = levels[levels.length - 1];
  const unit = US_UNITS.find(([re]) => re.test(last[2]))?.[1];
  const ratio = (list) => list.reduce((n, l) => (n * Number(l[1])) / Number(l[3]), 1);
  if (unit) {
    const count = ratio(levels);
    return Number.isInteger(count) && count > 0 ? { unit, count } : null;
  }
  // Contenu en ml ou en g : on compte les contenants (« 30 mL in 1 BOTTLE »)
  const container = US_CONTAINERS.find(([re]) => re.test(last[4]))?.[1];
  const count = ratio(levels.slice(0, -1));
  return container && /^(?:ml|g|l|mg)$/i.test(last[2]) && Number.isInteger(count) && count > 0 ? { unit: container, count } : null;
}

/** « 200 mg/1 » → « 200 mg » (par comprimé) ; « 325 mg/15mL » est gardé tel quel. */
export function americanStrength(strength) {
  const s = clean(strength).replace(/^\./, '0.').replace(/\bug\b/, 'µg');
  return s.replace(/\/1$/, '') || null;
}

export function* unitedStates({ products }) {
  for (const r of products) {
    const name = clean(r.brand_name || r.generic_name);
    if (!name) continue;
    const homeopathy = /HOMEOPATHIC/i.test(r.marketing_category ?? '');
    const list = (r.active_ingredients ?? []).map((a) => ({ name: clean(a.name), dosage: americanStrength(a.strength ?? '') }));
    // Le dosage distingue deux boîtes du même nom ; écrit dans le nom seulement s'il est simple
    const dosage = list.length === 1 && /^[\d.]+ (?:mg|g|µg)$/.test(list[0].dosage ?? '') ? list[0].dosage : null;
    for (const p of r.packaging ?? []) {
      const ndc = (p.package_ndc ?? '').replaceAll('-', '');
      if (!/^\d{10}$/.test(ndc)) continue;
      const pack = americanPack(p.description ?? '');
      yield {
        code: `0${withCheckDigit(`3${ndc}`)}`,
        name: dosage && !/\d ?m?c?g\b/i.test(name) ? `${name} ${dosage}` : name,
        form: clean(r.dosage_form),
        substances: list,
        homeopathy,
        unit: pack?.unit ?? null,
        count: pack?.count ?? null,
        label: null,
      };
    }
  }
}

// ---------- Pologne ----------

const PL_UNITS = [
  [/^tabl/, 'tablet'],
  [/^kaps/, 'capsule'],
  [/^pastyl/, 'lozenge'],
  [/^plast/, 'patch'],
  [/^czopk/, 'suppository'],
  [/^y?dawk/, 'dose'],
];
const PL_CONTAINERS = [
  [/^sasz|^toreb/, 'sachet'],
  [/^amp\.-strzyk|^strzyk/, 'syringe'],
  [/^amp/, 'ampoule'],
  [/^wstrzyk/, 'pen'],
  [/^butel|^fl\.|^fiol|^poj/, 'bottle'],
  [/^tuba/, 'tube'],
];

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) => (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : (XML_ENTITIES[name] ?? m)));

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], clean(unescapeXml(m[2]))]));
}

/** Contenu d'une boîte : première <jednostkaOpakowania>, « 24 tabl. », « 10 sasz. ». */
export function polishPack(units) {
  const u = units[0];
  if (!u) return null;
  const outer = Number(u.liczbaOpakowan) || 1;
  const inner = Number((u.pojemnosc ?? '').replace(',', '.'));
  const unit = PL_UNITS.find(([re]) => re.test(u.jednostkaPojemnosci ?? ''))?.[1];
  if (unit && Number.isInteger(inner) && inner > 0) return { unit, count: outer * inner };
  const container = PL_CONTAINERS.find(([re]) => re.test(u.rodzajOpakowania ?? ''))?.[1];
  return container ? { unit: container, count: outer } : null;
}

export function* poland({ xml }) {
  for (const m of xml.matchAll(/<produktLeczniczy ([^>]*)>([\s\S]*?)<\/produktLeczniczy>/g)) {
    const p = attributes(m[1]);
    if (p.rodzajPreparatu !== 'ludzki') continue;
    const list = [...m[2].matchAll(/<substancjaCzynna ([^>]*)>/g)]
      .map((x) => attributes(x[1]))
      .filter((s) => s.nazwaSubstancji)
      .map((s) => {
        const unit = (s.jednostkaMiaryIlosciSubstancji ?? '').replace(/^mcg/, 'µg');
        const per = s.jednostkaMiaryIlosciPreparatu;
        const perText = per && !/^(?:yTabletka|tabl\.|kaps\.)$/.test(per) ? `/${s.iloscPreparatu || ''}${per}` : '';
        return { name: s.nazwaSubstancji, dosage: s.iloscSubstancji && unit ? `${s.iloscSubstancji.replace(',', '.')} ${unit}${perText}` : null };
      });
    // Une seule substance sans quantité : le dosage du médicament (« 2,5 mg »)
    if (list.length === 1 && !list[0].dosage && /^\d+(?:[.,]\d+)? (?:mg|g|mcg)$/.test(p.moc ?? '')) list[0].dosage = p.moc.replace(',', '.').replace('mcg', 'µg');
    const homeopathy = /homeop/i.test(m[1]);
    const strength = p.moc && p.moc !== '-' && p.moc.length <= 25 && !p.nazwaProduktu.includes(p.moc) ? p.moc : null;
    for (const o of m[2].matchAll(/<opakowanie ([^>]*)>([\s\S]*?)<\/opakowanie>/g)) {
      const a = attributes(o[1]);
      const code = (a.kodGTIN ?? '').replace(/^0+/, '').padStart(13, '0');
      if (a.skasowane === 'TAK' || !a.kodGTIN || !/^\d{13}$/.test(code) || /^0+$/.test(code)) continue;
      const pack = polishPack([...o[2].matchAll(/<jednostkaOpakowania ([^>]*)>/g)].map((x) => attributes(x[1])));
      yield {
        code,
        name: strength ? `${p.nazwaProduktu} ${strength}` : p.nazwaProduktu,
        form: p.nazwaPostaciFarmaceutycznej,
        substances: list,
        homeopathy,
        unit: pack?.unit ?? null,
        count: pack?.count ?? null,
        label: null,
      };
    }
  }
}

// ---------- Base ----------

const READERS = { it: italy, us: unitedStates, pl: poland };

/** Écrit la base d'un pays. `french` : lignes { cis, substance, nature } du catalogue français. */
export function buildForeign(outPath, country, sources, french, equivalences) {
  const index = frenchIndex(french);
  const names = new Set(french.map((r) => r.substance));
  const manual = {};
  for (const [foreign, fr] of Object.entries(equivalences)) {
    if (fr !== null && !names.has(fr)) throw new Error(`Équivalence ${foreign} : « ${fr} » absent de la base française`);
    manual[substanceKey(foreign).key] = fr;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp`;
  rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(`
    PRAGMA journal_mode = OFF;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE substances (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, fr TEXT, exact INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE produits (id INTEGER PRIMARY KEY, nom TEXT NOT NULL, forme TEXT, substances TEXT NOT NULL, homeopathie INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE boites (code TEXT PRIMARY KEY, produit INTEGER NOT NULL, unite TEXT, nombre INTEGER, libelle TEXT) WITHOUT ROWID;
    BEGIN;
  `);
  const insSubstance = db.prepare('INSERT INTO substances (id, nom, fr, exact) VALUES (?, ?, ?, ?)');
  const insProduct = db.prepare('INSERT INTO produits (id, nom, forme, substances, homeopathie) VALUES (?, ?, ?, ?, ?)');
  const insBox = db.prepare('INSERT OR IGNORE INTO boites (code, produit, unite, nombre, libelle) VALUES (?, ?, ?, ?, ?)');

  const substanceIds = new Map();
  const productIds = new Map();
  const frenchOf = new Map();
  const counts = { substances: 0, produits: 0, boites: 0, rapprochees: 0, homeopathie: 0 };
  const substanceId = (name, homeopathy) => {
    const key = `${homeopathy ? 'h' : ''}|${name}`;
    let known = substanceIds.get(key);
    if (!known) {
      const fr = homeopathy ? null : toFrench(name, index, manual);
      known = { id: ++counts.substances, fr: fr?.name ?? null };
      insSubstance.run(known.id, name, known.fr, fr?.exact ? 1 : 0);
      substanceIds.set(key, known);
      frenchOf.set(known.id, [name, known.fr, fr?.exact ?? false]);
    }
    return known;
  };

  // Empreinte du contenu : sans changement, la base n'est pas republiée (ni retéléchargée par les téléphones)
  const content = createHash('sha256');
  for (const b of READERS[country](sources)) {
    const list = [];
    const seen = new Set();
    let matched = true;
    for (const s of b.substances) {
      const name = clean(s.name);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const known = substanceId(name, b.homeopathy);
      if (!known.fr) matched = false;
      list.push(`${known.id}=${(s.dosage ?? '').replaceAll(';', ',')}`);
    }
    const row = [clean(b.name), clean(b.form) || null, list.join(';'), b.homeopathy ? 1 : 0];
    const key = JSON.stringify(row);
    let product = productIds.get(key);
    if (!product) {
      product = ++counts.produits;
      insProduct.run(product, ...row);
      productIds.set(key, product);
    }
    if (insBox.run(b.code, product, b.unit, b.count, clean(b.label) || null).changes) {
      counts.boites++;
      content.update(JSON.stringify([b.code, key, list.map((x) => frenchOf.get(Number(x.split('=')[0]))), b.unit, b.count, b.label]));
      if (b.homeopathy) counts.homeopathie++;
      else if (matched && list.length) counts.rapprochees++;
    }
  }

  const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  meta.run('country', country);
  meta.run('source', SOURCES[country]);
  meta.run('generated_at', new Date().toISOString());
  meta.run('content_sha', content.digest('hex'));
  for (const [k, v] of Object.entries(counts)) meta.run(k, String(v));
  db.exec('COMMIT; VACUUM;');
  db.close();
  renameSync(tmp, outPath);
  return counts;
}

// ---------- Téléchargement ----------

async function get(url) {
  let error;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, attempt * 5000));
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { body: Buffer.from(await res.arrayBuffer()), link: res.headers.get('link') };
    } catch (err) {
      error = err;
    }
  }
  throw new Error(`Téléchargement impossible : ${url} (${error.message})`);
}

const AIFA = 'https://drive.aifa.gov.it/farmaci/';
const RPL = 'https://rejestry.ezdrowie.gov.pl/api/rpl/medicinal-products/public-pl-report/6.0.0/overall.xml';
const FDA = 'https://api.fda.gov/drug/ndc.json';

/** Télécharge les fichiers officiels d'un pays : { nom de fichier: contenu }. */
async function download(country) {
  if (country === 'it') return { 'confezioni.csv': (await get(`${AIFA}confezioni.csv`)).body, 'PA_confezioni.csv': (await get(`${AIFA}PA_confezioni.csv`)).body };
  if (country === 'pl') return { 'overall.xml': (await get(RPL)).body };
  const files = {};
  for (const type of ['HUMAN OTC DRUG', 'HUMAN PRESCRIPTION DRUG']) {
    let url = `${FDA}?search=product_type:%22${type.replaceAll(' ', '+')}%22&limit=1000&sort=product_ndc:asc`;
    for (let page = 0; url; page++) {
      const { body, link } = await get(url);
      files[`${type.split(' ')[1].toLowerCase()}-${String(page).padStart(3, '0')}.json`] = body;
      url = /<([^>]+)>;\s*rel="?next"?/i.exec(link ?? '')?.[1] ?? null;
    }
  }
  return files;
}

/** Fichiers officiels → entrée du lecteur de chaque pays. */
function toSources(country, files) {
  const text = (name) => new TextDecoder('utf-8').decode(files[name]);
  if (country === 'it') return { packs: text('confezioni.csv'), actives: text('PA_confezioni.csv') };
  if (country === 'pl') return { xml: text('overall.xml') };
  return { products: Object.keys(files).sort().flatMap((name) => JSON.parse(text(name)).results) };
}

function parseArgs(argv) {
  const args = { country: null, fr: null, input: null, save: null, download: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    if (name === 'download') args.download = true;
    else if (name in args) args[name] = argv[++i];
    else throw new Error(`Option inconnue : ${argv[i]}`);
  }
  if (!READERS[args.country]) throw new Error(`--country : ${Object.keys(READERS).join(', ')}`);
  if (!args.fr) throw new Error('--fr : catalogue français (catalog-fr.db) nécessaire au rapprochement des substances');
  if (!args.input && !args.download) throw new Error('Préciser --input <dossier> ou --download');
  args.out ??= `build/foreign-${args.country}.db`;
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = args.download ? await download(args.country) : Object.fromEntries(readdirSync(args.input).map((name) => [name, readFileSync(join(args.input, name))]));
  if (args.save) {
    mkdirSync(args.save, { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(args.save, name), body);
  }
  const ref = new DatabaseSync(args.fr, { readOnly: true });
  const french = ref.prepare('SELECT cis, substance, nature FROM compositions').all();
  ref.close();
  const { substances: equivalences } = JSON.parse(readFileSync(join(import.meta.dirname, 'equivalences.json'), 'utf8'));
  const counts = buildForeign(args.out, args.country, toSources(args.country, files), french, equivalences);
  console.log(`Base écrite dans ${args.out} :`, counts);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
