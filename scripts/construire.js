// Construit le site à publier : node scripts/construire.js <données> <sortie>
// Signe chaque IPA avec le certificat du secret CERTIFICAT, puis écrit site.json, lu par les pages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIpa } from '../site/ipa.js';
import { stringifyPlist } from '../site/plist.js';
import { isDead, matchesAppId, openProfile } from '../site/profile.js';
import { isRevoked, readSecret, writeCertificate, zsign } from './zsign.js';

const [dataDir, out] = process.argv.slice(2).map((p) => path.resolve(p));
const baseUrl = (process.env.BASE_URL || '').replace(/\/+$/, '');
const siteDir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'site');
const MAX_SITE = 1_000_000_000; // limite de GitHub Pages
const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'kiosque-'));

try {
  await build();
} finally {
  fs.rmSync(tmp, { recursive: true, force: true }); // contient la clé privée
}

async function build() {
  const startedAt = Date.now(); // un certificat envoyé après cet instant attendra la publication suivante
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(siteDir, out, { recursive: true });
  for (const dir of ['ipa', 'icones']) fs.mkdirSync(path.join(out, dir));

  const dataFile = path.join(dataDir, 'donnees.json');
  const data = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : { siteName: 'Kiosque', apps: [] };
  const secret = readSecret();
  let certificate = null;
  let files = null;
  if (secret) {
    files = writeCertificate(secret, tmp);
    const revoked = await isRevoked(files.p12);
    certificate = { ...secret.meta, revoked: revoked === true, checkedAt: revoked === null ? null : Date.now() };
    if (revoked) warn('Apple a révoqué ce certificat : les installations sont coupées.');
    else if (revoked === null) warn('Apple n’a pas répondu sur l’état du certificat.');
  }

  const apps = [];
  let total = 0;
  for (const app of data.apps) {
    console.log(`\n— ${app.customName || app.name}`);
    const entry = {
      id: app.id, rev: app.rev, name: app.customName || app.name, version: app.version, size: app.size,
      minOS: app.minOS, icon: null, manifest: null, error: null,
    };
    try {
      Object.assign(entry, await publish(app, certificate, files));
      total += entry.manifest ? entry.size : 0;
      if (total > MAX_SITE) {
        fs.rmSync(path.join(out, 'ipa', `${app.id}-${app.rev}.ipa`), { force: true });
        throw new Error('La limite de 1 Go de GitHub Pages est dépassée. Retirez une app ou réduisez l’IPA.');
      }
    } catch (err) {
      warn(`${entry.name} : ${err.message}`);
      Object.assign(entry, { manifest: null, error: err.message });
    }
    apps.push(entry);
  }

  fs.writeFileSync(path.join(out, 'site.json'), JSON.stringify({
    siteName: data.siteName,
    repo: process.env.GITHUB_REPOSITORY || null,
    publishedAt: startedAt,
    certificate,
    apps,
  }, null, 1));
}

async function publish(app, certificate, files) {
  const work = fs.mkdtempSync(path.join(tmp, 'app-'));
  const original = path.join(work, 'original.ipa');
  for (const part of app.parts) fs.appendFileSync(original, fs.readFileSync(path.join(dataDir, 'ipa', app.id, part)));
  if (fs.statSync(original).size !== app.size) throw new Error('L’IPA enregistrée est incomplète. Renvoyez-la depuis le panel.');
  const info = await readIpa(await fs.openAsBlob(original));

  const usable = certificate && !isDead(certificate);
  const bundleId = app.customBundleId || info.bundleId;
  const output = path.join(work, 'signed.ipa');
  const meta = path.join(work, 'meta');
  const args = ['-t', work, '-z', '6', '-x', meta, '-o', output];
  if (app.customBundleId) args.push('-b', app.customBundleId);
  if (app.customName) args.push('-n', app.customName);
  if (app.removeExtensions) args.push('-E');
  if (usable) {
    args.push('-k', files.p12, '-p', '', '-m', files.profile);
    // Avec un profil générique (« * »), l’app doit porter son identifiant complet, comme le fait
    // Xcode. Les extensions ont chacune le leur : dans ce cas on laisse zsign reprendre le profil.
    const extensions = info.hasExtensions && !app.removeExtensions;
    if (certificate.appId.endsWith('*') && matchesAppId(certificate.appId, bundleId) && !extensions) {
      const file = path.join(work, 'entitlements.plist');
      fs.writeFileSync(file, concreteEntitlements(files.profile, bundleId));
      args.push('-e', file);
    }
  } else {
    args.push('-a'); // sans certificat valable, zsign ne sert qu’à extraire l’icône
  }

  const result = await zsign([...args, original]);
  if (!result.ok || !fs.existsSync(output)) {
    const reason = result.output.split('\n').map((l) => l.replace(/^>>>\s*/, '').trim())
      .filter((l) => /can't|fail|invalid|error|unknown/i.test(l) && !/^Signed Failed/i.test(l)).pop();
    throw new Error(`La signature a échoué${reason ? ` : ${reason}` : '.'}`);
  }

  const signed = JSON.parse(fs.readFileSync(path.join(meta, 'metadata.json'), 'utf8'));
  const name = `${app.id}-${app.rev}`;
  const entry = { name: signed.AppName, version: signed.AppVersion, size: fs.statSync(output).size };
  if (signed.IconName) {
    entry.icon = `icones/${name}.png`;
    move(path.join(meta, signed.IconName), path.join(out, entry.icon));
  }
  if (usable) {
    move(output, path.join(out, 'ipa', `${name}.ipa`));
    entry.manifest = `${baseUrl}/ipa/${name}.plist`;
    const image = `${baseUrl}/${entry.icon || 'icon-default.png'}`;
    fs.writeFileSync(path.join(out, 'ipa', `${name}.plist`), stringifyPlist({
      items: [{
        assets: [
          { kind: 'software-package', url: `${baseUrl}/ipa/${name}.ipa` },
          { kind: 'display-image', 'needs-shine': false, url: image },
          { kind: 'full-size-image', 'needs-shine': false, url: image },
        ],
        metadata: { 'bundle-identifier': signed.AppBundleIdentifier, 'bundle-version': signed.AppVersion, kind: 'software', title: signed.AppName },
      }],
    }));
    console.log('Signée.');
  }
  fs.rmSync(work, { recursive: true, force: true });
  return entry;
}

function concreteEntitlements(profileFile, bundleId) {
  const ent = openProfile(new Uint8Array(fs.readFileSync(profileFile))).Entitlements;
  const prefix = ent['application-identifier'].split('.')[0];
  const full = `${prefix}.${bundleId}`;
  ent['application-identifier'] = full;
  if (ent['keychain-access-groups']) {
    ent['keychain-access-groups'] = [...new Set(ent['keychain-access-groups'].map((g) => (g === `${prefix}.*` ? full : g)))];
  }
  return stringifyPlist(ent);
}

function move(from, to) {
  fs.copyFileSync(from, to); // les deux dossiers peuvent être sur des disques différents
  fs.rmSync(from);
}

function warn(message) {
  console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'Attention : '}${message}`);
}
