export type ImportSource = 'archive' | 'capture' | 'x_api';
export type ImportFormat = 'archive' | 'capture' | 'ids';

export const UNKNOWN_AUTHOR_ID = 'unknown';
export const MAX_IMPORT_ROWS = 50_000;
export const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_LENGTH = 25_000;
const MAX_ENTITIES_JSON = 50_000;
const MAX_HASHTAGS = 20;
const MAX_ERRORS = 10;

export type ImportRow = {
  postId: string;
  authorId: string;
  authorUsername: string;
  authorName: string;
  authorProfileImageUrl?: string;
  text: string;
  createdAt?: string;
  language?: string;
  entities: Record<string, unknown>;
  metrics: Record<string, unknown>;
  hashtags: string[];
  source: ImportSource;
  bookmarkedAt?: number;
};

export type ParsedImport = {
  format: ImportFormat;
  rows: ImportRow[];
  idsOnly: string[];
  idTimes: Record<string, number>;
  skipped: number;
  duplicates: number;
  errors: string[];
};

type Json = unknown;
type Obj = Record<string, Json>;
type JsonReviver = (key: string, value: unknown, context?: { source?: string }) => unknown;

const SOURCE_RANK: Record<ImportSource, number> = { archive: 1, capture: 2, x_api: 3 };
const WRAPPER_KEYS = ['bookmark', 'tweet', 'post'];
const ARCHIVE_WRAPPERS = ['bookmark'];
const ID_KEYS = ['tweetId', 'tweet_id', 'rest_id', 'id_str', 'postId', 'post_id', 'id'];
const TEXT_KEYS = ['fullText', 'full_text', 'text', 'content'];
const URL_KEYS = ['expandedUrl', 'expanded_url', 'tweetUrl', 'tweet_url', 'permalink', 'url', 'link'];
const LIST_KEYS = ['data', 'bookmarks', 'tweets', 'posts', 'items', 'results'];
const ARCHIVE_PREFIX = /^window\.YTD\.([A-Za-z0-9_.]+)\s*=\s*/;
const BOOKMARK_ARCHIVE = /^bookmarks?(?:\.|$)/;
const STATUS_URL = /^https?:\/\/(?:www\.|mobile\.|m\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx)\.com\/(?:([A-Za-z0-9_]{1,15})|i(?:\/web)?)\/status(?:es)?\/(\d{1,25})(?:[/?#]|$)/i;
const POST_ID = /^[1-9]\d{0,18}$/;
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

export function sourceRank(source: ImportSource) {
  return SOURCE_RANK[source];
}

export function needsAuthorHydration(row: Pick<ImportRow, 'authorId'>) {
  return !POST_ID.test(row.authorId);
}

export function parseJsonLossless(text: string): unknown {
  const reviver: JsonReviver = (_key, value, context) => (
    typeof value === 'number' && !Number.isSafeInteger(value) && Number.isInteger(value) && context?.source
      ? context.source
      : value
  );
  return JSON.parse(text, reviver as Parameters<typeof JSON.parse>[1]);
}

function isObject(value: Json): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: Json): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return undefined;
}

function firstString(source: Obj | undefined, keys: string[]): string | undefined {
  if (!source) return undefined;
  for (const key of keys) {
    const value = asString(source[key]);
    if (value) return value;
  }
  return undefined;
}

function asObject(value: Json): Obj | undefined {
  return isObject(value) ? value : undefined;
}

export function postIdFromString(value: string): { postId: string; handle?: string } | null {
  const trimmed = value.trim();
  if (POST_ID.test(trimmed)) return { postId: trimmed };
  const match = STATUS_URL.exec(trimmed);
  if (!match || !POST_ID.test(match[2])) return null;
  return { postId: match[2], handle: match[1] && HANDLE.test(match[1]) ? match[1] : undefined };
}

function normalizeDate(value: Json): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value > 1e11 ? value : value * 1000;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const text = asString(value);
  if (!text) return undefined;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function normalizeMillis(value: Json): number | undefined {
  const iso = normalizeDate(value);
  return iso ? Date.parse(iso) : undefined;
}

