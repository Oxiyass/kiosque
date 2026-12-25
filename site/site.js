import { el, icon, longDate, seal, size } from './common.js';
import { certState, isDead } from './profile.js';

const root = document.querySelector('#site');
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Les navigateurs intégrés (Instagram, Telegram…) n’ouvrent pas les liens d’installation.
const isInAppBrowser = isIOS && !/Safari\//.test(navigator.userAgent);
const wantedId = new URLSearchParams(location.search).get('app');

try {
  const res = await fetch(`site.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error();
  await render(await res.json());
} catch {
  root.replaceChildren(el('div', { cls: 'blank' }, el('h1', {}, 'Le site ne répond pas'), el('p', {}, 'Rechargez la page dans un instant.')));
}

async function render({ siteName, certificate: cert, apps }) {
  const dead = Boolean(cert) && isDead(cert);
  for (const app of apps) if (!cert || dead) app.manifest = null; // expiré depuis la dernière publication
  const app = wantedId ? apps.find((a) => a.id === wantedId) : apps.length === 1 && apps[0];
  document.title = app ? `Installer ${app.name}` : siteName;

  const main = el('main', {});
  if (wantedId && !app) {
    main.append(el('div', { cls: 'blank' }, el('h1', {}, 'Cette app n’est plus ici'), el('p', {}, el('a', { href: './' }, 'Voir les applications disponibles'))));
  } else if (!apps.length) {
    main.append(el('div', { cls: 'blank' }, el('h1', {}, 'Rien à installer pour le moment'), el('p', { cls: 'muted' }, 'Revenez un peu plus tard.')));
  } else {
    if (dead) main.append(el('p', { cls: 'notice bad' }, 'Le certificat est en cours de remplacement. Les installations reprendront ici, sur ce même lien.'));
    else if (isInAppBrowser) main.append(el('p', { cls: 'notice' }, 'Ouvrez cette page dans Safari : l’installation ne fonctionne pas depuis ce navigateur.'));
    main.append(app ? await hero(app, cert, dead) : catalog(apps), help(cert));
  }

  root.replaceChildren(
    el('header', {},
      el('a', { href: './' }, siteName),
      cert && certState(cert) !== 'revoked' && !dead && el('p', {}, `Signé jusqu’au ${longDate(cert.expiresAt)}`)),
    main,
  );
}

function installButton(app, onInstall) {
  const cls = 'btn primary install';
  if (!app.manifest) return el('span', { cls, role: 'button', 'aria-disabled': 'true' }, 'Indisponible');
  if (!isIOS) return null; // le code QR prend le relais
  return el('a', { cls, href: `itms-services://?action=download-manifest&url=${encodeURIComponent(app.manifest)}`, onclick: onInstall }, 'Installer');
}

async function hero(app, cert, dead) {
  const after = el('p', { cls: 'after muted', role: 'status' });
  const meta = [`Version ${app.version}`, size(app.size), app.minOS && `iOS ${app.minOS} ou plus`].filter(Boolean).join(' · ');
  return el('section', { cls: `hero${isIOS ? '' : ' with-scan'}` },
    el('div', { cls: 'stage' }, seal(cert?.seed || app.id, { hollow: true, isVoid: !cert || dead }), icon(app)),
    el('h1', {}, app.name),
    el('p', { cls: 'meta' }, meta),
    installButton(app, () => {
      after.textContent = 'Touchez « Installer » dans la fenêtre d’iOS, puis suivez la progression sur l’écran d’accueil.';
    }),
    after,
    !isIOS && el('aside', { cls: 'scan' },
      await qrCode(new URL(`./?app=${app.id}`, location.href).href, `Code QR vers la page d’installation de ${app.name}`),
      el('p', {}, 'Scannez ce code avec l’appareil photo de votre iPhone pour installer l’app.')),
  );
}

async function qrCode(url, label) {
  const { default: qrcode } = await import('./vendor/qrcode.js');
  const code = qrcode(0, 'M');
  code.addData(url);
  code.make();
  const n = code.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${n} ${n}`, role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' })) svg.setAttribute(k, v);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function catalog(apps) {
  return el('section', { cls: 'catalog' },
    el('h1', {}, 'Applications'),
    el('ul', {}, apps.map((app) => el('li', {},
      icon(app),
      el('div', {}, el('h2', {}, el('a', { href: `./?app=${app.id}` }, app.name)), el('p', {}, `${app.version} · ${size(app.size)}`)),
      isIOS ? installButton(app) : el('a', { cls: 'btn', href: `./?app=${app.id}` }, 'Voir'),
    ))));
}

function help(cert) {
  const item = (title, text) => el('details', {}, el('summary', {}, title), el('p', {}, text));
  return el('section', { cls: 'help' },
    el('h2', {}, 'En cas de blocage'),
    item('« Développeur non approuvé » au lancement',
      'Ouvrez Réglages › Général › VPN et gestion de l’appareil, touchez le nom du développeur, puis « Faire confiance ». À partir d’iOS 18, l’iPhone peut demander un redémarrage pour terminer.'),
    cert?.kind === 'development' && item('iOS demande le mode développeur',
      'Ouvrez Réglages › Confidentialité et sécurité › Mode développeur, activez-le et redémarrez l’iPhone. L’option apparaît une fois l’app installée.'),
    cert && cert.kind !== 'enterprise' && item('« Impossible d’installer l’app »',
      'Cette app ne s’installe que sur les iPhone enregistrés à l’avance. Envoyez l’UDID du vôtre à la personne qui vous a donné ce lien.'),
    item('L’app ne s’ouvre plus',
      'Réinstallez-la depuis cette page. Si iOS refuse, c’est que le certificat a changé : supprimez l’ancienne version, puis recommencez. Les données gardées dans l’app seront effacées.'),
  );
}
