import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildDatabase, decode, searchKey, SHARED_CODE_STATUS } from './build.mjs';

const dir = join(import.meta.dirname, 'fixtures');
const load = (name) => readFileSync(join(dir, name));

describe('catalogue FR (données fictives)', () => {
  it('décode le Windows-1252 et l’UTF-8', () => {
    expect(decode(Buffer.from('crème', 'latin1'))).toBe('crème');
    expect(decode(Buffer.from('crème', 'utf8'))).toBe('crème');
  });

  it('normalise la recherche', () => {
    expect(searchKey('FICTIVINE Crème')).toBe('fictivine creme');
  });

  it('construit la base et ignore les lignes invalides', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'ref-')), 'reference.db');
    const counts = buildDatabase(out, {
      'CIS_bdpm.txt': load('CIS_bdpm.txt'),
      'CIS_CIP_bdpm.txt': load('CIS_CIP_bdpm.txt'),
      'CIS_COMPO_bdpm.txt': load('CIS_COMPO_bdpm.txt'),
      'CIS_GENER_bdpm.txt': load('CIS_GENER_bdpm.txt'),
    });
    expect(counts).toEqual({ specialites: 2, presentations: 2, compositions: 2, generiques: 2 });

    const db = new DatabaseSync(out, { readOnly: true });
    const row = db
      .prepare(
        `SELECT s.denomination, s.forme, s.surveillance_renforcee, p.libelle
           FROM presentations p JOIN specialites s ON s.cis = p.cis WHERE p.cip13 = ?`,
      )
      .get('3400930000028');
    expect(row).toEqual({
      denomination: 'FICTIVINE 1 %, crème',
      forme: 'crème',
      surveillance_renforcee: 1,
      libelle: '1 tube de 30 g',
    });
    db.close();
  });

  it('ajoute les codes d’homéopathie partagés après vérification', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'ref-')), 'reference.db');
    const spec = Buffer.concat([
      load('CIS_bdpm.txt'),
      Buffer.from('\n61000003\tARNICA MONTANA BOIRON, degré de dilution compris entre 2CH et 30CH ou entre 4DH et 60DH\tgranules\torale\tAutorisation active\tEnregistrement\tCommercialisée\t01/01/2002\t\t\tBOIRON\tNon\n', 'utf8'),
    ]);
    const codes = {
      codes: [
        { code: '3400300752451', cis: '61000003', dilution: '9 CH', votes: 2 },
        // Code Weleda pour une souche Boiron : refusé
        { code: '3400100000001', cis: '61000003', dilution: null, votes: 3 },
        // Fiche inconnue, code non homéopathique, code déjà dans la BDPM : refusés
        { code: '3400300000002', cis: '69999999', dilution: null, votes: 2 },
        { code: '3400930000099', cis: '61000003', dilution: null, votes: 2 },
        { code: '3400930000028', cis: '61000003', dilution: null, votes: 2 },
        // Dilution mal formée : code gardé sans dilution
        { code: '3400300000003', cis: '61000003', dilution: '9ch<script>', votes: 2 },
      ],
    };
    const counts = buildDatabase(out, {
      'CIS_bdpm.txt': spec,
      'CIS_CIP_bdpm.txt': load('CIS_CIP_bdpm.txt'),
      'CIS_COMPO_bdpm.txt': load('CIS_COMPO_bdpm.txt'),
      'CIS_GENER_bdpm.txt': load('CIS_GENER_bdpm.txt'),
      'codes-partages.json': Buffer.from(JSON.stringify(codes)),
    });
    expect(counts.presentations).toBe(4);
    const db = new DatabaseSync(out, { readOnly: true });
    const rows = db.prepare('SELECT cip13, cis, libelle, commercialisation FROM presentations WHERE commercialisation = ? ORDER BY cip13').all(SHARED_CODE_STATUS);
    expect(rows).toEqual([
      { cip13: '3400300000003', cis: '61000003', libelle: 'code partagé par les utilisateurs de PharmAI', commercialisation: SHARED_CODE_STATUS },
      { cip13: '3400300752451', cis: '61000003', libelle: '9 CH (code partagé par les utilisateurs de PharmAI)', commercialisation: SHARED_CODE_STATUS },
    ]);
    expect(db.prepare("SELECT value FROM meta WHERE key = 'codes_partages'").get()).toEqual({ value: '2' });
    db.close();
  });
});
