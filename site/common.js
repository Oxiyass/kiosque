/** Crée un élément. Le texte passe toujours par textContent : un nom d'app ne peut pas injecter de HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key === 'cls' ? 'class' : key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export const longDate = (ms) => new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
export const size = (bytes) => (bytes < 1e6
  ? `${Math.max(1, Math.round(bytes / 1e3))} Ko`
  : `${(bytes / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} Mo`);

export function icon(app) {
  if (app.icon) return el('img', { cls: 'icon', src: app.icon, alt: '' });
  return el('div', { cls: 'icon letter', 'aria-hidden': 'true' }, (app.name || '?').trim().charAt(0).toUpperCase());
}

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};

/**
 * Sceau guilloché, comme sur un billet de banque. Son dessin est calculé à partir du numéro
 * de série du certificat : un nouveau certificat donne un nouveau sceau.
 */
export function seal(seed, { hollow = false, isVoid = false } = {}) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(rand() * (max - min + 1));

  const root = svg('svg', { viewBox: '-100 -100 200 200', class: `seal${isVoid ? ' void' : ''}`, 'aria-hidden': 'true' });
  const defs = svg('defs', {});
  const gradient = svg('linearGradient', { id: 'ink', gradientUnits: 'userSpaceOnUse', x1: -80, y1: -80, x2: 80, y2: 80 });
  gradient.append(svg('stop', { offset: 0.2, class: 'from' }), svg('stop', { offset: 0.85, class: 'to' }));
  defs.append(gradient);
  root.append(defs);

  const petals = int(7, 13);
  const rings = [
    { r: 79, amp: int(10, 16), n: petals, m: petals * int(2, 3), k: 0.3, copies: 13 },
    { r: 57, amp: int(8, 13), n: petals + int(2, 6), m: petals * 2, k: 0.35, copies: 11 },
    ...(hollow ? [] : [{ r: 25, amp: int(9, 14), n: int(5, 9), m: int(10, 18), k: 0.4, copies: 10 }]),
  ];
  for (const { r, amp, n, m, k, copies } of rings) {
    const phase = rand() * Math.PI * 2;
    for (let c = 0; c < copies; c++) {
      const shift = (c / copies) * Math.PI * 2;
      let d = '';
      for (let i = 0; i <= 540; i++) {
        const t = (i / 540) * Math.PI * 2;
        const radius = r + amp * (Math.sin(n * t + phase + shift) + k * Math.sin(m * t - shift)) / (1 + k);
        d += `${i ? 'L' : 'M'}${(radius * Math.cos(t)).toFixed(2)} ${(radius * Math.sin(t)).toFixed(2)}`;
      }
      root.append(svg('path', { d: `${d}Z`, stroke: 'url(#ink)', pathLength: 1 }));
    }
  }
  return root;
}
