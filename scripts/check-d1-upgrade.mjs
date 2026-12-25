import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isSecretEnvPath } from './tailnet-secret-paths.mjs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:net';

const root = process.cwd();
const ownerId = 'upgrade-owner';
const postId = 'upgrade-post';
const bookmarkText = 'bookmark kept across the plugin upgrade';
const sessionId = 'upgrade-session';
const firstOwner = { ownerId, sessionId, postId, bookmarkText };
const secondOwner = {
  ownerId: 'upgrade-owner-2',
  sessionId: 'upgrade-session-2',
  postId: 'upgrade-post-2',
  bookmarkText: 'bookmark belonging to the second owner',
};
const tokenKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const fixtureEnv = `STIMGRAPH_TOKEN_KEY=${tokenKey}
X_CLIENT_ID=inert-upgrade-client
X_CLIENT_SECRET=inert-upgrade-client-secret
X_REDIRECT_URI=http://127.0.0.1:3001/api/auth/x/callback
`;

async function freePort() {
  return await new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const previousRevision = 'dd672389c55cf430886b8d2d1ee31030412dea3a';

function git(args, cwd = root) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('git ' + args.join(' ') + ' failed\n' + (result.stderr || ''));
  return result.stdout;
}

function hasPreviousRevision() {
  return spawnSync('git', ['cat-file', '-e', previousRevision + '^{commit}'], { cwd: root }).status === 0;
}

function copyTrackedSource(destination, revision) {
  mkdirSync(destination, { recursive: true });
  const listed = revision
    ? git(['ls-tree', '-r', '--name-only', revision]).split('\n')
    : git(['ls-files']).split('\n');
  for (const name of listed) {
    if (!name || isSecretEnvPath(name) || name.split('/').includes('.tailnet')) continue;
    const target = join(destination, name);
    mkdirSync(resolve(target, '..'), { recursive: true });
    if (revision) writeFileFromGit(revision, name, target);
    else cpSync(join(root, name), target);
  }
}

function writeFileFromGit(revision, name, target) {
  const result = spawnSync('git', ['show', revision + ':' + name], { cwd: root });
  if (result.status !== 0) throw new Error('git show failed for ' + name);
  writeFileSync(target, result.stdout);
}

function findD1(directory) {
  const folder = join(directory, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  assert.ok(existsSync(folder), 'previous plugin should persist D1 under .wrangler/state/v3');
  const file = readdirSync(folder).find((name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite');
  assert.ok(file, 'previous plugin should create a D1 database file');
  return join(folder, file);
}

async function startDev(directory, port) {
  const vinext = resolve(directory, 'node_modules/.bin/vinext');
  assert.ok(existsSync(vinext), 'Vinext executable is missing at ' + vinext);
  const child = spawn(vinext, ['dev', '--port', String(port), '--strictPort'], {
    cwd: directory,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      TMPDIR: directory,
      CI: 'true',
      WRANGLER_SEND_METRICS: 'false',
    },
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  const origin = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(5000) });
      if (response.status === 200) return { child, origin, log: () => log };
    } catch {}
    await new Promise((done) => setTimeout(done, 500));
  }
  child.kill('SIGTERM');
  throw new Error('dev server did not become ready\n' + log);
}

async function stopDev(server) {
  if (!server || server.child.exitCode !== null) return;
  server.child.kill('SIGTERM');
  await new Promise((done) => server.child.once('exit', done));
}

