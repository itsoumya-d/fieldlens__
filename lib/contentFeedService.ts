export type ClientPlatform = 'mobile' | 'tablet' | 'web' | 'webview';
export type InteractionKind = 'upvote' | 'bookmark' | 'comment';

export interface ViewportLayoutProfile {
  platform: ClientPlatform;
  columns: 1 | 2 | 3;
  maxExcerptChars: number;
  mediaAspectRatio: '4:3' | '16:9';
  supportsInlineReply: boolean;
}

export interface FeedItem {
  id: string;
  trade: string;
  title: string;
  excerpt: string;
  authorId: string;
  createdAt: string;
  upvoteCount: number;
  commentCount: number;
  viewerUpvoted?: boolean;
  viewerBookmarked?: boolean;
}

export interface DiscoveryFeedQuery {
  platform: ClientPlatform;
  widthPx?: number;
  trade?: string;
  cursor?: string;
  limit?: number;
}

export interface DiscoveryFeedPage {
  items: FeedItem[];
  nextCursor: string | null;
  hasMore: boolean;
  layout: ViewportLayoutProfile;
}

export interface ContentInteractionInput {
  userId: string;
  itemId: string;
  kind: InteractionKind;
  commentBody?: string;
}

export interface ContentInteractionReceipt {
  itemId: string;
  kind: InteractionKind;
  applied: boolean;
  upvoteCount: number;
  commentId?: string;
  recordedAt: string;
}

export interface FeedStoreError {
  message: string;
}

export interface FeedStoreClient {
  listFeed(params: {
    trade?: string;
    cursor?: string;
    limit: number;
  }): Promise<{ data: FeedItem[] | null; error: FeedStoreError | null }>;
  applyInteraction(params: {
    userId: string;
    itemId: string;
    kind: InteractionKind;
    commentBody?: string;
  }): Promise<{ data: ContentInteractionReceipt | null; error: FeedStoreError | null }>;
}

/** Raised when caller-supplied query or interaction fields violate contract rules. */
export class ContentFeedValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentFeedValidationError';
  }
}

/** Raised when the backing store times out, rejects, or returns an error payload. */
export class ContentFeedBackendError extends Error {
  readonly operation: 'listFeed' | 'applyInteraction';

  constructor(operation: 'listFeed' | 'applyInteraction', message: string, options?: ErrorOptions) {
    super(`Feed store ${operation} failed: ${message}`, options);
    this.name = 'ContentFeedBackendError';
    this.operation = operation;
  }
}

const VALID_PLATFORMS = new Set<ClientPlatform>(['mobile', 'tablet', 'web', 'webview']);
const VALID_INTERACTIONS = new Set<InteractionKind>(['upvote', 'bookmark', 'comment']);
const MIN_LIMIT = 1;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const MAX_COMMENT_LENGTH = 1000;

/**
 * Derive responsive column density and capability flags for mobile, WebView,
 * tablet, and desktop web containers from device width breakpoints.
 */
export function resolveViewportProfile(
  platform: ClientPlatform,
  widthPx?: number
): ViewportLayoutProfile {
  if (!VALID_PLATFORMS.has(platform)) {
    throw new ContentFeedValidationError(`Unsupported client platform: '${String(platform)}'`);
  }
  if (widthPx !== undefined && (!Number.isFinite(widthPx) || widthPx <= 0)) {
    throw new ContentFeedValidationError('widthPx must be a finite positive number');
  }

  if (platform === 'webview' || platform === 'mobile' || (widthPx !== undefined && widthPx < 640)) {
    return {
      platform,
      columns: 1,
      maxExcerptChars: platform === 'webview' ? 120 : 160,
      mediaAspectRatio: '4:3',
      supportsInlineReply: platform !== 'webview',
    };
  }

  if (platform === 'tablet' || (widthPx !== undefined && widthPx < 1024)) {
    return {
      platform,
      columns: 2,
      maxExcerptChars: 200,
      mediaAspectRatio: '16:9',
      supportsInlineReply: true,
    };
  }

  return {
    platform,
    columns: 3,
    maxExcerptChars: 240,
    mediaAspectRatio: '16:9',
    supportsInlineReply: true,
  };
}

function validateCursor(cursor: string | undefined): string | undefined {
  if (cursor === undefined) return undefined;
  const trimmed = cursor.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
    throw new ContentFeedValidationError('cursor must be a valid ISO timestamp string');
  }
  return trimmed;
}

/**
 * Fetch a validated, deduplicated, cursor-paginated content discovery page
 * together with the responsive viewport layout metadata for the client target.
 */
export async function fetchDiscoveryFeed(
  client: FeedStoreClient,
  query: DiscoveryFeedQuery
): Promise<DiscoveryFeedPage> {
  const layout = resolveViewportProfile(query.platform, query.widthPx);
  const limit = query.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < MIN_LIMIT || limit > MAX_LIMIT) {
    throw new ContentFeedValidationError(`limit must be an integer between ${MIN_LIMIT} and ${MAX_LIMIT}`);
  }
  const cursor = validateCursor(query.cursor);
  const trade = query.trade?.trim() ? query.trade.trim() : undefined;

  let response: { data: FeedItem[] | null; error: FeedStoreError | null };
  try {
    response = await client.listFeed({ trade, cursor, limit: limit + 1 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ContentFeedBackendError('listFeed', msg, { cause: err });
  }

  if (response.error) {
    throw new ContentFeedBackendError('listFeed', response.error.message);
  }

  const rows = response.data ?? [];
  const seen = new Set<string>();
  const unique: FeedItem[] = [];
  for (const row of rows) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      unique.push({
        ...row,
        upvoteCount: Math.max(0, row.upvoteCount),
        commentCount: Math.max(0, row.commentCount),
      });
    }
  }

  const hasMore = unique.length > limit;
  const items = hasMore ? unique.slice(0, limit) : unique;
  const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].createdAt : null;

  return { items, nextCursor, hasMore, layout };
}

/**
 * Validate and submit an upvote toggle, bookmark toggle, or discussion comment
 * against the backing store with structured error propagation.
 */
export async function submitContentInteraction(
  client: FeedStoreClient,
  input: ContentInteractionInput
): Promise<ContentInteractionReceipt> {
  const userId = input.userId?.trim();
  const itemId = input.itemId?.trim();
  if (!userId) {
    throw new ContentFeedValidationError('userId is required');
  }
  if (!itemId) {
    throw new ContentFeedValidationError('itemId is required');
  }
  if (!VALID_INTERACTIONS.has(input.kind)) {
    throw new ContentFeedValidationError(`Unsupported interaction kind: '${String(input.kind)}'`);
  }

  let commentBody: string | undefined;
  if (input.kind === 'comment') {
    commentBody = input.commentBody?.trim();
    if (!commentBody) {
      throw new ContentFeedValidationError('commentBody cannot be empty for comment interactions');
    }
    if (commentBody.length > MAX_COMMENT_LENGTH) {
      throw new ContentFeedValidationError(`commentBody exceeds ${MAX_COMMENT_LENGTH} characters`);
    }
  }

  let response: { data: ContentInteractionReceipt | null; error: FeedStoreError | null };
  try {
    response = await client.applyInteraction({ userId, itemId, kind: input.kind, commentBody });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ContentFeedBackendError('applyInteraction', msg, { cause: err });
  }

  if (response.error || !response.data) {
    throw new ContentFeedBackendError('applyInteraction', response.error?.message ?? 'Empty interaction receipt');
  }

  return {
    ...response.data,
    upvoteCount: Math.max(0, response.data.upvoteCount),
  };
}
