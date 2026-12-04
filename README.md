# FieldLens

AI coaching app for tradespeople. Point your camera at your work, get AI feedback.

## Runtime

- Expo SDK 55 (React 19.2.0 / React Native 0.83.10), Expo Router
- TypeScript, NativeWind 4 / Tailwind CSS 3
- Supabase (Auth, DB, Storage and Edge Functions)
- OpenAI image/audio services via Supabase Edge Functions

## Setup

1. Use Node **24.19.0** (`nvm install && nvm use`) and npm **11.9.0**
   (`npm install --global npm@11.9.0`; the Node distribution may bundle a newer npm).
2. Run `npm ci`. The committed lockfile is the reproducible baseline; do not use
   `--force` or `--legacy-peer-deps` to bypass dependency conflicts.
3. Copy `.env.example` to `.env`. Set a sandbox Supabase URL and public anon key.
   Never place service-role keys or server provider secrets in `EXPO_PUBLIC_*`.
   Optional analytics, monitoring, RevenueCat and push keys can remain unset.
4. Run `npm run web` for web development, or `npm start` for native development.
   Native capabilities need a compatible device/development build and permissions.

## Checks

```sh
npm run typecheck
npm test
npx expo install --check
npx expo-doctor@1.20.4
npm run export:web -- --max-workers 2
```

`npm test` runs both the provider-free Node offline queue suite and Jest's
mocked component/library tests. TypeScript checks app and test source.
The pure transcription-format helper also has a focused typecheck. Supabase Edge
Function entrypoints use a separate Deno runtime and are not covered by the app compiler. No lint configuration currently exists.

For a **build-only check without a backend**, use the non-routable placeholders:

```sh
EXPO_PUBLIC_SUPABASE_URL=https://fieldlens-ci.invalid \
EXPO_PUBLIC_SUPABASE_ANON_KEY=fieldlens-ci-placeholder \
npm run export:web -- --max-workers 2
```

These values only allow bundling/static rendering. They do not make auth,
database queries, AI, uploads or purchases work. An export is not a device test
or a production-ready demo. Browser voice now has a stream-owning MediaRecorder adapter and provider-free
regression tests. The existing web startup lock is still unresolved; browser/device
and live transcription validation remain outstanding. See [browser voice](docs/web-voice-recording.md). See [runtime verification](docs/runtime-baseline.md)
for coverage and remaining limits.

## Content Discovery & WebView Feed Service

`lib/contentFeedService.ts` provides a typed, provider-agnostic discovery feed and discussion interaction layer across mobile, embedded WebView, tablet, and desktop web clients. It validates cursor pagination (`1..50` items), deduplicates page rows, computes responsive layout metadata (`resolveViewportProfile`), and checks comment/reaction payloads before persisting through an injected `FeedStoreClient`.

```ts
import { fetchDiscoveryFeed, submitContentInteraction } from './lib/contentFeedService';

const page = await fetchDiscoveryFeed(storeClient, {
  platform: 'webview',
  widthPx: 390,
  trade: 'electrical',
  limit: 20,
});

const receipt = await submitContentInteraction(storeClient, {
  userId: 'user-1',
  itemId: page.items[0].id,
  kind: 'upvote',
});
```

Limits: this module expects an injected `FeedStoreClient` adapter and validates request/response contracts in application code; server-side row-level security policies, Redis caching, and notification fan-out are outside this module.

## Native Swift & Kotlin Parity Gate

`lib/nativeParityGate.ts` verifies React Native -> native Swift/Kotlin surface migrations against a `16.0 ms` frame stability budget, device-tier cold-start ceilings (`low_end_android`: `1200 ms`), scroll-stall counts, state-transition parity, and mandatory human-reviewer sign-off on AI-translated surfaces (`4 -> 0` frames over `16.0 ms`, `p95` `29.8 ms -> 15.9 ms` across baseline vs native fixture traces).

```sh
npx jest __tests__/lib/nativeParityGate.test.ts
```

Limits: evaluates offline profiler telemetry traces and state contracts in TypeScript; executing native Xcode (`XCTest`) or Android Gradle instrumentation suites on physical devices is not covered yet.

## Documentation

- [Offline queue semantics and regression coverage](tests/README.md)
- [Runtime migration and verification](docs/runtime-baseline.md)
- `saas-docs/` contains product documentation; older version/build claims there
  are not evidence that those flows have been validated against this baseline.