function unwrap(raw: Obj): Obj {
  let current = raw;
  for (let depth = 0; depth < 4; depth += 1) {
    const result = asObject(current.result) ?? asObject(asObject(current.tweet_results)?.result);
    const wrapped = WRAPPER_KEYS.map((key) => asObject(current[key])).find(Boolean) ?? result;
    if (!wrapped) return current;
    current = wrapped;
  }
  return current;
}

function normalizeEntities(raw: Obj): Obj {
  const entities = { ...raw };
  for (const key of ['urls', 'hashtags', 'mentions', 'cashtags']) {
    const value = raw[key];
    const items: Obj[] = [];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isObject(item)) items.push(item);
        else if (typeof item === 'string') {
          if (key === 'urls') {
            if (/^https?:\/\//i.test(item)) items.push({ url: item, expanded_url: item });
          } else if (key === 'mentions') items.push({ username: item });
          else items.push({ tag: item });
        }
      }
    }
    if (items.length) entities[key] = items;
    else delete entities[key];
  }
  return entities;
}

function hashtagsFrom(entities: Obj, text: string): string[] {
  const tags = new Set<string>();
  const list = Array.isArray(entities.hashtags) ? entities.hashtags : [];
  for (const item of list) {
    const tag = isObject(item) ? asString(item.tag) ?? asString(item.text) : asString(item);
    if (tag) tags.add(tag.replace(/^#/, ''));
  }
  if (tags.size === 0) {
    for (const match of text.matchAll(/(?:^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_]{1,48})/gu)) tags.add(match[1]);
  }
  return [...tags].slice(0, MAX_HASHTAGS);
}

function metricsFrom(post: Obj, legacy: Obj | undefined): Obj {
  const direct = asObject(post.public_metrics) ?? asObject(post.publicMetrics);
  if (direct) return direct;
  if (!legacy) return {};
  const metrics: Obj = {};
  const pairs: Array<[string, string]> = [['like_count', 'favorite_count'], ['retweet_count', 'retweet_count'],
    ['reply_count', 'reply_count'], ['quote_count', 'quote_count']];
  for (const [target, key] of pairs) {
    if (typeof legacy[key] === 'number') metrics[target] = legacy[key];
  }
  return metrics;
}

type NormalizeContext = { users: Map<string, Obj>; fallbackSource: ImportSource };

export type NormalizedItem =
  | { kind: 'row'; row: ImportRow }
  | { kind: 'id'; postId: string; bookmarkedAt?: number }
  | { kind: 'invalid'; reason: string };

function bookmarkedAtOf(post: Obj, raw: Obj) {
  return normalizeMillis(post.bookmarked_at ?? post.bookmarkedAt ?? post.saved_at ?? post.savedAt
    ?? raw.bookmarked_at ?? raw.bookmarkedAt);
}

function authorQuality(row: ImportRow) {
  if (POST_ID.test(row.authorId)) return 3;
  return row.authorId.startsWith('handle:') ? 2 : 1;
}

const ENTITY_MERGE_KEYS: Record<string, string> = { urls: 'expanded_url', mentions: 'username', hashtags: 'tag', cashtags: 'tag' };

function entityKey(kind: string, item: unknown) {
  if (!item || typeof item !== 'object') return undefined;
  const entity = item as Record<string, unknown>;
  const key = entity[ENTITY_MERGE_KEYS[kind]] || (kind === 'urls' ? entity.url : undefined);
  return typeof key === 'string' && key ? key : undefined;
}

function populatedField(value: unknown) {
  return value !== undefined && value !== null && value !== '';
}

function mergeEntityEntry(preferred: unknown, other: unknown) {
  if (!preferred || typeof preferred !== 'object' || !other || typeof other !== 'object') return preferred;
  const merged: Record<string, unknown> = { ...(other as Record<string, unknown>), ...(preferred as Record<string, unknown>) };
  for (const [field, value] of Object.entries(other as Record<string, unknown>)) {
    if (!populatedField(merged[field]) && populatedField(value)) merged[field] = value;
  }
  return merged;
}

export function mergeEntities(preferred: Record<string, unknown>, other: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...other, ...preferred };
  for (const kind of Object.keys(ENTITY_MERGE_KEYS)) {
    const first = preferred[kind];
    const second = other[kind];
    if (!Array.isArray(first) && !Array.isArray(second)) continue;
    const items: unknown[] = Array.isArray(first) ? [...first] : [];
    const indexByKey = new Map<string, number>();
    items.forEach((item, index) => {
      const key = entityKey(kind, item);
      if (key && !indexByKey.has(key)) indexByKey.set(key, index);
    });
    for (const item of Array.isArray(second) ? second : []) {
      const key = entityKey(kind, item);
      if (key && indexByKey.has(key)) {
        const index = indexByKey.get(key)!;
        items[index] = mergeEntityEntry(items[index], item);
        continue;
      }
      if (!key && items.some((existing) => JSON.stringify(existing) === JSON.stringify(item))) continue;
      items.push(item);
      if (key) indexByKey.set(key, items.length - 1);
    }
    if (items.length) merged[kind] = items;
    else delete merged[kind];
  }
  return merged;
}
function mergeRows(existing: ImportRow, incoming: ImportRow): ImportRow {
  const [base, other] = prefersIncoming(existing, incoming) ? [incoming, existing] : [existing, incoming];
  const author = authorQuality(other) > authorQuality(base) ? other : base;
  const fallback = author === base ? other : base;
  const sameAuthor = author.authorId === fallback.authorId;
  const populated = (value: string) => !['', 'unknown', 'Unknown author'].includes(value.trim());
  const longerJson = <T extends object>(a: T, b: T): T => JSON.stringify(b).length > JSON.stringify(a).length ? b : a;
  return {
    ...base,
    authorId: author.authorId,
    authorUsername: sameAuthor && !populated(author.authorUsername) && populated(fallback.authorUsername)
      ? fallback.authorUsername : author.authorUsername,
    authorName: sameAuthor && !populated(author.authorName) && populated(fallback.authorName)
      ? fallback.authorName : author.authorName,
    authorProfileImageUrl: author.authorProfileImageUrl ?? base.authorProfileImageUrl ?? other.authorProfileImageUrl,
    text: other.text.length > base.text.length ? other.text : base.text,
    createdAt: base.createdAt ?? other.createdAt,
    language: base.language ?? other.language,
    entities: mergeEntities(base.entities, other.entities),
    metrics: longerJson(base.metrics, other.metrics),
    hashtags: [...new Set([...base.hashtags, ...other.hashtags])],
    bookmarkedAt: base.bookmarkedAt ?? other.bookmarkedAt,
  };
}

