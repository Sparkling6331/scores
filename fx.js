// fx.js — animations de Scores Famille.
//
// Règles tirées des freezes WebKit iOS passés (PR #15 à #19) :
//   - on n'anime que transform et opacity, sur des durées courtes et finies ;
//   - pas de backdrop-filter, pas de will-change, pas de lecture de layout ;
//   - les confettis tiennent dans un seul <canvas>, donc un seul calque GPU,
//     au lieu d'un élément animé par particule.
// Tout se coupe avec « Réduire les animations » du système ou le réglage de l'app.

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const KEY = 'scores.animations';
let enabled = localStorage.getItem(KEY) !== 'off';

export const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';
export const GLIDE = 'cubic-bezier(.2, .8, .2, 1)';

export const animationsEnabled = () => enabled;
export const calm = () => !enabled || reduced.matches;
export function setAnimations(on) {
  enabled = on;
  localStorage.setItem(KEY, on ? 'on' : 'off');
  document.documentElement.toggleAttribute('data-calm', !on);
}
document.documentElement.toggleAttribute('data-calm', !enabled);

export function animate(node, keyframes, options = {}) {
  if (!node?.animate || calm()) return null;
  return node.animate(keyframes, { duration: 420, easing: SPRING, fill: 'backwards', ...options });
}

export const pop = (node, options) => animate(node,
  [{ transform: 'scale(.7)' }, { transform: 'none' }], { duration: 380, ...options });
export const hop = (node, options) => animate(node, [
  { transform: 'none' }, { transform: 'translateY(-9px) rotate(-7deg)', offset: .35 },
  { transform: 'translateY(0) scale(1.08, .9)', offset: .7 }, { transform: 'none' },
], { duration: 460, easing: 'ease-out', ...options });
export const shake = node => animate(node, [0, -8, 7, -5, 3, 0].map(x => ({ transform: `translateX(${x}px)` })),
  { duration: 380, easing: 'ease-out' });

// Fait défiler un nombre. La valeur exacte est toujours posée à la fin, même si
// l'onglet passe en arrière-plan et que requestAnimationFrame s'arrête.
export function count(node, from, to, { duration = 650, delay = 0, format = String } = {}) {
  const final = format(to);
  if (calm() || document.hidden || from === to) { node.textContent = final; return; }
  const decimals = Math.min(2, Math.max(...[from, to].map(v => (String(v).split('.')[1] || '').length)));
  const start = performance.now() + delay;
  let done = false;
  node.textContent = format(from);
  const finish = () => { done = true; node.textContent = final; };
  const step = now => {
    if (done || !node.isConnected) return;
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    if (t === 1) return finish();
    node.textContent = format(Number((from + (to - from) * (1 - (1 - t) ** 3)).toFixed(decimals)));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  setTimeout(finish, delay + duration + 120);
}

// Entrée d'écran : le CSS anime les enfants tant que data-enter est présent.
let enterTimer = null;
export function enterScreen(screen, kind = 'up') {
  clearTimeout(enterTimer);
  if (calm()) { delete screen.dataset.enter; return; }
  screen.dataset.enter = kind;
  enterTimer = setTimeout(() => { delete screen.dataset.enter; }, 1000);
}

// ---------- Confettis ----------
const PIECES = ['#ddfa76', '#ff9b77', '#bcb1fc', '#f9d977', '#7fdcc4', '#ff9ec7', '#ffffff'];
let party = null;
export const stopConfetti = () => party?.();
export function confetti() {
  if (calm() || document.hidden) return;
  party?.();
  const W = innerWidth, H = innerHeight;
  const ratio = Math.min(devicePixelRatio || 1, 1.5);
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = W * ratio; canvas.height = H * ratio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  document.body.append(canvas);

  // Deux canons, un dans chaque coin du bas.
  const force = Math.sqrt(H) * 52;
  const pieces = Array.from({ length: 96 }, (_, i) => {
    const left = i % 2 === 0;
    const angle = (left ? -1 : 1) * (.12 + Math.random() * .5);
    const speed = force * (.55 + Math.random() * .5);
    return {
      x: left ? -8 : W + 8, y: H * .86,
      vx: -Math.sin(angle) * speed * .8, vy: -Math.cos(angle) * speed,
      spin: Math.random() * 6, turn: (Math.random() - .5) * 12,
      size: 7 + Math.random() * 6, shape: i % 3, color: PIECES[i % PIECES.length],
      wait: (i % 4) * .06,
    };
  });
  let last = performance.now(), age = 0, stopped = false;
  const stop = () => { stopped = true; canvas.remove(); if (party === stop) party = null; };
  party = stop;
  const LIFE = 3.2;
  const frame = now => {
    if (stopped) return;
    const dt = Math.min(.033, (now - last) / 1000);
    last = now; age += dt;
    if (age >= LIFE) return stop();
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = Math.min(1, (LIFE - age) / .6);
    for (const p of pieces) {
      if (age < p.wait) continue;
      const drag = Math.exp(-1.5 * dt);
      p.vx *= drag; p.vy = p.vy * drag + 900 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.spin += p.turn * dt;
      if (p.y > H + 20) continue;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.scale(1, Math.cos(p.spin * 1.7)); // la pièce se retourne en tombant
      ctx.fillStyle = p.color;
      if (p.shape === 0) { ctx.beginPath(); ctx.arc(0, 0, p.size * .55, 0, 7); ctx.fill(); }
      else if (p.shape === 1) ctx.fillRect(-p.size * .45, -p.size * .7, p.size * .9, p.size * 1.4); // carte
      else { ctx.beginPath(); ctx.moveTo(0, -p.size * .8); ctx.lineTo(p.size * .6, 0); ctx.lineTo(0, p.size * .8); ctx.lineTo(-p.size * .6, 0); ctx.fill(); } // carreau
      ctx.restore();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  setTimeout(() => { if (!stopped) stop(); }, 6000);
}
