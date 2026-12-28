# PharmAI-Data

Données publiques de l'application **PharmAI** (armoire à pharmacie de la maison), construites,
contrôlées et signées automatiquement, puis téléchargées par les téléphones. Elles se mettent
à jour sans nouvelle version de l'app.

| Donnée | Contenu | Mise à jour |
| --- | --- | --- |
| `catalog-fr.db.gz` | Catalogue des médicaments vendus en France (boîtes, codes, substances, génériques), plus les codes de tubes d'homéopathie partagés par les utilisateurs de l'app | chaque lundi, automatique si les contrôles passent |
| `foreign-it.db.gz`, `foreign-us.db.gz`, `foreign-pl.db.gz` | Boîtes de médicaments d'Italie, des États-Unis et de Pologne : code, nom d'origine, contenu et substances rapprochées de leur nom français. Téléchargées seulement par les utilisateurs qui ajoutent ce pays | le 6 de chaque mois, automatique si les contrôles passent |
| `travel.json.gz` | Informations santé par destination (244 pays et territoires) : alertes, vaccins, paludisme, fièvre jaune, maladies, moustiques et tiques en Europe, climat mois par mois, liste de bagages santé, rubrique Santé de France Diplomatie | chaque mois, publiée après relecture d'une pull request |

Les fichiers publiés sont dans la publication
[`donnees`](https://github.com/TonioBDS/PharmAI-Data/releases/tag/donnees), avec
`manifest.json` : version, taille, empreinte SHA-256 de chaque fichier, signé (Ed25519).
L'app vérifie la signature et l'empreinte avant d'utiliser un fichier.

## Organisation

```
catalog/
  schema.json        structure attendue par l'app (commune à tous les pays)
  fr/                France : build.mjs (construction), known.json (contrôles), fixtures/
  etranger/          Italie, États-Unis, Pologne : build.mjs, substances.mjs (rapprochement avec les noms
                     français), equivalences.json (complété à la main), schema.json, known.json
travel/
  build.mjs          relevé des sources → data/ (un fichier par destination)
  publish.mjs        assemblage de data/ en travel.json.gz ; check.mjs : contrôles
  cdc/ diplomatie/ ecdc/ climate/   lecture de chaque source, correspondances et libellés
  data/              données relues, publiées à la fusion
vaccins/             calendrier.json (édition du calendrier vaccinal suivie par l'app), veille de parution
scripts/             contrôles, manifeste, signature, alertes, état
status.json          date du dernier contrôle réussi de chaque donnée
```

## Contrôles avant publication

Un seul échec et rien n'est publié : les téléphones gardent la version précédente.

Catalogue :

- base intègre, structure conforme à `catalog/schema.json` ;
- nombre de médicaments, boîtes, compositions et génériques au-dessus d'un minimum, et proche
  de la version précédente (± 5 à 15 % selon la table) ;
- boîtes connues (`known.json`) retrouvées par code, avec le bon nom et la bonne substance ;
- recherches par nom qui donnent des résultats ;
- taille du fichier compressé plausible.

Bases étrangères (`catalog/etranger/known.json`, `scripts/check-foreign.mjs`) :

- base intègre, structure conforme à `catalog/etranger/schema.json`, volumes plausibles et proches
  de la version précédente (± 10 à 15 %) ;
- part des boîtes dont une substance est rapprochée du français au-dessus d'un minimum par pays ;
- vraies boîtes retrouvées par code, avec leur nom, leur substance en français et leur contenu.

Données de voyage (`travel/known.json`) :

- nombre de destinations, de rubriques Santé, de climats, de pays à paludisme et de listes de
  bagages au-dessus d'un minimum et proche de la version précédente ;
- destinations attendues présentes, quelques faits stables vérifiés (paludisme au Kenya, fièvre
  jaune exigée en Guyane…), structure et mentions de sources complètes.

## Substances étrangères : le rapprochement avec le français

`substances.mjs` ramène « PARACETAMOLO », « Paracetamolum » et « PARACÉTAMOL » à la même racine et
met le sel de côté. Un nom sans correspondance sûre reste tel quel : l'app l'affiche alors en langue
d'origine et ne le compte pas dans les limites de prise. `equivalences.json` complète les noms qui ne
se ressemblent pas (acetaminophen, aspirin…) ; la construction échoue si le nom français indiqué
n'existe pas dans la BDPM. `exact` (table `substances`) vaut 1 seulement sans sel ni ester d'un côté
comme de l'autre : l'app ne compte des mg que dans ce cas.

## Données de voyage : du relevé à la publication

1. **Le 3 de chaque mois**, « Données de voyage (relevé mensuel) » relève toutes les sources,
   écrit `travel/data/` et ouvre une **pull request** avec un résumé et les points à vérifier
   (maladie ou article sans libellé français, pays sans correspondance…).
2. **Relire** les différences (nouvelles alertes, changements de recommandations), puis
   **fusionner** : « Données de voyage (publication) » contrôle, signe et publie. Fermer sans
   fusionner garde la version publiée.
3. Si l'option « Allow GitHub Actions to create and approve pull requests » n'est pas cochée
   (Settings › Actions › General), le relevé ouvre un ticket avec le lien pour créer la pull
   request en un clic.

## Alertes

- **Échec d'une tâche** : un ticket « Alerte : … » est ouvert (le propriétaire est mentionné,
  GitHub lui écrit), commenté aux échecs suivants, refermé à la première réussite.
- **Veille du dimanche** : alerte si le catalogue n'a pas été contrôlé avec succès depuis 15 jours,
  une base étrangère ou le relevé de voyage depuis 40 jours, ou le calendrier vaccinal depuis 20 jours (tâche
  suspendue, par exemple).
- **Calendrier vaccinal** (chaque lundi) : alerte si la page officielle annonce une édition ou un
  document plus récent que `vaccins/calendrier.json`. Les règles restent dans l'app
  (`src/domain/vaccines.ts` de PharmAI-App) et se mettent à jour à la main ; une fois l'app
  corrigée, mettre à jour `calendrier.json` : l'alerte se referme au contrôle suivant.
- **Suspension par GitHub** : les tâches planifiées d'un dépôt public sont suspendues après
  60 jours sans activité. Chaque contrôle réussi enregistre sa date dans `status.json`, ce qui
  compte comme activité.
- **Surveillance externe (facultative)** : si le secret `HEALTHCHECK_CATALOG_FR` contient l'adresse
  d'un contrôle [healthchecks.io](https://healthchecks.io), chaque exécution s'y signale ; ce
  service écrit s'il n'a plus de nouvelles.

## Interventions manuelles

- **Variation légitime refusée** (changement de format de la source, retrait massif) : vérifier
  le journal, puis Actions › Catalogue France › Run workflow avec « Accepter une forte variation ».
- **Site officiel étranger en panne** : mettre une copie de ses fichiers (`overall.xml.gz`…) à la racine d'une
  branche à part, puis Actions › Bases étrangères › Run workflow avec le pays et le nom de cette branche. La
  mise à jour mensuelle suivante reprend le site officiel.
- **Boîte connue retirée du marché** : la remplacer dans `catalog/fr/known.json`.
- **Clé de signature** (secret `PHARMAI_DATA_SIGNING_KEY`) : jamais copiée ailleurs. Pour en
  changer : ajouter la nouvelle clé publique à `scripts/keys.json` et à l'app, publier l'app,
  puis remplacer le secret et `KEY_ID` dans `scripts/manifest.mjs`.

## Licences

Scripts sous licence MIT ; données sous la licence de leur source (voir `SOURCES.md`).
Ce dépôt ne contient aucun code de l'app ni du serveur PharmAI.
