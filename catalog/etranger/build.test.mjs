import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { checkForeign } from '../../scripts/check-foreign.mjs';
import { americanPack, americanStrength, buildForeign, italianPack, parseCsv, polishPack, withCheckDigit } from './build.mjs';
import { frenchIndex, substanceKey, toFrench } from './substances.mjs';

const FRENCH = [
  { cis: '1', substance: 'PARACÉTAMOL', nature: 'SA' },
  { cis: '2', substance: 'IBUPROFÈNE (LYSINATE D\')', nature: 'SA' },
  { cis: '2', substance: 'IBUPROFÈNE', nature: 'FT' },
  { cis: '3', substance: 'CHLORHYDRATE DE LOPÉRAMIDE', nature: 'SA' },
  { cis: '4', substance: 'ACIDE ACÉTYLSALICYLIQUE', nature: 'SA' },
  { cis: '5', substance: 'ACIDE FOLIQUE', nature: 'SA' },
  { cis: '6', substance: 'CHLORURE DE SODIUM', nature: 'SA' },
  { cis: '7', substance: 'CHLORURE DE POTASSIUM', nature: 'SA' },
  { cis: '8', substance: 'ESTRADIOL', nature: 'SA' },
  { cis: '9', substance: 'BUTYLBROMURE DE SCOPOLAMINE', nature: 'SA' },
  { cis: '10', substance: 'CÉFUROXIME', nature: 'SA' },
  { cis: '11', substance: 'FERRUM METALLICUM POUR PRÉPARATIONS HOMÉOPATHIQUES', nature: 'SA' },
];
const EQUIVALENCES = {
  ACETAMINOPHEN: 'PARACÉTAMOL',
  'SCOPOLAMINA BUTILBROMURO': 'BUTYLBROMURE DE SCOPOLAMINE',
  'CEFUROXIME AXETIL': 'CÉFUROXIME',
};
const manual = Object.fromEntries(Object.entries(EQUIVALENCES).map(([k, v]) => [substanceKey(k).key, v]));
const index = frenchIndex(FRENCH);
const fr = (name) => toFrench(name, index, manual);

describe('rapprochement des substances', () => {
  it('reconnaît la même substance en italien, en latin et en anglais', () => {
    for (const name of ['PARACETAMOLO', 'Paracetamolum', 'ACETAMINOPHEN']) expect(fr(name)).toEqual({ name: 'PARACÉTAMOL', exact: true });
    for (const name of ['ACIDO ACETILSALICILICO', 'Acidum acetylsalicylicum']) expect(fr(name)?.name).toBe('ACIDE ACÉTYLSALICYLIQUE');
    expect(fr('FOLIC ACID')?.name).toBe('ACIDE FOLIQUE');
    expect(fr('SCOPOLAMINA BUTILBROMURO')?.name).toBe('BUTYLBROMURE DE SCOPOLAMINE');
  });

  it('met le sel de côté mais ne dit plus que le dosage est comparable', () => {
    expect(fr('LOPERAMIDE CLORIDRATO')).toEqual({ name: 'CHLORHYDRATE DE LOPÉRAMIDE', exact: false });
    expect(fr('IBUPROFENE SALE DI LISINA')).toEqual({ name: 'IBUPROFÈNE', exact: false });
    expect(fr('CEFUROXIME AXETIL')).toEqual({ name: 'CÉFUROXIME', exact: false });
    expect(fr('IBUPROFEN DIHYDRATE')?.exact ?? false).toBe(false);
    expect(fr('Paracetamolum anhydricum')?.exact).toBe(true);
  });

  it('ne confond pas deux sels minéraux, ni deux esters', () => {
    expect(fr('SODIO CLORURO')?.name).toBe('CHLORURE DE SODIUM');
    expect(fr('POTASSIUM CHLORIDE')?.name).toBe('CHLORURE DE POTASSIUM');
    expect(fr('MAGNESIUM CHLORIDE')).toBeNull();
    expect(fr('ESTRADIOL VALERATE')).toBeNull();
  });

  it('laisse sans équivalent ce qu’il ne connaît pas, et ignore les souches homéopathiques', () => {
    expect(fr('NIMESULIDE')).toBeNull();
    expect(fr('')).toBeNull();
    expect([...index.values()].some((n) => /HOMÉO/.test(n))).toBe(false);
  });
});

