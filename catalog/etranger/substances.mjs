/**
 * Rapprochement d'une substance écrite dans une base étrangère (« Ibuprofenum », « LOPERAMIDE
 * CLORIDRATO », « acetaminophen ») avec son nom dans la base française (BDPM).
 *
 * Principe : prudent. Le résultat sert aux limites de prise et aux doublons, donc un nom qui ne
 * correspond pas exactement à une substance française, une fois l'orthographe de chaque langue
 * et le sel mis de côté, reste sans équivalent. Rien n'est deviné. Les noms trop différents
 * (acetaminophen, aspirin…) sont dans equivalences.json, relu à la main.
 */

/** Mots de sel, d'hydrate ou de métal, dans toutes les langues, ramenés à un mot commun. */
const SALT_WORDS = {
  chlorhydrate: 'chlorhydrate hydrochloride hydrochloridum cloridrato idrocloridrato clorhidrato monochlorhydrate dichlorhydrate dihydrochloride dihydrochloridum dicloridrato monohydrochloride hcl',
  chlorure: 'chlorure chloride chloridum chlorati cloruro chloratum',
  bromhydrate: 'bromhydrate hydrobromide hydrobromidum bromidrato bromidratum',
  bromure: 'bromure bromide bromidum bromuro bromati',
  iodure: 'iodure iodide iodidum ioduro',
  fluorure: 'fluorure fluoride fluoridum fluoruro',
  sulfate: 'sulfate sulfas sulfato solfato sulphate sulfuricum',
  nitrate: 'nitrate nitras nitrato',
  phosphate: 'phosphate phosphas fosfato diphosphate dihydrogenophosphate hydrogenophosphate bifosfato',
  carbonate: 'carbonate carbonas carbonato',
  bicarbonate: 'bicarbonate hydrogenocarbonate bicarbonato hydrogenocarbonas',
  hydroxyde: 'hydroxyde hydroxide hydroxidum idrossido',
  oxyde: 'oxyde oxide oxidum ossido dioxide dioxyde',
  acetate: 'acetate acetas acetato',
  citrate: 'citrate citras citrato',
  lactate: 'lactate lactas lattato',
  gluconate: 'gluconate gluconas gluconato',
  maleate: 'maleate maleas maleato hydrogenomaleate',
  fumarate: 'fumarate fumaras fumarato hemifumarate emifumarato',
  tartrate: 'tartrate tartras tartrato hydrogenotartrate bitartrate bitartrato hemitartrate hydrogenotartras',
  succinate: 'succinate succinas succinato hemisuccinate hydrogenosuccinas hydrogenosuccinate',
  mesilate: 'mesilate mesylate mesilas mesilato',
  besilate: 'besilate besylate besilas besilato',
  tosilate: 'tosilate tosylate tosilas tosilato',
  sodium: 'sodium sodique disodique monosodique natricum natrica dinatricum natrii natrium sodico sodica sodio bisodico disodium disodico monosodium',
  potassium: 'potassium potassique dipotassique kalicum kalii kalium potassico potassica potassio',
  calcium: 'calcium calcique calcicum calcii calicum calcico calcica calcio',
  magnesium: 'magnesium magnesique magnesicum magnesii magnesico magnesio magnesiaca',
  zinc: 'zinc zincum zinci zinco zincique',
  fer: 'fer ferreux ferrique ferrous ferric ferrum ferrosi ferrosum ferroso ferrico ferro iron',
  aluminium: 'aluminium aluminum aluminii alluminio',
  lithium: 'lithium lithii litio',
  bismuth: 'bismuth bismuthi bismuto',
  cuivre: 'cuivre copper cuprum cupri rame cupric',
  selenium: 'selenium selenii selenio',
  sulfonate: 'esilate esylate esilas esilato metansolfonato',
  hydrogenosulfate: 'hydrogenosulfate hydrogensulfate bisulfate bisulfato hydrosulfas',
  oxalate: 'oxalate oxalas ossalato',
  malate: 'malate malas malato idrogenomalato',
  xinafoate: 'xinafoate xinafoas xinafoato',
  pamoate: 'pamoate embonate embonato pamoas embonas',
  benzoate: 'benzoate benzoas benzoato',
  hyclate: 'hyclate hyclas iclato',
  olamine: 'olamine olaminum olamina',
  arginine: 'arginine argininum arginina',
  lysine: 'lysine lysinum lisina lysinate',
  trometamol: 'trometamol trometamolum trometamina tromethamine',
  meglumine: 'meglumine megluminum meglumina',
};
/** Eau de cristallisation, liaisons : sans effet sur l'identité de la substance. */
const NEUTRAL = new Set(
  (
    'de d l s dl r du des di del della le la les et e of as sous forme base sale sali ' +
    'anhydre anhydrous anhydricum anidro anidra anhydricus hydrate hydrated hydratum idrato hydricum ' +
    'hemihydrate hemihydricum emiidrato monohydrate monohydricum monohydricus monoidrato monohydrique dihydrate dihydricum dihydricus diidrato dihydrique sesquihydrate ' +
    'trihydrate trihydricum trihydricus triidrato triidrata trihydrique trihydratee monohydratee hemihydratee dihydratee tetrahydrate pentahydrate hexahydrate heptahydrate ' +
    'monohydratum dihydratum trihydratum trihydras biidrato diidrata monoidrata emiidrata sesquidrato sesquiidrato tetraidrato pentaidrato esaidrato eptaidrato ' +
    'sesquihydricum hemihydras tetrahydricum pentahydricum hexahydricum heptahydricum hydratee tetrahydratee pentahydratee hexahydratee heptahydratee dodecahydrate'
  ).split(' '),
);

