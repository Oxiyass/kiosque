// Fabrique un faux couple .p12 + .mobileprovision (autorité de test, pas Apple) avec openssl.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import plist from 'simple-plist';

export function fakeCert(dir, name, {
  password = 'secret', team = 'TEAM123456', appId = '*', kind = 'adhoc', days = 300, profileDays = 300, legacy = false, ocspUrl = null,
} = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (ext) => path.join(dir, `${name}${ext}`);
  const ssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'pipe'] });

  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('.ca.key'), '-out', f('.ca.pem'),
    '-days', '3650', '-subj', `/CN=Test WWDR ${name}/O=Test Inc.`);
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-utf8', '-keyout', f('.key'), '-out', f('.csr'),
    '-subj', `/UID=${team}/CN=iPhone Distribution: Société ${name} (${team})/OU=${team}/O=Société ${name}/C=FR`);
  fs.writeFileSync(f('.ext'), ocspUrl ? `authorityInfoAccess=OCSP;URI:${ocspUrl}\n` : 'basicConstraints=CA:FALSE\n');
  ssl('x509', '-req', '-extfile', f('.ext'), '-in', f('.csr'), '-CA', f('.ca.pem'), '-CAkey', f('.ca.key'), '-CAcreateserial', '-days', String(days), '-out', f('.pem'));
  ssl('x509', '-in', f('.pem'), '-outform', 'DER', '-out', f('.cer'));
  ssl('pkcs12', '-export', ...(legacy ? ['-legacy'] : []), '-inkey', f('.key'), '-in', f('.pem'), '-certfile', f('.ca.pem'),
    '-passout', `pass:${password}`, '-out', f('.p12'));

  const profile = {
    AppIDName: 'Test', Name: `Profil ${name}`, TeamName: `Société ${name}`, TeamIdentifier: [team], UUID: name,
    CreationDate: new Date(), ExpirationDate: new Date(Date.now() + profileDays * 86_400_000),
    DeveloperCertificates: [fs.readFileSync(f('.cer'))],
    Entitlements: {
      'application-identifier': `${team}.${appId}`, 'com.apple.developer.team-identifier': team,
      'get-task-allow': kind === 'development', 'keychain-access-groups': [`${team}.*`],
    },
    ...(kind === 'enterprise' ? { ProvisionsAllDevices: true } : {}),
    ...(['adhoc', 'development'].includes(kind) ? { ProvisionedDevices: ['00008110-000A1B2C3D4E5F60', '00008120-00112233445566AA'] } : {}),
  };
  fs.writeFileSync(f('.plist'), plist.stringify(profile));
  ssl('smime', '-sign', '-nodetach', '-binary', '-outform', 'DER', '-in', f('.plist'), '-signer', f('.pem'), '-inkey', f('.key'), '-out', f('.mobileprovision'));

  return { p12: f('.p12'), profile: f('.mobileprovision'), password };
}
