import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { checkUploadResume, filterNonApiIds, hydrationCoolingDown, loadHydrationIds, loadImportOverview, runBookmarkImport, storeHydratedBatch, storeHydrationCooldown } from '@/db/bookmark-import';
import { withLiveOwner } from '@/lib/live-owner-bind';
import {
  MAX_IMPORT_BYTES,
  needsAuthorHydration,
  parseImportPayload,
  type ParsedImport,
} from '@/lib/manual-import';
import { requestOrigin } from '@/lib/request-origin';
import { readTextWithinLimit } from '@/lib/read-limited-body';
import { resolveOwnerId } from '@/lib/owner-request';
import { getActiveXSession, withRenewedSession } from '@/lib/x-auth-server';
import { XRequestError } from '@/lib/x-errors';
import { FALLBACK_RETRY_COOLDOWN_MS, hydratePosts, type HydrationResult } from '@/lib/x-posts';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Tailscale-User-Login' };
const MAX_HYDRATE_PER_REQUEST = 500;
const RUN_ID = /^[0-9a-f-]{36}$/;

function cleanLabel(value: string | null) {
  const label = (value ?? '').replace(/[^\p{L}\p{N} ._@-]/gu, '').trim().slice(0, 80);
  return label || null;
}

function emptyParsed(): ParsedImport {
  return { format: 'ids', rows: [], idsOnly: [], idTimes: {}, skipped: 0, duplicates: 0, errors: [] };
}

export async function GET(request: NextRequest) {
  const ownerId = await resolveOwnerId(request);
  if (!ownerId) return NextResponse.json({ error: 'An authenticated owner is required.' }, { status: 401, headers });
  return NextResponse.json(await loadImportOverview(ownerId), { headers });
}

