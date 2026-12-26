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

## AI Assessment Verify-and-Repair Loop

`lib/assessmentVerifyRepair.ts` scores AI inspection payloads (`0..100`) against `lib/rubric.json`, repairs deterministic format/missing-field/bounds defects across up to 3 JSONL-ledgered rounds (`verifyAssessment`, `repairAssessment`), and leaves non-mechanical judgment faults untouched for human review (`0 / 6 -> 6 / 6` tests passing, broken fixture score `30 -> 100`).

| Check (`lib/rubric.json`) | Weight | Mechanical | Rule |
| --- | ---: | :---: | --- |
| `result_enum_format` | 20 | yes | Lowercase valid enum (`correct`, `warning`, `error`, `unclear`) |
| `details_array_trimmed` | 20 | yes | Non-empty array of trimmed strings |
| `confidence_bounds` | 15 | yes | Finite confidence score in `[0, 1]` |
| `code_reference_format` | 15 | yes | `null` or trimmed uppercase code section |
| `diagnostic_message_present` | 15 | no | Non-empty summary (`>= 5` chars); escalated if blank |
| `actionable_recommendation_present` | 15 | no | Concrete next-step text (`>= 5` chars); escalated if blank |

```ts
import { repairAssessment, verifyAssessment } from './lib/assessmentVerifyRepair';

const before = verifyAssessment({ result: ' WARN ', message: 'Drain slope low', details: 'Check 2% grade;', codeReference: 'none', recommendation: 'Adjust hanger spacing.', confidence: 1.4 });
const repaired = repairAssessment({ result: ' WARN ', message: 'Drain slope low', details: 'Check 2% grade;', codeReference: 'none', recommendation: 'Adjust hanger spacing.', confidence: 1.4 });
console.log(before.score, repaired.finalScore, repaired.rounds); // 30 -> 100 in 1 round
```

```sh
npx jest __tests__/lib/assessmentVerifyRepair.test.ts
```

Limits: verifies schema structure and deterministic formatting/bounds rather than calling live vision models to author missing diagnostic findings or domain safety recommendations.

## Cross-Platform Member Engagement Sync

`lib/crossPlatformSync.ts` provides typed end-to-end routing and strict unit/range verification for member-facing surfaces across iOS (`swift_native` / `rn_shared`), Android (`kotlin_native` / `rn_shared`), and Web (`web_dom`). It refuses unit-less, non-finite, or out-of-range biometric/telemetry values without guessing (`0/10` bad inputs refused in naive pass-through vs `10/10` refused in `runEngagementValidationEval`), validates `<= 16.0 ms` frame budgets, and wraps transport failures cleanly in `EngagementTransportError`.

```ts
import { runEngagementValidationEval, shipMemberEngagementEvent } from './lib/crossPlatformSync';

console.log(runEngagementValidationEval());
// { totalBadInputs: 10, baselineRefused: 0, validatorRefused: 10 }
```

```sh
npx jest __tests__/lib/crossPlatformSync.test.ts
```

Limits: verifies unit contracts, bridge selection, frame budgets, and transport error propagation with an injected `EngagementTransport`; physical device HealthKit/Health Connect permissions and APNs/FCM token delivery require device runtime integration.

## Enterprise OIDC / PKCE Session Guard

`lib/oidcSessionGuard.ts` validates OAuth 2.0 PKCE callbacks (`state` constant-time match, auth code presence, RFC 7636 `code_verifier` length `43..128`), ID-token claims (`iss`, `aud`, `sub`, `exp`, `nbf`, `nonce`), and session refresh envelopes in pure Hermes/Web/Node-compatible TypeScript with zero new dependencies.

```sh
npx jest __tests__/lib/oidcSessionGuard.test.ts
```

Measured via `runOidcGuardEval` (`7/7` Jest tests passing): format-only JWT check **`5 / 13`** -> `validateIdTokenClaims` **`13 / 13`**. Limits: validates callback parameters and decoded JWT claims offline; cryptographic RS256 JWKS signature verification and OS secure-store persistence run in the backend/device auth layer.


## Weekly Store Release & Rollout Gate

`lib/releaseReadinessGate.ts` gates weekly iOS and Android React Native store releases on semver validity, build-number monotonicity, signing state, bundle size, cold-start time, 60fps `p95FrameTimeMs` budget (`16.67 ms`), crash-free rate (`>= 0.995`), ANR rate (`<= 0.004`), and optional `telemetryProbe` input (`ship` / `hold` / `halt` with staged rollout progression and coded `ReleaseGateError` errors).

```sh
npx jest __tests__/lib/releaseReadinessGate.test.ts
```

Measured via `runReleaseGateEval()` (`7/7` Jest tests passing): build-number-only baseline **`5 / 12`** -> `evaluateStoreRelease` **`12 / 12`**. Limits: validates declarative release snapshots and injected `telemetryProbe` callbacks offline; store-review submission, signing keystores, and live Sentry/Play Console polling run in CI/release tooling.

## Use it from an agent

```sh
git clone https://github.com/itsoumya-d/fieldlens__.git && cd fieldlens__
mkdir -p ~/.claude/skills && cp -r skills/fieldlens-verify ~/.claude/skills/
npm ci
```

First prompt to give Claude Code, Codex, or Cursor: `Run the fieldlens-verify skill on this checkout and report each step result before proposing any edits.`

## Documentation

- [Offline queue semantics and regression coverage](tests/README.md)
- [Runtime migration and verification](docs/runtime-baseline.md)
- `saas-docs/` contains product documentation; older version/build claims there
  are not evidence that those flows have been validated against this baseline.