function prefersIncoming(existing: ImportRow, incoming: ImportRow) {
  if (sourceRank(incoming.source) !== sourceRank(existing.source)) return sourceRank(incoming.source) > sourceRank(existing.source);
  return needsAuthorHydration(existing) && !needsAuthorHydration(incoming);
}

export function normalizeItem(raw: Json, context: NormalizeContext): NormalizedItem {
  if (typeof raw === 'string' || typeof raw === 'number') {
    const found = postIdFromString(String(raw));
    return found ? { kind: 'id', postId: found.postId } : { kind: 'invalid', reason: 'not a post ID or status URL' };
  }
  if (!isObject(raw)) return { kind: 'invalid', reason: 'not an object' };
  const wrapped = ARCHIVE_WRAPPERS.some((key) => isObject(raw[key]));
  const post = unwrap(raw);
  const legacy = asObject(post.legacy);
  const urlValue = firstString(post, URL_KEYS) ?? firstString(legacy, URL_KEYS);
  const fromUrl = urlValue ? postIdFromString(urlValue) : null;
  const idCandidate = firstString(post, ID_KEYS) ?? firstString(legacy, ['id_str']);
  const postId = idCandidate && POST_ID.test(idCandidate) ? idCandidate : fromUrl?.postId;
  if (!postId) return { kind: 'invalid', reason: 'missing post ID' };

  const text = (firstString(post, TEXT_KEYS) ?? firstString(legacy, TEXT_KEYS) ?? '').slice(0, MAX_TEXT_LENGTH);
  if (!text) return { kind: 'id', postId, bookmarkedAt: bookmarkedAtOf(post, raw) };

  const rawAuthorId = firstString(post, ['author_id', 'authorId', 'user_id', 'user_id_str']) ?? firstString(legacy, ['user_id_str']);
  const userObject = asObject(post.user) ?? asObject(post.author)
    ?? asObject(asObject(asObject(post.core)?.user_results)?.result)
    ?? (rawAuthorId ? context.users.get(rawAuthorId) : undefined);
  const userLegacy = asObject(userObject?.legacy) ?? userObject;
  const userCore = asObject(userObject?.core);
  const authorId = rawAuthorId ?? firstString(userObject, ['rest_id', 'id_str', 'id']);
  const handleCandidate = (firstString(post, ['author_username', 'authorUsername', 'username', 'screen_name', 'handle'])
    ?? firstString(userLegacy, ['screen_name', 'username']) ?? firstString(userCore, ['screen_name']) ?? fromUrl?.handle)
    ?.replace(/^@/, '');
  const handle = handleCandidate && HANDLE.test(handleCandidate) ? handleCandidate : undefined;
  const name = firstString(post, ['author_name', 'authorName']) ?? firstString(userLegacy, ['name']) ?? firstString(userCore, ['name']);
  const image = firstString(userLegacy, ['profile_image_url_https', 'profile_image_url']);

  const entitiesRaw = normalizeEntities(asObject(post.entities) ?? asObject(legacy?.entities) ?? {});
  const entities = JSON.stringify(entitiesRaw).length > MAX_ENTITIES_JSON ? {} : entitiesRaw;
  const resolvedAuthorId = authorId && POST_ID.test(authorId)
    ? authorId
    : handle ? ('handle:' + handle.toLowerCase()) : UNKNOWN_AUTHOR_ID;

  return {
    kind: 'row',
    row: {
      postId,
      authorId: resolvedAuthorId,
      authorUsername: handle ?? 'unknown',
      authorName: name ?? (handle ? '@' + handle : 'Unknown author'),
      authorProfileImageUrl: image && /^https:\/\//.test(image) ? image : undefined,
      text,
      createdAt: normalizeDate(post.created_at ?? post.createdAt ?? legacy?.created_at),
      language: firstString(post, ['lang', 'language']) ?? firstString(legacy, ['lang']),
      entities,
      metrics: metricsFrom(post, legacy),
      hashtags: hashtagsFrom(entities, text),
      source: wrapped ? 'archive' : context.fallbackSource,
      bookmarkedAt: bookmarkedAtOf(post, raw),
    },
  };
}

