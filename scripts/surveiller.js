// Contrôle quotidien : ne republie le site que si Apple vient de révoquer le certificat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRevoked, readSecret, writeCertificate } from './zsign.js';

const secret = readSecret();
let publish = false;
if (secret) {
  const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'kiosque-'));
  try {
    const revoked = await isRevoked(writeCertificate(secret, tmp).p12);
    const online = await fetch(`${process.env.BASE_URL.replace(/\/+$/, '')}/site.json?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    publish = revoked === true && online?.certificate?.revoked !== true;
    console.log({ true: 'Certificat révoqué par Apple.', false: 'Certificat toujours valide.', null: 'Apple n’a pas répondu.' }[revoked]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
fs.appendFileSync(process.env.GITHUB_OUTPUT || '/dev/stdout', `publier=${publish ? 'oui' : 'non'}\n`);
