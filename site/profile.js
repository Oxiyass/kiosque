// Règles communes au panel et à la signature.
import { parsePlist } from './plist.js';

const DAY = 86_400_000;

/** Lit un .mobileprovision : un plist enveloppé dans une signature. */
export function openProfile(bytes) {
  const raw = new TextDecoder('latin1').decode(bytes);
  const start = raw.indexOf('<?xml');
  const end = raw.indexOf('</plist>');
  let data = null;
  if (start >= 0 && end > start) {
    try { data = parsePlist(bytes.subarray(start, end + 8)); } catch { /* message ci-dessous */ }
  }
  if (!data?.Entitlements?.['application-identifier'] || !data.TeamIdentifier?.[0]) {
    throw new Error('Le profil n’est pas un .mobileprovision iOS valide.');
  }
  return data;
}

export function profileKind(profile) {
  if (profile.ProvisionsAllDevices) return 'enterprise';
  if (profile.Entitlements['get-task-allow']) return 'development';
  if (profile.ProvisionedDevices?.length) return 'adhoc';
  return 'appstore';
}

/** revoked | expired | expiring | ok */
export function certState(cert, now = Date.now()) {
  if (cert.revoked) return 'revoked';
  if (cert.expiresAt <= now) return 'expired';
  return cert.expiresAt - now < 30 * DAY ? 'expiring' : 'ok';
}

export const isDead = (cert) => ['revoked', 'expired'].includes(certState(cert));

/** « com.exemple.app », « com.exemple.* » ou « * » */
export function matchesAppId(pattern, bundleId) {
  return pattern.endsWith('*') ? bundleId.startsWith(pattern.slice(0, -1)) : pattern === bundleId;
}
