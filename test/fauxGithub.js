// Imite l’API GitHub utilisée par le panel, GitHub Actions et GitHub Pages.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sodium from 'libsodium-wrappers';

const run = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', woff2: 'font/woff2' };

export class FauxGithub {
  constructor(dir) {
    this.dir = dir;
    this.repo = 'tonpseudo/kiosque';
    this.pages = 'https://tonpseudo.github.io/kiosque';
    this.dist = path.join(dir, 'en-ligne');
    this.blobs = new Map();
    this.trees = new Map();
    this.commits = new Map();
    this.refs = new Map();
    this.secret = null;
    this.runs = [];
    this.state = 'active';
    this.failNext = false;
    this.jobs = Promise.resolve();
  }

  async start() {
    await sodium.ready;
    this.keys = sodium.crypto_box_keypair();
    await this.build(1);
  }

  /** Ce que font les étapes de publier.yml. */
  async build(id) {
    const data = path.join(this.dir, `donnees-${id}`);
    fs.mkdirSync(data);
    const head = this.refs.get('donnees');
    if (head) {
      for (const [file, sha] of this.trees.get(this.commits.get(head).tree)) {
        fs.mkdirSync(path.dirname(path.join(data, file)), { recursive: true });
        fs.writeFileSync(path.join(data, file), this.blobs.get(sha));
      }
    }
    const out = path.join(this.dir, `publication-${id}`);
    const env = { ...process.env, CERTIFICAT: this.secret?.value || '', BASE_URL: this.pages, GITHUB_REPOSITORY: this.repo };
    this.log = (await run(process.execPath, [path.join(root, 'scripts/construire.js'), data, out], { env })).stdout;
    fs.rmSync(this.dist, { recursive: true, force: true });
    fs.renameSync(out, this.dist);
  }

  dispatch() {
    const entry = { id: this.runs.length + 100, status: 'in_progress', conclusion: null, html_url: 'https://github.com/x' };
    this.runs.unshift(entry);
    const fail = this.failNext;
    this.failNext = false;
    this.jobs = this.jobs.then(async () => {
      if (!fail) await this.build(entry.id);
      Object.assign(entry, { status: 'completed', conclusion: fail ? 'failure' : 'success' });
    });
  }

  store(content) {
    const sha = crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
    this.blobs.set(sha, content);
    return sha;
  }

  api(method, url, token, body) {
    const ok = (json, status = 200) => ({ status, json });
    const no = (status, message) => ({ status, json: { message } });
    if (!token.startsWith('github_pat_')) return no(401, 'Bad credentials');
    const denied = () => no(403, 'Resource not accessible by personal access token');
    const route = `${method} ${url.replace(`/repos/${this.repo}`, '').replace(/\?.*/, '')}`;
    if (!url.startsWith(`/repos/${this.repo}`)) return no(404, 'Not Found');
    const canSecrets = !token.includes('sans_secrets');
    let m;

    if (route === 'GET ') return ok({ default_branch: 'main', permissions: { push: true } });
    if (route === 'GET /git/ref/heads/donnees') return this.refs.has('donnees') ? ok({ object: { sha: this.refs.get('donnees') } }) : no(404, 'Not Found');
    if ((m = /^GET \/git\/commits\/(\w+)$/.exec(route))) return ok({ tree: { sha: this.commits.get(m[1]).tree } });
    if ((m = /^GET \/git\/trees\/(\w+)$/.exec(route))) return ok({ tree: [...this.trees.get(m[1])].filter(([p]) => !p.includes('/')).map(([p, sha]) => ({ path: p, sha })) });
    if ((m = /^GET \/git\/blobs\/(\w+)$/.exec(route))) return ok({ content: this.blobs.get(m[1]).toString('base64').replace(/(.{60})/g, '$1\n') });
    if (route === 'POST /git/blobs') return ok({ sha: this.store(Buffer.from(body.content, body.encoding)) }, 201);
    if (route === 'POST /git/trees') {
      const tree = new Map(body.base_tree ? this.trees.get(body.base_tree) : []);
      for (const e of body.tree) {
        if ('content' in e) tree.set(e.path, this.store(Buffer.from(e.content)));
        else if (e.sha === null) { if (!tree.delete(e.path)) return no(422, 'GitRPC::BadObjectState'); }
        else if (!this.blobs.has(e.sha)) return no(422, 'tree.sha is not a valid blob');
        else tree.set(e.path, e.sha);
      }
      const sha = crypto.createHash('sha1').update(JSON.stringify([...tree])).digest('hex');
      this.trees.set(sha, tree);
      return ok({ sha }, 201);
    }
    if (route === 'POST /git/commits') {
      const sha = crypto.randomBytes(20).toString('hex');
      this.commits.set(sha, body);
      return ok({ sha }, 201);
    }
    if (route === 'POST /git/refs') {
      if (this.refs.has('donnees')) return no(422, 'Reference already exists');
      this.refs.set('donnees', body.sha);
      return ok({}, 201);
    }
    if (route === 'PATCH /git/refs/heads/donnees') {
      if (!body.force) return no(422, 'Update is not a fast forward');
      this.refs.set('donnees', body.sha);
      return ok({});
    }
    if (route.includes('/actions/secrets')) {
      if (!canSecrets) return denied();
      if (route === 'GET /actions/secrets') return ok({ secrets: [] });
      if (route === 'GET /actions/secrets/public-key') return ok({ key_id: '1', key: sodium.to_base64(this.keys.publicKey, sodium.base64_variants.ORIGINAL) });
      if (route === 'GET /actions/secrets/CERTIFICAT') return this.secret ? ok({ updated_at: this.secret.at }) : no(404, 'Not Found');
      if (route === 'PUT /actions/secrets/CERTIFICAT') {
        const sealed = sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL);
        const value = sodium.to_string(sodium.crypto_box_seal_open(sealed, this.keys.publicKey, this.keys.privateKey));
        this.secret = { value, at: new Date().toISOString() };
        return { status: 201, json: {} };
      }
    }
    if (route === 'GET /actions/workflows/publier.yml') return ok({ state: this.state });
    if (route === 'PUT /actions/workflows/publier.yml/enable') { this.state = 'active'; return { status: 204 }; }
    if (route === 'GET /actions/workflows/publier.yml/runs') return ok({ workflow_runs: this.runs.slice(0, 1) });
    if (route === 'POST /actions/workflows/publier.yml/dispatches') {
      if (body.ref !== 'main') return no(422, 'No ref found');
      this.dispatch();
      return { status: 204 };
    }
    throw new Error(`Appel inattendu : ${route}`);
  }

  file(url) {
    const { pathname } = new URL(url);
    const file = path.join(this.dist, pathname.replace('/kiosque', '').replace(/\/$/, '/index.html'));
    if (!file.startsWith(this.dist) || !fs.existsSync(file)) return { status: 404, body: 'Not Found' };
    return { status: 200, contentType: TYPES[file.split('.').pop()] || 'application/octet-stream', body: fs.readFileSync(file) };
  }

  /** Branche un navigateur Playwright sur ce faux GitHub. */
  async plug(context) {
    await context.route('https://api.github.com/**', (r) => {
      const req = r.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Content-Type', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const { status, json } = this.api(req.method(), req.url().replace('https://api.github.com', ''), (req.headers().authorization || '').replace('Bearer ', ''), req.postDataJSON());
      return r.fulfill({ status, headers: cors, ...(json ? { json } : {}) });
    });
    await context.route(`${this.pages}/**`, (r) => r.fulfill(this.file(r.request().url())));
  }
}
