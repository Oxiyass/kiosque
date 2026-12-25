// Regroupe les bibliothèques du navigateur dans site/vendor : npm install && npm run vendor
// Le site publié n’a ainsi aucune dépendance à installer ni à charger depuis un autre serveur.
import { build } from 'esbuild';

const entries = {
  forge: "import forge from 'node-forge'; export default forge;",
  qrcode: "export { default } from 'qrcode-generator';",
  // Chiffrement attendu par GitHub pour les secrets : crypto_box_seal de libsodium.
  sealedbox: `
    import nacl from 'tweetnacl';
    import { blake2b } from 'blakejs';
    export function seal(message, publicKey) {
      const pair = nacl.box.keyPair();
      const seed = new Uint8Array(64);
      seed.set(pair.publicKey); seed.set(publicKey, 32);
      const box = nacl.box(message, blake2b(seed, null, 24), publicKey, pair.secretKey);
      const out = new Uint8Array(32 + box.length);
      out.set(pair.publicKey); out.set(box, 32);
      return out;
    }`,
};

for (const [name, contents] of Object.entries(entries)) {
  await build({
    stdin: { contents, resolveDir: process.cwd() },
    outfile: `site/vendor/${name}.js`,
    bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'safari16',
    // Version navigateur partout, y compris quand les tests chargent ces fichiers dans Node.
    define: { 'process.versions.node': 'undefined', self: 'globalThis' },
    legalComments: 'eof', logLevel: 'warning',
  });
}
