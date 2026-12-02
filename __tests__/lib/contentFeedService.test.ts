import {
  ContentFeedBackendError,
  ContentFeedValidationError,
  FeedItem,
  FeedStoreClient,
  fetchDiscoveryFeed,
  resolveViewportProfile,
  submitContentInteraction,
} from '@/lib/contentFeedService';

function sampleItem(id: string, createdAt: string, upvoteCount = 3): FeedItem {
  return {
    id,
    trade: 'electrical',
    title: `Inspection note ${id}`,
    excerpt: 'Verify GFCI protection along kitchen countertop circuits per NEC 210.8.',
    authorId: 'user-1',
    createdAt,
    upvoteCount,
    commentCount: 1,
  };
}

describe('lib/contentFeedService', () => {
  it('returns paginated feed items and responsive WebView profile for normal requests', async () => {
    const client: FeedStoreClient = {
      listFeed: jest.fn().mockResolvedValue({
        data: [
          sampleItem('post-3', '2026-12-02T10:00:00Z'),
          sampleItem('post-2', '2026-12-02T09:00:00Z'),
          sampleItem('post-1', '2026-12-02T08:00:00Z'),
        ],
        error: null,
      }),
      applyInteraction: jest.fn(),
    };

    const page = await fetchDiscoveryFeed(client, {
      platform: 'webview',
      widthPx: 390,
      trade: ' electrical ',
      limit: 2,
    });

    expect(page.items.map((i) => i.id)).toEqual(['post-3', 'post-2']);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe('2026-12-02T09:00:00Z');
    expect(page.layout).toEqual({
      platform: 'webview',
      columns: 1,
      maxExcerptChars: 120,
      mediaAspectRatio: '4:3',
      supportsInlineReply: false,
    });
  });

  it('submits comments and toggles interactions cleanly', async () => {
    const applyInteraction = jest.fn().mockResolvedValue({
      data: {
        itemId: 'post-3',
        kind: 'comment',
        applied: true,
        upvoteCount: 4,
        commentId: 'c-42',
        recordedAt: '2026-12-02T10:05:00Z',
      },
      error: null,
    });
    const client: FeedStoreClient = { listFeed: jest.fn(), applyInteraction };

    const receipt = await submitContentInteraction(client, {
      userId: 'user-9',
      itemId: 'post-3',
      kind: 'comment',
      commentBody: '  Measured 20A branch breaker and grounded receptacle.  ',
    });

    expect(applyInteraction).toHaveBeenCalledWith({
      userId: 'user-9',
      itemId: 'post-3',
      kind: 'comment',
      commentBody: 'Measured 20A branch breaker and grounded receptacle.',
    });
    expect(receipt.commentId).toBe('c-42');
    expect(receipt.upvoteCount).toBe(4);
  });

  it('handles empty feed lists and rejects empty comment or actor fields', async () => {
    const client: FeedStoreClient = {
      listFeed: jest.fn().mockResolvedValue({ data: [], error: null }),
      applyInteraction: jest.fn(),
    };

    const emptyPage = await fetchDiscoveryFeed(client, { platform: 'mobile' });
    expect(emptyPage.items).toEqual([]);
    expect(emptyPage.hasMore).toBe(false);
    expect(emptyPage.nextCursor).toBeNull();

    await expect(
      submitContentInteraction(client, {
        userId: '   ',
        itemId: 'post-1',
        kind: 'bookmark',
      })
    ).rejects.toThrow(ContentFeedValidationError);

    await expect(
      submitContentInteraction(client, {
        userId: 'user-1',
        itemId: 'post-1',
        kind: 'comment',
        commentBody: '   ',
      })
    ).rejects.toThrow(ContentFeedValidationError);
  });

  it('rejects malformed platforms, invalid cursors, non-finite widths, and oversized comments', async () => {
    const client: FeedStoreClient = { listFeed: jest.fn(), applyInteraction: jest.fn() };

    expect(() => resolveViewportProfile('smartwatch' as never)).toThrow(ContentFeedValidationError);
    expect(() => resolveViewportProfile('web', Number.NaN)).toThrow(ContentFeedValidationError);

    await expect(
      fetchDiscoveryFeed(client, { platform: 'web', cursor: 'not-a-date' })
    ).rejects.toThrow(ContentFeedValidationError);

    await expect(
      submitContentInteraction(client, {
        userId: 'user-1',
        itemId: 'post-1',
        kind: 'comment',
        commentBody: 'x'.repeat(1001),
      })
    ).rejects.toThrow(ContentFeedValidationError);
  });

  it('enforces limit bounds, max comment boundary, and width breakpoints', async () => {
    const client: FeedStoreClient = {
      listFeed: jest.fn().mockResolvedValue({
        data: Array.from({ length: 50 }, (_, idx) => sampleItem(`id-${idx}`, '2026-12-02T00:00:00Z')),
        error: null,
      }),
      applyInteraction: jest.fn().mockResolvedValue({
        data: {
          itemId: 'post-1',
          kind: 'comment',
          applied: true,
          upvoteCount: 1,
          commentId: 'c-1000',
          recordedAt: '2026-12-02T10:00:00Z',
        },
        error: null,
      }),
    };

    expect(resolveViewportProfile('web', 639).columns).toBe(1);
    expect(resolveViewportProfile('web', 640).columns).toBe(2);
    expect(resolveViewportProfile('web', 1024).columns).toBe(3);

    const maxPage = await fetchDiscoveryFeed(client, { platform: 'web', limit: 50 });
    expect(maxPage.items).toHaveLength(50);
    expect(maxPage.hasMore).toBe(false);

    await expect(fetchDiscoveryFeed(client, { platform: 'web', limit: 51 })).rejects.toThrow(
      ContentFeedValidationError
    );

    const exactBoundary = await submitContentInteraction(client, {
      userId: 'user-1',
      itemId: 'post-1',
      kind: 'comment',
      commentBody: 'a'.repeat(1000),
    });
    expect(exactBoundary.commentId).toBe('c-1000');
  });

  it('surfaces backend timeouts and error payloads as ContentFeedBackendError', async () => {
    const timeoutClient: FeedStoreClient = {
      listFeed: jest.fn().mockRejectedValue(new Error('ETIMEDOUT querying feed')),
      applyInteraction: jest.fn().mockResolvedValue({
        data: null,
        error: { message: 'database write conflict' },
      }),
    };

    await expect(fetchDiscoveryFeed(timeoutClient, { platform: 'mobile' })).rejects.toMatchObject({
      name: 'ContentFeedBackendError',
      operation: 'listFeed',
    });

    await expect(
      submitContentInteraction(timeoutClient, { userId: 'u1', itemId: 'p1', kind: 'upvote' })
    ).rejects.toThrow(ContentFeedBackendError);
  });

  it('guarantees unique item IDs within limit and non-negative interaction counts', async () => {
    const client: FeedStoreClient = {
      listFeed: jest.fn().mockResolvedValue({
        data: [
          sampleItem('dup-1', '2026-12-02T12:00:00Z', -5),
          sampleItem('dup-1', '2026-12-02T12:00:00Z', 10),
          sampleItem('post-2', '2026-12-02T11:00:00Z', 2),
        ],
        error: null,
      }),
      applyInteraction: jest.fn().mockResolvedValue({
        data: {
          itemId: 'dup-1',
          kind: 'upvote',
          applied: false,
          upvoteCount: -3,
          recordedAt: '2026-12-02T12:01:00Z',
        },
        error: null,
      }),
    };

    const page = await fetchDiscoveryFeed(client, { platform: 'tablet', limit: 2 });
    const ids = page.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(page.items.length).toBeLessThanOrEqual(2);
    expect(page.items[0].upvoteCount).toBe(0);

    const receipt = await submitContentInteraction(client, {
      userId: 'u1',
      itemId: 'dup-1',
      kind: 'upvote',
    });
    expect(receipt.upvoteCount).toBeGreaterThanOrEqual(0);
  });
});
