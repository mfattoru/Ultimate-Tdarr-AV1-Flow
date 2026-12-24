# V6: concurrent jobs, PGS validation and failure notifications

Work in a separate export; never change the live Tdarr workflow or library. Preserve original input and accepted audio/subtitle behavior, use the Arc and bounded quality values, require smaller output, and do not keep permanent recovery copies.

1. Reproduce the reported V3 failure: compare remuxed PGS segment payloads and timestamps with the source. Implement a packetization-independent PGS content and timeline validator; add regression tests for same-content regrouping and missing/retimed segments.
2. Route both controlled failures and unexpected flow errors through a deduplicating Discord failure notification; retain the actual reason in flow variables and keep failure status if notification fails. Test with mock HTTPS only.
3. Replace the whole-job capacity lock with per-filesystem reservations guarded by a short mutex. Preserve cleanup ownership and recoverability; handle /dev/shm and disk independently, concurrency, low space and crashes conservatively.
4. Investigate supported HDR/Dolby paths; enable only conversions whose pixel transform and output metadata can be validated. Preserve user-approved HDR10 fallback and report unsupported or unverified variants rather than destroying originals.
5. Run unit and integration regressions, disposable node tests for PGS and Arc, independent review, and document live-deployment limits.
6. Preserve styled ASS/SSA subtitle tracks in Matroska: stream-copy them without SRT conversion, validate their output codec/packet count/timeline, and separately confirm Jellyfin playback on the TV and phone.

---

# V15 Resilience & Compatibility Plan (Out-of-Order ASS, Video Timestamp Quantization, Dynamic-HDR Seek-Heal Stream-Copy Preservation)

## Change Categorization
- **In-Place Behavioral & Feature Enhancements**:
  1. **Chronological ASS/SSA Subtitle Normalization & Multiset Validation** (`Overlord - S01E08` and general Matroska anime/remuxes).
  2. **Video Timestamp Quantization Tolerance & Input DTS Preservation** (`Street Fighter (2026)` and general B-frame / VFR-origin WebRips).
  3. **Dynamic-HDR Seek-Heal Stream-Copy Preservation** (`Challengers (2024)` and compact 4K WEB-DLs): Allow dynamic HDR routes (`dovi81_hdr10`, `dovi7_hdr10`, `hdr10plus_hdr10`, `dovi81_hdr10plus_hdr10`, `dovi7_hdr10plus_hdr10`) to use the `seek-heal` source-video stream-copy remux (`ArcAV1_SeekHeal_V15`) when `ICQ 22` reaches the quality floor, and validate that stream-copied candidates preserve their exact source Dolby Vision RPU and HDR10+ dynamic metadata frame counts alongside static HDR metadata.

## Files Affected
- [`subtitle_timing.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/subtitle_timing.js):
  - Extend `createSubtitleTimingPrecheck` / packet analysis to identify which retained ASS/SSA streams contain out-of-order packets (`backwardPackets > 0` or `maxAdjustmentSeconds > 0`).
  - Add helper to reconstruct/normalize an out-of-order Matroska ASS/SSA stream into a temporary `.ass` subtitle input (ordered by `ReadOrder` so FFmpeg's `assdec` emits packets in chronological `pts` order while preserving `[Script Info]`, `[V4+ Styles]`, event payloads, `pts`, and `duration`).
  - Update `validateCopiedSubtitlePackets` so out-of-order source ASS/SSA streams are validated against the chronologically sorted output packets (verifying exact packet count, monotonic output PTS/DTS, payload integrity, and per-event timestamp/duration fidelity within `maxRepairSeconds`), while monotonic source tracks retain strict index-by-index validation.
- [`policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Update `compareVideoTimestamps` to:
    1. Tolerate Matroska timebase quantization ties / sub-frame jitter (`<= 0.002s` / 2 ms step between adjacent frames) when the source advances, while still enforcing the strict `0.050s` (50 ms) cumulative presentation drift bound (`|(a[i]-a[0]) - (b[i]-b[0])| <= 0.050`).
    2. Include exact `source[i-1] -> source[i]` and `output[i-1] -> output[i]` timestamps in `video_timestamp_order_changed` when a genuine backward jump (`> 0.002s`) occurs.
- [`progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js):
  - Update `runSingleQuality` (or add bounded quality step-up `qualitySteps`, e.g. `[quality, quality + 2, quality + 4]` capped at `51`) when an AV1 encode hits `quality_floor` (`size >= sourceSize`) so compact sources (especially dynamic HDR routes that cannot fall back to stream-copy `seek_heal_remux`) can step up ICQ to produce a smaller valid AV1 output.
- [`build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py) & [`build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
  - **Stale Quarantine Self-Healing (Preflight)**:
    - Before running the full CPU source frame scan, if `quarantinedCandidate` is loaded:
      - Retire/remove the quarantined candidate and proceed with a fresh encode if `quarantinedCandidate.kind === 'seek_heal_remux'` and preflight detects a dynamic HDR route (`preflightDoviRoute` or HDR10+ signaling where `mustRetainOriginalAtQualityFloor` applies).
      - Retire/remove the quarantined candidate and proceed with a fresh encode if the source requires retained attachments (`retainedAttachmentStreams.length > 0`) that are missing from the quarantined candidate, or if the source has out-of-order ASS/SSA packets that the quarantined candidate corrupted via `setts`.
  - **Out-of-Order ASS Normalization in FFmpeg Pipeline**:
    - When `createSubtitleTimingPrecheck` detects an ASS/SSA stream whose packets are out of chronological order, extract/normalize that stream into a job-scoped temporary `.ass` file in the scratch directory and map it into FFmpeg (`-i normalized.ass -c:s:<idx> copy`) without applying the destructive `setts=max(PTS,PREV_OUTPTS)` clamp.
  - **FFmpeg Input Timestamp Flags**:
    - Use `-fflags +genpts` on normal video encodes (preserving valid input container DTS for B-frame streams) and reserve `+igndts` only for `forceStreamCopy` (`seek_heal_remux`) and Dolby RPU annex-B extraction.
- **Test Files (`*.test.js`)**:
  - [`subtitle_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/subtitle_timing.test.js): Add unit & FFmpeg integration tests for out-of-order ASS subtitle normalization and chronological multiset validation (including the exact `5.000s` -> `1.860s` pattern from `Overlord - S01E08`).
  - [`hdr_route.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/hdr_route.test.js) / [`validation_resilience.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/validation_resilience.test.js): Add tests for `compareVideoTimestamps` 1–2 ms quantization ties vs. true backward jumps, ICQ step-up on `quality_floor`, and preflight retirement of incompatible quarantined candidates.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md):
  - Rebuild `flow.json` via `python3 build.py` and document the updated behavior.

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Write Failing Tests)**:
   - Add failing tests in `subtitle_timing.test.js` for out-of-order ASS packet normalization and chronological validation.
   - Add failing tests in `validation_resilience.test.js` / `hdr_route.test.js` for:
     - `compareVideoTimestamps` allowing 1 ms Matroska quantization ties while rejecting true backward jumps with full timestamp details in the error message.
     - `runSingleQuality` stepping up ICQ (`+2`, `+4`) when the base ICQ hits the source-size cap (`quality_floor`).
     - Preflight quarantine self-healing (retiring `seek_heal_remux` on dynamic HDR routes and retiring candidates missing attachments / having `setts`-clamped ASS tracks).
2. **Green Phase (Implement Production Logic)**:
   - Implement the changes in `subtitle_timing.js`, `policy.js`, `progress.js`, `build.py`, and `build_additions.py`.
3. **Refactor & Verify**:
   - Rebuild `flow.json` via `python3 build.py`.
   - Run the complete test suite to verify 100% pass rate and zero regressions.
   - Update `FAILURE_DIAGNOSTICS.md`.

---

# V15 HDR Fixes: Dolby Level 6 Conflict Fallback & Dolby Vision Profile 5 -> HDR10 Path

## Change Categorization
- **In-Place Behavioral Change (`Pirates` Option 1A)**: Update `resolveHdrLight` in `policy.js` so Dolby Vision HDR10-compatible fallback routes (`dovi81_hdr10`, `dovi7_hdr10`, `dovi81_hdr10plus_hdr10`, `dovi7_hdr10plus_hdr10`) do not borrow conflicting Level 6 `MaxCLL`/`MaxFALL` when the verified HDR10 base layer omits CLL (or sets `0,0`) and Level 6 mastering luminance differs from the HDR10 base. Instead, omit CLL (`override: null`), emit a structured warning, and proceed with encoding the verified HDR10 base layer without CLL.
- **New Feature Addition (`Dune` `dovi5_hdr10` Route)**: Add a dedicated `dovi5_hdr10` route converting verified Dolby Vision Profile 5 (`dvhe.05`, full-range IPT-PQ-c2 with no HDR10 base layer) to limited-range BT.2020 PQ HDR10 AV1 via Vulkan `libplacebo` (`apply_dolbyvision=true`) + `dovi_tool` Level 6 / Level 9 static HDR10 metadata synthesis.

## Files Affected
- [`policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Update `resolveHdrLight` for Option 1A Level 6 luminance conflict handling + `warning` field.
  - Add `isVerifiedDolbyProfile5Config`, `parseDolbyLevel9`, `summarizeLevel9Rows`, `extractDolbyProfile5HdrMetadata`, `formatMasteringDisplayArg`, and `buildDovi5HdrTarget`.
  - Update `preflightDolbyHdrRoute` and `determineHdrRoute` to admit and verify `dovi5_hdr10`.
- [`progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js):
  - Allow optional `env` override in `runLimitedFfmpeg` so FFmpeg inherits Intel Vulkan ICD variables without mutating global container environment.
- [`build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - Log `resolveHdrLight` warnings on Option 1A fallback.
  - Enforce `dovi5_hdr10` preflight capability gate (`libplacebo` filter + `/usr/share/vulkan/icd.d/intel_icd.json`) and extract RPU Level 6 + Level 9 metadata before the full source scan.
  - Configure CPU decode + Vulkan `libplacebo` filter (`apply_dolbyvision=true:colorspace=bt2020nc:color_primaries=bt2020:color_trc=smpte2084:range=tv:tonemapping=clip:peak_detect=false:format=p010le` / `yuv420p10le` for SVT-AV1 fallback) + `sidedata=mode=delete:type=DOVI_METADATA` (+ `CONTENT_LIGHT_LEVEL` strip when CLL is absent/0,0), `-mastering_display` / `-content_light` before `-i`, `VK_ICD_FILENAMES` / `VK_DRIVER_FILES` override, and strict HDR10 + `dovi5_hdr10` stream-copy fallback validation.
- [`flow_test_runtime.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow_test_runtime.js), [`policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js): TDD unit and flow-wiring tests.
- [`README.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/README.md), [`V15_DESIGN.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/V15_DESIGN.md), [`HDR_LIVE_VALIDATION.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/reports/HDR_LIVE_VALIDATION.md), [`FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md), and regenerated [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json).

## Step-by-Step Execution Path (TDD)
1. **Red Phase**: Update conflicting Level 6 tests in `policy.test.js` and add failing unit/wiring tests for Option 1A warnings, `dovi5_hdr10` classification/Level 9 synthesis, `runLimitedFfmpeg` `env` propagation, and flow wiring; run `node --test *.test.js`.
2. **Green Phase**: Implement logic in `policy.js`, `progress.js`, `build.py`, and `flow_test_runtime.js`, update docs, and run `python3 build.py`.
3. **Verify**: Run `node --test *.test.js` to confirm all tests pass, smoke-verify `dovi5_hdr10` in the Unraid test container if appropriate, and author `walkthrough.md`.

---

# V15 Notification & Arr Offline Resilience Hardening Plan

## Change Categorization
- **Feature Addition / Non-Breaking Resilience Hardening** (with minor in-place behavioral refinements to `discord_success` and Arr HTTP stream handling):
  - No changes to flow topology, edge handles, output numbers (`outputNumber`), embed payloads, or environment variable names (`TDARR_DISCORD_WEBHOOK`, `TDARR_ARR_*`).
  - Refines `discord_success` delivery to match the defensive transport guarantees already enforced in `already_notify.js` and `failure_notify.js` (response stream error handling, wall-clock timeout, explicit webhook URL/protocol checks, and `args.jobLog` reporting), and closes the same response-stream error gap in `notify_arr` / `arr_action.js`.

## Files Affected
- [`src/discord_webhook.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/discord_webhook.js) *(new shared helper)*:
  - Provide a single hardened `sendDiscordWebhook(webhookUrl, payload, options)` helper used across all Discord notification nodes:
    - Validate `TDARR_DISCORD_WEBHOOK` presence and `https:` protocol before opening sockets, returning structured non-throwing failure status without logging webhook credentials/tokens.
    - Pass full `URL` (`protocol`, `hostname`, `port`, `pathname`, `search`) to `https.request`.
    - Attach both `request.on('error')` and `response.on('error')` so mid-stream socket resets when Unraid/internet drops cannot raise an unhandled `EventEmitter` `'error'`.
    - Enforce both an explicit wall-clock `setTimeout` (guarded with `typeof clearTimeout === 'function'` fallback safety) and `request.setTimeout` so stalled DNS lookups or sockets always settle within the configured budget.
    - Support bounded retries (`maxRetries`, `429` `retry_after` capped to a safe ceiling, `5xx`/network/timeout backoff) with an optional `maxTotalWaitMs` cap so offline retries never stall a Tdarr worker indefinitely.
    - Log sanitized diagnostics via `args.jobLog` (with `console` fallback).