describe('contenu des boîtes', () => {
  it('Italie', () => {
    expect(italianPack('10 MG COMPRESSE RIVESTITE- 40 COMPRESSE IN BLISTER IN AL/PVC')).toEqual({ unit: 'tablet', count: 40 });
    expect(italianPack('3 G POLVERE PER SOSPENSIONE ORALE-30 BUSTINE')).toEqual({ unit: 'sachet', count: 30 });
    expect(italianPack('91 (7 x 13) compresse')).toEqual({ unit: 'tablet', count: 91 });
    expect(italianPack('1% EMULSIONE CUTANEA- TUBO 30 G')).toBeNull();
  });

  it('États-Unis', () => {
    expect(americanPack('1 BOTTLE in 1 CARTON (51316-890-11)  / 20 CAPSULE, LIQUID FILLED in 1 BOTTLE')).toEqual({ unit: 'capsule', count: 20 });
    expect(americanPack('2 BLISTER PACK in 1 CARTON (1-1-1)  / 12 TABLET in 1 BLISTER PACK')).toEqual({ unit: 'tablet', count: 24 });
    expect(americanPack('3 BOTTLE in 1 CARTON (1-1-1)  / 60 mL in 1 BOTTLE')).toEqual({ unit: 'bottle', count: 3 });
    expect(americanPack('1 KIT in 1 CARTON')).toBeNull();
    expect(americanStrength('200 mg/1')).toBe('200 mg');
    expect(americanStrength('325 mg/15mL')).toBe('325 mg/15mL');
    expect(americanStrength('.5 mg/1')).toBe('0.5 mg');
  });

  it('Pologne', () => {
    expect(polishPack([{ liczbaOpakowan: '', rodzajOpakowania: '', pojemnosc: '24', jednostkaPojemnosci: 'tabl.' }])).toEqual({ unit: 'tablet', count: 24 });
    expect(polishPack([{ liczbaOpakowan: '10', rodzajOpakowania: 'sasz.', pojemnosc: '5', jednostkaPojemnosci: 'g' }])).toEqual({ unit: 'sachet', count: 10 });
    expect(polishPack([])).toBeNull();
  });
});

