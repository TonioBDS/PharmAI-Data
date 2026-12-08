import { describe, expect, it } from 'vitest';
import { compareCalendar, readCalendarPage } from './check-calendar.mjs';

const followed = { version: '2026', pdf: 'https://sante.gouv.fr/IMG/pdf/2026_07_calendrier_vaccinal-2026_a4_93p_v11.pdf' };
const page = (year, pdf) =>
  `<h2>Le calendrier des vaccinations ${year}</h2><p>Actualisation du calendrier des vaccinations&nbsp;– juillet ${year}</p><a href="${pdf}">Télécharger le calendrier des vaccinations ${year}</a>`;

describe('veille du calendrier vaccinal', () => {
  it('lit l’année et le PDF', () => {
    expect(readCalendarPage(page(2026, '/IMG/pdf/2026_07_calendrier_vaccinal-2026_a4_93p_v11.pdf'))).toEqual({ year: 2026, pdfs: [followed.pdf] });
  });
  it('rien à signaler quand la page annonce l’édition suivie', () => {
    expect(compareCalendar(followed, readCalendarPage(page(2026, followed.pdf)))).toEqual([]);
  });
  it('signale une nouvelle édition et une actualisation', () => {
    const news = compareCalendar(followed, readCalendarPage(page(2027, 'https://sante.gouv.fr/IMG/pdf/calendrier_vaccinal_2027.pdf')));
    expect(news).toHaveLength(2);
    expect(news[0]).toContain('2027');
    expect(compareCalendar(followed, readCalendarPage(page(2026, 'https://sante.gouv.fr/IMG/pdf/2026_11_calendrier_vaccinal-2026_v12.pdf')))).toHaveLength(1);
  });
  it('échoue si la page ne cite plus aucune année', () => {
    expect(() => compareCalendar(followed, readCalendarPage('<p>Page déplacée</p>'))).toThrow();
  });
});
