// Lecture et écriture des fichiers plist d’Apple, dans le navigateur comme dans Node.

export const fromBase64 = (text) => Uint8Array.from(atob(text.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
export function toBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(out);
}

export function parsePlist(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 8));
  return head === 'bplist00' ? parseBinary(bytes) : parseXml(new TextDecoder().decode(bytes));
}

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const unescape = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (hex || dec) return String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10));
  return ENTITIES[name] ?? all;
});

function parseXml(xml) {
  const tokens = xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>([^<]*)/g);
  let result;
  const stack = [];
  const put = (value) => {
    const top = stack.at(-1);
    if (!top) result ??= value;
    else if (Array.isArray(top.value)) top.value.push(value);
    else top.value[top.key] = value;
  };
  for (const [, closing, tag, empty, text] of tokens) {
    if (closing) {
      if (tag === 'dict' || tag === 'array') stack.pop();
      continue;
    }
    if (tag === 'dict' || tag === 'array') {
      const value = tag === 'dict' ? {} : [];
      put(value);
      if (!empty) stack.push({ value, key: null });
    } else if (tag === 'key') stack.at(-1).key = unescape(text);
    else if (tag === 'string') put(empty ? '' : unescape(text));
    else if (tag === 'true' || tag === 'false') put(tag === 'true');
    else if (tag === 'integer' || tag === 'real') put(Number(text));
    else if (tag === 'date') put(new Date(text.trim()));
    else if (tag === 'data') put(empty ? new Uint8Array() : fromBase64(text));
  }
  if (result === undefined) throw new Error('plist illisible');
  return result;
}

function parseBinary(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (at, size) => {
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[at + i];
    return n;
  };
  const trailer = bytes.length - 32;
  const offsetSize = bytes[trailer + 6];
  const refSize = bytes[trailer + 7];
  const table = uint(trailer + 24, 8);

  const read = (ref, depth = 0) => {
    if (depth > 64) throw new Error('plist trop profond');
    let at = uint(table + ref * offsetSize, offsetSize);
    const type = bytes[at] >> 4;
    let n = bytes[at] & 15;
    at += 1;
    if (type === 0) return n === 9 ? true : n === 8 ? false : null;
    if (type === 1) return uint(at, 2 ** n);
    if (type === 2) return n === 2 ? view.getFloat32(at) : view.getFloat64(at);
    if (type === 3) return new Date(978307200000 + view.getFloat64(at) * 1000);
    if (type === 8) return uint(at, n + 1);
    if (n === 15) {
      const size = 2 ** (bytes[at] & 15);
      n = uint(at + 1, size);
      at += 1 + size;
    }
    if (type === 4) return bytes.slice(at, at + n);
    if (type === 5) return new TextDecoder('latin1').decode(bytes.subarray(at, at + n));
    if (type === 6) return new TextDecoder('utf-16be').decode(bytes.subarray(at, at + n * 2));
    const refs = (from) => Array.from({ length: n }, (_, i) => uint(from + i * refSize, refSize));
    if (type === 10 || type === 12) return refs(at).map((r) => read(r, depth + 1));
    if (type === 13) {
      const keys = refs(at);
      const values = refs(at + n * refSize);
      return Object.fromEntries(keys.map((k, i) => [read(k, depth + 1), read(values[i], depth + 1)]));
    }
    throw new Error('plist illisible');
  };
  return read(uint(trailer + 16, 8));
}

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function write(value) {
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  if (typeof value === 'string') return `<string>${escape(value)}</string>`;
  if (value instanceof Date) return `<date>${value.toISOString().replace(/\.\d+/, '')}</date>`;
  if (value instanceof Uint8Array) return `<data>${toBase64(value)}</data>`;
  if (Array.isArray(value)) return `<array>${value.map(write).join('')}</array>`;
  return `<dict>${Object.entries(value).map(([k, v]) => `<key>${escape(k)}</key>${write(v)}`).join('\n')}</dict>`;
}

export const stringifyPlist = (value) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${write(value)}</plist>
`;