const SALTS = new Map(Object.entries(SALT_WORDS).flatMap(([key, words]) => words.split(' ').map((w) => [w, key])));

function words(name) {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** « acidum », « acido », « acid » : le mot acide, d'une langue à l'autre. */
const ACID = new Set(['acide', 'acid', 'acido', 'acidum']);

/** Orthographe commune : « ibuprofenum », « ibuprofene », « ibuprofen » → la même racine. */
export function stem(word) {
  if (/\d/.test(word) || word.length < 4) return word;
  let s = word;
  for (const [a, b] of [
    ['ph', 'f'],
    ['th', 't'],
    ['rh', 'r'],
    ['ch', 'c'],
    ['ae', 'e'],
    ['oe', 'e'],
    ['qu', 'c'],
    ['ks', 'x'],
    ['cs', 'x'],
    ['ss', 's'],
    ['y', 'i'],
    ['k', 'c'],
    ['z', 's'],
    ['x', 's'],
  ])
    s = s.replaceAll(a, b);
  s = s.replaceAll('h', '').replace(/(.)\1/g, '$1');
  // Anions : « propionas », « propionato », « propionate »
  if (/(?:ate?|ato|as)$/.test(s) && s.length > 5) return s.replace(/(?:ate|ato|as)$/, 'at');
  const cut = s.replace(/usum$/, 'us').replace(/(?:ium|um|us|ico|ica|icum|ice|ic|as|is|[aeiou])$/, '').replace(/[aeiou]+$/, '');
  return cut.length >= 3 ? cut : s;
}

/** Clé de comparaison d'une substance, et le sel qui l'accompagne (vide si aucun). */
export function substanceKey(name) {
  const acid = words(name).some((w) => ACID.has(w));
  // Entre parenthèses, la BDPM écrit le sel ou l'ester : « ESTRADIOL (VALÉRATE D') », « SODIUM (VALPROATE DE) »
  const all = words(name.replace(/\(\s*vitamin\w*\s+[a-z]\s?\d*\s*\)/gi, ' ')).filter((w) => !NEUTRAL.has(w) && !ACID.has(w));
  const salts = all.filter((w) => SALTS.has(w)).map((w) => SALTS.get(w));
  const base = all.filter((w) => !SALTS.has(w));
  // Sel minéral (« chlorure de sodium ») : aucun mot à mettre de côté, tout compte
  if (base.length === 0) return { key: salts.length ? `sel:${[...new Set(salts)].sort().join('+')}` : '', salt: '' };
  return { key: `${acid ? 'acide:' : ''}${base.map(stem).sort().join('+')}`, salt: [...new Set(salts)].sort().join('+') };
}

/**
 * Substances françaises par clé. Pour chaque clé, le nom retenu est celui que l'app utilise le plus
 * pour ses limites de prise : la fraction thérapeutique (FT) d'une fiche si elle en a une, sinon la
 * substance active (SA). `rows` : { cis, substance, nature } de la table compositions.
 */
export function frenchIndex(rows) {
  const byCis = new Map();
  for (const r of rows) {
    if (!byCis.has(r.cis)) byCis.set(r.cis, []);
    byCis.get(r.cis).push(r);
  }
  const counts = new Map();
  for (const list of byCis.values()) {
    const ft = list.filter((r) => r.nature === 'FT');
    for (const r of ft.length ? ft : list) {
      const { key } = substanceKey(r.substance);
      // Souches et préparations homéopathiques : pas une substance dosée
      if (!key || /hom[ée]opathique/i.test(r.substance)) continue;
      if (!counts.has(key)) counts.set(key, new Map());
      const names = counts.get(key);
      names.set(r.substance, (names.get(r.substance) ?? 0) + 1);
    }
  }
  const index = new Map();
  for (const [key, names] of counts) {
    const sorted = [...names].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
    // Le nom le plus courant peut porter un sel (« naproxène sodique ») : celui sans sel est préféré s'il est assez utilisé
    const plain = sorted.find(([name, n]) => !substanceKey(name).salt && n * 4 >= sorted[0][1]);
    index.set(key, (plain ?? sorted[0])[0]);
  }
  return index;
}

/** Nombre de mots qui nomment la molécule, sel et « acide » mis à part. */
const moleculeWords = (key) => key.replace(/^acide:/, '').split('+').length;

/**
 * Nom français d'une substance étrangère, ou null. `exact` : même molécule, sans sel, ester ni eau d'un
 * côté comme de l'autre ; le dosage de la boîte se compare alors à celui des médicaments français
 * (paracétamol 500 mg), ce qui n'est pas vrai pour « céfuroxime axétil 601 mg ».
 */
export function toFrench(name, index, equivalences) {
  const { key, salt } = substanceKey(name);
  if (!key) return null;
  const french = key in equivalences ? equivalences[key] : index.get(key);
  if (!french) return null;
  const target = substanceKey(french);
  // Un hydrate pèse plus lourd que la substance seule (sulfate de magnésium heptahydraté)
  const hydrated = [name, french].some((n) => /(?<!an)hydr(?:at|as|ic)|idrat/i.test(n.normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
  return { name: french, exact: !hydrated && !salt && !target.salt && moleculeWords(key) === moleculeWords(target.key) };
}
