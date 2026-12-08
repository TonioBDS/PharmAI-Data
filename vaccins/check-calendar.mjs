#!/usr/bin/env node
/**
 * Veille du calendrier vaccinal : la page officielle (sante.fr) annonce-t-elle une édition plus
 * récente, ou un autre document (actualisation en cours d'année), que celui suivi par l'app ?
 * Les règles restent écrites et relues à la main dans PharmAI-App : ce script ne fait que prévenir.
 *   node vaccins/check-calendar.mjs            (sortie 0 : à jour ; 1 : nouveauté ; 2 : page illisible)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Années citées avec « calendrier des vaccinations » / « calendrier vaccinal », et PDF du calendrier. */
export function readCalendarPage(html) {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
  const years = [...text.matchAll(/calendrier (?:des vaccinations|vaccinal)[^0-9]{0,40}?(20\d{2})/gi)].map((m) => Number(m[1]));
  const pdfs = [...new Set([...html.matchAll(/href="([^"]*calendrier[^"]*\.pdf)"/gi)].map((m) => new URL(m[1], 'https://sante.gouv.fr/').href))];
  return { year: years.length ? Math.max(...years) : null, pdfs };
}

/** Compare la page à l'édition suivie : liste des nouveautés (vide : rien à faire). */
export function compareCalendar(followed, page) {
  if (!page.year) throw new Error('aucune année de calendrier trouvée sur la page');
  const news = [];
  if (page.year > Number(followed.version)) news.push(`Calendrier des vaccinations ${page.year} annoncé (l'app suit ${followed.version}).`);
  const otherPdf = page.pdfs.filter((p) => p !== followed.pdf);
  if (page.pdfs.length && !page.pdfs.includes(followed.pdf)) news.push(`Nouveau document du calendrier : ${otherPdf.join(', ')}`);
  return news;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const followed = JSON.parse(readFileSync(join(import.meta.dirname, 'calendrier.json'), 'utf8'));
  let page;
  try {
    const res = await fetch(followed.page, { headers: { 'user-agent': 'PharmAI-Data (veille du calendrier vaccinal)' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    page = readCalendarPage(await res.text());
    const news = compareCalendar(followed, page);
    console.log(`Page : édition ${page.year}, ${page.pdfs.length} PDF du calendrier.`);
    if (news.length) {
      for (const n of news) console.log(n);
      process.exit(1);
    }
    console.log(`À jour : l'app suit le calendrier ${followed.version}.`);
  } catch (e) {
    console.log(`Page du calendrier illisible (${followed.page}) : ${e.message}`);
    process.exit(2);
  }
}
