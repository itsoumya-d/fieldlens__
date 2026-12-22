---
name: fieldlens-verify
description: Verify FieldLens TypeScript types, offline queue semantics, voice recording formatting, AI assessment rubric repair, and Expo dependency alignment before opening a pull request or shipping a change.
---

# FieldLens Verification Skill

## When to use

Use this skill whenever an agent (Claude Code, Codex, or Cursor) starts work in `fieldlens__`, reviews a pull request, or prepares to hand off a code change affecting React Native screens, offline sync, browser voice recording, or AI inspection payloads. Run steps 1–5 first (all read-only checks with zero backend credentials). Stop and ask for explicit human approval before editing any repository file, applying automated fixes, or running step 6, which writes build artifacts to `dist/`.

## Numbered steps

1. **Check the pinned Node and npm versions.**
   ```sh
   node --version && npm --version
   ```
   Good result: prints Node `v24.x` (baseline `24.19.0`) and npm `11.x` (baseline `11.9.0`). If versions differ, stop and tell the user before running installs.

2. **Run strict TypeScript checks across app, tests, and voice helper.**
   ```sh
   npm run typecheck
   ```
   Good result: exits `0` with no `error TS` diagnostics. On error, quote the exact file, line, and code; do not edit code until the user approves the fix plan.

3. **Run the provider-free offline queue regression suite.**
   ```sh
   npm run test:offline
   ```
   Good result: exits `0` with all `tests/offline.test.mjs` and `tests/offlineSync.test.mjs` cases passing and zero failures.

4. **Run the browser voice recorder and transcription format suite.**
   ```sh
   npm run test:voice
   ```
   Good result: exits `0` with all `tests/browserVoiceRecorder.test.mjs` and `tests/transcriptionFormat.test.mjs` cases passing.

5. **Run the AI assessment rubric verify-and-repair suite and skill fixture check.**
   ```sh
   npx jest --runInBand __tests__/lib/assessmentVerifyRepair.test.ts __tests__/lib/fieldlensSkill.test.ts
   ```
   Good result: exits `0`, both suites pass, `fixture.json` repairable payload moves from score `30` to `100` in `1` round, and the non-mechanical fault fixture stays escalated for human review (never guessed).

6. **Run the dependency alignment check (read-only) and stop for approval before any file edits or web export.**
   ```sh
   npx expo install --check
   ```
   Good result: exits `0` reporting dependencies match the expected Expo SDK 55 versions.
   **Approval gate (mandatory):** Before modifying any source file, updating dependencies, or writing `dist/` via `EXPO_PUBLIC_SUPABASE_URL=https://fieldlens-ci.invalid EXPO_PUBLIC_SUPABASE_ANON_KEY=fieldlens-ci-placeholder npm run export:web -- --max-workers 2`, present the proposed diff or command list and wait for explicit human approval.

## Limits

- Never print, commit, or request live Supabase service-role keys, OpenAI API keys, or store credentials.
- Passing these steps does not replace physical-device camera, audio, push-notification, or live backend verification.
