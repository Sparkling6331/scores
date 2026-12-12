// SVG templates only interpolate internal palette, path and number constants.
const icons={trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',home:'M3 10 12 3l9 7v10H15v-7H9v7H3z',time:'M3 12a9 9 0 1 0 2-6L3 8m0-5v5h5m4-1v6l3 2',stats:'M5 20v-6m7 6V4m7 16V9',box:'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7m-9 4v10',plus:'M4 12h16M12 4v16',go:'M4 12h16m-7-7 7 7-7 7',back:'M19 12H5m7-7-7 7 7 7',next:'M9 6l6 6-6 6',check:'M4 12l5 5L20 6',edit:'M5 15 16 4l4 4L9 19l-5 1z',close:'M5 5l14 14M19 5 5 19',again:'M3 12a9 9 0 1 1 3 7M3 5v7h7'}
function ic(k,w=21){return '<svg width="'+w+'" height="'+w+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>'}
const colors=['#ffc5a2','#c6bdff','#f9d977','#a5dacf']
function face(i,w=40){return `<svg width="${w}" height="${w}" viewBox="0 0 44 44"><circle cx="22" cy="22" r="22" fill="${colors[i]}"/><g fill="#203936" transform="rotate(${[-9,7,-4,9][i]} 22 22)">${i===1?'<path d="M11 21q4-5 7 0M26 21q4-5 7 0" fill="none" stroke="#203936" stroke-width="2.5"/>':'<ellipse cx="15" cy="19" rx="2.3" ry="3.3"/><ellipse cx="29" cy="19" rx="2.3" ry="3.3"/>'}${i===2?'<path d="M15 26Q22 40 29 26Z"/>':'<path d="M15 26q7 9 14 0" fill="none" stroke="#203936" stroke-width="2.4" stroke-linecap="round"/>'}</g></svg>`}
const logo='<svg width="35" height="35" viewBox="0 0 36 36"><g transform="rotate(-10 18 18)"><rect x="2" y="2" width="32" height="32" rx="10" fill="#103d39"/><path stroke="#ddfa76" stroke-width="4" stroke-linecap="round" d="M10 11v14m8-14v14m8-14v14M7 23l22-10"/></g></svg>'
function art(){return `<svg class="art" viewBox="0 0 200 195"><path d="M1 103Q85 13 192 44T14 173Q-20 142 122 67" stroke="#91c5a6" opacity=".34" fill="none" stroke-dasharray="4 5"/><g fill="#ddfa76"><path d="M35 42q0 12 10 13-10 1-10 13-1-12-10-13 9-1 10-13M155 145q0 16 13 17-13 1-13 17-1-16-13-17 12-1 13-17"/><circle cx="78" cy="24" r="3"/><circle cx="182" cy="65" r="3"/></g>${['#bcb1fc','#ff9b77','#f8f4dc'].map((c,i)=>`<g transform="translate(${[37,66,95][i]} ${[65,41,53][i]}) rotate(${[-23,-4,17][i]} 35 50)"><rect y="6" width="72" height="104" rx="10" fill="#092320" opacity=".32"/><rect width="72" height="103" rx="10" fill="${c}"/><rect x="5" y="5" width="62" height="93" rx="7" stroke="#103d39" opacity=".38" fill="none"/><g fill="#103d39" font-weight="bold"><text x="10" y="21" font-size="13">${['8','4','−2'][i]}</text><text x="36" y="66" text-anchor="middle" font-size="41" letter-spacing="-3">${['8','4','−2'][i]}</text><text x="10" y="21" font-size="13" transform="rotate(180 36 51)">${['8','4','−2'][i]}</text></g></g>`).join('')}</svg>`}
function tile(g){return `<span class="tile" style="background:${['#cde9d9','#e4ddff','#ffe2d1','#f8eab3'][g]}"><svg width="43" height="43" viewBox="0 0 44 44"><g transform="rotate(${g%2?14:-13} 22 22)"><rect x="7" y="9" width="29" height="29" rx="7" fill="#193633"/><rect x="7" y="6" width="29" height="29" rx="7" fill="${['#88daba','#a993ff','#ff9977','#ffcf4c'][g]}" stroke="#193633" stroke-width="1.6"/>${g===1?[ [14,13],[29,13],[21.5,20.5],[14,28],[29,28] ].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="2.4" fill="#193633"/>`).join(''):'<text x="21.5" y="28" text-anchor="middle" font-size="21" font-weight="bold" fill="#193633">'+['−2','','♦','6'][g]+'</text>'}</g></svg></span>`}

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
export const gameTile = index => svg(tile(Math.max(0, index) % 4));
export function avatar(player, index, size = 38) {
  const variant = Number.isInteger(player?.avatar) ? player.avatar : Math.max(0, index);
  return svg(face(Math.abs(variant % 4), size));
}
