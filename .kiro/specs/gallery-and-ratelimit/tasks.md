# Tasks: `gallery-and-ratelimit` (spec 6 of 6)
Commit after each task on `main` with `git -c user.name="sadat934" -c user.email="sadat934@users.noreply.github.com" commit`. Never push. Do not touch or ignore `.kiro/`. Never write to `.kiro/settings/`.

- [x] 1. **Rate-limit module** `api/rate-limit.ts` with memory store, visitor hash, IP and caps parsing. _R7, R9, R10_
- [x] 2. **Portable endpoint** `api/generate.ts`, Node adapter, Vite plugin, old dev handler removed. _R5, R6, R7, R8, R9_
- [x] 3. **UI cap message** with gallery shortcut, `GenerateErrorBody` in `src/shared/api.ts`. _R7_
- [x] 4. **API tests** under `tests/api/` (caps, rollover, offline, validation, logs, adapter). _R5 to R9_
- [x] 5. **Gallery games and provenance** (5 new sources, manifest, 9 entries, label from the field). _R1, R2_
- [x] 6. **Gallery build tool** with default and `--generate` modes, placeholders removed. _R4_
- [x] 7. **Gallery integrity tests** `tests/gallery/integrity.test.ts`. _R1 to R3_
- [x] 8. **Docs for API and gallery** (`docs/API.md`, `gallery/README.md`, `.env.example`). _R4, R7, R10_
- [x] 9. **Spec files and build-log reminder hook.** _R11_
- [x] 10. **Cap demo** `tools/cap-demo/cap-demo.mjs`, transcript in `docs/BUILD_LOG.md`. _AC2_
- [x] 11. **README, THIRD_PARTY.md, SUBMISSION_CHECKLIST.md.** _R11, R12_
- [x] 12. **Secret scan** of tree and history. _R12, AC4_
- [x] 13. **Done checks:** `npm install`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`, browser check. _AC1, AC3_
- [ ] 14. **Review step.** _All_
