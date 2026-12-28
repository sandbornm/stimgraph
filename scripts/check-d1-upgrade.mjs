import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isSecretEnvPath } from './tailnet-secret-paths.mjs';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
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
const fixtureRedirectUri = 'http://127.0.0.1:3001/api/auth/x/callback';
const fixtureEnv = `STIMGRAPH_TOKEN_KEY=${tokenKey}
X_CLIENT_ID=inert-upgrade-client
X_CLIENT_SECRET=inert-upgrade-client-secret
X_REDIRECT_URI=${fixtureRedirectUri}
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
    ? git(['ls-tree', '-r', '--name-only', '-z', revision]).split('\0')
    : git(['ls-files', '-z']).split('\0');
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

async function startDev(directory, port, overrides = {}) {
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
      ...overrides,
    },
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  const origin = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (hasExited(child)) break;
    try {
      const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(5000) });
      if (response.status === 200) return { child, origin, log: () => log };
    } catch {}
    await new Promise((done) => setTimeout(done, 500));
  }
  child.kill('SIGTERM');
  throw new Error('dev server did not become ready\n' + log);
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function stopChild(child) {
  if (hasExited(child)) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 10000);
  await exited;
  clearTimeout(force);
}

async function stopDev(server) {
  if (server) await stopChild(server.child);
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

async function assertDevPageAssets(server) {
  const page = await fetch(server.origin + '/', {
    headers: { Cookie: `stim_x_session=${firstOwner.sessionId}`, Accept: 'text/html' },
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(page.status, 200, 'upgraded dev server should serve the signed-in page\n' + server.log());
  const html = await page.text();
  const stylesheets = new Set();
  const scripts = new Set();
  for (const [element, tagName] of html.matchAll(/<(link|script)\b[^>]*>/gi)) {
    const attributes = Object.fromEntries(
      Array.from(element.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g),
        ([, name, doubleQuoted, singleQuoted, unquoted]) => [
          name.toLowerCase(), (doubleQuoted ?? singleQuoted ?? unquoted).replaceAll('&amp;', '&'),
        ]),
    );
    if (attributes.rel === 'stylesheet' && attributes.href) stylesheets.add(attributes.href);
    const isScript = tagName.toLowerCase() === 'script';
    if (!isScript && attributes.rel !== 'modulepreload' &&
        !(attributes.rel === 'preload' && attributes.as === 'script')) continue;
    const reference = isScript ? attributes.src : attributes.href;
    if (!reference) continue;
    const url = new URL(reference, server.origin);
    if (url.origin === server.origin) scripts.add(url.href);
  }
  const rscBootstrapPath = '/@id/__x00__virtual:vite-rsc/entry-browser';
  if ([...scripts].some((reference) => new URL(reference).pathname === rscBootstrapPath)) {
    const embeddedRsc = Array.from(html.matchAll(/\.rsc\.push\(("(?:[^"\\]|\\.)*")\)<\/script>/g),
      ([, chunk]) => JSON.parse(chunk)).join('');
    const stringRows = new Map(Array.from(embeddedRsc.matchAll(/^([a-f0-9]+):("(?:[^"\\]|\\.)*")$/gm),
      ([, row, value]) => ['$' + row, JSON.parse(value)]));
    for (const [, metadata] of embeddedRsc.matchAll(/^[a-f0-9]+:I(\[[^\r\n]+\])$/gm)) {
      const [moduleId] = JSON.parse(metadata);
      const id = stringRows.get(moduleId) ?? moduleId;
      if (typeof id !== 'string' || !id.startsWith('/app/')) continue;
      const url = new URL(id.split('$$cache=')[0], server.origin);
      if (url.origin === server.origin) scripts.add(url.href);
    }
  }
  for (const [url] of html.matchAll(/\/_next\/static\/[^\s"'<>\\]+?\.css(?:\?[^\s"'<>\\]*)?/g)) {
    stylesheets.add(url.replaceAll('&amp;', '&'));
  }
  assert.ok(stylesheets.size > 0, 'upgraded dev page should reference a stylesheet');
  const toolingPath = /^\/(?:@vite\/|@id\/|@react-refresh(?:\/|$)|node_modules\/\.vite\/)/;
  assert.ok([...scripts].some((reference) => !toolingPath.test(new URL(reference).pathname)),
    'upgraded dev page should reference an application JavaScript entry');

  for (const { urls, dest, accept, contentType } of [
    { urls: stylesheets, dest: 'style', accept: 'text/css,*/*;q=0.1', contentType: /^text\/css\b/i },
    { urls: scripts, dest: 'script', accept: '*/*', contentType: /^(?:text|application)\/(?:x-)?(?:java|ecma)script\b/i },
  ]) {
    for (const reference of urls) {
      const url = new URL(reference, server.origin);
      assert.equal(url.origin, server.origin, 'dev page asset should be local: ' + reference);
      const response = await fetch(url, {
        headers: { Accept: accept, 'Sec-Fetch-Dest': dest },
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(response.status, 200, 'upgraded dev server should serve ' + reference);
      assert.match(response.headers.get('content-type') ?? '', contentType,
        'upgraded dev server should serve the expected content type for ' + reference);
      assert.ok((await response.text()).trim(), 'upgraded dev asset should have a body: ' + reference);
    }
  }
}

async function assertOAuthRedirect(server, expectedUri, message) {
  const response = await fetch(server.origin + '/api/auth/x/start', {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 307, 'OAuth start should redirect to X');
  const location = response.headers.get('location');
  assert.ok(location, 'OAuth start should send a Location header');
  assert.equal(new URL(location).searchParams.get('redirect_uri'), expectedUri, message);
}

async function checkCustomAssetRouting(routing) {
  copyTrackedSource(routing);
  symlinkSync(resolve(root, 'node_modules'), join(routing, 'node_modules'), 'dir');
  const build = spawnSync(resolve(routing, 'node_modules/.bin/vinext'), ['build'], {
    cwd: routing,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: routing, TMPDIR: routing, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
  });
  assert.equal(build.status, 0, 'building the routing fixture failed\n' + build.stdout + build.stderr);
  const staticOutput = join(routing, '.cloudflare/output/v1/workers/default/assets/_next/static');
  const assetPath = readdirSync(staticOutput, { recursive: true }).find((name) => name.endsWith('.css'));
  assert.ok(assetPath, 'routing build should emit a CSS asset under /_next/static');
  const staticDev = join(routing, '_next/static');
  mkdirSync(resolve(staticDev, assetPath, '..'), { recursive: true });
  cpSync(join(staticOutput, assetPath), join(staticDev, assetPath));
  const fallbackCss = readFileSync(join(staticDev, assetPath), 'utf8') + '\n/* served by the Vinext fallback */\n';
  writeFileSync(join(staticDev, assetPath), fallbackCss);
  const bindingCss = readFileSync(join(staticOutput, assetPath), 'utf8') + '\n/* served by the ASSETS binding */\n';
  writeFileSync(join(staticOutput, assetPath), bindingCss);
  writeFileSync(join(routing, 'wrangler.routing.json'), JSON.stringify({
    name: 'stimgraph-routing-fixture',
    main: '.cloudflare/output/v1/workers/default/bundle/index.js',
    compatibility_date: '2026-05-15',
    compatibility_flags: ['nodejs_compat'],
    no_bundle: true,
    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] }],
    assets: {
      directory: '.cloudflare/output/v1/workers/default/assets',
      binding: 'ASSETS',
      run_worker_first: true,
    },
  }));
  const wranglerPort = await freePort();
  const wrangler = spawn(resolve(routing, 'node_modules/.bin/wrangler'),
    ['dev', '--config', 'wrangler.routing.json', '--ip', '127.0.0.1', '--port', String(wranglerPort)], {
      cwd: routing,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: routing, TMPDIR: routing, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_WRITE_LOGS: 'false' },
    });
  let wranglerLog = '';
  wrangler.stdout.on('data', (chunk) => { wranglerLog += chunk; });
  wrangler.stderr.on('data', (chunk) => { wranglerLog += chunk; });
  const wranglerOrigin = 'http://127.0.0.1:' + wranglerPort;
  try {
    let ready = false;
    for (const deadline = Date.now() + 120000; Date.now() < deadline && !hasExited(wrangler);) {
      try {
        if ((await fetch(wranglerOrigin + '/', { signal: AbortSignal.timeout(5000) })).status < 500) { ready = true; break; }
      } catch {}
      await new Promise((done) => setTimeout(done, 500));
    }
    assert.ok(ready, 'wrangler dev should serve the routing fixture\n' + wranglerLog);
    const bindingResponse = await fetch(wranglerOrigin + '/_next/static/' + assetPath, {
      headers: { 'Sec-Fetch-Dest': 'document' }, redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    assert.equal(bindingResponse.status, 200, 'the built Worker should serve the asset through the ASSETS binding\n' + wranglerLog);
    assert.equal(await bindingResponse.text(), bindingCss, 'the ASSETS binding should serve its own copy of the asset');
    const bindingMiss = await fetch(wranglerOrigin + '/_next/static/missing-upgrade-asset.css', {
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    assert.equal(bindingMiss.status, 404, 'a genuinely missing static asset should return 404 through the built Worker');
  } finally {
    await stopChild(wrangler);
  }
  writeFileSync(join(routing, 'cloudflare.config.ts'), `export default {
    worker: {
      name: 'stimgraph-routing-fixture',
      entrypoint: './worker.ts',
      compatibilityDate: '2026-05-15',
      assets: { runWorkerFirst: true },
      env: {
        ASSETS: { type: 'assets' },
        X_REDIRECT_URI: { type: 'text', value: 'http://127.0.0.1:3001/default-callback' },
      },
    },
  };
