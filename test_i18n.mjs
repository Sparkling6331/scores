// node test_i18n.mjs — chaque texte affiché existe dans toutes les langues, avec les mêmes {n} et les mêmes noms de boutons.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const keys = new Set();
for (const file of ['app.js', 'guide.js', 'panels.js', 'drive.js']) {
  const source = readFileSync(file, 'utf8');
  const calls = source.match(/(?<![\w.])T\(/g).length;
  const found = [...source.matchAll(/(?<![\w.])T\('((?:[^'\\]|\\.)*)'/g)];
  assert.equal(found.length, calls, `${file} : T() attend un texte écrit en toutes lettres`);
  for (const [, text] of found) keys.add(text.replace(/\\(.)/g, '$1'));
}
const page = readFileSync('index.html', 'utf8').replace(/<head>[\s\S]*<\/head>|<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
for (const [, text] of page.matchAll(/>([^<]+)</g)) if (/\p{L}/u.test(text)) keys.add(text.trim());
for (const [, text] of page.matchAll(/(?:placeholder|aria-label)="([^"]+)"/g)) keys.add(text);

if (process.argv[2] === 'keys') { console.log(JSON.stringify([...keys])); process.exit(); }

const holes = text => (text.match(/\{\d\}/g) ?? []).sort().join();
for (const code of ['en', 'es', 'de', 'it', 'pt']) {
  const words = (await import(`./lang/${code}.js`)).default;
  assert.deepEqual([...keys].filter(k => !words[k]), [], `${code} : textes sans traduction`);
  assert.deepEqual(Object.keys(words).filter(k => !keys.has(k)), [], `${code} : traductions inutiles`);
  for (const [fr, text] of Object.entries(words)) {
    assert.equal(holes(text), holes(fr), `${code} : ${fr}`);
    for (const [, name] of fr.matchAll(/« (.+?) »/g)) {
      if (words[name]) assert.ok(text.includes(words[name]), `${code} : « ${words[name]} » absent de : ${text}`);
    }
  }
}
console.log(`${keys.size} textes, 5 traductions : OK`);

// Public pages: the same in every language, section by section, with the same links.
{
  const year = html => html.match(/class="date">[^<]*(\d{4})</)?.[1]
  const day = html => html.match(/class="date">[^<]*?(\d{1,2})\D/)?.[1]
  const shape = html => [...html.replace(/<section lang="en"[\s\S]*?<\/section>/, '').match(/<main>[\s\S]*<\/main>/)[0]
    .replace(/<p class="date">[^<]*<\/p>/g, '').matchAll(/<(h1|h2|ul|li|p|a|strong|code)\b/g)].map(m => m[1]).join(' ')
  for (const page of ['presentation', 'confidentialite', 'conditions']) {
    const french = readFileSync(`${page}.html`, 'utf8')
    for (const code of ['en', 'es', 'de', 'it', 'pt']) {
      const html = readFileSync(`${code}/${page}.html`, 'utf8')
      assert.equal(shape(html), shape(french), `${code}/${page}`)
      assert.equal(day(html) + year(html), day(french) + year(french), `${code}/${page} : date`)
      assert.equal(html.match(/hreflang=/g).length, 12, `${code}/${page} : langues`)
    }
  }
}