- [`src/already_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/already_notify.js) & [`src/failure_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/failure_notify.js):
  - Delegate HTTPS POST delivery to `sendDiscordWebhook` (`retries: 1`, `timeoutMs: 10000`), removing duplicated `https.request` boilerplate while preserving existing log messages, `user.failure_notified` retry semantics, and `outputNumber` (`1` / `2`) contracts.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py) & [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
  - Bundle `src/discord_webhook.js` into `discord_success`, `already_completed`, `notify_failure`, and `notify_failure_on_error`.
  - Update `discord_success` to call `sendDiscordWebhook` (3 bounded attempts, `15000` ms per-attempt timeout, `args.jobLog` + `console` logging, never throwing or failing the flow).
  - Harden `notify_arr` (in `build.py`) with `res.on("error", ...)` and a wall-clock `setTimeout` guard alongside `req.setTimeout(10000)`.
- [`src/arr_action.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/arr_action.js):
  - Add `res.on('error', ...)` and a wall-clock `setTimeout` guard to `request(...)` so mid-response Arr/Unraid disconnects settle cleanly as non-fatal failures.
- [`scripts/run-coverage.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/run-coverage.js):
  - Add `src/discord_webhook.js` to `--test-coverage-include` so the shared transport helper meets the >=90% line/function coverage gate.
- **Test Files**:
  - [`tests/discord_webhook.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/discord_webhook.test.js) *(new)*: Unit tests covering missing/non-HTTPS webhook, DNS/network errors (`ENOTFOUND`, `EHOSTUNREACH`, `ECONNREFUSED`), pre-connect wall-clock timeout, mid-response `res` `'error'` event, HTTP `429` retry + cap, `5xx` retry exhaustion, and secret redaction in logs.
  - [`tests/success_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/success_notify.test.js): Add offline tests on the built `discord_success` plugin verifying network errors, response-stream `error`, timeouts, missing/invalid `TDARR_DISCORD_WEBHOOK`, and HTTP 5xx never throw and always return `outputNumber: 1`.
  - [`tests/already_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/already_notify.test.js), [`tests/failure_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/failure_notify.test.js), [`tests/arr_action.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/arr_action.test.js): Update VM test harnesses if needed for the shared helper and add mid-response `res` `'error'` regression tests.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase**:
   - Add failing unit tests in `tests/discord_webhook.test.js` for `sendDiscordWebhook` error/timeout/retry/stream-reset/redaction cases.
   - Add failing offline/error-stream tests in `tests/success_notify.test.js` (missing webhook, `http://` webhook, network failure, response stream `'error'`, timeout) and mid-response `'error'` test in `tests/arr_action.test.js`.
   - Run `npm test` to confirm the new tests fail as expected.
2. **Green Phase**:
   - Implement `src/discord_webhook.js`.
   - Refactor `src/already_notify.js` and `src/failure_notify.js` to use `sendDiscordWebhook`.
   - Update `src/arr_action.js`, `scripts/build.py`, `scripts/build_additions.py`, and `scripts/run-coverage.js`.
   - Rebuild `flow.json` with `python3 scripts/build.py`.
3. **Refactor & Verify**:
   - Run `make check` (`python3 scripts/build.py`, `npm run test:coverage`, and `git diff --check`) and confirm all tests and >=90% coverage thresholds pass.

---

# V15 WCG-SDR, Dolby Vision 8.6, Proactive SVT-AV1 & Failure Alert Polish Plan

## Change Categorization
All four changes are approved in-place enhancements/bug fixes triggered from the production log diagnosis of [`GU38OXc-log.txt`](file:///Users/mfattoru/Downloads/GU38OXc-log.txt) and [`w2H4THa-log.txt`](file:///Users/mfattoru/Downloads/w2H4THa-log.txt):
1. **WCG-SDR (`BT.2020` + `bt2020-10` / `bt2020-12` / `bt709` SDR) Support — Feature Addition:**
   - Admits genuine wide-color-gamut SDR sources (such as BT.2020 10-bit anime/mastered SDR without PQ/HLG/dynamic-HDR/mastering/CLL signals) instead of misclassifying/holding them as unrecognized HDR or failing MediaInfo `"BT.2020 (10-bit)"` normalization.
2. **Dolby Vision Profile 8 `dv_bl_signal_compatibility_id === 6` ("Blu-ray / HDR10") Support — Feature Addition:**
   - Admits Dolby Vision Profile 8 (`BL+RPU`, `el_present_flag=0`) with `dv_bl_signal_compatibility_id === 6` alongside `1` only when base-layer HEVC PQ/BT.2020/`tv` metadata and MediaInfo `HDR_Format_Compatibility` containing `HDR10` are independently verified; all unverified `id` values (`0`, `2`, `3`, `4`) and non-HDR10 `id=6` streams remain rejected.
3. **Proactive `libsvtav1` Routing on QSV Green-y Clamp Risk — In-Place Behavioral Change:**
   - Replaces the reactive-only workflow (full `av1_qsv` encode -> strict rejection -> `libsvtav1` retry) with proactive direct routing to `libsvtav1` (`CRF 28`) when `isQsvHdrMasteringClampRisk(hdrSource)` is already known true in preflight, while retaining `validateQsvWithSvtHdrClampFallback` as defense-in-depth (and for any quarantined QSV candidate). Requires updating existing reactive-only assertions in `tests/flow.test.js` and `tests/policy.test.js`.
4. **Failure Notifier & Controlled-Failure Error-Hook Polish — In-Place Hardening:**
   - Adds a dedicated `video_color_signaling` (`[Video guard]`) warning classification in `src/failure_notify.js` so color/transfer/guard holds do not fall through to generic `processing_failure` (`❌ error`).
   - Marks `args.variables.flowFailed = true` in `src/failure_notify.js` once notification delivery has succeeded (or was already recorded), preventing Tdarr's `fail_flow` (`DeNiX Enhanced Fail Flow`) from needlessly invoking `on_flow_error` -> `cleanup_on_error` -> `notify_failure_on_error` after controlled failure cleanup and alerting have already succeeded.

## Files Affected
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - **WCG-SDR:**
    - Extract/share a canonical SDR transfer normalizer covering `'bt709'`, `'smpte170m'`, `'bt470bg'`, `'bt470m'`, `'gamma22'`, `'gamma28'`, `'smpte240m'`, `'iec6196621'`, plus **`bt2020-10`** (`'bt202010'`, `'bt202010bit'`) and **`bt2020-12`** (`'bt202012'`, `'bt202012bit'`).
    - Update `classifyVideo(video, info)` so `bt2020` primaries/color space alone does NOT set the HDR hint when transfer is an explicit SDR transfer (including `bt2020-10` / `bt2020-12`) and there are no PQ (`smpte2084`), HLG (`arib-std-b67`), ST 2086/2094/2100, `HDR_Format`, mastering display, content light, or dynamic HDR signals. Keep `bt2020` with unknown/missing transfer or any HDR signal as `'unsupported'`.
    - Update `validateMediaInfoHdrColors(video, info)` transfer/matrix/primaries mappings to include `bt202010` / `bt202010bit` -> `'bt2020-10'`, `bt202012` / `bt202012bit` -> `'bt2020-12'`, and standard SDR aliases (`smpte170m`, `bt601`, `bt470bg`, `bt470m`, `gamma22`, `gamma28`, `iec6196621`, `srgb`, `smpte240m`).
    - Update `validateSdrFrameSignaling(basic, scan, sourceVideo)` to continue rejecting frame-level HDR transfers (`smpte2084`, `arib-std-b67`), and allow observed `bt2020` primaries/matrix for verified SDR only when the stream is not a `bt709`/narrow-gamut stream unexpectedly reporting `bt2020` (i.e. when source metadata itself carries `bt2020` or WCG-SDR transfer).
    - Update `effectiveSdrSource(video, info, scan)` fallback map to recognize `bt202010` / `bt202010bit` (`'bt2020-10'`) and `bt202012` / `bt202012bit` (`'bt2020-12'`).
  - **DV8 `id=6`:**
    - Add a single shared helper `isVerifiedHdr10CompatibleDv8(dovi, info)` requiring `dv_profile === 8`, `bl_present_flag === 1`, `el_present_flag === 0`, `rpu_present_flag === 1`, and either `dv_bl_signal_compatibility_id === 1` OR (`dv_bl_signal_compatibility_id === 6` AND `/\bhdr10\b/i.test(String(info?.HDR_Format_Compatibility || ''))`).
    - Use `isVerifiedHdr10CompatibleDv8` uniformly across `preflightHybridHdr`, `preflightDolbyHdrRoute`, and `determineHdrRoute`.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py) (patches over [`src/base/flow-template-v3.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/base/flow-template-v3.json)):
  - **WCG-SDR:**
    - Patch `const isHdr = isHlg || isPq || isBt2020 || isDovi;` to `const isHdr = isHlg || isPq || isDovi;` so WCG-SDR (`bt2020` without PQ/HLG/DoVi) is not classified as HDR in template tier sizing or `-color_trc smpte2084` injection.
    - Gate `validateMediaInfoHdrColors(mainVideo, preflightInfoVideo)` so WCG-SDR (`bt2020` color space/primaries/transfer) is also validated against MediaInfo alongside HDR streams.
    - When `!isHdr && hdrClass === "sdr"`, emit explicit `-color_primaries`, `-color_trc`, `-colorspace`, and `-color_range` flags from `sdrSource` whenever those values are explicitly known (non-unknown/unspecified), preserving `bt2020` / `bt2020-10` / `bt2020nc` / `tv` across QSV/FFmpeg encoding and `validateSdrColor`.
    - Pass `mainVideo` as 3rd arg to `validateSdrFrameSignaling(preflightBasic, frameScan, mainVideo)` (and similarly in `src/policy.js` inside `validateOutput`).
  - **Proactive SVT-AV1:**
    - Update `softwareHdrFallback` initialization to `quarantinedCandidate?.kind === "svt_av1_encode" || (!quarantinedCandidate && qsvHdrClampRetryEligible)`.
    - Differentiate logging/mode when `softwareHdrFallback` comes from quarantine revalidation (`"Software SVT-AV1 HDR candidate revalidation"`) vs proactive routing (`"Software SVT-AV1 HDR encode (proactive QSV green-y clamp avoidance)"`).
- [`src/failure_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/failure_notify.js):
  - Add a dedicated `video_color_signaling` (`severity: 'warning'`) branch in `humanizeFailure` for `[Video guard]` color, transfer, aspect ratio, pixel format, and interlaced hold messages so they produce accurate warning embeds without suggesting source corruption or generic error status.
  - Set `args.variables.flowFailed = true` when `user.failure_notified === true` (both after successful webhook delivery and on the already-notified early return), suppressing redundant `on_flow_error` execution after controlled failures while keeping `on_flow_error` retries active if delivery failed.
- **Test Files:**
  - [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js):
    - Add unit tests for WCG-SDR (`BT.2020` + `bt2020-10`/`bt2020-12` + `BT.2020 (10-bit)` MediaInfo) acceptance and preservation via `validateSdrColor`, plus rejection of `BT.2020` with unknown transfer, contradicting MediaInfo PQ/BT.709, or PQ/HLG/HDR10+ signals.
    - Add unit tests for DV8 `dv_bl_signal_compatibility_id === 6` acceptance with `HDR10` compatibility (and DV8.6 + HDR10+ hybrid) and rejection when `HDR10` compatibility is absent.
    - Update clamp-routing unit coverage if needed while preserving reactive `validateQsvWithSvtHdrClampFallback` tests.
  - [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js):
    - Update `known Intel QSV HDR mastering clamp...` test to verify proactive SVT-AV1 routing on `qsvHdrClampRetryEligible`, WCG-SDR non-HDR `-color_trc` emission (never `smpte2084`), and reactive fallback retention.
  - [`tests/failure_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/failure_notify.test.js):
    - Add tests for `[Video guard]` color/MediaInfo hold categorization (`warning` embed, accurate file state/action) and `args.variables.flowFailed === true` on successful delivery vs unset on failed/missing delivery.
  - [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js):
    - Add an end-to-end integration test with a real synthetic `bt2020` + `bt2020-10` WCG-SDR fixture and verify full pass-through encoding, validation, and output color tags (`libsvtav1` mock/transcode path), plus verify controlled failure sets `variables.flowFailed === true` after `notify_failure`.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Rebuild deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:**
   - Add failing tests across `tests/policy.test.js`, `tests/failure_notify.test.js`, `tests/flow.test.js`, and `tests/integration.test.js` covering WCG-SDR (`bt2020-10`, MediaInfo `"BT.2020 (10-bit)"`, negative guards), DV8 `id=6` (with and without `HDR10` compatibility), proactive SVT-AV1 green-y routing, `[Video guard]` color humanization, and `flowFailed = true` propagation.
   - Run `npm test` and verify the new assertions fail as expected.
2. **Green Phase:**
   - Implement WCG-SDR and DV8 `id=6` updates in `src/policy.js`.
   - Implement `humanizeFailure` video color/guard classification and `flowFailed = true` propagation in `src/failure_notify.js`.
   - Update `scripts/build.py` for WCG-SDR `isHdr`/color flags/MediaInfo validation and proactive `libsvtav1` routing on `qsvHdrClampRetryEligible`.
   - Regenerate `flow.json` via `python3 scripts/build.py`.
   - Run `npm test` to confirm all tests turn green.
3. **Refactor & Verify:**
   - Review shared helpers (SDR transfer maps, `isVerifiedHdr10CompatibleDv8`) to ensure zero duplication and clean readability.
   - Run `python3 scripts/build.py`, full `npm test` (and check `package.json` for coverage script if present), and `git diff --check`.

---

# V15 Timestamp-Isolated Video Decode Recovery & Null-Muxer Hardening Plan

## Goal
Fix false-negative `video_decode` (`decode_unverified`) holds when a verified candidate MKV preserves pre-existing Matroska packet DTS ties (`candidate.outputDtsNonIncreasingCount <= source.outputDtsNonIncreasingCount`) and FFmpeg's `-f null -` muxer emits non-monotonic DTS warnings (`OMe5KdY`), while hardening `handleNullMuxTimestamp` so unrelated stderr errors cannot be masked by `timestamp-isolated` recovery.

## Change Categorization
- **Bug Fix (Behavior Modification):** Not a new user-facing feature or breaking external API change, though it modifies existing internal `video_decode` acceptance behavior in-place for candidates whose source already contains tied packet DTS values (`outputDtsNonIncreasingCount > 0`).

## Affected Files
1. `src/validation.js`
   - Extract a shared benign-QSV-init line predicate so `isBenignQsvInitializationDiagnostic` and a new `isNullMuxDtsOnlyDiagnostic(text)` helper reuse the same `libva info:` / `driver() returns 0` rules without duplicating logic.
   - In `isNullMuxDtsOnlyDiagnostic(text)`, require at least one `[null @ 0x[0-9a-f]+] Application provided invalid, non monotonically increasing dts to muxer` line and verify every non-empty line matches either a null-muxer DTS warning, a benign QSV initialization line, or the `... diagnostics truncated ...` separator from `runTimelineProcess`.
   - Update `handleNullMuxTimestamp` in `verifyCandidateDecodes` to gate on `isNullMuxDtsOnlyDiagnostic(detail)` (in addition to `!validationDecodeInfrastructure(error)` and `!isCorruption('video')(detail)`) before retrying with `runVideo('timestamp-isolated')`.
2. `scripts/build.py`
   - Update `candidatePacketTimestampsVerified` passed to `verifyCandidateDecodes` inside `verifyVideoTimeline` from:
     `durationHints?.strictCandidateFrames===true && b.totalPackets>0 && b.missingDtsCount===0 && b.outputDtsNonIncreasingCount===0`
     to:
     `durationHints?.strictCandidateFrames===true && a.totalPackets>0 && b.totalPackets>0 && b.missingDtsCount===0 && b.outputDtsNonIncreasingCount<=a.outputDtsNonIncreasingCount`
     (safe because `validateVideoPacketDts(a,b)` has already enforced `b.outputDtsNonIncreasingCount <= a.outputDtsNonIncreasingCount`, and `strictCandidateFrames === true` has verified strictly increasing finite PTS across every decoded frame).
3. `tests/validation.test.js`
   - Add unit tests for `verifyCandidateDecodes` covering:
     - QSV `libva info:` + `[null @ 0x...]` DTS lines recovering cleanly via `timestamp-isolated` when `candidatePacketTimestampsVerified: true`.
     - Mixed diagnostics containing a `[null @ 0x...]` DTS line alongside an unrecognized non-corruption error line NOT falling back to `timestamp-isolated`.
4. `tests/integration.test.js`
   - Add an integration test verifying a source and candidate with matched non-zero DTS ties (`outputDtsNonIncreasingCount > 0`, `strictCandidateFrames === true`) where QSV `-f null -` emits `libva info:` + `[null @ 0x...]` DTS warnings recovers via `timestamp-isolated` decode and approves the candidate.
5. `flow.json`
   - Regenerate deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red (Failing Tests First):**
   - Add the new unit tests in `tests/validation.test.js` and integration test in `tests/integration.test.js`.
   - Run `npm test` and confirm the new tests fail for the expected reasons.
2. **Green (Minimal Implementation):**
   - Implement `isNullMuxDtsOnlyDiagnostic` (sharing line predicates with `isBenignQsvInitializationDiagnostic`) and wire it into `handleNullMuxTimestamp` in `src/validation.js`.
   - Update `candidatePacketTimestampsVerified` in `scripts/build.py`.
   - Run `python3 scripts/build.py` and `npm test` to confirm all tests pass.
3. **Refactor & Verify:**
   - Ensure helper predicates are concise, non-duplicated, and handle truncated diagnostic banners cleanly.
   - Run `python3 scripts/build.py`, `npm run test:coverage`, and `git diff --check`.

---

# V15 Quarantined DTS-Tie Verification & MBAFF Progressive Field-Order Plan

## Goal
Resolve two independent failures observed in [`BvDiJPV-log.txt`](file:///Users/mfattoru/Downloads/BvDiJPV-log.txt) (*How to Train Your Dragon (2025) Bluray-2160p.mkv*) and [`hucUFsn-log.txt`](file:///Users/mfattoru/Downloads/hucUFsn-log.txt) (*Stick Man (2015) Remux-1080p.mkv*):
1. **`BvDiJPV-log.txt` (`decode_unverified` despite matched DTS & passed `frames` stage):** Align `strictCandidateFrames` in candidate timeline validation with `compareVideoTimestamps` so candidates whose frame PTS passed `compareVideoTimestamps` and whose packet DTS passed `validateVideoPacketDts` (`missingDtsCount === 0`, `outputDtsNonIncreasingCount <= source.outputDtsNonIncreasingCount`) can recover via `timestamp-isolated` decode instead of short-circuiting on strict monotonicity (`value > all[index - 1]`).
2. **`hucUFsn-log.txt` (`Output has interlaced field order` on progressive MBAFF source):** Route sources with verified-progressive decoded frames (`frameScan.interlaced === 0`) and interlaced stream `field_order` tags (`tt`/`bb`/`tb`/`bt`) through Hybrid CPU decode (`setfield=mode=prog`) + explicit progressive container/encoder signaling (`-field_order progressive`), and retire stale quarantined candidates that previously failed with `Output has interlaced field order`.

## Change Categorization
- **Bug Fix (Behavior Modification):** Modifies existing in-place behavior in two areas:
  1. `strictCandidateFrames` in candidate `video_decode` recovery accepts any candidate whose frame timestamps already passed `compareVideoTimestamps` rather than rejecting source-matched ties / 2 ms quantization ties / single recovered glitches.
  2. Sources carrying interlaced container/stream `field_order` metadata (`tt`/`bb`/`tb`/`bt`) with `frameScan.interlaced === 0` are encoded via Hybrid CPU decode (`setfield=mode=prog`) with `-field_order progressive`, and stale quarantined candidates that failed for `Output has interlaced field order` are retired for fresh encode instead of endlessly revalidating an interlaced-tagged output.

## Affected Files
1. `src/policy.js`
   - Extract `isInterlacedFieldOrderTag(video)` (returning `true` when `field_order` is non-empty and not in `['progressive', 'unknown']`) and reuse it inside `validateAspect(..., checkOutputFieldOrder = true)` so validation and encoding share one predicate.
   - Add `hasVerifiedCandidateFrameTimestamps(sourceScan, outputScan)` wrapping finite-array checks and `compareVideoTimestamps(sourceScan, outputScan)` cleanly without swallowing corrupt/missing scans.
   - Extend `composeVideoFilterChain(baseFilter, options)` with `options.normalizeProgressiveFieldOrder` to prepend `setfield=mode=prog` before pixel-format / HDR metadata filters in CPU/Hybrid filter chains.
   - Export `hasVerifiedCandidateFrameTimestamps` and `isInterlacedFieldOrderTag` in the policy test exports.
2. `scripts/build.py`
   - Update `strictCandidateFrames` passed from `verifyVideoTimeline` into `verifyCandidateDecodes` to use `hasVerifiedCandidateFrameTimestamps(expected.sourceFrameScan, outputFrameScan)`.
   - Include `isInterlacedFieldOrderTag(mainVideo)` in `needsProactiveHybrid` so H.264/HEVC MBAFF/PAFF progressive streams tagged `tt`/`bb`/`tb`/`bt` decode on CPU and normalize frames via `setfield=mode=prog`.
   - Pass `normalizeProgressiveFieldOrder: (useHybrid || useSoftwareFallback) && isInterlacedFieldOrderTag(mainVideo)` to `composeVideoFilterChain(...)` and push `"-field_order", "progressive"` to `cmdArgs` on non-copy encodes (`!doCopyVideo`).
   - When `findQuarantineCandidate` returns an entry rejected for `'Output has interlaced field order'` (or whose video stream probes as `isInterlacedFieldOrderTag(...)`), call `removeQuarantineCandidate(quarantinedCandidate)`, log retirement, and clear `quarantinedCandidate` prior to the fresh-encode GPU device check so stale interlaced-tagged candidates re-encode cleanly.
3. `tests/policy.test.js`
   - Add unit tests for `isInterlacedFieldOrderTag`, `hasVerifiedCandidateFrameTimestamps` (including `compareVideoTimestamps`-permitted source PTS ties, sub-frame quantization ties, single isolated glitches on >=1000 frames, and rejected regressions/missing scans), and `composeVideoFilterChain(..., { normalizeProgressiveFieldOrder: true })`.
   - Add a real-FFmpeg regression test (skipped cleanly if FFmpeg is unavailable) encoding an interlaced-tagged H.264 stream with `setfield=mode=prog` + `-field_order progressive` and asserting `field_order === 'progressive'`.
4. `tests/integration.test.js`
   - Add integration/structural tests verifying:
     - Candidates with matched non-zero packet DTS (`1560 <= 1560`, `missingDtsCount === 0`) and `compareVideoTimestamps`-verified frame PTS ties satisfy `strictCandidateFrames` / `candidatePacketTimestampsVerified` and recover via `timestamp-isolated` decode.
     - Generated `flow.json` routes `isInterlacedFieldOrderTag(mainVideo)` sources through Hybrid `setfield=mode=prog` + `-field_order progressive` and retires quarantined candidates rejected for `Output has interlaced field order`.
5. `flow.json`
   - Regenerate deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red (Failing Tests First):** Add failing unit & integration tests in `tests/policy.test.js` and `tests/integration.test.js` covering both fixes, run `npm test`, and confirm the new tests fail as expected.
2. **Green (Minimal Implementation):** Implement the helpers/updates in `src/policy.js` and `scripts/build.py`, rebuild `flow.json` via `python3 scripts/build.py`, and run `npm test` to confirm all tests pass.
3. **Refactor & Verify:** Confirm zero duplicated predicates across validation and encoder pipelines, then run `python3 scripts/build.py`, `npm run test:coverage`, and `git diff --check`.

---

# V15 Stage-Scoped Cache & Partial Invalidation Plan (`precheck`, `encode`, `candidate_frames`, `decode`)

## Goal
Replace the single monolithic engine hash (`__PRECHECK_ENGINE_HASH__`) and candidate-coupled `.prechecks.gz` storage with deterministic **stage-scoped signatures** (`sourceVideoPrecheck`, `sourceAudioPrecheck`, `encode`, `candidateFrames`, `decode`) so each cached stage invalidates only when its own logic, tool version, or inputs change — preventing validation/post-check fixes (like `OMe5KdY` -> `gC0GSzW`) or notification edits from triggering redundant 72-minute source frame scans, 40-minute encodes, or 66-minute candidate frame scans, and allowing encode fixes to retire stale candidates without discarding valid source prechecks.

## Change Categorization
- **Feature Addition + In-Place Cache/Invalidation Behavior Modification:** Adds stage-scoped build fingerprints, source-scoped precheck caching, and candidate frame-scan caching, and updates quarantine reuse/invalidation behavior in-place while maintaining backward compatibility with existing on-disk `version: 1` quarantine manifests and `precheck_cache.js` helper APIs.

## Architectural Design
1. **Build-Time Stage Signature Partitioning (`scripts/stage_signatures.py` + `scripts/build.py`)**
   - Compute 5 independent SHA-256 build hashes injected into the monolithic plugin:
     - `__PRECHECK_VIDEO_CODE_HASH__`: Source frame/HDR/color precheck helpers in `src/policy.js` (`inspectVideoFrames`, `buildFrameScanArguments`, `recordHdrFrame`, `collectHdrFrameStatic`, `classifyVideo`, `preflightHybridHdr`, `preflightDolbyHdrRoute`, `determineHdrRoute`, `mergeHdrMetadata`, Dolby Level 6/9 extraction, `validateSdrFrameSignaling`, `inferUntaggedColorRange`, corruption/infra diagnostic matchers, etc.), `src/precheck_cache.js` source-evidence schema, and the source-scan invocation block in `scripts/build.py`.
     - `__PRECHECK_AUDIO_CODE_HASH__`: `src/audio_timing.js` order/repair analysis and retained-audio precheck runner in `scripts/build.py`.
     - `__ENCODE_CODE_HASH__`: `src/progress.js` (`runSingleQuality`), encoder/filter/quality/HDR-route helpers in `src/policy.js` (`composeVideoFilterChain`, `useQsvDecode`, `isInterlacedFieldOrderTag`, `isQsvHdrMasteringClampRisk`, `untaggedColorRangeArgs`, `selectQualityValue`, `mustRetainOriginalAtQualityFloor`, etc.), ASS normalization & audio repair BSF (`src/subtitle_timing.js`, `src/audio_timing.js`), and the FFmpeg command/route builder (`needsProactiveHybrid`, `runFfmpeg`, seek-heal fallback) in `scripts/build.py` + `scripts/build_additions.py`.
     - `__CANDIDATE_FRAMES_CODE_HASH__`: `inspectVideoFrames` + frame HDR/color parsing in `src/policy.js` and the candidate frame-scan block inside `validateOutput`.
     - `__DECODE_CODE_HASH__`: `src/validation.js`, `src/pgs.js`, `validateCopiedSubtitlePackets` (`src/subtitle_timing.js`), output comparison/aspect/HDR/SDR validators in `src/policy.js` (`compareVideoTimestamps`, `hasVerifiedCandidateFrameTimestamps`, `validateAspect`, `validateHdr10`, `validateHlg`, `validateSdrColor`, `validateUntaggedOutput`, `shouldRetrySvtForQsvHdrClamp`, etc.), and `validateOutput` / `verifyVideoTimeline` / `validationStage` wrappers in `scripts/build.py`, `scripts/build_additions.py`, and `scripts/build_validation.py`.
   - **Completeness Guard:** Parse top-level declarations in `src/policy.js` and `src/subtitle_timing.js` during `build.py` and fail the build if any declaration is unmapped; shared helpers belong to every consumer stage set so edits invalidate all affected stages automatically without manual version bumps.

2. **Stage-Scoped Precheck & Candidate-Frame Evidence (`src/precheck_cache.js` + `src/quarantine.js`)**
   - **Source Precheck Storage (`<sourceKey>-<sourceHash>.prechecks.gz`):**
     - Key source evidence by canonical `(quarantineRoot, sourcePath, sourceHash)` rather than binding its filename to `<candidateId>.mkv`, while preserving fallback read/cleanup of legacy `${candidatePath}.prechecks.gz` and preserving existing `savePrecheckCache`/`loadPrecheckCache`/`removePrecheckCache` signatures.
     - Store `videoSignature` (`{ codeHash, node, ffprobe, video, mediaInfo }`) and `audioSignature` (`{ codeHash, node, ffprobe, ffmpeg, streams }`) independently inside the signed payload so an audio-only change re-runs only `[Audio precheck]` while reusing `frameScan`, and a video-only precheck change re-runs `frameScan` cleanly.
     - Expose structured miss reasons (`missing`, `corrupt`, `source_hash_changed`, `video_signature_changed`, `audio_signature_changed`) so Tdarr job logs explicitly state why prechecks were reused or re-run.
     - Keep `.prechecks.gz` tied to quarantined/retired-quarantine lifecycle so non-quarantined one-off failures never leave orphaned cache files, and clean up `<sourceKey>-<sourceHash>.prechecks.gz` on both replacement success (`cleanup_success`) and `arc_force_fresh_path`.
   - **Candidate Frame Scan Storage (`${candidatePath}.frames.gz`):**
     - Store verified `outputFrameScan` alongside the candidate `.mkv`, keyed by `(candidateHash, candidateFramesSignature)` (including `__CANDIDATE_FRAMES_CODE_HASH__`, `ffprobe` version, and scan-relevant HDR/untagged/copy flags), guarded by the same SHA-256 + bounded gzip integrity checks.
     - Reuse `outputFrameScan` when valid so post-check fixes (e.g., `src/validation.js`, `compareVideoTimestamps`, `pgs.js`) skip the 66-minute candidate `ffprobe -show_frames` pass while still running all fast header/metadata/timestamp/HDR assertions live (`stream_probe`, `video_stream`, `hdr_color`, `streams`, `replacement_readiness`).

3. **Quarantine Manifest `stageSignatures` & Action Matrix (`src/quarantine.js`, `scripts/build.py`, `scripts/build_additions.py`)**
   - Extend quarantine manifest `version: 1` with optional `stageSignatures: { encode, candidateFrames, decode }` (validated if present; legacy manifests without `stageSignatures` remain valid and continue using structural compatibility checks).
   - Update `updateQuarantineFailure(entry, validationReport, stageSignatures?)` so `stageSignatures` are refreshed after each validation run.
   - Runtime invalidation behavior on quarantine hit:
     - **`encode` invalidated (`manifest.stageSignatures?.encode` present and `!== currentEncodeSignature`, or legacy structural incompatibility):**
       Log the exact reason, retire/remove ONLY the candidate (`.mkv`, `.json`, `.frames.gz`), **preserve** valid `<sourceKey>-<sourceHash>.prechecks.gz` (migrating legacy `${candidatePath}.prechecks.gz` first if needed), reuse valid `frameScan`/audio precheck, and run fresh encode + validation.
     - **`encode` valid, `precheck` (video and/or audio) invalidated:**
       Re-run only the invalidated source precheck sub-stage(s), re-check preflight/encode compatibility with the refreshed source scan (`frameScan` / `audioTimestampRepairs`), keep the quarantined `.mkv` if `encodeSignature` still matches, and proceed to candidate validation.
     - **`encode` valid, `candidateFrames` valid, only `decode`/post-checks or notifications changed:**
       Reuse source `frameScan` + `audio` precheck, reuse quarantined `.mkv`, reuse `outputFrameScan` (`${candidatePath}.frames.gz`), log the per-stage reuse/invalidation summary, and run fast checks + live `timelines` / `video_decode` / `audio_decode` / `replacement_readiness`.
     - **`candidateFrames` invalidated:**
       Reuse source prechecks + quarantined `.mkv`, skip stale `.frames.gz`, run live candidate `inspectVideoFrames` + live downstream validation, and refresh `.frames.gz`.

## Files Affected
- [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py) (new): Stage symbol mapper, completeness verifier, and per-stage code hash builder.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): Replace monolithic `__PRECHECK_ENGINE_HASH__` with stage-scoped hashes; compute runtime `sourceVideoSignature`, `sourceAudioSignature`, `encodeSignature`, `candidateFramesSignature`, `decodeSignature`; handle partial quarantine retirement/reuse + clear diagnostic logging.
- [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py): Wire candidate `.frames.gz` load/save in `validateOutput` (`frames` stage) and clean `<sourceKey>-<sourceHash>.prechecks.gz` + `.frames.gz` in `cleanup_success`.
- [`scripts/build_validation.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_validation.py): Preserve stage boundary telemetry and pass `stageSignatures` into quarantine storage/update.
- [`src/precheck_cache.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/precheck_cache.js): Support split video/audio source precheck signatures, source-scoped `<sourceKey>-<sourceHash>.prechecks.gz` path + legacy fallback/migration, structured miss reasons, and candidate frame-scan cache (`${candidatePath}.frames.gz`).
- [`src/quarantine.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/quarantine.js): Validate optional `stageSignatures` in manifests, update via `updateQuarantineFailure`, preserve valid source precheck on single-candidate retirement (`removeQuarantineCandidate({ keepSourcePrecheck: true })` or source-scoped file independence), and purge `.prechecks.gz` + `.frames.gz` in `removeQuarantineCandidatesForSource`.
- [`tests/precheck_cache.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/precheck_cache.test.js): Unit tests for independent video vs audio precheck invalidation, miss reason reporting, source-scoped path reuse across candidate retirement, and candidate `.frames.gz` caching/tamper rejection.
- [`tests/quarantine.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/quarantine.test.js): Unit tests for optional `stageSignatures` validation, legacy manifest compatibility, `updateQuarantineFailure` signature updates, and `removeQuarantineCandidatesForSource` cleanup of `.prechecks.gz` and `.frames.gz`.
- [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js) (plus Python build-hash isolation check): Integration tests simulating:
  1. Post-check (`src/validation.js`) edit only -> precheck (`video` & `audio`), encode, and candidate `frames` are all reused while `video_decode` runs live.
  2. Candidate-frames logic edit only -> source precheck & encode reused, candidate `frames` re-runs.
  3. Encode-only edit (`encodeSignature` changed) -> old candidate retired, source `precheck` preserved & reused, fresh encode + validation run.
  4. Audio-precheck-only change -> source `frameScan` reused, `[Audio precheck]` re-runs.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): Rebuilt deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Add failing tests in `tests/precheck_cache.test.js`, `tests/quarantine.test.js`, and `tests/integration.test.js` covering split video/audio source precheck signatures, source-scoped precheck retention across candidate retirement, candidate `frames` caching, `encodeSignature`-driven candidate retirement, and build-time stage hash isolation.
   - Run `npm test` and confirm the new tests fail as expected.
2. **Green Phase (Implementation):**
   - Implement `scripts/stage_signatures.py` with completeness validation over `src/policy.js` and `src/subtitle_timing.js`.
   - Extend `src/precheck_cache.js` and `src/quarantine.js` cleanly without duplicating hash/integrity validation helpers.
   - Update `scripts/build.py`, `scripts/build_additions.py`, and `scripts/build_validation.py` to wire stage signatures, reuse/retire actions, candidate-frame caching, cleanup, and diagnostic logging.
   - Rebuild `flow.json` via `python3 scripts/build.py` and run `npm test`.
3. **Refactor & Verify:**
   - Review shared cache envelope/path helpers for zero duplication and clear docstrings/comments.
   - Run `make check` (`python3 scripts/build.py && npm run test:coverage && git diff --check`) and confirm 100% pass rate with zero failures or skipped assertions.

---

# V15 Dolby Vision Profile 5 VUI-Omitted Full-Range (`tv` Fallback + RPU Range Guard)

## Change Categorization
- **In-Place Behavioral Fix (`isVerifiedDolbyProfile5Config` + RPU Range Preflight):**
  - Previously, `isVerifiedDolbyProfile5Config` required FFprobe `video.color_range === 'pc'`. However, real-world Dolby Vision Profile 5 MKVs whose HEVC SPS omits VUI signal flags (`video_signal_type_present_flag = 0`, observed in *Avengers: Infinity War (2018)* and *Supergirl (2026)*) cause FFmpeg's HEVC decoder (`export_stream_params`) to default `color_range` to `'tv'` while MediaInfo omits `colour_range`, even though the Dolby RPU confirms full-range IPT-PQ-c2 (`bl_video_full_range_flag = 1`).
  - Testing with `framemd5` inside `tdarr-flow-live-test-20261102` confirmed `libplacebo=apply_dolbyvision=true` uses the Dolby RPU's `bl_video_full_range_flag = 1` identically regardless of whether FFprobe/AVFrame carries `tv` or `setparams=range=pc`.
  - Keep strict rejection whenever MediaInfo explicitly tags `colour_range`/`color_range` as non-unknown when `video.color_range === 'tv'` (both `'Full'` conflicts and `'Limited'` genuine limited-range bitstreams), and verify opening-frame RPU metadata carries `vdr_rpu_profile === 0` and `bl_video_full_range_flag === 1` before admitting `dovi5_hdr10`.

## Files Affected
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Update `isVerifiedDolbyProfile5Config` to admit `video.color_range === 'tv'` only when MediaInfo `colour_range`/`color_range` is unknown/absent (`isUnknownColorValue`).
  - Add `verifyDolbyProfile5RpuFullRange(frames)` to assert opening decoded frames carry `Dolby Vision Metadata` with `vdr_rpu_profile === 0` and `bl_video_full_range_flag === 1`.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - Call `verifyDolbyProfile5RpuFullRange(readHdrFrames(ffprobeBin,inputPath,mainVideo.index))` inside the `dovi5_hdr10` preflight branch before `extractDolbyProfile5HdrMetadata`.
- [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py):
  - Map `verifyDolbyProfile5RpuFullRange` to `("precheck_video",)`.
- [`tests/flow_test_runtime.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow_test_runtime.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js): TDD unit and flow-wiring tests.
- [`docs/architecture/FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md) & [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): update documented Profile 5 range rule and rebuild flow export.

## Step-by-Step Execution Path (TDD)
1. **Red Phase**: Add failing tests in `tests/policy.test.js` and `tests/flow.test.js` (and export hook in `tests/flow_test_runtime.js`); run `make test` to observe expected failures.
2. **Green Phase**: Implement `isVerifiedDolbyProfile5Config` + `verifyDolbyProfile5RpuFullRange` in `src/policy.js`, wire into `scripts/build.py`, register in `scripts/stage_signatures.py`, update docs, and run `make build`.
3. **Verify**: Run `make check` (`make build` + `coverage` + `git diff --check`) and verify preflight/metadata checks read-only against both Profile 5 MKVs in `tdarr-flow-live-test-20261102`.

## V16 Execution Plan: In-Place Support for Remaining Unsupported Formats (Categories A, B, C, D)

### Scope & Classification
- **Change type:** In-place behavior expansion (feature additions & bugfixes within existing `precheck_video`, `encode`, and `candidate_frames` stages — approved by user).
- **Affected files:**
  - `src/policy.js`
  - `scripts/stage_signatures.py`
  - `scripts/build.py`
  - `flow.json` (generated)
  - `tests/flow_test_runtime.js`, `tests/policy.test.js`, `tests/flow.test.js`, `tests/integration.test.js`
  - `docs/architecture/CODEC_COVERAGE.md`, `docs/plans/IMPLEMENTATION_LOG.md`

### 4 Categories Implemented In-Place
1. **Category A — PAL/NTSC SDR `BT.470 System B/G` & `System M`:**
   - Normalize `"BT.470 System B/G"`, `"BT.470 System B, G"`, `"BT.470 System M"` in `normalizeColorToken` / `normalizeSdrMatrix` and prevent `/` in `"System B/G"` from splitting in `validateMediaInfoHdrColors`.
   - Accept `bt470m` primaries (`colour_primaries`) and map `bt470m` matrix coefficients to `smpte170m`.
2. **Category B — Native HLG without `HDR_Format`:**
   - In `determineHdrRoute`, admit HLG (`arib-std-b67` + `bt2020` + `bt2020nc` + `tv`) when `mediaInfoHdrText(info)` is empty and MediaInfo `transfer_characteristics` (or `_Original`) normalizes to `hlg` or `aribstdb67`, while continuing to reject HLG streams with conflicting non-HLG `HDR_Format` headers.
3. **Category C — Full-Range (`pc`) HDR10 / HDR10+ & Absent/`0,0` CLL on `hdr10plus_hdr10`:**
   - Add `isVerifiedHdrColorRange(video, info, allowFullRange=false)` allowing `'tv'`, or `'pc'` when both `ffprobe` (`color_range: 'pc'`) and MediaInfo (`colour_range`/`color_range: 'Full'`) agree on non-Dolby `hdr10` / `hdr10plus_hdr10`.
   - In `resolveHdrLight` and `scripts/build.py`, strip `0,0` or absent `Content light level metadata` cleanly on `hdr10plus_hdr10` (matching `hdr10` without invoking Dolby Level 6).
   - Drive `checkHdrFrameStatic` `requireLight`/`requireMastering` flags via `hdrFrameMetadataRequirements(hdrSource, hdrClass === "hdr10")` (or equivalent) so missing CLL does not fail per-frame static checks, and emit `-color_range pc` when `hdrSource?.color_range === "pc"`.
4. **Category D — Explicit SDR Streams with Orphan HDR Side Data:**
   - **D1 (`orphan_dovi_sdr`):** Explicit `bt709`/`bt709`/`bt709`/`tv` (both `ffprobe` & `mediainfo`) carrying a stale Matroska `DOVI configuration record` with 0 frame-level RPU packets (`hasFrameDolbyRpu`). Preflight returns `'orphan_dovi_sdr'`; after full-stream frame scan confirms zero `dovi`, `hdr10plus`, and `otherDynamic` frames, classify as `hdrClass = "sdr"` (`isHdr = false`), strip `DOVI_METADATA` via `composeVideoFilterChain`, and verify output has no Dolby Vision metadata.
   - **D2 (`isSdrWithOrphanStaticHdr`):** Explicit `bt709`/`bt709`/`bt709`/`tv` carrying leftover `SMPTE ST 2086` / mastering display / content light metadata with `dovi === 0, hdr10plus === 0, otherDynamic === 0`. Classify as `hdrClass = "sdr"` (`isHdr = false`), strip `MASTERING_DISPLAY_METADATA` and `CONTENT_LIGHT_LEVEL`, and verify output has no static HDR or dynamic HDR metadata.

### Verification Plan
1. TDD Red phase: add exports and failing unit/flow/integration tests; run `npm test` to confirm failures.
2. TDD Green phase: implement changes across `src/policy.js`, `scripts/stage_signatures.py`, `scripts/build.py`; rebuild `flow.json`; verify `python3 scripts/stage_signatures.py --check-isolation` and `make check` (>=90% coverage).
3. Live container tests inside `tdarr-flow-live-test-20261102:/test` covering all 4 categories on copied/clipped media samples, verify output streams (`ffprobe` + `mediainfo`), clean up container scratch clips and host `/tmp` files, and re-run `make check`.

---

# V16.1 Execution Plan: Original Guard Handling for `ctime`-Only Inode Changes (Hardlink Unlink / Metadata Updates)

## Change Categorization
- **In-Place Behavioral Fix (Existing Guard Contract Update):**
  - Currently, `assertOriginalUnchanged()` inside `arc_av1_monolithic` and `original_recheck` treat any `ctimeNs` change identically to file replacement unless `dev` or `ino` also changed (`identityMoved` for Unraid Mover).
  - As observed on *Watchmen (2009) WEBDL-2160p.mkv* (83.88 GB, `dev: 49`, `ino: 13229323913204474`), removing a sibling hardlink (`nlink: 2 -> 1`, e.g., torrent seeding cleanup) updates `ctime` on the inode without modifying `realPath`, `dev`, `ino`, `size`, `mtime`, or any media bytes, causing a false-positive `[Original guard]` failure after a 46-minute scan.
  - Because existing guard behavior changes (previously aborted on `ctime`-only changes; proposed behavior allows `ctime`-only metadata changes when the inode and stable metadata are unchanged), confirm whether to update in-place or gate behind a variable/flag.

## Architectural Review
- **Files Affected:**
  - [`src/source_identity.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/source_identity.js): add shared `diffOriginalSnapshot(saved, currentStat, currentRealPath)` helper returning `{ changed, sameStableMetadata, identityMoved, ctimeOnly }` (handling both `bigint` in-engine snapshots and stringified `args.variables.user.original_snapshot` fields) so snapshot diff logic is not duplicated across engine and `original_recheck`.
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
    - Update `assertOriginalUnchanged()` to call `diffOriginalSnapshot(...)`. When `ctimeOnly` holds (`realPath`, `dev`, `ino`, `size`, `mtimeNs` unchanged; only `ctimeNs` changed), verify `originalGuardFd` (`fstatSync`) still matches `(dev, ino, size, mtimeNs)` when open, refresh `originalSnapshot` and `args.variables.user.original_snapshot.ctimeNs` via `saveOriginalSnapshot(current, realPath)` (preserving any prior `contentHash`), log the metadata-only `ctime` event, and return without aborting. Keep byte-for-byte verification (`compareOpenFileToPath`) for `identityMoved && sameStableMetadata` and fail closed on any `path`, `size`, `mtime`, FD mismatch, or byte mismatch.
    - Update `original_recheck` to call `diffOriginalSnapshot(...)`. When `ctimeOnly` holds, update `saved.ctimeNs` in `args.variables.user.original_snapshot`, log the metadata-only `ctime` event, and proceed with `outputNumber: 1`. When `identityMoved && sameStableMetadata`, continue requiring an existing `saved.contentHash` and matching `hashFilePath(original)`.
  - [`docs/architecture/FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md): document that `ctime`-only inode changes with identical `realPath`/`dev`/`ino`/`size`/`mtime` are tolerated while content/size/mtime/unhashed-inode changes remain rejected.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): rebuilt output via `python3 scripts/build.py`.
  - Tests: [`tests/source_identity.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/source_identity.test.js), [`tests/source_identity_flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/source_identity_flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).
- **API / Data Model Updates:**
  - `src/source_identity.js` exports `diffOriginalSnapshot` alongside `compareOpenFileToPath` and `hashFilePath`.
  - `args.variables.user.original_snapshot.ctimeNs` is updated in-place when a `ctime`-only change is accepted (schema unchanged).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Add unit tests in `tests/source_identity.test.js` covering `diffOriginalSnapshot` for unchanged, `ctimeOnly`, `identityMoved`, and `size`/`mtime`/`path` drift.
   - Add `original_recheck` flow test in `tests/source_identity_flow.test.js` verifying a `ctime`-only change (`chmod`/sibling hardlink unlink with identical `dev`, `ino`, `size`, `mtime`) passes without needing `contentHash`, while `size`/`mtime`/unhashed-inode changes still fail.
   - Add integration test in `tests/integration.test.js` simulating a sibling hardlink unlink (`nlink: 2 -> 1`, `ctime` bump, same `dev`/`ino`/`size`/`mtime`) during source scan and confirming the job completes (`outputNumber: 1`) and refreshes `ctimeNs`.
   - Run `npm test` to observe expected failures before modifying `src/` or `scripts/`.
2. **Green Phase (Implementation & Build):**
   - Implement `diffOriginalSnapshot` in `src/source_identity.js`.
   - Update `assertOriginalUnchanged()` and `original_recheck` in `scripts/build.py` to use `diffOriginalSnapshot`.
   - Update `docs/architecture/FAILURE_DIAGNOSTICS.md`.
   - Run `python3 scripts/build.py` to regenerate `flow.json`.
3. **Refactor & Verification:**
   - Review `src/source_identity.js` and `scripts/build.py` for zero duplicated diff logic, concise docstrings, and edge-case FD checks.
   - Run `make check` (`python3 scripts/build.py && npm run test:coverage && git diff --check`) and verify all tests pass with >= 90% coverage.

---

# V16.2 Execution Plan: Preserve Millisecond Video Presentation Timestamps on Arc QSV & SVT-AV1 Encodes

## Change Categorization
- **In-Place Bugfix / Behavioral Change (Encoder Filter & Timebase Args + Encode Signature Coverage):**
  - Currently, non-copy encodes pass `-fps_mode:v passthrough` with default `-enc_time_base:v 0` (`1/fps` = `1001/24000`) and route QSV-decoded streams through `vpp_qsv` / `vpp_qsv=format=p010`.
  - Live testing on `tdarr-flow-live-test-20261102` established both are responsible for `video_timestamp_order_changed` rejections on half-frame-offset (`+21 ms`) Matroska sources (*The Eminence in Shadow - S01E16*, `Po2VdJH`):
    - **Full `S01E16` (34,047 frames) live check** with `hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv` and `-enc_time_base:v 1:1000`: finished in `61s` at `259,199,513` bytes (vs `259,199,564` bytes in `WkNgZd5`), `srcFrames: 34047 -> outFrames: 34047`, **`ties: 0`**, **`backwards: 0`**, **`maxDrift: 0.000000s`**, **`FULL_DTS_NONINC: 0`**, and clean full timestamp-isolated CPU video decode + audio decode.
    - **10-bit `sidedata`-only check** verified `sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL` runs directly on 10-bit QSV hardware frames without `vpp_qsv` or `hwmap`.
    - **Stage-signature audit** revealed that `runFfmpeg`, `baseVideoFilter`, `vpp_qsv`, and `-fps_mode:v` sat *outside* `// [STAGE:encode:start] ... // [STAGE:encode:end]` in `flow.json` (`STAGE:encode` only spanned indices `262938..269441`). Without fixing encode-stage hash coverage too, `Po2VdJH`'s already-quarantined broken candidate would match `stageSignatures.encode` and fail revalidation instead of retiring and re-encoding.
  - Note on behavior scope: replacing `vpp_qsv` with `hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv` (for 8-bit QSV) / omitting `vpp_qsv` pass-through (for 10-bit QSV) and adding `-enc_time_base:v 1:1000` assumes VAAPI-derived QSV (`/dev/dri/renderD129` `vaapi=va:...` -> `qsv=hw@va`) and Matroska millisecond (`1:1000`) output containers. Confirm whether to update this in-place or gate behind a flow/library flag.

## Architectural Review
- **Files Affected:**
  - [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
    - Update `composeVideoFilterChain(baseFilter, options)` to handle empty/null `baseFilter` safely (`filters.filter(Boolean).join(',')`, returning `''` when no filter applies).
    - Add shared `buildVideoEncodeFilterChain({ hdrClass, is10Bit, useHybrid, useSoftwareFallback, normalizeProgressiveFieldOrder, removeHdr10Plus, removeContentLight, removeMasteringDisplay, removeDoviMetadata })` helper returning `''` when no `-vf` is needed (10-bit QSV pass-through without metadata/field filters), `sidedata=...` directly when 10-bit QSV only needs side-data deletion, or `hwmap=derive_device=vaapi:reverse=1,scale_vaapi=format=p010,hwmap=derive_device=qsv` (with any prepended `sidedata` filters) for 8-bit QSV -> 10-bit `p010` while keeping `dovi5_hdr10` (`libplacebo`), `useHybrid` (`format=p010le`), and `useSoftwareFallback` (`format=yuv420p10le`) intact.
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py):
    - Register `buildVideoEncodeFilterChain` in `SYMBOL_STAGE_MAP["policy.js"]` under `("encode",)`.
    - Verify `--check-isolation` passes and edits to encode filters/timebase change `STAGE_CODE_HASHES.encode` without changing `precheck_video` or `precheck_audio`.
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
    - Pass `-enc_time_base:v 1:1000` alongside `-fps_mode:v passthrough` when `!doCopyVideo` (`av1_qsv`, `libsvtav1` fallback, `dovi5_hdr10`, `useHybrid`; keep `doCopyVideo` unchanged).
    - Replace inline `vpp_qsv` / `baseVideoFilter` construction with `buildVideoEncodeFilterChain(...)`, emitting `-vf` only when non-empty.
    - Wrap `runFfmpeg`'s video encode argument construction (covering `doCopyVideo`, `-fps_mode:v`, `-enc_time_base:v`, `-vf`, and encoder flags) in `// [STAGE:encode:start]` ... `// [STAGE:encode:end]` so future encode CLI flag edits also bump `STAGE_CODE_HASHES.encode` automatically, ensuring stale `Po2VdJH`-class quarantined candidates auto-retire while keeping cached source prechecks.
  - [`docs/architecture/FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md): document the `vpp_qsv` / `-enc_time_base:v` root cause and fix.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): rebuilt via `python3 scripts/build.py`.
  - Tests: [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).
- **API / Data Model Updates:**
  - `src/policy.js` exports `buildVideoEncodeFilterChain` (and `testVideoEncodeFilterChain` alongside existing test helpers).
  - `STAGE_CODE_HASHES.encode` updates deterministically on rebuild, retiring stale pre-fix `qsv_av1_encode` / `svt_av1_encode` quarantined candidates (e.g., `Po2VdJH`) via existing `candSigs.encode !== currentEncodeSignature` handling while keeping `precheck_video` and `precheck_audio` cache hits intact.

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Update/add unit tests in `tests/policy.test.js` for `composeVideoFilterChain` (including empty base) and `buildVideoEncodeFilterChain` (8-bit QSV `scale_vaapi`, 10-bit QSV empty vs `sidedata`-only, `useHybrid`, `useSoftwareFallback`, `dovi5_hdr10`).
   - Add flow tests in `tests/flow.test.js` verifying `!doCopyVideo` emits `-fps_mode:v passthrough` + `-enc_time_base:v 1:1000`, `doCopyVideo` omits both, `vpp_qsv` is absent from `arc_av1_monolithic`, and the encode CLI block is covered by `STAGE:encode`.
   - Add FFmpeg integration tests in `tests/integration.test.js` encoding a synthetic `+21 ms`-delayed `24000/1001` H.264 + AAC MKV with `-fps_mode:v passthrough -enc_time_base:v 1:1000` and testing stale quarantine retirement when `encode` stage signature changes while preserving source precheck cache.
   - Run `npm test` to confirm expected failures before modifying `src/` or `scripts/`.
2. **Green Phase (Implementation & Build):**
   - Implement `composeVideoFilterChain` empty-base support and `buildVideoEncodeFilterChain` in `src/policy.js`.
   - Register the new declaration in `scripts/stage_signatures.py`.
   - Update `scripts/build.py` to emit `-enc_time_base:v 1:1000`, call `buildVideoEncodeFilterChain`, and include the `runFfmpeg` encode block inside `STAGE:encode`.
   - Rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`) locally.
   - Verify end-to-end inside `tdarr-flow-live-test-20261102` and clean up any temporary files.
   - Update `docs/architecture/FAILURE_DIAGNOSTICS.md` and `docs/plans/IMPLEMENTATION_LOG.md`, then re-run `make check`.

# V16.3 Execution Plan: Progress Heartbeats for Timestamp-Isolated Decode & MP4 `mov_text -> srt` Subtitle Validation

## Change Categorization
- **Part 1 — Feature Addition / Backward-Compatible Bugfix (`verifyTimestampIsolatedVideo` Progress Heartbeat, `YpOrwGM`):**
  - Currently [`verifyTimestampIsolatedVideo`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js#L115-L128) tracks `frame=` and `progress=end` without emitting periodic `onProgress` updates, whereas `runVideo('qsv')` and `runVideo('software')` in [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py#L285-L293) forward continuous progress to `reportWorkerProgress`. On long 4K 60fps files (`Watchmen`, `670,664` frames), CPU `timestamp-isolated` decode runs longer than ~10 minutes and trips Tdarr's Worker Stall Detector (`Cancelled worker: automatic`).
  - Adding an optional `onProgress` callback to `verifyTimestampIsolatedVideo` (defaulting to `null`) is strictly backward-compatible for all callers and leaves validation pass/fail criteria unchanged.
- **Part 2 — In-Place Validation Behavior Update (`mov_text -> subrip` Empty Clear-Packet Filtering, `5SgR8RI`):**
  - Currently `verifyVideoTimeline` compares raw container packet counts (`d.packets < s.packets`) and raw `first`/`last` bounds for `mov_text` (`tx3g`) -> `subrip` (`srt`) conversions. Verified empirically on `/mnt/media/movies/The Matrix Resurrections (2021)/The Matrix Resurrections (2021) WEBDL-2160p.mp4`:
    - Stream `2` (`ron`): `3,127` `tx3g` packets = `1,564` `size<=2` empty clear packets + `1,563` dialogue cue packets (matching MediaInfo `Events_Total: 1563`).
    - Stream `3` (`eng` SDH): `4,377` `tx3g` packets = `2,189` `size<=2` empty clear packets + `2,188` dialogue cue packets (matching MediaInfo `Events_Total: 2188` and the candidate's `2,188` SRT packets).
    - Leading/trailing `2`-byte clear packets also shift raw source `first`/`last` relative to dialogue cue bounds (`0.000s -> 5.380s`).
  - Updating `verifyVideoTimeline` + `measureStreamTimeline` to ignore `size <= 2` empty `tx3g` flush packets when `sourceCodec === 'mov_text'` and `outputCodec === 'subrip'` changes existing validation behavior on `mov_text -> subrip` pairs (other codecs such as `subrip`, `ass`/`ssa`, and `hdmv_pgs_subtitle` remain untouched). Confirm whether to update this in-place or gate behind a flow flag.

## Architectural Review
- **Files Affected:**
  - [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js):
    - Extend `verifyTimestampIsolatedVideo({ ffmpeg, input, index, threads, expectedFrames, runProcess, onProgress = null })` to parse `frame=` and `fps=` from FFmpeg `-progress pipe:1` output and invoke `onProgress(frames, expectedFrames, complete, fps)` throttled (`>= 1000ms` between non-terminal emissions, always on `progress=end` when `Number.isSafeInteger(frames)`). Keep exact `complete && frames === expectedFrames` and empty-stderr assertions unchanged.
  - [`src/subtitle_timing.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/subtitle_timing.js):
    - Add a small pure helper `getSubtitleTimelineFilterOptions(sourceCodec, outputCodec)` returning `{ ignoreEmptySubtitleMaxBytes: 2 }` when `sourceCodec === 'mov_text'` and `outputCodec === 'subrip'` (case-insensitive), and `{ ignoreEmptySubtitleMaxBytes: 0 }` otherwise.
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py):
    - Register `getSubtitleTimelineFilterOptions` under `("decode",)` in `SYMBOL_STAGE_MAP["subtitle_timing.js"]`.
    - Ensure `--check-isolation` confirms only `STAGE_CODE_HASHES.decode` changes (leaving `precheck_video`, `precheck_audio`, `encode`, and `candidate_frames` untouched).
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py) & [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
    - Include `size` in `measureStreamTimeline`'s `-show_entries packet=pts_time,dts_time,duration_time,pos,size` and accept an optional trailing options object `{ ignoreEmptySubtitleMaxBytes = 0 }` so packets with `type === 'subtitle' && ignoreEmptySubtitleMaxBytes > 0 && Number.isFinite(size) && size <= ignoreEmptySubtitleMaxBytes` still drive scan progress without counting as dialogue packets or skewing `first`/`last`/`count` (treating missing `size=` gracefully as non-empty).
    - Pass `getSubtitleTimelineFilterOptions(sourceCodec, outputCodec)` for the source `measureStreamTimeline` call in `verifyVideoTimeline` (keeping output `subrip` measurement unfiltered so genuine `subrip` drops or empty cues are still caught).
    - Wire `onProgress` from `verifyTimestampIsolatedVideo` in `runVideo` to throttled `reportWorkerProgress(updateWorker, { percentage: 96 + 3 * ratio, status: "Validation: timestamp-isolated software decode", ...(fps > 0 ? { fps } : {}) })`.
    - Wrap `measureStreamTimeline` + `verifyVideoTimeline` in `// [STAGE:decode:start] ... // [STAGE:decode:end]` so timeline/decode fixes update `STAGE_CODE_HASHES.decode`.
  - [`docs/architecture/FAILURE_DIAGNOSTICS.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/architecture/FAILURE_DIAGNOSTICS.md) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md): document both fixes and verification results.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): rebuilt via `python3 scripts/build.py`.
  - Tests: [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js), [`tests/subtitle_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/subtitle_timing.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).
- **API / Data Model Updates:**
  - `src/validation.js` (`verifyTimestampIsolatedVideo`): optional `onProgress(frames, expectedFrames, complete, fps)` parameter (backward-compatible when omitted).
  - `src/subtitle_timing.js`: exports `getSubtitleTimelineFilterOptions(sourceCodec, outputCodec)`.
  - `measureStreamTimeline`: optional 8th parameter `{ ignoreEmptySubtitleMaxBytes = 0 }`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Add unit tests in `tests/validation.test.js` asserting `verifyTimestampIsolatedVideo` emits `(frames, expectedFrames, complete, fps)` progress updates across `progress=continue`/`progress=end` (throttled for rapid updates, always delivering final completion) while preserving existing omitted-`onProgress` callers.
   - Add unit tests in `tests/subtitle_timing.test.js` for `getSubtitleTimelineFilterOptions` (`mov_text -> subrip` vs `subrip -> subrip`, `ass -> ass`).
   - Add flow tests in `tests/flow.test.js` asserting `verifyTimestampIsolatedVideo` forwards `onProgress` to `reportWorkerProgress` and `verifyVideoTimeline` wires `getSubtitleTimelineFilterOptions` + `STAGE:decode`.
   - Add FFmpeg integration tests in `tests/integration.test.js`:
     - Synthetic MP4 with `mov_text` containing empty `2`-byte clear packets + dialogue cues converting `-c:s srt` into MKV passes timeline validation, while dropping an actual non-empty dialogue cue still fails with `Output subtitle packet count`.
     - Verify `timestamp-isolated` fallback invokes `updateWorker` with `"Validation: timestamp-isolated software decode"` progress updates >=96%.
   - Run `npm test` to observe expected failures before modifying `src/` or `scripts/`.
2. **Green Phase (Implementation & Build):**
   - Update `src/validation.js`, `src/subtitle_timing.js`, `scripts/stage_signatures.py`, `scripts/build.py`, and `scripts/build_additions.py`.
   - Run `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Run an isolated live test in `tdarr-flow-live-test-20261102` verifying MP4 `mov_text -> srt` validation (against a short synthetic/cropped or real stream check in `/test/`) and `timestamp-isolated` worker progress emission, then clean up temporary container files.
   - Update `docs/architecture/FAILURE_DIAGNOSTICS.md` and `docs/plans/IMPLEMENTATION_LOG.md`, and run a final `make check`.

# V16.4 Execution Plan: Align Discord Success & Failure Notifications with V15.3–V16.3 Flow Behavior

## Change Categorization
- **In-Place Notification Message Update (Bugfix / Behavior Refinement):**
  1. **`discord_success` (`Verification recovery` line):** Currently hardcodes `'🛠️ **Verification recovery:** Arc verification failed; full software video verification passed.'` for any `validation_report.outcome === 'recovered'`. After V15.3–V16.3, encodes whose Arc QSV decode completes cleanly (`exit 0`) and recover via `timestamp_isolated_decode` receive that misleading `"Arc verification failed"` message instead of reporting null-mux timestamp-isolated verification.
  2. **`src/failure_notify.js` (`humanizeFailure`):**
     - `validationReport?.outcome === 'rejected'` currently short-circuits ahead of the specific `subtitle_output_loss` (`Output subtitle packet count ...`) and `output_timing` (`video presentation timestamp` / `video frame count differs`) handlers, and those later branches should also reflect `quarantined` state accurately when `quarantineEntry` is present.
     - Line 127's `[hdr guard]` regex misses `[HDR guard]` messages lacking `ambiguous|conflict|unsupported|unverified|missing|unknown` (e.g., RPU range/level preflight stops), dropping them into generic `processing_failure` (`❌`) instead of `hdr_signaling` (`⚠️`).
- Updating `discord_success` text and `humanizeFailure` routing modifies notification strings/classification in-place (preserving all JSON embed structure, webhook retry/redaction guarantees, `allowed_mentions`, `flowFailed` gating, and existing `hdr_color` `candidate_rejected` contract). Confirm whether to update this in-place or keep legacy wording behind a toggle.

## Architectural Review
- **Files Affected:**
  - [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
    - Inspect `args.variables?.user?.validation_report?.recoveries` in `discord_success` (line 287):
      - Extract a concise recovery message helper inside `discord_success`:
        - When both `qsv_decode_fallback` and `timestamp_isolated_decode` passed: report `'🛠️ **Verification recovery:** Arc QSV decode fell back to software verification with frame-isolated timestamps.'`
        - When only `timestamp_isolated_decode` passed: report `'🛠️ **Verification recovery:** Null-mux timestamp warning recovered via full frame-isolated software decode.'`
        - Otherwise (including `qsv_decode_fallback` or legacy recovered reports with empty `recoveries`): preserve `'🛠️ **Verification recovery:** Arc verification failed; full software video verification passed.'`
  - [`src/failure_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/failure_notify.js):
    - Evaluate specific `subtitle_output_loss` (`output subtitle packet count ...`) and `output_timing` (`video presentation timestamp` / `video frame count differs` / `non-monotonically increasing dts` when `!validationReport?.failure?.sourceCorruption`) before the generic `candidate_rejected` fallback, and make their `fileState` quarantine-aware (`quarantined ? 'The original was kept; the complete candidate remains in quarantine for revalidation.' : ...`) so `5SgR8RI` / `Po2VdJH`-class quarantined rejections show both the specific explanation and accurate quarantine state.
    - Broaden `[HDR guard]` fallback matching (matching `[HDR guard]` generally after specific guards, keeping `'warning'` severity / `hdr_signaling` category) so DV Profile 5 RPU/Level preflight holds are classified as `hdr_signaling` (`⚠️`).
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): rebuilt via `python3 scripts/build.py` (no change to `arc_av1_monolithic` stage signatures!).
  - [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md): log V16.4 verification entry.
  - Tests: [`tests/success_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/success_notify.test.js), [`tests/failure_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/failure_notify.test.js).
- **API / Data Model Updates:**
  - None (`variables.user.validation_report` already carries `recoveries[]`, `failure`, and `outcome`; `variables.user.quarantine_entry` already carries `candidatePath`).
  - Zero impact on `STAGE_CODE_HASHES` (only notification plugins `discord_success`, `notify_failure`, and `notify_failure_on_error` change; `arc_av1_monolithic` precheck/encode/decode hashes remain identical).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Add tests in `tests/success_notify.test.js` asserting:
     - `validation_report.outcome === 'recovered'` with `[{ code: 'timestamp_isolated_decode', outcome: 'passed' }]` emits null-mux frame-isolated recovery text and does **not** claim `"Arc verification failed"`.
     - `[{ code: 'qsv_decode_fallback', outcome: 'passed' }]` (and recovered reports without `recoveries`) preserves `"Arc verification failed; full software video verification passed."`.
     - Both recoveries together report both fallback and timestamp isolation.
   - Add tests in `tests/failure_notify.test.js` asserting:
     - Rejected `subtitle_output_loss` and `output_timing` reasons WITH `validation_report: { outcome: 'rejected', failure: { stage: 'timelines', sourceCorruption: false } }` + `quarantine_entry` still emit their specific humanized explanation and quarantined `fileState` (while keeping existing `hdr_color` metadata conflict test returning `candidate_rejected`).
     - `[HDR guard]` RPU preflight stop without keywords `ambiguous|conflict|...` classifies as `⚠️` `hdr_signaling`.
   - Run `node --test tests/success_notify.test.js tests/failure_notify.test.js` to confirm expected Red failures.
2. **Green Phase (Implementation & Build):**
   - Update `discord_success` recovery text in `scripts/build_additions.py`.
   - Update `humanizeFailure` in `src/failure_notify.js`.
   - Rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` (confirming `arc_av1_monolithic` stage hashes did not change) and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Update `docs/plans/IMPLEMENTATION_LOG.md` and run a final `make check`.

# V16.5 Execution Plan: Route-Aware Dynamic Progress Stage Budgets

## Change Categorization
- **In-Place UI/Behavior Update (Progress Weighting Refactor):**
  - Replaces hardcoded static worker percentage boundaries (`1–8%` source scan, `8–10%` audio precheck, `10–80%` encode, `80–82%` seek-heal remux, `82–90%` candidate frame scan, `90–96%` timelines, `96–99%` video decode, `99–99.9%` audio decode) with normalized, route-aware stage budgets computed via a pure `src/progress.js` helper.
  - Strictly preserves monotonic `percentage` (`0.1 -> 99.9`) and all validation/encoding semantics; changes the reported percentage curve in-place rather than gating behind an environment toggle. Confirm whether to update this in-place or keep legacy fixed `10–80%` bounds behind an opt-in variable.

## Architectural Review
- **Design (`src/progress.js`):**
  - Add pure functions `createStageProgressPlan(options)` and `stageProgressValue(range, ratio)` (plus rounding to `0.1%`, clamped within `[range.start, range.end]`):
    - **Route Profiles (active base weights before normalization into `[1, 99.9]`):**
      - `'qsv'` (Full QSV Hardware): `sourceScan: 28`, `audioPrecheck: 1.5`, `encode: 18`, `remux: 2`, `candidateFrames: 36`, `timelines: 4.5`, `videoDecode: 9`, `audioDecode: 1`. (Reflects observed `S01E16` / `YpOrwGM` ratios where full CPU `ffprobe` scans and decodes dominate fast GPU encoding.)
      - `'hybrid'` (`Hybrid` CPU decode -> QSV encode): `sourceScan: 26`, `audioPrecheck: 1.5`, `encode: 28`, `remux: 2`, `candidateFrames: 30`, `timelines: 4`, `videoDecode: 7.5`, `audioDecode: 1`.
      - `'sw_hdr'` (`dovi5_hdr10` Vulkan `libplacebo` or `SVT-AV1` software HDR): `sourceScan: 26`, `audioPrecheck: 1.5`, `encode: 34`, `remux: 2`, `candidateFrames: 26`, `timelines: 3.5`, `videoDecode: 6`, `audioDecode: 1`.
    - **Skipped-Stage Redistribution:**
      - Flags `hasSourceScan`, `hasAudioPrecheck`, `hasEncode`, `hasRemux` (allocated alongside `hasEncode` when non-quarantined bloat fallback can occur, omitted on pure quarantined validation), `hasCandidateFrames`, `hasAudioDecode` zero out inactive stages and normalize remaining active weights cleanly across `[startPercent, endPercent]` (`1` to `99.9`), ensuring quarantined retries (`hasEncode: false`) and cached prechecks distribute the full `1% -> 99.9%` bar across the stages that actually run.
      - Monotonic contiguous ranges: each stage's `start` equals the previous active stage's `end` (even when `hasSourceScan` or `hasEncode` is false, returning the cursor boundary cleanly).
- **Files Affected:**
  - [`src/progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js): export `createStageProgressPlan` and `stageProgressValue`.
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py): register `createStageProgressPlan` and `stageProgressValue` under `("ui_only",)` in `SYMBOL_STAGE_MAP["progress.js"]` so future weight tuning never invalidates precheck/quarantine stage hashes, and verify `--check-isolation` stays completely isolated.
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py) & [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
    - Build `initialProgressPlan` / `encodeProgressPlan` once route (`qsv` / `hybrid` / `sw_hdr`), precheck cache hits (`cachedPrecheck?.frameScan`, `cachedPrecheck?.audio`), and quarantine status (`quarantinedCandidate`) are known.
    - Replace hardcoded `1+7*...`, `8->10`, `10->80`, `80->82`, `82+8*...`, `90+6*...`, `96+3*...`, and `99+0.9*...` formulas with `progressPlan.<stage>` (`stageProgressValue`), passing `progressPlan` ranges into `validateOutput` (`durationHints.progressPlan`). Note: this one-time wiring touches lines inside `STAGE:precheck_video`, `STAGE:precheck_audio`, `STAGE:encode`, `STAGE:candidate_frames`, and `STAGE:decode` in `arc_av1_monolithic`, so V16.5 will bump those stage hashes on rebuild; subsequent weight tweaks inside `src/progress.js` will not.
  - [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md) & [`README.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/README.md): note route-aware stage weighting.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): rebuilt via `python3 scripts/build.py`.
  - Tests: [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).
- **API / Data Model Updates:**
  - `src/progress.js` exports `createStageProgressPlan` and `stageProgressValue`.
  - Existing `runLimitedFfmpeg({ progressStart, progressEnd, ... })` API remains unchanged (receives `progressPlan.encode.start` / `.end` or `progressPlan.remux.start` / `.end`).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - Add unit tests in `tests/progress.test.js` covering:
     - All three route profiles (`qsv`, `hybrid`, `sw_hdr`), asserting monotonic contiguous bounds starting at `1` and ending at `99.9`, with `qsv` allocating more width to `sourceScan` + `candidateFrames` than `encode` (`< 25%` encode width).
     - Skipped-stage redistribution (e.g., `quarantinedCandidate` / cached prechecks) normalizing active stages cleanly across `1 -> 99.9` without stalls or backward jumps.
     - `stageProgressValue(range, ratio)` clamping (`ratio < 0`, `> 1`, NaN) cleanly inside `[range.start, range.end]`.
   - Add flow/integration assertions in `tests/flow.test.js` and `tests/integration.test.js` verifying `arc_av1_monolithic` uses `createStageProgressPlan` and emits proportional monotonic `updateWorker` percentages across `sourceScan`, `encode`, `candidateFrames`, `timelines`, `videoDecode`, and `audioDecode`.
   - Run `npm test` to confirm expected failures before modifying `src/` or `scripts/`.
2. **Green Phase (Implementation & Build):**
   - Implement `createStageProgressPlan` and `stageProgressValue` in `src/progress.js` and register them as `("ui_only",)` in `scripts/stage_signatures.py`.
   - Wire `progressPlan` across precheck, encode/remux, and validation callers in `scripts/build.py` and `scripts/build_additions.py`.
   - Rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Run a short live container smoke verification in `tdarr-flow-live-test-20261102` capturing full monotonic `updateWorker` progress percentages across all phases, then clean up temporary scratch files.
   - Update `docs/plans/IMPLEMENTATION_LOG.md` and `README.md`, then run a final `make check`.

# V16.6 Execution Plan: Non-Blocking Hash/Dolby Preflight Heartbeats & Preflight Cache Reuse

## Change Categorization
- **Non-Breaking Fix / Resilience Addition:**
  - Root cause of `pE8HZjH-log.txt` (`The Matrix Resurrections (2021) WEBDL-2160p.mp4` stalled & auto-cancelled by Tdarr's Worker Stall Detector at `14:19:50` after `V16.5` hash `d2d852fdaedc361c`) is **not** a V16.3–V16.5 regression:
    1. `findQuarantineCandidate` (`src/quarantine.js`) ran synchronous `quarantineHashFile` across the `19.2 GB` source MP4 and `7.17 GB` quarantined candidate MKV (`14:10:01 -> 14:12:54`, `2m 52s`), blocking the Node event loop with zero `updateWorker` progress updates (`0.1%`).
    2. Dolby Vision Profile 5 preflight (`extractDolbyProfile5HdrMetadata` -> `extractDolbyLevel6` in `src/policy.js`) then ran before `loadSourcePrecheck`, re-demuxed the full `19.2 GB / 212,784-frame` MP4 into `dovi_tool extract-rpu`, and ran synchronous `execFileSync('dovi_tool', ['export', ...])` with zero `updateWorker` heartbeats (`14:12:54 -> 14:19:53`, `6m 59s`), tripping Tdarr's Worker Stall Detector.
  - Preserves all existing quarantine manifest schemas, source-identity invariants, Dolby Level 6/Level 9 validation rules, and existing `.prechecks.gz` v2 compatibility.

## Architectural Review
- **1. Async Yielding Hashing with Worker Progress Heartbeats (`src/quarantine.js`, `src/source_identity.js`):**
  - Add async chunked file hashing (`hashFileAsync(filePath, { onProgress, assertSameStat })` / `quarantineHashFileAsync`) yielding between chunks (`setImmediate`) and reporting byte progress (`ratio`) throttled every `~2s`.
  - Use async hashing with optional `onProgress` inside `findQuarantineCandidate`, `storeQuarantineCandidate`, `updateQuarantineFailure`, and `resolveSourcePrecheckRef` (`scripts/build.py`), keeping synchronous `hashFilePath` export intact for existing tests/callers.
  - Wire pre-scan worker progress inside `[0.1%, 0.48%]` (`Preparing: verifying source hash` / `Preparing: verifying cached candidate`) so hashing `20–60 GB` remuxes keeps the event loop alive (`reservationHeartbeatTimer` continues firing every `30s`) and updates Tdarr smoothly without tripping the stall detector.
- **2. Streaming Progress & Async Export in `extractDolbyLevel6` (`src/policy.js`):**
  - Extend `extractDolbyLevel6(ffmpeg, file, index, expectedFrames, includeCount = false, includeLevel9 = false, options = {})` (defaulting `options` for full signature compatibility) to:
    - Accept `expectedDuration`, `expectedFrames`, and `onProgress({ frames, ratio, fps, stage })`.
    - Attach `-progress pipe:3 -nostats` (`stdio: ['ignore', 'pipe', 'pipe', 'pipe']`) on `source` when supported by `timelineSpawn` (preserving raw Annex-B stream on `stdout` fd `1` into `dovi_tool`), plus a periodic heartbeat timer fallback (`10s` interval) when piped mocks or slow frames don't flush `pipe:3`, clamping progress ratio cleanly inside `[0, 0.92]`.
    - Replace synchronous `execFileSync('dovi_tool', ['export', ...])` with an async `spawn`/`timelineSpawn` helper that maintains a `10s` progress heartbeat during CSV export (`[0.92, 0.99]`), then emit `1` on completion.
  - In `scripts/build.py`, map Dolby Vision preflight (`dovi5_hdr10` and `dovi7`/`dovi81` fallback paths) cleanly into `[0.5%, 0.99%]` monotonic worker progress (`status: "Precheck: Dolby Vision metadata"`) before `progressPlan.sourceScan` starts at `1%`.
- **3. Cache Verified Dolby Preflight Evidence in `.prechecks.gz` (`src/precheck_cache.js`, `scripts/build.py`):**
  - Load `sourcePrecheckRef` (via `quarantinedCandidate || retiredCandidatePrecheckRef || resolveSourcePrecheckRef()`) **before** running Dolby RPU extraction (`extractDolbyProfile5HdrMetadata` / `extractDolbyLevel6`), reusing cached verified `hdrPreflight` (`{ route, level6, level9, frames }`) when `sourceHash`, `hdrSignature` (FFprobe/FFmpeg/dovi_tool + `precheck_video` code hash), and frame count match.
  - Persist `hdrPreflight` optionally inside v2 `.prechecks.gz` manifests via `saveSourcePrecheck` / `loadSourcePrecheck` (`hdrPreflight` stays optional so existing `.prechecks.gz` files without it remain valid for `frameScan`/`audio` and simply populate `hdrPreflight` on the next completed precheck).
- **Files Affected:**
  - [`src/source_identity.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/source_identity.js): add `hashFileAsync` while keeping `hashFilePath` unchanged.
  - [`src/quarantine.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/quarantine.js): switch `findQuarantineCandidate`, `storeQuarantineCandidate`, `updateQuarantineFailure`, `quarantineVerifyCandidate` to async yielding hashing with optional `onProgress`.
  - [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js): add `-progress pipe:3` + async `dovi_tool export` + timer fallback heartbeats to `extractDolbyLevel6` and forward `options` in `extractDolbyProfile5HdrMetadata`.
  - [`src/precheck_cache.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/precheck_cache.js): support optional `hdrSignature` + validated `hdrPreflight` persistence/loading in `saveSourcePrecheck` / `loadSourcePrecheck`.
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py): map any new `hashFileAsync` / helper symbols without breaking stage isolation (`--check-isolation`).
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): wire async hash progress (`0.1–0.48%`), early `sourcePrecheckRef` resolution/load, cached `hdrPreflight` reuse, and live Dolby preflight progress (`0.5–0.99%`).
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md).
  - Tests: [`tests/source_identity.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/source_identity.test.js), [`tests/quarantine.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/quarantine.test.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/precheck_cache.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/precheck_cache.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - `tests/source_identity.test.js`: test `hashFileAsync` matches `hashFilePath`, emits monotonic `onProgress`, yields across chunks, and detects mid-read content size/stat mismatch.
   - `tests/quarantine.test.js`: test `findQuarantineCandidate` and `storeQuarantineCandidate` forward `onProgress` updates during hashing.
   - `tests/policy.test.js`: test `extractDolbyLevel6` / `extractDolbyProfile5HdrMetadata` emit `onProgress` updates via `-progress pipe:3` (and heartbeat fallback) + async `dovi_tool export` without mutating returned Level 6/Level 9 values.
   - `tests/precheck_cache.test.js`: test `saveSourcePrecheck` / `loadSourcePrecheck` backward compatibility when `hdrSignature`/`hdrPreflight` are omitted, independent invalidation when `hdrSignature` changes, and full reuse when present.
   - `tests/integration.test.js`: test DV Profile 5 retry with quarantined candidate emits monotonic hashing + Dolby preflight progress (`0.1 -> 0.48 -> 0.5 -> 0.99`) when `hdrPreflight` is absent and skips `dovi_tool` extraction on subsequent hit.
   - Run `npm test` to confirm Red failures.
2. **Green Phase (Implementation & Build):**
   - Implement updates in `src/source_identity.js`, `src/quarantine.js`, `src/policy.js`, `src/precheck_cache.js`, `scripts/stage_signatures.py`, and `scripts/build.py`.
   - Rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Run an isolated live smoke test in `tdarr-flow-live-test-20261102` against a short cropped sample of `The Matrix Resurrections (2021) WEBDL-2160p.mp4` verifying monotonic pre-scan hashing + Dolby Level 6/9 progress emission (`pipe:3` + async export) and `.prechecks.gz` `hdrPreflight` reuse on retry, then clean up `/test` and `/dev/shm`.
   - Update `docs/plans/IMPLEMENTATION_LOG.md` and run a final `make check`.

# V16.7 Execution Plan: 0.01% Stage Progress Precision & Stall-Safe Heartbeats for Narrow Stages

## Change Categorization
- **In-Place Regression Fix (V16.5 Progress Granularity + Heartbeat Guard):**
  - Resolves `14by1kh-log.txt` (`/mnt/media/movies/Watchmen (2009)/Watchmen (2009) WEBDL-2160p.mkv`, `83.88 GB`), where V16.5's narrower `audioPrecheck` span (`~0.74%` for DTS scan) combined with `stageProgressValue`'s `0.1%` rounding collapsed `~19m` of sequential `ffprobe -show_packets` progress down to only `7` distinct `percentage` steps (~12 GB per step), tripping Tdarr's `300s` Worker Stall Detector (`workerStallDetectorInterval: 300`).
  - Changes progress rounding resolution (`0.1% -> 0.01%`) and adds a reusable `ui_only` stall-safe timer heartbeat helper across `audioPrecheck`, `timelines`, `videoDecode`, `audioDecode`, and `runLimitedFfmpeg`, preserving all existing stage weights, cache signatures, and validation behavior.

## Architectural Review
- **1. 0.01% Precision + Reusable Stall-Safe Emitter (`src/progress.js`, `scripts/stage_signatures.py`):**
  - Update `stageProgressValue(range, ratio)` and `runLimitedFfmpeg` percentage calculation from `0.1%` (`* 10 / 10`) to `0.01%` (`* 100 / 100`), matching Tdarr's two-decimal percentage precision and restoring `0.02%` incremental updates across narrow stages (`audioPrecheck`, `timelines`, `remux`, `audioDecode`).
  - Add a shared `createStallSafeProgressEmitter({ updateWorker, range, status, workerDetails, minStep = 0.02, heartbeatIntervalMs = 60000 })` helper in `src/progress.js`:
    - `update(ratio, fps = 0)`: emits `stageProgressValue(range, ratio)` whenever `percentage >= lastEmitted + minStep` (or on completion `ratio >= 1`), recording `lastEmitAt`.
    - `run(asyncOperation)`: starts an `.unref()`'d periodic heartbeat timer every `heartbeatIntervalMs` (`60s` default); if no progress emission occurred during the interval, gently nudges `percentage` by `+0.01%` capped strictly below `range.end` (monotonic, bounded within `[range.start, range.end]`), and guarantees `clearInterval` on completion/error.
  - Add `"createStallSafeProgressEmitter": ("ui_only",)` to `SYMBOL_STAGE_MAP["progress.js"]` in `scripts/stage_signatures.py` so UI heartbeat tuning leaves precheck/quarantine caches untouched.
- **2. Wire Narrow Sequential Scans & Decodes Through the Shared Emitter (`scripts/build_additions.py`, `scripts/build.py`):**
  - Replace ad-hoc thresholded callbacks and protect long sequential scans/decodes with `createStallSafeProgressEmitter` in:
    - `precheckRetainedSourceAudio` (`audio DTS scan` + `retained audio decode`, `scripts/build_additions.py`).
    - `verifyVideoTimeline` (`scanTimelinePair`, `runVideo` QSV/CPU, `runAudio`, `scripts/build.py`).
- **Files Affected:**
  - [`src/progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js): `0.01%` precision in `stageProgressValue` and `runLimitedFfmpeg`, plus `createStallSafeProgressEmitter`.
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py): map `createStallSafeProgressEmitter` as `("ui_only",)`.
  - [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py): use `createStallSafeProgressEmitter` in `precheckRetainedSourceAudio`.
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): use `createStallSafeProgressEmitter` in `scanTimelinePair` / validation `runVideo` / `runAudio`.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md).
  - Tests: [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - `tests/progress.test.js`: assert `stageProgressValue({ start: 28.69, end: 29.43 }, ratio)` produces `0.01%`-granular monotonic steps (`> 25` distinct values over a narrow `0.74%` span, exact to 2 decimals) and test `createStallSafeProgressEmitter` emits `minStep` progress updates plus bounded monotonic timer heartbeats (`< range.end`) during silent child waits and cleans up its timer cleanly.
   - `tests/integration.test.js`: assert a `qsv` audio DTS precheck across `0.74%` width emits fine-grained (`>= 10` distinct) `"Precheck: audio DTS scan"` percentages monotonically without collapsing to `0.1%` jumps.
   - Run `node --test tests/progress.test.js tests/integration.test.js` to confirm expected Red failures.
2. **Green Phase (Implementation & Build):**
   - Implement `0.01%` precision + `createStallSafeProgressEmitter` in `src/progress.js`, register in `scripts/stage_signatures.py`, wire into `scripts/build_additions.py` and `scripts/build.py`, and rebuild `flow.json`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Run a quick isolated smoke test in `tdarr-flow-live-test-20261102` against a short sample from `Watchmen (2009) WEBDL-2160p.mkv` verifying `>= 10` distinct fine-grained updates during `"Precheck: audio DTS scan"` and monotonic `percentage` across the full run, then clean up container scratch files.
   - Update `docs/plans/IMPLEMENTATION_LOG.md` and run a final `make check`.

# V16.8 Execution Plan: Stall-Safe Heartbeats Across All Packet Timeline Pairs

## Change Categorization
- **In-Place Bug Fix / Progress Hardening (Non-Breaking):**
  - Follows up on `eZCjlc4-log.txt` (`/mnt/media/movies/Elvis (2022)/Elvis (2022) Remux-2160p.mkv`, `79.34 GB`, `571,905` frames), which ran under V16.6 and was killed by Tdarr's Worker Stall Detector `11m 28s` into `[Validation stage] timelines`.
  - V16.7 wrapped the video packet pair inside `timelineEmitter.run(...)`, but subsequent `scanTimelinePair(...)` calls for **audio streams, text/ASS/SSA subtitles, and `verifyPgsSegmentsBatch` (PGS subtitles)** in `verifyVideoTimeline` still only invoke `timelineEmitter.update(...)` outside `timelineEmitter.run(...)`, leaving huge TrueHD/DTS-HD/PGS timeline scans without a `60s` heartbeat.
  - This change keeps all validation tolerances, stream checks, signatures, and outputs identical in-place and ensures every `scanTimelinePair` call executes under an active `createStallSafeProgressEmitter` heartbeat timer.

## Architectural Review
- **1. Wrap `scanTimelinePair` Execution in `timelineEmitter.run(...)` (`scripts/build.py`):**
  - Inside `verifyVideoTimeline` (`scripts/build.py`), move `timelineEmitter.run(...)` directly into `scanTimelinePair` so every call (`video`, `audio`, `ass`/`ssa` `readSubtitlePackets`, other `subtitle` `measureStreamTimeline`, and `verifyPgsSegmentsBatch`) automatically runs under the `60s` monotonic heartbeat timer (`createStallSafeProgressEmitter` preserves `lastEmitted` across `.run(...)` calls on the same `timelineEmitter` instance and guarantees `clearInterval` in `finally`).
  - Remove the redundant outer `timelineEmitter.run(...)` wrapper around the video `scanTimelinePair(...)` call since `scanTimelinePair` itself now manages `timelineEmitter.run(...)`.
- **Files Affected:**
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): wrap `scanTimelinePair` body with `timelineEmitter.run(...)` instead of only the video pair.
  - [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js): add a regression test verifying that a slow/silent audio or subtitle timeline scan during `Validation: packet timelines` receives periodic monotonic heartbeat progress updates before completion.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md).

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Test First):**
   - Add a test in `tests/integration.test.js` simulating a slow/silent `ffprobe` audio or subtitle packet scan during `Validation: packet timelines` and asserting `timelineEmitter` emits monotonic heartbeat updates before completion (expected to fail while only the video pair runs inside `timelineEmitter.run(...)`).
   - Run `node --test tests/integration.test.js` to confirm the Red failure.
2. **Green Phase (Implementation & Build):**
   - Update `scanTimelinePair` in `scripts/build.py` so every pair executes inside `timelineEmitter.run(...)`.
   - Rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
   - Update `docs/plans/IMPLEMENTATION_LOG.md` and run a final `make check`.


# V16.9 Execution Plan: Single-Pass Batched Audio DTS Precheck & Non-Exhausting Progress Heartbeats

## Change Categorization
- **In-Place V16.7 Regression Fix & Performance Hardening (Non-Breaking):**
  - Resolves `5eERNkc-log.txt` (`/mnt/media/movies/Encanto (2021)/Encanto (2021) Remux-2160p.mkv`, `56.85 GB`, `5` retained audio tracks) and `PCWroFV-log.txt` (`/mnt/media/movies/Elvis (2022)/Elvis (2022) Remux-2160p.mkv`, `79.34 GB`, `3` retained audio tracks), both of which ran V16.7 and were killed by Tdarr's Worker Stall Detector during `[Audio precheck] Scanning DTS order`.
  - **Root causes fixed:**
    1. Per-track subdivision of the `0.74%` DTS scan budget left only `~0.148%` (`Encanto`) and `~0.247%` (`Elvis`) per track, so `createStallSafeProgressEmitter`'s `60s` `+0.01%` heartbeat exhausted `ceilingBeforeEnd` after ~`14m` / ~`24m` and flatlined at the exact same `percentage` until Tdarr killed both jobs at `20m 59s` and `28m 38s`.
    2. `precheckRetainedSourceAudio` re-demuxed the entire `60–80 GB` MKV sequentially `N` times (`ffprobe -select_streams <idx>` once per retained audio track).
  - Preserves all DTS repair decisions, validation contracts, Discord/Arr behavior, and existing `scanAudioDtsPackets` API in-place.

## Architectural Review
- **1. Single-Pass Batched Audio DTS Scanner (`src/audio_timing.js`, `scripts/stage_signatures.py`):**
  - Add `scanAudioDtsPacketsBatch(ffprobe, file, streams, runProcess, onProgress, fileSizeHint = 0)` (mapped to `("precheck_audio",)` in `scripts/stage_signatures.py`):
    - Multi-stream (`streams.length > 1`): executes a single `ffprobe -select_streams a -show_packets -show_entries packet=stream_index,dts_time,pos` pass using fast `indexOf` compact-field extraction, routing each packet to the matching retained stream's `createAudioDtsAnalyzer` while ignoring non-retained streams and throttling byte-position progress updates (`>= 0.0005` or `500 ms`).
    - Single-stream (`streams.length === 1`): preserves `-select_streams <idx>` and `packet=pts_time,dts_time,pos` for full test/mock compatibility.
    - Empty (`[]`): returns an empty `Map` without spawning `ffprobe`.
- **2. Non-Exhausting Heartbeats & Wider Precheck/Timeline Budgets (`src/progress.js`, `scripts/build_additions.py`, `scripts/build.py`):**
  - Rebalance `STAGE_PROGRESS_PROFILES` (`qsv`, `hybrid`, `sw_hdr`) to give `audioPrecheck: 4` and `timelines: 6` / `5.5` / `5` (summing to `100` per route).
  - Update `createStallSafeProgressEmitter` defaults to `minStep = 0.01`, `heartbeatIntervalMs = 120000`, and add `0.0001%` micro-nudge fallback up to `round4(end - 0.0001)` when `ceilingBeforeEnd` (`round2(end - 0.01)`) is reached on long silent/slow waits.
  - Wire `precheckRetainedSourceAudio` (`scripts/build_additions.py`) through a single `dtsEmitter.run(() => scanAudioDtsPacketsBatch(...))` call and set `timelineEmitter` `minStep: 0.01` (`scripts/build.py`).
- **Files Affected:**
  - [`src/audio_timing.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/audio_timing.js)
  - [`src/progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js)
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py)
  - [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py)
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py)
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md)
  - Tests: [`tests/audio_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/audio_timing.test.js), [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js)

## Step-by-Step Execution Path (TDD)
1. **Red Phase (Failing Tests First):**
   - `tests/audio_timing.test.js`: unit tests for multi-stream, single-stream, and empty `scanAudioDtsPacketsBatch`.
   - `tests/progress.test.js`: tests for `STAGE_PROGRESS_PROFILES` (`audioPrecheck >= 3.5`, `timelines >= 5`, total weight `100`) and `createStallSafeProgressEmitter` `120000ms` / `0.01` defaults + `0.0001%` micro-nudge continuation past `ceilingBeforeEnd`.
   - `tests/integration.test.js`: update existing timeline heartbeat test to `ms === 120000` and add multi-audio (`eng` + `spa`) test verifying single batched `ffprobe -select_streams a` DTS scan and `>= 1.5%` `"Precheck: audio DTS scan"` width.
   - Run `node --test tests/audio_timing.test.js tests/progress.test.js tests/integration.test.js` to confirm Red failures.
2. **Green Phase (Implementation & Build):**
   - Apply edits in `src/audio_timing.js`, `scripts/stage_signatures.py`, `src/progress.js`, `scripts/build_additions.py`, and `scripts/build.py`, then run `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` and `make check`.
   - Run an isolated live container smoke test in `tdarr-flow-live-test-20261102` on a 10s multi-audio clip (`elvis-10s.mkv`) verifying single batched DTS scan across `0:1, 0:2, 0:7`, `outputNumber: 1`, `monotonic: true`, and full cleanup of `/test/v169-check`.
   - Append V16.9 to `docs/plans/IMPLEMENTATION_LOG.md` and run final `python3 scripts/stage_signatures.py --check-isolation && make check`.

# V16.10 Execution Plan: Single-Pass Parallel Packet Timeline Validation & Fast Frame-Scan Parsing

## Change Categorization
- **In-Place Performance Optimization (Non-Breaking):**
  - Preserves every validation check, tolerance, error message, output format, and cache behavior identically while cutting multi-track `Validation: packet timelines` I/O by 6–8× and eliminating per-frame `RegExp` / array allocations in `recordHdrFrame` / `collectHdrFrameStatic` / `inspectVideoFrames`.

## Architectural Review
- **1. Single-Pass Batched Parallel Packet Timelines (`src/validation.js`, `scripts/build.py`, `scripts/build_additions.py`):**
  - Add `measureStreamTimelinesBatch(ffprobe, file, targets, runProcess, onProgress, durationHint, role = 'file')` to `src/validation.js` (`"*" -> ("decode",)`):
    - Single target preserves `-select_streams <idx>` and `packet=pts_time,dts_time,duration_time,pos[,size]`.
    - Multi-target runs a single `-show_packets` pass over `packet=stream_index,pts_time,dts_time,duration_time,pos[,size]`, demultiplexing packets in one pass across requested video, audio, and plain subtitle streams, preserving identical missing-PTS/DTS bitsets, error messages, and `pos`-based throttled progress.
  - In `verifyVideoTimeline` (`scripts/build.py` + `scripts/build_additions.py`), classify retained tracks upfront, run source and candidate `measureStreamTimelinesBatch` concurrently via `Promise.allSettled`, run copied ASS/SSA `readSubtitlePackets` in parallel via `Promise.allSettled`, and keep `scanTimelinePair` reporting smooth combined progress (`let p0 = 0, p1 = 0`). Keep `measureStreamTimeline` as a single-stream delegating wrapper for full API compatibility.
- **2. Zero-RegExp Single-Pass Frame Parsing (`src/policy.js`):**
  - Refactor `recordHdrFrame`, `collectHdrFrameStatic`, and `inspectVideoFrames` line scanning to use `indexOf('|')` / nested `readCompactField` scanning without per-frame `new RegExp(...)`, `.matchAll()`, or duplicate `.split('|')` array allocations, with no new top-level symbols in `src/policy.js`.
- **Files Affected:**
  - [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js)
  - [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js)
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py)
  - [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py)
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md)
  - Tests: [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js)

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add unit/regression tests in `tests/validation.test.js`, `tests/policy.test.js`, and `tests/integration.test.js`; confirm `measureStreamTimelinesBatch` and timeline scan count assertions fail before implementation.
2. **Green Phase:** Implement `measureStreamTimelinesBatch` (`src/validation.js`), batched parallel `verifyVideoTimeline` (`scripts/build.py`, `scripts/build_additions.py`), and fast `recordHdrFrame` / `collectHdrFrameStatic` / `inspectVideoFrames` (`src/policy.js`); rebuild `flow.json`.
3. **Verification:** Run `python3 scripts/stage_signatures.py --check-isolation`, `make check`, and an isolated `tdarr-flow-live-test-20261102` smoke test on `elvis-10s.mkv`, then log to `docs/plans/IMPLEMENTATION_LOG.md` and run a final check.


