// Le parcours complet dans un vrai navigateur, contre un faux GitHub.
// Demande zsign, openssl, unzip et Playwright (sinon le test est sauté).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import simplePlist from 'simple-plist';
import { fakeCert } from './fakeCert.js';
import { FauxGithub } from './fauxGithub.js';

let playwright = null;
try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* sauté */ }
const skip = playwright ? false : 'Playwright absent';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const demo = path.join(root, 'test/fixtures/Demo.ipa');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosque-'));
const shots = process.env.CAPTURES;
const problems = [];
let github, browser, page, phone, old, fresh, single;

before(async () => {
  if (skip) return;
  old = fakeCert(tmp, 'Ancien', { legacy: true, profileDays: 21 });
  fresh = fakeCert(tmp, 'Nouveau', { team: 'QX7K2M94LT', profileDays: 340 });
  single = fakeCert(tmp, 'Unique', { kind: 'enterprise', appId: 'com.autre.app' });
  github = new FauxGithub(tmp);
  [, browser] = await Promise.all([github.start(), playwright.chromium.launch()]);
  const pc = await browser.newContext({ viewport: { width: 1100, height: 860 }, reducedMotion: 'reduce', deviceScaleFactor: shots ? 2 : 1 });
  const ios = await browser.newContext({ ...playwright.devices['iPhone 14'], defaultBrowserType: undefined, reducedMotion: 'reduce' });
  for (const context of [pc, ios]) {
    context.setDefaultTimeout(15_000);
    await github.plug(context);
  }
  page = await pc.newPage();
  phone = await ios.newPage();
  await page.clock.install();
  for (const p of [page, phone]) {
    p.on('pageerror', (e) => problems.push(e.message));
    p.on('console', (m) => { if (/Content Security Policy/.test(m.text())) problems.push(m.text()); });
  }
});
after(async () => {
  await browser?.close();
  await github?.jobs;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const shot = async (p, name) => shots && (await p.waitForTimeout(300), await p.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }));
/** Attend la fin de la mise en ligne, en avançant l’horloge de la page au lieu de patienter. */
async function online(state = '#publication[hidden]') {
  for (let i = 0; i < 60; i++) {
    if (await page.locator(state).count()) return;
    await github.jobs;
    await page.clock.runFor(3000);
    await page.waitForTimeout(50);
  }
  throw new Error('la mise en ligne ne se termine pas');
}
const sendIpa = (file) => page.setInputFiles('#ipa', file);
async function fillCert({ p12, profile, password }) {
  if (!await page.isVisible('#cert-dialog')) await page.click('.certificate .btn.primary');
  await page.setInputFiles('[name=p12]', p12);
  await page.setInputFiles('[name=profile]', profile);
  await page.fill('#cert-dialog [name=password]', password);
  await page.click('#cert-dialog .primary');
}
async function useCert(cert) {
  await fillCert(cert);
  await page.waitForSelector('#cert-dialog', { state: 'hidden' });
}

/** Suit le même chemin qu’un iPhone : bouton -> manifeste -> IPA -> contenu signé. */
async function install(link = `${github.pages}/`) {
  await phone.goto(link);
  const href = await phone.getAttribute('a.install', 'href');
  const url = new URL(href.replace('itms-services://', 'http://x/')).searchParams.get('url');
  assert.ok(url.startsWith(`${github.pages}/ipa/`), url);
  const [{ assets, metadata }] = simplePlist.parse(github.file(url).body.toString()).items;
  for (const a of assets) assert.equal(github.file(a.url).status, 200, a.url);
  const out = fs.mkdtempSync(path.join(tmp, 'ipa-'));
  fs.writeFileSync(path.join(out, 'app.ipa'), github.file(assets[0].url).body);
  execFileSync('unzip', ['-q', 'app.ipa'], { cwd: out });
  const dir = path.join(out, 'Payload/Demo.app');
  return {
    metadata, dir,
    info: simplePlist.parse(fs.readFileSync(path.join(dir, 'Info.plist'))),
    profile: fs.readFileSync(path.join(dir, 'embedded.mobileprovision')),
    signature: execFileSync(process.env.ZSIGN_PATH || 'zsign', [path.join(dir, 'Demo')]).toString(),
  };
}