async function assertOwnerBookmark(server, fixture, owner, otherOwner) {
  const response = await fetch(server.origin + '/api/agent/bookmarks', {
    headers: { Cookie: `stim_x_session=${owner.sessionId}` },
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, fixture + ' app should authorize the seeded owner\n' + server.log());
  const { bookmarks } = await response.json();
  assert.ok(Array.isArray(bookmarks) && bookmarks.some((entry) => entry.id === owner.postId && entry.text === owner.bookmarkText),
    fixture + ' app should return the seeded bookmark to its owner');
  if (otherOwner) {
    assert.ok(!bookmarks.some((entry) => entry.id === otherOwner.postId || entry.text === otherOwner.bookmarkText),
      fixture + ' app should exclude the other owner\'s bookmark');
  }
}

const work = mkdtempSync(join(tmpdir(), 'stimgraph-d1-upgrade-'));
const previous = join(work, 'previous');
const upgraded = join(work, 'upgraded');
let previousServer;
let upgradedServer;
try {
  if (!hasPreviousRevision()) {
    spawnSync('git', ['fetch', '--depth=1', 'origin', previousRevision], { cwd: root });
    if (!hasPreviousRevision()) {
      const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
      spawnSync('git', ['fetch', ...(shallow ? ['--unshallow'] : []), 'origin'], { cwd: root });
    }
    assert.ok(hasPreviousRevision(), 'Could not fetch the pinned pre-upgrade commit ' + previousRevision + ' from origin. Ensure origin contains that commit and is reachable.');
  }
  copyTrackedSource(previous, previousRevision);
  writeFileSync(join(previous, '.env.local'), fixtureEnv, { flag: 'wx' });
  const previousManifest = JSON.parse(readFileSync(join(previous, 'package.json'), 'utf8'));
  assert.equal(previousManifest.devDependencies['@cloudflare/vite-plugin'], '1.66.0', 'pre-upgrade revision should pin the previous Cloudflare plugin');
  const install = spawn('corepack', ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: previous,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true' },
  });
  let installLog = '';
  install.stdout.on('data', (chunk) => { installLog += chunk; });
  install.stderr.on('data', (chunk) => { installLog += chunk; });
  const installCode = await new Promise((done) => install.once('exit', done));
  assert.equal(installCode, 0, 'installing the previous Cloudflare plugin failed\n' + installLog);
  const previousVersion = JSON.parse(readFileSync(join(previous, 'node_modules/@cloudflare/vite-plugin/package.json'), 'utf8')).version;
  assert.equal(previousVersion, '1.66.0', 'seed project should run the previous Cloudflare plugin');

  previousServer = await startDev(previous, await freePort());
  await stopDev(previousServer);
  previousServer = undefined;
  const now = Date.now();
  const expiresAt = now + 86400_000;
  const { subtle } = globalThis.crypto;
  const key = await subtle.importKey('raw', Buffer.from(tokenKey, 'base64'), 'AES-GCM', false, ['encrypt']);
  const seeded = new DatabaseSync(findD1(previous));
  const insertSession = seeded.prepare('INSERT OR REPLACE INTO x_sessions VALUES (?, ?, ?, ?, ?, ?)');
  const insertBookmark = seeded.prepare('INSERT OR REPLACE INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const owner of [firstOwner, secondOwner]) {
    const sessionData = {
      accessToken: 'inert-access-token-' + owner.ownerId,
      expiresAt,
      profile: { id: owner.ownerId, username: owner.ownerId.replaceAll('-', '_'), name: owner.ownerId },
    };
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: Buffer.from('v2.stimgraph:x-session', 'utf8') },
      key,
      Buffer.from(JSON.stringify(sessionData), 'utf8'),
    );
    const payload = `v2.${Buffer.from(iv).toString('base64url')}.${Buffer.from(ciphertext).toString('base64url')}`;
    insertSession.run(owner.sessionId, owner.ownerId, payload, expiresAt, now, now);
    insertBookmark.run(owner.ownerId, owner.postId, 'author-1', 'author_one', 'Author One', owner.bookmarkText, now);
  }
  seeded.close();

  previousServer = await startDev(previous, await freePort());
  await assertOwnerBookmark(previousServer, 'previous', firstOwner);
  await stopDev(previousServer);
  previousServer = undefined;

  copyTrackedSource(upgraded);
  symlinkSync(resolve(root, 'node_modules'), join(upgraded, 'node_modules'), 'dir');
  const build = spawnSync(resolve(upgraded, 'node_modules/.bin/vinext'), ['build'], {
    cwd: upgraded,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: upgraded, TMPDIR: upgraded, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  });
  assert.equal(build.status, 0, 'building the upgraded fixture failed\n' + build.stdout + build.stderr);
  const staticOutput = join(upgraded, '.cloudflare/output/v1/workers/default/assets/_next/static');
  const assetPath = readdirSync(staticOutput, { recursive: true }).find((name) => name.endsWith('.css'));
  assert.ok(assetPath, 'upgraded build should emit a CSS asset under /_next/static');
  const staticDev = join(upgraded, '_next/static');
  mkdirSync(resolve(staticDev, assetPath, '..'), { recursive: true });
  cpSync(join(staticOutput, assetPath), join(staticDev, assetPath));
  writeFileSync(join(upgraded, 'cloudflare.config.ts'), `export default {
    worker: {
      name: 'stimgraph-upgrade-fixture',
      entrypoint: './worker.ts',
      compatibilityDate: '2026-05-15',
      assets: { runWorkerFirst: true },
      env: { ASSETS: { type: 'assets' } },
    },
  };
`, { flag: 'wx' });
  writeFileSync(join(upgraded, '.env.local'), fixtureEnv + 'ASSETS=local\n', { flag: 'wx' });
  cpSync(join(previous, '.wrangler/state'), join(upgraded, '.wrangler/state'), { recursive: true });
  upgradedServer = await startDev(upgraded, await freePort());
  const health = await fetch(upgradedServer.origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  assert.equal(health.status, 200, 'upgraded app should serve health\n' + upgradedServer.log());
  const body = await health.json();
  assert.equal(body.connectedAccounts, 2, 'upgraded app should still see both sessions stored by the previous plugin');
  assert.equal(existsSync(join(upgraded, '.cloudflare/state')), false, 'upgraded app should not move local state to .cloudflare/state');
  const kept = new DatabaseSync(findD1(upgraded));
  const bookmark = kept.prepare('SELECT owner_id, text FROM bookmarks WHERE post_id = ?').get(postId);
  const session = kept.prepare('SELECT owner_id FROM x_sessions WHERE id = ?').get(sessionId);
  kept.close();
  assert.equal(bookmark?.owner_id, ownerId, 'bookmark owner should survive the plugin upgrade');
  assert.equal(bookmark?.text, bookmarkText, 'bookmark text should survive the plugin upgrade');
  assert.equal(session?.owner_id, ownerId, 'session owner should survive the plugin upgrade');

  const bookmarksUrl = upgradedServer.origin + '/api/agent/bookmarks';
  await assertOwnerBookmark(upgradedServer, 'upgraded', firstOwner, secondOwner);
  await assertOwnerBookmark(upgradedServer, 'upgraded', secondOwner, firstOwner);
  assert.equal(body.configured, true, 'upgraded app should read X OAuth configuration from .env.local');

  const anonymousResponse = await fetch(bookmarksUrl, { signal: AbortSignal.timeout(10000) });
  assert.equal(anonymousResponse.status, 401, 'upgraded app should deny bookmark reads without a session');
  const anonymousBody = await anonymousResponse.json();
  assert.ok(!anonymousBody.bookmarks?.some((entry) => entry.id === postId),
    'upgraded app should not return the seeded bookmark without a session');
  const assetResponse = await fetch(upgradedServer.origin + '/_next/static/' + assetPath, {
    headers: { 'Sec-Fetch-Dest': 'document' },
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(assetResponse.status, 200, 'upgraded dev server should serve the emitted asset\n' + upgradedServer.log());
  assert.match(assetResponse.headers.get('content-type') ?? '', /^text\/css\b/,
    'upgraded dev server should serve the emitted asset as CSS');
  console.log('D1 upgrade check passed. Both owners kept their own bookmarks and the upgraded dev server served the emitted CSS.');
} finally {
  await stopDev(previousServer);
  await stopDev(upgradedServer);
  rmSync(work, { recursive: true, force: true });
}