---

# V16.11 Execution Plan — Fallback Progress Reset & Proactive Timestamp-Isolated Decode

## Root Cause Analysis (`CysNZar-log.txt`, V16.10)
- `Elvis (2022) Remux-2160p.mkv` had 9,778 verified matched source/candidate video DTS ties (`Non-increasing DTS transitions: source 9778, candidate 9778; missing DTS: source 0, candidate 0`).
- During `video_decode`, `runVideo('qsv')` ran `-f null -` for `1484.99s` (`24m 45s`) across `videoDecodeRange` (`~89.01% -> 97.92%`), pushing `reportWorkerProgress`'s per-job `maxPercent` to `97.92%` before emitting non-monotonic DTS diagnostics.
- `verifyCandidateDecodes` then invoked `runVideo('timestamp-isolated')`, reusing the same `videoDecodeRange` (`89.01% -> 97.92%`). Because `reportWorkerProgress` clamps monotonically unless `resetProgress: true` is passed, every progress update and heartbeat for `56m 26s` was clamped flat to `97.92%`, triggering Tdarr's Worker Stall Detector.

## Architectural Review
- **Part A — Clean Progress Reset on Explicit Fallbacks & Retries (`src/progress.js`, `scripts/build.py`, `scripts/build_additions.py`, `scripts/build_validation.py`):**
  - Add `resetOnStart = false` option to `createStallSafeProgressEmitter` (`src/progress.js`, `ui_only` — zero stage cache hash impact; no new top-level symbols) so the first emission passes `resetProgress: true` to `reportWorkerProgress`, re-anchoring `maxPercent` cleanly to `range.start` while preserving strict monotonicity inside the retry run.
  - Wire explicit fallback resets across all 6 retry sites:
    1. `runVideo` (`scripts/build.py`): `videoAttemptCount++ > 0` passes `resetOnStart: true` on `qsv -> timestamp-isolated`, `qsv -> software`, and `software -> timestamp-isolated`.
    2. `runAudio` (`scripts/build.py`): `audioAttemptCount++ > 0` slices `audioDecodeRange` across retained tracks and passes `resetOnStart: audioAttemptCount === 2` on the first per-track isolation fallback.
    3. `checkSource` (`scripts/build.py`): add `-progress pipe:1 -nostats` and wrap in `createStallSafeProgressEmitter` with `resetOnStart: true`.
    4. `precheckRetainedSourceAudio` (`scripts/build_additions.py`): pass `resetOnStart = position === 0` to `decodeAudioStreams` when falling back to per-track isolation.
    5. `runSingleQuality` hybrid retry (`scripts/build.py`): reset progress to `progressPlan.encode.start` before `runFfmpeg(true, false)`.
    6. `encodeSvtFallback` (`scripts/build_validation.py`): reset progress to `progressPlan.encode.start` before SVT-AV1 CRF 28 green-y clamp retry.
