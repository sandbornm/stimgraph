import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';

const dir = mkdtempSync(resolve(tmpdir(), 'stimgraph-local-test-'));
const path = resolve(dir, 'test.sqlite');
const scenario = resolve(dir, 'scenario.json');
writeFileSync(scenario, JSON.stringify({ count: 125 }));
const db = new DatabaseSync(path);
for (const file of readdirSync('drizzle').filter((file) => file.endsWith('.sql')).sort()) db.exec(readFileSync(resolve('drizzle', file), 'utf8'));
const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('stimgraph:x-session:v1:stimgraph-inert-test-secret'));
const key = await webcrypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt']);
const iv = webcrypto.getRandomValues(new Uint8Array(12));
const ciphertext = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({
  accessToken: 'inert-access', refreshToken: 'inert-refresh', expiresAt: 1,
  profile: { id: 'fixture-owner', username: 'fixture_owner', name: 'Fixture' },
})));
const expiredPayload = `${Buffer.from(iv).toString('base64url')}.${Buffer.from(ciphertext).toString('base64url')}`;
db.prepare('INSERT INTO x_sessions VALUES (?, ?, ?, ?, ?, ?)').run('fixture-session', 'fixture-owner',
  expiredPayload, Date.now() + 86400_000, Date.now(), Date.now());
