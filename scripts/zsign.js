import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/** Le certificat déposé par le panel, ou null s’il n’y en a pas encore. */
export function readSecret(value = process.env.CERTIFICAT) {
  return value ? JSON.parse(gunzipSync(Buffer.from(value, 'base64')).toString('utf8')) : null;
}

export function writeCertificate(certificate, dir) {
  const files = { p12: path.join(dir, 'signing.p12'), profile: path.join(dir, 'profile.mobileprovision') };
  fs.writeFileSync(files.p12, Buffer.from(certificate.p12, 'base64'), { mode: 0o600 });
  fs.writeFileSync(files.profile, Buffer.from(certificate.profile, 'base64'), { mode: 0o600 });
  return files;
}

export function zsign(args, timeout = 10 * 60_000) {
  return new Promise((resolve, reject) => {
    execFile(process.env.ZSIGN_PATH || 'zsign', args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err?.code === 'ENOENT') reject(new Error('zsign est introuvable.'));
      else resolve({ ok: !err, output: `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, '') });
    });
  });
}

/** Demande à Apple (OCSP) si le certificat est révoqué : true, false, ou null sans réponse claire. */
export async function isRevoked(p12) {
  const { output } = await zsign(['-C', '-p', '', p12], 30_000);
  const answer = /OCSP:\s*(\w+)/.exec(output)?.[1]?.toLowerCase();
  if (answer === 'revoked') return true;
  return answer === 'valid' ? false : null;
}