export async function POST(request: NextRequest) {
  const requestedAt = Date.now();
  const ownerId = await resolveOwnerId(request);
  if (!ownerId) return NextResponse.json({ error: 'An authenticated owner is required.' }, { status: 401, headers });

  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  const foreign = origin ? origin !== requestOrigin(request) : site === 'cross-site' || site === 'same-site';
  if (foreign) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers });

  const params = request.nextUrl.searchParams;
  const hydrateMode = params.get('hydrate') === 'off' ? 'off' : params.get('hydrate') === 'only' ? 'only' : 'auto';
  const resumeParam = params.get('resume');
  if (resumeParam && !RUN_ID.test(resumeParam)) {
    return NextResponse.json({ error: 'resume must be an import run id.' }, { status: 400, headers });
  }
  const text = await readTextWithinLimit(request, MAX_IMPORT_BYTES);
  if (text === null) {
    return NextResponse.json({ error: 'The import is larger than 16 MB.' }, { status: 413, headers });
  }

  const parsed = hydrateMode === 'only' && !text.trim() ? emptyParsed() : parseImportPayload(text);
  const received = parsed.rows.length + parsed.idsOnly.length;
  if (received === 0 && hydrateMode !== 'only') {
    return NextResponse.json({ error: 'No bookmarks found in the import.', skipped: parsed.skipped, details: parsed.errors },
      { status: 400, headers });
  }

  const resume = { ownerId, rows: parsed.rows, idsOnly: parsed.idsOnly, idTimes: parsed.idTimes, resumeRunId: resumeParam ?? undefined };
  const preflight = await checkUploadResume(resume);
  const wantsHydration = hydrateMode !== 'off' && !preflight.error && preflight.previous?.status !== 'complete';
  const coolingDownAtStart = wantsHydration && await hydrationCoolingDown(ownerId);
  let sessionError: string | undefined;
  let sessionRetryAt = 0;
  const active = wantsHydration && !coolingDownAtStart
    ? await getActiveXSession(request).catch((error: unknown) => {
      sessionError = error instanceof XRequestError ? `x_session_${error.status}` : 'x_session_error';
      if (error instanceof XRequestError && (error.status === 429 || error.status >= 500)) {
        sessionRetryAt = error.retryAt > Date.now() ? error.retryAt : Date.now() + FALLBACK_RETRY_COOLDOWN_MS;
      }
      return null;
    }) : null;
  const session = active && active.session.profile.id === ownerId ? active.session : null;

  const outcome = await withLiveOwner(ownerId, async () => {
    const state = resumeParam && !preflight.error && preflight.previous?.status !== 'complete'
      ? await checkUploadResume(resume) : preflight;
    if (state.error === 'resume_not_found') {
      return NextResponse.json({ error: 'Import run not found.' }, { status: 404, headers });
    }
    if (state.error === 'resume_mismatch') {
      return NextResponse.json({ error: 'This upload differs from the run being resumed. Send the original file or start a new import.' },
        { status: 409, headers });
    }

    const completed = state.previous?.status === 'complete';
    const wantsAuthor = parsed.rows.filter(needsAuthorHydration).map((row) => row.postId);
    const fromPayload = completed ? [] : await filterNonApiIds(ownerId, [...parsed.idsOnly, ...wantsAuthor]);
    const candidates = session && !completed ? await loadHydrationIds(ownerId, fromPayload, MAX_HYDRATE_PER_REQUEST, requestedAt) : [];
    const coolingDown = !completed && (coolingDownAtStart || (candidates.length > 0 && await hydrationCoolingDown(ownerId)));
    const attempt = coolingDown ? [] : candidates;
    const rowTimes = new Map(parsed.rows.map((row) => [row.postId, row.bookmarkedAt]));
    const queue = fromPayload.map((postId) => ({ postId, bookmarkedAt: rowTimes.get(postId) ?? parsed.idTimes[postId] }));
    const importBase = {
      ...resume,
      format: parsed.format,
      label: cleanLabel(params.get('label')),
      skipped: parsed.skipped,
      queue,
    };
    const willHydrate = Boolean(attempt.length && session);
    const saved = willHydrate ? await runBookmarkImport({
      ...importBase,
      hydratedRows: [],
      unavailableIds: [],
      ambiguousIds: [],
      deferredIds: [],
      keepOpen: true,
    }) : null;
    if (saved && saved.status === 'failed') {
      return NextResponse.json({ error: 'The import could not be saved.' }, { status: 500, headers });
    }
    const hydration: HydrationResult = willHydrate && session
      ? await hydratePosts({
        accessToken: session.accessToken,
        postIds: attempt,
        onBatch: saved ? (rows) => storeHydratedBatch(ownerId, saved.runId, rows) : undefined,
      })
      : { rows: [], missing: [], deferred: [], ambiguous: [], remaining: [], error: coolingDown ? 'x_retry_cooldown' : sessionError };
    if (sessionRetryAt) await storeHydrationCooldown(ownerId, sessionRetryAt);
    if (hydration.retryAt) await storeHydrationCooldown(ownerId, hydration.retryAt);
    const result = await runBookmarkImport({
      ...importBase,
      resumeRunId: saved?.runId ?? importBase.resumeRunId,
      hydratedRows: saved ? [] : hydration.rows,
      hydratedCount: saved ? hydration.rows.length : undefined,
      unavailableIds: hydration.missing,
      ambiguousIds: hydration.ambiguous,
      deferredIds: hydration.deferred,
    });
    const overview = await loadImportOverview(ownerId);
    const body = {
      runId: result.runId,
      status: result.status,
      error: result.error,
      format: parsed.format,
      received,
      inserted: result.inserted,
      upgraded: result.upgraded,
      unchanged: result.unchanged,
      skipped: result.skipped ?? parsed.skipped,
      duplicates: parsed.duplicates,
      resumedFrom: result.resumedFrom,
      hydration: {
        available: Boolean(session),
        attempted: attempt.length,
        hydrated: result.hydrated ?? hydration.rows.length,
        unavailable: hydration.missing.length,
        remaining: overview.coverage.pendingHydration,
        error: hydration.error,
      },
      coverage: overview.coverage,
      details: parsed.errors,
    };
    const response = NextResponse.json(body, { status: result.status === 'complete' ? 200 : 500, headers });
    return active && session ? withRenewedSession(response, request, active.renewedCookie) : response;
  });
  if (!outcome.live) return NextResponse.json({ error: outcome.error }, { status: 401, headers });
  return outcome.value;
}
