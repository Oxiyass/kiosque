import { el, icon, longDate, seal, size } from './common.js';
import { connect } from './github.js';
import { readIpa } from './ipa.js';
import { certState, isDead, matchesAppId } from './profile.js';

const $ = (selector, parent = document) => parent.querySelector(selector);
const KINDS = { enterprise: 'Entreprise', adhoc: 'Ad Hoc', development: 'Développement' };
const DAY = 86_400_000;
const MAX_IPA = 950_000_000; // GitHub Pages plafonne le site entier à 1 Go
const TOKEN = 'kiosque-jeton';

let site = null; // ce qui est en ligne (site.json)
let data = null; // ce qui est enregistré dans la branche « donnees »
let certDate = null; // dernier envoi du certificat
let run = null; // dernière publication
let saving = false; // écriture en cours chez GitHub
let waitingAfter = null; // publication demandée : identifiant de celle d’avant
let github = null;
let sealShown = null;
let pollTimer;

// --- Lecture de l’état ---

async function loadSite() {
  const res = await fetch(`site.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Le site n’est pas encore publié. Réessayez dans une minute.');
  site = await res.json();
}

const isPublishing = () => waitingAfter !== null || Boolean(run && !run.done);

/** Suit la publication jusqu’à ce que le site en ligne soit à jour. */
async function poll(tries = 0) {
  clearTimeout(pollTimer);
  try {
    run = await github.lastRun();
    if (waitingAfter !== null && (run?.id !== waitingAfter || tries > 24)) waitingAfter = null;
    const before = site.publishedAt;
    if (!isPublishing()) await loadSite();
    render();
    // Une publication réussie met quelques secondes à se propager.
    const settling = !isPublishing() && run?.ok && hasPending() && site.publishedAt === before && tries < 60;
    if (isPublishing() || settling) pollTimer = setTimeout(poll, 5000, tries + 1);
  } catch (err) {
    if (err.status === 401) return logout(err.message);
    toast(err.message, true);
    pollTimer = setTimeout(poll, 15_000, tries + 1);
  }
}

const published = (app) => site.apps.find((a) => a.id === app.id && a.rev === app.rev);
const certPending = () => Boolean(certDate) && certDate > site.publishedAt;
const hasPending = () => certPending() || data.apps.some((a) => !published(a)) || data.siteName !== site.siteName
  || site.apps.some((a) => !data.apps.some((b) => b.id === a.id));

async function publish() {
  waitingAfter = run?.id ?? 0;
  render();
  await github.publish();
  pollTimer = setTimeout(poll, 3000);
}

/** Modifie les données, les enregistre, puis relance la publication. */
async function change(edit, files) {
  if (saving) throw new Error('Un enregistrement est déjà en cours. Patientez un instant.');
  saving = true;
  renderPublication();
  try {
    const next = structuredClone(data);
    edit(next);
    await github.writeData(next, files);
    data = next;
  } finally {
    saving = false;
  }
  await publish();
}

/** Action lancée par un bouton : une erreur s’affiche en bas de l’écran. */
async function act(action, done) {
  try {
    await action();
    if (done) toast(done);
  } catch (err) {
    waitingAfter = null;
    render();
    if (err.status === 401) logout(err.message);
    else toast(err.message, true);
  }
}

// --- Connexion ---

async function login(token) {
  const client = connect(site.repo, token);
  await client.open();
  const [nextData, nextCertDate, nextRun] = await Promise.all([client.readData(), client.certificateDate(), client.lastRun()]);
  github = client;
  data = nextData;
  certDate = nextCertDate;
  run = nextRun;
  $('#login').hidden = true;
  $('#panel').hidden = false;
  render();
  if (!run?.done || hasPending()) poll();
  client.wakeUp().catch(() => {}); // sans gravité : la prochaine connexion réessaiera
}

function showLogin(message) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('#panel').hidden = true;
  $('#login').hidden = false;
  setError($('#login form'), message);
}

function logout(message) {
  clearTimeout(pollTimer);
  localStorage.removeItem(TOKEN);
  sessionStorage.removeItem(TOKEN);
  github = null;
  showLogin(message);
}

// --- Affichage ---

let toastTimer;
function toast(message, bad = false) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.toggle('bad', bad);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, bad ? 8000 : 4000);
}

function render() {
  document.title = `Panel · ${data.siteName}`;
  $('#site-name').textContent = data.siteName;
  const nameInput = $('#settings input');
  if (document.activeElement !== nameInput) nameInput.value = data.siteName;
  renderPublication();
  renderCertificate(site.certificate);
  $('#apps').replaceChildren(...data.apps.map(appRow));
}

function renderPublication() {
  const box = $('#publication');
  const failed = !isPublishing() && run && !run.ok;
  box.hidden = !saving && !isPublishing() && !failed && !hasPending();
  box.className = `publication${saving || isPublishing() ? ' busy' : failed ? ' bad' : ''}`;
  if (saving) box.replaceChildren(el('span', {}, 'Enregistrement…'));
  else if (isPublishing()) box.replaceChildren(el('span', {}, 'Signature et mise en ligne en cours, en général deux à trois minutes. Vous pouvez fermer cette page.'));
  else if (failed) {
    box.replaceChildren(
      el('span', {}, 'La dernière mise en ligne a échoué. ', el('a', { href: run.url, target: '_blank', rel: 'noopener' }, 'Voir le détail sur GitHub')),
      el('button', { cls: 'btn', onclick: () => act(publish) }, 'Réessayer'));
  } else {
    box.replaceChildren(
      el('span', {}, 'Des changements ne sont pas encore en ligne.'),
      el('button', { cls: 'btn', onclick: () => act(publish) }, 'Mettre en ligne'));
  }
}

function stateText(cert) {
  const days = Math.ceil((cert.expiresAt - Date.now()) / DAY);
  return { revoked: 'Révoqué par Apple', expired: 'Expiré' }[certState(cert)] || `Valide encore ${days} jour${days > 1 ? 's' : ''}`;
}

function renderCertificate(cert) {
  const box = $('#certificate');
  const button = (label) => el('button', { cls: 'btn primary', onclick: openCertDialog }, label);

  if (!cert) {
    if (sealShown?.key !== 'vide') sealShown = { key: 'vide', node: seal('vide', { isVoid: true }) };
    box.replaceChildren(el('article', { cls: 'certificate' }, el('div', { cls: 'top' },
      sealShown.node,
      certPending()
        ? el('div', {}, el('h1', {}, 'Certificat enregistré'), el('p', { cls: 'muted' }, 'Il apparaîtra ici dès la prochaine mise en ligne.'))
        : el('div', {},
          el('h1', {}, 'Ajoutez votre certificat'),
          el('p', { cls: 'muted' }, 'Il faut le fichier .p12, son mot de passe et le profil .mobileprovision qui va avec.'),
          button('Ajouter le certificat')))));
    return;
  }

  // Le sceau n’est redessiné (et gravé à l’écran) que si le certificat a changé.
  const state = certState(cert);
  const key = cert.seed + isDead(cert);
  if (sealShown?.key !== key) sealShown = { key, node: seal(cert.seed, { isVoid: isDead(cert) }) };

  const used = Math.min(100, Math.max(1, ((Date.now() - cert.issuedAt) / (cert.expiresAt - cert.issuedAt)) * 100));
  const life = el('div', { cls: `life ${state}` },
    el('div', { cls: 'track' }, el('i')),
    el('div', {},
      el('span', {}, `Émis le ${longDate(cert.issuedAt)}`),
      el('span', {}, `${cert.expiresBecause === 'profile' ? 'Fin du profil' : 'Fin'} le ${longDate(cert.expiresAt)}`)));
  life.style.setProperty('--used', `${used}%`);

  const advice = certPending()
    ? ['', 'Un nouveau certificat est enregistré. Il remplacera celui-ci à la fin de la mise en ligne.']
    : {
      revoked: ['bad', 'Les installations sont coupées et les apps déjà installées vont cesser de s’ouvrir. Remplacez le certificat pour tout re-signer.'],
      expired: ['bad', 'Les installations sont coupées. Remplacez le certificat pour tout re-signer.'],
      expiring: ['', 'Préparez le prochain certificat : une fois ajouté ici, toutes les apps seront re-signées sur les mêmes liens.'],
    }[state];

  box.replaceChildren(el('article', { cls: 'certificate' },
    el('div', { cls: 'top' },
      sealShown.node,
      el('div', {},
        el('p', { cls: `state ${state}` }, stateText(cert)),
        el('h1', {}, `Certificat ${KINDS[cert.kind]}`),
        el('dl', {},
          el('dt', {}, 'Équipe'), el('dd', {}, el('code', {}, cert.teamId)),
          el('dt', {}, 'Apps permises'), el('dd', {}, cert.appId === '*' ? 'Toutes' : el('code', {}, cert.appId)),
          el('dt', {}, 'iPhone permis'), el('dd', {}, cert.kind === 'enterprise' ? 'Tous' : `${cert.devices} enregistré${cert.devices > 1 ? 's' : ''}`),
          el('dt', {}, 'Statut Apple'), el('dd', {}, !cert.checkedAt ? 'Pas encore vérifié'
            : `${cert.revoked ? 'Révoqué, constaté' : 'Non révoqué'} le ${longDate(cert.checkedAt)}`)))),
    life,
    advice && el('p', { cls: `notice ${advice[0]}` }, advice[1]),
    el('div', { cls: 'actions' },
      button('Changer de certificat'),
      el('button', { cls: 'btn', disabled: isPublishing(), onclick: () => act(publish, 'Vérification lancée, comptez deux à trois minutes') }, 'Vérifier auprès d’Apple'))));
}

function appStatus(app, online) {
  if (!online) return ['waiting', isPublishing() ? 'Signature en cours…' : 'Pas encore en ligne'];
  if (online.error) return ['failed', 'Échec de la signature'];
  if (!site.certificate) return ['waiting', 'En attente d’un certificat'];
  if (isDead(site.certificate)) return ['failed', 'Bloquée par le certificat'];
  return ['ready', certPending() ? 'Prête, bientôt re-signée' : 'Prête à installer'];
}

function appRow(app) {
  const online = published(app);
  const [cls, label] = appStatus(app, online);
  const name = app.customName || app.name;
  const bundleId = app.customBundleId || app.bundleId;
  const cert = !certPending() && site.certificate;
  const suggestion = cert && !matchesAppId(cert.appId, bundleId)
    && (cert.appId.endsWith('*') ? cert.appId.replace('*', bundleId.split('.').pop()) : cert.appId);
  return el('li', { cls: 'row' },
    icon({ name, icon: site.apps.find((a) => a.id === app.id)?.icon }),
    el('div', {},
      el('h3', {}, name),
      el('p', {}, el('span', { cls: `state ${cls}` }, label), ` · ${app.version} · ${size(app.size)}`),
      el('p', {}, el('code', {}, bundleId))),
    online?.error && el('p', { cls: 'notice bad' }, online.error),
    suggestion && el('div', { cls: 'notice' },
      'Le profil ne couvre pas cet identifiant : iOS peut refuser l’app. ', el('br'),
      el('button', { cls: 'btn', onclick: () => act(() => editApp(app.id, { customBundleId: suggestion }), 'Identifiant changé') }, `Utiliser ${suggestion}`)),
    el('div', { cls: 'actions' },
      el('button', { cls: 'btn link', onclick: () => copy(new URL(`./?app=${app.id}`, location.href).href) }, 'Copier le lien'),
      el('button', { cls: 'btn link', onclick: () => openAppDialog(app) }, 'Modifier'),
      el('button', {
        cls: 'btn link danger',
        onclick: async () => {
          if (!await confirm(`Supprimer ${name} ?`, 'Son lien d’installation cessera de fonctionner. Les iPhone où elle est installée la gardent.', 'Supprimer l’app')) return;
          act(() => change((d) => { d.apps = d.apps.filter((a) => a.id !== app.id); }, partFiles(app)), 'App supprimée');
        },
      }, 'Supprimer')));
}

const partFiles = (app, shas = []) => app.parts.map((name, i) => ({ path: `ipa/${app.id}/${name}`, sha: shas[i] ?? null }));

function editApp(id, values) {
  return change((d) => Object.assign(d.apps.find((a) => a.id === id), values, { rev: newRev() }));
}

const newRev = () => Date.now().toString(36);

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Lien copié');
  } catch {
    window.prompt('Copiez ce lien :', text);
  }
}

function confirm(title, text, yes) {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-yes').textContent = yes;
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

// --- Formulaires ---

function setError(form, message) {
  const node = $('.error', form);
  node.textContent = message || '';
  node.hidden = !message;
}

/** Envoie un formulaire en bloquant son bouton pendant la requête. */
function onSubmit(form, busyLabel, handler) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('button:not([type="button"])', form);
    const label = button.textContent;
    button.disabled = true;
    button.textContent = busyLabel;
    if ($('.error', form)) setError(form);
    try {
      await handler(form);
    } catch (err) {
      if (github && err.status === 401) logout(err.message);
      else if ($('.error', form)) setError(form, err.message);
      else toast(err.message, true);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
}

onSubmit($('#login form'), 'Connexion…', async (form) => {
  const token = form.token.value.trim();
  await login(token);
  (form.remember.checked ? localStorage : sessionStorage).setItem(TOKEN, token);
  form.reset();
});

onSubmit($('#settings'), 'Enregistrement…', async (form) => {
  const name = form.siteName.value.trim();
  if (!name || name === data.siteName) return;
  await change((d) => { d.siteName = name; });
  toast('Nom enregistré');
});

// Pas d’attribut « accept » : sur iPhone, il grise les .p12, .mobileprovision et .ipa dans Fichiers.
function openCertDialog() {
  const form = $('#cert-dialog form');
  form.reset();
  setError(form);
  form.querySelectorAll('.pick').forEach(paintPick);
  $('#cert-dialog').showModal();
}

function paintPick(pick) {
  const input = $('input', pick);
  const note = $('small', pick);
  note.dataset.hint ??= note.textContent;
  const file = input.files[0];
  note.textContent = file ? file.name : note.dataset.hint;
  $('em', pick).textContent = file ? 'Changer' : 'Choisir';
  pick.classList.toggle('filled', Boolean(file));
}
document.querySelectorAll('.pick').forEach((pick) => pick.addEventListener('change', () => paintPick(pick)));

onSubmit($('#cert-dialog form'), 'Vérification…', async (form) => {
  const [p12, profile] = [form.p12.files[0], form.profile.files[0]];
  if (!p12 || !/\.(p12|pfx)$/i.test(p12.name)) throw new Error('Choisissez votre fichier .p12.');
  if (!profile || !/\.mobileprovision$/i.test(profile.name)) throw new Error('Choisissez votre fichier .mobileprovision.');
  const bytes = async (file) => new Uint8Array(await file.arrayBuffer());
  const { readCertificate } = await import('./certificate.js');
  const certificate = readCertificate({ p12: await bytes(p12), profile: await bytes(profile), password: form.password.value });
  if (certificate.meta.seed === site.certificate?.seed && !certPending()) throw new Error('Ce certificat est déjà en place.');
  await github.storeCertificate(certificate);
  certDate = await github.certificateDate();
  await publish();
  $('#cert-dialog').close();
  toast('Certificat enregistré, les apps vont être re-signées');
});

let editing = null;
function openAppDialog(app) {
  editing = app;
  const form = $('#app-dialog form');
  setError(form);
  $('#app-title').textContent = app.customName || app.name;
  form.customName.value = app.customName;
  form.customName.placeholder = app.name;
  form.customBundleId.value = app.customBundleId;
  form.customBundleId.placeholder = app.bundleId;
  form.removeExtensions.checked = app.removeExtensions;
  $('#ext-field').hidden = !app.hasExtensions;
  $('#app-dialog').showModal();
}

onSubmit($('#app-dialog form'), 'Enregistrement…', async (form) => {
  const bundleId = form.customBundleId.value.trim();
  if (bundleId && !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(bundleId)) {
    throw new Error('Identifiant invalide. Exemple attendu : com.exemple.monapp');
  }
  await editApp(editing.id, {
    customName: form.customName.value.trim(),
    customBundleId: bundleId === editing.bundleId ? '' : bundleId,
    removeExtensions: form.removeExtensions.checked,
  });
  $('#app-dialog').close();
});

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
$('#logout').addEventListener('click', () => logout());

// --- Envoi des IPA ---

const drop = $('#drop');
const dropText = [...drop.children].filter((n) => n.tagName !== 'INPUT');
let uploading = false;

async function upload(file) {
  if (!file || uploading) return;
  const input = $('#ipa');
  uploading = true;
  input.disabled = true;
  const bar = el('progress', { max: 100, value: 0, 'aria-label': 'Envoi' });
  const label = el('span', { cls: 'muted' }, 'Lecture…');
  drop.replaceChildren(input, el('strong', {}, file.name), label, bar);
  try {
    if (!/\.ipa$/i.test(file.name)) throw new Error('Choisissez un fichier .ipa.');
    if (file.size > MAX_IPA) throw new Error('Cette IPA dépasse la limite de 1 Go de GitHub Pages.');
    const info = await readIpa(file);
    const shas = await github.uploadParts(file, (sent) => {
      bar.value = (sent / file.size) * 100;
      label.textContent = `${size(sent)} sur ${size(file.size)}`;
    });
    label.textContent = 'Enregistrement…';

    const old = data.apps.find((a) => a.bundleId === info.bundleId);
    const app = {
      id: old?.id ?? [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join(''),
      ...info,
      size: file.size,
      parts: shas.map((_, i) => String(i).padStart(4, '0')),
      customName: old?.customName ?? '',
      customBundleId: old?.customBundleId ?? '',
      removeExtensions: old?.removeExtensions ?? false,
      rev: newRev(),
    };
    const leftovers = old ? partFiles(old).filter((f) => !app.parts.includes(f.path.split('/').pop())) : [];
    await change((d) => {
      if (old) d.apps[d.apps.findIndex((a) => a.id === old.id)] = app;
      else d.apps.unshift(app);
    }, [...partFiles(app, shas), ...leftovers]);
    toast(old ? `${app.name} mise à jour` : `${app.name} ajoutée`);
  } catch (err) {
    waitingAfter = null;
    if (err.status === 401) logout(err.message);
    else toast(err.message, true);
  } finally {
    uploading = false;
    input.disabled = false;
    input.value = '';
    drop.replaceChildren(input, ...dropText);
  }
}

$('#ipa').addEventListener('change', (e) => upload(e.target.files[0]));
for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.toggle('over', type === 'dragenter' || type === 'dragover');
    if (type === 'drop') upload(e.dataTransfer.files[0]);
  });
}
window.addEventListener('beforeunload', (e) => { if (uploading) e.preventDefault(); });

// --- Démarrage ---

try {
  await loadSite();
  const [owner, name] = site.repo.split('/');
  $('#repo-name').textContent = name;
  $('#create-token').href = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
    name: `Panel ${name}`.slice(0, 40), target_name: owner, expires_in: 366, contents: 'write', secrets: 'write', actions: 'write',
  })}`;
  const token = localStorage.getItem(TOKEN) || sessionStorage.getItem(TOKEN);
  if (token) await login(token).catch((err) => (err.status === 401 ? logout(err.message) : showLogin(err.message)));
  else showLogin();
} catch (err) {
  showLogin(err.message);
}
