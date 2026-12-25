// Contrôle le couple .p12 + .mobileprovision dans le navigateur, avant tout envoi.
import forge from './vendor/forge.js';
import { openProfile, profileKind } from './profile.js';
import { toBase64 } from './plist.js';

const binary = (bytes) => forge.util.binary.raw.encode(bytes);
const frDate = (ms) => new Date(ms).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

function openP12(bytes, password) {
  let asn1;
  try {
    asn1 = forge.asn1.fromDer(forge.util.createBuffer(binary(bytes)));
  } catch {
    throw new Error('Le fichier de certificat n’est pas un .p12 valide.');
  }
  let p12;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (err) {
    if (/password|mac|decrypt/i.test(err.message)) throw new Error('Mot de passe du .p12 incorrect.');
    throw new Error('Le .p12 est illisible. Réexportez-le avec sa clé privée.');
  }
  const { oids } = forge.pki;
  const bags = (type) => p12.getBags({ bagType: type })[type] || [];
  const key = [...bags(oids.pkcs8ShroudedKeyBag), ...bags(oids.keyBag)].map((b) => b.key).find(Boolean);
  const certs = bags(oids.certBag).map((b) => b.cert).filter(Boolean);
  if (!key) throw new Error('Ce .p12 ne contient pas de clé privée. Exportez le certificat avec sa clé.');
  const leaf = certs.find((c) => c.publicKey?.n?.equals(key.n));
  if (!leaf) throw new Error('Le certificat du .p12 ne correspond pas à sa clé privée.');
  return { key, leaf, chain: certs.filter((c) => c !== leaf) };
}

/** Renvoie ce qui sera chiffré dans le secret GitHub. Le mot de passe d’origine n’y figure pas. */
export function readCertificate({ p12, profile, password }) {
  const { key, leaf, chain } = openP12(p12, password);
  const prov = openProfile(profile);
  const kind = profileKind(prov);
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes();

  if (!(prov.DeveloperCertificates || []).some((c) => binary(c) === der)) {
    throw new Error('Ce profil n’a pas été créé pour ce certificat : le .p12 et le .mobileprovision doivent aller ensemble.');
  }
  if (kind === 'appstore') {
    throw new Error('Profil de type App Store : iOS refuse l’installation directe. Il faut un profil Ad Hoc, Développement ou Entreprise.');
  }
  const certExpires = leaf.validity.notAfter.getTime();
  const profileExpires = prov.ExpirationDate.getTime();
  if (certExpires < Date.now()) throw new Error(`Ce certificat a expiré le ${frDate(certExpires)}.`);
  if (profileExpires < Date.now()) throw new Error(`Ce profil a expiré le ${frDate(profileExpires)}.`);

  const clean = forge.pkcs12.toPkcs12Asn1(key, [leaf, ...chain], '', { algorithm: 'aes256', friendlyName: 'signing' });
  return {
    p12: btoa(forge.asn1.toDer(clean).getBytes()),
    profile: toBase64(profile),
    meta: {
      seed: forge.md.sha256.create().update(der + binary(profile)).digest().toHex().slice(0, 24),
      kind,
      teamId: prov.TeamIdentifier[0],
      appId: prov.Entitlements['application-identifier'].replace(/^[^.]+\./, ''),
      devices: prov.ProvisionedDevices?.length || 0,
      issuedAt: leaf.validity.notBefore.getTime(),
      expiresAt: Math.min(certExpires, profileExpires),
      expiresBecause: profileExpires < certExpires ? 'profile' : 'cert',
    },
  };
}