`, { flag: 'wx' });
  writeFileSync(join(routing, '.env.local'), fixtureEnv + 'ASSETS=local\n', { flag: 'wx' });
  const fixtureWorker = join(routing, 'worker.ts');
  const fixtureWorkerSource = readFileSync(fixtureWorker, 'utf8');
  const responseLine = '    const response = assetResponse ?? await app.fetch(request, env, ctx);';
  assert.ok(fixtureWorkerSource.includes(responseLine), 'routing fixture worker.ts should contain the asset routing response line');
  writeFileSync(fixtureWorker, fixtureWorkerSource.replace(responseLine, [
    "    if (url.pathname === '/__routing-fixture/assets-binding') {",
    "      const kind = assets === undefined ? 'missing' : typeof assets?.fetch === 'function' ? 'fetcher' : typeof assets;",
    '      return new Response(kind);',
    '    }',
    responseLine,
  ].join('\n')));
  const routingServer = await startDev(routing, await freePort());
  try {
    const assetResponse = await fetch(routingServer.origin + '/_next/static/' + assetPath, {
      headers: { 'Sec-Fetch-Dest': 'document' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(assetResponse.status, 200, 'the custom dev server should serve the static asset\n' + routingServer.log());
    assert.match(assetResponse.headers.get('content-type') ?? '', /^text\/css\b/,
      'the custom dev server should serve the static asset as CSS');
    assert.equal(await assetResponse.text(), fallbackCss,
      'in dev the static asset comes from the Vinext copy; the built Worker check above covers the ASSETS binding copy');
    await assertOAuthRedirect(routingServer, fixtureRedirectUri, '.env.local should override a configured text binding');
    const bindingProbe = await fetch(routingServer.origin + '/__routing-fixture/assets-binding', {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(bindingProbe.status, 200, 'the custom dev server should answer the ASSETS binding probe\n' + routingServer.log());
    assert.equal(await bindingProbe.text(), 'fetcher',
      'the dev Worker should receive a callable ASSETS binding even though .env.local sets ASSETS=local');
    rmSync(join(staticOutput, assetPath));
    const fallbackResponse = await fetch(routingServer.origin + '/_next/static/' + assetPath, {
      headers: { 'Sec-Fetch-Dest': 'document' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(fallbackResponse.status, 200,
      'an asset missing from the custom ASSETS directory should fall back to Vinext\n' + routingServer.log());
    assert.match(fallbackResponse.headers.get('content-type') ?? '', /^text\/css\b/,
      'the Vinext fallback should serve the asset as CSS');
    assert.equal(await fallbackResponse.text(), fallbackCss, 'the dev fallback should serve the Vinext copy of the asset');
    const missingResponse = await fetch(routingServer.origin + '/_next/static/missing-upgrade-asset.css', {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(missingResponse.status, 404, 'a genuinely missing static asset should still return 404');
  } finally {
    await stopDev(routingServer);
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
  await assertDevPageAssets(upgradedServer);
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  rmSync(join(upgraded, '.env.local'));
  writeFileSync(join(upgraded, '.dev.vars'), fixtureEnv + 'ASSETS=local\n', { flag: 'wx' });
  const shadowTokenKey = Buffer.alloc(32, 1).toString('base64');
  writeFileSync(join(upgraded, '.env.development'), `STIMGRAPH_TOKEN_KEY=${tokenKey}\nSTIMGRAPH_DEMO_ONLY=true\n`, { flag: 'wx' });
  writeFileSync(join(upgraded, '.env.local'),
    `STIMGRAPH_TOKEN_KEY=${shadowTokenKey}\nX_REDIRECT_URI=${fixtureRedirectUri}\n`, { flag: 'wx' });
  const shellRedirectUri = 'http://127.0.0.1:3001/shell-callback';
  upgradedServer = await startDev(upgraded, await freePort(), { X_REDIRECT_URI: shellRedirectUri });
  const devVarsHealth = await fetch(upgradedServer.origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  assert.equal(devVarsHealth.status, 200, 'upgraded app should serve health with .dev.vars\n' + upgradedServer.log());
  assert.equal((await devVarsHealth.json()).configured, true, 'upgraded app should read X OAuth configuration from .dev.vars');
  await assertOwnerBookmark(upgradedServer, 'upgraded with .dev.vars', firstOwner, secondOwner);
  await assertOAuthRedirect(upgradedServer, shellRedirectUri, 'a shell value should override .dev.vars');
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  const localRedirectUri = 'http://127.0.0.1:3001/local-callback';
  writeFileSync(join(upgraded, '.env.local'),
    `STIMGRAPH_TOKEN_KEY=${shadowTokenKey}
