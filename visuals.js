// SVG templates only interpolate internal palette, path and number constants.
const icons={trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',home:'M3 10 12 3l9 7v10H15v-7H9v7H3z',time:'M3 12a9 9 0 1 0 2-6L3 8m0-5v5h5m4-1v6l3 2',stats:'M5 20v-6m7 6V4m7 16V9',box:'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7m-9 4v10',plus:'M4 12h16M12 4v16',go:'M4 12h16m-7-7 7 7-7 7',back:'M19 12H5m7-7-7 7 7 7',next:'M9 6l6 6-6 6',check:'M4 12l5 5L20 6',edit:'M5 15 16 4l4 4L9 19l-5 1z',close:'M5 5l14 14M19 5 5 19',again:'M3 12a9 9 0 1 1 3 7M3 5v7h7',dice:'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01',share:'M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13',spark:'M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z'}
function ic(k,w=21){return '<svg width="'+w+'" height="'+w+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
// Quatre visages historiques (0 à 3), quatre ajoutés en 2.1, puis quatre en 2.11.
const colors=['#ffc5a2','#c6bdff','#f9d977','#a5dacf','#ffb3d1','#a9d4ff','#cfe88a','#ffa8a0','#ffd38a','#b7e6ff','#e5c2ff','#9ee8c0']
// Même teinte en plus soutenu : barres, courbes et repères du joueur.
const inks=['#e2703a','#7c66e8','#c99400','#1f9a86','#d6478a','#2f84d6','#6c9620','#d94c45','#cc7a00','#1885ba','#984fd6','#1c9964']
const INK='#203936'
const line=(d,w=2.4)=>`<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`
const eye=(x,rx=2.3,ry=3.3)=>`<ellipse cx="${x}" cy="19" rx="${rx}" ry="${ry}"/>`
const smile=line('M15 26q7 9 14 0'), grin='<path d="M15 26Q22 40 29 26Z"/>'
const open2=eye(15)+eye(29), shut=line('M11 21q4-5 7 0M26 21q4-5 7 0',2.5)
const star=(x,y)=>`<path d="M${x} ${y-5}l1.5 3.3 3.5.5-2.6 2.4.7 3.5L${x} ${y+3}l-3.1 1.7.7-3.5-2.6-2.4 3.5-.5z"/>`
const looks=[
  open2+smile,
  shut+smile,
  open2+grin,
  open2+smile,
  eye(15)+line('M25 20q4-4 8 0',2.5)+line('M16 27q7 6 13-2'),
  open2+`<g fill="none" stroke="${INK}" stroke-width="1.8"><circle cx="14.5" cy="19" r="6.2"/><circle cx="29.5" cy="19" r="6.2"/><path d="M20.7 18q1.3-1 2.6 0"/></g>`+line('M17 30q5 4 10 0'),
  open2+smile+'<g fill="#e2703a" opacity=".45"><circle cx="9.5" cy="25.5" r="2.8"/><circle cx="34.5" cy="25.5" r="2.8"/></g>',
  open2+line('M14 26h16')+'<path d="M21 26.5h7v3.5a3.5 3.5 0 0 1-7 0z" fill="#d94c45"/>',
  // Lunettes de soleil cool
  `<rect x="8" y="14" width="12.5" height="9" rx="3.2"/><rect x="23.5" y="14" width="12.5" height="9" rx="3.2"/>`+line('M20.5 17.5h3',2.2)+line('M16 28q6 5 12 0'),
  // Yeux étoiles
  star(15,19)+star(29,19)+grin,
  // Moustache malicieuse
  open2+'<path d="M22 25.5c-2.5-2.5-6.5-2.2-8.5.8 2.8 1.4 6.2.8 8.5-.8 2.3 1.6 5.7 2.2 8.5.8-2-3-6-3.3-8.5-.8z"/>'+line('M18 30.5q4 3 8 0',2),
  // Petit sourire malin + sourcils levés
  open2+line('M11 13q4-2.5 7 0M26 12q4-2.5 7 1',2.1)+line('M15 27q7 5 14-2',2.4),
]
// Humeurs : elles remplacent l’expression habituelle selon la partie.
const moods={
  happy:shut+grin,
  sad:open2+line('M10 13.5l6-2.5M34 13.5l-6-2.5',2)+line('M16 31q6-7 12 0'),
  worried:eye(15,2.8,3.8)+eye(29,2.8,3.8)+line('M14 30q2.7-4 5.3 0t5.3 0 5.3 0',2.2)+'<path d="M37 8q4 6 0 7.5-4-1.5 0-7.5z" fill="#5ab4f5"/>',
}
const tilts=[-9,7,-4,9,-6,5,-3,8,-5,6,-7,4]
function face(i,w=40,mood=null){return `<svg class="face" width="${w}" height="${w}" viewBox="0 0 44 44"><circle cx="22" cy="22" r="22" fill="${colors[i]}"/><g fill="${INK}" transform="rotate(${tilts[i]} 22 22)">${moods[mood]||looks[i]}</g></svg>`}
const crown='<svg class="crown" width="26" height="20" viewBox="0 0 26 20"><path d="M3 16 1.5 5.5 8 9.5 13 2l5 7.5 6.5-4L23 16z" fill="#ffd23f" stroke="#7a5200" stroke-width="1.8" stroke-linejoin="round"/><path d="M4 18.3h18" stroke="#7a5200" stroke-width="2" stroke-linecap="round"/></svg>'
const logo=`<svg width="35" height="35" viewBox="0 0 36 36"><g transform="rotate(-10 18 18)"><rect x="2" y="2" width="32" height="32" rx="10" fill="#103d39"/><g class="tally" stroke="#ddfa76" stroke-width="4" stroke-linecap="round">${['M10 11v14','M18 11v14','M26 11v14','M7 23l22-10'].map(d=>`<path pathLength="1" d="${d}"/>`).join('')}</g></g></svg>`
function art(){return `<svg class="art" viewBox="0 0 200 195"><path d="M1 103Q85 13 192 44T14 173Q-20 142 122 67" stroke="#91c5a6" opacity=".34" fill="none" stroke-dasharray="4 5"/><g fill="#ddfa76"><path d="M35 42q0 12 10 13-10 1-10 13-1-12-10-13 9-1 10-13M155 145q0 16 13 17-13 1-13 17-1-16-13-17 12-1 13-17"/><circle cx="78" cy="24" r="3"/><circle cx="182" cy="65" r="3"/></g>${['#bcb1fc','#ff9b77','#f8f4dc'].map((c,i)=>`<g transform="translate(${[37,66,95][i]} ${[65,41,53][i]}) rotate(${[-23,-4,17][i]} 35 50)"><g class="deal"><rect y="6" width="72" height="104" rx="10" fill="#092320" opacity=".32"/><rect width="72" height="103" rx="10" fill="${c}"/><rect x="5" y="5" width="62" height="93" rx="7" stroke="#103d39" opacity=".38" fill="none"/><g fill="#103d39" font-weight="bold"><text x="10" y="21" font-size="13">${['8','4','−2'][i]}</text><text x="36" y="66" text-anchor="middle" font-size="41" letter-spacing="-3">${['8','4','−2'][i]}</text><text x="10" y="21" font-size="13" transform="rotate(180 36 51)">${['8','4','−2'][i]}</text></g></g></g>`).join('')}</svg>`}
const tileBgs=['#cde9d9','#e4ddff','#ffe2d1','#f8eab3','#ffd8e8','#d4ebff','#e2f4b8','#fde0c2']
const tileFgs=['#88daba','#a993ff','#ff9977','#ffcf4c','#ff9ec7','#7cc4ff','#b8e05c','#ffb36b']
const tileGlyphs=[
  '<text x="21.5" y="28" text-anchor="middle" font-size="21" font-weight="bold" fill="#193633">−2</text>',
  [[14,13],[29,13],[21.5,20.5],[14,28],[29,28]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="2.4" fill="#193633"/>`).join(''),
  '<text x="21.5" y="28" text-anchor="middle" font-size="21" font-weight="bold" fill="#193633">♦</text>',
  '<text x="21.5" y="28" text-anchor="middle" font-size="21" font-weight="bold" fill="#193633">6</text>',
  // Pion / meeple
  '<circle cx="21.5" cy="14" r="3.6" fill="#193633"/><path d="M14.5 29c.5-5.8 3-9.5 7-9.5s6.5 3.7 7 9.5z" fill="#193633"/>',
  // Étoile
  '<path d="M21.5 11.5l2.7 5.6 6.1.9-4.4 4.2 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.2 6.1-.9z" fill="#193633"/>',
  // Couronne
  '<path d="M13 26.5 11.8 16.5l5 3.6 4.7-6.6 4.7 6.6 5-3.6L30 26.5z" fill="#193633"/>',
  // Sablier
  '<path d="M15 12h13M15 29h13M16.5 12c0 4.5 5 5.8 5 8.5s-5 4-5 8.5M26.5 12c0 4.5-5 5.8-5 8.5s5 4 5 8.5" fill="none" stroke="#193633" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',
]
function tile(g){return `<span class="tile" style="background:${tileBgs[g]}"><svg width="43" height="43" viewBox="0 0 44 44"><g transform="rotate(${g%2?14:-13} 22 22)"><rect x="7" y="9" width="29" height="29" rx="7" fill="#193633"/><rect x="7" y="6" width="29" height="29" rx="7" fill="${tileFgs[g]}" stroke="#193633" stroke-width="1.6"/>${tileGlyphs[g]}</g></svg></span>`}

function svg(markup) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const node = template.content.firstElementChild;
  node.setAttribute('aria-hidden', 'true');
  return node;
}
export const mark = () => svg(logo);
export const cards = () => svg(art());
export const icon = key => svg(ic(key));
export const TILES = tileGlyphs.length;
export const gameTile = index => svg(tile(Math.abs(Math.max(0, index)) % TILES));
const tileIndex = (game, index) => Math.abs(Number.isInteger(game?.tile) ? game.tile : Math.max(0, index)) % TILES;
export const gameTint = (game, index) => tileBgs[tileIndex(game, index)];
export const gameTileFor = (game, index) => gameTile(Number.isInteger(game?.tile) ? game.tile : Math.max(0, index));
const look = (player, index) => Math.abs((Number.isInteger(player?.avatar) ? player.avatar : Math.max(0, index)) % LOOKS);
export const LOOKS = colors.length;
export const crownIcon = () => svg(crown);
export const avatar = (player, index, size = 38, mood = null) => svg(face(look(player, index), size, mood));
export const playerInk = (player, index) => inks[look(player, index)];
export const playerTint = (player, index) => colors[look(player, index)];
// Une couleur par joueur, sans doublon tant qu’il en reste : deux courbes ne se confondent pas.
export function distinctInks(wanted) {
  const used = new Set();
  return wanted.map(ink => {
    const pick = used.has(ink) ? inks.find(c => !used.has(c)) || ink : ink;
    used.add(pick);
    return pick;
  });
}
