import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sodium from 'libsodium-wrappers';
import simplePlist from 'simple-plist';
import { readCertificate } from '../site/certificate.js';
import { readIpa } from '../site/ipa.js';
import { parsePlist, stringifyPlist } from '../site/plist.js';
import { matchesAppId } from '../site/profile.js';
import { seal } from '../site/vendor/sealedbox.js';
import { gzipSync } from 'node:zlib';
import { fakeCert } from './fakeCert.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosque-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const load = (c, password = c.password) => readCertificate({
  p12: new Uint8Array(fs.readFileSync(c.p12)), profile: new Uint8Array(fs.readFileSync(c.profile)), password,
});

test('plist : lit le XML et le binaire comme la bibliothèque de référence', () => {
  const value = {
    texte: 'Été & <co> "x"', emoji: '日本 🚀', vide: '', nombre: 241, grand: 5_000_000_000, reel: 1.5, vrai: true, faux: false,
    liste: ['a', ['b'], {}], date: new Date('2027-03-01T10:00:00Z'), longue: 'z'.repeat(500), donnees: Buffer.from([0, 1, 255]),
  };
  const same = (got) => {
    assert.deepEqual(Buffer.from(got.donnees), value.donnees);
    assert.deepEqual({ ...got, donnees: 0 }, { ...value, donnees: 0 });
  };
  // Écrit par Python : bplist-creator tronque les entiers de plus de 32 bits.
  const xml = path.join(tmp, 'valeurs.plist');
  fs.writeFileSync(xml, simplePlist.stringify(value));
  const binary = execFileSync('python3', ['-c', 'import plistlib,sys; sys.stdout.buffer.write(plistlib.dumps(plistlib.load(open(sys.argv[1],"rb")), fmt=plistlib.FMT_BINARY))', xml]);
  assert.equal(binary.subarray(0, 8).toString(), 'bplist00');
  same(parsePlist(new Uint8Array(binary)));
  same(parsePlist(new TextEncoder().encode(simplePlist.stringify(value))));
  same(simplePlist.parse(stringifyPlist(value)));
  same(parsePlist(new TextEncoder().encode(stringifyPlist(value))));
});

test('ipa : lit les informations de l’app', async () => {
  const blob = await fs.openAsBlob(path.join(root, 'test/fixtures/Demo.ipa'));
  assert.deepEqual(await readIpa(blob), { name: 'Lumen', version: '2.4.1', bundleId: 'com.demo.lumen', minOS: '14.0', hasExtensions: true });
  await assert.rejects(readIpa(await fs.openAsBlob(path.join(root, 'package.json'))), /IPA valide/);
  await assert.rejects(readIpa(new Blob([])), /IPA valide/);
});

test('ipa : lit aussi le format zip64', async () => {
  fs.mkdirSync(path.join(tmp, 'z'));
  execFileSync('unzip', ['-q', path.join(root, 'test/fixtures/Demo.ipa')], { cwd: path.join(tmp, 'z') });
  execFileSync('python3', ['-c', `
import zipfile, os
zipfile.ZIP_FILECOUNT_LIMIT = 1
z = zipfile.ZipFile('z64.ipa', 'w', zipfile.ZIP_DEFLATED)
for d, _, fs in os.walk('Payload'):
    for f in fs: z.write(os.path.join(d, f))
z.close()`], { cwd: path.join(tmp, 'z') });
  assert.equal((await readIpa(await fs.openAsBlob(path.join(tmp, 'z/z64.ipa')))).bundleId, 'com.demo.lumen');
});

test('secret : lisible par libsodium, donc par GitHub', async () => {
  await sodium.ready;
  const { publicKey, privateKey } = sodium.crypto_box_keypair();
  const message = new TextEncoder().encode('é'.repeat(20_000));
  assert.deepEqual(Buffer.from(sodium.crypto_box_seal_open(seal(message, publicKey), publicKey, privateKey)), Buffer.from(message));
});

test('identifiants autorisés par le profil', () => {
  assert.ok(matchesAppId('*', 'com.a.b'));
  assert.ok(matchesAppId('com.a.*', 'com.a.b'));
  assert.ok(!matchesAppId('com.a.*', 'com.b.a'));
  assert.ok(!matchesAppId('com.a.b', 'com.a.b.c'));
});

test('certificat : refuse les mauvais fichiers avec une explication', () => {
  const a = fakeCert(tmp, 'A', { legacy: true });
  const b = fakeCert(tmp, 'B');
  assert.equal(load(a).meta.kind, 'adhoc');
  assert.equal(load(a).meta.devices, 2);
  assert.throws(() => load(a, 'non'), /Mot de passe/);
  assert.throws(() => load({ ...a, profile: b.profile }), /aller ensemble/);
  assert.throws(() => load({ ...a, p12: a.profile }), /\.p12/);
  assert.throws(() => load({ ...a, profile: a.p12 }), /mobileprovision/);
  assert.throws(() => load(fakeCert(tmp, 'C', { profileDays: -2 })), /profil a expiré/);
  assert.throws(() => load(fakeCert(tmp, 'D', { kind: 'appstore' })), /App Store/);
});

test('surveillance : ne republie que si Apple révoque', async () => {
  const port = 38481;
  const cert = fakeCert(tmp, 'Surveille', { ocspUrl: `http://127.0.0.1:${port}/ocsp` });
  const f = (ext) => path.join(tmp, `Surveille${ext}`);
  const serial = execFileSync('openssl', ['x509', '-in', f('.pem'), '-noout', '-serial']).toString().trim().split('=')[1];
  const certificate = load(cert);
  let online = { certificate: { ...certificate.meta, revoked: false } };
  const pages = http.createServer((req, res) => res.end(JSON.stringify(online))).listen(port + 1);
  const env = { ...process.env, CERTIFICAT: gzipSync(JSON.stringify(certificate)).toString('base64'), BASE_URL: `http://127.0.0.1:${port + 1}` };
  delete env.GITHUB_OUTPUT;
  // Un vrai répondeur OCSP (openssl) joue le rôle d’Apple.
  const check = async (line) => {
    let ocsp;
    if (line) {
      fs.writeFileSync(f('.index'), `${line}\t${serial}\tunknown\t/CN=x\n`);
      ocsp = spawn('openssl', ['ocsp', '-index', f('.index'), '-port', String(port), '-rsigner', f('.ca.pem'), '-rkey', f('.ca.key'), '-CA', f('.ca.pem')], { stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 400));
    }
    const out = await new Promise((resolve) => {
      const p = spawn(process.execPath, ['scripts/surveiller.js'], { cwd: root, env: { ...env, GITHUB_OUTPUT: path.join(tmp, 'sortie') } });
      p.once('exit', () => { resolve(fs.readFileSync(path.join(tmp, 'sortie'), 'utf8').trim().split('\n').pop()); });
    });
    if (ocsp) await new Promise((resolve) => { ocsp.once('exit', resolve); ocsp.kill('SIGKILL'); });
    return out;
  };
  try {
    assert.equal(await check(null), 'publier=non', 'Apple injoignable');
    assert.equal(await check('V\t391231235959Z\t'), 'publier=non', 'valide');
    assert.equal(await check('R\t391231235959Z\t250101000000Z'), 'publier=oui', 'révoqué');
    online = { certificate: { ...certificate.meta, revoked: true } };
    assert.equal(await check('R\t391231235959Z\t250101000000Z'), 'publier=non', 'déjà signalé');
  } finally {
    pages.close();
  }
});