test('site vide, puis connexion', { skip }, async () => {
  await phone.goto(`${github.pages}/`);
  await phone.waitForSelector('text=Rien à installer');
  await page.goto(`${github.pages}/admin.html`);
  const link = new URL(await page.getAttribute('#create-token', 'href'));
  assert.equal(link.searchParams.get('secrets'), 'write');
  await shot(page, 'connexion');
  for (const [token, message] of [['faux', /refuse ce jeton/], ['github_pat_sans_secrets', /Secrets/]]) {
    await page.fill('[name=token]', token);
    await page.click('#login button');
    await page.waitForSelector('#login .error:not([hidden])');
    assert.match(await page.textContent('#login .error'), message);
    await page.waitForSelector('#login button:not([disabled])');
  }
  github.state = 'disabled_inactivity';
  await page.fill('[name=token]', 'github_pat_complet');
  await page.click('#login button');
  await page.waitForSelector('#panel:not([hidden])');
  await page.waitForTimeout(200);
  assert.equal(github.state, 'active', 'la surveillance en pause est réveillée');
});

test('ajout de l’IPA et du certificat', { skip }, async () => {
  await sendIpa(path.join(root, 'package.json'));
  await page.waitForSelector('#toast.bad');
  await sendIpa(demo);
  await page.waitForSelector('.row h3:has-text("Lumen")');
  await fillCert({ ...old, password: 'non' });
  await page.waitForSelector('#cert-dialog .error:not([hidden])');
  assert.match(await page.textContent('#cert-dialog .error'), /Mot de passe/);
  await useCert(old);
  await shot(page, 'publication');
  await online();
  await page.waitForSelector('.state.ready');
  assert.match(await page.textContent('.certificate .state'), /encore 21 jours/);
  const got = await install();
  assert.equal(got.metadata['bundle-identifier'], 'com.demo.lumen');
  assert.ok(got.profile.equals(fs.readFileSync(old.profile)));
  assert.match(got.signature, /TEAM123456/);
  await shot(phone, 'iphone');
});

test('le mot de passe et la clé ne sont jamais publiés', { skip }, () => {
  const secret = fs.readFileSync(path.join(github.dist, 'site.json'), 'utf8') + github.log;
  for (const word of ['secret', 'Société', '00008110']) assert.ok(!secret.includes(word), word);
  assert.deepEqual(fs.readdirSync(github.dist, { recursive: true }).filter((f) => /\.(p12|key|pem|mobileprovision)$/.test(f)), []);
});

test('changer de certificat re-signe tout, sur le même lien', { skip }, async () => {
  const id = () => JSON.parse(fs.readFileSync(path.join(github.dist, 'site.json'))).apps[0].id;
  const before = id();
  await useCert(fresh);
  assert.match(await page.textContent('.certificate .notice'), /nouveau certificat est enregistré/);
  await online();
  assert.equal(id(), before);
  const got = await install(`${github.pages}/?app=${before}`);
  assert.ok(got.profile.equals(fs.readFileSync(fresh.profile)));
  assert.match(got.signature, /QX7K2M94LT/);
  assert.doesNotMatch(got.signature, /TEAM123456/);
  await shot(page, 'panel');
});