function usersFrom(root: Json): Map<string, Obj> {
  const users = new Map<string, Obj>();
  const includes = isObject(root) ? asObject(root.includes) : undefined;
  const list = Array.isArray(includes?.users) ? includes.users : [];
  for (const user of list) {
    if (isObject(user)) {
      const userId = asString(user.id);
      if (userId) users.set(userId, user);
    }
  }
  return users;
}

function listFrom(root: Json): Json[] | null {
  if (Array.isArray(root)) return root;
  if (!isObject(root)) return null;
  for (const key of LIST_KEYS) {
    const value = root[key];
    if (Array.isArray(value)) return value;
    if (isObject(value) && Array.isArray(value.data)) return value.data;
  }
  return [root];
}

function emptyResult(format: ImportFormat): ParsedImport {
  return { format, rows: [], idsOnly: [], idTimes: {}, skipped: 0, duplicates: 0, errors: [] };
}

function collect(items: Json[], format: ImportFormat, context: NormalizeContext, result: ParsedImport) {
  const rows = new Map<string, ImportRow>();
  const ids = new Set<string>();
  const times = new Map<string, number>();
  items.forEach((item, index) => {
    const normalized = normalizeItem(item, context);
    if (normalized.kind === 'invalid') {
      result.skipped += 1;
      if (result.errors.length < MAX_ERRORS) result.errors.push('Item ' + (index + 1) + ': ' + normalized.reason + '.');
      return;
    }
    if (normalized.kind === 'id') {
      if (ids.has(normalized.postId) || rows.has(normalized.postId)) result.duplicates += 1;
      const held = rows.get(normalized.postId);
      if (held) {
        if (held.bookmarkedAt === undefined && normalized.bookmarkedAt !== undefined) rows.set(held.postId, { ...held, bookmarkedAt: normalized.bookmarkedAt });
        return;
      }
      ids.add(normalized.postId);
      if (normalized.bookmarkedAt !== undefined && times.get(normalized.postId) === undefined) times.set(normalized.postId, normalized.bookmarkedAt);
      return;
    }
    const existing = rows.get(normalized.row.postId);
    if (existing) {
      result.duplicates += 1;
      rows.set(existing.postId, mergeRows(existing, normalized.row));
      return;
    }
    const earlier = times.get(normalized.row.postId);
    rows.set(normalized.row.postId, normalized.row.bookmarkedAt === undefined && earlier !== undefined ? { ...normalized.row, bookmarkedAt: earlier } : normalized.row);
  });
  result.rows = [...rows.values()];
  result.idsOnly = [...ids].filter((postId) => !rows.has(postId));
  result.idTimes = Object.fromEntries(result.idsOnly.flatMap((postId) => times.has(postId) ? [[postId, times.get(postId)!]] : []));
  result.format = format;
}

