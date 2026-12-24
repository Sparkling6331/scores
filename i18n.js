// i18n.js — langue de l'interface.
//
// Le texte français sert de clé : T('Manche {0}', n). Un texte absent du dictionnaire reste en
// français. Les prénoms, les jeux et les noms de base ne passent jamais par ici.
// La langue est lue une fois au démarrage : en changer recharge la page.

export const LANGS = { fr: 'Français', en: 'English', es: 'Español', de: 'Deutsch', it: 'Italiano', pt: 'Português' };
const REGIONS = { fr: 'fr-FR', en: 'en-GB', es: 'es-ES', de: 'de-DE', it: 'it-IT', pt: 'pt-BR' };
const KEY = 'scores.lang'; // absent : la langue de l'appareil

const known = code => Object.hasOwn(LANGS, code ?? '');
const wanted = navigator.languages?.length ? navigator.languages : [navigator.language || 'fr'];
const base = tag => tag.slice(0, 2).toLowerCase();

// Une page publique ouvre l'app dans sa langue : /scores/?lang=de
const asked = new URL(location.href).searchParams.get('lang');
if (asked !== null) {
  if (asked === (wanted.map(base).find(known) || 'en')) localStorage.removeItem(KEY);
  else if (known(asked)) localStorage.setItem(KEY, asked);
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
}

export const chosen = known(localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : '';
export const lang = chosen || wanted.map(base).find(known) || 'en';
/** Pour les dates et les nombres : la région de l'appareil quand elle correspond à la langue. */
export const locale = wanted.find(tag => base(tag) === lang && tag.length > 2) || REGIONS[lang];

let words = {};
if (lang !== 'fr') {
  try { words = (await import(`./lang/${lang}.js${new URL(import.meta.url).search}`)).default; }
  catch (error) { console.warn('Traduction indisponible', error); }
}
document.documentElement.lang = lang;

export function T(text, ...values) {
  return (words[text] ?? text).replace(/\{(\d)\}/g, (_, i) => String(values[i]));
}

export function setLang(code) {
  if (known(code)) localStorage.setItem(KEY, code);
  else localStorage.removeItem(KEY);
}

/** Traduit les textes écrits dans index.html, avant que l'app n'y ajoute quoi que ce soit. */
export function translatePage(root) {
  if (lang === 'fr') return;
  for (const node of root.querySelectorAll('*')) {
    if (node.content) translatePage(node.content);
    for (const name of ['placeholder', 'aria-label']) {
      if (node.hasAttribute(name)) node.setAttribute(name, T(node.getAttribute(name)));
    }
    // Each language has its own public pages.
    if (node.matches('a[href$=".html"]')) node.setAttribute('href', `${lang}/${node.getAttribute('href')}`);
    if (node.matches('script, style, title')) continue;
    for (const child of node.childNodes) {
      const text = child.nodeType === 3 && child.data.trim();
      if (text) child.data = child.data.replace(text, () => T(text));
    }
  }
}