db.prepare('INSERT INTO bookmark_sync_state(owner_id, backfill_completed_at) VALUES (?, ?)').run('fixture-owner', 1);
const origin = 'https://fixture.example.ts.net';
const headers = { Host: 'fixture.example.ts.net', 'Tailscale-User-Login': 'owner@example.invalid', 'X-Forwarded-Proto': 'https' };
let child;
let output = '';
const request = (path, extra = {}, options = {}) => fetch(`http://127.0.0.1:3012${path}`, { ...options, headers: { ...headers, ...extra } });
async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    try { if (await check()) return; } catch { }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Local production test timed out: ${output}`);
}
async function start() {
  child = spawn(process.execPath, ['--import', resolve('scripts/fixtures/mock-x.mjs'), 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3012'], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
      X_CLIENT_ID: 'stimgraph-local-test', X_CLIENT_SECRET: 'stimgraph-inert-test-secret', STIMGRAPH_TOKEN_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', XAI_API_KEY: '', TYPESAFE_API_KEY: 'inert-typesafe-test',
      X_REDIRECT_URI: `${origin}/api/auth/x/callback`, STIMGRAPH_TAILNET: 'true',
      STIMGRAPH_TAILNET_LOGIN: 'owner@example.invalid', STIMGRAPH_PUBLIC_ORIGIN: origin,
      STIMGRAPH_DATABASE: path, STIMGRAPH_BACKGROUND_POLL: 'true', STIMGRAPH_CREDENTIAL_SOURCE: 'none', STIMGRAPH_TEST_SCENARIO: scenario },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  await waitFor(async () => (await request('/api/health')).status === 200);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await once(child, 'exit');
}
try {
  await start();
  await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n === 100
    && db.prepare('SELECT status FROM bookmark_sync_state').get()?.status === 'ok');
  await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM jev_labels').get().n === 100);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM bookmark_topics WHERE source = 'jev' AND topic_id = 'jev-code'").get().n, 50);
  const firstLabeledAt = db.prepare('SELECT MAX(labeled_at) AS t FROM jev_labels').get().t;
  const first = await (await request('/api/activity?limit=60')).json();
  assert.equal(first.events.length, 60);
  assert.equal(first.sync.catchingUp, 1);
  assert(Math.abs(first.sync.nextPollAt - first.sync.lastSucceededAt - 21_600_000) < 2000);
  assert.equal((await (await request('/api/health')).json()).pollIntervalHours, 6);
  assert.equal((await request('/api/activity', { 'Tailscale-User-Login': 'other@example.invalid' })).status, 403);
  assert.equal((await request('/api/activity?limit=501')).status, 400);
  const auth = await request('/api/auth/x/start', {}, { redirect: 'manual' });
  assert.equal(auth.status, 307);
  assert.match(auth.headers.get('set-cookie'), /Secure/i);
  assert.equal(new URL(auth.headers.get('location')).searchParams.get('redirect_uri'), `${origin}/api/auth/x/callback`);
  const page = await request('/');
  assert.equal(page.status, 200);
  const html = await page.text();
  const asset = html.match(/src="([^\"]+\.js[^\"]*)"/)?.[1];
  assert(asset);
  assert.equal((await request(asset)).status, 200);
  await stop();
  db.prepare('UPDATE bookmark_sync_state SET next_poll_at = 0').run();
  await start();
  await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n === 125);
  await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM jev_labels').get().n === 125);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jev_labels WHERE labeled_at <= ?').get(firstLabeledAt).n, 100, 'unchanged posts are not relabeled');
  const jevStatus = await (await request('/api/jev')).json();
  assert.equal(jevStatus.enabled, true);
  assert.equal(jevStatus.labeled, 125);
  const rest = await (await request(`/api/activity?after=${first.nextCursor}`)).json();
  assert.equal(rest.events.length, 65);
  assert.equal(rest.sync.catchingUp, 0);
  assert.equal(new Set([...first.events, ...rest.events].map((event) => event.postId)).size, 125);
  await stop();
  db.prepare('UPDATE bookmark_sync_state SET next_poll_at = 0, backfill_completed_at = NULL').run();
  await start();
  await waitFor(() => db.prepare('SELECT backfill_completed_at AS t FROM bookmark_sync_state').get()?.t > 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 125);
  assert.match(output, /bookmark backfill completed: 125 fetched in 2 X calls/);
  const importPost = (query, body, extra = {}) => request(`/api/bookmarks/import${query}`, { 'Content-Type': 'text/plain', ...extra }, { method: 'POST', body });
  const capture = JSON.stringify([
    { id: '800001', text: 'Captured one #local', username: 'ada', author_id: '11' },
    { id: '800002', text: 'Captured two', username: 'ada', author_id: '11' },
    { id: '800003', text: 'Captured three', username: 'ada', author_id: '11' },
    { id: '1', text: 'Capture must not replace the API row', username: 'ada', author_id: '11' },
  ]);
  const imported = await (await importPost('?label=capture-test', capture)).json();
  assert.deepEqual([imported.status, imported.inserted, imported.upgraded, imported.unchanged], ['complete', 3, 0, 1]);
  assert.equal(imported.hydration.available, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 128);
  assert.equal(db.prepare("SELECT text FROM bookmarks WHERE post_id = '1'").get().text, 'Synthetic bookmark 1');
  assert.equal(db.prepare("SELECT source FROM bookmarks WHERE post_id = '1'").get().source, 'x_api');
  assert.equal((await importPost('', capture, { Origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await importPost('', capture, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 128);
  const repeated = await (await importPost('', capture)).json();
  assert.deepEqual([repeated.inserted, repeated.upgraded, repeated.unchanged], [0, 0, 4]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 128);
  const idList = await (await importPost('', '900001\nhttps://x.com/a/status/900002\n777777\n')).json();
  assert.equal(idList.hydration.available, false);
  assert.equal(idList.coverage.pendingHydration, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM import_pending').get().n, 3);
  assert.equal((await importPost('', 'not a bookmark')).status, 400);
  const withSession = { Cookie: '__Host-stim_x_session=fixture-session', Origin: origin };
  const hydrated = await (await importPost('?hydrate=only', '', withSession)).json();
  assert.deepEqual([hydrated.hydration.available, hydrated.hydration.hydrated, hydrated.hydration.unavailable], [true, 2, 1]);
  assert.equal(db.prepare("SELECT source FROM bookmarks WHERE post_id = '900001'").get().source, 'x_api');
  assert.equal(db.prepare("SELECT status FROM import_pending WHERE post_id = '777777'").get().status, 'unavailable');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 130);
  const activity = await (await request('/api/activity?limit=1&coverage=1')).json();
  assert.deepEqual(
    [activity.coverage.totalStored, activity.coverage.fromApi, activity.coverage.fromImport, activity.coverage.pendingHydration, activity.coverage.unavailable],
    [130, 127, 3, 0, 1],
  );
  assert.equal(activity.coverage.xWindowLimit, 800);
  assert.equal((await (await request('/api/activity?limit=1')).json()).coverage, undefined);
  const overview = await (await request('/api/bookmarks/import')).json();
  assert.equal(overview.runs.length, 4);
  assert.equal(overview.runs.filter((entry) => entry.status === 'complete').length, 4);
  assert.equal(overview.runs.filter((entry) => entry.label === 'capture-test').length, 1);
  const cookie = { Cookie: '__Host-stim_x_session=fixture-session', Origin: origin };
  const deleteAccount = { method: 'DELETE', body: JSON.stringify({ confirm: 'delete my account' }) };
  assert.equal((await request('/api/data', { ...cookie, Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json' }, deleteAccount)).status, 403);
  writeFileSync(scenario, JSON.stringify({ count: 125, revokeFailure: 503 }));
  const refused = await request('/api/data', { ...cookie, 'Content-Type': 'application/json' }, deleteAccount);
  assert.equal(refused.status, 502);
  assert.equal((await refused.json()).retryable, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM x_sessions').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get().n, 130);
  const bookmarkedAt = 1_700_000_000_000;
  db.exec(`CREATE TRIGGER fail_capture BEFORE INSERT ON bookmarks WHEN NEW.post_id = '900003'
    BEGIN SELECT RAISE(ABORT, 'test bookmark write failure'); END;`);
  const failedImport = await importPost('?hydrate=off', JSON.stringify([{ id: '900003', text: 'Captured post', bookmarked_at: bookmarkedAt }]));
  assert.equal(failedImport.status, 500);
  assert.equal((await failedImport.json()).status, 'failed');
  assert.equal(db.prepare("SELECT 1 FROM bookmarks WHERE post_id = '900003'").get(), undefined);
  db.exec('DROP TRIGGER fail_capture');
  const recovered = await (await importPost('?hydrate=only', '', withSession)).json();
  assert.deepEqual([recovered.status, recovered.hydration.hydrated, recovered.hydration.remaining], ['complete', 1, 0]);
  assert.equal(db.prepare("SELECT bookmarked_at FROM bookmarks WHERE post_id = '900003'").get().bookmarked_at, bookmarkedAt);

  const backlogIds = Array.from({ length: 501 }, (_, index) => String(900010 + index)).join('\n');
  const queuedBacklog = await (await importPost('?hydrate=off', backlogIds)).json();
  assert.deepEqual([queuedBacklog.hydration.attempted, queuedBacklog.hydration.remaining], [0, 501]);
  const noSession = await (await importPost('?hydrate=only', '')).json();
  assert.deepEqual([noSession.hydration.available, noSession.hydration.remaining], [false, 501]);
  const drainedBatch = await (await importPost('?hydrate=only', '', withSession)).json();
  assert.deepEqual([drainedBatch.hydration.attempted, drainedBatch.hydration.hydrated, drainedBatch.hydration.remaining], [500, 500, 1]);

  const deferred = await (await importPost('', '900700', withSession)).json();
  assert.deepEqual([deferred.hydration.attempted, deferred.hydration.hydrated, deferred.hydration.remaining], [2, 1, 1]);
  assert.equal(db.prepare("SELECT last_error FROM import_pending WHERE post_id = '900700'").get().last_error, 'retry later');

  const lookupLog = resolve(dir, 'lookups.jsonl');
  const lookups = () => existsSync(lookupLog)
    ? readFileSync(lookupLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).flat()
    : [];
  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog, lookupDelay: 300, omitLookupId: '777778' }));
  const overlappingIds = '900550\n777778';
  await importPost('?hydrate=off', overlappingIds);
  const firstRequest = importPost('', overlappingIds, withSession);
  await waitFor(() => lookups().includes('777778'));
  const secondRequest = importPost('', overlappingIds, withSession);
  const [firstImport, secondImport] = await Promise.all([firstRequest, secondRequest].map(async (request) => {
    const response = await request;
    assert.equal(response.status, 200);
    return response.json();
  }));
  assert.equal(firstImport.hydration.hydrated, 1);
  assert.equal(secondImport.hydration.hydrated, 0);
  for (const postId of overlappingIds.split('\n')) {
    assert.equal(lookups().filter((id) => id === postId).length, 1);
  }
  const omitted = db.prepare("SELECT attempts, status FROM import_pending WHERE post_id = '777778'").get();
  assert.deepEqual([omitted.attempts, omitted.status], [1, 'pending']);

  const beforeResume = lookups().length;
  const runsBefore = db.prepare('SELECT COUNT(*) AS n FROM import_runs').get().n;
  const resumeQuery = `?resume=${firstImport.runId}`;
  assert.equal((await importPost(resumeQuery, '900551', withSession)).status, 409);
  assert.equal((await importPost(`?resume=${webcrypto.randomUUID()}`, '900551', withSession)).status, 404);
  const resumed = await importPost(resumeQuery, overlappingIds, withSession);
  assert.equal(resumed.status, 200);
  const replay = await resumed.json();
  for (const field of ['runId', 'status', 'inserted', 'upgraded', 'unchanged', 'skipped']) {
    assert.equal(replay[field], firstImport[field]);
  }
  assert.equal(replay.hydration.hydrated, firstImport.hydration.hydrated);
  assert.equal(replay.hydration.attempted, 0);
  assert.equal(lookups().length, beforeResume);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM import_runs').get().n, runsBefore);

  const deferredIds = Array.from({ length: 501 }, (_, index) => String(910001 + index));
  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog, deferLookups: true }));
  const initial = await importPost('', deferredIds.join('\n'), withSession);
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).hydration.attempted, 500);
  const attemptsFor = (id) => db.prepare('SELECT attempts FROM import_pending WHERE post_id = ?').get(id).attempts;
  assert.equal(attemptsFor(deferredIds[0]), 1);
  assert.equal(attemptsFor(deferredIds[500]), 0);
  const beforeRetry = lookups().length;
  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog }));
  const retryBatch = await importPost('', deferredIds.join('\n'), withSession);
  assert.equal(retryBatch.status, 200);
  assert.equal(lookups()[beforeRetry], deferredIds[500]);
  assert.equal(attemptsFor(deferredIds[500]), 1);

  db.prepare('INSERT INTO x_sessions VALUES (?, ?, ?, ?, ?, ?)').run('expired-session', 'fixture-owner',
    expiredPayload, Date.now() + 86400_000, Date.now(), Date.now());
  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog, refreshFailure: 503 }));
  const beforeRefreshFailure = lookups().length;
  const expiredSession = { ...withSession, Cookie: '__Host-stim_x_session=expired-session' };
  const refreshFailure = await importPost('', JSON.stringify([
    { id: '998001', text: 'Saved during refresh failure', author_id: '11', username: 'ada' },
    { id: '998002' },
  ]), expiredSession);
  assert.equal(refreshFailure.status, 200);
  const saved = await refreshFailure.json();
  assert.equal(saved.inserted, 1);
  assert.equal(saved.hydration.available, false);
  assert.equal(saved.hydration.error, 'x_session_503');
  assert.equal(db.prepare("SELECT text FROM bookmarks WHERE post_id = '998001'").get().text, 'Saved during refresh failure');
  assert.equal(db.prepare("SELECT status FROM import_pending WHERE post_id = '998002'").get().status, 'pending');
  assert.equal(lookups().length, beforeRefreshFailure);

  assert.ok(db.prepare('SELECT retry_at FROM import_hydration_cooldowns WHERE owner_id = ?').get('fixture-owner').retry_at > Date.now());
  db.prepare('UPDATE import_hydration_cooldowns SET retry_at = 0').run();

  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog, lookupFailure: 429 }));
  const limited = await importPost('', '998003', withSession);
  assert.equal(limited.status, 200);
  assert.equal((await limited.json()).hydration.error, 'x_429');
  const beforeCooldown = lookups().length;
  assert.ok(beforeCooldown > beforeRefreshFailure);
  writeFileSync(scenario, JSON.stringify({ count: 125, lookupLog, refreshFailure: 503 }));
  const cooldown = await importPost('?hydrate=only', '', expiredSession);
  assert.equal(cooldown.status, 200);
  assert.deepEqual(await cooldown.json().then(({ hydration }) => [hydration.attempted, hydration.error]), [0, 'x_retry_cooldown']);
  assert.equal(lookups().length, beforeCooldown);
  assert.equal(db.prepare("SELECT status FROM import_pending WHERE post_id = '998003'").get().status, 'pending');

  writeFileSync(scenario, JSON.stringify({ count: 125, revokeFailure: 503 }));
  const disconnect = { method: 'POST' };
  const pending = await request('/api/auth/x/disconnect', cookie, disconnect);
  assert.deepEqual(await pending.json(), { disconnected: true, revoked: false, revocationPending: true });
  assert.equal(pending.headers.get('set-cookie'), null);
  writeFileSync(scenario, JSON.stringify({ count: 125 }));
  db.prepare('UPDATE x_sessions SET expires_at = 1').run();
  const deleted = await request('/api/data', { ...cookie, 'Content-Type': 'application/json' }, deleteAccount);
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: true, revoked: true });
  const retry = await request('/api/auth/x/disconnect', cookie, disconnect);
  assert.deepEqual(await retry.json(), { disconnected: true, revoked: false, revocationPending: false });
  assert.match(retry.headers.get('set-cookie'), /Max-Age=0/i);
  for (const table of ['bookmarks', 'bookmark_observations', 'bookmark_sync_state', 'import_runs', 'import_pending', 'import_hydration_cooldowns', 'x_sessions', 'accounts']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  }
  assert.equal((await request('/api/activity')).status, 401);
  console.log('Node production integration passed: automatic polling with no browser, SQLite persistence, token refresh, cursor recovery after restart, one-time backfill, Jev labeling once per post, private HTTPS cookie/origin handling, assets, and complete deletion. No live provider calls.');
} finally { await stop(); db.close(); }