export function parseImportPayload(raw: string): ParsedImport {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) {
    const empty = emptyResult('capture');
    empty.errors.push('The import is empty.');
    return empty;
  }
  const prefix = ARCHIVE_PREFIX.exec(text);
  if (prefix) {
    const result = emptyResult('archive');
    if (!BOOKMARK_ARCHIVE.test(prefix[1])) {
      result.errors.push('This is the X archive file for ' + prefix[1] + ', not bookmarks. Upload bookmarks.js.');
      return result;
    }
    let root: Json;
    try {
      root = parseJsonLossless(text.slice(prefix[0].length).replace(/;\s*$/, ''));
    } catch {
      result.errors.push('The archive file is not valid JSON after the window.YTD prefix.');
      return result;
    }
    const list = listFrom(root);
    if (!list || list.length > MAX_IMPORT_ROWS) {
      result.errors.push(list ? 'Too many items; the limit is ' + MAX_IMPORT_ROWS + '.' : 'The archive file has no list of bookmarks.');
      return result;
    }
    collect(list, 'archive', { users: usersFrom(root), fallbackSource: 'archive' }, result);
    return result;
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const ndjson = lines.length > 1 && lines.some((line) => line.startsWith('{') || line.startsWith('['));
  if (text.startsWith('[') || text.startsWith('{') || ndjson) {
    let root: Json | undefined;
    try {
      root = parseJsonLossless(text);
    } catch {
      root = undefined;
    }
    if (root !== undefined) return fromCapture(listFrom(root), usersFrom(root));

    const items: Json[] = [];
    const result = emptyResult('capture');
    for (const [index, line] of lines.entries()) {
      try {
        items.push(parseJsonLossless(line));
      } catch {
        result.skipped += 1;
        if (result.errors.length < MAX_ERRORS) result.errors.push('Line ' + (index + 1) + ': not valid JSON.');
      }
    }
    return fromCapture(items, new Map(), result);
  }
  return parseIdList(text);
}

function fromCapture(list: Json[] | null, users: Map<string, Obj>, base?: ParsedImport): ParsedImport {
  const result = base ?? emptyResult('capture');
  if (!list) {
    result.errors.push('Expected a list of bookmark objects.');
    return result;
  }
  if (list.length > MAX_IMPORT_ROWS) {
    result.errors.push('Too many items; the limit is ' + MAX_IMPORT_ROWS + '.');
    return result;
  }
  const allIds = list.length > 0 && list.every((item) => typeof item === 'string' || typeof item === 'number');
  collect(list, allIds ? 'ids' : 'capture', { users, fallbackSource: 'capture' }, result);
  return result;
}

function parseIdList(text: string): ParsedImport {
  const result = emptyResult('ids');
  const ids = new Set<string>();
  const tokens = text.split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('\n').split(/[\s,]+/).filter(Boolean);
  if (tokens.length > MAX_IMPORT_ROWS) {
    result.errors.push('Too many items; the limit is ' + MAX_IMPORT_ROWS + '.');
    return result;
  }
  tokens.forEach((token, index) => {
    const found = postIdFromString(token);
    if (!found) {
      result.skipped += 1;
      if (result.errors.length < MAX_ERRORS) result.errors.push('Item ' + (index + 1) + ': not a post ID or status URL.');
      return;
    }
    if (ids.has(found.postId)) result.duplicates += 1;
    ids.add(found.postId);
  });
  result.idsOnly = [...ids];
  return result;
}