describe('bases étrangères (extraits réduits)', () => {
  const build = (country, sources) => {
    const out = join(mkdtempSync(join(tmpdir(), 'foreign-')), 'db');
    const counts = buildForeign(out, country, sources, FRENCH, EQUIVALENCES);
    const db = new DatabaseSync(out, { readOnly: true });
    const box = (code) => db.prepare('SELECT p.nom, p.substances, p.homeopathie, b.unite, b.nombre FROM boites b JOIN produits p ON p.id = b.produit WHERE b.code = ?').get(code);
    return { counts, db, box };
  };

  it('calcule la clé et lit les guillemets', () => {
    expect(withCheckDigit('30280006401')).toBe('302800064016');
    expect(parseCsv('A;B\n"x;""y""";2\n')).toEqual([{ A: 'x;"y"', B: '2' }]);
  });

  it('Italie : numéro AIC, boîte suspendue et homéopathie', () => {
    const packs = [
      'CODICE_AIC;DENOMINAZIONE;DESCRIZIONE;STATO_AMMINISTRATIVO;TIPO_PROCEDURA;FORMA;PA_ASSOCIATI',
      '012745028;TACHIPIRINA;500 MG COMPRESSE-10 COMPRESSE;Autorizzata;Procedura Nazionale;Compressa;PARACETAMOLO',
      '012745030;TACHIPIRINA;500 MG COMPRESSE-20 COMPRESSE;Sospesa;Procedura Nazionale;Compressa;PARACETAMOLO',
      '040000001;ARNICA;9 CH GRANULI;Autorizzata;Omeopatico;Granuli;ARNICA MONTANA',
    ].join('\n');
    const { counts, box } = build('it', { packs, actives: 'CODICE_AIC;PRINCIPIO_ATTIVO;QUANTITA;UNITA_MISURA\n012745028;PARACETAMOLO;;\n' });
    expect(counts).toMatchObject({ boites: 2, homeopathie: 1, rapprochees: 1 });
    expect(box('012745028')).toMatchObject({ nom: 'TACHIPIRINA 500 mg', substances: '1=500 mg', unite: 'tablet', nombre: 10 });
    expect(box('040000001')).toMatchObject({ homeopathie: 1 });
  });

  it('États-Unis : code-barres calculé depuis le NDC', () => {
    const products = [
      {
        brand_name: 'Tylenol',
        dosage_form: 'TABLET',
        active_ingredients: [{ name: 'ACETAMINOPHEN', strength: '500 mg/1' }],
        packaging: [{ package_ndc: '50580-108-25', description: '225 TABLET in 1 BOTTLE (50580-108-25)' }, { package_ndc: '1-2', description: '' }],
      },
    ];
    const { counts, box } = build('us', { products });
    expect(counts.boites).toBe(1);
    expect(box('0350580108253')).toMatchObject({ nom: 'Tylenol 500 mg', substances: '1=500 mg', nombre: 225 });
  });

  const xml = `<produktLeczniczy nazwaProduktu="Apap &amp; co" rodzajPreparatu="ludzki" moc="500 mg" nazwaPostaciFarmaceutycznej="Tabletki">
      <substancjaCzynna nazwaSubstancji="Paracetamolum" iloscSubstancji="500" jednostkaMiaryIlosciSubstancji="mg" iloscPreparatu="" jednostkaMiaryIlosciPreparatu=""/>
      <opakowanie kodGTIN="05909990296026" skasowane="NIE"><jednostkaOpakowania liczbaOpakowan="" rodzajOpakowania="" pojemnosc="6" jednostkaPojemnosci="tabl."/></opakowanie>
      <opakowanie kodGTIN="05909990296033" skasowane="TAK"></opakowanie>
    </produktLeczniczy>
    <produktLeczniczy nazwaProduktu="Vet" rodzajPreparatu="weterynaryjny"><opakowanie kodGTIN="05909990000001" skasowane="NIE"></opakowanie></produktLeczniczy>`;

  it('Pologne : GTIN, boîte supprimée et médicament vétérinaire écartés', () => {
    const { counts, box } = build('pl', { xml });
    expect(counts.boites).toBe(1);
    expect(box('5909990296026')).toMatchObject({ nom: 'Apap & co 500 mg', substances: '1=500 mg', unite: 'tablet', nombre: 6 });
  });

  it('contrôle : une boîte connue doit être retrouvée avec sa substance', () => {
    const { db } = build('pl', { xml });
    const schema = JSON.parse(readFileSync(join(import.meta.dirname, 'schema.json'), 'utf8'));
    const known = { boxes: [{ code: '5909990296026', name: 'Apap', fr: 'PARACÉTAMOL', unit: 'tablet', count: 6 }], minimum: { boites: 1 }, matched: 0.8, compressedSize: { min: 1, max: 100 } };
    const run = (k, previous = null) => checkForeign({ db, known: { ...known, ...k }, maxVariation: { boites: 0.1 }, schema, compressedSize: 50, previous }).errors;
    expect(run({})).toEqual([]);
    expect(run({ boxes: [{ ...known.boxes[0], fr: 'IBUPROFÈNE' }] })[0]).toMatch(/IBUPROFÈNE absent/);
    expect(run({}, { boites: 10 })[0]).toMatch(/10 → 1/);
  });

  it('refuse une équivalence vers un nom absent de la base française', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'foreign-')), 'db');
    expect(() => buildForeign(out, 'pl', { xml }, FRENCH, { FOO: 'INCONNUE' })).toThrow(/INCONNUE/);
  });
});
