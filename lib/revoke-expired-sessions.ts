import { settleUnstoredGrant } from './callback-grant.ts';
import type { CallbackToken } from './callback-session.ts';

export async function revokeExpiredSessions<TSession>(input: {
  now: number;
  loadExpired: (now: number) => Promise<{ id: string; ownerId: string }[]>;
  loadRow: (id: string) => Promise<{ payload: string; expiresAt: number } | null>;
  withLock: <T>(ownerId: string, action: () => Promise<T>) => Promise<T>;
  openPayload: (payload: string) => Promise<TSession | null>;
  revoke: (session: TSession) => Promise<boolean>;
  deleteRow: (id: string) => Promise<unknown>;
}) {
  const rows = await input.loadExpired(input.now);
  for (const row of rows) {
    await input.withLock(row.ownerId, async () => {
      const current = await input.loadRow(row.id);
      if (!current?.payload || current.expiresAt > input.now) return;
      let session: TSession | null = null;
      try {
        session = await input.openPayload(current.payload);
      } catch {
        session = null;
      }
      if (!session) return;
      let revoked = false;
      try {
        revoked = await input.revoke(session);
      } catch {
        revoked = false;
      }
      if (revoked) await input.deleteRow(row.id);
    });
  }
}

export async function revokePendingGrants<TSession extends CallbackToken>(input: {
  loadPending: () => Promise<{ id: string; payload: string }[]>;
  loadLivePayloads: () => Promise<string[]>;
  openPayload: (payload: string) => Promise<TSession | null>;
  revoke: (session: TSession) => Promise<boolean>;
  deleteRow: (id: string) => Promise<unknown>;
}) {
  const rows = await input.loadPending();
  for (const row of rows) {
    if (!row.payload) continue;
    let session: TSession | null = null;
    try {
      session = await input.openPayload(row.payload);
    } catch {
      session = null;
    }
    if (!session) continue;
    let settled = false;
    try {
      settled = await settleUnstoredGrant(session, input);
    } catch {
      settled = false;
    }
    if (settled) await input.deleteRow(row.id);
  }
}