- **Part B — Proactive `timestamp-isolated` Decode on Verified Matched DTS Ties (`src/validation.js`, `scripts/build.py`):**
  - Compute `proactiveTimestampIsolated = candidatePacketTimestampsVerified && b.outputDtsNonIncreasingCount > 0` in `verifyVideoTimeline` (`scripts/build.py`) and pass to `verifyCandidateDecodes` (`src/validation.js`).
  - When enabled and `candidatePacketTimestampsVerified` holds, bypass doomed `qsv`/`software` `-f null -` passes and run `runVideo('timestamp-isolated')` directly, recording `timestamp_isolated_decode` recovery in `report.recoveries`.
- **Files Affected:**
  - [`src/progress.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/progress.js)
  - [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js)
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py)
  - [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py)
  - [`scripts/build_validation.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_validation.py)
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md)
  - Tests: [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js)

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add unit and integration tests for `createStallSafeProgressEmitter({ resetOnStart: true })`, proactive `timestamp-isolated` bypass, and reactive fallback progress resets; verify failure before code changes.
2. **Green Phase:** Implement `resetOnStart` (`src/progress.js`), `proactiveTimestampIsolated` (`src/validation.js`), and retry resets/proactive routing (`scripts/build.py`, `scripts/build_additions.py`, `scripts/build_validation.py`); rebuild `flow.json`.
3. **Verification:** Run `python3 scripts/stage_signatures.py --check-isolation`, `make check`, and an isolated `tdarr-flow-live-test-20261102` smoke test, then append results to [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md) and run a final check.


