// Lit le nom, la version et l’identifiant d’une IPA sans la charger entièrement en mémoire.
import { parsePlist } from './plist.js';

const invalid = () => new Error('Ce fichier n’est pas une IPA valide.');

/** @param {Blob} file un File dans le navigateur, un Blob dans Node */
export async function readIpa(file) {
  const bytes = async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  const num = (b, at, size) => {
    let n = 0;
    for (let i = size - 1; i >= 0; i--) n = n * 256 + b[at + i];
    return n;
  };
  const signature = (b, at, last) => b[at] === 0x50 && b[at + 1] === 0x4b && b[at + 2] === last[0] && b[at + 3] === last[1];

  // 1. Fin du zip : où se trouve la table des fichiers ?
  const tailStart = Math.max(0, file.size - 66000);
  const tail = await bytes(tailStart, file.size);
  let end = tail.length - 22;
  while (end >= 0 && !signature(tail, end, [5, 6])) end--;
  if (end < 0) throw invalid();
  let size = num(tail, end + 12, 4);
  let start = num(tail, end + 16, 4);
  if (start === 0xffffffff || size === 0xffffffff || num(tail, end + 10, 2) === 0xffff) {
    const locator = end - 20; // zip64
    if (locator < 0 || !signature(tail, locator, [6, 7])) throw invalid();
    const at = num(tail, locator + 8, 8);
    const record = await bytes(at, at + 56);
    if (!signature(record, 0, [6, 6])) throw invalid();
    size = num(record, 40, 8);
    start = num(record, 48, 8);
  }

  // 2. Table des fichiers
  const table = await bytes(start, start + size);
  const text = new TextDecoder();
  let info = null;
  let hasExtensions = false;
  for (let at = 0; at + 46 <= table.length && signature(table, at, [1, 2]);) {
    const nameLength = num(table, at + 28, 2);
    const name = text.decode(table.subarray(at + 46, at + 46 + nameLength));
    if (/^Payload\/[^/]+\.app\/Info\.plist$/.test(name)) {
      info = { method: num(table, at + 10, 2), size: num(table, at + 20, 4), offset: num(table, at + 42, 4) };
    }
    if (/^Payload\/[^/]+\.app\/(PlugIns|Extensions)\/[^/]+\.appex\//.test(name)) hasExtensions = true;
    at += 46 + nameLength + num(table, at + 30, 2) + num(table, at + 32, 2);
  }
  if (!info || info.offset === 0xffffffff) throw invalid();

  // 3. Info.plist
  const local = await bytes(info.offset, info.offset + 30);
  const dataAt = info.offset + 30 + num(local, 26, 2) + num(local, 28, 2);
  let data = await bytes(dataAt, dataAt + info.size);
  let plist;
  try {
    if (info.method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    plist = parsePlist(data);
  } catch {
    throw invalid();
  }
  if (!plist.CFBundleIdentifier || !plist.CFBundleExecutable) throw invalid();
  return {
    name: String(plist.CFBundleDisplayName || plist.CFBundleName || plist.CFBundleExecutable),
    version: String(plist.CFBundleShortVersionString || plist.CFBundleVersion || '1.0'),
    bundleId: String(plist.CFBundleIdentifier),
    minOS: plist.MinimumOSVersion ? String(plist.MinimumOSVersion) : null,
    hasExtensions,
  };
}
