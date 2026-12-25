// Tout ce que le panel demande à GitHub. Les données du site (réglages et IPA d’origine) vivent
// dans la branche « donnees », le certificat dans le secret chiffré « CERTIFICAT ».
import { seal } from './vendor/sealedbox.js';
import { fromBase64, toBase64 } from './plist.js';

const API = 'https://api.github.com';
const BRANCH = 'donnees';
const WORKFLOW = 'publier.yml';
const SECRET = 'CERTIFICAT';
const PART_SIZE = 10 * 1024 * 1024;
const EMPTY = { siteName: 'Kiosque', apps: [] };

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function explain(status, message = '', need = '') {
  if (status === 401) return 'GitHub refuse ce jeton. Il est peut-être expiré : créez-en un nouveau.';
  if (status === 403 && /rate limit/i.test(message)) return 'GitHub demande de ralentir. Réessayez dans quelques minutes.';
  if (status === 403 || (status === 404 && need)) return `Le jeton n’a pas la permission « ${need || 'nécessaire'} » en écriture sur ce dépôt.`;
  if (status === 404) return 'Dépôt introuvable avec ce jeton. Vérifiez que vous l’avez sélectionné en créant le jeton.';
  return `GitHub a répondu : ${message || status}`;
}

export function connect(repo, token) {
  const headers = { Authorization: `Bearer ${token}` };

  /** Appel à l’API. `need` : permission du jeton à citer en cas de refus. `missing` : valeur rendue sur 404. */
  async function call(method, path, { body, need, missing } = {}) {
    const res = await fetch(`${API}/repos/${repo}${path}`, {
      method,
      cache: 'no-store',
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body && JSON.stringify(body),
    }).catch(() => { throw new GitHubError('GitHub ne répond pas. Vérifiez votre connexion.', 0); });
    if (res.status === 404 && missing !== undefined) return missing;
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw new GitHubError(explain(res.status, data?.message, need), res.status);
    return data;
  }

  let tree = null; // arbre git de la dernière version lue de la branche « donnees »
  let defaultBranch = 'main';

  async function readData() {
    const ref = await call('GET', `/git/ref/heads/${BRANCH}`, { missing: null });
    if (!ref) {
      tree = null;
      return structuredClone(EMPTY);
    }
    const commit = await call('GET', `/git/commits/${ref.object.sha}`);
    tree = commit.tree.sha;
    const { tree: entries } = await call('GET', `/git/trees/${tree}`);
    const blob = await call('GET', `/git/blobs/${entries.find((e) => e.path === 'donnees.json').sha}`);
    return { ...EMPTY, ...JSON.parse(new TextDecoder().decode(fromBase64(blob.content))) };
  }

  /**
   * Enregistre les données en un seul commit sans historique : les anciennes IPA ne s’accumulent pas.
   * Une entrée de `files` sans `sha` est supprimée.
   */
  async function writeData(data, files = []) {
    const entries = [
      { path: 'donnees.json', mode: '100644', type: 'blob', content: JSON.stringify(data, null, 2) },
      ...files.map(({ path, sha = null }) => ({ path, mode: '100644', type: 'blob', sha })),
    ];
    const need = 'Contents';
    const created = await call('POST', '/git/trees', { body: { ...(tree ? { base_tree: tree } : {}), tree: entries }, need });
    const commit = await call('POST', '/git/commits', { body: { message: 'Mise à jour depuis le panel', tree: created.sha, parents: [] }, need });
    if (tree) await call('PATCH', `/git/refs/heads/${BRANCH}`, { body: { sha: commit.sha, force: true }, need });
    else await call('POST', '/git/refs', { body: { ref: `refs/heads/${BRANCH}`, sha: commit.sha }, need });
    tree = created.sha;
  }

  /** Envoie une IPA par morceaux. Renvoie leurs identifiants git, dans l’ordre. */
  async function uploadParts(file, onProgress) {
    const shas = [];
    for (let at = 0; at < file.size; at += PART_SIZE) {
      const part = file.slice(at, at + PART_SIZE);
      const content = toBase64(new Uint8Array(await part.arrayBuffer()));
      // XMLHttpRequest : lui seul donne la progression d’un envoi.
      const result = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API}/repos/${repo}/git/blobs`);
        for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.upload.onprogress = (e) => onProgress(Math.min(file.size, at + (e.loaded / e.total) * part.size));
        xhr.onerror = () => reject(new GitHubError('L’envoi a été interrompu. Réessayez.', 0));
        xhr.onload = () => {
          let data = null;
          try { data = JSON.parse(xhr.responseText); } catch { /* message générique ci-dessous */ }
          if (xhr.status === 201 && data?.sha) resolve(data);
          else reject(new GitHubError(explain(xhr.status, data?.message, 'Contents'), xhr.status));
        };
        xhr.send(JSON.stringify({ content, encoding: 'base64' }));
      });
      shas.push(result.sha);
    }
    return shas;
  }

  return {
    readData,
    writeData,
    uploadParts,

    /** Vérifie le jeton dès la connexion plutôt qu’à la première action. */
    async open() {
      const info = await call('GET', '');
      if (info.permissions && !info.permissions.push) throw new GitHubError('Ce jeton ne permet pas de modifier ce dépôt.', 403);
      defaultBranch = info.default_branch;
      await call('GET', '/actions/secrets', { need: 'Secrets' });
    },

    /** Date du dernier envoi du certificat, ou null. GitHub ne redonne jamais son contenu. */
    async certificateDate() {
      const secret = await call('GET', `/actions/secrets/${SECRET}`, { missing: null });
      return secret && Date.parse(secret.updated_at);
    },

    async storeCertificate(certificate) {
      const zipped = new Blob([JSON.stringify(certificate)]).stream().pipeThrough(new CompressionStream('gzip'));
      const value = toBase64(new Uint8Array(await new Response(zipped).arrayBuffer()));
      if (value.length > 48_000) {
        throw new GitHubError('Ce profil est trop gros pour GitHub (48 Ko). Recréez-le sur le site d’Apple avec un seul certificat coché.', 0);
      }
      const { key, key_id } = await call('GET', '/actions/secrets/public-key', { need: 'Secrets' });
      const encrypted_value = toBase64(seal(new TextEncoder().encode(value), fromBase64(key)));
      await call('PUT', `/actions/secrets/${SECRET}`, { body: { encrypted_value, key_id }, need: 'Secrets' });
    },

    /** GitHub met les tâches planifiées en pause après 60 jours sans activité : on les réveille. */
    async wakeUp() {
      const workflow = await call('GET', `/actions/workflows/${WORKFLOW}`, { missing: null });
      if (workflow && workflow.state !== 'active') await call('PUT', `/actions/workflows/${WORKFLOW}/enable`, { need: 'Actions' });
    },

    publish: () => call('POST', `/actions/workflows/${WORKFLOW}/dispatches`, { body: { ref: defaultBranch }, need: 'Actions' }),

    async lastRun() {
      const { workflow_runs: [run] } = await call('GET', `/actions/workflows/${WORKFLOW}/runs?per_page=1`, { missing: { workflow_runs: [] } });
      return run ? { id: run.id, done: run.status === 'completed', ok: run.conclusion === 'success', url: run.html_url } : null;
    },
  };
}