---

# V16.12 Execution Plan — Bounded Intro-Splice HDR10 Mastering Display Normalizer

## Problem & Classification
- **Change Type:** Feature addition (in-place, user-approved), keeping default strict behavior across all existing callers and candidate validation (`allowIntroMasteringSplice = false` by default; enabled ONLY for `scanRole === "source"`).
- **Root Case (`KMhUS4Q-log.txt`):** UHD Blu-ray remuxes such as *Batman Begins (2005) Remux-2160p Proper.mkv* splice a short leading intro segment (frames 1–48 / `2.002s` at `max_luminance = 4000 cd/m^2`) ahead of a uniform main feature (`max_luminance = 1000 cd/m^2`, identical Display P3 primaries, `min_luminance = 0.0050 cd/m^2`, `MaxCLL 992 / MaxFALL 226`).
- **Verified FFmpeg Behavior (`tdarr-flow-live-test-20261102`):** Passing `-mastering_display "G(...)B(...)R(...)WP(...)L(...)"` as an input option before `-i` (already wired via `hdrMasterOverride`) overrides per-frame mastering display SEI uniformly across full GPU `av1_qsv`, hybrid `av1_qsv`, and `libsvtav1` without `sidedata=mode=delete` or dropping to CPU decode.

## Architectural Review
- **1. Bounded Source Intro-Splice Detection (`src/policy.js`):**
  - Update `recordHdrFrame(line, scan)` to pass `(scan.frames, frameTs)` into `collectHdrFrameStatic(line, info, frameIndex, timestamp)`.
  - In `collectHdrFrameStatic`, capture `info.firstFrameTs` before the early `side_datum/` check and, ONLY when `info.allowIntroSplice === true`, defer a single leading `max_luminance`-only transition within `introFrames <= 300` and `introDurationSec <= 5.0` (fallback `introFrames <= 150` if timestamps absent), while still setting `conflict = true` immediately on any 2nd transition, non-`max_luminance` mastering change, or `Content light level` change.
  - In `inspectVideoFrames`, initialize `allowIntroSplice` only when requested, enforce post-scan dominance (`postSpliceFrames >= introFrames * 3` and `introFrames / scan.frames <= 0.01` when `scan.frames >= 1000`), and strip temporary scratch properties (`allowIntroSplice`, `firstFrameTs`, `masteringFrames`).
  - Update `isSdrWithOrphanStaticHdr` to reject `scan.staticInfo.introSplice`, and allow `seedHdrMetadataFromMediaInfo` (`staticInfo` param) to accept MediaInfo's frame-0 `4000` master alongside a deferred `1000` feature master when `introSplice` is active.
- **2. Feature-Master Normalization (`src/policy.js`, `scripts/stage_signatures.py`, `scripts/build.py`):**
  - Add `normalizeIntroMasteringSplice(source, scan)` in `src/policy.js` (mapped to `("precheck_video", "encode", "decode")` in `scripts/stage_signatures.py`) to verify invariants, replace frame-0 intro mastering metadata with the main feature mastering metadata (rejecting any 3rd stream value), and format `masteringDisplayArg` for `hdrMasterOverride`.
  - Wire `allowIntroMasteringSplice: true` into source precheck `scanOptions` ONLY, invoke `normalizeIntroMasteringSplice` on HDR10-family routes (rejecting `orphan_dovi_sdr` and `dovi5_hdr10` if `introSplice` is present, skipping seek-heal stream-copy remux at quality floor when `introMasteringNormalized` is set), and log the normalized transition to job logs and `args.variables.user.hdr_conversion`.
- **Files Affected:**
  - [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js)
  - [`scripts/stage_signatures.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/stage_signatures.py)
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py)
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md)
  - Tests: [`tests/flow_test_runtime.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow_test_runtime.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js)

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Export `testNormalizeIntroMasteringSplice` in `tests/flow_test_runtime.js`, add unit/integration tests in `tests/policy.test.js` and `tests/integration.test.js`, and verify failure before implementation.
2. **Green Phase:** Implement intro-splice detection and normalization in `src/policy.js`, stage map entry in `scripts/stage_signatures.py`, and source/encode/remux wiring in `scripts/build.py`; rebuild `flow.json`.
3. **Verification:** Run `python3 scripts/stage_signatures.py --check-isolation`, `make check`, and an isolated `tdarr-flow-live-test-20261102` end-to-end encode test on a 12s clip from *Batman Begins (2005)*; append results to `docs/plans/IMPLEMENTATION_LOG.md` and run a final check.


---

# V16.13 Execution Plan — Extend Bounded Intro-Splice Normalizer to Content Light Level & Mastering Luminance

## Problem & Classification
- **Change Type:** Feature extension (in-place, user-approved), keeping strict default behavior (`allowIntroMasteringSplice = false` by default and on all candidate validation).
- **Root Case (`Hpck2U3-log.txt`):** UHD Blu-ray remuxes such as *The Mummy (1999) Remux-2160p Proper.mkv* share the same 48-frame (`2.002s`) seamless-branching studio intro splice as *Batman Begins (2005)*, except `Content light level metadata` (`MaxCLL`/`MaxFALL`) switches (`1033/345 -> 982/312`) at frame 49 while Mastering Display stays uniform (`Display P3, 0.0000 - 1000 cd/m^2`). Other discs can also switch `min_luminance`, `max_luminance`, and/or `MaxCLL`/`MaxFALL` together at that single intro splice boundary.
- **Verified FFmpeg Behavior (`tdarr-flow-live-test-20261102`):** Passing `-content_light 982,312` before `-i` (already wired via `hdrLightOverride`) overrides all `73/73` decoded frames uniformly to `982/312` in **Full QSV Hardware** mode without `sidedata=mode=delete`.

## Architectural Review
- **1. Combined Mastering-Luminance & CLL Intro-Splice Detection (`src/policy.js`):**
  - Update `collectHdrFrameStatic` so `masterChanged` (`hdrMasterFields`) and `lightChanged` (`max_content`, `max_average`) are evaluated together per frame when `info.allowIntroSplice === true`.
  - Require chromaticity fields (`red_x`, `red_y`, `green_x`, `green_y`, `blue_x`, `blue_y`, `white_point_x`, `white_point_y`) to remain identical while allowing a single transition of `min_luminance`/`max_luminance` (`0 <= min <= max`, `max > 0`) and/or integer `Content light level` (`1 <= avg <= max <= 65535`) within the leading `introFrames <= 300`, `introDurationSec <= 5.0` window (fallback `<= 150` frames if timestamps absent). Any 2nd transition, split-frame transition, invalid luminance/CLL, or chromaticity change fails immediately.
  - Update `inspectVideoFrames` cleanup to remove `lightFrames`, and update `seedHdrMetadataFromMediaInfo` to accept symmetric frame-0 MediaInfo CLL vs post-splice feature CLL when `introSplice.introLight` is verified.
- **2. Feature-Master & Feature-CLL Normalization (`src/policy.js`, `scripts/build.py`):**
  - Extend `normalizeIntroMasteringSplice(source, scan)` (keeping the existing mapped symbol name) to return `{ metadata, masteringDisplayArg, contentLightArg, normalized }` handling mastering-only, CLL-only, or combined intro splices while cross-checking stream metadata (rejecting any 3rd value).
  - In `scripts/build.py`, apply `hdrLightOverride = resolved.override || introNorm.contentLightArg || mediaInfoHdrSeed.contentLightOverride;` so feature CLL takes precedence over frame-0 MediaInfo CLL, log `[HDR metadata] Normalized leading intro HDR10 static splice (...)`, and record CLL/luminance normalization in `args.variables.user.hdr_conversion`.
