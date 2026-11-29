import { getD1 } from '@/db/index';
import { labelPendingBookmarks } from '@/db/jev';
import {
  deletePendingGrant,
  deleteXSessionRecord,
  ensureSchema,
  loadExpiredXSessionRows,
  loadLiveXSessionPayloads,
  loadPendingGrants,
  loadXSessionPayloadState,
  POLL_LIVE_SESSIONS_SQL,
  storeBookmarks,
} from '@/db/storage';
import { getStoredXSessionLocked } from './x-auth-server';
import { tokenKeyUsable } from './x-session-seal';
import { iterateXBookmarks } from './x-bookmarks';
import { getRuntimeValue } from './runtime-env';
import { revokeExpiredSessions, revokePendingGrants } from './revoke-expired-sessions';
import { XRequestError } from './x-errors';
import { revokeXSession } from './x-api';
import { openXSession } from './x-session';
import { BACKFILL_LIMIT, BACKFILL_PAGE_SIZE, POLL_INTERVAL_MS, POLL_LEASE_MS, nextPageStep, pollDelay } from './background-policy';
import { withOauthGrantWork, withOwnerWork } from './owner-work';

export async function pollConnectedAccounts() {
  if (getRuntimeValue('STIMGRAPH_BACKGROUND_POLL') !== 'true') return;
  if (!tokenKeyUsable(getRuntimeValue)) return;
  await ensureSchema();
  const d1 = getD1();
  const now = Date.now();
  await d1.prepare(`INSERT INTO background_health(id, heartbeat_at) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at`).bind(now).run();
  const openPayload = async (payload: string) => (await openXSession(payload))?.session ?? null;
  await revokeExpiredSessions({
    now,
    loadExpired: loadExpiredXSessionRows,
    loadRow: loadXSessionPayloadState,
    withLock: withOwnerWork,
    openPayload,
    revoke: revokeXSession,
    deleteRow: deleteXSessionRecord,
  });
  await withOauthGrantWork(() => revokePendingGrants({
    loadPending: loadPendingGrants,
    loadLivePayloads: loadLiveXSessionPayloads,
    openPayload,
    revoke: revokeXSession,
    deleteRow: deletePendingGrant,
  }));
  const sessions = await d1.prepare(POLL_LIVE_SESSIONS_SQL).bind(now)
    .all<{ id: string; owner_id: string }>();
  for (const stored of sessions.results) {
    await withOwnerWork(stored.owner_id, async () => {
      if (!await d1.prepare('SELECT id FROM x_sessions WHERE id = ?').bind(stored.id).first()) return;
      await d1.prepare('INSERT OR IGNORE INTO bookmark_sync_state(owner_id) VALUES (?)').bind(stored.owner_id).run();
      const claimed = await d1.prepare(`UPDATE bookmark_sync_state
        SET lease_until = ?, last_started_at = ?, status = 'polling'
        WHERE owner_id = ? AND next_poll_at <= ? AND lease_until < ?
        RETURNING failures, continuation, backfill_completed_at`).bind(now + POLL_LEASE_MS, now, stored.owner_id, now, now)
        .first<{ failures: number; continuation: string | null; backfill_completed_at: number | null }>();
      if (!claimed) return;
      let fetched = 0;
      let continuation: string | null = claimed.continuation;
      try {
        const active = await getStoredXSessionLocked(stored.id);
        if (!active) {
          await d1.prepare(`UPDATE bookmark_sync_state SET lease_until = 0, status = 'reconnect_required',
            next_poll_at = ? WHERE owner_id = ?`).bind(now + POLL_INTERVAL_MS, stored.owner_id).run();
          return;
        }
        const backfill = claimed.backfill_completed_at == null;
        let backfillDone = false;
        let calls = 0;
        for await (const page of iterateXBookmarks({ accessToken: active.session.accessToken,
          userId: stored.owner_id, limit: backfill ? BACKFILL_LIMIT : 100,
          pageSize: backfill ? BACKFILL_PAGE_SIZE : 20, startToken: continuation ?? undefined })) {
          calls += 1;
          const saved = await storeBookmarks({ owner: active.session.profile, bookmarks: page.bookmarks,
            skipUnchanged: true, optimize: false });
          fetched += page.bookmarks.length;
          const step = nextPageStep({ backfill, inserted: saved.inserted, received: page.bookmarks.length,
            nextToken: page.nextToken, fetched });
          continuation = step.continuation;
          backfillDone = step.backfillDone;
          if (step.stop) break;
        }
        if (backfill && !continuation) backfillDone = true;
        if (backfill) console.info(`[stimgraph] bookmark backfill ${backfillDone ? 'completed' : 'paused'}: ${fetched} fetched in ${calls} X calls`);
        await d1.prepare(`UPDATE bookmark_sync_state SET lease_until = 0, failures = 0,
          last_succeeded_at = ?, next_poll_at = ?, status = 'ok', fetched = ?, continuation = ?,
          backfill_completed_at = COALESCE(backfill_completed_at, ?)
          WHERE owner_id = ?`).bind(Date.now(), Date.now() + POLL_INTERVAL_MS, fetched, continuation,
          backfillDone ? Date.now() : null, stored.owner_id).run();
        const jevKey = getRuntimeValue('TYPESAFE_API_KEY');
        if (jevKey) {
          try {
            const labeled = await labelPendingBookmarks(stored.owner_id, jevKey, { limit: 200 });
            if (labeled.considered) console.info(`[stimgraph] jev labeled ${labeled.labeled}/${labeled.considered} (accepted ${labeled.accepted}, failed ${labeled.failed})`);
          } catch (error) {
            console.warn(`[stimgraph] jev labeling skipped: ${error instanceof Error ? error.name : 'error'}`);
          }
        }
      } catch (error) {
        const failures = claimed.failures + 1;
        const status = error instanceof XRequestError ? `x_${error.status}` : 'temporary_error';
        const retryAt = error instanceof XRequestError ? error.retryAt : 0;
        if (error instanceof XRequestError && error.status === 400) continuation = null;
        await d1.prepare(`UPDATE bookmark_sync_state SET lease_until = 0, failures = ?,
          next_poll_at = ?, status = ?, fetched = ?, continuation = ? WHERE owner_id = ?`)
          .bind(failures, Date.now() + pollDelay(failures, retryAt), status, fetched, continuation, stored.owner_id).run();
      }
    });
  }
}
