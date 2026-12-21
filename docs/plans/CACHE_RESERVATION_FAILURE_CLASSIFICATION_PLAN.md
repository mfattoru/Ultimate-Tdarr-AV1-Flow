# Plan: Fix `[Cache reservation]` Failure Capture & Misclassification

## Change Categorization
- **Type:** Bug fix (in-place correction of erroneous failure-reason scraping and Discord embed classification).
- **Backward Compatibility:** Changes existing behavior only for non-error `[Cache reservation]` log lines (which were previously misreported as `scratch_capacity` failures). Actual capacity exhaustion/exceeded errors continue to classify as `scratch_capacity` unchanged.

## Root Cause Summary
Two compounding regex bugs caused `Dune Part Three (2026) [WEBDL-1080p][AAC 2.0]-KOGi` to alert as `scratch capacity` after a **successful** cache reservation (`[Cache reservation] Reserved 1884715521 bytes on /temp (disk); other jobs may run when capacity permits.`):

1. **`scripts/build_additions.py` (lines 172–176):** `args.jobLog` interceptor treats *any* line matching `\[cache reservation\]` as failure `reason` / `fallbackReason`. Informational lines (`Reserved ...`, `Skipping /dev/shm`, `Expanded scratch capacity`, `Insufficient available capacity on ...; trying the next candidate`) overwrite `reason` and mask the real failure when `outputNumber === 2`.
2. **`src/failure_notify.js` (line 157):** `humanizeFailure()` matches `/\[cache reservation\]|insufficient available (?:system ram|capacity)|file-size limit/i`, classifying *any* string containing `[Cache reservation]` as `scratch_capacity`.

## Audit of All `[Cache reservation]` Log Lines
Non-error / informational (MUST NOT be captured as `failure_reason` or classified as `scratch_capacity`):
- `Skipping /dev/shm (TDARR_PREFER_RAM_CACHE disabled); using disk cache paths only.`
- `Cannot determine filesystem type for ...; skipping.`
- `Skipping unbounded ramfs candidate ...`
- `Cannot inspect ...; trying the next cache.`
- `Reserved <bytes> bytes on <dir> (RAM|disk); other jobs may run when capacity permits.`
- `Insufficient available capacity on <candidate>; trying the next candidate.`
- `Expanded scratch capacity for <bytes>-byte quarantined candidate.`
- `Expanded seek-healing remux capacity to <bytes> bytes on <dir>.`
- `Release failed during CPU handoff: ...` (post-step cleanup warning)
- `Lease heartbeat failed: ...` (background timer warning)
- `Release failed; inspect the reservation ledger: ...` (post-step cleanup warning)

True cache-capacity failure lines (MUST stay captured and classified as `scratch_capacity`):
- `No cache directory has enough unreserved space for this job`
- `[Cache reservation] Seek-healing remux stopped: Insufficient available capacity to grow reservation; original retained.`
- `[Cache reservation] Seek-healing remux exceeded its granted output capacity (...)`
- Any message containing `insufficient available (?:system ram|capacity)` (excluding `trying the next candidate`), `file-size limit`, or `exceeded its granted output capacity`.

## Files Affected
1. `tests/failure_notify.test.js` — add regression tests for non-error `[Cache reservation]` lines (must NOT classify as `scratch_capacity`) and verify true exhaustion/exceeded messages still do.
2. `tests/integration.test.js` — add test verifying `args.jobLog` interceptor ignores `[Cache reservation] Reserved ...`, `Skipping /dev/shm`, `Expanded scratch capacity`, and `trying the next candidate` when selecting `failure_reason` on `outputNumber === 2`.
3. `src/failure_notify.js` — tighten `scratch_capacity` regex at line 157 so `[cache reservation]` prefix alone never triggers it; only actual capacity/limit failures match.
4. `scripts/build_additions.py` — tighten `relevant` / `reason` matching around lines 172–176 to exclude non-error `[Cache reservation]` lines (using an explicit helper predicate or negative guard) while keeping real capacity failures and `No cache directory has enough unreserved space` captured.
5. `flow.json` — regenerated via `make build` (`python3 scripts/build.py`).

## Execution Steps (TDD: Red → Green → Verify)
1. **Red:** Add failing unit test in `tests/failure_notify.test.js` asserting `[Cache reservation] Reserved 1884715521 bytes on /temp (disk); other jobs may run when capacity permits.` does NOT produce `scratch_capacity` / "could not reserve enough safe space". Also assert `exceeded its granted output capacity` and `No cache directory has enough unreserved space` DO produce `scratch_capacity`.
2. **Red:** Add failing test in `tests/integration.test.js` (or `tests/flow.test.js`) simulating `outputNumber === 2` after `[Cache reservation] Reserved ...` log line with no other matching error line, asserting `failure_reason` falls back to generic `'Arc AV1 processing failed; inspect the Tdarr job log.'` instead of the `Reserved` line.
3. Run `make test` to confirm new tests fail for the expected reasons.
4. **Green:** Update `src/failure_notify.js` line 157:
   - Replace bare `/\[cache reservation\]|insufficient available (?:system ram|capacity)|file-size limit/i` with:
     ```js
     /(?:insufficient available (?:system ram|capacity)(?!.*trying the next candidate)|no cache directory has enough unreserved space|exceeded its granted output capacity|file-size limit)/i
     ```
5. **Green:** Update `scripts/build_additions.py` lines 171–177:
   - Replace raw `\[cache reservation\]` match with a helper/regex matching only actual cache-reservation failures (not `Reserved`, `Skipping`, `Expanded`, `Cannot determine`, `Cannot inspect`, `trying the next candidate`, `Lease heartbeat failed`, `Release failed`).
6. Rebuild `flow.json` with `make build`.
7. **Verify:** Run `make check` (`build` + `coverage` + `git diff --check`).

## Out of Scope / Follow-up
- Investigating the actual failure of `Dune Part Three (2026) [WEBDL-1080p][AAC 2.0]-KOGi` requires checking its Tdarr job log after `[Cache reservation] Reserved 1884715521 bytes on /temp (disk)`.
- Live cache cleanup verification on the Tdarr host (`/temp`, `/transcode_cache/.tdarr-av1-reservations`).
