import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { dropUnavailableIds, filterNonApiIds, loadImportOverview, loadPendingHydrationIds, runBookmarkImport, uploadMismatchesRun } from '@/db/bookmark-import';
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
import { hydratePosts, type HydrationResult } from '@/lib/x-posts';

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

  if (await uploadMismatchesRun({ ownerId, rows: parsed.rows, idsOnly: parsed.idsOnly, idTimes: parsed.idTimes, resumeRunId: resumeParam ?? undefined })) {
    return NextResponse.json({ error: 'This upload differs from the run being resumed. Send the original file or start a new import.' },
      { status: 409, headers });
  }

  const active = hydrateMode === 'off' ? null : await getActiveXSession(request);
  const session = active && active.session.profile.id === ownerId ? active.session : null;

  const wantsAuthor = parsed.rows.filter(needsAuthorHydration).map((row) => row.postId);
  const fromPayload = await filterNonApiIds(ownerId, [...parsed.idsOnly, ...wantsAuthor]);
  const carried = hydrateMode === 'off' ? [] : await loadPendingHydrationIds(ownerId, MAX_HYDRATE_PER_REQUEST);
  const candidates = [...new Set([...await dropUnavailableIds(ownerId, fromPayload), ...carried])];
  const attempt = session ? candidates.slice(0, MAX_HYDRATE_PER_REQUEST) : [];

  const hydration: HydrationResult = attempt.length && session
    ? await hydratePosts({ accessToken: session.accessToken, postIds: attempt })
    : { rows: [], missing: [], deferred: [], ambiguous: [], remaining: [] };
  const hydratedIds = hydration.rows.map((row) => row.postId);
  const rowTimes = new Map(parsed.rows.map((row) => [row.postId, row.bookmarkedAt]));

  const outcome = await withLiveOwner(ownerId, () => runBookmarkImport({
    ownerId,
    format: parsed.format,
    label: cleanLabel(params.get('label')),
    rows: parsed.rows,
    hydratedRows: hydration.rows,
    skipped: parsed.skipped,
    idsOnly: parsed.idsOnly,
    idTimes: parsed.idTimes,
    queue: fromPayload.map((postId) => ({ postId, bookmarkedAt: rowTimes.get(postId) ?? parsed.idTimes[postId] })),
    unavailableIds: hydration.missing,
    ambiguousIds: hydration.ambiguous,
    deferredIds: hydration.deferred,
    resumeRunId: resumeParam ?? undefined,
  }));
  if (!outcome.live) return NextResponse.json({ error: outcome.error }, { status: 401, headers });
  const result = outcome.value;
  if (result.error === 'resume_mismatch') {
    return NextResponse.json({ error: 'This upload differs from the run being resumed. Send the original file or start a new import.', runId: result.runId },
      { status: 409, headers });
  }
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
    skipped: parsed.skipped,
    duplicates: parsed.duplicates,
    resumedFrom: result.resumedFrom,
    hydration: {
      available: Boolean(session),
      attempted: attempt.length,
      hydrated: hydratedIds.length,
      unavailable: hydration.missing.length,
      remaining: overview.coverage.pendingHydration,
      error: hydration.error,
    },
    coverage: overview.coverage,
    details: parsed.errors,
  };
  const response = NextResponse.json(body, { status: result.status === 'complete' ? 200 : 500, headers });
  return active && session ? withRenewedSession(response, request, active.renewedCookie) : response;
}