test('une grosse IPA passe en plusieurs morceaux', { skip }, async () => {
  const dir = path.join(tmp, 'grosse');
  fs.mkdirSync(dir);
  execFileSync('unzip', ['-q', demo], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'Payload/Demo.app/gros.bin'), crypto.randomBytes(23 * 1024 * 1024));
  const plist = path.join(dir, 'Payload/Demo.app/Info.plist');
  const info = simplePlist.parse(fs.readFileSync(plist));
  fs.writeFileSync(plist, simplePlist.stringify({ ...info, CFBundleIdentifier: 'com.demo.carnet', CFBundleDisplayName: 'Carnet' }));
  execFileSync('zip', ['-qr0', '../carnet.ipa', 'Payload'], { cwd: dir });
  await sendIpa(path.join(tmp, 'carnet.ipa'));
  await page.waitForSelector('.row h3:has-text("Carnet")');
  await online();
  const { apps } = JSON.parse(fs.readFileSync(path.join(github.dist, 'site.json')));
  assert.equal(apps.length, 2);
  const got = await install(`${github.pages}/?app=${apps[0].id}`);
  assert.ok(fs.readFileSync(path.join(got.dir, 'gros.bin')).equals(fs.readFileSync(path.join(dir, 'Payload/Demo.app/gros.bin'))));
  await phone.goto(`${github.pages}/`);
  assert.equal(await phone.locator('.catalog a.install').count(), 2);
  await shot(phone, 'liste');

  // La renvoyer en plus petit la remplace, et les anciens morceaux disparaissent.
  fs.rmSync(path.join(dir, 'Payload/Demo.app/gros.bin'));
  execFileSync('zip', ['-qr9', '../carnet2.ipa', 'Payload'], { cwd: dir });
  await sendIpa(path.join(tmp, 'carnet2.ipa'));
  await page.waitForSelector('#toast:has-text("mise à jour")');
  const tree = github.trees.get(github.commits.get(github.refs.get('donnees')).tree);
  assert.equal([...tree.keys()].filter((p) => p.includes(apps[0].id)).length, 1);
  await page.locator('.row', { hasText: 'Carnet' }).locator('text=Supprimer').click();
  await page.click('#confirm-yes');
  await page.waitForFunction(() => document.querySelectorAll('.row').length === 1);
  assert.equal(await page.locator('.row').count(), 1);
  await online();
});

test('modifier l’app et échec de publication', { skip }, async () => {
  await page.click('.row >> text=Modifier');
  await page.fill('[name=customName]', 'Lumen Pro');
  await page.check('[name=removeExtensions]');
  github.failNext = true;
  await page.click('#app-dialog .primary');
  await page.waitForSelector('#app-dialog', { state: 'hidden' });
  await online('.publication.bad');
  await page.click('.publication .btn');
  await online();
  const got = await install();
  assert.equal(got.info.CFBundleDisplayName, 'Lumen Pro');
  assert.equal(fs.existsSync(path.join(got.dir, 'PlugIns')), false);
  assert.match(got.signature, /QX7K2M94LT\.com\.demo\.lumen/, 'identifiant complet à la place du joker');
});

test('profil limité à un identifiant', { skip }, async () => {
  await useCert(single);
  await online();
  await page.click('text=Utiliser com.autre.app');
  await online();
  const got = await install();
  assert.equal(got.metadata['bundle-identifier'], 'com.autre.app');
  assert.equal(got.info.CFBundleIdentifier, 'com.autre.app');
});

test('certificat révoqué : installations coupées', { skip }, async () => {
  const file = path.join(github.dist, 'site.json');
  const site = JSON.parse(fs.readFileSync(file));
  site.certificate.revoked = true;
  fs.writeFileSync(file, JSON.stringify(site));
  await phone.goto(`${github.pages}/`);
  await phone.waitForSelector('text=en cours de remplacement');
  assert.equal(await phone.locator('a.install').count(), 0);
  await page.reload(); // la session reste ouverte
  await page.waitForSelector('.certificate .state.revoked');
  await shot(page, 'revoque');
});

test('page publique sur ordinateur, sans erreur de navigateur', { skip }, async () => {
  const pc = await page.context().newPage();
  await pc.goto(`${github.pages}/`);
  await pc.waitForSelector('.scan svg');
  await shot(pc, 'ordinateur');
  assert.deepEqual(problems, []);
});