- **Files Affected:**
  - [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js)
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py)
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json) & [`docs/plans/IMPLEMENTATION_LOG.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/docs/plans/IMPLEMENTATION_LOG.md)
  - Tests: [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js)

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Update/add tests in `tests/policy.test.js` and `tests/integration.test.js` for CLL-only and combined mastering+CLL intro splices, split/late/2nd-flip/invalid-CLL rejections, and confirm failure before production edits.
2. **Green Phase:** Update `collectHdrFrameStatic`, `seedHdrMetadataFromMediaInfo`, `inspectVideoFrames`, and `normalizeIntroMasteringSplice` (`src/policy.js`) and HDR routing (`scripts/build.py`); rebuild `flow.json`.
3. **Verification:** Run `python3 scripts/stage_signatures.py --check-isolation`, `make check`, and an isolated `tdarr-flow-live-test-20261102` end-to-end test on a 12s clip from *The Mummy (1999)*, then log to `docs/plans/IMPLEMENTATION_LOG.md` and run a final check.


---

# V16.14 Execution Plan — Confirmed Source-Corruption Release Blocklisting & Opt-Out Auto-Delete

## Change Categorization
- **In-Place Feature Extension (`notify_arr_iso`, `notify_failure`):**
  - Extends confirmed source-corruption handling (`sourceCorruption === true`) across [`src/arr_action.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/arr_action.js) and [`src/failure_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/failure_notify.js) with zero changes to `arc_av1_monolithic` or `STAGE_CODE_HASHES`.
  - Controlled by `TDARR_ARR_DELETE_CORRUPT` (defaults to `true` when unset/empty; set `TDARR_ARR_DELETE_CORRUPT=false` / `0` / `no` / `off` to keep corrupt files on disk while still blocklisting the bad release and triggering a replacement search).

## Architectural Review
- **Safety-First Order of Operations (`src/arr_action.js`):**
  1. Match exact Radarr `movieFile` or Sonarr `episodeFile` (unique basename match, narrowed by exact full normalized path if multiple matches exist).
  2. Query item history (`GET /api/v3/history/movie?movieId={targetId}` for Radarr; `GET /api/v3/history/series?seriesId={targetId}` plus `&seasonNumber={seasonNumber}` when `Number.isSafeInteger(Number(matchedFile.seasonNumber))` for Sonarr).
  3. Trace the newest matching `downloadFolderImported` event (`data.fileId === matchedFileId`, `data.importedPath` matching path/basename, or `matchedFile.sceneName === sourceTitle`), extract its `downloadId`, check whether a `downloadFailed` record already exists (`already_blocklisted`), or locate the matching `grabbed` history record (`grab.id`).
  4. Mark the grabbed history record failed via `POST /api/v3/history/failed/{grab.id}` (sending explicit `Content-Length: 0` header for empty-body POSTs) so Arr blocklists that release.
  5. **Only if** `deleteCorruptEnabled === true` **and** blocklist succeeded (`'blocklisted'` or `'already_blocklisted'`) **and** a unique positive integer `matchedFileId` exists: call `DELETE /api/v3/moviefile/{matchedFileId}` or `DELETE /api/v3/episodefile/{matchedFileId}`. Fail closed (skip deletion) on `no_history`, `history_unavailable`, `failed`, or `skipped_no_file_id`.
  6. Trigger `MoviesSearch` or `EpisodeSearch` via `POST /api/v3/command`.
- **Notifications & Docs (`src/failure_notify.js`, `scripts/build.py`, `README.md`, `.env.example`, `docs/architecture/FAILURE_DIAGNOSTICS.md`):**
  - Update `notify_failure` embeds to accurately report blocklist/delete/search status and avoid claiming `"original remains in place"` / `"kept the original file"` when `arr_corruption_delete_status === 'deleted'`, while still returning `outputNumber: 1` (`fail_flow`).

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Update `tests/arr_action.test.js` and `tests/failure_notify.test.js` with failing tests covering Radarr/Sonarr blocklist+delete+search, `TDARR_ARR_DELETE_CORRUPT=false` opt-out, already-blocklisted, fail-closed history/blocklist/file-ID guards, delete failure, non-corruption isolation, and notification embeds.
2. **Green Phase:** Implement changes in `src/arr_action.js`, `src/failure_notify.js`, and `scripts/build.py`, and rebuild `flow.json`.
3. **Documentation & Verification:** Update `.env.example`, `README.md`, `docs/architecture/FAILURE_DIAGNOSTICS.md`, and `docs/plans/IMPLEMENTATION_LOG.md`; verify `python3 scripts/stage_signatures.py --check-isolation` (unchanged engine stage hashes) and `make check` (`0` errors, full coverage, clean `git diff --check`).


---

# V16.15 Execution Plan — Mid-Movie Varying Content Light Level (MaxCLL/MaxFALL) Peak Normalization

## Change Categorization
- **In-Place Feature Extension (`src/policy.js`, `scripts/build.py`):**
  - Extends V16.13's source HDR static-metadata normalization in place to handle discs whose **Mastering Display metadata stays strictly uniform** (or has only the single bounded `<= 5.0s / <= 300 frames` leading intro splice), while **`Content light level metadata` (`MaxCLL`/`MaxFALL`) varies per scene or per chapter mid-movie** — observed in *Hellboy (2004)* (`9121/1265 -> 3646/166 -> 9121/1265`, QSV route) and *Toy Story 5 (2026)* (`130/66 -> 238/38 -> 259/35 -> 258/68`, `dovi7_hdr10` + `SVT-AV1` route).
  - Strictly preserves fail-closed rejection on:
    - Any mid-movie Mastering Display change outside the bounded 5s intro window (`red/green/blue/white_point`, `min_luminance`, `max_luminance`, or 2nd mastering switch).
    - Any invalid CLL values (`!Number.isInteger` or outside `1 <= MaxFALL <= MaxCLL <= 65535`).
    - All candidate validation scans (`allowIntroMasteringSplice = false` remains strictly per-frame uniform).
  - Preserves V16.13 exact behavior for single bounded leading intro splices (*The Mummy (1999)* `1033/345 -> 982/312`, *Batman Begins (2005)* `4000 -> 1000 cd/m²`).
  - **Empirically verified encoder behavior (`tdarr-flow-live-test-20261102`):** Passing `-content_light <maxCll>,<maxFall>` before `-i` (already wired via `hdrLightOverride`) overrides per-frame CLL SEI uniformly across `48/48` output frames (`100%`) on **both** `libsvtav1` and `av1_qsv`.

## Architectural Review
- **1. Full-Source Peak-CLL Tracking (`src/policy.js`):**
  - Keep `inspectVideoFrames` opt-in on `scanRole === 'source'` (`allowIntroMasteringSplice: true`):
    - In `collectHdrFrameStatic(line, info, frameIndex, timestamp)`:
      - Keep all Mastering Display checks unchanged (at most one single luminance-only transition inside `<= 300 frames / <= 5.0s` preserving identical primaries/white point; any other mastering change sets `info.conflict = true` immediately).
      - When `info.allowIntroSplice` is enabled and `lightValue` is valid (`1 <= cAvg <= cMax <= 65535`):
        - Track `info.initialLight` (first non-zero CLL) and `info.lastLight` (most recently seen non-zero CLL).
        - If a single CLL transition occurs inside the leading intro window (with or without mastering changing on the same boundary) and no later CLL switch occurs, keep `info.introSplice` intact so bounded intro-only splices (*The Mummy*) still normalize to the main-feature CLL (`982/312`).
        - If CLL switches **outside** the leading intro window (provided `!masterChanged` at that frame and Mastering Display stayed uniform/valid) OR switches a **second** time after a CLL-only intro splice (clearing `introSplice.introLight` and deleting `info.introSplice` if `!info.introSplice.introMastering`): activate `info.varyingCll = { switches, initialLight, minMaxContent, minMaxAverage }` while updating `info.light` to the component-wise running peak `{ side_data_type: 'Content light level metadata', max_content: Math.max(...), max_average: Math.max(...) }` across all remaining scanned frames (incrementing `switches` whenever `lightValue` differs from `info.lastLight`).
      - Strip scratch fields (`firstFrameTs`, `masteringFrames`, `lightFrames`, `initialLight`, `lastLight`) inside `inspectVideoFrames` before returning `scan.staticInfo`.
  - Update `isSdrWithOrphanStaticHdr` (and `scripts/build.py` `orphan_dovi_sdr` / `dovi5_hdr10` guards) to also reject `scan.staticInfo?.varyingCll` so non-HDR10 routes remain strictly protected.
  - Update `seedHdrMetadataFromMediaInfo` to accept frame-0 MediaInfo CLL alongside `staticInfo.varyingCll` peak `staticInfo.light` when MediaInfo matches `varyingCll.initialLight` or `staticInfo.light`.
  - Update `normalizeIntroMasteringSplice(source, scan)`:
    - Handle `staticInfo.introSplice`, `staticInfo.varyingCll`, or both together (`introMastering` + `varyingCll`).
    - When `varyingCll` is present, validate `initialLight` and peak `staticInfo.light`, ensure any existing non-`0/0` stream/MediaInfo CLL matches either `varyingCll.initialLight` or `staticInfo.light` (still rejecting an unrelated injected 3rd CLL value), always emit `contentLightArg = "${peakMax},${peakAvg}"` (even when `initialLight` equals `peakLight`, as in *Hellboy* `9121/1265 -> 3646/166 -> 9121/1265`), replace stream CLL with peak CLL, and populate `normalized.varyingCll`.
- **2. Routing, Preflight & Quality-Floor Guards (`scripts/build.py`):**
  - At line 945 (`dovi7` / `dovi81` preflight cache fast-path): guard with `&& !frameScan.staticInfo?.introSplice && !frameScan.staticInfo?.varyingCll` so `preflightHdrSource` / `preflightHdrLightOverride` from frame-0 opening probe does not shadow the full-film peak CLL from `frameScan`.
  - At `mustRetainOriginalAtQualityFloor` / `introMasteringNormalized` remux guard: keep the existing regex guard intact for `tests/flow.test.js`, and skip `seek_heal` copy remux whenever `introMasteringNormalized` is truthy (`introNorm.normalized` covers both `introSplice` and `varyingCll`), since a stream-copy remux would copy varying source CLL packets that candidate validation rejects.
  - Update `[HDR metadata]` log line and `args.variables.user.hdr_conversion` summary to clearly describe normalized varying CLL (`peak MaxCLL/MaxFALL across N switch(es)`).
- **3. Tests & Docs:**
  - `tests/policy.test.js`: test mid-movie CLL dips/peaks (*Hellboy* `9121/1265 -> 3646/166 -> 9121/1265`, *Toy Story 5* `130/66 -> 238/38 -> 259/35 -> 258/68`), CLL promotion after >1 switch, preservation of bounded *The Mummy* intro splice (`982/312`), strict rejection on mid-movie mastering change / invalid CLL / candidate varying CLL, and `seedHdrMetadataFromMediaInfo` with `varyingCll`.
  - `tests/integration.test.js`: real FFmpeg end-to-end tests with multi-segment HEVC fixtures (`hdr10` QSV path emitting `-content_light 9121,1265` and `dovi`/`svt` `libsvtav1` path emitting `-content_light 259,68`), plus strict rejection of a candidate retaining varying CLL.
  - `docs/plans/IMPLEMENTATION_LOG.md`: append V16.15 verification results.

## Execution Path (TDD)
1. **Red Phase:** Add failing unit & integration tests in `tests/policy.test.js` and `tests/integration.test.js`; verify failures before production edits.
2. **Green Phase:** Update `src/policy.js` and `scripts/build.py`, and rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verification:**
   - Run `python3 scripts/stage_signatures.py --check-isolation` (confirm all 4 isolation invariants pass) and `make check` (`423+` tests passing, coverage >= 90%, `git diff --check` clean).
   - Run an isolated live container encode smoke test in `tdarr-flow-live-test-20261102` on short spliced clips matching *Hellboy (2004)* (`av1_qsv`) and *Toy Story 5 (2026)* (`libsvtav1` + DV7->HDR10) confirming `outputNumber: 1` and 100% uniform frame CLL, then clean scratch directories cleanly.
   - Append V16.15 results to `docs/plans/IMPLEMENTATION_LOG.md` and run a final `make check`.


---

# V16.16 Execution Plan — Stall-Safe Dolby Preflight Progress & Bounded DV7/8.1 Level 6 Frame Tolerance

## Change Categorization
- **In-Place Reliability Fix & Bounded Tolerance Extension (`scripts/build.py`, `tests/`):**
  - **Fix 1 (*Tron (1982)* `XfzHcXP-log.txt`):** Eliminates false `Tdarr_Node` worker stall cancellations during slow `45+ GB` Dolby Vision RPU extractions (`extractDolbyLevel6` / `extractDolbyProfile5HdrMetadata`) by routing `onDoviProgress` through `createStallSafeProgressEmitter` instead of letting `percentage` freeze at `0.93%`–`0.94%`.
  - **Fix 2 (*Skyfall (2012)* `nODT1Mx-log.txt`):** Relaxes the exact `1:1` Level 6 frame-count check in `scripts/build.py` **only** for `dovi7` / `dovi81` HDR10-base routes (where the DV EL+RPU is discarded anyway and all present Level 6 rows already passed strict uniformity in `summarizeLevel6Rows`), allowing `1..2` missing RPU frames on full-length streams (`>= 100` frames) with a `[HDR warning]` log.
  - **Preserved Strictness:** `dovi5_hdr10` continues to require an exact `1:1` Level 6 frame count (`preflightLevel6.frames === frameScan.frames`), and any `dovi7`/`dovi81` mismatch where `preflightLevel6.frames > frameScan.frames` or `frameScan.frames - preflightLevel6.frames > 2` (or `frameScan.frames < 100`) still fails closed with `Dolby Level 6 frame count mismatch`.

## Architectural Review
- **1. Stall-Safe Dolby Preflight Progress (`scripts/build.py`):**
  - Replace the raw `onDoviProgress` callback (lines `702-706`) with `createStallSafeProgressEmitter({ updateWorker: args.updateWorker, range: { start: 0.5, end: 0.98 }, status: 'Precheck: Dolby Vision metadata', workerDetails: initialWorkerProgressDetails, minStep: 0.01, heartbeatIntervalMs: 60000 })`.
  - Wrap `extractDolbyProfile5HdrMetadata` (line `725`) and `extractDolbyLevel6` (line `747`) in `doviProgress.run(async () => ...)` and pass `onProgress: info => doviProgress.update(info?.ratio, info?.fps)`.
  - Because `createStallSafeProgressEmitter` emits `round4` micro-nudges (`+0.0001%`) up to `0.9799%` whenever `round2` reaches `ceilingBeforeEnd`, `Tdarr_Node` sees monotonic progress updates even if a large array demux/RPU extraction takes >50 minutes.
  - Does **not** alter `STAGE_CODE_HASHES` stage blocks (`precheck_video`, `precheck_audio`, `encode`, `candidate_frames`, `decode`), keeping `stage_signatures.py --check-isolation` passing.
- **2. Bounded DV7/8.1 Level 6 Frame Tolerance (`scripts/build.py`):**
  - At line `774` (`if (preflightLevel6 && preflightLevel6.frames !== frameScan.frames)`):
    - Keep exact equality required when `preflightDoviRoute === 'dovi5_hdr10'`.
    - For `dovi7` / `dovi81` routes, compute `const missingL6 = frameScan.frames - preflightLevel6.frames`:
      - If `missingL6 >= 1 && missingL6 <= 2 && frameScan.frames >= 100`, log `[HDR warning] Dolby Level 6 metadata missing on ${missingL6} of ${frameScan.frames} frame(s); all ${preflightLevel6.frames} present frames are uniform.` and continue.
      - Otherwise throw `Error(\`Dolby Level 6 frame count mismatch (${preflightLevel6.frames} / ${frameScan.frames})\`)`.
- **3. Tests & Docs:**
  - `tests/` (TDD Red -> Green):
    - Add unit/flow tests verifying: (a) `dovi7_hdr10` with `1` or `2` missing Level 6 frames (`>= 100` frames, uniform Level 6) passes with `[HDR warning]` instead of failing; (b) `3+` missing frames, excess Level 6 frames (`preflightLevel6.frames > frameScan.frames`), short streams (`< 100`), or `dovi5_hdr10` with `1` missing frame still throw `Dolby Level 6 frame count mismatch`; (c) `createStallSafeProgressEmitter` over `{ start: 0.5, end: 0.98 }` continues emitting advancing `percentage` values past the `0.92` ratio mark.
  - Rebuild `flow.json` via `python3 scripts/build.py`.
  - Update `docs/plans/IMPLEMENTATION_LOG.md`.

## Execution Path (TDD)
1. **Red Phase:** Add failing tests covering the DV7/8.1 bounded Level 6 tolerance, strict rejections (`>2`, excess, `<100`, `dovi5_hdr10`), and stall-safe Dolby preflight progress behavior; verify they fail.
2. **Green Phase:** Update `scripts/build.py`, rebuild `flow.json`, and verify all tests pass.
3. **Verification:** Run `python3 scripts/stage_signatures.py --check-isolation && make check` (`0` failures, `git diff --check` clean) and update `docs/plans/IMPLEMENTATION_LOG.md` before final `make check`.


---

# V16.17 Execution Plan — Auto-Publish `:latest` on `main` Image Builds

## Change Categorization
- **In-Place Workflow Update (`.github/workflows/tdarr-denix-image-build.yml`):**
  - Updates `Build or publish candidate` so pushes to `main` automatically tag and push `:latest` and `:sha-${{ github.sha }}` alongside `:candidate-${{ github.sha }}` once the build succeeds, while PR builds keep `push: false`.
  - Retains `.github/workflows/tdarr-denix-image-promote.yml` unchanged for manual rollbacks to any prior `candidate-<sha>`.

## Architectural Review
- In `.github/workflows/tdarr-denix-image-build.yml`:
  - Replace single `tags: ${{ env.IMAGE }}:candidate-${{ github.sha }}` with multi-line tags:
    - `${{ env.IMAGE }}:candidate-${{ github.sha }}`
    - `${{ env.IMAGE }}:sha-${{ github.sha }}`
    - `${{ env.IMAGE }}:latest`
  - Update `Report candidate reference` step summary on `push` to list all three published tags.
  - Validate YAML syntax and `make check`.


---

# V16.18 Execution Plan — Allow Timestamp-Isolated Decode Recovery When Candidate Preserves Source Missing-DTS Packets

## Change Categorization
- **In-Place Bug Fix (`scripts/build.py` `STAGE:decode`):**
  - Fixes a validation regression affecting dozens of `Monster` episodes and 4 `Log Horizon` episodes after `[Size guard] Seek-healing remux`:
    - Those sources already contain `2` video packets with `N/A` DTS (`Non-increasing DTS transitions: source 0, candidate 0; missing DTS: source 2, candidate 2`).
    - Candidate `frames` validation (`strictCandidateFrames === true`) passed all frame-count and PTS checks (`34,019` / `35,293` frames), but `ffmpeg -f null -` in `video_decode` emitted `[null @ ...] Application provided invalid, non monotonically increasing dts to muxer in stream 0`.
    - Because `scripts/build.py` checked `b.missingDtsCount === 0` instead of `b.missingDtsCount <= a.missingDtsCount`, `candidatePacketTimestampsVerified` evaluated to `false`, blocking `verifyTimestampIsolatedVideo` fallback and failing the job as `[Validation inconclusive]`.
  - **Preserved Strictness:** Candidates that introduce **new** missing-DTS packets (`b.missingDtsCount > a.missingDtsCount`) or new non-increasing DTS transitions (`b.outputDtsNonIncreasingCount > a.outputDtsNonIncreasingCount`), or fail `strictCandidateFrames`, still set `candidatePacketTimestampsVerified = false` and fail closed.

## Architectural Review
- **1. `scripts/build.py` (inside `STAGE:decode`):**
  - Update line `230`:
    - From: `b.missingDtsCount===0`
    - To: `b.missingDtsCount<=a.missingDtsCount`
  - Rebuild `flow.json` (updates `STAGE_CODE_HASHES.decode` so stale `decode` cache is invalidated, while keeping `encode`, `precheck_video`, `precheck_audio`, and `candidate_frames` hashes untouched).
- **2. Tests & Docs:**
  - `tests/flow.test.js`: Add TDD test verifying `engine` uses `b.missingDtsCount<=a.missingDtsCount` (and not `b.missingDtsCount===0`) in `STAGE:decode`.
  - `docs/plans/IMPLEMENTATION_LOG.md`: Append V16.18 entry.
  - Run `python3 scripts/stage_signatures.py --check-isolation && make check`.

---

# V16.19 Execution Plan — Fast Frame Scan (`TDARR_FRAME_SCAN_MODE`) & NVMe-First Cache (`TDARR_PREFER_RAM_CACHE`)

## Change Categorization
- **Default Optimization with Env-Flag Overrides:**
  - Sets `TDARR_PREFER_RAM_CACHE` default to `0` (`false`, skipping `/dev/shm` and using disk/NVMe cache paths; set `1`/`true` to opt back in to `/dev/shm`) to prevent tmpfs RAM thrashing (`kswapd0`/`kcompactd0`).
  - Sets `TDARR_FRAME_SCAN_MODE` default to `sampled` (packet-level `-show_packets` for exact full-file frame counts and presentation-order PTS parity + multi-point `-read_intervals` `-show_frames` for interlace, color, and HDR/DV/HDR10+ verification; set `full` for full-file CPU `-show_frames` decode) to eliminate CPU `ffprobe -show_frames` bottlenecks while maintaining timestamp and metadata guards.

## Architectural Review
- **`src/policy.js`**: Add `getFrameScanMode`, `shouldPreferRamCache`, `buildSampledReadIntervals`, `buildVideoPacketScanArguments`, and `inspectVideoPackets`; extend `buildFrameScanArguments` for optional `-read_intervals`; update `inspectVideoFrames` to dispatch between `full` and `sampled`.
- **`scripts/build_additions.py`**: Gate `/dev/shm` inclusion in cache candidate selection behind `shouldPreferRamCache()`.
- **`scripts/build.py` & `scripts/stage_signatures.py`**: Resolve `frameScanMode` early, fold `scanMode` into `sourceVideoSignature` and `buildCandidateFramesSignature`, pass `scanMode` to source/candidate `inspectVideoFrames`, handle `sampled` dynamic-HDR presence checks on stream-copy fallbacks, and register new `policy.js` declarations in `SYMBOL_STAGE_MAP`.
- **`tests/` & Docs**: Add TDD tests in `tests/policy.test.js`, `tests/flow.test.js`, `tests/integration.test.js`, rebuild `flow.json`, verify `make check`, and document flags in `README.md` and `.env.example`.

---

# V16.20 Execution Plan — Filter Benign Attached-Image Diagnostics in Subtitle Scan & Tolerate Sub-1ms Source DTS Quantization in Matroska

## Change Categorization
- **In-Place Bug Fixes:**
  1. **`src/subtitle_timing.js` & `scripts/build.py`**: Filter benign attached-image decoder diagnostics (e.g., `[mjpeg @ 0x...] bits 254 is invalid`) emitted when `ffprobe -select_streams s -show_packets` opens a container with an embedded cover-art stream (`disposition.attached_pic === 1` or image codec `mjpeg`/`png`/`bmp`/`webp`/`gif`), while keeping strict failure on all real subtitle/container diagnostics.
  2. **`src/validation.js` & `scripts/build.py`**: Track `subMsDtsSteps` (`0 < dts - previousDts <= 1ms`) and `outputDtsBackwardCount` (`dts < previousDts`) in `measureStreamTimelinesBatch`, tolerate equal-DTS Matroska millisecond quantization ties matching source `subMsDtsSteps` in `validateVideoPacketDts` when zero new strictly backward DTS jumps occur, and propagate into `STAGE:decode` `candidatePacketTimestampsVerified`.

## Architectural Review
- `src/subtitle_timing.js`: Add and export `filterSubtitleScanDiagnostics(diagnostic, streams = [])`.
- `scripts/stage_signatures.py`: Register `"filterSubtitleScanDiagnostics": ("encode",)`.
- `src/validation.js`: Extend `measureStreamTimelinesBatch` and `validateVideoPacketDts`.
- `scripts/build.py`: Call `filterSubtitleScanDiagnostics(diagnostic, streams)` in the ASS/SSA subtitle precheck and update `candidatePacketTimestampsVerified` in `STAGE:decode`.
- `tests/subtitle_timing.test.js`, `tests/validation.test.js`, `tests/flow.test.js`: Add TDD tests, rebuild `flow.json`, and run `make check && python3 scripts/stage_signatures.py --check-isolation`.

---

# V16.21 Execution Plan — Production Failure Fixes (SVT-AV1 HDR Params, AV1 Color Metadata BSF, Seek-Heal MP4→MKV DTS, HDR Vivid, H.264 Macroblock Corruption)

## Change Categorization
- **In-Place Bug Fixes & HDR Vivid Feature Addition:**
  1. **SVT-AV1 HDR Params (`src/policy.js`, `scripts/build.py`):** Add `parseSvtHdrRational` and `buildSvtAv1HdrParams` to serialize `Mastering display metadata` (`enable-hdr=1:mastering-display=...`) and non-zero `Content light level metadata` (`content-light=...`) into `-svtav1-params` on the `libsvtav1` HDR fallback path and include it in `currentEncodeSignature`.
  2. **AV1 Color Metadata BSF (`src/policy.js`, `scripts/build.py`):** Add `buildAv1MetadataBsfArg` with ITU-T H.273 mappings (`color_primaries`, `transfer_characteristics`, `matrix_coefficients`, `color_range`) and pass `-bsf:v av1_metadata=...` on non-copy AV1 encodes (QSV and SVT-AV1) so per-frame `unknown` VUI fields cannot erase stream color signaling.
  3. **Bounded MP4→MKV Seek-Heal DTS Derivation (`src/validation.js`, `scripts/build.py`):** Extend `validateVideoPacketDts(source, candidate, { isSeekHeal })` and `STAGE:decode` `candidatePacketTimestampsVerified` to tolerate up to 4 initial derived missing/non-increasing DTS transitions on seek-heal remuxes when `outputDtsBackwardCount` does not increase, routing directly to `timestamp-isolated` software decode.
  4. **HDR Vivid (`CUVA 005.1`) → Static HDR10 (`src/policy.js`, `scripts/build.py`):** Track `hdrVivid` separately in `inspectVideoFrames`/`recordHdrFrame`, route verified HEVC BT.2020 PQ HDR Vivid sources to `hdrvivid_hdr10`, strip `DYNAMIC_HDR_VIVID` in `composeVideoFilterChain`, and enforce `rejectHdrVivid` on encoded output (while preserving `hdrVivid` on seek-heal remuxes).
  5. **H.264 Macroblock Corruption Detection (`src/policy.js`):** Extend `VIDEO_BITSTREAM_CORRUPTION_RE` to recognize `error while decoding mb \d+ \d+` and `top block unavailable for requested intra mode` during source precheck.

## Verification
- Registered all 7 new top-level `src/policy.js` declarations in `scripts/stage_signatures.py`.
- Added unit/contract tests in `tests/policy.test.js`, `tests/validation.test.js`, `tests/flow.test.js`, and `tests/flow_test_runtime.js`; rebuilt `flow.json` via `python3 scripts/build.py`; verified `npm test` and `npm run test:coverage`.

---

# V16.22 Execution Plan — Production Failure Remediation (7 Fixes, TDD)

## Change Categorization
- **In-Place Bug Fixes & Non-Breaking Validation/Policy Enhancements:**
  1. **EBML Container Corruption Classification (`src/policy.js`, `src/arr_action.js`, `scripts/build.py`):** Recognize `invalid as first byte of an ebml number` and `ebml header parsing failed` in `VIDEO_BITSTREAM_CORRUPTION_RE` / `arr_action.js` and prefix `[Subtitle guard]` source corruption errors with `[Source media corruption]` so damaged Matroska files trigger Arr blocklist/replacement.
  2. **FFmpeg `-map_metadata` / `-map_chapters` Ordering (`scripts/build.py`):** Emit `-map_metadata 0 -map_chapters 1` after all `-i` inputs (including reconstructed `normalizedAssPaths` inputs) to prevent FFmpeg exit 234 input-option misapplication.
  3. **Zero-Duration Empty ASS Spacer Tolerance (`src/subtitle_timing.js`):** Allow `validateCopiedSubtitlePackets` to pass when `outputPackets.length < sourcePackets.length` solely due to zero-duration empty ASS cues moved to `extradata` during chronological reconstruction, while still rejecting any omitted cue with text or positive duration.
  4. **Candidate Audio Decode DTS-HD MA XLL Tolerance (`src/validation.js`):** Add `isKnownNonFatalAudioDecodeDiagnostic` so exit-0 `[dca] Read past end of XLL band data` diagnostics on candidate audio decodes match source precheck tolerance.
  5. **MP4 `ctts` Sampled Prefix Timestamp Recovery (`src/policy.js`, `scripts/build.py`):** Add `verifySampledPrefixTimestampsWithBestEffort` to cross-check prefix timestamp mismatches (`mismatchIndex < 120`) in `sampled` mode against decoded `best_effort_timestamp_time` when a raw `pts_time` vs `best_effort_timestamp_time` discrepancy is confirmed.
  6. **Seek-Heal Synthetic Monotonic DTS Retry (`scripts/build.py`):** Add `remuxSyntheticDts` retry (`-fflags +genpts` without `+igndts` + `-bsf:v setts=dts=N:pts=PTS`) when Seek-Heal `-c:v copy` hits `Non-monotonic DTS`.
  7. **Automatic SVT-AV1 Fallback on `av1_qsv` Non-Monotonic DTS (`scripts/build.py`):** Fall back to Software SVT-AV1 CRF 28 when `av1_qsv` fails with a `Non-monotonic DTS` mux error.

## Verification
- Write failing TDD unit/contract tests in `tests/policy.test.js`, `tests/arr_action.test.js`, `tests/subtitle_timing.test.js`, `tests/validation.test.js`, and `tests/flow.test.js`, then implement Fixes 1–7, rebuild `flow.json`, and verify `make check`.

---

# V16.23 Execution Plan — Production MP4 Equal-DTS Tie Fix, Fallback CRF Log Fix & 100% Test Coverage

## Change Categorization
- **In-Place Bug Fixes (Non-Breaking Behavioral Refinement) + Test/Coverage Expansion:**
  1. **Production Error Diagnosis (`Tdarr` Unraid SQLite + `JobReports`):**
     - The only 3 active `Transcode error` files (`Iron Man 3 (2013)`, `Iron Man 2 (2010)`, and `Everything Everywhere All at Once (2022)`, all `[Bluray-2160p Proper][DV HDR10][EAC3 7.1]-BHDStudio.mp4`) share a container `ctts`/IDR boundary quirk where container packet `pts_time`/`dts_time` (`ffprobe -show_packets`) are strictly increasing (`0` non-increasing DTS), yet FFmpeg's CPU HEVC decoder (`libavcodec`) emits an identical `AVFrame.best_effort_timestamp` (`9.926583 -> 9.926583` at frame 240 in IM2/IM3; `0.917583 -> 0.917583` at frame 24 in EEAAO).
     - After `av1_qsv` falls back to CPU-decoded `libsvtav1` (or proactive SVT-AV1 routing on EEAAO), `libsvtav1` inherits the duplicate `AVFrame.pts` and outputs 1 equal-DTS packet pair (`outputDtsNonIncreasingCount: 1`, `outputDtsBackwardCount: 0`, `missingDtsCount: 0`). `validateVideoPacketDts` and `STAGE:decode` reject this as `[Validation inconclusive] Candidate video has 1 non-increasing DTS transitions; source has 0.`
     - All other post-V16.22 failures (`Ace of Diamond S01E38`, `Ace of Diamond S01E58`, `The Naked Gun 2½`) are genuine `[Source media corruption]` (`invalid as first byte of an EBML number`, `[ac3] incomplete frame`).
  2. **Fallback CRF Log Bug (`scripts/build.py`):**
     - On `av1_qsv` `Non-monotonic DTS` fallback to `libsvtav1` CRF 28, `runSingleQuality` retained its initial `q` parameter (`22`) in the closure, logging `[Arc AV1] SVT-AV1 CRF 22 produced ...` instead of `CRF 28`.
  3. **100% Coverage (`scripts/run-coverage.js` + `tests/*.test.js`):**
     - Bring all 10 `src/*.js` modules tracked in `scripts/run-coverage.js` (`audio_timing.js`, `discord_webhook.js`, `pgs.js`, `precheck_cache.js`, `progress.js`, `quarantine.js`, `reservations.js`, `source_identity.js`, `subtitle_timing.js`, `validation.js`) to **100% line coverage and 100% function coverage** (and maximize branch coverage), and enforce `--test-coverage-lines=100` and `--test-coverage-functions=100`.

## Architectural Review
- **Files Affected:**
  - [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js):
    - In `measureStreamTimelinesBatch`, record bounded `equalDtsTimes` (up to 16 packet timestamps where `dts === state.previousDts` for `type === 'video'`).
    - Add `verifySourceDecodeTimestampTies(ffprobe, sourceFile, sourceIndex, candidateEqualDtsTimes, runProcess, sourceFrameCount)` (exported via `src/validation.js`) that probes narrow `-read_intervals` windows (`-show_frames -show_entries frame=pts_time,best_effort_timestamp_time`) around each candidate equal-DTS timestamp and counts transitions confirmed by a source decoder `best_effort_timestamp_time` tie (`be[i] <= be[i-1]` or `Math.abs(pts[i] - be[i]) > 0.002`).
    - Extend `validateVideoPacketDts(source, candidate, options = {})` to accept `verifiedDecodeTieSlack` (non-negative safe integer, default `0`) alongside `subMsSteps` and `seekHealTolerance`, while continuing to reject any `afterBack > beforeBack`, `afterMissing > beforeMissing + seekHealTolerance`, or unverified DTS ties.
  - [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
    - Inside `verifyVideoTimeline` (`STAGE:decode`), when `!isSeekHeal && durationHints?.strictCandidateFrames === true && (b.outputDtsBackwardCount || 0) <= (a.outputDtsBackwardCount || 0) && b.missingDtsCount <= a.missingDtsCount`, and `0 < b.outputDtsNonIncreasingCount - (a.outputDtsNonIncreasingCount + (a.subMsDtsSteps || 0)) <= 4`, invoke `verifySourceDecodeTimestampTies(...)`, pass `{ isSeekHeal, verifiedDecodeTieSlack }` to `validateVideoPacketDts`, and add `verifiedDecodeTieSlack` to `candidatePacketTimestampsVerified` so `proactiveTimestampIsolated` validates via `verifyTimestampIsolatedVideo`.
    - In `runSingleQuality` callback (around line 1260), compute `const effectiveQ = softwareHdrFallback ? quality : q;` so `SVT-AV1 CRF 28` fallback logs `CRF 28` accurately (and return/propagate `effectiveQ` cleanly).
  - [`scripts/run-coverage.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/run-coverage.js):
    - Raise `--test-coverage-lines=100` and `--test-coverage-functions=100`.
  - **Tests (`tests/*.test.js`):**
    - [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js): Add TDD unit tests for `measureStreamTimelinesBatch` `equalDtsTimes`, `verifySourceDecodeTimestampTies`, `validateVideoPacketDts` `verifiedDecodeTieSlack` (accepting verified ties and rejecting unverified/backward/missing ties), plus tests covering lines `204`, `234-235`, `286-287`, `385-386`.
    - [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js): Add contract tests for `verifyVideoTimeline` `verifiedDecodeTieSlack` wiring and `SVT-AV1 CRF 28` fallback logging (`effectiveQ`).
    - [`tests/audio_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/audio_timing.test.js), [`tests/discord_webhook.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/discord_webhook.test.js), [`tests/pgs.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/pgs.test.js), [`tests/precheck_cache.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/precheck_cache.test.js), [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js), [`tests/quarantine.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/quarantine.test.js), [`tests/reservations.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/reservations.test.js), [`tests/source_identity.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/source_identity.test.js), [`tests/subtitle_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/subtitle_timing.test.js): Add unit tests covering every remaining uncovered line, function, and edge-case branch.
  - [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): Regenerate deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Write failing tests in `tests/validation.test.js` and `tests/flow.test.js` for the MP4 `best_effort_timestamp` equal-DTS tie fix and fallback CRF logging, plus failing coverage threshold / uncovered path tests across `tests/*.test.js`; run `npm run test:coverage` to observe expected failures.
2. **Green Phase:** Implement `equalDtsTimes`, `verifySourceDecodeTimestampTies`, and `verifiedDecodeTieSlack` in `src/validation.js`, wire into `scripts/build.py` (alongside the `effectiveQ` log fix), and rebuild `flow.json` via `python3 scripts/build.py`.
3. **Refactor & Verify:** Update `scripts/run-coverage.js` thresholds to 100%, run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`) confirming 100% lines and 100% functions across all tracked modules with 0 failures.

---

# 95%+ Branch Coverage Plan

## Change Categorization
- **Non-Breaking Enhancement (Test & Coverage Gate Addition):**
  - No API shape changes, data model updates, or production behavior changes in `src/*.js` or `flow.json` (unless an unreachable dead branch is discovered, which would be flagged separately).
  - Baseline: 100% lines, 100% functions, **82.59% branches** (1421/1722 in LCOV across the 10 modules tracked in `scripts/run-coverage.js`).
  - Target: **95%+ branch coverage** overall and enforce `--test-coverage-branches=95` in `scripts/run-coverage.js`.

## Files Affected
- [`scripts/run-coverage.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/run-coverage.js):
  - Add `--test-coverage-branches=95` threshold.
- **Test Files (`tests/*.test.js`):** Add targeted unit tests for uncovered branches (fallback defaults, error paths, edge-case guards, optional parameters):
  - [`tests/source_identity.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/source_identity.test.js) (`src/source_identity.js`: 70.00%, 15 uncovered)
  - [`tests/reservations.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/reservations.test.js) (`src/reservations.js`: 75.58%, 42 uncovered)
  - [`tests/progress.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/progress.test.js) (`src/progress.js`: 77.39%, 46 uncovered)
  - [`tests/quarantine.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/quarantine.test.js) (`src/quarantine.js`: 79.49%, 48 uncovered)
  - [`tests/audio_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/audio_timing.test.js) (`src/audio_timing.js`: 82.47%, 17 uncovered)
  - [`tests/precheck_cache.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/precheck_cache.test.js) (`src/precheck_cache.js`: 82.89%, 32 uncovered)
  - [`tests/pgs.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/pgs.test.js) (`src/pgs.js`: 85.71%, 15 uncovered)
  - [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js) (`src/validation.js`: 86.72%, 51 uncovered)
  - [`tests/subtitle_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/subtitle_timing.test.js) (`src/subtitle_timing.js`: 87.62%, 25 uncovered)
  - [`tests/discord_webhook.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/discord_webhook.test.js) (`src/discord_webhook.js`: 89.25%, 10 uncovered)

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add `--test-coverage-branches=95` to `scripts/run-coverage.js` and run `npm run test:coverage` to confirm gate fails at 82.59%.
2. **Green Phase:** Inspect uncovered `BRDA` lines per module and add unit tests across the 10 `tests/*.test.js` files until overall branch coverage reaches >=95% (targeting ~95%+ per module).
3. **Verify:** Run `make check` (`build`, `test:coverage` with 100% lines / 100% functions / 95%+ branches, `git diff --check`).

---

# V15 PQ HDR Fallback & FFmpeg 7 QSV Decode Fallback Plan

## Change Categorization
- **In-Place Behavioral Enhancements (Non-Breaking):**
  1. **PQ/BT.2020 HDR10 Routing Without MediaInfo `HDR_Format`** (`src/policy.js` `determineHdrRoute`): Mirror the existing HLG fallback so `smpte2084` + `bt2020` + `bt2020nc` with empty structured `infoText` routes to `'hdr10'` when MediaInfo `transfer_characteristics` (or `transfer_characteristics_Original`) confirms `PQ`/`smpte2084`, while rejecting conflicting `HDR_Format` or missing transfer tags.
  2. **FFmpeg 7+ QSV Decode Failure Detection** (`scripts/build.py` `decodeFailure`): Expand `decodeFailure` regex to match `video_get_buffer:`, `get_buffer() failed`, `Decoding error`, and `Error processing packet in decoder` so QSV hardware decode failures trigger Hybrid CPU-decode fallback.

## Files Affected
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js): Update `determineHdrRoute` PQ fallback gate.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): Update `decodeFailure` regex in the monolithic engine template.
- [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js) & [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js): Add TDD tests for PQ HDR10 fallback and FFmpeg 7 QSV decode fallback matching.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): Rebuild deterministically via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing unit tests in `tests/policy.test.js` and `tests/flow.test.js`; run `node --test tests/policy.test.js tests/flow.test.js`.
2. **Green Phase:** Update `src/policy.js` and `scripts/build.py`.
3. **Verify:** Run `make check` (`python3 scripts/build.py`, `npm run test:coverage`, `git diff --check`).

---

# V16.24 DV 8.1/7 Missing Static HDR Base Metadata & Non-Monotonic DTS Monotonic `setts` Fallback Plan

## Root Cause Diagnosis (From Logs)
1. **`lggch7S-log.txt` (`Cars 2 (2011) [DSNP][WEBDL-2160p][DV HDR10][EAC3 Atmos 5.1]-HONE.mkv`) — Flow Bug / Gap:**
   - Verified Dolby Vision Profile 8.1 (`dv_profile=8`, `dv_bl_signal_compatibility_id=1`, `BL+RPU`) with explicit HDR10 base-layer color (`bt2020`, `smpte2084`, `bt2020nc`, `tv`), but no HEVC base-layer `Mastering display metadata` or `Content light level metadata` SEI.
   - `scripts/build.py` preflight (`mergeHdrMetadata(mainVideo, preflightHdrFrames, {allowMissingLight: true})`) hard-fails with `[HDR guard] HDR10 mastering or light metadata is missing; original retained.`, even though plain `hdr10` already allows missing static metadata (`allowMissingAll: true`) and `dovi5_hdr10` already synthesizes HDR10 static metadata from Dolby RPU Level 6 + Level 9 via `extractDolbyLevel6(..., includeLevel9=true)` + `buildDovi5HdrTarget`.
2. **`R1EbTYq-log.txt` (`Yellow Mirror (2026) [DSNP][WEBDL-1080p][EAC3 5.1]-STRiKES.mkv`) — Flow Bug:**
   - Source H.264 stream has a 1-frame PTS inversion near EOF (`1513595 ms -> 1513554 ms`, `-41 ms`).
   - Because `-fps_mode:v passthrough -enc_time_base:v 1:1000` passes decoded frame PTS verbatim, `av1_qsv` fails with `Non-monotonic DTS`, triggers fallback to `libsvtav1` CRF 28 (29 min CPU encode), and `libsvtav1` fails at the exact same muxer check (`FFmpeg exit 234: [vost#0:0/libsvtav1] Non-monotonic DTS; previous: 1513595, current: 1513554; Error submitting a packet to the muxer: Invalid argument`).
   - Verified locally with FFmpeg: chaining `setts=pts=if(eq(PTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(PTS\,PREV_OUTPTS+1)\,PTS)):dts=if(eq(DTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(DTS\,PREV_OUTDTS+1)\,DTS))` onto `-bsf:v` leaves strictly increasing packets untouched, clamps only the inverted packet by `+1 ms` (`<= 50 ms` validation tolerance), preserves exact frame count, and passes Matroska muxing with exit `0`.

## Change Categorization
- **Bug Fix / Behavioral Change (In-Place Candidate):**
  - Changes DV 8.1/7 (`dovi81_hdr10`, `dovi7_hdr10`, `dovi81_hdr10plus_hdr10`, `dovi7_hdr10plus_hdr10`) behavior when base-layer `Mastering display metadata` is absent: instead of hard-failing at `[HDR guard]`, extract RPU Level 6 + Level 9 and synthesize HDR10 mastering display + CLL (or omit mastering cleanly on CMv2.9 without Level 9, matching `dovi5_hdr10`).
  - Changes `Non-monotonic DTS` encode fallback behavior: append monotonic `setts` video bitstream filter (`monotonicVideoTs`) on `Non-monotonic DTS` fallback (`libsvtav1` fallback after QSV `Non-monotonic DTS`, and retry if primary `libsvtav1` hits `Non-monotonic DTS`), while keeping strict post-encode `compareVideoTimestamps` / `validateOutput` checks intact.

## Files Affected
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Add/generalize helper `buildDoviRpuHdrTarget(level6, level9, baseVideo)` (or reuse `buildDovi5HdrTarget` preserving verified base color fields) for DV 8.1/7 routes with missing base-layer mastering display metadata.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - **Issue 1 (DV 8.1/7 missing base mastering):**
    - In Dolby preflight (`lines 757-778`), call `mergeHdrMetadata(mainVideo, preflightHdrFrames, {allowMissingAll: true})`. When base-layer `Mastering display metadata` is present, keep existing `resolveHdrLight` path unchanged. When absent, extract uniform RPU Level 6 + Level 9 (`includeLevel9 = true`, caching `level9` in `hdrPreflightToSave`), synthesize `preflightHdrSource`, `preflightHdrMasterOverride`, and `preflightHdrLightOverride` via `buildDovi5HdrTarget` (fail-closed if RPU Level 6 is missing/non-uniform or Level 9 index is unsupported).
    - In post-scan (`lines 999-1045`), propagate `preflightHdrMasterOverride` alongside `preflightHdrLightOverride` when reusing preflight, mirror missing-base handling in the non-preflight fallback branch, and relax source-frame `requireMastering` in `checkHdrFrameStatic` only when mastering was synthesized from RPU (`canUseDolbyLevel6 && Boolean(hdrMasterOverride)`), while candidate output validation remains strict.
  - **Issue 2 (Non-monotonic DTS monotonic `setts`):**
    - Add `monotonicVideoTs = false` parameter to `runFfmpeg`. When `monotonicVideoTs && !doCopyVideo`, append `setts=pts=if(eq(PTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(PTS\,PREV_OUTPTS+1)\,PTS)):dts=if(eq(DTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(DTS\,PREV_OUTDTS+1)\,DTS))` to `-bsf:v` (comma-chained after `av1_metadata` if present).
    - Pass `monotonicVideoTs = true` when falling back from `av1_qsv` `Non-monotonic DTS` to `libsvtav1` CRF 28, and retry once with `monotonicVideoTs = true` if a primary `libsvtav1` encode hits `Non-monotonic DTS`.
- [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js):
  - Add TDD unit, flow-contract, and real-FFmpeg integration tests for both fixes.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate deterministically via `python3 scripts/build.py`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing unit/flow/integration tests for (a) DV 8.1 missing base-layer mastering display metadata synthesized via RPU Level 6 + Level 9 (with and without Level 9), and (b) `Non-monotonic DTS` monotonic `setts` bitstream filter on `libsvtav1` fallback (plus real FFmpeg test with 1-frame backwards PTS); confirm tests fail.
2. **Green Phase:** Implement changes in `src/policy.js` and `scripts/build.py`, rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verify:** Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage` at 100% lines / 100% functions / >=95% branches, `git diff --check`).

---

# V16.25 Production Fixes: `setts` DTS-Only Filter & `verifySampledPrefixTimestampsWithBestEffort` Lookahead

## Root Cause Diagnosis (From Production `JobReports` & `database.db`)
All 3 files currently in `Transcode error` in production failed **after** commit `07c0291` (`2026-12-16T04:58:00Z`), whereas earlier failures (`Cars 2`, `Doctor Who S14E03`, `Irregular at Magic High School S01E04`) were already resolved and succeeded on re-run, and `The Walking Dead` / `Prince of Tennis` / `Ace of Diamond` are genuine `[Source media corruption]` detections.

1. **`l9AoMn4` (`Yellow Mirror (2026) [DSNP][WEBDL-1080p][EAC3 5.1]-STRiKES.mkv`) — Regression from `07c0291`:**
   - Source has ~51 consecutive frames with duplicate `pts=1513.554000, dts=1513.554000` at packets `36298..36301`.
   - `av1_qsv` hit `Non-monotonic DTS` and fell back to `libsvtav1` CRF 28 with `monotonicVideoTs = true`.
   - The `07c0291` `setts` filter clamped **both** `PTS` and `DTS` (`pts=max(PTS,PREV_OUTPTS+1):dts=max(DTS,PREV_OUTDTS+1)`). Clamping `PTS` turned the 51 duplicate-PTS frames into a `+1 ms`/frame ramp (`+0.051s` at frame `36300`), exceeding `compareVideoTimestamps` `0.050s` tolerance and rejecting the candidate (`Video presentation timestamp differs at frame 36300 by 0.051s`), while also risking B-frame PTS corruption in DTS-ordered bitstream filters.
   - Verified in production container on `Yellow Mirror` (`1510s–1520s`): DTS-only `setts` (`setts=dts=if(eq(DTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(DTS\,PREV_OUTDTS+1)\,DTS))`) passes muxing with exit `0` on **both** `libsvtav1` and `av1_qsv` without shifting `PTS`.
2. **`n8jp5Wm` (`Fast X (2023) ...-BHDStudio.mp4`) & `ubCYcTA` (`Luca (2021) ...-BHDStudio.mp4`) — Pre-existing Bug in `verifySampledPrefixTimestampsWithBestEffort`:**
   - Both MP4 sources have out-of-order `ctts` PTS in the first few frames (e.g. `Fast X` frame 3 `0.062542s`, frame 5 `0.104250s`), triggering `verifySampledPrefixTimestampsWithBestEffort` (`mismatchIdx = 4 < 120`).
   - `verifySampledPrefixTimestampsWithBestEffort` runs `ffprobe -read_intervals %+#32 -show_frames` (`prefixCount = 32`) and overwrites `patchedTimestamps[0..31]`.
   - Because `ffprobe -read_intervals %+#32` stops reading packets at index 32 and flushes the HEVC B-frame reorder buffer, trailing B-frames at indices `30`–`31` are dropped and `bestEffort[31]` jumps ahead to `1.376375s` (`+0.083s` on `Fast X`) or `1.418083s` (`+0.125s` on `Luca`).
   - Verified in production container: reading `%+#48` (`prefixCount + 16` lookahead) yields exact `best_effort_timestamp_time = 1.292958s` at index `31` on both `Fast X` and `Luca`.

## Change Categorization
- **Bug Fixes (1 Regression + 1 Pre-existing Bug; In-Place Behavioral Fix):**
  - No flow topology, output handles, or env var changes. Restores intended validation and `Non-monotonic DTS` fallback behavior.

## Files Affected
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Update `verifySampledPrefixTimestampsWithBestEffort` to request `readCount = Math.min(sourceFrameScan.timestamps.length, prefixCount + 16)` via `-read_intervals %+#${readCount}`, require `bestEffort.length >= prefixCount`, and only patch indices `0 .. prefixCount - 1` into `patchedTimestamps` so `-read_intervals` tail B-frame truncation never corrupts the patched prefix.
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - Change `monotonicVideoTs` `setts` filter to DTS-only (`setts=dts=if(eq(DTS\,NOPTS)\,NOPTS\,if(gt(N\,0)\,max(DTS\,PREV_OUTDTS+1)\,DTS))`) so `PTS` is never shifted or reordered.
  - Stale quarantined candidates (e.g. `Yellow Mirror`) are retired automatically: the `encode` stage signature hash changes with `runFfmpeg`, so no extra retire logic is required; `Fast X`/`Luca` candidates are likewise re-encoded or revalidated per signature.
- [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js):
  - Add TDD tests for `verifySampledPrefixTimestampsWithBestEffort` `+16` lookahead & `prefixCount`-bounded patching, DTS-only `setts` filter string & FFmpeg integration with duplicate-PTS frames, and preflight retirement of `svt_av1_encode` `frame >= 120` candidates.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Rebuild deterministically via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing unit/flow/integration tests in `tests/policy.test.js`, `tests/flow.test.js`, and `tests/integration.test.js`; confirm they fail.
2. **Green Phase:** Update `src/policy.js` and `scripts/build.py`, rebuild `flow.json` via `python3 scripts/build.py`.
3. **Verify:** Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).

---

# V16.26 Production Fixes: `-avoid_negative_ts make_non_negative` & Incomplete Static HDR Diagnostic

## Root Cause Diagnosis (From Production `JobReports`, `database.db`, and Live Container Repro)
Production (`ArcAV1_SinglePass_UnattendedV15`, last deployed `2026-12-16T04:58:18Z` = commit `07c0291`) has **6 files** currently in `Transcode error` plus 3 deleted `The Prince of Tennis` files:
- **Already diagnosed in uncommitted V16.25 (not yet deployed):** `Yellow Mirror (2026)` (`l9AoMn4`, `07c0291` `setts` PTS+DTS regression), `Luca (2021)` (`ubCYcTA`), `Fast X (2023)` (`n8jp5Wm`, `verifySampledPrefixTimestampsWithBestEffort` tail truncation).
- **Genuine source corruption (correctly blocklisted & deleted by Sonarr Anime):** `The Prince of Tennis` `S05E16` (`TqLC4uh`), `S01E07` (`HN3dsnb`), `S05E11` (`VRYyWdZ`) — H.264 `Invalid NAL unit size` / `non-existing PPS 1 referenced`.
- **NEW Flow Bug — `D9wGloJ` (`Grey's Anatomy - S03E13 - Great Expectations WEBDL-1080p Proper.mkv`, `2026-12-19T01:15Z`):**
  - Source has video `start_time=0.000s`, EAC3 audio `start_time=0.200s` (first packet `0.195s` with `skip_samples=256`), and first subtitle at `6.382s`.
  - With `av1_qsv -look_ahead_depth 40`, audio packets enter the Matroska muxer before `video[0]`. Unconditional `-avoid_negative_ts make_zero` computes offset `-200 ms` from audio, shifting audio to `-0.005s` and video `0..4` to `-0.201..-0.033s`. Matroska logs `Packets poorly interleaved, failed to avoid negative timestamp -200 in stream 0.` and corrupts the first 5 frames (`0.000, 0.042, 0.084, 0.126, 0.168, 0.009...` → `0.075s` PTS error at frame 3).
  - Verified in production container: `-avoid_negative_ts make_non_negative` preserves `V=0.000,0.042,0.083...` and `A=0.195...` with zero warnings, while still shifting genuinely negative inputs non-negative.
- **NEW Diagnostic Clarity Issue — `kbyMEZE` (`Game of Thrones - S03E09`, `2026-12-19T20:44Z`) & `pfQVIBp` (`Game of Thrones - S02E03`, `2026-12-20T01:49Z`):**
  - Both AV1 HDR10 sources carry luminance-only mastering display metadata (`min_luminance=2568559/1284279439`, `max_luminance=1000/1`) missing all 8 CIE chromaticities and MaxCLL/MaxFALL in both FFprobe and MediaInfo. Holding them is correct (never invent chromaticities), but `collectHdrFrameStatic` set `info.conflict=true` without distinguishing incomplete metadata, producing the misleading message `Conflicting or changing static HDR metadata in decoded frames`.

## Change Categorization
- **Bug Fix (`make_non_negative`, pre-existing bug) & Diagnostic Improvement (`incomplete` static HDR message; in-place, preserves hold strictness):**
  - No flow topology, output handle, or env var changes.

## Files Affected
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py): Patch `"-avoid_negative_ts", "make_zero",` to `"-avoid_negative_ts", "make_non_negative",` inside `arc_av1_monolithic`.
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js): Set `info.incomplete=true` alongside `info.conflict=true` when mastering display or CLL side data is missing required numeric fields in `collectHdrFrameStatic`, and throw `'Static HDR metadata is incomplete in decoded frames'` in `failOnKnownFrameMismatch` and `normalizeIntroMasteringSplice`.
- [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js): Add TDD regression tests.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json): Rebuild deterministically via `make check`.

---

# V16.27 Execution Plan: Route SVT-AV1 Encodes to CPU Worker Slot (`GPU: 2` + `CPU: 1`)

## Goal
Allow a single Tdarr node configured as `Transcode: CPU: 1, GPU: 2` (with *"Allow GPU workers to do CPU tasks"* = **OFF**) to run at most **2 concurrent Arc QSV jobs** on GPU worker slots and at most **1 concurrent `libsvtav1` CPU encode** on the CPU worker slot, freeing the GPU slot immediately when a file needs SVT-AV1 instead of blocking a GPU slot or letting 3 SVT-AV1 encodes peg the CPU simultaneously.

## Change Categorization
- **Feature Addition (In-Place, User-Confirmed):**
  - Always-on whenever `args.workerType` is `'transcodecpu'` or `'transcodegpu'`. When `args.workerType` is absent (unit tests / older Tdarr), existing inline SVT-AV1 behavior is unchanged.
  - Exposes `TDARR_SVT_LP` (integer `1–16`, default `6` tuned for the 16-logical-CPU Unraid host running `CPU: 1, GPU: 2`). Replaces hardcoded `lp=4` in both HDR and SDR `libsvtav1` calls and includes `svtLp` in `currentEncodeSignature`.
  - Changes flow graph topology by adding one `Community/tagsRequeue` v1.0.0 node (`requeue_cpu`, `basicQueueTags: "requireCPU"`) wired to `arc_av1_monolithic` handle `5`. (Removed `requeue_gpu` / handle `6` bounce so the idle CPU slot runs normal QSV directly instead of flooding Staging Queue with `requireGPU` entries.)

## Queue / Concurrency Behavior (No Failure on Contention)
- When a 2nd SVT-AV1 file triggers requeue while the 1 CPU slot is busy:
  1. GPU worker persists source prechecks (`persistPrechecks(sourcePrecheckRef, true)`), removes its job scratch dir, releases its `cache_reservation`, closes `originalGuardFd` (via `finally`), and exits on `outputNumber: 5`.
  2. `requeue_cpu` (`tagsRequeue`, `basicQueueTags: "requireCPU"`) places the file in Tdarr's **Staging Queue** — it does **not** fail, sends **no** Discord failure alert, and triggers **no** Arr search.
  3. The GPU slot is immediately freed for the next QSV job.
  4. When the CPU slot finishes the 1st SVT-AV1 job, Tdarr pulls the 2nd `requireCPU` job from Staging Queue, re-opens and re-verifies the original file against `original_snapshot` (safe across Mover relocations), reuses saved source prechecks, reserves fresh cache space, runs `libsvtav1`, validates, and replaces.
- **Staged File Limit note:** Staged `requireCPU` files count toward Tdarr Server's Staged File Limit (default often `100`); increase in Tdarr Server settings if large bursts of SVT-AV1 files are expected.

## Architecture & Flow Graph
```text
input_load_file -> timer_flow_start -> arc_av1_monolithic
  handle 1 -> original_recheck -> replace_original -> cleanup_success -> notify_arr -> discord_success
  handle 2 -> cleanup_failure -> notify_arr_iso -> notify_failure -> (fail_flow | handled_end)
  handle 3 -> notify_arr_iso -> notify_failure -> (fail_flow | handled_end)
  handle 4 -> already_completed -> handled_end
  handle 5 -> requeue_cpu (tagsRequeue: requireCPU) -> arc_av1_monolithic
```
*(No `requeue_gpu` / handle `6`: Tdarr has no toggle to stop an idle CPU slot from pulling fresh untagged files from the main queue, so bouncing non-SVT files to `requireGPU` would flood Staging Queue up to the Staged File Limit. Letting the CPU slot run normal QSV keeps all 3 slots busy with zero `requireGPU` churn; only real SVT-AV1 jobs enter Staging Queue, and at most 1 SVT-AV1 runs at a time.)*

## Worker-Routing State (`args.variables.user`)
- `svt_require_cpu`: `{ active: true, reason: 'proactive_green_y_clamp' | 'non_monotonic_dts' | 'reactive_green_y_clamp', sourcePath: originalPath }`
  - Bound to `sourcePath` so a stale variable from another file is ignored and cleared.
  - Cleared automatically on success/failure or when `sourcePath !== originalPath`.
  - Never requeues twice: if already running on `args.workerType === 'transcodecpu'`, executes `libsvtav1` directly.

## All SVT-AV1 Entry Points Covered
1. **CPU slot picking up a normal job** (`workerType === 'transcodecpu'` and no matching `svt_require_cpu`):
   - Runs normal `av1_qsv` directly (no Staging Queue bounce). If a `requireCPU` SVT-AV1 job is already queued in Staging, the CPU slot pulls it next once free.
2. **Proactive green-y clamp avoidance** (`scripts/build.py:1145`, `qsvHdrClampRetryEligible`):
   - On `transcodegpu`, right after `await precheckRetainedSourceAudio();` and before `reserveCapacity`, call `handoffToCpuWorker('proactive_green_y_clamp')` → `outputNumber: 5`.
   - On `transcodecpu` with `svt_require_cpu`, skip QSV and run `libsvtav1` CRF 28 directly (reusing cached source prechecks).
3. **Reactive QSV `Non-monotonic DTS` fallback** (`scripts/build.py:1292`):
   - On `transcodegpu`, instead of spawning `libsvtav1` inline, call `handoffToCpuWorker('non_monotonic_dts')` → `outputNumber: 5`.
   - On `transcodecpu` with `reason === 'non_monotonic_dts'`, skip QSV and go straight to `libsvtav1` CRF 28 with `monotonicVideoTs = true`.
4. **Reactive QSV green-y clamp validation retry** (`scripts/build_validation.py:47`, `validateQsvWithSvtHdrClampFallback`):
   - On `transcodegpu`, throw sentinel error `{ code: 'SVT_REQUIRE_CPU_REQUEUE', svtReason: 'reactive_green_y_clamp' }` from `encodeSvtFallback`; `arc_av1_monolithic` catches it and returns `await handoffToCpuWorker('reactive_green_y_clamp')` (`outputNumber: 5`).
   - On `transcodecpu` with `reason === 'reactive_green_y_clamp'`, skip QSV and run `libsvtav1` CRF 28 directly.
5. **Quarantined `svt_av1_encode` revalidation** (`scripts/build.py:1324`):
   - Runs validation only (no `libsvtav1` encode); stays on GPU worker slot (no unnecessary requeue).

## Exact Handoff Cleanup (`handoffToCpuWorker`)
Must run cleanly inside `arc_av1_monolithic` before returning `outputNumber: 5`:
1. Persist source prechecks (`sourcePrecheckRef || await resolveSourcePrecheckRef({ allowCreate: true })` → `persistPrechecks(ref, true)`) so the CPU worker skips re-scanning source video/audio/HDR. Note `resolveSourcePrecheckRef({ allowCreate: true })` checks `qDir` is outside `quarantineLibraryRoots` before creating it.
2. Delete `safety_temp_output` and remove `safety_temp_dir` (same safety guard as `cleanup_failure`: only when basename matches `/^tdarr-av1-[a-zA-Z0-9_-]+$/`, which also cleans `clampedMetaPath` and normalized ASS files).
3. Call `await releaseCapacity(args.variables.user.cache_reservation)` and delete `cache_reservation`, `safety_temp_dir`, `safety_temp_output`.
4. Delete `args.variables.user.failure_reason` and `args.variables.user.validation_report` so no stale failure state leaks.
5. Set `args.variables.user.svt_require_cpu = { active: true, reason, sourcePath: originalPath }`.
6. Log clear handoff message (`[Worker routing] Requeuing SVT-AV1 (${reason}) to CPU worker slot.`) and return `{ outputFileObj: args.inputFileObj, outputNumber: 5, variables: args.variables }`.
7. `finally` block closes `originalGuardFd` automatically.
8. Loop guard: if `svtRequireCpuState?.active && currentWorkerType === 'transcodegpu'`, log a warning pointing to *"Allow GPU workers to do CPU tasks"* = OFF and run SVT-AV1 inline instead of looping.

## Files Affected
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - Hoist `let sourcePrecheckRef = null;` outside the precheck `try` block (`line 675`) and add `{ allowCreate = false }` option to `resolveSourcePrecheckRef`.
  - Add `getSvtLpCount()` (default `6`, integer `1–16`) and wire `lp=${svtLp}` into HDR `buildSvtAv1HdrParams`, SDR `svtAv1Params`, and `currentEncodeSignature` (`svtLp` + `svtHdrParams`).
  - Add `shouldRequeueSvtToCpu()` helper (always-on when `args.workerType === 'transcodegpu'` and `!svtRequireCpuState?.active`; logs warning and runs inline if `svtRequireCpuState?.active` lands back on GPU).
  - Add CPU→GPU early bounce (`outputNumber: 6`) before heavy work when `workerType === 'transcodecpu'` and no matching `svt_require_cpu`.
  - Add `handoffToCpuWorker(reason)` helper and wire proactive (#2), reactive DTS (#3), and caught `SVT_REQUIRE_CPU_REQUEUE` (#4) handoffs.
  - Skip QSV attempt and jump directly to `libsvtav1` (setting `monotonicVideoTs = true` when `reason === 'non_monotonic_dts'`) when `svtRequireCpuState?.active` is true on `transcodecpu`.
  - Append `requeue_cpu` and `requeue_gpu` (`sourceRepo: 'Community'`, `pluginName: 'tagsRequeue'`, `version: '1.0.0'`, `inputsDB: { useBasicQueueTags: 'true', basicQueueTags: 'requireCPU' | 'requireGPU', customQueueTags: '' }`) and edges for handles `5` and `6`.
  - Clear `args.variables.user.svt_require_cpu` on terminal outcomes (or stale `sourcePath` mismatch).
- [`scripts/build_validation.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_validation.py):
  - In `encodeSvtFallback`, throw `SVT_REQUIRE_CPU_REQUEUE` sentinel error when `shouldRequeueSvtToCpu()` is true instead of encoding `libsvtav1` on a GPU slot.
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - **No changes required** (keeps `src/policy.js` pure and stage signature hashes isolated).
- [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js):
  - Verify `requeue_cpu` / `requeue_gpu` nodes, `basicQueueTags`, and handle `5`/`6` edges exist in `flow.json`.
  - Verify all 3 SVT-AV1 paths hand off on `transcodegpu` and never requeue twice on `transcodecpu`.
  - Verify `handoffToCpuWorker` persists prechecks, removes temp dir, releases `cache_reservation`, and clears `failure_reason`.
  - Verify CPU→GPU bounce on handle `6` when `!svt_require_cpu`.
  - Verify missing `args.workerType` (legacy/unit test) or disabled flag falls back to inline SVT-AV1.
- [`tests/integration.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/integration.test.js):
  - Behavioral tests executing the built engine with mocked `args.workerType`:
    - GPU slot + proactive green-y clamp → `outputNumber: 5`, `svt_require_cpu.reason === 'proactive_green_y_clamp'`, reservation released, precheck saved.
    - CPU slot + normal QSV file → `outputNumber: 6`.
    - CPU slot + `svt_require_cpu` (`non_monotonic_dts`) → skips QSV, runs `libsvtav1` with monotonic `setts`, succeeds cleanly.
    - GPU slot + reactive `Non-monotonic DTS` → `outputNumber: 5`, `reason === 'non_monotonic_dts'`.
    - GPU slot + reactive green-y clamp validation retry → `outputNumber: 5`, `reason === 'reactive_green_y_clamp'`.
- [`README.md`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/README.md):
  - Document `Transcode: CPU: 1, GPU: 2` node config, *"Allow GPU workers to do CPU tasks"* = OFF, Staged File Limit note, and `TDARR_SVT_LP` (default `6`, range `1–16`).
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate deterministically via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing flow-contract and mocked-worker integration tests in `tests/flow.test.js` and `tests/integration.test.js`; confirm they fail.
2. **Green Phase:** Implement `handoffToCpuWorker`, CPU→GPU bounce, proactive/reactive requeue triggers, and `tagsRequeue` graph nodes/edges in `scripts/build.py` and `scripts/build_validation.py`. Rebuild `flow.json`.
3. **Verify:** Run `python3 scripts/stage_signatures.py --check-isolation` and `make check` (`build`, `test:coverage`, `git diff --check`).
4. **Live Smoke Check (User/Node):** On the single Tdarr node, set `Transcode: CPU: 1, GPU: 2`, turn *"Allow GPU workers to do CPU tasks"* = **OFF**, import rebuilt `flow.json`, and verify 1 SVT-AV1 file + 2 QSV files run concurrently with a 2nd SVT-AV1 file waiting cleanly in Staging Queue (and verify whether `tagsRequeue` resumes directly at `arc_av1_monolithic` or restarts from `inputFile`).

---

# V16 Timestamp-Isolated Decode vs Sampled Packet-Count Mismatch Fix Plan

## Change Categorization
- **In-Place Bug Fix (Non-Breaking):** Fixes false-positive `[Validation inconclusive] Candidate video verification could not complete: source mapping 0:0: Timestamp-isolated decode frame count differs: expected 51903, decoded 51900` observed in production on `Only Murders in the Building (2021) - S06E06 - London Bridges [WEBDL-720p][EAC3 5.1]-KOGi.mkv`.
  - Root cause: In default `sampled` frame scan mode (`TDARR_FRAME_SCAN_MODE=sampled`), `inspectVideoFrames` sets `outputFrameScan.frames = packetScan.frames` (video packet count, `51903`), not decoded frame count (`51900`). When `verifyTimestampIsolatedVideo` runs on a candidate whose source has undecodable/non-output packets (e.g. 3 leading/extra packets in `Only Murders S06E06`), `ffmpeg` decodes `51900` frames and fails the strict `frames !== expectedFrames` check against the `51903` packet count.
  - Note on second production error (`Dune Part Three (2026) [WEBDL-1080p][AAC 2.0]-KOGi.mkv`): Confirmed not a flow bug; the source is a 24-minute looped-still-frame fake release (byte-identical packet sizes every 300s) that legitimately compresses to 16.60 MB (1.2%) and is rightly blocked by `[Size Guard] Output file undersized`.

## Files Affected
- [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js):
  - In `verifyTimestampIsolatedVideo`, attach `code = 'frame_count_mismatch'`, `expectedFrames`, and `decodedFrames` to the thrown `Error` when `frames !== expectedFrames` (preserving the exact existing error message and string return value).
- [`scripts/build.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build.py):
  - Pass `verifiedFramesIsPacketCount: outputFrameScan?.scanMode === 'sampled'` in `durationHints` to `verifyVideoTimeline`.
  - In `verifyVideoTimeline`'s `runVideo` (`mode === 'timestamp-isolated'`), when `verifyTimestampIsolatedVideo` throws `err.code === 'frame_count_mismatch'` and `durationHints?.verifiedFramesIsPacketCount === true`, verify the source video's timestamp-isolated decoded frame count (`verifyTimestampIsolatedVideo` on `file` at `sourceIndex` with `expectedFrames: err.decodedFrames`). If source decodes cleanly to the exact same frame count, accept; otherwise rethrow a clear `Timestamp-isolated decode frame count differs: expected <sourceDecoded>, decoded <candidateDecoded>` error.
- [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js) & [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js):
  - Add unit tests for `frame_count_mismatch` error metadata on `verifyTimestampIsolatedVideo` and for `verifiedFramesIsPacketCount` source-decode fallback in `verifyVideoTimeline`.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing tests in `tests/validation.test.js` and `tests/flow.test.js`.
2. **Green Phase:** Update `src/validation.js` and `scripts/build.py`; rebuild `flow.json`.
3. **Verify:** Run `make check` (`python3 scripts/build.py`, `npm run test:coverage`, `git diff --check`) and `python3 scripts/stage_signatures.py --check-isolation`.

---

# V16.24 Looped Still-Frame Fake Detection & Arr Replacement Plan

## Change Categorization
- **In-Place Feature Addition (Non-Breaking):** Automatically detects looped still-frame fake releases (such as `Dune Part Three (2026) [WEBDL-1080p][AAC 2.0]-KOGi.mkv`) when `[Size Guard] Output file undersized` triggers, and routes them through the existing Arr blocklist + delete + search pipeline (`arr_action.js`) and Discord failure notifier (`failure_notify.js`).

## Files Affected
- [`src/validation.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/validation.js):
  - Add `detectLoopedStillFrameSource({ ffmpeg, sourcePath, sourceVideoIndex, durationSec, runProcess })`:
    - Requires `durationSec >= 120`.
    - Samples 8 timestamps across `10%–85%` of `durationSec` using `ffmpeg -v error -ss <t> -i <sourcePath> -map 0:<idx> -frames:v 1 -vf scale=64:36:flags=fast_bilinear,format=gray -f framemd5 -`.
    - Confirms `isLooped: true` only when `>= 6` samples succeed, `uniqueHashes <= 2`, and the dominant hash spans `>= 60s`.
- [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
  - Inside `if (isUndersized)` (before deleting `outputPath`), verify candidate duration matches `durationSec` (within `max(5s, 5%)`) so truncated encodes are never misclassified, then run `detectLoopedStillFrameSource`.
  - When `isLooped` is true, set `args.variables.user.failure_reason` with `[Looped Fake Source]` prefix so `arr_action.js` and `failure_notify.js` act on it.
- [`src/arr_action.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/arr_action.js):
  - Recognize `/\[looped fake source\]/i` as `loopedFakeSource` in `sourceCorruption`, enabling automatic Arr blocklist, file deletion (respecting `TDARR_ARR_DELETE_CORRUPT`), and replacement search.
- [`src/failure_notify.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/failure_notify.js):
  - Add `looped_fake_source` classification in `humanizeFailure` so Discord alerts clearly explain the looped-still-frame detection and Arr replacement action.
- [`tests/validation.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/validation.test.js), [`tests/arr_action.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/arr_action.test.js), [`tests/failure_notify.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/failure_notify.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js):
  - Add TDD unit and wiring tests for `detectLoopedStillFrameSource`, Arr blocklist+delete+search on `[Looped Fake Source]`, `failure_notify` classification, and `isUndersized` engine wiring.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing tests in `tests/validation.test.js`, `tests/arr_action.test.js`, `tests/failure_notify.test.js`, and `tests/flow.test.js`.
2. **Green Phase:** Implement `detectLoopedStillFrameSource` in `src/validation.js`, `arr_action.js` trigger, `failure_notify.js` classification, and `build_additions.py` wiring; rebuild `flow.json`.
3. **Verify:** Run `make check` (`python3 scripts/build.py`, `npm run test:coverage`, `git diff --check`) and `python3 scripts/stage_signatures.py --check-isolation`.


---

# V16.25 Production Error Fixes Plan (Slime ASS Regex Overflow, Dexter Reserved Color, Dune `probeFile`)

## Change Categorization
- **In-Place Bug Fixes (Non-Breaking):** Fix three confirmed flow bugs from Unraid Tdarr production (`table3` errors on 2026-12-23). The fourth error (`Only Murders in the Building S06E06`, `S5QEC2C`) is a genuine candidate validation failure where the quarantined `seek_heal_remux` candidate decoded 51900 frames vs source 51903 frames, so no validation bypass is needed.

## Files Affected
- [`src/subtitle_timing.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/subtitle_timing.js):
  - Replace the nested-quantifier regex in `parseSubtitlePacketLine` (`/(?:^|\|)data=((?:\\n[0-9a-f]{8}:\s+(?:[0-9a-f]{2,4}\s+)+.*?)+\\n)(?=\||$)/i`) with a linear-time `indexOf` scan for `data=\n` / `|data=\n` and its terminating `\n|` or trailing `\n`, eliminating `RangeError: Maximum call stack size exceeded` on multi-megabyte ASS packet lines (`Slime S01E23`, 5.58 MB line).
- [`src/policy.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/src/policy.js):
  - Update `isUnknownColorValue` to treat `reserved` (AV1 OBU code `0`) as unknown alongside `unknown`, `unspecified`, `n/a`, and `none` so untagged SDR sources encoded with QSV AV1 (`color_transfer=reserved`, `color_primaries=reserved`) pass `validateUntaggedOutput` (`Dexter - Resurrection S02E10`).
- [`scripts/build_additions.py`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/scripts/build_additions.py):
  - Replace `probeFile(ffprobeBin, outputPath)` in `[Looped Fake Check]` with `JSON.parse(execFileSync(ffprobeBin, ["-v", "error", "-show_streams", "-show_format", "-of", "json", outputPath], { encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 }))` (`Dune Part Three (2026)`).
- [`tests/subtitle_timing.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/subtitle_timing.test.js), [`tests/policy.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/policy.test.js), [`tests/flow.test.js`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/tests/flow.test.js):
  - Add TDD tests for multi-megabyte `parseSubtitlePacketLine` hex dumps, `reserved` color values on untagged output, and `[Looped Fake Check]` probe wiring without `probeFile`.
- [`flow.json`](file:///Users/mfattoru/Documents/ChatGPT/Homelab/Ultimate-Tdarr-AV1-Flow/flow.json):
  - Regenerate via `make check`.

## Step-by-Step Execution Path (TDD)
1. **Red Phase:** Add failing tests in `tests/subtitle_timing.test.js`, `tests/policy.test.js`, and `tests/flow.test.js`.
2. **Green Phase:** Apply fixes in `src/subtitle_timing.js`, `src/policy.js`, and `scripts/build_additions.py`; rebuild `flow.json`.
3. **Verify:** Run `make check` (`python3 scripts/build.py`, `npm run test:coverage`, `git diff --check`) and `python3 scripts/stage_signatures.py --check-isolation`.