X_REDIRECT_URI=${localRedirectUri}
`);
  upgradedServer = await startDev(upgraded, await freePort(), { X_REDIRECT_URI: localRedirectUri });
  await assertOAuthRedirect(upgradedServer, localRedirectUri,
    'a shell value equal to the .env.local value should still override .dev.vars');
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  const stagingRedirectUri = 'http://127.0.0.1:3001/staging-callback';
  writeFileSync(join(upgraded, '.dev.vars.staging'),
    fixtureEnv.replace(fixtureRedirectUri, stagingRedirectUri) + 'ASSETS=local\n', { flag: 'wx' });
  upgradedServer = await startDev(upgraded, await freePort(), { CLOUDFLARE_ENV: 'staging' });
  await assertOAuthRedirect(upgradedServer, stagingRedirectUri,
    'CLOUDFLARE_ENV=staging should select .dev.vars.staging over .dev.vars');
  await assertOwnerBookmark(upgradedServer, 'upgraded with .dev.vars.staging', firstOwner, secondOwner);
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  const stagingEnvRedirectUri = 'http://127.0.0.1:3001/staging-env-callback';
  rmSync(join(upgraded, '.dev.vars.staging'));
  rmSync(join(upgraded, '.dev.vars'));
  writeFileSync(join(upgraded, '.env.staging'),
    fixtureEnv.replace(fixtureRedirectUri, stagingEnvRedirectUri), { flag: 'wx' });
  cpSync(join(upgraded, '.env.local'), join(previous, '.env.local'));
  cpSync(join(upgraded, '.env.staging'), join(previous, '.env.staging'));
  previousServer = await startDev(previous, await freePort(), { CLOUDFLARE_ENV: 'staging' });
  await assertOAuthRedirect(previousServer, stagingEnvRedirectUri,
    'the previous plugin with CLOUDFLARE_ENV=staging should prefer .env.staging over .env.local');
  await stopDev(previousServer);
  previousServer = undefined;
  upgradedServer = await startDev(upgraded, await freePort(), { CLOUDFLARE_ENV: 'staging' });
  await assertOAuthRedirect(upgradedServer, stagingEnvRedirectUri,
    'CLOUDFLARE_ENV=staging without .dev.vars should read .env.staging, as the previous plugin did');
  await assertOwnerBookmark(upgradedServer, 'upgraded with .env.staging', firstOwner, secondOwner);
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  const noDotenv = { CLOUDFLARE_ENV: 'staging', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };
  upgradedServer = await startDev(upgraded, await freePort(), noDotenv);
  const noDotenvHealth = await fetch(upgradedServer.origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  assert.equal((await noDotenvHealth.json()).configured, false,
    'CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false should keep .env values out of the Worker');
  await stopDev(upgradedServer);
  upgradedServer = undefined;
  const shellFixtureEnv = parseEnv(fixtureEnv);
  upgradedServer = await startDev(upgraded, await freePort(), { ...noDotenv, ...shellFixtureEnv });
  const shellHealth = await fetch(upgradedServer.origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  assert.equal((await shellHealth.json()).configured, true,
    'explicit shell values should still configure the Worker when dotenv loading is disabled');
  await assertOwnerBookmark(upgradedServer, 'upgraded with shell values only', firstOwner, secondOwner);
  await stopDev(upgradedServer);
  upgradedServer = undefined;

  assert.equal(shellFixtureEnv.STIMGRAPH_TOKEN_KEY, tokenKey, 'shell fixture values should keep their base64 padding');
  const signalChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await new Promise((done) => signalChild.once('spawn', done));
  const signalExited = new Promise((done) => signalChild.once('exit', done));
  signalChild.kill('SIGKILL');
  await signalExited;
  await Promise.race([
    stopChild(signalChild),
    new Promise((_, fail) => setTimeout(() => fail(new Error('cleanup hung after a fixture exited from a signal')), 5000)),
  ]);

  await checkCustomAssetRouting(join(work, 'routing'));
  console.log('D1 upgrade check passed. Owner bookmarks, local binding precedence, application JavaScript, and custom ASSETS routing verified.');
} finally {
  await stopDev(previousServer);
  await stopDev(upgradedServer);
  rmSync(work, { recursive: true, force: true });
}
