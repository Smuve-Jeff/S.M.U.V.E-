# Studio Module — Quality Sweep & Google Play Blueprint Audit

**Date:** October 3, 2026
**Scope:** Entire Studio module — 22 production views, project/workspace save pipeline,
transport & engine, mixer metering, shared controls, and the export path.
**Method:** Code audit against top Google Play mobile DAW listings, defect
reproduction in unit specs and Playwright on the managed preview, then repair +
regression coverage.

---

## 1. Blueprint: what the mobile-music leaders get right

Reviewed public listings, feature descriptions, and common review complaints for
Google Play's leading mobile DAWs:

| App | Strengths worth copying | Recurring user complaints |
| --- | --- | --- |
| FL Studio Mobile | Deep piano roll, automation, mixer, audio clips, stable project files | Mobile licensing friction |
| n-Track Studio | Unlimited tracks, offline render, effects suite | Subscription prompts, unresponsive menus after heavy projects |
| BandLab | One-tap AI tools, cloud projects, takes/comping | Lost save progress, sync confusion |

**Design rules adopted from the blueprint:**

1. **Save integrity is non-negotiable.** Pro apps never report success before a
   durable write. (BandLab's "lost progress" reviews are the cautionary tale.)
2. **Honest metering.** Never fabricate a reading you cannot actually compute.
3. **Offline export must be deterministic** — no real-time bounce that depends on
   the device keeping up.
4. **Transport/loop semantics must be obvious** — what is looped is what plays,
   and the UI reflects the engine, not a decorative toggle.
5. **AI is a first-class tool, not a wall** — one-tap actions, never blocking the
   core editing loop.

---

## 2. Coverage inventory

- **Views (22):** arrangement, session, piano-roll, drum-machine, channel-rack,
  mixer, effects-rack, vocal-suite, dj, performance, mastering, ai-produce,
  sound-browser, sound-pad, synthesizer, chord-editor, sampler, score,
  sample-library, plugins, audio-recorder, performer.
- **Pipeline:** `ProjectWorkspaceService` (save/load/autosave/recovery/import/
  export), `LocalStorageService`, bundle serialization + validation.
- **Audio:** `AudioEngineService` transport/loop/scheduler,
  `ExportService` offline render + WAV/MIDI export, `MusicManagerService` state.
- **Shared controls:** `TransportBarComponent`, `MixerComponent`,
  `KnobComponent`, `StudioComponent` shell.

---

## 3. Verified defects repaired

### 3.1 Project & workspace integrity (highest impact)

| Defect | Repair |
| --- | --- |
| `LocalStorageService.saveItem` resolved on `request.onsuccess` **before** the transaction committed — a crash between the two lost the write while the UI said "saved". | Resolves on `transaction.oncomplete`; rejects on error/abort. |
| `ProjectWorkspaceService.manualSave` swallowed failures and still reported success. | Throws on failure, tracks `isSaving` / `persistenceError`, marks the project clean only after the durable write. |
| Bundle persistence silently dropped automation data, arrangement `structure`, take state, mixer master gain, and project notes on reload. | `buildSnapshot` / `restoreFromSnapshot` round-trip all of them (deep-cloned). |
| Corrupt/malformed `.smuve` bundles imported without validation. | `validateBundle` rejects bad metadata (id/name, BPM outside 20–300), duplicate/invalid tracks, invalid audio assets (>256 MiB), invalid structure/automation. |
| `markPersistenceClean` could mark a **newer** project clean after an older save resolved. | Guarded by project id + current signature; mid-save edits stay dirty. |
| Cloud-queue failures could abort the whole save. | Isolated via `tryQueueCloudSync`; local save still succeeds. |
| Save & Exit / import could discard a dirty session or fail silently. | Save & Exit refuses when save fails; import confirms replacing a dirty session, is capped at 64 MiB JSON, and clears history only on success. |
| Auto-save could race an in-flight save. | Auto-save skips while `isSaving`; recovery scans are validated before restoring. |

### 3.2 Transport, loop & engine

- A/B loop state was **decorative**: markers/UI never reached the engine.
  Now `playbackLoopEnabled` / `Start` / `End` + `setPlaybackLoop(start, end)`
  validate the region (end > start, inside song/loop length); `handleTick` loops
  only the selected region and the scheduler breaks when stopped.
- Queued visual `setTimeout` could move the playhead **after Stop**. A
  `transportGeneration` guard discards stale ticks.
- Tempo input could leave the 20–300 BPM range; now clamped.
- Export failures were invisible; WAV export errors now surface via snackbar.
- Global keydown handlers fired while dialogs were open, during IME
  composition, or after `preventDefault`; all now guarded.

### 3.3 Mixer metering

- Allocated a new `Uint8Array` per analyser read every frame → GC churn on
  32-track projects. Buffers are now reused per track.
- Analyser source nodes leaked when tracks were removed; lifecycle is tracked
  and disconnected.
- Drag interaction left stuck state on `pointercancel`/window blur; cleanup
  added.
- **Phase correlation was fabricated** (`0`/`WIDE` derived from a single mono
  analyser). The mixer now reports `UNAVAILABLE` until a true stereo source
  exists — honesty over decoration.

### 3.4 Knob control

- `percent` was a `computed()` over plain inputs, so the ring and limit color
  never updated. It is now a signal refreshed on every value update.
- Quantization ignored `min` (broke bipolar knobs); reset was unclamped;
  multi-pointer drags could fight; `ngOnDestroy` left drag listeners attached.
  All fixed.

### 3.5 Export path

- `exportProjectWav` was a **real-time `MediaRecorder` bounce** (tempo-dependent,
  dropped audio on slow devices). Replaced with an `OfflineAudioContext`
  render → 16-bit PCM WAV download, sized to the arrangement end (10-minute cap
  with a clear error), honoring solo/mute, per-track gain and pan, and audio
  clips. `realTimeBounce` removed.
- Missing audio buffers previously rendered silence; export now throws naming
  the track.
- `exportAndShare` used the requested extension even when the codec fell back to
  WAV; it now names the file from the actual blob type.
- **Stereo WAV encoder mismatch (last fix of the sweep):**
  `audioBufferToWav` interleaved channels and then passed one buffer labeled as
  N channels to `WavEncoder.encode`, which rejects `channels.length !==
  numChannels` — every stereo offline render failed with
  "WAV channel count does not match the provided buffer". Fixed by passing
  planar per-channel arrays (the encoder interleaves internally), with a stereo
  regression spec asserting channel count, sample rate, data-chunk size, and
  interleaved L/R samples.
- The WebCodecs (MP3/AAC/Opus) path had the same planar/interleaved confusion:
  it interleaved samples for `format: 'f32-planar'` and sliced contiguous
  blocks across channel boundaries. Now resamples and assembles true planar
  1024-frame blocks. (Compressed formats still fall back to WAV when WebCodecs
  is unavailable.)

### 3.6 Studio shell / performance

- Spectrum analyser ran an unconditional `requestAnimationFrame` loop even when
  the AI Mix panel was closed; now gated on panel visibility.
- Project status strip (`.studio-project-status`) added to the top bar so the
  save state / dirty flag is visible in every layout (the footer is hidden on
  some phone layouts).

---

## 4. Evidence

### Automated checks (all run after the final edit)

| Check | Result |
| --- | --- |
| `bun tsc -b --noEmit` | pass |
| Studio-pattern unit suites (studio + engine/music-manager/project/export + cloud specs) | **926 tests / 65 suites passed** |
| `npm run build` (repo AGENTS.md submission gate) | pass, 26.3 s; `studio-component` lazy chunk 797 kB raw / 129 kB transfer |
| `tests/e2e/studio-quality-sweep.spec.ts` (managed preview) | **29/29 passed** |
| `tests/e2e/studio_mobile_check.spec.ts --grep "desktop landscape"` | **22/22 passed** (baseline preserved) |

### E2E assertions worth naming

- 22 phone-canvas views: no horizontal overflow, canvas > 300×180, transport
  visible, zero page errors.
- Save failure simulated as `QA simulated disk full` → `saved:false, dirty:true`,
  alert visible, Retry succeeds, status strip shows "Saved locally".
- Bundle export/import round-trip restores automation, arrangement structure,
  and notes; malformed import is rejected without touching tracks.
- WAV download starts with `RIFF`/`WAVE`, silence for gain 0, audible peak > 0.01.
- Loop playback observes steps `[16,17,18,19,16,17]` — the selected region only.
- Mixer benchmark: 32 tracks, 1,000 meter updates per pass.

### Measured mixer timing (browser, 32 tracks × 1,000 updates)

Post-fix runs (ms): **192.7, 102.4, 86.7, 62.4, 96.0**; earlier baseline
samples: 180.7, 61.4, 102.8, 181, 182.5. The improvement is structural
(allocation reuse, leak-free analyser lifecycle, no runaway rAF), and the
numbers are noisy in a CI browser — **no specific speedup is claimed**.

---

## 5. Known limitations (documented honestly)

- ~~**Phase correlation**: reported `UNAVAILABLE` because the app has one mono
  analyser per track; a real correlation meter needs a stereo analysis tap.~~
  **Closed 2026-12-24 (§65).** The engine now keeps a stereo analysis tap: the
  master meter compares L/R samples, `getTrackCorrelation()` opens a stereo
  splitter for each track, and the mixer reads the live value instead of
  `UNAVAILABLE`.
- **Offline export cap**: 10 minutes per render; longer arrangements throw a
  guidance error instead of producing a truncated file.
- **WAV export supports 16-bit and 24-bit PCM** (`wav-16`/`wav-24`, plus
  32-bit float in the encoder); MP3/AAC/Opus depend on WebCodecs support and
  fall back to WAV when unavailable.
- **Persistence is local-first** (IndexedDB/localStorage) with optional cloud
  sync through `HttpCloudServer` and `/api/cloud` routes for server-side version
  history, snapshots and conflict records; cloud transport is active only when
  a server is deployed and configured.
- **Audio-clip export requires a decoded buffer or a `SampleStreamer` clip**;
  a missing source aborts the export with the track name rather than exporting
  silence.
- Layout verification covers phone, tablet portrait/landscape and desktop
  landscapes; the tablet-size e2e loop was added in §53 (physical devices were
  not available).
- Pre-existing jsdom canvas "not implemented" console noise in
  `waveform-renderer.component.spec.ts` (tests pass).

## 6. Backlog mapped to the blueprint (status)

1. ~~Cloud project version history + conflict-free sync (BandLab parity)~~ —
   **shipped in code**: authenticated `HttpCloudServer` + `/api/cloud` routes for
   push, resumable uploads, snapshots and version history; `MockCloudServer`
   remains a test double. A release needs a deployed server and storage.
2. ~~MIDI file import and audio time-stretch (FL Studio Mobile parity)~~ —
   **shipped**: `midi-reader.util.ts` + `midi-import.service.ts`, and WSOLA
   stretch with **Match BPM** in `AudioImportService.matchSelectedToProjectTempo`.
3. ~~Automation curve drawing/editing UI on the arrangement~~ — **shipped**:
   `automation/automation-curve-editor.component.ts` (add/move/delete keyframes,
   interpolation, bezier editor hand-off).
4. ~~Project templates and media-pool management~~ — **shipped**: user templates
   save/apply/delete via `ProjectTemplateService` in Smart Creation; recorded
   takes and imports live in the Sample Library (no separate pool manager).
5. ~~Tablet-specific layout pass with e2e coverage~~ — **shipped 24 Dec 2026**:
   tablet portrait/landscape and compact-boundary scans over all 25 surfaces,
   layout fixes for seven Studio workspaces plus Score, and a tablet-size e2e
   loop (see §53).
6. ~~Subscription-free export promise explicitly surfaced in-app (n-Track lesson)~~ —
   **shipped 23 Dec 2026**: the Export workspace states exports are included
   with Studio without a subscription, and the transport export sheet carries the
   same note. `ExportService` has no billing or entitlement gate. Unit tests pin
   both messages and the engine-context reuse for decode helpers. Phone layout
   checked at 390×844, 360×640, 320×568 and 844×390: no horizontal overflow; the
   note stays inside the transport sheet; the short landscape tier hides the
   workspace note so all six export actions remain on the first screen.
7. ~~Sample streaming for long uncompressed imports (bounded preview + windowed playback)~~ —
   **shipped**: `SampleStreamer` bounded resident window wired from
   `AudioImportService` through arrangement clip admission (`clipStreamer`),
   `AudioEngineService.triggerSampler` playback and `ExportService` (see §7.4,
   §7.5 and §12).

---

## 7. Follow-up features (built on the sweep)

### 7.1 Automation curves in the arrangement

- `automation/automation-curve-editor.component.ts` renders every lane of the
  selected track as an SVG curve at the arrangement's pixel-per-bar scale, so
  curves line up with clips.
- Click to add keyframes, drag to move them (time **and** value, with live
  re-sorting), double-click / right-click to delete. Per-lane controls:
  enable toggle, interpolation (linear/step/smooth/bezier), clear, remove, and
  a **Curve** button that opens the full WebGL bezier editor.
- `automation/automation-curve.util.ts` maps volume (0–1), pan (-1–1), CC lanes
  (0–127) and filter cutoffs (20 Hz–20 kHz, log) onto the 0–1 drawing axis.
- `AutomationService.movePoint` moves a keyframe in a single update and returns
  its new index, so a drag keeps following the point when it crosses others.
- The editor is reachable from the clip-actions sheet's **Show automation**
  toggle and the arrangement↔Studio wiring forwards **Curve** to the bezier
  panel.

### 7.2 MIDI import

- `midi-reader.util.ts` parses Standard MIDI Files (format 0 and 1) including
  running status, velocity-0 note-offs, sysex/unknown-chunk skips, tempo /
  track-name / program meta events, and hanging voices closed at end-of-track.
  Malformed data throws descriptive `MidiParseError`s.
- `midi-import.service.ts` materializes tracks + notes onto the 16th-note grid
  (`tick × 4 / TPQN`), clamps note/velocity/step, caps imports at 32 tracks and
  20,000 notes, de-duplicates names, and applies a plausible file tempo.
- The project menu and mobile drawer expose **Import MIDI** (`.mid`, `.midi`)
  through the same file picker as audio import.

### 7.3 Audio tempo-match (stretch)

- The audio import editor gained a **Match BPM** row: enter the tempo the file
  was recorded at and `AudioImportService.matchSelectedToProjectTempo` sets the
  stretch ratio to `source / project` (clamped 0.25–4×). The existing WSOLA
  pipeline renders it when the clip is applied, and the Stretch slider stays in
  sync for fine-tuning.

### 7.4 Sample streaming for long imports

- The audio import path gained a bounded-preview streaming path for long imports
  (>10 s). Short one-shots are still fully decoded; a long import keeps the raw
  file as the source and serves playback windows from a bounded resident window
  (`SampleStreamer`, `src/app/services/sample-streamer.service.ts`). Import
  wiring is done (`src/app/studio/audio-import.service.ts`): long imports probe
  the file to attach the real sample rate / channel count, the resident window is
  surfaced through `ImportedAudio.sampleStreamer`, and `addToProject` can add a
  track from the preview window. The playback path now consumes the same
  bounded window: clip admission persists `clipStreamer`, arrangement playback
  schedules it (`setPlayhead`) through `AudioEngineService.triggerSampler`
  (`getResidentBuffer`/`advancePlayhead`), and export reads the streamer too
  (§7.5). Arrangement drops now reuse the same import preparation
  (`AudioImportService.addDroppedFilesToArrangement()`, 19 Dec 2026), so a long
  uncompressed WAV dropped on the timeline keeps its `SampleStreamer` instead
  of full-decoding in the component. Compressed containers
  (MP3/OGG/FLAC/AIFF/M4A) still take the full-decode path because byte-offset
  window decoding is not safe for them.

### 7.4 Cloud version history

- Every manual save now stores a versioned snapshot through `CloudSyncService`;
  the history panel also has an explicit **Save a new cloud version** button.
- `HttpCloudServer` stores snapshots through authenticated `/api/cloud` routes:
  small payloads inline in Postgres, larger payloads in object storage, with
  version history, push conflicts and resumable multipart uploads. Test builds
  can still use `MockCloudServer` (durable bounded IndexedDB history).
- The Studio **Version History** panel lists versions (title, version, device,
  timestamp) and restores them; a restore re-imports the bundle locally and
  pushes a new version so other devices converge instead of diverging.
- `app.config.ts` provides `HttpCloudServer` as `CLOUD_SERVER`; a release needs
  the API deployed with database and object-storage credentials.

### 7.5 Sample streaming — playback coupling (shipped)

- The arrangement playback path now draws streamed clips from the
  `SampleStreamer` resident window instead of one full decoded buffer:
  `MusicManagerService` persists `clipStreamer`, sets its playhead each tick
  and passes it to `AudioEngineService.triggerSampler`, which resolves resident
  windows through `getResidentBuffer()`/`advancePlayhead()`. `ExportService`
  reads the same `clipStreamer`, so the memory win applies to playback and
  export of multi-stem arrangements (uncompressed long imports; compressed
  containers still decode fully — see `STUDIO_PARITY_RISK_AUDIT.md` §2).

**Evidence for the follow-up features:** 926 unit tests / 65 suites, e2e
29/29 (automation add + delete, MIDI file-chooser import, version save/list,
and tempo-match all run in Chromium), `bun tsc -b --noEmit` and `npm run build`.

---

## 8. Second sweep — recording, mixing, note editing, touch & orientation

Scope: audio recording, mixing, note-editing utility design, component-to-
component interaction, project-management accuracy, portrait/landscape, mobile
touch and Chrome desktop.

### 8.1 Note editing (piano roll)

| Defect | Evidence | Fix |
| --- | --- | --- |
| Mouse drag ignored snap — notes landed on fractional steps | e2e `piano-roll drag snaps to the grid` | Drag now anchors on the grabbed note and snaps `anchorStep + Δsteps`, so multi-note selections keep their relative spacing |
| Touch users had **no** note drag/resize path | code audit + unit tests | `armTouchNoteGesture` arms edge-resize or selection-drag from `onGridTouchStart`; move/end share `applyNoteResize`/`applyNoteDrag` with the mouse path |
| Pinch zoom released one finger at a time left stray notes | unit test `pinch finger-by-finger` | `pinchActive` latch suppresses note creation until all fingers lift |
| Selected-note utilities unreachable on phones (`.pr-inspector { display: none }` at ≤768 px) | new e2e `phone piano roll keeps note utilities reachable` | Removed the hiding rule; the existing narrow-screen block already renders the inspector as a full-width, scrollable strip under the grid |

### 8.2 Mixing

- **Fader precision mode**: mid-drag value jump removed — drags are delta-based
  from the pointer-down location instead of re-deriving from a rescaling track.
  An explicit header `Fine` toggle plus slow-drag/Shift precision now drives a
  visible `.fine-mode` indicator on track and master faders (19 Dec 2026).
- **Pan**: drag now starts from the pan set on pointer-down (previously read a
  stale `track.pan`, so the first move snapped the pan back).
  `onPanClick` still recomputes the same value from the same `clientX`, so it is
  redundant but idempotent — left as-is rather than churning the click path.
- **Sends**: UI maximum corrected 150 → 100 to match `MusicManagerService`'s
  0..1 clamp, so the slider can no longer request a value the store rejects.
- **Master mute**: restores the pre-mute level instead of always 80%.
- **Long-press solo**: cancelled once a bank scroll moves > 10 px, so scrolling
  no longer toggles solo.
- **Keyboard**: pan/fader/master sliders gained arrow/Home/End handlers
  (shift = coarse step) to match their `role="slider" tabindex="0"` markup.

### 8.3 Recording

- Takes persist and restore their **duration** (previously every restored take
  displayed 0:00 because duration was never stored).
- The **microphone stream is released** when a take is banked, when the stop
  fallback timer fires, and on destroy — it used to stay open.
- **Input monitoring** works when armed outside an active capture graph via
  `ensureMonitorNodes()`.
- **Landscape phones**: the recorder transport no longer stacks below the fold
  (compact two-column rule for ≤932 px landscape).

### 8.4 Project management

- `manualSave()` bumps `metadata.version` per explicit save (exports were
  permanently `_v1`), rolling the revision back if the save fails so the
  in-memory version never runs ahead of what is stored.

### 8.5 Evidence for this sweep

| Check | Result |
| --- | --- |
| `npx tsc -b --noEmit` | pass |
| Scoped unit suites (piano-roll, mixer, recorder view/service, project workspace) | **134 tests / 6 suites passed** |
| `src/app/studio` unit pattern | **828 tests / 59 suites passed** |
| `tests/e2e/studio-quality-sweep.spec.ts` (managed preview) | **31/31 passed** |
| `npm run build` (repo AGENTS.md submission gate) | pass, 23.7 s |

Mixer benchmark in the same run (32 tracks × 1,000 updates): 97.1, 53.5, 70.9,
73.1, 48.5 ms — noisy in a CI browser, so again **no speedup is claimed**.

---

## 9. Third sweep — project workspaces, rail layout, mobile instrumental path

Scope: getting into and out of a Studio session, the desktop view rail,
and the phone "make an instrumental on the go" path.

### 9.1 Defects found and repaired

| Defect | Evidence | Fix |
| --- | --- | --- |
| The desktop rail could not scroll (`overflow: hidden`) while listing 22 views, so on a 768–900px-tall display every view below the fold was clipped and unreachable from the rail. | code audit (`studio.component.css` `.comp-rail`) + new e2e `desktop rail keeps every workflow stage reachable and scrollable` | `.comp-rail-scroll` wraps the list with `overflow-y: auto`; the rail collapse control stays pinned outside the scroll area. |
| The mobile quick-start lane had shadow/atmosphere rules but **no base geometry** — on a phone it rendered as raw stacked blocks instead of the intended starter card. | code audit + phone e2e (`comp-mobile-start`, chips, `comp-mobile-next` sizes) | Base card layout added in `studio.component.css` (spacing, border, paper gradient, 44px chip floor, dark-mode variants). |
| Loading a set was file-picker-only: locally saved projects could not be browsed or reopened in-app. `Load Project` opened `.smuve` files; the Projects page lists release rows only. | code audit of `studio.component.ts` + `project-workspace.service.ts` | New **Sets browser** panel: newest-first list of every local set with BPM/genre/mood/track count/save source, one-tap open, delete, New Set and Import actions. |
| `ProjectWorkspaceService.loadProject` only read the `project_<id>` record, so a set that existed only as an autosave or recovery snapshot reported "missing". | unit `loads a set whose only record is an autosave snapshot` | Load now falls back to the freshest stored record for the project. |
| Nothing could delete a Studio set from inside the Studio; deleting from the Projects page could not remove autosave-only sets. | unit `deletes every stored record for a set when it is not in the project list` | `deleteLocalProject()` delegates to `ProjectService.remove` (fires `projectDeleted$`, which detaches the open workspace) and falls back to a raw multi-record delete for autosave-only sets. |

### 9.2 New surfaces

- **Sets browser** (`comp-sets-panel`) — reachable from the topbar `SETS` button,
the project menu (`Open Set…`) and the mobile drawer (`My Sets`). Rows show the
freshest save per project (`autosaved` / `saved` / `recovered`), an `OPEN` pill
for the current set, and a delete action. Opening a set while the session is
dirty asks before replacing it; deleting the open set starts a fresh session
with autosave re-armed.
- **Desktop rail groups** — the flat list is now rendered under four workflow
headers (Create & Jam · Song Builder · Mix & Polish · Sounds & Packs) with an
automatic `More Tools` group for anything else, mirroring the mobile drawer's
mental model.
- **One-tap instrumentals on phones** — six curated chips (Trap, Lo-Fi, House,
Neo-Soul, Drill, Afrobeats) load a complete drums + bass + chords + melody
recipe at its tempo, snapshot any dirty sketch to local Sets first, start the
transport and land on the arrangement. A `NEXT` row then keeps Mix it / Add
vocals / Master & export one tap away.
- **Telemetry** — `sets_browser_opened`, `set_opened`, `set_deleted` and
`mobile_quick_start` join the Studio event union.

### 9.3 Evidence

| Check | Result |
| --- | --- |
| `npx tsc -p tsconfig.json --noEmit` | pass |
| `npx ng build --configuration development` (template/AOT gate) | pass |
| `studio.component.spec.ts` + `project-workspace.service.spec.ts` + `studio-telemetry.service.spec.ts` | **94 tests / 3 suites passed** |
| `src/app/studio` (full module pattern, 2 shards) | **845 tests / 59 suites passed** |
| `tests/e2e/studio-sets-browser.spec.ts` (managed preview) | **3/3 passed** (sets open/delete durability incl. IndexedDB key check, phone one-tap instrumental + drawer fallback, desktop rail scroll/grouping) |
| `tests/e2e/studio-quality-sweep.spec.ts` | **31/31 passed** |
| `tests/e2e/studio_mobile_check.spec.ts` (all three desktop workspaces) | **66/66 passed** |
| `tests/e2e/smart-creation-recent-row.spec.ts` | **2/2 passed** |

### 9.4 Known limitations

- ~~The Sets browser reads local IndexedDB only; cloud version history remains a
  separate panel, and its restore path still re-imports through the workspace.~~
  **Closed 2026-12-24 (§61).** Expanding a set now lists its cloud versions and
  device versions together. Cloud restore uses the workspace version-restore
  path, which keeps the manual-save identity and does not queue a duplicate
  cloud push.
- ~~The mobile quick-start lane is phone-only (`isCompactMobile()`); tablets and
  desktop use the Smart Creation sheet for the same recipes.~~ **Closed
  2026-12-24 (§56).** The lane now appears on every mobile-navigation surface:
  phones and portrait tablets. Landscape tablets and desktop keep the Smart
  Creation sheet.
- ~~The rail's `More Tools` group only renders when a tier-visible view is not
  in the four workflow categories (currently Performer on tablets).~~ **Closed
  2026-12-24 (§63).** Performer now belongs to Mix & Polish; the rail filters
  tier-hidden views from their normal group, so the catch-all group is gone.

---

## 10. Fourth sweep — instrument voices, patch parity and touch gestures

**Date:** October 16, 2026
**Scope:** every interactive Studio surface, re-walked component by component:
sequencer/channel rack, piano roll, arrangement, drum machine, pads, synth,
sampler, mixer, DJ deck, performance grid, automation/bezier, vocal, mastering,
transport. The primary lens this pass was the **instrument voice graph** (what a
sound actually is when you press a key) and the **touch gesture contract** on
Android phones vs. Chrome desktop.

### 10.1 Benchmark matrix — component vs. the Play-store leaders

Reference apps: FL Studio Mobile, BandLab, Cubasis 3, Koala Sampler,
Launchpad (Novation), Groovepad, Ableton Note.

| Studio surface | What the leaders do | Gap found in S.M.U.V.E. | Status |
| --- | --- | --- | --- |
| Synth patch / oscillator | Any patch change is audible instantly; ADSR, filter and sub are part of the patch | The live voice read only `params.type`: every preset `cutoff`, the whole ADSR section and the SUB OSC toggle were **silent**; the offline bounce honoured them, so a patch did not sound like its own export | **Repaired** — one shared voice graph for live + bounce |
| Synth view ↔ track | The editor edits the selected instrument | The Synth view loaded params only from an optional input; edits went nowhere and never reached the engine | **Repaired** — reads/writes the selected track's patch |
| Filter modulation (LFO) | Wobble is a first-class tool (Groovepad, FL Mobile) | `updateLfoParam` called a method that **did not exist** — wave/rate/depth/target were dead controls, and the WOBBLE patch's own tip was unfulfillable | **Repaired** — real LFO on cutoff/pitch/volume/pan, stored on the track patch |
| Sequencer step lane | Drag-paint a pattern in one stroke (FL Mobile, Ableton Note) | One tap = one cell; painting 16 steps meant 16 taps | **Repaired** — drag-paint add/erase |
| Drum pads | Per-pad filter/decay are knobs that do something (Koala) | Per-pad CUTOFF and RES knobs wrote to the model and **no audio node ever read them**; pad voices ignored them | **Repaired** — pad cutoff/resonance now reach the voice filter |
| Performance pads | Tap = trigger, long-press = assign, works on an empty pad | Right-click started a long-press timer on desktop; no keyboard operation; **empty** pads were `pointer-events: none`, so the documented "long-press to assign" was impossible | **Repaired** — primary-button guard, Space/Enter, ContextMenu/F10, empty pad opens the assigner |
| Clip launcher (performance grid) | Scenes launch/overwrite by touch (Ableton Note, FL clip mode) | Overwriting a scene with the current pattern required a right-click; phones had no path to it | **Repaired** — 500 ms long-press recapture, with a 700 ms window that swallows the synthetic click so the recapture is not instantly undone by a launch (and expires, so keyboard/assistive activation of the same slot still works) |
| Automation curves | Handles are grabbable and drags survive leaving the canvas | 20 px-equivalent hit radius on a 6-inch screen; `pointermove`/`pointerup` were bound to the component, so a drag that left the canvas stalled | **Repaired** — touch-aware hit radius, pointer capture, window-level move/up |
| Destructive actions | In-app dialog with a danger style | Three surfaces still called native `window.confirm()`, which **freezes the Android WebView** and returns `false` where the host does not implement it — deleting a channel/track looked broken on a phone | **Repaired** — all three use `InteractionDialogService` |
| Undo granularity | One gesture = one undo step | Every `input` event of a Synth slider pushed its own history entry, so "undo" moved a knob back one pixel | **Repaired** — patch edits coalesce like `setFxSlotParam` |
| Mixer, DJ deck, transport, vocal suite, mastering, sampler, score, sound browser, session view | — | Re-walked this pass; the defects listed in §3/§8/§9 are the ones that remain; no new defect found here | Audited — clean this pass |

### 10.2 Defects repaired

1. **Live voice ignored the patch (highest impact).** `triggerAttack` and
   `scheduleOfflineNote` were two divergent copies of one idea: the live path
   ignored `oscillator`, `cutoff`, `q`, the ADSR and the sub oscillator; the
   bounce honoured a filter and a full ADSR. Repair: a single
   `buildVoiceGraph()` builds `osc (+ sub) → [filter] → panner → VCA → destination`
   for both paths, so **a render sounds like the performance**.
   - The filter stage is inserted only when the voice declares a cutoff or a
     filter type, and Q comes from `q` **or** the drum pad's `resonance` key.
   - A voice that declares a `sustain` level gets a real ADSR (attack ramp,
     decay to `peak × sustain`, **hold** for the note, release **after** it).
   - Voices without a sustain level keep the percussive decay envelope they
     already shipped with (drum pads, metronome blips, preview voices) — so
     nothing that already sounded right changed character.
   - The sub oscillator is wired, gated at 40 Hz so a low note cannot push its
     own sub-bass into the inaudible/DC region.
2. **Dead LFO section.** `setLfoParam` / `setLfoParams` / `getLfoParams` now
   exist on the engine; modulation is applied per voice to the filter cutoff,
   oscillator detune, VCA gain or panner. The settings are stored **on the
   track's synth patch**, so the wobble belongs to that instrument only,
   persists in the project snapshot, is undoable, and exports with the mix. The
   Synth view adopts the patch's LFO when the selected track changes. Depth 0
   keeps it fully bypassed, so no shipped patch changed sound by itself.
3. **Synth view was not connected to any track.** It now mirrors the selected
   track's patch (keeping `oscillator` and `type` in sync, since the UI writes
   one and the presets carry the other) and writes edits back through
   `MusicManagerService.updateSynthParams`.
4. **Synth slider drags flooded undo.** `updateSynthParams` is coalesced with
   `runMerge` on the changed key set, matching the existing `setFxSlotParam`
   precedent: one gesture, one undo step.
5. **Native `confirm()` on destructive actions.** Channel rack delete,
   arrangement delete-track and mixer remove-track now use the app's own
   `InteractionDialogService` with `tone: 'danger'` and an explicit message.
6. **Step lanes could only be tapped one cell at a time.** The channel rack
   step lane now supports drag-paint: starting on an empty cell paints notes,
   starting on a lit cell erases, and `pointerup`/`pointercancel`/`pointerleave`
   end the gesture.
7. **Pad gesture contract.** `SoundPadComponent` ignores non-primary mouse
   buttons, exposes `role="button"` + `tabindex` + `aria-pressed`, triggers on
   Space/Enter, opens the assigner on the ContextMenu key / Shift+F10, never
   fires the instrument after a long-press, and empty pads in the grid are
   tappable again (their `pointer-events: none` was removed and a tap now opens
   the preset picker instead of a snackbar that offered no way forward).
8. **Clip-launcher overwrite on touch.** Long-press (500 ms) on a scene slot
   recaptures it; the trailing click is swallowed so a hold never triggers the
   clip as well.
9. **Bezier automation handles.** Touch-aware hit radius, the nearer handle wins
   when both are in range, `setPointerCapture` keeps the drag alive off-canvas,
   move/up are hosted on the window, and zero-size canvases are guarded.

### 10.3 Evidence

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` (whole app, specs excluded) | **0 errors in every file this pass touched.** One error remains, `src/app/hub/game.service.ts(183,34)` — a `never` narrowing nit in an untouched Tha Spot file that shares no import edge with these changes (its own `game.service.spec.ts` passes); it predates this pass and is out of scope here |
| `npx jest` (full run, both projects) | **199 suites / 3026 tests passed, 0 failed, 0 skipped** — 182 Angular + 17 server suites, including the new performance-grid spec |
| New `buildVoiceGraph (live/offline voice parity)` suite | 8 tests: shared path, percussive envelope, ADSR hold+release, cutoff/resonance, sub-oscillator gating, LFO bypass/routing, LFO clamping |
| New `clampFinite` suite | clamps and rejects NaN/undefined/strings |
| `channel-rack.component.spec.ts` | drag-paint add + erase covered |
| `mixer.component.spec.ts` / `arrangement-view.component.spec.ts` | delete goes through the in-app dialog, and a dismissed confirm keeps the track |
| `performance-grid.component.spec.ts` (new) | 10/10 pass. The grid had **no spec at all** before, so this pass added one that renders the real component (JIT template compile) and pins the behaviour changed here: empty-tap captures, filled-tap launches, long-press recaptures without also launching, early pointer-up cancels the press, and `ngOnDestroy` disconnects the analyser and unregisters the visual task |
| `npx eslint` (changed files, before vs. after my edits) | The lint gate is **already red repo-wide** — untouched files carry it too (`project.service.ts` 45 errors, `mixer.component.spec.ts` 39). My edits add **zero** new correctness-class problems: `audio-engine.service.ts` goes 268 → 295 `prettier/prettier` only, with `no-undef`, `no-empty` and `no-unused-vars` counts unchanged (4/4/6), and `mixer`, `arrangement-view`, `sound-pad`, `channel-rack`, `bezier-editor` and `performance-grid` are back at their baseline. Running `npm run format` would clear it, but that reformats the whole repo |
| `ng build` (template/AOT gate) | **could not run in this sandbox** — the Angular build was OOM-killed and esbuild deadlocked under the VM's memory cap. The targeted `tsc` run above is the strongest check available here; the template gate should be re-run on a normal machine. |

### 10.4 Known limitations (documented honestly)

- **Nothing was auditioned by ear.** The sandbox has no audio device or browser:
  envelope/filter/LFO changes are verified by graph-level unit assertions, not by
  listening. The one change worth an immediate listen is the **drum kits** —
  per-pad CUTOFF/RES were dead controls and now apply, so a kit whose authored
  cutoff is dark will read darker than before. Moving that knob is now audible;
  revert the per-kit default in `drum-machine.component.ts` if a kit reads too
  dark.
- Dense sustained arrangements are slightly louder than before, because a
  sustaining note now **holds** its sustain level instead of decaying away
  underneath the note's length. The master compressor is in the path; if a
  project that used long pads starts clipping, the mixer faders — not the voice
  builder — are the right place to trim.
- ~~The LFO is per-track through the patch; the engine-wide LFO state remains
  only as the fallback for patch-less preview voices. LFO controls now appear
  in the Synth view, Channel Rack and Effects Rack; there is still no
  modulation matrix.~~ **Closed 2026-12-24 (§67).** Effects Rack now has a
  four-destination modulation matrix (cutoff, pitch, volume, pan) with separate
  depths. `resolveLfoRoutes()` lets one LFO drive several destinations in the
  voice graph, and the route map saves with the track patch.
- ~~Drum pad **saturation** was not verified end-to-end this pass (cutoff and
  resonance were); treat it as unconfirmed.~~ **Closed 2026-12-24 (§62).**
  Per-pad saturation now reaches live pad hits and sequenced drum notes through
  the shared voice builder; pad edits and kit changes also update existing
  steps.
- Verification is Jest/jsdom only — no Playwright pass and no device run in this
  sweep.
- `ng build` could not be completed here (VM memory), so the AOT template gate is
  unverified for this pass even though the component templates changed.
- `npm run lint` was red before this pass and is still red: the repo's ESLint
  runs `prettier/prettier` at error level, but the codebase was never formatted
  with it (268 violations in `audio-engine.service.ts` alone, and 45 in files I
  never touched). My new code follows each file's existing single-quote style, so
  it adds 27 more of the same formatting complaints and no new rule violations.
  Clearing the gate is a separate, repo-wide `npm run format` decision.

### 10.5 Recommended next milestones

1. ~~**Scene-row launch** in the performance grid (Ableton Note / FL clip mode):~~ **Closed 2026-12-24 (§57).** `selectedRow` and `launchRow()` now have a visible, row-aligned launch rail beside the track columns; captured scene rows launch across tracks and empty rows stay disabled.
2. **Per-track LFO surface** in the Channel Rack ✅ — added LFO wave/target/rate/depth controls per track, stored on the track's synthParams patch, with `updateLfoParam` method. ~~**Effects Rack LFO surface:**~~ **Closed 2026-12-24 (§58).** Effects Rack now shows the selected track's LFO controls and writes the same patch fields.
3. **Audition the drum kits** after the pad-filter fix and retune per-kit
   defaults if needed.
4. **Re-run the template/AOT gate** (`ng build`) and the Playwright Studio
   suites on a machine that is not memory-capped, then do a real phone pass over
   the pad long-press, drag-paint and in-app confirm flows.

## 11. Fifth pass — voice access capabilities and phone touch gestures

Two questions drove this pass: *why does the advisor widget's mic do nothing on
some devices*, and *do the studio's touch gestures actually work in a real
browser* — the fourth pass could only verify gestures in jsdom.

### 11.1 Voice access (advisor widget)

Dictation used to be modelled as a single boolean, so a blocked microphone, an
http page, a Permissions-Policy denial and an engine-less shell all rendered a
mic that looked alive and then did nothing. `SpeechRecognitionService` now models
**capability** (`ready`, `unsupported`, `native-shell`, `insecure-context`,
`policy-blocked`, `permission-denied`, `no-microphone`) and answers each state
with an actionable sentence (`capabilityMessage()`). The widget keeps the mic
pressable in every recoverable state so the reason is reachable, and only
disables it — with the reason as its accessible name — in states no permission
can fix. `startListening()` pre-flights secure context, Permissions-Policy and
permission, re-asks through `getUserMedia` when the mic is known-blocked, and
normalises engine errors (`not-allowed`, `audio-capture`, `network`,
`no-speech`, `language-not-supported`) into the same sentences. An engine that
ends without results now reports `no-speech` instead of stopping silently, and a
`permission-denied` state clears itself when the artist unblocks the mic.

The packaged Android shell has no Web Speech engine. The manifest declares
`RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS` and Capacitor's own WebView bridge
grants the capture request, so recording works there — dictation is the only
missing piece, and the widget now says exactly that (`native-shell`).

### 11.2 Phone touch gestures

Real Chrome touch events (CDP `Input.dispatchTouchEvent`) found three defects
jsdom could never expose:

1. **Drag-paint died after one step on touch.** Touch pointers get implicit
   pointer capture on the cell that received `pointerdown`, so the browser
   retargets every later `pointermove` to that one cell — sibling cells never
   fire `pointerenter`, and the lane could only ever paint its first step. Slide
   continuation now resolves the cell under the finger from the pointer's
   coordinates (`elementFromPoint` + `data-step-index`, scoped by the grid's new
   `data-track-id`), so a finger sliding across another channel's lane can never
   paint the track the gesture started on. Cells use `touch-action: none` so the
   browser cannot claim the swipe as a pan and cancel the pointer stream. Mouse
   drags resolve through the same path; `continueStepPaint` still de-duplicates
   by step.
2. **The step lane was unreachable on a phone.** The lane is `items-end`, which
   right-aligns the 634 px 16-step grid inside a ~340 px lane; the overflow went
   *left*, into negative scroll space an LTR scroller can never pan into, so the
   first ~11 steps of every bar were invisible and unpaintable at 390 px wide.
   The narrow-viewport rules now start-align the grid, which moves the overflow
   to the right where the lane's own `overflow-x: auto` reaches it.
3. **A slow device could launch a scene it had just overwritten.** The
   long-press click suppression was a 700 ms window measured from the *press*.
   Chrome's release click measured ~600–700 ms after the press on this VM, so the
   recapture and the launch could both run. The window is now re-armed on release
   and only for gestures that actually long-pressed, so the release click is
   swallowed however long the artist held, while a plain tap still launches
   immediately.

### 11.3 Evidence

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | **0 errors** across the whole app project |
| Jest: `speech-recognition.service.spec.ts`, `chatbot.component.spec.ts`, `performance-grid`, `channel-rack` | **65 tests passed** (4 suites, 0 failed) |
| Jest: `performance-grid.component.spec.ts` | 14/14, including the new "slow hold whose release click arrives late" and "plain tap launches" cases |
| Jest: `channel-rack.component.spec.ts` | 12/12, including the new coordinate-based slide continuation and the cross-channel / off-lane rejection cases |
| Playwright: `tests/e2e/chatbot-voice-access.spec.ts` | **2 passed** — a blocked mic explains itself, stays retryable and leaves typed commands working; a shell with no recognition engine disables the mic, names the reason and keeps the composer usable |
| Playwright: `tests/e2e/studio-touch-gestures.spec.ts` | **2 passed** — Performance Grid hold recaptures the scene while the release tap is swallowed (and a later tap still launches); Channel Rack touch drag paints steps 1–5 and a second drag erases 1–3 |
| Command | `source ~/pwdeps/env.sh && FREEBUFF_MANAGED_PREVIEW=1 npx playwright test tests/e2e/chatbot-voice-access.spec.ts tests/e2e/studio-touch-gestures.spec.ts --workers=1` → **4 passed (36.4 s)** |

Headless Chromium here needs libraries this VM does not ship, and no root is
available, so the runtime was assembled under `~/pwdeps` from Ubuntu 24.04
`.deb` archives (`libnspr4`, `libnss3`, `libatk1.0-0t64`, `libatk-bridge2.0-0t64`,
`libxcomposite1`, `libxdamage1`, `libxfixes3`, `libxrandr2`, `libxrender1`,
`libxi6`, `libxkbcommon0`, `libasound2t64`, `libatspi2.0-0t64`, `libfontconfig1`,
`fontconfig-config`, `fonts-dejavu-core`) plus a minimal `fonts.conf`; the exports
live in `~/pwdeps/env.sh`. Re-run `npx playwright install chromium` after a
workspace restore — `npm ci` does not fetch browsers.

### 11.4 Known limitations

- **No device or emulator pass.** The Android claims rest on the manifest and on
  Capacitor's own permission bridge, not on a captured device log.
- **Dictation is not verified against a real speech service.** The e2e specs
  assert the *access* states (blocked mic, engine-less shell) and the unit specs
  assert error normalisation; a machine with a working Web Speech backend still
  needs one manual dictation pass.
- ~~**The long-press suppression is still bounded by time** (release + 700 ms). A
  device slower than that bound would still double-fire; the fix removes the
  common case, not the class.~~ **Closed 2026-12-24 (§60).** The Performance Grid
  now uses a one-shot pointer-click latch with no time limit; keyboard activation
  still works and a fresh pointer press clears a stale latch.
- The lane-overflow repair in 11.2 applies at ≤900 px. Wider layouts right-align
  the lane on purpose and fit the grid, so they keep `items-end`.
- The e2e specs run against the dev server, whose first serve of the 3.4 MB
  studio route chunk can take minutes; the studio specs therefore allow a 120 s
  first paint and the gesture test budget is 240 s per test.

## 12. Sixth pass — S.M.U.V.E. 2.0 AI integration (control, persona, knowledge)

The brief was: the chatbot should *run* the whole application on request, in one
consistent ominous character that adapts to the current artist, and it should be
genuinely expert in music business, legal, production, marketing and promotion.
This pass read every AI surface before changing any of them, so the parts that
were already right are recorded as shipped rather than rebuilt.

### 12.1 What the inspection found

1. **The persona layer was already shipped — and the promise it made had no
   mechanism.** `persona.types.ts` holds the four modes (default S.M.U.V.E.
   Prime, ominous and theatrical), every non-signature mode ships its own
   offline copy so an artist on Elite or Supportive is not mocked in Prime's
   voice, and `buildMasterPrompt()` already injects the artist fine-tune block,
   the committed archetype read, the sonic non-negotiables and the command
   authority line. What did *not* exist was execution: the prompt told the model
   to "hand the command over instead of describing it", while the only route to
   `SmuveTotalControlService` was a slash command or one of five hard-coded
   patterns. "Mute the bass", "save my session", "switch to the mixer" and
   "export as wav" reached the model, which — having no hands — described the
   command back to the artist. That is the gap this pass closes.
2. **The MASTER chip was a dead command.** The footer chip routed `MASTER` →
   `executeCommand('/mastering')`, and `parseCommand()` had no `/mastering`
   case, so the artist got "Command not recognized" for a module the app ships.
3. **`/knowledge [topic]` answered with a table of contents.** It listed up to
   three entry *titles*, so a knowledge question needed a second query to reach
   the actual guidance.
4. **The knowledge inventory was not real.** The category headers advertised 92
   entries; 47 existed (Legal claimed 8 and held 4, Distribution 6 and held 2,
   Marketing 15 and held 8). `getCounts()` and the `/knowledge` overview report
   from the same inventory, so every coverage claim inherited the gap.
5. **The prompt had no live session state and no knowledge grounding.** The
   model could not answer "what is muted?" or "how many tracks?" from state,
   and nothing kept business/legal answers on the reviewed entries.

### 12.2 What shipped

- **`ChatAppCommandService` (new)** — a natural-language → Total Control bridge.
  `interpretAppRequest()` is a pure function that maps imperative requests onto
  commands the engine actually implements: mixer (`mute`/`unmute`/`solo`/
  `unsolo`, `volume`, `reset`), tracks (`list`, `add`, `remove`), project
  (`save`, `new`), export (`formats`, `wav`/`mp3`/stems), navigation
  (`switch to`/`pull up`/`jump to`), mastering, audit, status, split sheets,
  market intel, release and promo strategy, vocal warm-up/tips/chain, the comp
  suite, and knowledge lessons. It bypasses nothing: the command string goes
  through `executeCommand()`, so the Full-Control gate, the guarded-verb
  `/confirm` hand-off and the command history all still apply.
- **Questions are structurally excluded.** A leading interrogative (how, what,
  why, should, can I, …) returns null before any matching, so "how do I mute the
  bass" is answered, not executed; slash commands and music-creation verbs
  (beats, basslines, drums, chords, melody, lyrics, tempo) stay with the
  chat-music engine that already owns them.
- **Persona-correct acknowledgements.** `describeControlOutcome()` answers in the
  active mode's register: Prime gets `⚡ EXECUTED — …` / `⚡ BLOCKED — …`, and
  Elite/Balanced/Supportive get their own acknowledgement lines (with `{artist}`
  and `{request}` filled), so execution never leaks Prime theatre into another
  character. A pending `/confirm` is always handed back to the artist.
- **Prompt grounding.** `buildMasterPrompt()` now carries a LIVE SESSION block
  (project, tempo, up to 24 tracks with mute/solo flags) and a VERIFIED
  KNOWLEDGE BASE block (the top three matching curated entries, with their
  scope notes, jurisdictions and sources), instructed to keep those cautions and
  to flag anything said beyond them.
- **Knowledge expansion: 47 → 77 entries, with honest headers.** Production
  14→20, Marketing 8→15, Business 5→10, Legal 4→8, Distribution 2→6, Career
  2→6; Songwriting (7) and Vocal (5) are named as the remaining backlog instead
  of claiming more than they ship. New entries cover release asset ladders and
  content cadence, paid-promotion math, owned-channel conversion, editorial vs.
  paid playlisting, brand consistency, decision-changing analytics, royalty
  collection pools, ISRC vs. UPC, statement reading, release P&L, commission
  scope, contract red flags, publishing administration vs. ownership, name
  clearance, AI provenance, delivery metadata, Content ID and covers,
  small-room touring math, sync-ready catalogues, feature terms and sustainable
  cadence.
- **Scope notes on money and rights.** `legal-02` and `legal-03` now state their
  scope and territory like the other Legal entries, and a spec enforces that
  every Legal entry carries a jurisdiction note, a source, or an explicit "not
  a legal opinion" line.
- **`/knowledge [topic]` answers.** It now returns the top entry's full guidance,
  action, scope and sources, with the next two matches listed underneath.
- **`/mastering` fixed** to navigate to the master suite instead of failing.

### 12.3 Evidence

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | **0 errors** |
| Jest: `chat-app-command.service.spec.ts` (new) | 14 tests — mappings, mutation flags, question guard, music-creation exclusion, slash/incomplete/unrelated rejection, persona-formatted outcomes, service execution |
| Jest: `smuve-knowledge-engine.spec.ts` | Counts frozen at 20/7/5/15/10/8/6/6 = 77 with unique ids, every entry substantive, every Legal entry scoped, business queries hitting the new entries |
| Jest: `chatbot.component.spec.ts` | 33 passed, including "executes a natural-language app request through the control engine" (asserts `/mixer mute bass` is executed and `getAIResponse` is **not** called) and the untouched question path |
| Jest: `smuve-total-control.service.spec.ts`, `persona.types.spec.ts` | passed — the chip sweep, the confirmation flow and the persona catalog are unchanged |
| `npx ng build` | Application bundle generation complete |
| `npx eslint` on the touched files | **0 non-prettier findings.** The five pre-existing files report 1,828 `prettier/prettier` complaints against 1,526 at HEAD — the same family of style complaints the file already carried, with the added lines written in each file's existing single-quote style. The two new files are `prettier`-clean. Clearing that gate remains the repo-wide `npm run format` decision it already was (§10.4). |

### 12.4 Known limitations

- **The router only executes what the control engine implements.** A request
  that implies a judgment call ("make the mix wider", "should I drop this") is
  still advice from the model, which is the correct split — but it means "full
  control" is bounded by the command surface, not by the chat surface.
- **Ordering resolves one ambiguity.** "Add a bass" creates music (chat-music
  engine runs first) while "add a bass track" creates a track. Both are tested,
  but an artist who means the other one must say so.
- **Grounding is not verification.** Business and legal answers now ride on the
  curated entries, but the live model can still go beyond them; the prompt asks
  it to say when it does. Nothing here substitutes for counsel.
- **No live-model pass in this environment.** The prompt changes are verified by
  inspection and by the specs that assert the injected blocks, not by a real
  completion against the Gemini endpoint.
- ~~**No browser/e2e pass for the chat flow.** The unit and component specs cover
  routing and rendering; a manual pass was not run.~~ **Closed 2026-12-24
  (§64).** Added `tests/e2e/chatbot-control-flow.spec.ts` and ran the flow in
  preview Chromium. The browser pass exposed and fixed an onboarding bug where
  an explicit app command was also filed as an interview answer.
- **The knowledge counts are frozen in a spec.** Adding an entry now fails the
  inventory test until the map is updated — intentional, and the reason the
  "92 vs 47" gap cannot silently return.
- ~~**The 30 new entries cost initial-bundle weight.** The budget warning was
  already failing before this pass (148.84 kB over the 1.75 MB budget); it is now
  177.98 kB over, because the knowledge base ships with the chatbot. Moving the
  base behind a lazy boundary is the fix, and it belongs to a bundle pass, not
  to this one.~~ **Closed 2026-12-24 (§68).** A code check found the chatbot was
  already in a deferred chunk (`@defer (on immediate)`), so the base was not in
  `index.html`; it still loaded with the assistant at startup (281.12 kB chunk).
  The 77 entries now live in `smuve-knowledge-data.ts` behind a dynamic import
  and load only on the first knowledge call. The chatbot chunk dropped to
  230.42 kB; the initial total stayed 1.60 MB.

---

## 13. Seventh pass — the professional studio surface

The first six passes fixed *behaviour*. This one rebuilt the **surface**: the shell
had a different depth, glass and motion recipe in every file, the arrangement had
no way to touch a track without leaving it, and nothing in the Studio responded to
an OS accessibility setting. Four layers landed, plus one shared defect the new
tests dragged into the light.

### 13.1 What shipped

- **One depth scale and one glass recipe** — `src/studio-pro-surface.css`.
  Every tier is a token (`--daw-z-workspace` 0, `--daw-z-content` 10,
  `--daw-z-tools` 40, `--daw-z-menubar` 45, `--daw-z-scrim` 50,
  `--daw-z-panel-scrim` 75, `--daw-z-panel` 80, `--daw-z-sheet` 85,
  `--daw-z-overlay` 120, `--daw-z-toast` 9000) with a matching elevation token, so
  a surface picks a *tier* instead of typing a number. Glassmorphism 2.0 is a
  12px-blur recipe with a three-stop edge gradient (16px / denser fill for panels
  and popovers), applied to the topbar, rail, dock, toolbar, footer, panels and
  drawers. The FL-Mobile flat layer that had stripped every blur from the docked
  chrome is gone.
- **Contextual Inspector** — the arrangement's right-hand channel strip. It is a
  second *view* of one track, never a second source of truth: level, pan, mute,
  solo, colour and the FX handoff all write through `MusicManagerService`, so a
  change lands on the live graph, in the undo stack and in the project bundle the
  same way a Mixer move does. Desktop only — on a phone the strip is a two-handed
  surface and the bottom dock already owns that space.
- **High-resolution FFT spectrum analyzer** — log-frequency trace (an FFT spends
  ~90% of its width above 5kHz; a log axis is the only readable mapping), dB grid,
  peak-hold with 4.5dB/frame falloff, wired into the Mastering suite.
- **Capability layer** — `src/studio-adaptive-display.css`. `prefers-contrast:
  more` remaps the *palette the Studio already consumes* and reinforces structural
  hairlines instead of restating colours; `prefers-contrast: less` spends down the
  glow budget; `forced-colors: active` restores every state the shell encoded as a
  shadow or a glow (active destination, armed track, engaged pad, recording) as an
  outline; `dynamic-range: high` pushes the canvas to true black; `prefers-reduced-
  transparency` swaps blur for an opaque fill. Everything is scoped through
  `body .comp-shell`, and `!important` appears only inside those queries.
- **Phone navigation and reach** — horizontal swipe walks the primary views with a
  direction-aware transition; a vertical flick stays a scroll. Dock and FAB got
  gesture-bar and notch clearance, and a shorter dock in landscape.
- **Reactive aurora** — the atmosphere layer is inert until the transport rolls,
  binds to the analyser only while playing, and detaches cleanly on project reload.

### 13.2 Defects found and repaired while verifying

- **The rail covered the project menu.** Asserting the rail into the tools tier
  (it had been `auto`) put it above `.comp-topbar`'s `z-index: 30`; because
  `.comp-project-menu` is absolutely positioned *inside* the topbar, its own
  `z-index: 9999` could not escape that context and six menu items were
  unclickable at desktop widths. Fixed with the `--daw-z-menubar` tier: the topbar
  now sits above the docked tools and below every scrim. Covered by the 1440×900
  hit-test in `studio-quality-sweep.spec.ts`.
- **Every in-app toast rendered blank.** `SnackbarService` creates the toast
  component dynamically and attaches it; the message signals were written during
  the same change-detection pass that the requesting click started, so the
  traversal in flight never revisited the new view and only the close glyph
  painted. `displaySnackbar()` now re-renders the toast's own view once its state
  is set. This is app-wide, not Studio-specific — it was invisible until an e2e
  test asserted toast *text* rather than toast existence.

### 13.3 Evidence

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | **0 errors** |
| Jest (whole repo, 212 suites) | 3217 passed / 1 failed, 210 suites passed / 2 failed — all three are this VM's parallelism: one worker was SIGKILLed mid-suite and one 210k-iteration PBKDF2 login test hit its 5s budget. Both specs pass in isolation (`settings.component.spec.ts`, `tests/auth.service.spec.ts`: 24/24). |
| e2e, each spec on its own (warm server) | `studio-adaptive-display` **4/4**, `studio-pro-surface` **7/7**, `studio-quality-sweep` phone loop **22/22**, sweep interactions/menus **12/13** |
| e2e, all three specs in one run (46 tests, one worker) | **42 passed / 4 failed**. Three of the four are this VM: the run's very first navigation missed `.comp-shell` inside 30s while the dev server was rebuilding, a renderer crashed (`Target crashed` mid-click), and one phone view read an empty `data-studio-workspace` while its route was still resolving. Each passes in the per-spec runs above. The fourth is pre-existing (below). |
| e2e budgets | `playwright.config.ts` now sets `expect: { timeout: 15s }` and `timeout: 60s`, because first paint of the Studio's lazy route graph takes 6–10s on this host and the default 5s/30s budgets expired inside `page.goto` rather than on an assertion. |

### 13.4 Known limitations

- ~~**The offline WAV export renders near-silence.**~~ **Closed 2026-10-27.** The
  root cause was the percussive voice envelope in `buildVoiceGraph`: its attack
  used `setTargetAtTime`, an open-ended exponential approach that never lands on
  a value, so the decay ramp that followed had no departure point and started
  from zero — every un-patched voice peaked at ~5e-4 (≈ −57 dB). Reproduced in
  Chromium at isolated scale (0.00057 against 0.405 for the same graph with a
  bounded attack). The attack is now a `linearRampToValueAtTime` that arrives at
  the peak exactly at `time + attack`; the peak measured 0.405 in the same
  harness, and `audio-engine.service.spec.ts` pins both the ramp and the decay's
  departure value.
- **Preference support is emulated, not device-verified.** No Windows High
  Contrast pass, no OLED HDR panel, no real reduced-transparency host.
- **Touch is synthetic.** Swipe and flick are driven by dispatched `TouchEvent`s,
  not by a physical device.
- **The analyzer is verified against synthetic buffers**, not against a reference
  analyser.
---

## 14. Eighth pass — the composed page's phone and desktop contract

`/studio` loads the composed page (`app-studio-page`), which draws its **own**
chrome — top bar, mode rail, transport, slide-over panels — instead of the
classic shell's. Every mobile and accessibility contract in the Studio was
written for `.comp-shell`, which only the classic shell renders, so none of it
reached the surface that now owns `/studio`. This pass restates those contracts
for the page and fixes what the restatement exposed.

### 14.1 What shipped

- **Theme wired to the real tokens.** The page consumed
  `var(--studio-bg, #f5f2ee)` and `var(--studio-ink, #1f1a12)`, and neither
  variable was defined anywhere in `src/` — so the fallback *was* the theme: a
  light page (the only file in the tree using that paper colour) inside a
  night-sky app. The page now derives its palette from the global tokens
  (`--color-bg`, `--color-text`, `--color-surface`, `--teal-*`, `--neon-amber`),
  so it follows the Studio skin and any future theme that redefines them.
- **Depth and elevation on the shared scale.** Hard-coded `z-index: 40/42/50/60`
  and a bespoke panel shadow are gone; the page uses `--daw-z-*` and
  `--daw-elev-panel`. Those were declared inside `body .comp-shell`, so the
  token rule now also carries `:root` — one definition, two scopes, which is
  what lets a surface outside the classic shell stop inventing numbers.
- **Phone viewport.** `height: 100vh; height: 100dvh` (the transport was below
  the fold and under the gesture bar), `env(safe-area-inset-*)` on both bars and
  on all four panel edges, and `overflow: hidden` on the shell so no surface can
  add page-level horizontal overflow.
- **Touch floors.** 48px controls and 44px close/fields on `(max-width: 768px)`
  or any coarse pointer, `touch-action: manipulation` and no tap highlight for
  the page's own chrome (the global coarse-pointer list names only the embedded
  workspace hosts).
- **One bar height, two consumers.** The panels dock between the bars, so both
  bars and both panel edges are sized from `--studio-top-bar` /
  `--studio-bottom-bar`. Previously the panels used the global
  `--studio-header`/`--studio-footer` (60px/40px on a phone) against a 72px top
  bar and a 68px transport, so a phone sheet slid under the transport — which
  outranks it in the depth scale — and its last rows were unreachable.
- **Portrait stacks, landscape keeps the row.** Stacking was keyed on
  `max-width: 860px`, which a landscape phone (844–932px wide) never hits *and*
  which is the wrong answer when it does: height is the scarce axis there. The
  rail also becomes a 64px icon rail in landscape, so the canvas keeps the axis
  it has to spare.
- **Capability layers for this surface.** `forced-colors`, `prefers-contrast`,
  `prefers-reduced-transparency` and `prefers-reduced-motion` blocks scoped to
  `.studio-shell`, because `studio-adaptive-display.css` is scoped to
  `body .comp-shell` and could not reach the page.

### 14.2 Evidence

`studio-page.styles.spec.ts` (11 assertions) pins the contract, including two
that encode the failures found here: every custom property the page consumes
must be defined, and **defined at `:root`** (a token defined only under
`.comp-shell` does not reach this page); and no property may define itself
(`--x: var(--x, 60px)` computes to the guaranteed-invalid value).

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/studio-page …` | 11 styles assertions + page/export suites: **4 suites, 133 tests passed** |
| `npx ng build --configuration development` | **0 errors** |
| Selector-diff against the pre-pass stylesheet | no selector removed (every existing rule preserved) |
| Measured layout (Chromium 148, real stylesheets, replica DOM) | 360×640, 390×844, 844×390 and 1440×900: shell fills the viewport, **no** page-level horizontal scroll, **no** sheet/transport overlap; bar controls 48px on phones (36px desktop); transport one row — 69px portrait, 61px landscape, 57px desktop; canvas 327 / 449 / 239 / 722px |

### 14.3 Known limitations

- **Measured against a harness, not the running app.** Chromium on this host
  dies on any app route (a plain page in the same browser is fine), so the
  numbers come from the real stylesheets applied to a replica of the page's DOM.
  They verify layout math, not the Angular wiring; the `app-inspector` column and
  the embedded workspaces are not reproduced.
- **No readable screenshot.** This container ships no system fonts, so a capture
  shows the palette, geometry and stacking but no text. Typography at phone sizes
  is unverified.
- ~~**Safe-area insets read as 0 here.** Desktop Chromium does not emulate
  notches, so the *binding* of the insets is asserted (spec) rather than their
  effect.~~ **Closed 2026-12-24 (§71).** Chromium 158 applies the CDP
  `Emulation.setSafeAreaInsetsOverride`, so the Studio layout was measured with
  real inset values: 47 px top / 34 px bottom in portrait and 47 px sides /
  21 px bottom in landscape. The shell, top bar, bottom tabs and transport
  scroller stay inside those insets with no page overflow. A Chromium-only e2e
  test now pins the effect.
- **The patch that prompted this pass was not applied** (see the review in the
  hand-off): it replaced the app shell, collided with this page's selector and
  would not have compiled against the repo's entry point.

## 15. Ninth pass — panel dismissal, the assistant port, and the phone chrome

### 15.1 What changed

- **Panel dismissal, aligned with the classic shell.** The composed page had no
  way to dismiss a slide-over except the small Close button in its far corner.
  It now mirrors the classic shell's `.comp-panel-backdrop`: a `.panel-scrim` at
  the `--daw-z-panel-scrim` tier (75) — between the bars, so Play/Record stay
  live under an open sheet — plus `Escape` on `document`, and one panel at a
  time. The scrim is a real `<button aria-label="Close panel">` rather than the
  classic shell's click-handling `div`, so it is focusable and labelled.
- **The Compose Assistant is ported to the composed page.** It was
  classic-shell-only, so `/studio` had no AI panel at all. It is hosted in the
  page and docked between the bars through two custom properties the shared
  component reads with `0px`/`70` fallbacks (`--ai-shell-top`, `--ai-shell-bottom`,
  `--ai-shell-z`) — the classic shell's full-height panel is untouched. Its quick
  actions are keyed by classic view id, so `studioAssistantContextForMode()`
  maps the page's mode (`arrange` → `arrangement`, `mix` → `mixer`, `export` →
  `mastering`, `keys` → `piano-roll`, `create` → `recording`) and the panel is
  context-aware on this surface too.
- **Panel stacking was inverted.** `.support-panel` (Project, Collaboration,
  Export) sat at the *tools* tier (40) while the new scrim took 75, so every open
  sheet painted **behind its own backdrop** and read as greyed-out and disabled.
  The panels now own the panel tier, above the scrim.
- **The transport token was 1px short.** It renders its 36px controls + 20px of
  padding + a 1px hairline = 57px, while `--studio-bottom-bar` said 56px, and
  the panels dock from the token. Landscape *phones* were worse: the bars were
  sized by hardcoded `min-height` values (48/44) while the tokens still said
  72/68, so every sheet docked 24px into both bars. The tokens are now the only
  bar heights, per breakpoint.
- **The phone top bar no longer pans the shell.** Two defects, both found by
  driving the real app rather than a harness. (1) `.studio-shell` used
  `overflow: hidden`, and a hidden overflow box is still *scrollable*: focusing a
  control inside the swipeable top-bar row panned the entire chrome — both bars
  and the canvas — 135px sideways on a phone, 420px on desktop (the closed
  assistant's `translateX(100%)` contributes scrollable overflow). It is now
  `overflow: clip`, which refuses to scroll at all. (2) The row itself never
  scrolled: without `min-width: 0` a flex item will not shrink below its content,
  and with the desktop `justify-content: flex-end` the overflow ran off the
  row's *left* edge — where a scroll container cannot go — leaving Save/Export/
  Share untappable.
- **A failed save is now a banner, not a chip.** The page carried
  `persistenceError()` only in the top-bar status chip, so a failed write — quota
  exhaustion, a private window, a locked profile, where the *only* copy of the
  project is the one in memory — looked like a label. It now has the classic
  shell's `role="alert"` banner with both ways out: **Retry save** (which clears
  itself when the write succeeds) and **Export backup**, which writes the
  `.smuve` bundle straight to a download so the work cannot be stranded in a tab
  that cannot save. The banner is `position: absolute` on purpose — a flex child
  would change the distance between the bars, which is the number every panel
  docks from — and it sits in the thumb zone on a phone (above the transport, not
  over the mode rail). The transport's status is now the single
  `role="status" aria-live="polite"` region, reading "Saving… / Save failed /
  Unsaved / Saved" instead of the raw enum.
- **Bundle import closed the recovery loop.** "Export backup" without an import
  is a one-way door: a `.smuve` bundle written by this page (or by the classic
  shell) had no way back in, because the page never wired `importProjectBundle`.
  The Project panel now has **Import bundle**, mirroring the classic shell's
  `loadProjectFile`: a 64 MiB guard, a `Replace current project?` confirmation
  before an unsaved session is discarded, then the service's own validated
  import — so a bundle it does not recognise is refused and the session stays
  untouched. Failures land in the panel's feedback *and* the snackbar.
- **One redundant file removed.** `src/app/components/career-hub/career-hub.css`
  (5189 bytes) is referenced by nothing: the component loads
  `career-hub.component.css` (675 bytes). No component, route, stylesheet or
  test was removed — the four Studio global stylesheets are all in `angular.json`,
  and the two `piano-roll` components behind `/piano-roll` and
  `/canvas-piano-roll` are both routed.

### 15.2 Evidence

`tests/e2e/studio-new-page.spec.ts` gained the phone and docking coverage the
composed page never had: the transport stays on screen with no sideways shift,
the 44px touch floors, scrim-tap + Escape dismissal, one-panel-at-a-time, the
assistant's docking, and `panels dock between the bars` parameterised over
360×640, 390×844, 844×390 and 1440×900 — the four cases whose bar heights differ.
Each also asserts the sheet's own centre still hits the sheet, which is the
regression that put a panel behind its scrim. Two more drive the save-failure
path end to end: the banner appears with both actions, **Export backup really
downloads a `Banner_Session_vN.smuve`**, Retry clears the banner, and on a phone
the banner never covers the transport. A further test round-trips a real bundle
through the import control — snapshot, rename, import, confirm, name restored —
and then feeds it a malformed bundle to prove the session survives the refusal.

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **20/20** (8 composition + 5 phone + 4 docking viewports + 2 save-failure + 1 banner placement + 1 bundle import) |
| `npx playwright test studio-touch-gestures studio-pane-budget studio_mobile_check` | **77/79** |
| `npx playwright test studio-quality-sweep` | **34/35** |
| `npx jest src/app/studio/studio-page src/app/studio/shared/ai-assistant` | **32 passed** |
| `npx jest src/app/studio/synth-classes src/app/studio/studio-view.guard` | **66 passed** |
| `npx ng build` | **0 errors** (bundle-budget warning pre-existing) |
| Rendered captures (real Chromium, fonts installed) | `artifacts/studio-phone-portrait{,-sheet,-assistant}.png`, `…-phone-save-banner.png`, `…-landscape.png`, `…-desktop{,-assistant,-save-banner}.png` |
| Measured bar heights vs tokens | phone 72/68 = token 72/68; landscape 48/44 = 48/44 (was 72/68); desktop 64/57 (transport token 56 → 57) |

The three outstanding e2e failures are **pre-existing on this host**, and were
attributed by reverting the only classic-shell-affecting file in the pass
(`ai-assistant.component.css`) and re-running: identical numbers, identical
failures.

### 15.3 Known limitations

- ~~**The pre-existing failures are font-metric artefacts of this container.** The
  app pulls Inter from Google Fonts; with no network the DejaVu fallback renders
  wider, so `.comp-topbar-right` overflows 1280px, the shell-height ratio shifts,
  and the classic project menu no longer fits 390px of landscape height. Fixing
  those means either loading the real webfont or re-tuning the classic shell's
  desktop top bar — out of scope for this pass.~~ **Closed 2026-12-24 (§70).**
  With Google Fonts blocked in preview Chromium, `.comp-topbar-right` had a
  1–2 px horizontal scroll from the AI button's LED ring and notification pip,
  and the project menu ended below the viewport at 740×360 (368 > 360) and
  667×375 (383 > 375). The AI ring/pip now sit inside a 3 px cluster padding,
  and the project menu caps at `calc(100dvh - 160px)` so it scrolls internally
  and stays inside every tested viewport. Web fonts are still external, but the
  fallback layout now fits without page overflow.
- ~~**The landscape-phone rail labels are still word-clipped at the right edge.**~~
  **Closed 2026-12-24 (§55).** The two scrolling landscape-phone top-bar rows
  (transport and context tools) now fade only the edge that still hides more
  controls, and clear the fade when the row is scrolled to that end. The mode
  rail is hidden at this tier.
- ~~**`advanced-synth.ts` and `subtractive-synth.ts` are unreferenced** — 0 refs
  repo-wide while all five sibling voices are used and covered by
  `synth-classes.spec.ts`. They are not duplicates of any live file (6-gram
  overlap 4.9% vs 8.3% between live siblings), so they were **left in place**
  rather than deleted under "keep all current components".~~ **Closed
  2026-12-24 (§69).** Code verification found the legacy synth stack and
  `synth-classes.spec.ts` are already gone (removed in `1652faa5`), with no
  `advanced-synth` or `subtractive-synth` files or references left. The stale
  comment in `audio-engine.service.ts` that still named that spec is updated.
- ~~**Safe-area insets read as 0** on desktop Chromium: their binding is asserted,
  not their effect, and no notched device was emulated.~~ **Closed 2026-12-24
  (§71).** Verified with CDP `Emulation.setSafeAreaInsetsOverride` in Chromium
  158 and pinned by a browser test; no physical notched device was used.

## 16. Tenth pass — a guarded "New project" on the composed page

### 16.1 What changed

- **`/studio` can finally start a new session.** It was the last lifecycle action
  the classic shell had and the composed page did not: the Project panel could
  open, import and refresh local sets, but never clear the session. The panel now
  carries **New project** beside **Import bundle** and **Refresh**.
- **Two guards, because this is the one destructive action on the surface.**
  Consent first — `InteractionDialogService.confirm` with `tone: "danger"`, the
  same affordance the import flow uses, and a message that changes with the
  state (an unsaved session is told where its copy goes). Then a copy: a dirty
  session is written to Local Sets *before* it is replaced, so "new project" is
  never the place an idea disappears; the panel list is refreshed so the copy is
  visible immediately.
- **The reset is split across the two owners, in the only order that works.**
  `MusicManagerService.newProject()` owns the track graph;
  `ProjectWorkspaceService.startFreshProject()` owns metadata, signatures and
  autosave bookkeeping, and it snapshots the *current* track graph when it runs.
  So the graph is cleared first and the workspace second, or the fresh session
  would be stamped with a signature of the session being replaced.
- **History is cut after both.** `newProject()` runs through the command stack,
  so undoing the reset would otherwise restore the previous project's tracks into
  the new one. `history.clear()` runs last, and the e2e test asserts
  `canUndo()` is false once the fresh session is up.

### 16.2 Evidence

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **21/21** (1 new: consent, cancel, reset, undo, Local Sets copy) |
| `npx jest src/app/studio/studio-page` | **26 passed** |
| `npx tsc --noEmit` / `npx ng build` | **0 errors** (bundle-budget warning pre-existing) |
| Rendered captures | `artifacts/studio-project-panel-new.png`, `…-new-project-dialog.png`, `…-phone-project-new.png` |

The e2e test drives the real thing rather than a mock: it builds a named
three-track session, cancels the first confirmation (asserting the tracks and
name are untouched), confirms the second, and then proves three separate
outcomes — the fresh pair is `Piano`/`Drums`, the top bar reads `Untitled
Project`, Undo is empty, and `Doomed Session` is still listed in Local Sets.

### 16.3 Environment note (this container, not the product)

The restored runner had **no system fonts and no fontconfig**, and Chromium died
with `FATAL: SkFontMgr_FontConfigInterface.cpp:163 Not implemented` on *every*
route — which reads in Playwright as `Target page, context or browser has been
closed`, i.e. exactly like a product failure. `npx playwright install-deps`
cannot run here (`sudo: no new privileges`). Working setup, repeatable without
root:

```bash
# missing shared libs, extracted from Ubuntu debs into a private tree
python3 … # fetch libnspr4 libnss3 libasound2 libatk* libatspi libX* libxkbcommon0
dpkg-deb -x <deb> ~/.pwlibs && export LD_LIBRARY_PATH=~/.pwlibs/usr/lib/x86_64-linux-gnu
# fonts + a config, since /etc/fonts does not exist at all
dpkg-deb -x fonts-dejavu-core_*.deb ~/.local/fontpkg  # → ~/.local/share/fonts
export FONTCONFIG_FILE=~/.config/fontconfig/fonts.conf
```

Both variables must be set for any browser-driven check in this VM.

## 17. Eleventh pass — what a fresh session is told

### 17.1 What changed

- **A nudge for the session that has lanes but nothing on them.** The
  arrangement view already ships an empty-state card ("Your canvas is ready. Make
  the first move."), but it renders only when `tracks().length === 0` — and a
  fresh project starts with Piano + Drums, so the exact moment "New project"
  lands on was the one moment with no guidance at all. The page now hosts a
  compact `.session-hint` over the empty canvas: what to do, one real action
  (AI Produce), and Dismiss.
- **It leaves on its own.** The computed condition is "no clips on any track",
  so the first clip removes it — no dismissal needed, and it never becomes
  furniture. Dismissal is remembered for the session, and reset by `newProject()`
  because a new canvas is exactly where the cue belongs again.
- **Absolute, not a flex child.** A bar here would shorten the flex column that
  every panel's docking maths measures against — the same bug class fixed in
  §15 — so it overlays the canvas instead, at the tools tier (below the sheets
  and their scrim, so it can never sit on top of a panel the user just opened).
- **Its action is the page's existing routing, not a new one.**
  `onRequestView('ai-produce')` opens the AI Produce overlay, which is also what
  the arrangement view's own card emits — one path, verified in the browser.

### 17.2 Evidence

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **23/23** (2 new) |
| `npx jest src/app/studio/studio-page` | **27 passed** (1 new contract test) |
| `npx tsc --noEmit` / `npx ng build` | **0 errors** (bundle-budget warning pre-existing) |
| Rendered captures | `artifacts/studio-empty-session-hint.png`, `…-phone-empty-session-hint.png` |

The e2e coverage drives the whole life of the cue: it appears on an empty
session, **Generate with AI really opens `app-ai-produce`** (then closes back to
the hint), the first clip removes it without a dismissal, a new project brings it
back, and Dismiss then sticks. The phone test measures the box against the
viewport and the transport, plus the 48px floor on both stacked actions.

### 17.3 Two contract tests had to be corrected, not just satisfied

Adding CSS here broke two assertions in `studio-page.styles.spec.ts`, and both
were **tests that had quietly encoded an accident**:

- The phone-block assertion matched the *first* `@media (max-width: 768px),
  (pointer: coarse)` block with a non-greedy regex. A second phone block (the
  nudge's) took that slot, so the test was pinning source order rather than the
  chrome. It now selects the block that actually styles `.panel-close`.
- `expect(css).not.toContain("z-index: var(--studio-z-tools)")` was a whole-file
  prohibition standing in for "the panels are not on the tools tier". The nudge
  belongs on that tier on purpose, so the assertion now checks each panel's own
  block and *separately* pins the nudge to the tools tier — the same intent,
  stated where it applies.

## 18. Twelfth pass — one navigation for every Studio surface

### 18.1 What was wrong

`/studio` could reach **ten** of the Studio's twenty-two surfaces. The other
twelve — Session, Drum Machine, Channel Rack, Vocal Suite, DJ Booth, Performance,
Mastering, Sound Pads, Chords, Score, Sample Library, Performer — had no
navigation entry anywhere on the page. Four of them were reachable by typing a
`?view=` deep link and letting the guard bounce it to the classic shell, which is
not navigation.

The cause was structural rather than a missing button: the canonical list
(`allStudioViews` / `studioWorkflowCategories`) lived as **private members of the
classic component**. The page could not see it, so its tool panel had been
hand-written into a five-item subset, and every surface added to the shell after
that subset was written became invisible on `/studio`.

### 18.2 What changed

- **One catalogue, two shells.** `src/app/studio/studio-surfaces.ts` now owns the
  surface list: ids, labels, icons, descriptions, and the five workflow groups
  (Create & Jam, Song Builder, Mix & Polish, Sounds & Packs, More Tools). The
  classic shell's `studioWorkflowCategories`, `allStudioViews`, `StudioView` and
  `isStudioView` are all derived from it — its 69 tests unchanged.
- **Every surface has a row.** The page's Tools panel renders the catalogue, so
  the list cannot be a subset by construction. Each row states its destination in
  its accessible name, and rows that leave the page carry an `open_in_new` badge
  and the words "in the classic studio".
- **Four honest destination kinds**, held to exhaustiveness by
  `Record<StudioSurfaceId, SurfaceTarget>`: `mode` (Arrange, Keys, Mix, Create —
  the page's own workspaces), `tool` (Synthesizer, Plugin Store, Sampler, Sound
  Browser, AI Producer — full-surface overlays), `rack` (Effects Rack, which the
  page already hosted as its own overlay) and `route` (the twelve the classic
  shell renders). Nothing pretends to be in-page when it is not.
- **The current location is marked** with `aria-current="true"` and a persistent
  accent, so the list doubles as a "where am I".

### 18.3 Evidence

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **26/26** (3 new) |
| `npx jest studio-surfaces + studio-page + studio.component` | **100 passed** (4 new) |
| `npx tsc --noEmit` / `npx ng build` | **0 errors** (bundle-budget warning pre-existing) |
| Rendered captures | `artifacts/studio-surface-nav.png`, `…-phone-surface-nav.png` |

The new e2e test **iterates the catalogue in the test itself** — a row count of
22, and for each surface its exact accessible label — then exercises one of each
kind: Mixer switches the workspace and comes back marked `aria-current`, Plugin
Store opens its overlay, Effects Rack opens the rack, and Drum Machine lands on
`/studio-classic?view=drum-machine` with `app-drum-machine` actually rendered. The
phone test proves the sheet scrolls (22 rows cannot fit 70dvh) and that a row
below the fold still taps at ≥44px.

### 18.4 Two defects found by looking at it

- **The 2-column grid truncated the labels.** "Quick Recorder", "Channel Rack",
  "Performance" and "Session View" all rendered as `Quick Recor…` / `Channel …`:
  a ~165px cell minus icon, gaps and badge leaves ~90px for text. Surfaces are
  now one per row; the Workspace actions stay paired.
- **A catalogue test caught nothing yet, by design.** `studio-surfaces.spec.ts`
  reads `studio.component.html` and asserts the catalogue equals the set of
  `*ngSwitchCase` views, so the *next* view added to the shell without a catalogue
  entry fails a unit test instead of shipping unreachable. That is the regression
  this pass exists to prevent, pinned.

## 19. Thirteenth pass — the boot bundle, measured

### 19.1 Measurement first

`ng build --verbose --stats-json`, then attributing every byte of every initial
output to its input, rather than guessing at imports. Baseline:

| | before | after |
| --- | --- | --- |
| Initial total (raw) | **2.03 MB** (278.36 kB over budget) | **1.70 MB** (budget met, no warning) |
| Initial (est. transfer) | 495.94 kB | **427.07 kB** |
| `styles` bundle | 269.62 kB | **198.45 kB** |

Attribution showed the weight was app code, not the framework: 1,185 kB of
`src/app` in the initial graph, against 415 kB of `@angular/*`. Two causes, both
addressed:

- **`animate.css` was linked in full (69.8 kB of keyframes) for exactly two class
  names.** `grep animate__` across the app found two usages, both
  `animate__animated animate__fadeIn` (knowledge base, mastering suite). The
  library is replaced by `src/animate-essentials.css`, containing animate.css's
  own declarations for those two classes *and* its `prefers-reduced-motion` rule,
  so the rendered result is unchanged.
- **The shell eagerly bundled two components that cannot render at boot.** The
  assistant lives inside a drawer that only exists once
  `uiService.isChatbotOpen()`, and the advisor is a floating action button. Both
  are now `@defer` blocks — `on immediate` for the assistant (its drawer is
  already open when the block exists) with a `role="status"` placeholder,
  `on idle` for the advisor. The assistant moved to its own 188.53 kB chunk and
  the advisor to 9.67 kB; neither is fetched until it can be seen.

### 19.2 What was deliberately not done

The remaining 1.70 MB is **architectural, not waste**: the shell injects
`AiService`, the audio engine and the TV services directly (21 `inject()` calls in
`AppComponent`), so their code is genuinely needed at boot for lifecycle alerts,
autosave and cross-route playback. Cutting further means deferring *services*, not
components — a behavioural change with its own risks, and a separate decision.

`socket.io-client` (~40 kB, in initial via `SocialNetworkingService`) was also
left alone: making `io()` a dynamic import rewrites connection lifecycle code for
a small share of the gap, and the budget is met without it.

### 19.3 Verification

| Check | Result |
| --- | --- |
| `npx ng build` | **0 errors, 0 warnings** (bundle budget now met — first time this session) |
| `npx playwright test studio-new-page` | **26/26** |
| `npx playwright test chatbot-launch-anomaly` | **passed** (the deferred assistant still opens and responds) |
| `npx playwright test verify_boot` | 3/4 — the failing one fails **identically with the change reverted** (`git checkout` + rerun), so it is pre-existing in this container: it forges a beat through the audio engine and this box has no audio device |

The honest caveat: the `@defer` path is exercised in a dev build under
Playwright, where the deferred chunk is served locally in milliseconds. A cold
production fetch of the assistant chunk is a new network round trip on first open
— invisible on a warm cache, noticeable on a poor connection for that one
interaction. That is the trade for 260 kB off boot.

## 20. Fourteenth pass — the palette learns every surface

### 20.1 What was missing

The command palette (⌘/Ctrl-K) is the one way into the Studio from anywhere in the
app, and it could reach **7 of the 22** surfaces: the ones that happen to live in
`WORKSPACE_REGISTRY` as "Open X". The other fifteen — channel rack, arrangement,
audio recorder, effects rack, sampler, score, session, sound pads, chord editor,
performer, plugin store, sound browser, sample library, synthesizer, AI produce —
were not in it at all. "Open the channel rack" meant opening the Studio, opening
Tools, and scrolling.

### 20.2 What changed

- **One action per surface, generated from the catalogue.** A root
  `StudioSurfaceCommandsService` registers them as `Studio: <label>` with the
  surface's description as the subtitle and the surface id as a search keyword, so
  "piano roll", "piano-roll" and "studio" all find it.
- **No new routing contract.** Each action navigates the app's existing
  `?view=` route: the studio page switches mode for the four it hosts, and its
  guard forwards the rest to the classic shell. Nothing is imported into the
  palette, and the bundle moved by 1.15 kB.
- **Only what was missing.** `studioSurfacesNotIn()` filters the catalogue against
  the registry's modes, so the seven surfaces the palette already offered are not
  listed twice. A unit test asserts both directions against the real
  `WORKSPACE_REGISTRY`: nothing duplicated, nothing lost, and the gap was real
  (>6 surfaces added).
- **Palette rows now carry `data-action-id`.** Counting rows in a test previously
  meant matching rendered text; the id is stable, and it is also the hook
  telemetry would need.

### 20.3 A routing bug this uncovered

Choosing a surface that the page does not host, **while already in the Studio**,
changed the URL to `/studio?view=channel-rack` and nothing else. Angular does not
re-run a `canActivate` guard for query-param-only changes by default, so
`studioViewGuard` — the thing that forwards legacy views to the classic shell —
never ran. The route now sets
`runGuardsAndResolvers: 'paramsOrQueryParamsChange'`, which fixes the class rather than the caller: any
in-app link to `/studio?view=<unhosted>` now lands where it should, not just the
palette's.

### 20.4 Verification

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **27/27** (1 new) |
| `npx jest studio-surfaces + command-palette + app.component + integrations` | **56 passed** |
| `npx ng build` | **0 errors, 0 warnings**; initial 1.70 MB (budget still met) |
| Rendered capture | `artifacts/studio-palette-surfaces.png` |

The e2e drives both destination kinds: `Studio: Channel Rack` → 
`/studio-classic?view=channel-rack` with `app-channel-rack` rendered, and
`Studio: Arrangement` from inside Mix → `/studio?view=arrangement` with the page
on Arrange. It then asserts the three registry-covered surfaces have **zero**
`Studio:` rows, which is the dedupe holding from the outside.

---

## 21. Fifteenth pass — one set of keys, and an Escape that reaches the top layer

### 21.1 Escape stopped at the slide-overs

The composed page treated Escape as "tap the scrim": one handler, `closePanels()`.
But the scrim only exists for the docked slide-overs. Four *full-surface* editors
cover the whole workspace instead — the Advanced Tools surfaces (synth, plugins,
sampler, sound browser, AI Produce), the FX rack, the automation curve editor and
version history — and none of them answered to Escape at all. Their only exit was
a `Close` button in the far corner of the viewport, which is exactly the small,
far target the scrim exists to spare you.

`dismissTopOverlay()` now exists on the page and dismisses **one layer per press,
innermost first**, mirroring the classic shell's ordered dismissal: the workspace
overlay (they are mutually exclusive, since `openTool` / `openFxRack` /
`openBezierEditor` each close the others), then the docked panels. With nothing
open it returns `false` and Escape does not navigate away.

### 21.2 The page answered no keyboard shortcuts at all

Ctrl/Cmd-K opened the palette from anywhere, but the keys that matter *inside* a
studio — save, export, undo, redo, assistant — only worked in the classic shell.
The same app therefore had two different keyboards depending on which studio the
route happened to open. The page now answers the shell's vocabulary:

| Keys | Action |
| --- | --- |
| `⌘/Ctrl + S` | Save, with a snackbar confirmation (`retrySave`) |
| `⌘/Ctrl + E` | Open the Export workspace |
| `⌘/Ctrl + Z` / `⇧⌘Z` | Undo / redo through the shared `HistoryService` |
| `⌘/Ctrl + I` | Toggle the Compose Assistant |
| `Escape` | Dismiss the top overlay (§21.1) |

Three rules keep them from eating the platform or a neighbour:

- **Modifier required.** The piano roll already binds bare `d`/`s`/`e` to its
  Draw/Select/Erase tools, which is why the page only claims the `Ctrl`/`Meta`
  forms of those letters.
- **Yields to text editing.** A `closest('input, textarea, select,
  [contenteditable]')` guard keeps `⌘E` as "end of line" inside the project-name
  field instead of switching workspace under the caret.
- **Yields to whoever handled it first.** `event.defaultPrevented` is checked
  before acting, and `event.repeat`/`isComposing` are ignored, so a child that
  consumed the key (piano-roll `⌘A`, IME composition) wins.

### 21.3 Verification

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **29/29** (2 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB (budget still met) |

The new e2e drives the layers from the outside: Advanced Tools → Synthesizer
opens the overlay, the first Escape closes the overlay, the next closes the
drawer it came from, and a third leaves the route and workspace untouched. The
shortcut spec asserts `⌘E` reaches the Export workspace, `⌘I` opens the assistant
and Escape dismisses it, and `⌘E` inside the project-name field changes nothing.

**Environment note:** the restored container had lost the Playwright browser's
shared libraries and `apt-get download` could not fetch them again, so the run
used the previously unpacked prefix directly:
`LD_LIBRARY_PATH=~/.pwlibs/usr/lib/x86_64-linux-gnu npx playwright test …`
(`scripts/setup-e2e-browser-libs.sh` now expects `<prefix>/root/usr/lib/...`;
point `PW_LIBS_PREFIX` at a fresh directory when network is available).

---

## 22. Sixteenth pass — the transport keys the page never had, and a list of them

### 22.1 Space / R / M only worked next door

The classic shell's transport shortcuts do not live in the shell at all — they
live in `TransportBarComponent`, which binds a `document:keydown` for
`Space` (play/pause), `R` (record) and `M` (metronome). The composed page draws
its **own** footer transport and never instantiates that component, so on
`/studio` those three keys did nothing while the same keys started a take on
`/studio-classic`. The shell's help popover advertised them regardless, which is
the worse half of the defect: a shortcut list that lies.

The page now answers them, with the shell's own safety rules ported over rather
than reinvented:

- **Space yields to a focused control.** The browser activates a button natively
  on Space, and `preventDefault()` does not stop propagation — so claiming it
  there would fire Play twice. `BUTTON` / `A` / `SELECT` / `[tabindex]` /
  `role="button"` targets keep the key.
- **Space stops a take rather than layering playback on it** — playing or
  recording, the press stops the transport; otherwise it starts playback (which
  resumes the AudioContext inside the gesture, as the buttons do).
- **Bare letters never fire while typing**, and a modal (`[role="dialog"]`,
  `app-interaction-dialog`) owns the keyboard while it is up.

### 22.2 Nothing told you any of this

The page answered eleven keys and showed none of them. There is now a
`Shortcuts` button in the top bar (and `?`), opening a cheat sheet that lists
**exactly** what the page answers: Space/R/M, ⌘S/⌘E/⌘Z/⇧⌘Z/⌘I, ⌘K, `?`, `Esc`.

![The cheat sheet on desktop](../artifacts/studio-shortcuts-desktop.png)

It is a dialog over everything — including the full-surface editors — so it is
also the **first** layer `dismissTopOverlay()` takes back: with a panel open,
one Escape closes the sheet and leaves the panel alone; the next closes the
panel. The scrim is the same tap-to-dismiss the panels use.

Honest semantics: it is announced as a non-modal dialog, gets focus on open
(`tabindex="-1"` + `autofocus`) so a screen reader reads it, and does not trap
Tab — matching the shell's popover, and not claiming `aria-modal` for behaviour
that does not exist.

### 22.3 Verification

| Check | Result |
| --- | --- |
| `npx playwright test studio-new-page` | **31/31** (2 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB (unchanged — 428.2 kB est. transfer) |
| Rendered captures | `artifacts/studio-shortcuts-desktop.png` (1440×900), `artifacts/studio-shortcuts-phone.png` (390×844) |

The transport spec asserts `M`/`m` toggles the metronome's pressed state, that
Space on a focused `Loop` button activates the button and **not** the transport,
and that typing `m` in the project-name field leaves the click track alone. The
cheat-sheet spec asserts eleven rows (the three transport keys among them), the
scrim tap, `?` as the second way in, and the layer order: Escape closes the
sheet with the Tools drawer still open behind it.

---

## 23. Seventeenth pass — Space where the user's focus actually is

### 23.1 The key was dead on every canvas

Pass 22 ported the shell's Space guard verbatim: yield to `BUTTON`, `A`,
`SELECT`, `[tabindex]`, `role="button"`. The `[tabindex]` clause is a
shell-wide approximation, and on this page it inverted the fix it was meant to
protect. The piano-roll grid is `tabindex="0"` and handles Space for cell
preview; the arrangement's timeline host, the mixer and the inspector's
scrollers are focusable without ever using the key. So after clicking anywhere
in the workspace, Space stopped starting playback — the transport key only
worked while focus sat on `<body>`.

The rule now yields to the controls that **consume** the key — `button`,
`a[href]`, `select`, `summary`, and the `role="button|switch|checkbox|radio|
tab|menuitem|option"` set that activates on Space — and not to focusability
itself. Grids that legitimately own Space were already safe for a different
reason: they call `preventDefault()`, the page checks `event.defaultPrevented`
before acting, and the child handler runs first in the bubble phase.

It also now matches on `closest()`, not `tagName`: the real event target inside
a button is usually the `<span>` holding the icon or label, which the old
`tagName` check read as "not a control" — the second way Space could double-fire
Play.

### 23.2 Verification

| Check | Result |
| --- | --- |
| `npx jest space-key-owner` | **4 passed** |
| `npx playwright test studio-new-page` | **32/32** (1 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The rule lives in `studio-page/space-key-owner.ts` as a pure function precisely
so both failure directions can be pinned without booting the page: a focused
`<button>`, `<a href>`, `<select>`, `<summary>` or Space-activating `role` keeps
the key (including a `<span>` *inside* a button), while a plain `tabindex` div,
a `tabindex="-1"` host and an unadorned span do not. The e2e proves the wiring:
Space on an injected `tabindex="0"` probe starts and stops the transport, and
Space on the piano-roll grid previews its cell without also starting playback —
the grid's own `preventDefault()` still wins.

---

## 24. Eighteenth pass — transport toggles that survive a reload

### 24.1 Both were session-only signals

`metronomeEnabled`, `playbackLoopEnabled` and the loop region lived in
`AudioEngineService` as plain signals with no storage behind them, so every
reload silently reset them. "Off" is not a neutral default here: the click is
something an artist turns on deliberately at the top of a session, and losing it
to a refresh is the app forgetting a decision.

The engine now stores them under one versioned record
(`smuve_studio_transport_prefs`), restored in its constructor **before** the
audio graph is built and the first tick runs — a toggle restored after playback
starts is a toggle that did nothing. The choice of location is the whole point:
the classic shell and the composed page both drive these two signals, so
persisting at either call site would leave the other one resetting.

### 24.2 Written at the mutation, not on a scheduler tick

The first implementation wrote through an `effect()`, which looked tidier and
was wrong: an effect runs after the change is scheduled, so a reload in the same
tick loses the last toggle. The e2e caught it — metronome persisted, loop did
not — because the two were flipped and then reloaded without a pause between.
The write now happens at the mutation:

- `audioEngine.toggleMetronome()`
- `audioEngine.togglePlaybackLoop(enabled?)` — new, because both studios used to
  `update()` the signal in place; one place that changes it is one place that has
  to store it
- `audioEngine.setPlaybackLoop(null, null)` — clearing a region also turns the
  loop off, so it stores too

The record itself is a pure pair (`services/transport-prefs.ts`: parse +
serialise) so the format is testable without an `AudioContext`, and a corrupt or
hand-edited record degrades to the defaults instead of throwing inside a
constructor that builds the whole master chain. The loop region is
all-or-nothing: a start without an end is not a region, and keeping half of one
would leave the transport looping something nobody set.

### 24.3 Verification

| Check | Result |
| --- | --- |
| `npx jest transport-prefs + audio-engine + transport-bar + piano-roll` | **136 passed** (5 new) |
| `npx playwright test studio-new-page` | **33/33** (1 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The e2e is the honest proof: turn the metronome on with `M`, click Loop, reload,
assert both still read `aria-pressed="true"`; then turn both **off**, reload, and
assert they stay off — a store that only ever accumulates "on" would pass the
first half. The unit spec pins the parse/serialise rules: unreadable records,
wrong field types (keeping the valid neighbours), a half or inverted region, and
fractional steps normalised to whole ones.

---

## 25. Nineteenth pass — the recorder's input, remembered and fallible

### 25.1 Three faults in one control

The Create workspace's input picker looked finished — device list, refresh,
channel readout, meters — and had three separate problems:

1. **The choice was forgotten on every reload.** `selectedInputId` was a plain
   signal, so an artist who records through an interface reselected it after
   every refresh.
2. **Choosing a device was a one-way door.** Options were rendered *from* the
   device list, and "Default microphone" only existed when the list was empty —
   so with two inputs listed there was no way back to the system default.
3. **A remembered device that vanished produced the wrong diagnosis.** Capture
   constrained `{ exact: selectedId }`; if the interface was unplugged (or claimed
   by another app) after selection, `getUserMedia` rejected with
   `OverconstrainedError` and the banner said "Could not access microphone" —
   while a perfectly good microphone was connected and nobody had selected it.

### 25.2 What it does now

The input is stored (`smuve_studio_input_device`) and treated as a **preference,
not a reference**: `resolveInputDeviceId()` only applies a stored id that the
browser actually enumerated this session. When the device is missing the
selection falls back to the system default and the stored id is **kept**, so
plugging the interface back in (and hitting refresh) restores the choice instead
of silently resetting it. "Default microphone" is always the first option, and
choosing it clears the stored preference.

Capture now opens through `openInputStream()`, which retries once with the
default device when the selected one has gone away, clears the stale selection,
and says so — *"That microphone isn't connected — recording from the default
input"* — instead of failing with a message about permissions.

A second, subtler bug surfaced while testing this: after a reload the restored
id was written into the `<select>` in the same change-detection pass that created
the options, and a `value` set before the matching `<option>` exists is discarded
by the browser. The select fell back to "Default" with the preference intact and
no error anywhere. Each option now carries `[selected]`, which is applied when
the option is created rather than when the container is bound.

### 25.3 Verification

| Check | Result |
| --- | --- |
| `npx jest audio-recorder-view + input-device-prefs` | **37 passed** (2 new) |
| `npx playwright test studio-new-page` | **34/34** (1 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The e2e fakes `enumerateDevices` with two inputs: pick the second, reload, the
select still shows it; then re-enumerate with that device missing, reload, and
the select falls back to "Default" **while the stored preference survives**;
choosing "Default microphone" then clears it. The unit spec pins the two rules —
garbage/blank records are ignored, and an id is never returned unless it is in
the available list.

---

## 26. Twentieth pass — one banner for two opposite problems

### 26.1 "Then tap REC again" could not work

The recorder showed one banner for every microphone failure: *"Enable mic
permission in your browser settings, then tap REC again."* That sentence is
wrong in both states it has to serve:

- **Dismissed prompt.** Nothing is blocked yet, so there is nothing to change in
  settings; the next tap re-prompts and the artist only has to answer it.
- **Hard block.** Chrome will not prompt again for that origin. Tapping REC
  returns `NotAllowedError` instantly, so "tap REC again" is advice that cannot
  succeed — and the actual fix (site settings, then reload) is never named.

Both arrive as the same `NotAllowedError`, which is why the banner guessed. The
browser knows the difference and will say so: `navigator.permissions.query({
name: "microphone" })` returns `prompt` or `denied`, and the app already has a
`PermissionService` that reads it.

### 26.2 What it does now

The recorder reads the app-wide permission store instead of inventing state, and
the copy is a pure function of it (`mic-permission.ts`):

| Browser state | Headline | What it tells you |
| --- | --- | --- |
| `denied` | Microphone blocked for this site | Will not prompt again; address-bar site settings → Microphone → Allow → reload |
| `prompt` | Microphone permission needed | The request was dismissed; tap REC and choose Allow |
| `unknown` | Microphone unavailable | This browser reports no state; ask again, then check site settings |

After a failed request the page re-reads the browser's verdict, so the banner is
never a guess. **Check again** re-reads it — the right action after clearing a
block, since firing another `getUserMedia` could not prompt and would only
produce the same error.

![The blocked-microphone banner](../artifacts/studio-mic-blocked.png)

Two smaller corrections came out of looking at it on screen:

- **One cause, one message.** The short red strip above the meters repeated the
  failure one line before the banner explained it. It now stays quiet while
  `permissionsDenied()` is set, and is left for the failures the banner does not
  cover (busy device, engine error).
- **The banner moved above the transport.** It used to sit under REC — the
  message explaining why the button had failed was below the button that failed.

### 26.3 Verification

| Check | Result |
| --- | --- |
| `npx jest audio-recorder-view` | **41 passed** (4 new) |
| `npx playwright test studio-new-page` | **35/35** (1 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The e2e fakes both layers: `permissions.query` reports `denied` while
`getUserMedia` rejects with `NotAllowedError`. The banner names the block, prints
all three recovery steps, offers **Check again**, and the inline strip is absent.
Flipping the fake to `granted` and pressing **Check again** clears the banner with
no further request; flipping to `prompt` and tapping REC produces the *other*
copy — one step, no mention of site settings.

---

## 27. Twenty-first pass — "Ready to record" with nothing to record from

### 27.1 The promise the machine could not keep

The recorder's status chip said **Ready to record** whenever it was idle,
including on a machine with no microphone at all. Enumeration returned an empty
list, nothing consulted it, and the first honest word arrived only after REC
failed. A picker also still offered "Default microphone" — an input that did not
exist.

The fix is mostly about *when* you know: `enumerateDevices()` is asynchronous, so
"no device" is also the state of every session's first frame, and flipping the
chip to "No input device" before the first answer would make every working
machine look broken for a moment. `inputDevicesKnown` now separates "not asked
yet" from "asked, and there are none".

### 27.2 What it shows

- Status chip: **No input device** instead of *Ready to record*.
- An amber notice under the input bar (not red — a missing device is a state to
  fix, not a failure) telling the artist to connect one and tap refresh.
- The input picker is disabled and reads **No input device**, so it cannot
  promise a choice that does not exist.
- It clears the moment enumeration finds something: plugging in and refreshing
  returns the chip to *Ready to record* with the device listed.

One interaction mattered more than the copy: a **blocked** microphone also hides
the device list, so "no microphone detected" would be the wrong diagnosis there.
The notice is suppressed while a permission problem is on screen — the permission
banner owns that case, and it says what to do about it.

![No input device](../artifacts/studio-recorder-no-input.png)

### 27.3 Verification

| Check | Result |
| --- | --- |
| `npx jest audio-recorder-view` | **41 passed** |
| `npx playwright test studio-new-page` | **36/36** (1 new) |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The e2e fakes `enumerateDevices` returning `[]`: the chip reads "No input device",
the notice is present with no recovery steps, and the picker is disabled and
labelled "No input device". It then adds a device in the fake, taps refresh, and
asserts the notice disappears, the chip returns to "Ready to record" and the
picker offers both options — the round trip, not just the empty state.

The permission spec from the previous pass also changed shape here: after
"Check again" clears a block *in this container* the correct banner is now the
no-input one, so those assertions are scoped to `.arv-banner-warn`.

---

## 28. Twenty-second pass — the first take that was actually recorded

### 28.1 Every mic test so far faked the microphone

The previous three passes proved the recorder's error paths, device preference
and permission copy — all against a faked `getUserMedia`. None of them touched
the thing the surface exists for. Chromium ships a synthetic input
(`--use-fake-device-for-media-stream`) that produces real PCM, so the capture
path can be driven end to end:

`getUserMedia` → `MediaRecorder` → IndexedDB → Recording Bank.

`tests/e2e/studio-recorder-capture.spec.ts` records a 2.5-second take and asserts
the artefacts rather than the status: the bank shows `1 take`, the row's meta
carries a real length (`00:02`/`00:03`), `saved on device`, and its player `src`
is a `blob:` URL built from captured bytes. A second spec reloads and asserts the
take comes back with the *same* meta — restored takes once read `00:00` because
only the blob had been stored.

### 28.2 Recording for real immediately found a dead readout

The transport's channel readout said **CHANNELS N/A** — while recording. The
cause is a `computed` reading a plain field:

```ts
inputChannelLabel = computed(() =>
  this.currentStream?.getAudioTracks()[0]?.getSettings?.().channelCount);
```

`currentStream` was a normal property, so the computed evaluated once (stream
still `null`), cached "N/A", and never recomputed when the stream arrived. Signals
only invalidate on signal reads. `currentStream` is now a `signal<MediaStream |
null>`, and the readout goes **N/A → 2 CH · STEREO** as the take starts.

That is the kind of defect a faked `getUserMedia` hides completely: the fake
returns whatever the test says, so the label looks correct in a spec and wrong in
the app.

![A captured take in the bank](../artifacts/studio-take-captured.png)

### 28.3 Verification

| Check | Result |
| --- | --- |
| `npx playwright test studio-recorder-capture` | **2/2** (new file) |
| `npx playwright test studio-new-page` | **36/36** |
| `npx jest audio-recorder-view` | **41 passed** |
| `npm run build` | **0 errors, 0 warnings**; initial 1.70 MB |

The two suites now divide by subject: `studio-new-page` owns the permission and
device-availability copy with fakes; `studio-recorder-capture` owns the capture
itself with a real stream. The capture spec also asserts the channel readout
starts at "N/A" and reports a count while the stream is live, which is the
regression test for §28.2.

---

## 29. Twenty-third pass — the live-performance controls that never reached the sound

This pass started from the Performer rack and followed every control on it into
the engine. Four of the rack's five advertised "assist" features were decorative:
they flipped a signal that no playback path ever read. The rack's four synthesis
knobs had the companion defect from §10 — a hard-coded `[value]` that wrote to
the graph and never read anything back.

### 29.1 Phase A — the Live Engine

| Defect | Evidence | Repair |
| --- | --- | --- |
| **SMART CHORDS did nothing.** `smartChords` was set by the toggle, and `generateSmartChord()` existed — with **zero callers**. Pressing a key played one note whatever the toggle said. | `grep generateSmartChord` returned only its declaration. | `triggerNoteStart` builds the chord from the held root, triggers every tone, and records the tones per key so `triggerNoteEnd` releases all of them. |
| **Chord quality ignored the scale.** `generateSmartChord` bound `const _scale = this.currentScale()` and then returned `[0, 4, 7]` — always a major triad. | unused binding + fixed intervals | Quality follows the selected scale: major/pentatonic → `0-4-7`, minor/blues → `0-3-7`. |
| **SCALE LOCK did nothing — and shipped ON.** `scaleLock` defaulted to `true` and was never read, so the toggle showed engaged while every chromatic note sounded. | declaration + template toggle only | `triggerNoteStart` snaps through `snapToScale()` (nearest degree, ties resolve downward). Default is now `false`, matching the toggle's real (previously silent) behaviour and every sibling scale-lock default in the app. |
| **The Scale dropdown relabelled only the dropdown.** `setScale()` set `scaleMode` but never `currentScale`, which stayed C major forever. | code audit | `setScale()` validates the mode (unknown → the shipped default), stores it, and installs its semitone map. |
| **NOTE REPEAT / ARP did nothing.** The transport toast promised "hold keys to retrigger" while `arpLoop`/`arpNotes` were never assigned and nothing read `arpeggiatorEnabled`. | `grep arpeggiatorEnabled` = declaration, toggle, read-out | A real arpeggiator: held chord tones are retriggered by one `setInterval` clocked from the project tempo and the chosen rate (`4n/8n/8t/16n`), walking `up` / `down` / `upDown` / `random`; key-up removes its tones and stops the clock when the last one lifts. |
| **CUT / RES / ATK / REL were pictures.** Template bound `[value]="20000"`, `"1"`, `"0.01"`, `"0.5"`; moving one changed the sound, then the knob redrew at its default. | template audit | The engine owns `cutoff`, `resonance`, `attack`, `release` signals, seeds them from the loaded preset (`applyPatchValues`), clamps and stores every move, and the rack binds them. |
| **Sampled instruments' ATK/REL were inert.** Envelope writes were gated on `preset.type === 'synth'`, so on the default Grand Piano the two knobs moved a stored value and no node. | code audit | Sampler patches now receive `set({ attack })` / `set({ release })`; synth patches keep the full envelope path. |
| **MIDI CC7 and CC10 were dead.** `handleMidiCC` routed CC7 to `updateParameter('volume')`, which had no `volume` branch, and CC10 was an explicit `break`. A controller's channel fader and pan knob did nothing. | code audit | CC7 drives the live output trim, CC10 a new `Tone.Panner` inserted between the filter and the output stage; both have signals and are clamped. |

### 29.2 Phase B — surfaces that failed silently or by keyboard

- **Sampler imports failed in the console only.** A file that failed to decode produced `console.warn`, nothing on screen, and a picker that had already closed. Failures are now collected and reported once (up to three names) through the snackbar, and a sampler engine that cannot start says so instead of leaving the drop silent. Two related bugs fell out: `return` inside the per-file loop abandoned the remaining files' import (now `break`, with the engine's own error on screen), and drag-and-drop required `file.type.startsWith('audio/')`, which is **empty** for many valid files dragged from a file manager — extension is now accepted as a fallback.
- **The MIDI-map import was mouse-only.** `<label role="button" tabindex="0">` wrapped a hidden file input with no key handler, so keyboard users could reach an import control that Enter and Space could not activate. It now forwards both keys to the input, and a `FileReader` failure reports "Could not read that MIDI map file" instead of leaving the notice blank.
- **The take chip nested an interactive control in a button.** A `<span role="button" tabindex="0">` delete affordance lived inside the chip `<button>` (the exact anti-pattern §10 recorded). The chip is now a `div role="button"` with keyboard activation and a **real** `<button>` for delete, with the button reset restored in CSS so the chip looks unchanged.

### 29.3 Phase C — the chord stamp stamped one chord

The Piano Roll's Chord Stamp tool read `getChordIntervals()` from
`selectedChordType`, and nothing ever rendered a control to change it: the tool
always inserted a **minor triad**. A chord-type picker now appears in the
secondary tool row while the stamp is active (Maj / Min / m7 / M7 / 7 / sus4 /
dim), bound through `ngModel` to the same signal the stamp reads.

### 29.4 Phase D — the input meter that stayed lit

`StudioRecordingEngineService.startLevelMonitoring()` scheduled a self-perpetuating
`requestAnimationFrame` loop. Its guard stopped the loop one frame after
teardown, but nothing cancelled the pending frame and, more visibly, `cleanup()`
never reset `inputLevel` — a stopped take advertised its last peak indefinitely.
The frame id is now tracked, `stopLevelMonitoring()` cancels it and zeroes the
meter, `startLevelMonitoring()` cannot stack a second loop, and teardown calls it
first.

### 29.5 Evidence

| Check | Result |
| --- | --- |
| `npm run build` (template/AOT gate, after the final edit) | **0 errors, 0 warnings**; 46.4 s; `performer-component` 182.42 kB, `piano-roll-component` 142.47 kB lazy |
| Affected suites, one run | **212 tests / 8 suites passed** — live-engine, performer, transport-bar, piano-roll, take-lane, hardware-connections, sampler, recording-engine |
| New live-engine coverage | 8 tests: preset-seeded read-out, stored parameter moves, sampler ATK/REL, whole-chord trigger + release, scale-derived quality + unknown-mode fallback, scale-lock snapping on/off, CC7/CC10, note-repeat retrigger and stop |
| New piano-roll coverage | chord picker renders all seven types and a `change` selects `maj7` → `[0, 4, 7, 11]` |
| Updated recording-engine coverage | teardown zeroes `inputLevel` and clears the pending frame |

The jsdom canvas/WebGL "not implemented" console noise in the piano-roll suite is
pre-existing and unrelated (the suite passes).

### 29.6 Known limitations

- **Nothing was auditioned by ear.** The sandbox has no audio device; smart-chord
  voicings, arp timing and the new pan stage are verified by graph-level unit
  assertions, not by listening. The arp clock is driven from
  `AudioEngineService.tempo`, so it follows tempo changes at the next tick rather
  than mid-interval.
- ~~**Browser coverage is limited to the live-performance surfaces.** Pass 24
  drove the Performer and Piano Roll at 1440×900, 1024×800, 390×844 and 360×640
  in the Cloud browser; the mixer, sampler import and MIDI-mapping screens still
  rely on jsdom coverage.~~ **Closed 2026-12-24 (§66).** `studio-quality-sweep`
  already drives the mixer and Sampler in Chromium at four viewports, and a new
  browser test covers the Performance pad MIDI mapping panel (open, edit, store).
- ~~**Scale Lock and Note Repeat ship off.** They now do what they say, but turning
  them on changes what a key press produces, so they remain opt-in; there is no
  persisted preference for either yet.~~ **Closed 2026-12-24 (§59).** Both still
  ship off with no saved record; toggling either now saves a local preference
  that a fresh engine restores on reload, and an invalid record falls back to
  off.
- **Note repeat is monophonic per tick** by design (one held tone per interval,
  selected by the pattern); a chord is arpeggiated, not restruck as a block.
- **CC7/CC10 affect the live instrument's own output**, not the project track
  fader; the track's channel strip remains the authoritative mix control.

### 29.7 Pass 24 — the live-performance surfaces in a real browser

The Cloud browser (Chromium, authenticated preview) was driven with Playwright at
1440×900, 1024×800, 390×844 and 360×640. Controls were operated through their
real DOM handlers; engine state was read from the Angular component with
`ng.getComponent(...)`.

| Check | Result |
| --- | --- |
| Performer mount readout (1440 / 390) | `CUT 2000, RES 1, ATK 0.01, REL 1` **before any gesture** — the 29.1 seed now runs from the constructor (`previewPatchReadout`), not only on a patch change |
| Performer toggles (desktop, real clicks) | Smart Chords, Scale Lock and Arp all report `aria-pressed="true"`; clicking Arp again returns the engine to `false` |
| Smart Chords + Scale Lock via the keyboard | A key press with a minor lock produced `C3, D#3, G3` at both 1440 and 390 — the chord quality follows the lock |
| Note Repeat (desktop, key held) | `8n` fired **3** retriggers in 750 ms and stayed at **3** after release |
| Performer layout, 1440 | 0 page overflow; the rack no longer clips the Scale cell (`scrollWidth = clientWidth = 1174`) |
| Performer layout, 390 / 360 | 0 page overflow; Rack & levels reveals CUT/RES/ATK/REL at 72×116, toggles are 44 px tall, and the Scale select is 73×44 fully inside both viewports |
| Chord picker, 390 | 7 options; a `maj7` stamp inserted `108,112,115,119` (`0,4,7,11`); picker 67×44, no overflow |
| Piano Roll tools, 360×640 | Picker present and hit-testable, but the classic shell gives the roll only 190 px here, so its lower edge starts below the surface fold and is reached by scrolling; no page overflow |

The pass found and fixed three layout defects:

1. **Pre-gesture preset readout.** The rack showed the raw default `CUT 20000`
   for Grand Piano Elite until the first key press; the mount seed described in
   29.1 only ran on a patch change. `previewPatchReadout()` is now called from
   `PerformerComponent`'s constructor.
2. **The Scale cell was clipped on desktop.** `.performer-rack` was `nowrap` with
   a hidden scrollbar, so at 1440 the 1367 px row cut off Scale Lock and the
   Scale select. The rack wraps to a second row at ≥1024 px.
3. **Phone touch targets.** The chord picker was 28 px tall and the Performer's
   Scale cell required horizontal panning. The picker is 44 px on phones, and the
   modes cell gets a phone width with a 44 px select, so all five controls fit
   without panning.

Verification after the fixes: `npm run build` **0 errors** (48.6 s), and the
`live-engine`, `performer` and `piano-roll` suites **108 tests / 3 suites passed**
(the pre-existing jsdom canvas noise is unchanged). Audio was still not
auditioned by ear.

## 30. Twenty-fourth pass — the notes the engine actually plays

### 30.1 Recording heard the key, not the performance

Smart Chords, Scale Lock and Note Repeat generate their notes inside
`LiveEngineService`. The performer, MIDI input and pad handlers each called
`recordLiveNote(actualMidi)` for the key that was pressed, so a take made with
Smart Chords on stored one note where the artist heard a chord, and a repeat
pattern stored only its first hit.

The engine now publishes every note it sounds on `noteEvents$`
(`LiveNoteEvent {type, midi, note, velocity, channel, atMs, source,
durationMs}`). Pitch is resolved once, after Scale Lock and chord generation.
The performer subscribes and feeds both `MusicManager.recordLiveNote` and
`PerformanceRecordingService.recordMidi` from that stream; the direct
key-press recording calls are gone, so a take cannot disagree with the sound.

### 30.2 Scale Lock only knew C

`snapToScale` built candidates from C, and the picker offered four modes, so a
guitarist in G minor got C minor. Scale Lock now has a root (0–11) plus the
seven church modes and harmonic minor; `generateSmartChord` stacks scale
thirds from the root's degree, so a chord carries the quality its mode implies
and is voiced within an octave. Ties resolve downward consistently.

### 30.3 The live rig travels with the set

`session.performance` now stores chord mode, Scale Lock and root, repeat rate /
pattern / latch / swing, octave and the piano-roll chord type. Saves read the
engine's live state directly (a transport-bar change is saved even if the
performer never touched it); restores apply it to manager and engine together.
Bundles without the block keep the current rig rather than resetting it.

### 30.4 Note Repeat grew up

Latch keeps the pattern running hands-free until repeat is switched off. Swing
delays every second interval, driven by a recursive timeout instead of a fixed
`setInterval` (the next delay depends on the step). Rate (1/4, 1/8, 1/8T, 1/16),
pattern (up/down/up-down/random) and a swing knob are on the Performer surface;
the phone rack is capped to a scrollable sheet so revealing it no longer hides
the keyboard.

### 30.5 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors**, 47.1 s |
| Affected suites | **199 tests / 4 suites passed** — live-engine, performer, piano-roll, project-workspace |
| Chord take (engine) | Smart Chords on C4 publishes `C4/E4/G4` (midi 60/64/67) with sources key/chord/chord, and releases every voice |
| Arp take (engine) | `8n` publishes 3 retriggers in 750 ms, all source `repeat`, each with a duration |
| Latch + swing | latched pattern keeps ticking after release and stops when repeat is off; 50% swing spaces ticks 312.5/187.5 ms at 120 BPM |
| Browser, 390 / 1440 | 12 scale roots, 10 modes, 4 rates, latch button; root select and latch visible at 1440, 0 page overflow |
| Browser, live capture | In G minor with Smart Chords, a C4 press recorded `60, 63, 67` to both the take service and the track; Repeat emitted `C4/D#4/G4` repeat events |
| Browser, phone rack | Opened rack is capped (272 px on a 591 px viewport), scrolls internally, keys stay present |

### 30.6 Still open

- ~~**Chord clips are still baked notes.**~~ **Closed 2026-12-24 (§45)** —
  every chord stamp path (piano roll, Studio chord stamp and Chord Editor)
  writes a chord object (`track.chordStamps`) with generated notes tagged by
  `chordId`; changing quality re-voices the chord in place, and deleting its
  notes removes the orphaned chord object with undo/redo.
- ~~**No offline-audio render.**~~ **Closed 2026-12-24 (§44)** — the browser
  e2e suite now renders an audible sawtooth patch on a real
  `OfflineAudioContext` and checks that closing its low-pass filter changes the
  measured high-frequency energy.
- ~~**Repeat still samples tempo per tick**~~ **Closed 2026-12-24 (§43)** —
  repeat is queued on the audio clock; velocity humanization shipped in §31.
- ~~**The onboarding card still overlays the surface on a phone**, and the
  classic shell can leave the Piano Roll ~190 px tall at 360×640.~~ **Closed
  2026-12-24 (§46)** — the onboarding lane is in normal flow, not a pointer
  overlay; on short portrait phones it is now one 58 px launch row and the
  coach is 54 px, so the Arrangement view grows from 200 px to 265 px. The
  Piano Roll header drops from 164 px to 115 px with one scrollable 44 px
  tool row, so the visible editing canvas grows from 103 px to 213 px with
  the coach (223 px in Beginner mode).

## 31. Twenty-fifth pass — Note Repeat stops sounding like a machine

### 31.1 What changed

- **Velocity humanization (opt-in).** `LiveEngineService.arpeggiatorHumanize`
  (0–0.5, default 0) varies each repeat hit by ±humanize around a downbeat
  accent (downbeats full, off-beats −8%), clamped to 0.05–1. At 0 the engine
  returns the held velocity bit-for-bit, so old takes and specs are unchanged.
  A `HUMAN` knob sits next to `SWING` on the Performer repeat rig.
- **Drift-proof repeat clock.** The recursive timeout now measures each delay
  against a wall-clock target (`arpNextAtMs`) instead of a fresh interval, so
  a long take cannot drift; a tab that slept retargets instead of bursting.
  Swing timing is unchanged (50% swing still spaces ticks 312.5/187.5 ms).
- **The rig travels with the set.** `session.performance.arpHumanize` is saved
  from the engine and restored with it; bundles written before this block keep
  their current rig. `MusicManager.livePerformance` defaults it to 0.

### 31.2 The HUMAN knob vs the rack

The second knob outgrew the rack: on a phone `.rack-repeat` was 481 px inside a
364 px-wide rack, so SWING/HUMAN sat behind the rack's hidden horizontal scroll
(the Scale cell's old defect). The phone rack now wraps, the Repeat and Modes
cells take the rack's own content width (`flex: 0 0 100%`, not the `100vw -
26px` calc that overshot the padded rack and clipped LATCH), the instrument
picker/tag shrink and wrap, and the rack is capped at `46vh` so it never eats
the keyboard. Measured with the guest session on the preview, closed rack:

| Viewport | Page overflow | Hidden rack scroll | LATCH | HUMAN | Rack height |
| --- | --- | --- | --- | --- | --- |
| 1440×900 | 0 px | 0 px | fits | fits | 328 px |
| 1024×800 | 0 px | 0 px | fits | fits | 488 px |
| 390×844 | 0 px | 0 px | fits | fits | 269 px |
| 360×640 | 0 px | 0 px | fits | fits | 291 px |
| 328×640 | 0 px | 0 px | fits | fits | ≤46vh |

The keyboard keeps ≥150 px at every phone size. The `HUMAN` slider was also
driven for real: ArrowRight moved `arpeggiatorHumanize` 0 → 0.01 and Home
returned it to 0.

### 31.3 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| Affected suites | **202 tests / 4 suites passed** — live-engine (38), performer, project-workspace, piano-roll (164) |
| Humanize off | 3 repeats in 500 ms at `8n`, every velocity exactly 0.7 |
| Humanize 0.2 (`Math.random` 0.75) | 4 repeats in 750 ms; step 0 ≈ 0.77, step 1 ≈ 0.708 with the off-beat accent; all clamped 0.05–1 |
| Clamp + persist | 2 → 0.5, −1 → 0, NaN ignored; `restorePerformanceState({arpHumanize: 0.3})` lands at 0.3 |
| Browser (guest, 5 widths) | see 31.2 — no page overflow, no hidden rack scroll, all five Repeat controls reachable |

### 31.4 The guided-step strip on a short phone

The Beginner Mode hint sits at the top of the canvas on every surface, and on a
360×640 phone its two-line instruction block behaved like a second header over a
canvas the Piano Roll already only gets ~200 px of. At `max-width: 480px and
max-height: 700px` it is now one row — step number, title, and the ↩ Steps
affordance; the instruction is still one tap away in the wizard. Measured in the
browser at 360×640 on `/studio?view=piano-roll`: the strip is **33 px** instead
of the **48 px** clamped block it replaces, the roll gets 204 px, no page
overflow, and the row reads `STEP 1 OF 6 · Pick a Beat · ↩ Steps`. Taller phones
(390×844) keep the two-line instruction.

### 31.5 Still open

- ~~**Chord clips are still baked notes**~~ **closed 2026-12-24 (§45)** —
  all three stamp paths use chord objects, re-voice in place and prune
  deleted chord objects.
- ~~**No offline-audio render**~~ **closed 2026-12-24 (§44)** — real offline
  render check added to the quality-sweep e2e spec.
- ~~Repeat is still wall-clock, not audio-clock scheduled~~ **closed
  2026-12-24** (§43): hits are queued ahead at absolute Tone audio-clock times.
- ~~**The Piano Roll is still only ~317 px at 360×640** (see §32). The
  short-phone tier reclaimed 52 px; what is left is status strip 22 + topbar
  50 + rail 48 + guided step 33 + assistant reserve 56 + dock 65 + tab bar
  56.~~ **Closed 2026-12-24 (§46)** — the remaining short-phone loss was the
  164 px Piano Roll header (its 44 px tool row wrapped to two lines), not the
  outer bands. On short portrait phones it is one horizontally scrollable
  44 px row: header **115 px**, visible editing canvas **223 px** in Beginner
  mode and **213 px** with the coach, 0 page overflow.

## 32. Twenty-sixth pass — a 640px phone gets a canvas

### 32.1 Where the height went

`/studio?view=piano-roll` at 360×640 kept **265 px** of editing canvas. Every
band around it was sized for an 844px phone: a 72px transport dock, a 68px tab
bar and a 76px assistant reserve inside the canvas. At 640px those three are
the difference between seeing six key rows and seeing two.

Nothing was removed — the dock, the tabs and the reserve are still all there,
just sized for the screen. The new tier is
`(max-width: 480px) and (max-height: 700px) and (orientation: portrait)` in
`src/studio-pro-surface.css`, and it moves one number
(`--transport-dock-height`, `--mobile-nav-height`,
`--studio-mobile-dock-height` = 56px) so the fixed dock, the nav, the FAB offset
and the piano roll's velocity drawer cannot drift apart.

One trap worth recording: `--mobile-nav-height` and the shell's dock vars are
set in `studio.component.css` on `.comp-shell[_ngcontent-…]`, and an attribute
selector outranks a single class, so `body .comp-shell { … }` silently lost.
The tier doubles the shell class (`body .comp-shell.comp-shell`) instead of
reaching for `!important`, matching section 5a. The tab bar also needed
`height`, not just `min-height`: `studio-shell-refinement.css` pins it to 68px
at this width and a fixed height outranks content sizing.

### 32.2 Measured, before → after (CDP device metrics, guest session)

| Band | 360×640 before | 360×640 after |
| --- | --- | --- |
| Project status strip | 22 | 22 |
| Top bar | 50 | 50 |
| Chrome rail (tools + session band) | 54 | 48 |
| Canvas | 374 | 408 |
| — guided-step strip | 33 | 33 |
| — assistant reserve (canvas padding) | 76 | 8 (§33.2) |
| — **Piano Roll view** | **265** | **365** |
| Transport dock (fixed) | 72 | 56 (§33.1) |
| Tab bar | 68 | 56 |

The roll went from 41.4% to **57%** of the screen once §33 closed the two
follow-ups this pass opened (the dock rendering taller than the space reserved
for it, and a reserve for an assistant chip that phones never render). Its dock
sits exactly on the tab bar, no page overflow, transport buttons still 44px, tab
targets 44–48px, tab labels unclipped at 10px.

### 32.3 What did not move

| Viewport | Before | After |
| --- | --- | --- |
| 390×844 (status/topbar/rail/canvas/hint/view/dock/nav) | 22/50/54/578/71/429/72/68 | 22/50/54/578/71/**497**/72/68 — the tier skips this height, the reserve fix in §33.2 adds 68px of canvas |
| 1440×900 (status/topbar/canvas/hint/view/dock) | 28/56/580/43/535/58 | **identical** |

The tier keys off `max-height: 700px`, so an 844px phone and every desktop
width never match it.

### 32.4 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** (build re-run after the final CSS) |
| Browser, 360×640 | canvas 408, view 365, dock 56 flush on nav 56, page overflow 0 |
| Browser, 390×844 | bands identical to the pre-change baseline; canvas 578 with view 497 |
| Browser, 1440×900 | unchanged (canvas 580, view 535, FAB still rendered) |
| Playwright e2e pane budget | **not run** — no Playwright browsers installed in this sandbox; the assertions it makes at 360×640 (44px transport controls, ≥44px tabs, 10px unclipped labels, rail ≤62px) were re-measured live instead and all hold |

## 33. Twenty-seventh pass — the reserve has to match the render

### 33.1 The dock was 9px taller than the space reserved for it

The short-phone tier set `--transport-dock-height: 56px`, and the fixed dock
rendered **65px**: it had `min-height`, so the transport inside decided the
height, and `.ctb-shell` adds 4px above and below its 52px row. `.comp-main`
reserves exactly the variable, so the bottom 9px of every surface — the last
row of a mixer strip, the last line of a card — sat behind the dock.

The dock now states its height (`height`/`max-height` from the variable, 2px of
its own padding each side) and `.ctb-shell` drops the two 4px bands, so the row
is 52px inside 56px of dock. Measured at 360×640: dock **56**, variable **56**,
`.comp-main` padding-bottom **56**, `canvas.bottom == dock.top` (528), transport
buttons still 44px and `.ctb-shell` content 52px inside 52px of client box —
no internal clipping. Height is stated rather than implied, so the two cannot
disagree again without the dock visibly overflowing.

### 33.2 A reserve for a chip that phones never render

Section 5e reserves 76px at the end of the canvas so the floating assistant
cannot park on a primary CTA. `.comp-fab` is `display: none` under
`(max-width: 932px), (pointer: coarse)`, so on every phone the reserve bought
clearance for nothing: at 360×640 it was an empty band between the surface and
the dock (and the visible cause of the beginner wizard's preset cards reading as
cut). The reserve now follows the chip — **8px** of scroll-end clearance where
the chip is hidden, the **76px** where it is shown. Desktop at 1440×900 still
renders the chip (`display: grid`) and still has its own padding (0, unchanged).

### 33.3 Four surfaces at 360×640

Checked with CDP device metrics at a true 360×640 layout viewport, guest
session, after the build below:

| Surface | Page overflow | Canvas overflow-x | Canvas bottom vs dock top | CTA cut by dock | FAB over a CTA |
| --- | --- | --- | --- | --- | --- |
| Arrangement (pro) | 0 | 0 | 528 = 528 | none | n/a — FAB `display: none` |
| Beginner wizard | 0 | 0 | 528 = 528 | none | n/a |
| Recorder (`audio-recorder`) | 0 | 0 | 528 = 528 | none | n/a |
| Mixer | 0 | 0 | 528 = 528 | none | n/a |

The only text wider than its box is the arrangement's track chips
(`VELVET RHODES` 84px in 67px, `text-overflow: ellipsis`) — deliberate, and the
full name is on the tooltip. The assistant has no floating button on a phone at
all; its trigger is the sparkle in the chrome rail, which sits in the top bar
above the canvas and cannot cover a surface CTA. The wizard's four preset cards
now render whole (`artifacts/qa/short360-beginner-wizard.png`).

**Seen while checking, fixed in §34:** the recorder's `CLIP` (28px), `Reset`
(17px) and `MEASURE` (36px) controls were below the 44px touch floor.

## 34. Twenty-eighth pass — the recorder's recovery controls fit a thumb

### 34.1 Why the floor was missing

The recorder already asked for a 44px floor (`CLIP`, `Reset`, `MUTE NOW`, and
`MEASURE`), but only under `@media (pointer: coarse)`. That query is the wrong
sole condition: a hybrid laptop in tablet mode, a narrow desktop window, and any
engine that does not surface the media feature all render the phone layout while
reporting a fine pointer — and, as it turned out, the device-emulation pass this
sweep uses reports fine too, which is how the 17px `Reset` survived a previous
"touch floor" fix. The floor is now keyed on width **as well as** pointer:
`@media (max-width: 768px), (pointer: coarse)`.

`Reset` and `MEASURE` also gained `min-width: 44px` and real horizontal padding,
because a 44px-tall, 45px-wide button with 8px of padding still reads as a
hairline target.

### 34.2 Measured (guest session, CDP device metrics)

| Control | 360×640 | 390×844 | 328×640 | 1440×900 (desktop, unchanged) |
| --- | --- | --- | --- | --- |
| `CLIP` | 46×**44** | 46×**44** | 46×**44** | 46×28 |
| `Reset` | 49×**44** | 49×**44** | 49×**44** | 45×17 |
| `MEASURE` | 47×**44** | 50×**44** | 45×**44** | 69×36 |
| Page overflow | 0 | 0 | 0 | 0 |
| Canvas overflow-x | 0 | 0 | 0 | 0 |
| Canvas bottom = dock top | 528 = 528 | 704 = 704 | 528 = 528 | n/a |

Desktop keeps its authored density on purpose: these are 28/17/36px controls in
a pointer-driven toolbar, and the request was the phone layout.

### 34.3 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| Browser, 360×640 | all three controls 44px, no page or canvas overflow, dock flush |
| Browser, 390×844 | all three controls 44px, bands unchanged |
| Browser, 328×640 | all three controls 44px |
| Browser, 1440×900 | unchanged (28/17/36) |

**Still under the floor in the recorder, out of scope here:** the guided-step
strip (29px tall, 342px wide) and the `MONITOR` / `NOISE GATE` toggles (40px).
Fixed in §35.

## 35. Twenty-ninth pass — the last sub-44px controls in the recorder

### 35.1 `MONITOR` and `NOISE GATE`

Both are `.arv-control-btn`, and the class already declared `min-height: 40px`
— but each button also carried an inline `min-height: 40px`, which outranks any
stylesheet rule and would have silently defeated a phone floor. The duplicate
is gone and the class joins the phone block (`max-width: 768px`,
`pointer: coarse`), so one rule raises every control button on a phone and the
desktop toolbar keeps its 40px density.

### 35.2 The guided-step strip, without paying canvas for it

The compact row was a 29px-tall button. It is now a real 44px row, and the 15px
comes from the strip's own 4px top padding plus the canvas's 8px scroll-end
clearance (which §33.2 had already reduced to a formality) — the surface keeps
the height §32 gave it. Net cost to the surface: **3px**.

Measured at 360×640: strip 44 (was 33 total), canvas 383, view 337. The status
strip rendered 47px in this session rather than 22 because the
`NOT PROTECTED BACK UP` pill (shown until a project is backed up) wraps at
360px — at the §33 state the same change reads 365 → 362, confirming the 3px.

### 35.3 Measured

| Control | 360×640 | 390×844 | 1440×900 (authored desktop density) |
| --- | --- | --- | --- |
| Guided-step strip | 342×**44** | 372×67 (already ≥44) | 900×37 |
| `CLIP` | 46×**44** | 46×**44** | 46×28 |
| `Reset` | 49×**44** | 49×**44** | 45×17 |
| `MEASURE` | 47×**44** | 50×**44** | 69×36 |
| `MONITOR` | 143×**44** | 158×**44** | 105×40 |
| `NOISE GATE` | 157×**44** | 172×**44** | 118×40 |
| Interactive controls under 44px in the surface | **none** | **none** | six (by design) |
| Page / canvas overflow-x | 0 / 0 | 0 / 0 | 0 / 0 |
| Canvas bottom = dock top | 528 = 528 | 704 = 704 | n/a |

### 35.4 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| `jest beginner-wizard + audio-recorder-view` | **85 tests / 7 suites passed** |
| Browser, 360×640 | no control under 44px, overflow 0, dock flush |
| Browser, 390×844 | no control under 44px, overflow 0, dock flush |
| Browser, 1440×900 | desktop density unchanged (37 / 28 / 17 / 36 / 40 / 40) |

**Seen while measuring, fixed in §36:** the `NOT PROTECTED BACK UP` status pill
doubled the status strip to 47px, costing the surface 25px until the project is
backed up.

## 36. Thirtieth pass — the durability pill stops paying rent

### 36.1 It was not wrapping

The pill looked like it had wrapped to two lines, but
`CSS.getMatchedStylesForNode` on the live node showed the real cause: the pill
is a `<button>`, and the shell's blanket phone rule (`button[_ngcontent]`,
`@media (max-width: 768px)`) gives every button a `min-height: 44px`. The pill's
box was 44px inside a 22px strip, so the strip grew to 47 — on every phone
width, not just 360 (390 measured 47 too).

On short phones the pill's box now sits at 20px and the label collapses to the
action (`🛡 BACK UP`; "Not protected" stays in the tooltip and the aria-label).
The floor is not lost: the pill's own `::after` already carries a 44px tap
area — that pseudo-element exists for exactly this — so the target still
resolves to the pill 8px above and below its visible box. It sits 1px from the
top edge of the screen, so ~11px of that 44 falls outside the viewport: the
effective on-screen target is ~33px, versus a 20px box before. A true 44 here
would have to come back out of the strip's height.

### 36.2 Measured

| | 360×640 before | 360×640 after | 390×844 | 1440×900 |
| --- | --- | --- | --- | --- |
| Status strip | 47 | **23** | 47 (unchanged) | 41 (unchanged) |
| Pill box | 171×44 | **80×20** | 171×44 | 171×32 |
| Pill visible text | `NOT PROTECTED BACK UP` | **`BACK UP`** | full | full |
| Canvas | 383 | **407** | 553 | 567 |
| Recorder view | 337 | **361** | unchanged | unchanged |
| Page overflow | 0 | 0 | 0 | 0 |

### 36.3 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| Browser, 360×640 | strip 23, pill 20 with a live 44px `::after`, canvas +24, overflow 0 |
| Hit test, 360×640 | `elementFromPoint` at the pill's centre ±8 resolves to the pill; +12 lands on the top-bar background, not a control |
| Browser, 390×844 | byte-identical at the time (strip 47, pill 171×44) — the tier skipped this height; widened in §37 |
| Browser, 1440×900 | unchanged (strip 41, pill 171×32) |

## 37. Thirty-first pass — every phone, not just the short ones

The 44px box came from a `max-width: 768px` rule, so scoping the fix to the
short-phone tier left an 844px phone paying the same 24px. The collapse now sits
in its own `@media (max-width: 768px)` block — the same condition as the rule it
corrects — so it covers portrait and landscape phones alike, and desktop keeps
the authored pill.

| | 390×844 before | 390×844 after | 360×640 | 768×1024 | 1440×900 |
| --- | --- | --- | --- | --- | --- |
| Status strip | 47 | **23** | 23 | 23 | 41 (unchanged) |
| Pill box | 171×44 | **80×20** | 80×20 | 80×20 | 171×32 |
| Canvas | 553 | **577** | 407 | 757 | 567 |
| Recorder view | 472 | **496** | 361 | 689 | 522 |
| Page overflow | 0 | 0 | 0 | 0 | 0 |

Hit test at 390×844: `elementFromPoint` at the pill's centre −8/0/+8 resolves to
the pill; +12 resolves to the top-bar background, not a control.

**Measurement trap worth recording:** the first re-measure after this change
still reported a 47px strip at 390 because the browser had the previous
`styles-*.css` cached and the page never fetched the new hash. Every number
above comes from a reload with `Network.setCacheDisabled(true)`; a rebuild
followed by a plain `page.goto` will happily measure the build before it.

## 38. Thirty-second pass — the strip's other two pills

### 38.1 Three pills, one rule

The durability pill was not the only `<button>` in the status strip: the cloud
sync pill (`.studio-sync-status`) and the mono pill (`.studio-monitor-status`)
are buttons too, so the shell's blanket phone rule inflated whichever one was
showing. All three now take the strip's height (20px, `flex: 0 0 auto`,
`white-space: nowrap`).

That alone was not enough. With three pills in a 328px row the *label* was the
item left without width, and a wrapping "Unsaved changes" span put the strip
straight back to 36px. The label is now one line with an ellipsis, so the strip
stays a strip.

### 38.2 Measured

| Strip state | 360×640 | 390×844 | 328×640 | 1440×900 |
| --- | --- | --- | --- | --- |
| Durability only (real state) | 23 | 23 | 23 | 41 |
| + MONO (real: mixer's “Mono-sum monitoring”) | **23** | **23** | — | — |
| + MONO and sync (sync markup injected) | **23** | **23** | **23** | 41 |
| Page overflow | 0 | 0 | 0 | 0 |

Pills measure 20px tall at every phone width (durability 80×20, sync 100×20,
mono 66×20); desktop keeps the authored sizes (32 / 17 / 17). Canvas is
unchanged at 407 (360), 577 (390) and 567 (desktop).

### 38.3 Evidence

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| Browser, MONO on via the mixer control | real `.studio-monitor-status` pill renders 66×20, strip 23 at 360 and 390 |
| Browser, all three pills | strip 23 at 328, 360, 390; no horizontal overflow |
| Browser, 1440×900 | unchanged (strip 41) |

**Limits of the check:** the guest session never produced a real cloud sync
status, so the sync pill was verified with DOM-injected markup identical to the
template's. The mono pill was verified end-to-end (clicked in the mixer, read
back on the recorder).

**Trade-off queued at the time:** at 328px with all three pills showing, the
saved-state label ellipsized to `Unsaved …` (29px). Fixed in §39.

## 39. Thirty-third pass — the strip holds its words at 328px

The sync pill's byte count (`4.2 MB`) is the first thing to go when the row is
tight: the state is "Saved", the number is a detail that the sync-details panel
behind the same pill shows in full. Hiding it on phones frees 38px, and at
360px that is enough for `Unsaved changes` to render whole (96px, not clipped).

328px still came up ~31px short with every pill showing. The mono pill gives
the rest: below 341px it keeps its ear icon and drops the word (the template now
wraps that word in `.studio-monitor-label`). The state stays colour-coded and
announced — the button's title and aria-label carry the sentence — and 360px
and wider keep the word.

| Width | Strip | Label | Sync byte count | Mono word | Page overflow |
| --- | --- | --- | --- | --- | --- |
| 328×640 | **23** | `Unsaved changes`, 96px, **not clipped** | hidden | icon only (31px) | 0 |
| 360×640 | **23** | `Unsaved changes`, 96px, **not clipped** | hidden | `MONO` (66px) | 0 |
| 390×844 | 23 | `Unsaved changes`, not clipped | hidden | `MONO` | 0 |
| 1440×900 | 41 (unchanged) | not clipped | shown (38px) | `MONO` | 0 |

Canvas unchanged: 407 (360), 407 (328), 577 (390), 567 (desktop).

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| `jest studio.component` | **140 tests passed** (after wrapping the mono label in a span) |
| Browser, all three pills at 328 and 360 | strip 23, label renders its words, no overflow |
| Browser, 1440×900 | unchanged |

## 40. Thirty-fourth pass — the sync and mono pills get the durability tap area

### 40.1 The same overlay, and what it can actually buy

All three pills are 20px boxes in a 23px strip, so none of them met the 44px
floor after the strip was compacted. The sync and mono pills now carry the same
`::after` overlay as the durability pill (`height: 44px`, centred, full pill
width, `position: relative` on the button), keyed to the phone media query.

What a 44px overlay can buy here is bounded by physics and by paint order. The
strip is pinned to the top edge of the screen, so its upper half falls outside
the viewport; and the top bar paints above the strip (`z-index: 30`/`55`), so the
overlay's lower half belongs to the top bar — which is correct, since a status
pill must not swallow taps meant for the hamburger or the AI button beneath it.

Scanning `elementFromPoint` down the centre of each pill, 2px at a time:

| y (px) | durability | sync | mono |
| --- | --- | --- | --- |
| 0–22 | **pill** | **pill** | **pill** |
| 24–36 | top bar / its controls | top bar / its controls | top bar / its controls |

Identical for all three, at 328, 360 and 390: the target is now the **whole
strip height (23px) across the pill's full width**, up from the 20px box, and it
stops exactly where the top bar starts. A true 44px target would require either
a taller strip (the 24px §36/§37 gave back) or stealing the top bar's taps;
neither is worth trading for this status strip. Recording it here so the next
reader doesn't treat the 44px floor as met by these three chips.

### 40.2 Measured

| Width | Strip | Pills | Tap area | Canvas |
| --- | --- | --- | --- | --- |
| 328×640 | **23** | 20px boxes | 23px × pill width | 407 |
| 360×640 | **23** | 20px boxes | 23px × pill width | 407 |
| 390×844 | **23** | 20px boxes | 23px × pill width | 577 |
| 1440×900 | 41 (unchanged) | 32 / 17 / 17 | desktop boxes only | 567 |

| Check | Result |
| --- | --- |
| `npm run build` | **0 errors** |
| Browser, 328 and 360 | strip stays 23, all three pills resolve to `pill` from y=0 to y=22 |
| Browser, 1440×900 | unchanged — the overlay is inside the phone media query |

## 41. Thirty-fifth pass — the strip is locked by a regression test

`tests/e2e/studio-pane-budget.spec.ts` now has "the status strip holds one row
with every pill at 328px / 360px". It mounts all three pills (real signals for
sync and mono, the durability pill's own markup when the test browser promises
persistent storage), then asserts:

* strip height between 20 and 25px — one row, not the 36–47px the pills caused
  before §36–§38;
* no horizontal overflow in the strip or on the page;
* the saved-state label is not truncated at either width;
* every pill sits inside the strip, is no taller than it, and **wins
  `elementFromPoint` on every 2px band of the strip inside its column** — the
  property that turns a 20px chip into a full-height target, and the one that
  breaks if the top bar starts painting over the strip or a pill grows its box.

### 41.1 What could and couldn't be run here

`npx tsc --noEmit` on the spec and `npx playwright test --list` both pass (13
tests, the two new ones listed). Executing them is blocked in this sandbox: the
Chromium download lands, but it cannot link — `libglib-2.0.so.0` is missing and
`npx playwright install-deps` needs root, which the container forbids
(`sudo: The "no new privileges" flag is set`).

So the assertions were replayed against the live app in the Cloud browser, the
same evaluate body, at both widths:

| Width | Strip | Pills | Bands resolving to the pill | Label | Failures |
| --- | --- | --- | --- | --- | --- |
| 328×640 | 23 | 3 × 20px | 11 / 11 each | `Unsaved changes` | none |
| 360×640 | 23 | 3 × 20px | 11 / 11 each | `Unsaved changes` | none |

The spec itself still needs a pass in an environment with browser libraries —
that is the one check this pass could not perform. `npm run build`: 0 errors.

## 42. Thirty-sixth pass — the strip test runs here, and it bites

### 42.1 Browser libraries, unpacked into the workspace

`npx playwright install-deps chromium` cannot run in this container (`sudo: The
"no new privileges" flag is set`), so the shared objects Chromium links against
are unpacked under `artifacts/qa/sysroot` with `apt-get download` + `dpkg-deb
-x` — a user-level install that needs no root and touches no system path:

```bash
Q=artifacts/qa; mkdir -p $Q/lists $Q/debs $Q/sysroot
apt-get -o Dir::State::lists=$PWD/$Q/lists update
(cd $Q/debs && apt-get -o Dir::State::lists=$PWD/../../$Q/lists download \
  libglib2.0-0t64 libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 \
  libxrandr2 libasound2t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 \
  libdbus-1-3 libgbm1 libnspr4 libnss3 libxcb1 libxkbcommon0 libxau6 libxdmcp6 \
  libxi6 libxrender1 libdrm2 fonts-dejavu-core fontconfig-config)
for d in $Q/debs/*.deb; do dpkg-deb -x "$d" $Q/sysroot; done
```

Linking is only half of it: with the libraries in place Chromium still aborts at
startup in Skia, `FATAL ... SkFontMgr_FontConfigInterface.cpp:163 Not
implemented`, because the container has no font configuration at all. The
unpacked `fonts-dejavu-core` fixes that once `FONTCONFIG_PATH` points at a
`fonts.conf` that lists the unpacked truetype directory. The full run:

```bash
Q=$PWD/artifacts/qa
LD_LIBRARY_PATH=$Q/sysroot/usr/lib/x86_64-linux-gnu \
FONTCONFIG_PATH=$Q/fontsdir \
PLAYWRIGHT_BASE_URL=http://127.0.0.1:4200 \
npx playwright test tests/e2e/studio-pane-budget.spec.ts \
  -g "the status strip holds one row" --reporter=list
```

Do not set `XDG_CACHE_HOME` alongside this: it moves Playwright's browser lookup
path and the browser stops resolving.

### 42.2 The two new tests pass — 2 passed

| Width | Strip | Pills | Bands resolving to the pill | Label |
| --- | --- | --- | --- | --- |
| 328×640 | 23 | 3 × 20px | 12 / 12 each | `Unsaved changes` |
| 360×640 | 23 | 3 × 20px | 12 / 12 each | `Unsaved changes` |

### 42.3 Proof that the test bites

The band scan is the assertion that carries the pass, so it was checked against a
known-broken build rather than trusted. Replacing the three overlay rules with
`inset: 0` — a plain 20px chip, no full-height target — and letting `ng serve`
rebuild:

| Build | 328×640 | 360×640 |
| --- | --- | --- |
| overlays removed (`inset: 0`) | **fail** — `missedRows [0, 22]` | **fail** — `missedRows [0, 22]` |
| overlays restored | pass | pass |

`[0, 22]` is the two edge bands: the first and last 2px of the strip, which only
a 44px overlay reaches, because the 20px box is centred in the 23px row. That is
precisely why the scan starts at `offset = 0` instead of `1` — at `1` the chip
alone resolves every band and the test passed on the broken build.

### 42.4 Two assertions that had to be honest instead

* **Glyph-level truncation is not asserted.** Whether `Unsaved changes` renders
  whole depends on which of the app's webfonts the machine has; this sandbox
  falls back to DejaVu and truncates it, while the shipped shell does not. The
  label assertion is now: present, non-empty, wider than 20px, and ending inside
  the strip.
* **44px is still not met, and the test does not claim it.** It asserts what the
  geometry can deliver — the strip's full 23px over each pill's width — and
  nothing about 44.

A rebuild of the CSS takes the dev server ~15s; a test run started before that
window silently exercises the previous stylesheet, so wait for the rebuild log
before re-running.

## 43. Thirty-seventh pass — audio-clock repeat and shared recorder graph

### 43.1 What changed

- **Note Repeat is queued on the audio clock.** `LiveEngineService` now runs a
  60 ms lookahead scheduler against `Tone.now()`. Each hit is passed to
  `triggerAttackRelease` (or `triggerRelease`) at an absolute audio time, its
  note event is published at the scheduled time, and queued future hits are
  released when repeat stops. Swing and rate changes retarget from the last
  queued hit; a slept tab restarts from now instead of firing overdue hits.
- **Recorder input monitoring shares the engine graph.**
  `AudioRecorderViewComponent` uses the open Studio engine `AudioContext` for
  its meter, gate, capture destination and monitor path. It closes only a
  fallback context it created; stopping a take leaves the engine graph open.

### 43.2 Checks

- `live-engine.service.spec.ts` and `audio-recorder-view.component.spec.ts`:
  **111 tests passed**. New assertions cover audio-clock target times, queued
  hit cancellation on release, engine-graph capture and keeping that graph open.
- Development build passed. Phone layout at 390×844, 360×640, 320×568 and
  844×390: 0 page overflow on Audio Recorder and Performer; recorder root width
  equals viewport width, and the Performer Repeat knobs stay inside the width.
- The remaining separate graphs were moved onto the shared engine lease in the
  next pass (§44).

## 44. Thirty-eighth pass — all auxiliary graphs share the engine, and a real offline render test

### 44.1 What changed

- **Shared audio-context leases.** `AuxAudioContextService.acquireContext(hint)`
  returns the open engine context as an unowned lease, or creates an owned
  fallback when no engine exists. `releaseContext()` closes only owned leases.
  Co-write preview now tracks every oscillator, filter, gain, delay and reverb
  node and disconnects them on stop. Haptic click, call voice activity,
  stem-separation worklet, live tuner and the guide chime also borrow the
  engine graph; each cleans up its own nodes/sink/worklet without closing the
  engine. `releaseSilentSink()` detaches a call or separation sink early.
- **Real audio render test.** `tests/e2e/studio-quality-sweep.spec.ts` renders a
  sawtooth `analog-warmth` patch through `ExportService.renderProjectOffline()`
  on a real browser `OfflineAudioContext`. It asserts audible RMS and peak, and
  that closing the low-pass cutoff from 12 kHz to 120 Hz reduces the
  high-frequency energy ratio by more than 3×.

### 44.2 Checks

- Focused specs: **48 tests / 7 suites passed** — aux context, co-write, haptic,
  peer networking, stem separation, live tuner, guide completion.
- The e2e test body was run directly in the preview Chromium session against the
  development build: bright RMS **0.0821**, peak **0.2129**, brightness
  **0.04110**; dark RMS **0.0234**, peak **0.0566**, brightness **0.00117**
  (~35× lower). The local Playwright runner had no browser binary, so the full
  `npx playwright test` command was not run here.
- Phone layout at 390×844, 360×640, 320×568 and 844×390 on the Tuner surface:
  0 page overflow; root `scrollWidth === clientWidth`.

## 45. Thirty-ninth pass — live Tone audio test and non-destructive chord stamps

### 45.1 What changed

- **Live Tone audio test.** `tests/e2e/studio-quality-sweep.spec.ts` opens
  the Performer, performs a real click on the Performer header (so this page has
  its own user gesture), initializes the real `analog-warmth` Tone synth, taps
  the live engine output (`live.outputNode`) with an `AnalyserNode`, triggers
  MIDI 57 and asserts the output is silent, then audible, then released. It
  also checks `navigator.userActivation.hasBeenActive`. The same body ran in
  preview Chromium with a header click: state `running`, silence RMS/peak `0`,
  during RMS **0.2861** / peak **0.6846**, after RMS **0.000329**.
- **Non-destructive chord objects on every stamp path.** `TrackNote.chordId`
  and `TrackModel.chordStamps` store each stamped chord with its root, step,
  length, quality, velocity and optional voicing. `MusicManagerService`
  exposes `applyChordStamp()` and `updateChordStampQuality()`; all three stamp
  paths use them: the piano-roll chord tool (including changing an existing
  chord's quality in place), the Studio `applyChordToPianoRoll()` chord stamp,
  and the Chord Editor stamp (preserving close/open/wide voicing). Unknown
  qualities are rejected.
- **Deleted chord objects are cleaned.** Removing the last notes of a chord
  (normal note deletion, wholesale note replacement, clearing a pattern lane,
  or pattern recall) drops the orphaned `chordStamps` object and strips stale
  `chordId` tags from notes. Pattern versions store chord objects too, and undo
  restores both the notes and their chord object.

### 45.2 Checks

- `music-manager.service.spec.ts`, `piano-roll.component.spec.ts`,
  `studio.component.spec.ts` and `chord-editor.component.spec.ts`: **420 tests
  passed** (includes all stamp paths, open voicing, quality change, cleanup on
  deletion/replacement/pattern clear, undo/redo and unknown-quality coverage).
- Development build passed. `npx playwright test
  tests/e2e/studio-quality-sweep.spec.ts --list` lists **38 tests**; the live
  Tone test body ran directly in preview Chromium, as the local Playwright
  browser binary is not installed in this VM.
- Preview runs: Studio stamp produced `maj7` chord object with notes `[48, 52,
  55, 59]`; Chord Editor open `min7` produced notes `[57, 72, 76, 67]` at step
  8; deleting those four notes removed the chord object (`stampCount` 1 for the
  remaining Studio chord) and undo restored `[57, 72, 76, 67]`.
- Phone layout after this pass on Piano Roll, Chord Editor and Performer at
  390×844, 360×640, 320×568 and 844×390: **0 page overflow**; host
  `scrollWidth === clientWidth` at every size. Preview browser only, not a
  physical phone.

## 46. Fortieth pass — short-phone onboarding lane and Piano Roll header fit

### 46.1 What changed

- **Verified first, then fixed the onboarding lane.** `.comp-mobile-start` is
  in normal flow above the surface (it does not overlap the canvas), but at
  360×640 its collapsed form was a 106 px two-row card and the surface coach
  was another 69 px: 175 px above the Arrangement surface. On short portrait
  phones (`max-width: 480px`, `max-height: 700px`, portrait) the collapsed
  lane is now a single 58 px row with the Vibes toggle and starter, and the
  coach is a 52 px card (54 px host) with the tip kept on one ellipsized line.
  Both controls keep the 44 px touch floor; the expanded lane is unchanged.
- **Verified first, then fixed the Piano Roll header.** At 360×640
  `.pr-header` was 164 px because the final `max-width: 480px` rule wrapped
  `.pr-header-tools` into two 44 px lines. Its fixed `.pr-canvas-row` is
  60vh (384 px), so only about 103 px of the grid was visible inside the
  268 px host with the coach. On the same short-portrait phones the tool row
  is now one horizontally scrollable line (52 px, `scrollWidth` 475 inside
  a 320 px row) with every tool still 44×44. The header is **115 px**.

### 46.2 Measurements at 360×640 (preview Chromium)

| Item | Before | After |
| --- | --- | --- |
| Collapsed onboarding lane | 106 px | **58 px** |
| Surface coach host / card | 69 px / — | **54 px / 52 px** |
| Arrangement `.comp-view` | 200 px | **265 px** |
| Piano Roll header | 164 px | **115 px** |
| Visible grid, Pro + coach (host 268 → 329 px) | 103 px | **213 px** |
| Visible grid, Beginner mode (host 339 px) | not separately measured | **223 px** |
| Page / document overflow | 0 px | **0 px** |

- The tool row scrolls horizontally (`475 > 320` client width), all eight
  header tools measure 44 px high, and the header itself does not overflow.
- 320×568: 0 page overflow, lane 58 px, coach 54 px, Arrangement view 193 px,
  Piano Roll visible grid 151 px (Beginner) / 141 px (Pro + coach), tools
  single-row scroll with 44 px touch targets.
- 390×844 and 844×390 keep their existing layouts: 0 page overflow on Piano
  Roll and Arrangement. Preview browser only, not a physical phone.

### 46.3 Checks

- `studio.component.spec.ts`, `surface-coach.component.spec.ts` and
  `piano-roll.component.spec.ts`: **247 tests / 3 suites passed**.
- Development build passed. `git diff --check` clean. The local Playwright
  browser binary is not installed in this VM, so layout checks ran in the
  preview Chromium session after the rebuild.

## 47. Forty-first pass — landscape Piano Roll starts inside its host

### 47.1 Verified in code first

At 844×390 the Piano Roll host was **151 px** tall, but `.pr-header` was
**113 px** because `.pr-header-tools` missed a one-line fit by 15 px and wrapped.
Outside the header, `.pr-selection-status` (26 px) and `.pr-key-scale-bar`
(97 px) stayed visible: the `769–932px` landscape rule hid `.pr-secondary` and
disclosed the header tools, but never hid the separate `.pr-secondary-panel`
blocks that portrait phones hide. The coach added another 68 px. The canvas row
started at y=462 inside a host ending at y=376, so **0 px of the grid was
visible**. The row's `46vh` rule also lost to the earlier landscape
`min-height: 220px` rule because of lower specificity.

### 47.2 What changed

- **Landscape tools fit one line.** On `max-width: 932px`,
  `orientation: landscape`, `max-height: 430px`, the leading piano glyph is
  hidden, the header is single-line with `padding: 4px 8px`, and the tool row
  takes the remaining width as a horizontal scroller. Every tool keeps a
  44 px target (10 tools at 740×360, row scrolls 522 inside 484).
- **Secondary panels follow Tools.** The selection strip and key/scale bar are
  hidden until `.pr-tools-open`; opening Tools shows them (44 px scale chips),
  matching the portrait phone disclosure.
- **The canvas row height now wins.** The short-landscape rule uses
  `.pr-canvas-row:not(.pr-canvas-row--inspector)` so its `46vh` and
  `min-height: 0` override the earlier landscape floor.
- **Coach fits the short landscape.** It is 52 px at 844×390 and 932×430, and
  hidden at `max-height: 380px` (740×360, 667×375) where the tip cost the whole
  editing grid. Portrait phones are unchanged.

### 47.3 Measurements (preview Chromium, Pro mode unless noted)

| Viewport | Header | Coach | Host | Visible grid before | Visible grid after |
| --- | --- | --- | --- | --- | --- |
| 844×390 | 113 → **59 px** | 68 → **52 px** | 151 → **167 px** | 0 px | **107 px** |
| 844×390, Beginner | 113 → **59 px** | step 26 px | 193 px | 0 px | **133 px** |
| 932×430 | — → **59 px** | 52 px | 201 px | — | **160 px** |
| 740×360 | 113 → **59 px** | hidden | 77 → **129 px** | 13 px | **88 px** |
| 667×375 | — → **59 px** | hidden | 144 px | — | **103 px** |
| 360×640 portrait | 115 px | 54 px | 329 px | 213 px | **213 px** |
| 390×844 portrait | 164 px | 69 px | 474 px | 309 px | **309 px** |

- 0 page overflow (`scrollWidth === clientWidth`) at 667×375, 740×360,
  844×390, 932×430, 360×640 and 390×844 on Piano Roll and Arrangement.
- Opening Tools at 844×390 shows the selection strip and key/scale bar; all
  five scale buttons measure 44 px high and the page still has 0 horizontal
  overflow. At 844×390 the 9 visible header tools are each 44 px high.
- Preview browser only, not a physical phone.

### 47.4 Checks

- `piano-roll.component.spec.ts` and `surface-coach.component.spec.ts`:
  **88 tests / 2 suites passed**.
- Development build passed. `git diff --check` clean.

## 48. Forty-second pass — the short-landscape coach on three more surfaces

### 48.1 Verified in the preview first

The shared 52px coach at 844×390 reduced the surface host to 167px on
Performer, Arrangement and Chord Editor. 740×360 and 667×375 hide the coach
(max-height 380), so those sizes showed the view layouts without it.

| Surface / viewport | Found before |
| --- | --- |
| Performer · 844×390 (coach) | Host 167px, but header 53 + rack 55 + meter deck 53 + take rail 46 = 207px. The `.performer-viewport` was **0px**, the keyboard started at y=371 inside a host ending at y=376, and **0 keys** were visible. |
| Performer · 740×360 / 667×375 (coach hidden) | Host 129px / 144px. Viewport was still **0px**; the keyboard was entirely below the host. This was not only the coach — the fixed chrome alone exceeded both hosts. |
| Arrangement · 844×390 (coach) | Host 167px, header 53 + mode status 28, leaving 86px of lanes (one compact lane, but no room for the 64px lane plus controls). |
| Arrangement · 740×360 / 667×375 | The compact mobile start lane (`comp-mobile-start`) took 66–75px above the canvas, leaving a **55px / 70px** playlist host. The lanes began below the host, so **0px of the timeline** was visible on first paint. |
| Chord Editor · all three | Host 167px / 129px / 144px. The editor is a bounded vertical scroll panel (`scrollHeight` 639): no horizontal overflow (0px) and all **24 controls** were reachable by scrolling and hit-tested. |

### 48.2 What changed

- **Short landscape only (`max-width: 932px`, `orientation: landscape`,
  `max-height: 430px`)** — portrait and desktop layouts are unchanged.
- **Performer**: closed state keeps the header and instrument viewport; the
  instrument rack and record transport stay one tap away behind the existing
  header **Rack & levels** toggle (aria-label updated to name the rack). The
  empty take rail is hidden only while the take count is zero. The viewport has
  a 72px minimum and the piano rail is a fixed 76px row with 68px white keys and
  44px black keys, so a full playable keyboard row is on first paint even when
  a take exists (the shell scrolls to the take rail).
- **Arrangement**: the mobile quick-start strip is hidden on short landscape
  (Smart Creation remains in the tools sheet), the read-only mode-status strip
  is hidden (edit tools stay in the header scroll rail), and the header loses
  its 11px horizontal scrollbar plus bottom padding so the first track row and
  its M/S/duplicate/delete controls are fully visible.
- **Chord Editor**: no change needed after verification.

### 48.3 Measurements after the fix (preview Chromium)

| Surface / viewport | Coach | Host | Result |
| --- | --- | --- | --- |
| Performer · 844×390 | 52px | 167px | Viewport **112px**, piano rail 76px, keys 68×64 white / 44×44 black, **25 keys** in host, tap hit-tests true. |
| Performer · 740×360 | hidden | 129px | Viewport **72px**, keys start y=226 and end y=294 inside the viewport, **25 keys** visible, tap hit-tests true. |
| Performer · 667×375 | hidden | 144px | Viewport **73px**, **25 keys** visible, tap hit-tests true. |
| Arrangement · 844×390 | 52px | 167px | Header 41px, **124px** of lanes visible, first 64px lane fully visible, first lane control hit-tests true. |
| Arrangement · 740×360 | hidden | 129px | Host **55→129px**, **86px** of lanes visible, first 64px lane fully visible, first control hit-tests true. |
| Arrangement · 667×375 | hidden | 144px | Host **70→144px**, **101px** of lanes visible, first 64px lane fully visible, first control hit-tests true. |
| Chord Editor · 844×390 | 52px | 167px | Editor scrolls vertically (639/165), horizontal overflow 0px, **24/24 controls** reachable and hit-tested. |
| Chord Editor · 740×360 / 667×375 | hidden | 129px / 144px | Editor scrolls (639/127, 639/142), horizontal overflow 0px, **24/24 controls** reachable at both sizes. |

- Page overflow: `document.documentElement.scrollWidth - clientWidth` = **0** on all three views at all three sizes.
- Opening **Rack & levels** on Performer shows the rack (88–96px) and meter deck (90px); the shell scrolls to expose them, and the rack is visible before the meters.
- Preview Chromium only, not a physical phone.

### 48.4 Checks

- `performer.component.spec.ts`, `arrangement-view.component.spec.ts`,
  `studio.component.spec.ts`, `surface-coach.component.spec.ts`:
  **263 tests / 4 suites passed**.
- Development build passed. `git diff --check` clean.

## 49. Forty-third pass — all remaining surfaces at 844×390, 740×360 and 667×375

### 49.1 Verified in code first

With the shared short-landscape coach shown (`surfaceCoachSeen = {}`), Pro
mode (`beginnerMode = false`) and the header expanded, every one of the 21
remaining Studio surfaces was measured at 844×390, 740×360 and 667×375. The
coach is 52px at 844×390 and hidden at the two heights under 380px. Host
heights were 166–167px at 844×390, 129px at 740×360 and 144px at 667×375,
except Drum Machine which had expanded rows at 192px (740×360) and 207px
(667×375).

The first scroll-into-view pass covered all visible buttons, inputs, selects,
sliders, tabs and Sound Browser cards. It found clipping or covering on eight
surfaces; the code for each was checked before editing:

| Surface | Root found in code / measurement |
| --- | --- |
| Drum Machine | `.dm-body` forced `min-height: 96px`; at the short tiers the header plus 44px nav left less than that, clipping the bottom rows. |
| Mixer | The global touch floor pinned `.mix-msr-btn` to 44px `!important`; the landscape MSR strip is 30px high and scrolled horizontally at all three sizes. |
| Score | `.score-scroll` kept a max-content width with `margin: 0 auto`, and `.score-staff-canvas` stayed at a fixed 116px while zoomed 1.4; notes clipped horizontally and vertically. |
| Sound Pad | `.spg-shell` let the grid grow instead of shrink; the last pad row was clipped at 740×360 and 667×375. |
| DJ Deck | `.filter-switch button` kept a 44px floor and overflowed `.tone-stack` at 667×375. Separately, the pointer-fine short landscape still put the three 44px master trim keys in a 66px VU column, so Channel B covered the `−` key and `＋` stuck out past the console. |
| Sampler | In the Sampler host, `.wr-shell` and `.wr-canvas` kept a larger height than `.sampler-waveform-container`, clipping the waveform. |
| Sample Library | At 667×375 the `max-width: 700px` rule made `.sl-cats` sticky with `-12px` margins; inside the 156px-wide, 40px-tall `.sl-nav` scroller the sticky box stayed at the top, so only the first category was reachable. |
| Sound Browser | The 140px title column could not hold the title plus the Filters and AI buttons. The actions spilled into the search column and the search input painted over the AI button at 740×360 and 667×375. |

### 49.2 What changed

- **Drum Machine**: removed the body minimum height; the 932×430 landscape
  block now uses a 2px shell gap, no bottom padding, a 0 minimum header
  height, a 32px home link, hidden eyebrow, compact context padding and
  0 body minimum height. Mobile actions are 40px with 36px buttons.
- **Mixer**: the landscape MSR rule is scoped as `.mix-shell .mix-msr-btn`
  with `min-width: 0 !important; height: 30px; min-height: 30px !important`.
- **Score**: `ScoreStaff` now carries a computed `canvasHeight`
  (`max(116, ceil(maxStaffTop + 20))`), bound to `--staff-canvas-height`.
  The landscape tier stretches `.score-scroll` to 100% with no auto
  margins, sizes the staff card to `max-content` with a 100% minimum, and
  uses the computed canvas height.
- **Sound Pad**: in the landscape tier the grid gets `flex: 1 1 0` and the
  other shell bands get `flex: 0 0 auto`, so the grid scrolls inside the host.
- **DJ Deck**: at `max-width: 900px` and landscape height at most 560px the
  filter pair uses a 0 gap and 32px minimum-width buttons with tighter padding.
  The master preset stack is now applied at every pointer type, not only
  `pointer: coarse`, so all three trim keys stay inside the 66px VU column on
  a pointer-fine short landscape window.
- **Sampler**: `:host-context(.sampler-waveform-container)` constrains
  `.wr-shell` to 100% height with `min-height: 0` and hides overflow;
  `.wr-canvas` takes 100% height with border-box sizing.
- **Sample Library**: in the short landscape block `.sl-cats` is reset from
  the portrait sticky rule to `position: static`, `top: auto`, `z-index: auto`,
  `margin: 0` and no backdrop filter, so the rail scrolls normally.
- **Sound Browser**: `.sb-title` becomes `display: contents`; the heading is
  the first grid cell in column 1, `.sb-title-actions` sits right-aligned in
  the search row's column 2, and `.sb-search` reserves space for it with
  `margin-right: 120px` (192px when both Filters and AI are shown under 760px).

### 49.3 Measurements after the fixes (preview Chromium)

| Surface / check | 844×390 | 740×360 | 667×375 |
| --- | --- | --- | --- |
| Lists checked | 21 surfaces | 21 surfaces | 21 surfaces |
| Page horizontal overflow | 0px | 0px | 0px |
| Static clipping findings | 0 | 0 | 0 |
| Reachability / hit cover findings | 0 | 0 | 0 |
| Drum Machine controls reachable | 321 | 321 | 321 |
| Mixer MSR keys (inside host) | 18 keys, 29×30px, 0 clipped | same | same |
| Score notes / scroll range | 62 notes, scroll 898 > 726 | 62 notes, 898 > 698 | 62 notes, 898 > 625 |
| Sound Pad grid | 100/107 client/scroll, last pad in grid and hit | 62/107, hit | 64/107, hit |
| DJ LPF / HPF inside tone stack | 32×44px, both inside | 32×44px, both inside | 32×44px, both inside |
| DJ master trim keys | 54×44px, all inside 66px meter | same | same |
| Sampler waveform shell / container | 62 / 64px | 62 / 64px | 62 / 64px |
| Sample Library rail (9 cats + 4 packs) | 240 controls reachable | 240 | 240; nav 40px, scroll 982px |
| Sound Browser input→actions gap / hit | 15px, AI/search hit | 11px, filters/AI/search hit | 11px, filters/AI/search hit |
| Sound Browser controls/cards reachable | 117 (79 cards) | 89 (79 cards) | 89 (79 cards) |

- Sound Pad's last pad was hit-tested after scrolling `.spg-grid` to its end
  at all three sizes. Sample Library's categories and packs scroll inside
  `.sl-nav` (client height 40px, scroll height 982px at 667×375), and the
  category row's computed position is `static` with `margin: 0`.
- Sampler's `.wr-shell` (62px) fits its 64px `.sampler-waveform-container`
  and the 60px canvas fits the shell; the panel still scrolls inside
  `.sampler-main` (client 26px / scroll 350px at 740×360).
- Score's 62 notation buttons are all visible and reachable by scrolling, but
  adjacent chord/beat notes still share overlapping 44px hit layers (a
  pre-existing touch-layer trade-off, not a clipping change from this pass).
- Preview Chromium only, not a physical phone.

### 49.4 Checks

- Focused Jest specs changed in this pass (`score-view`, `sound-pad-grid`,
  `sampler`, `mixer`, `drum-machine`, `dj-deck`, `sample-library`,
  `sound-browser`) all pass.
- Development build passed after the final CSS adjustment. `git diff --check`
  clean.

## 50. Forty-fourth pass — §49 desktop and portrait regression check

### 50.1 Checks at 1440×900 and 390×844

The six remaining §49 surfaces — Drum Machine, Mixer, Score, Sound Pad,
Sampler and Sample Library — were checked at 1440×900 and 390×844 with the
header expanded, Pro mode and the coach shown. The short-landscape media query
reported `false` at both sizes.

- Page horizontal overflow was 0 on all six views at both sizes.
- Static clipping and scroll-into-view reachability found 0 failures at both
  sizes. Score still has the pre-existing overlap between adjacent note hit
  layers; its 64 controls are visible and reachable.
- Drum Machine (345 controls at 1440×900, 326 at 390×844), Mixer (61/86),
  Sound Pad (18/18) and Sample Library (240/240) kept their base desktop and
  portrait rules. Sample Library's portrait category rail remains sticky with
  its full-bleed margins at 390×844.
- Sampler's waveform rule was not limited to short landscape. It is now inside
  the same `@media (max-width: 932px) and (orientation: landscape) and
  (max-height: 430px)` tier as the Sampler's 64px waveform container.
- Before scoping, disabling the rule at 1440×900 and 390×844 produced identical
  geometry (Shell 160.8px / 70.4px, canvas 158.8px / 68.4px); after scoping the
  shell keeps the base `min-height: 100%` and `overflow-y: auto`. In the short
  landscape tier the container is 64px, shell 62px and canvas 60px at 844×390,
  740×360 and 667×375, with all 8 controls reachable and no page overflow.

### 50.2 Checks

- `sampler.component.spec.ts` and `waveform-renderer.component.spec.ts`:
  **35 tests / 2 suites passed**.
- Development build passed. `git diff --check` clean.


## 51. Forty-fifth pass — remaining 13 Studio surfaces at 1440×900 and 390×844

### 51.1 Verified in code first

The 13 surfaces not covered by §50 — Quick Session, Session View, Channel Rack,
Effects Rack, Vocal Suite, Performance, Mastering, AI Produce, Synthesizer,
Tuner, Plugin Store, Audio Recorder and Export — were measured at 1440×900 and
390×844 with the header expanded, Pro mode and the coach shown. Page horizontal
overflow, surface horizontal overflow, static hidden-ancestor clipping and
scroll-into-view reachability were 0 across all 26 combinations. The first pass
found four surfaces with real cover or clipping; each root was checked in code:

| Surface | Root found in code / measurement |
| --- | --- |
| AI Produce | `.ai-produce-shell` is a flex column capped by `.ai-produce-surface` (`height: 100%; overflow: auto`). Children kept default `flex-shrink: 1`; only the short-landscape tier set `flex: 0 0 auto`. The form card collapsed to 50px at 1440×900 and 30px at 390×844, so its inputs painted behind the later stage cards (5 hit failures at both sizes). |
| Synthesizer | `.synth-content` auto rows stretched to fill the 371px pane (two 162px rows); `.synth-section` kept `overflow: hidden`. Oscillator had 444px of content in a 160px box and 6 of its controls were clipped; envelope, LFO and mod wheel were also clipped. |
| Performance | `.performance-pad-grid` resolved auto rows to fit the grid window (74.5px at 390×844, 177.3px at 1440×900) while 1:1 pads measured 169.5px and 275px. Later rows painted over earlier pads; 5 `.performance-pad` centers hit another pad at 390×844. |
| Mastering | `.mastering-suite-container` and `.mastering-surface` are the same flex-column element with `height: 100%; overflow: auto`. Sections defaulted to `flex-shrink: 1`, collapsing the RTA section to 26px; its 146px canvas spilled over the genre panel and covered `AUTO-DETECT` and `TRAP` at 390×844. |

### 51.2 What changed

- **AI Produce**: added `.ai-produce-shell > * { flex: 0 0 auto; }` in the base
  sheet, so cards keep natural height and the surface scrolls.
- **Synthesizer**: added `grid-auto-rows: min-content; align-content: start` to
  the base `.synth-content` and `overflow: visible` to the base `.synth-section`
  (matching the existing short-landscape tier).
- **Performance**: added `grid-auto-rows: max-content` to `.performance-pad-grid`,
  so tracks take the pads' 1:1 height and the grid scrolls.
- **Mastering**: added `.mastering-surface > * { flex: 0 0 auto; }`, keeping
  panels at natural height in the scrolling surface.

### 51.3 Measurements after the fixes (preview Chromium)

| Surface / check | 1440×900 | 390×844 |
| --- | --- | --- |
| AI Produce form card / shell scroll | 1120×308; client 497 / scroll 1335 | 348×720; client 481 / scroll 2983 |
| Synthesizer content rows / scroll | 446px + 293px; client 371 / scroll 785; all sections client = scroll | active section 358 / 358 |
| Performance grid rows / overlap | 275px × 2; client 383 / scroll 578; 0 overlapping pairs | 169.5px × 4; client 335 / scroll 715; 0 overlapping pairs |
| Mastering surface / RTA | client 497 / scroll 1723; RTA 229px tall | client 476 / scroll 3594; RTA 272px tall; chips 44px, unobstructed |
| All 13 surfaces | 0 page overflow, 0 surface overflow, 0 static clipping, 0 hit failures | same |

The broad child-scroller probe still reports horizontal scroll inside the
intentional rails — the Synthesizer patch rail, Effects Rack wasm grids/slot
rail and Channel Rack step pads — all of which are `overflow-x: auto` children;
the surface containers themselves have 0 horizontal overflow. Preview Chromium
only, not a physical phone.

### 51.4 Checks

- `ai-produce.component.spec.ts`, `performance-mode.component.spec.ts`,
  `mastering-suite.component.spec.ts`, `synthesizer.component.spec.ts`:
  **68 tests / 4 suites passed**.
- Development build passed. `git diff --check` clean.


## 52. Forty-sixth pass — §51 CSS regression check at short landscape

### 52.1 Checks at 844×390, 740×360 and 667×375

The four §51 surfaces — AI Produce, Synthesizer, Performance and Mastering —
were checked at 844×390, 740×360 and 667×375 with the header expanded, Pro mode
and the coach shown. All 12 combinations had 0 page horizontal overflow,
0 surface horizontal overflow, 0 scroll-into-view reach failures, 0 static
clipping findings and 0 hit-cover failures.

| Surface | 844×390 | 740×360 | 667×375 |
| --- | --- | --- | --- |
| AI Produce controls / shell client→scroll | 7; 167→1143px | 7; 129→1143px | 7; 144→1711px |
| AI Produce form card height | 310px | 310px | 310px |
| Synthesizer controls / content client→scroll | 27; 128→988px | 19; 53→367px | 19; 68→367px |
| Synthesizer content overflow | `x: hidden`, `y: auto`; moved on scroll | same; moved | same; moved |
| Performance pads / row height / overlap | 8; 96px; 0 | 8; 58px; 0 | 8; 73px; 0 |
| Performance grid client / scroll | 107 / 107px | 69 / 69px | 84 / 84px |
| Mastering controls / surface client→scroll | 51; 165→2352px | 51; 127→2761px | 51; 142→2822px |
| Mastering RTA → genre chips gap | 229px tall; 190px gap | same | same |

### 52.2 Code verification and result

- **AI Produce**: the new base `.ai-produce-shell > * { flex: 0 0 auto; }`
  matches the rule the short-landscape tier already had; the form card stays
  310px and the shell scrolls all cards.
- **Synthesizer**: the base `grid-auto-rows: min-content; align-content: start`
  and `.synth-section { overflow: visible; }` match the existing short-landscape
  tier. Sections have `clientHeight = scrollHeight`; only `.synth-content`
  scrolls vertically (`overflow-y: auto`) and its 53–128px window moves on
  scroll. The patch rail remains an intentional `overflow-x: auto` child.
- **Performance**: computed `grid-auto-rows` is `minmax(44px, 1fr)` from the
  later short-landscape `.performance-grid` rule, overriding the base
  `max-content`. All eight pads sit in one row, their height matches the track
  (96/58/73px) and the grid needs no scroll at these sizes.
- **Mastering**: `.mastering-surface > * { flex: 0 0 auto; }` keeps every panel
  at natural height; the surface scrolls vertically (`overflow-y: auto`, scroll
  moved), the 229px RTA ends 190px above the genre chips at all three sizes,
  and all 51 controls are reachable and hit-tested.

No source changes were needed; this pass records the check only. Preview
Chromium only, not a physical phone.

### 52.3 Checks

- All four surfaces at all three sizes: 0 overflow, clipping, reachability or
  hit failures.
- No source change; the §51 development build remains current. `git diff
  --check` clean.


## 53. Forty-seventh pass — tablet-specific layout pass with e2e coverage

### 53.1 What was measured before the pass

All 25 Studio surfaces were scanned in preview Chromium at **820×1180**
(portrait tablet, mobile navigation), **1024×768** (landscape tablet, desktop
shell with a 344px central canvas) and **768×1024** (compact-mobile boundary).
The scanner checked page horizontal overflow, visible enabled controls clipped
by hidden/clip ancestors (axis-aware, stopping at scroll containers), hidden
surface scroll ranges, scroll-into-view reach and centre-point hit tests.

Before this pass, 820×1180 had 22/25 clean surfaces, 768×1024 had 24/25 clean,
and 1024×768 had 18/25 clean. The tablet-landscape failures were missing
`(min-width: 769px) and (max-width: 1024px) and (orientation: landscape)`
tiers:

| Surface | Before at 1024×768 / 820×1180 | Cause |
| --- | --- | --- |
| Drum Machine | Style bar 223px, pads/steps body 8px (`dm-shell` client 342→scroll 388) | Style bar wrapped into three rows inside the 344px canvas |
| Sound Browser | Header 479px, preset list 28px | Header stacked title, search, filters, categories, packs and recents |
| Sample Library | Header 89px + nav rails, sample grid 4px | Category and pack rails consumed the pane above the grid |
| Effects Rack | Params pane 52px tall (scroll 699px), knobs clipped at shell bottom | `er-body` grid gave the WASM row priority; compact column flow stopped at ≤900px |
| Piano Roll | Header 288px inside a 344px host; controls covered by the sticky header | 2-row compact header applied only to portrait / 1025–1280; landscape disclosure ended at 932px |
| Channel Rack | Channel metadata row collapsed to 0 width and controls overlapped (19 hit failures) | Wrapped row layout ended at ≤900px |
| Score | Header 174px; `score-scroll` extended 99px below the 344px hidden surface at 1024×768 (105px at 768×1024) | Compact single-row header stopped at ≤932 landscape and ≥1025 short desktop; 701–768 portrait had no compact rule |
| DJ Deck | At 820×1180, `.tone-stack` `overflow: clip` trimmed the 44px HPF button by 1px | Clip rule covered every width ≤932px, not only phones/short landscape |

### 53.2 Fixes and measured result

- **Drum Machine**: added a tablet-landscape block that keeps `.dm-style-bar`
as one horizontally scrollable 60px strip. `.dm-body` is now 125px tall and
scrolls its 2347px pad/step/inspector content; all pads, steps and inspector
controls are reachable.
- **Sound Browser**: tablet landscape now uses a 212px scrollable filter rail
left and a scrollable two-column preset list right; rail and list are each
282px tall (scroll ranges 1579px and 3128px). Title, search and AI Search stay
on the top row.
- **Sample Library**: same two-pane model — header 56px, 196px nav rail left,
638px grid right; nav and grid are each 268px tall (scroll ranges 953px and
2348px).
- **Effects Rack**: compact column flow now runs to ≤1024px; `.er-body` is a
281px scroller (751px content), `.effects-rack-params` is 260px tall with its
699px parameter list scrollable. The WASM rail now has 2px top padding so its
−2px hover transform settles inside the clipped rail.
- **Piano Roll**: extended the landscape disclosure tier to 769–1024px. The
header is now 57px (from 288px), the secondary rail is behind the 81×38 Tools
button, and the note grid remains reachable in the host scroller.
- **Channel Rack**: wrapped channel rows now apply through 1024px as well;
`.channel-rack-list` is a 281px scroller (838px content) and each channel row
wraps its step lane below the metadata instead of collapsing to 0 width.
- **Score**: added the compact one-row tablet-landscape header (32px at
1024×768, actions inline) and extended the desktop portrait compact block to
701–768px. The scroll pane is 245px tall at 1024×768 and 457px at 768×1024,
with `score-surface` clientHeight equal to scrollHeight at every tested size.
Also fixed the same hidden-scroll base bug on regular desktop (1440×900: header
130px, scroller 255px, surface 497/497px).
- **DJ Deck**: scoped the `.tone-stack` clip rule to `(max-width: 768px)` and
short landscape `(orientation: landscape) and (max-height: 500px)`; the 820px
portrait tablet now reports 0 clipping findings.

### 53.3 Verification

- Preview Chromium sweep after the fixes, all 25 surfaces × 3 tablet sizes:
  **24/25 clean at each size** (0 page overflow, 0 clipping, 0 hidden-surface
  scroll, 0 reach failures). The only remaining findings are Score's documented
  adjacent-note touch-layer overlap (14 hit failures at 1024×768 and 768×1024,
  17 at 820×1180); Score CSS was not changed for that pre-existing hit layer.
- Regression checks after the fixes: the seven touched surfaces at 1440×900 and
  912×768 had 0 findings, and all 4 tablet-size spots (plus 1440×900) on Score
  had 0 page overflow and 0 clipped controls.
- Added a tablet loop in `tests/e2e/studio-quality-sweep.spec.ts` covering the
  22 Studio views at 820×1180 and 1024×768 (workspace attribute, canvas width
  >600px and height >180px, no page horizontal overflow, transport controls
  visible, no page errors). At 1024×768 it also asserts usable pane heights for
  Drum Machine, Sound Browser, Sample Library, Effects Rack, Channel Rack,
  Piano Roll and Score.
- `npx tsc --noEmit -p tsconfig.spec.json` passed; development build passed;
  `git diff --check` clean. Local Playwright runner could not launch Chromium in
  this sandbox (`libglib-2.0.so.0` missing), so the exact test assertions were
  checked on the managed preview at `/studio-classic?view=…` for the seven
  regression views (canvas 732×760 portrait, 932×414 landscape; pane heights
  136/292/278/291/291/56/255px at 1024×768; 0 overflow). Preview Chromium only,
  not a physical tablet.


## 54. Forty-eighth pass — Score hover matches the nearest-note tap

### 54.1 What was verified before the pass

The Score hit-layer overlap left open in §53 was re-checked in the live app at
1024×768 rather than treated as a hit-test failure. `selectNote()` and
`selectFromCanvas()` already resolve pointer clicks through `noteAtPoint()`, so
clicks on an overlapped note select the nearest note: on a chord where the
D♯3 center was covered by B2's hit span, the click selected D♯3. The actual
defect was the visual pointer state: CSS `:hover` follows DOM paint order, so
hovering that same D♯3 center highlighted B2's label and head while the next
click selected D♯3. The 44px touch layers still overlap by design; only the
mismatch between pointer feedback and tap resolution was open.

### 54.2 What changed

- Replaced CSS `.score-note:hover` styling with a `hoveredNote` signal and an
  `.is-hovered` class on the note resolved by `noteAtPoint()` on `pointermove`.
  The label and head glow now follow the same nearest-note rule as the tap.
- Hover clears on `pointerleave`, on scroll, and when a note is selected or the
  selection is cleared. Touch pointers are ignored so a tap does not leave a
  sticky hover state.
- Added a component spec with two chord tones at the same onset: hovering the
  lower head highlights only that note, even though the later note paints above
  it, and `pointerleave` clears the hover.

### 54.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/score-view/score-view.component.spec.ts --runInBand` | **24/24 passed** (new hover-resolution case) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview at 1024×768, D♯3 center covered by B2 | hover label **only D♯3**; click **D♯3**; pointer leave clears hover |
| `git diff --check` | **clean** |

Preview Chromium only, not a physical touch device. The §53 Score hit-layer
finding is closed: pointer selection was already correct, and hover feedback
now agrees with it.


## 55. Forty-ninth pass — landscape-phone top-bar scroll affordance

### 55.1 What was measured before the pass

At 844×390 the two top-bar rows were horizontal scrollers with hidden
scrollbars and no edge affordance: `.comp-topbar-center` had client width 772px
for 884px of content, and `.comp-topbar-tools` had 836px for 1017px. Both
hard-clipped the next control at the right edge. The short-landscape rules
below 932px and the ≤900px landscape tier both set `overflow-x: auto`, but no
fade or other cue marked the clipped row as swipeable.

### 55.2 What changed

- Template references and scroll listeners now track the transport row and the
  context-tools row. A signal records whether hidden content remains to the
  left or right; it updates on scroll, window resize, initial load, fonts load
  and header toggle.
- `.comp-scroll-left` / `.comp-scroll-right` apply a 20px / 24px gradient mask
  only in the landscape-phone tier (`max-width: 932px`, landscape,
  `max-height: 480px`). A row that fits has no mask, and a row scrolled fully
  to an end drops the mask on that end so its last control stays fully opaque.
- Added two component tests for right-only, both-edges, left-only and
  no-overflow states.

### 55.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/studio.component.spec.ts --runInBand` | **161/161 passed** (2 new scroll-affordance cases) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview at 844×390, both rows at `scrollLeft=0` | `comp-scroll-right` and right-edge mask on both rows |
| Preview at 844×390, mid-scroll | `comp-scroll-left comp-scroll-right` and both-edge mask on both rows |
| Preview at 844×390, end-scroll | `comp-scroll-left` and left-edge mask only; right edge opaque |
| Preview at 1024×768, 390×844 and 740×360 | no mask outside the landscape-phone tier or when a row fits |
| `git diff --check` | **clean** |

Preview Chromium only, not a physical touch device.


## 56. Fiftieth pass — quick-start lane on portrait tablets

### 56.1 What was verified before the pass

In code, the Arrangement quick-start lane was gated by
`uiService.isCompactMobile()` and its CSS was inside `@media (max-width: 768px)`.
Portrait tablets run the mobile navigation shell (`showMobileNav()` is true,
`isCompactMobile()` is false), so at 820×1180 the lane was absent even with
Beginner Mode off. The main workspace was a flex row with the 64px rail and the
724px canvas, and adding the lane as a third flex child would have squeezed that
row.

### 56.2 What changed

- Added `showQuickStartLane()`, which shows the lane on any
  `showMobileNav()` tier while Arrangement is active and Beginner Mode is off.
  The template section and a `.comp-has-quick-start` class on `.comp-main` use
  the same gate.
- Extended the lane styles to portrait tablets (`769–1024px`, portrait), and
  switched `.comp-main` to a two-column grid only while the lane is present:
  the lane spans the top row, with the rail below in column 1 and the canvas in
  column 2. Other views keep the original flex row.
- Tablet lane height cap raised to `min(48vh, 380px)` so the expanded quick
  chips and next-step row fit without an inner scroll.
- Added a component test for phones/portrait tablets, desktop, Beginner Mode
  and non-Arrangement views.

### 56.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/studio.component.spec.ts --runInBand` | **162/162 passed** (new lane-gating case) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview 820×1180, collapsed lane | lane 804×110, canvas 732×642, view 564 tall, 0 page overflow |
| Preview 820×1180, expanded lane | lane 804×323 with client = scroll (no inner scroll), 6 chips at 44px, next-step buttons visible, canvas 732×427 |
| Preview 390×844 phone | lane 374×106, flex column main, canvas 390×441, 0 page overflow |
| Preview 1024×768 landscape tablet | lane hidden, main flex row, canvas 932×414 |
| Preview 820×1180 Mixer | lane hidden, main flex row, canvas 732×760 |
| `git diff --check` | **clean** |

Preview Chromium only, not a physical tablet.


## 57. Fifty-first pass — Performance Grid scene-row launch rail

### 57.1 What was verified before the pass

`PerformanceGridComponent` already had a `selectedRow` signal and a `launchRow()`
method, and the spec exercised `launchRow()` directly. No template control called
either: the HTML only rendered the track columns and their clip cells, so the
row launch was unreachable from the UI. Live at 1440×900 the matrix showed three
track columns and eight scene rows with no row-launch affordance; `selectedRow()`
stayed `null` throughout.

### 57.2 What changed

- Added a `.scene-row-rail` beside the track columns with a header matching the
  track header markup and eight launch buttons aligned to the eight scene rows.
  A button is enabled only when at least one track has a captured pattern in
  that row, and calls `launchRow(row)` to recall the filled slots across tracks.
- Added `rowHasContent(row)` for the enabled state and accessible labels/titles
  for captured and empty scenes. Dark mode, focus-visible, forced-color-safe
  contrast, touch sizing and reduced-motion rules are covered.
- Added a DOM spec that renders the rail, checks eight buttons, verifies the
  captured row is enabled while the empty row is disabled, and taps the row to
  call `recallPatternSlot`.

### 57.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/performance-grid/performance-grid.component.spec.ts --runInBand` | **15/15 passed** (new rail case) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview 1440×900 alignment | rail header 76×54 at y1254 matches track header 96×54 at y1254; rail buttons 76×96 at y1318/1424/1530 match cells 96×96 at the same tops |
| Preview 1440×900 tap | row 1 fetched and enabled, hit-test true, real mouse click called `recallPatternSlot(track, "slot-0")`; page overflow 0 |
| Preview 390×844 alignment | rail header and track header both 57px; rail buttons 96px match cell 96px at y705/811/917; page overflow 0 |
| `git diff --check` | **clean** |

Preview Chromium only, not a physical phone.


## 58. Fifty-second pass — Effects Rack per-track LFO surface

### 58.1 What was verified before the pass

§10.5 milestone 2 closed the per-track LFO controls in the Channel Rack and
left the Effects Rack surface as a follow-up. In code, `EffectsRackUiComponent`
had no LFO state, methods or template controls, and live at 1440×900 the rack
showed only inserts, slots and effect parameters. The selected synth track
already carried `synthParams.lfo`, which the Synth view and Channel Rack share.

### 58.2 What changed

- Added a compact Track LFO strip at the top of the Effects Rack parameters
  pane for any selected track with `synthParams`. It exposes the same four
  waveforms, cutoff/pitch/volume targets, rate and depth controls as the
  Channel Rack.
- `updateLfoParam()` merges with the track's existing LFO defaults and writes
  through `MusicManagerService.updateSynthParams(track.id, { lfo })`, so the
  value stays undoable, persists in the project snapshot and matches the Synth
  view and Channel Rack. The strip is hidden for tracks without `synthParams`.
- Styled for the existing rack theme, dark mode variables, narrow phones,
  coarse pointers, focus-visible rings and reduced-motion scope.
- Added a component spec that checks the strip is absent without a synth patch,
  mounts it with one, clicks waveform and target buttons, drives the range
  inputs and asserts the manager receives the updated LFO fields.

### 58.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/effects-rack-ui/effects-rack-ui.component.spec.ts --runInBand --silent` | **25/25 passed** (new LFO wiring case) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview 1440×900, Velvet Rhodes | strip 934×52 at y596, inside the 239px params pane; 0 page overflow; click and input set square/pitch/12.5/0.75 on the track |
| Preview 390×844 phone | strip 332×156 inside the params scroller; all 9 controls within 36px buttons / 32px sliders; 0 page overflow |
| `git diff --check` | **clean** |

Preview Chromium only, not a physical phone. The LFO output is the existing
engine graph path; no audio listening pass was done.


## 59. Fifty-third pass — persisted Scale Lock and Note Repeat preferences

### 59.1 What was verified before the pass

§29.6 recorded that Scale Lock and Note Repeat stay opt-in and had no persisted
preference. In code, `LiveEngineService` initialized `scaleLock` and
`arpeggiatorEnabled` to `false`; `setScaleLock()` and
`setArpeggiatorEnabled()` only wrote those signals, and the service neither
read nor wrote local storage. The Performer and Transport Note Repeat both use
this engine state.

### 59.2 What changed

- Added `live-performance-prefs.ts` with a versioned JSON record
  (`smuve_studio_live_performance_prefs`) holding `scaleLock` and `noteRepeat`.
  Parsing drops malformed or non-boolean fields and returns `{}` for corrupt
  records, so first-time sessions still ship both toggles off.
- `LiveEngineService` now reads the saved record in its constructor and writes
  it whenever Scale Lock or Note Repeat changes. A fresh engine restores both
  opt-ins across a reload, including Note Repeat started from the Transport bar.
- Set restores still apply the set's own saved live rig; a malformed local
  preference never throws inside the engine constructor.
- Added pure parser/serializer specs and engine specs for off defaults, save and
  restore on a fresh engine, partial preference writes and corrupt records.

### 59.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/services/live-performance-prefs.spec.ts src/app/services/live-engine.service.spec.ts --runInBand --silent` | **56/56 passed** (new preference and restore cases) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview reload check | Not run: the managed browser returned the cloud environment resource limit after the first call; the fresh-engine restore is covered by the Jest reload test |
| `git diff --check` | **clean** |

No audio device or physical phone was used. The engine already had the live
Note Repeat and Scale Lock paths; this pass only persists and restores their
opt-in state.


## 60. Fifty-fourth pass — long-press click latch without a time limit

### 60.1 What was verified before the pass

§11.4 recorded that the Performance Grid long-press suppression expired 700 ms
after release. In code, `PerformanceGridComponent` armed `suppressClickUntil`
from a `LONG_PRESS_SUPPRESS_MS` constant and `toggleClip()` ignored every click
before that deadline. On a slow device, the browser's release click can arrive
after the deadline and launch the scene the hold just overwrote.

### 60.2 What changed

- Replaced the time window with a one-shot `suppressNextPointerClick` latch. The
  latch is armed when a long press captures the scene and stays armed until the
  paired pointer click is swallowed, however late it arrives.
- `toggleClip()` now receives the DOM click event and lets keyboard/assistive
  activation through (`detail === 0` / empty `pointerType`). The pending pointer
  click is still swallowed separately, and a fresh pointerdown clears any stale
  latch when no release click arrived (for example after `pointercancel`).
- Removed the `LONG_PRESS_SUPPRESS_MS` constant and deadline field.

### 60.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/performance-grid/performance-grid.component.spec.ts --runInBand --silent` | **17/17 passed** (new slow-click, keyboard and stale-latch cases) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/studio-touch-gestures.spec.ts --list` | **3 tests listed** |
| Development build | **passed** |
| `git diff --check` | **clean** |

The browser touch e2e run was not executed on this host because local Chromium
still lacks its system libraries; the managed preview was unavailable from the
previous turn's cloud resource limit. The gesture logic is covered by the Jest
spec and the existing touch e2e spec remains listed.


## 61. Fifty-fifth pass — cloud versions inside the Sets browser

### 61.1 What was verified before the pass

§9.4 recorded that the Sets browser read only IndexedDB and that cloud version
history lived in a separate panel whose restore went through
`importProjectBundle`. In code, `toggleSetVersions()` loaded only
`listLocalVersions()`. The cloud panel called `restoreVersion()`, which always
imported the payload through `importProjectBundle()`, wrote an `import` record
and queued another cloud push after `restoreFromBackup()` had already preserved
the version.

### 61.2 What changed

- Expanding a set in the Sets browser now reads its device versions and its
  cloud snapshots together. Cloud loading runs beside the local strip, and an
  unreachable cloud shows the device versions with an offline note.
- Added cloud version rows to the expanded strip. Their Restore action calls
  `restoreSetCloudVersion()`, which targets that set's project id, restores it
  through `restoreVersion()`, closes the Sets browser and refreshes the shelf.
- Added `ProjectWorkspaceService.restoreVersionBundle()` and shared the bundle
  adoption steps with `importProjectBundle()`. Version restores save a `manual`
  record and do not queue a second cloud push; imports still keep their
  existing `import` source and queue option.

### 61.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/studio.component.spec.ts src/app/studio/project-workspace.service.spec.ts --runInBand --silent` | **258/258 passed** (new cloud list and restore cases) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| Preview Chromium check (1440×900, seeded IndexedDB, mocked `/api/cloud` responses) | **passed** — expanded strip showed device row `v3 · Local Device Cut` and cloud row `v4 · Cloud Cut` from Studio Web; restore confirmed, closed the browser, selected `Cloud Cut`, loaded `Cloud Lead` and `restored from cloud`, saved a `manual` record, made **1** cloud push and logged **0** page errors |
| `git diff --check` | **clean** |

The tests exercise the cloud list beside device versions, the set-scoped
restore call and the no-duplicate-push workspace path. The preview check used
real Chromium against the running app with a test cloud route, not a physical
cloud account.


## 62. Fifty-sixth pass — sequenced drum pad saturation and cloud-history e2e

### 62.1 What was verified before the pass

§10.4 listed drum pad saturation as unverified. In code,
`DrumMachineComponent` stored `params.saturation` on pads and copied it into
step params, but `MusicManagerService.playStep()` passed only the track's
`synthParams` plus choke and voice-cap extras to the engine, so sequenced drum
notes never received their pad's decay, cutoff, resonance, saturation or pan.
`AudioEngineService.buildVoiceGraph()` also never read `p.saturation`, so even
the live pad audition ignored saturation. Pad parameter edits and kit changes
also left existing steps with their old parameter values.

### 62.2 What changed

- `buildVoiceGraph()` now inserts a per-voice `WaveShaperNode` between the
  panner and VCA when `p.saturation > 0`. The curve is a tanh drive (1× to 8×),
  1025 points with odd symmetry and `oversample = '2x'`; zero or absent
  saturation bypasses the stage.
- `MusicManagerService.playStep()` now merges drum note params over the track's
  `synthParams` and uses the drum note's `params.pan` when no explicit note pan
  exists.
- `DrumMachineComponent.updatePadParam()` and `applyKit()` now copy their
  changes onto existing steps for that pad, so a kit swap or knob edit updates
  the whole pattern.
- Added a browser e2e regression in `tests/e2e/studio-sets-browser.spec.ts`
  for §61: it seeds one device version and one mocked cloud snapshot, checks
  both rows in the expanded set strip, restores the cloud row, then verifies
  the open set, stored manual record and one cloud push.

### 62.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/services/audio-engine.service.spec.ts -t "buildVoiceGraph" --runInBand --silent` | **14/14 passed** (including new saturation-curve and bypass cases; 109 skipped by the filter) |
| `npx jest src/app/studio/drum-machine/drum-machine.component.spec.ts src/app/services/music-manager.service.spec.ts --runInBand --silent` | **214/214 passed** (new parameter propagation and sequenced pad params cases) |
| Full audio-engine spec | 2 pre-existing failures in unrelated song-mode setup (`masterWorkletTruePeak` undefined); the new voice tests pass |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/studio-sets-browser.spec.ts --list` | **8 tests listed**, including the new cloud/device restore test |
| Local Playwright run of the new test | Not completed: its web server was killed with exit 137 by the host memory limit; the same flow passed in preview Chromium in §61 |
| Development build | **passed** |
| `git diff --check` | **clean** |

Nothing was auditioned by ear. Saturation is verified by the voice-graph spec;
hardware audio output was not available.


## 63. Fifty-seventh pass — song-mode test stub and rail grouping

### 63.1 What was broken

- Two `AudioEngineService · Sprint A4 (Song Mode)` tests failed because their
  bare-instance helper predated the master true-peak signals. `start()` calls
  `resetLoudnessMeasurement()`, which writes `masterWorkletTruePeak` and
  `masterWorkletTruePeakOver`, so the helper needed those signal stubs (plus a
  null `masterWorkletNode`). This was a stale test setup, not an engine fault.
- §9.4 listed the rail's `More Tools` group as a temporary home for Performer
  on tablets. It existed only because `railGroups()` added every ungrouped
  visible view into a fifth group instead of filtering tier-hidden views from
  the four normal stages.

### 63.2 What changed

- Added `masterWorkletTruePeak`, `masterWorkletTruePeakOver` and
  `masterWorkletNode` to `makeSongBareEngine()`.
- Moved `performer` into the `mix` (Mix & Polish) surface group, removed the
  `more` group from `STUDIO_SURFACE_GROUPS`, and made `railGroups()` filter
  hidden views from each stage and drop empty groups. The mobile drawer still
  gets every view through the same workflow groups, and the desktop rail hides
  Performer as before. Updated the Studio guide entry to list Performer under
  Mix & Polish.
- Added a rail test for a mobile-nav shell: Performer appears in Mix & Polish
  and no `more` group is emitted.

### 63.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/services/audio-engine.service.spec.ts --runInBand --silent` | **123/123 passed** |
| `npx jest src/app/studio/studio.component.spec.ts -t "rail groups" --runInBand --silent` | **4/4 passed** |
| `npx jest src/app/studio/studio-surfaces.spec.ts --runInBand --silent` | **5/5 passed** |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Development build | **passed** |
| `git diff --check` | **clean** |

The rail change was not reviewed in a browser this pass; it is verified by the
component catalogue and rail unit tests.


## 64. Fifty-eighth pass — rail browser check and chat command capture

### 64.1 What was verified before the pass

- §63 moved Performer into Mix & Polish and removed the More Tools group; its
  unit tests passed, but the rail was not viewed in a browser yet.
- §12.4 listed no browser or e2e pass for the chat flow. Driving `/ai totalcontrol`, `/track add Bass` and
  `/tracks list` in preview Chromium worked, but the natural-language request
  `mute the bass` while the onboarding question
was on screen also produced `Filed — Experience level: mute the bass`. The
interview capture ran before routing and did not exclude explicit app control
requests. The command still executed afterward, so the profile was polluted
without blocking the action.

### 64.2 What changed

- `ChatbotComponent.interviewAnswerCandidate()` now rejects
  `isExplicitAppControl(trimmed)`, the same pure detector the router uses for
  navigation and app commands. Requests such as `mute the bass`, `delete the
  bass track` and `switch to the mixer` are no longer filed as interview
  answers.
- Added those phrases to the existing interview-capture unit test.
- Added `tests/e2e/chatbot-control-flow.spec.ts`: it seeds an authenticated
  session, opens the advisor from `/hub`, enables Total Control, adds a bass
  track, runs natural-language `mute the bass` while the interview card is
  live, checks `bass: mute applied.` and no `Filed —` note, then reads
  `/tracks list` as `1. bass (midi) [MUTED]`.
- No rail code change was needed after the browser check.

### 64.3 Verification

| Check | Result |
| --- | --- |
| Preview Chromium at 1440×900 | rail groups were Create & Jam, Song Builder, Mix & Polish, Sounds & Packs; no More Tools group; Performer absent |
| Preview Chromium at 820×1180 | rail and full tool drawer both showed Performer under Mix & Polish |
| Preview Chromium chat run after rebuild | `/ai totalcontrol` → `/track add Bass` → `mute the bass` → `/tracks list`: EXECUTED, `bass: mute applied.`, `1. bass (midi) [MUTED]`, and no `Filed —` note |
| `npx jest src/app/components/chatbot/chatbot.component.spec.ts --runInBand --silent` | **103/103 passed** |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/chatbot-control-flow.spec.ts --list` | **1 test listed** |
| Development build | **passed** |
| `git diff --check` | **clean** |

The e2e spec was not run through the local Playwright runner this pass; its web
server was previously killed by the host memory limit. The same flow was run in
preview Chromium against the rebuilt bundle instead.


## 65. Fifty-ninth pass — music requests out of interview capture and phase limitation

### 65.1 What was verified before the pass

`interviewAnswerCandidate()` rejected explicit app and navigation commands, but
it did not ask the music router whether the reply was a music-creation request.
During onboarding, `add a bass` therefore reached `ChatMusicCommandEngineService`
and could also be filed as an interview answer (`Experience level: add a bass`).
The music service already had the routing logic in `tryExecute()`, but that
method mutates the session, so interview capture needed a pure screen.

### 65.2 What changed

- Added `ChatMusicCommandEngineService.isMusicRequest(text)`, a pure screen for
the composition intents and the slash/natural music command families. It never
mutates tracks, tempo or undo history and ignores pending confirmations.
- `ChatbotComponent.interviewAnswerCandidate()` now rejects
  `this.chatMusic?.isMusicRequest(trimmed)` alongside explicit app control.
- Added unit coverage for `add a bass`, `write me a melody`, chord playback,
  slash commands and composition intents, plus non-music replies such as genre
  and experience answers.
- Added a second browser test in `tests/e2e/chatbot-control-flow.spec.ts`: with
  the onboarding card live, `add a bass` must reach the music engine and leave
  no `Filed —` note, then `/tracks list` must show the Bass track.

### 65.3 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/services/chat-music-command-engine.service.spec.ts src/app/components/chatbot/chatbot.component.spec.ts --runInBand --silent` | **166/166 passed** |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/chatbot-control-flow.spec.ts --list` | **2 tests listed** |
| Preview Chromium after rebuild | onboarding card was live; `add a bass` created `Bassline planted in C minor`, `/tracks list` showed `1. Bass (midi)`, no `Filed —` note; after Full-Control was toggled off, another `add a bass` showed the Full-Control warning and still no `Filed —` note |
| Development build | **passed** |
| `git diff --check` | **clean** |

The second e2e test was not run through the local Playwright runner; its flow was
run in preview Chromium against the rebuilt bundle.

### 65.4 Next open gap closed: phase correlation limitation

§5 still claimed phase correlation reported `UNAVAILABLE` for lack of a stereo
tap. Code verification shows the opposite: `lufsSplitter` feeds separate
`lufsAnalyserLeft` and `lufsAnalyserRight` analysers and `pollOutputMeters()`
writes `phaseCorrelation(left, right)` into `outputCorrelation`;
`AudioEngineService.getTrackCorrelation()` builds a per-track stereo splitter
with left/right analysers; and `MixerComponent` reads the engine signal with
`phaseCorrelationAvailable = true` (covered by
`mixer.component.spec.ts`). §5 is updated to closed with this evidence.


## 66. Sixtieth pass — shared music-request classifier and MIDI-mapping browser gap

### 66.1 What was refactored

`isMusicRequest()` had copied the router's slash and natural-language regex
list, so the interview screen and `tryExecute()` could drift. The matching now
lives in one exported pure function, `classifyMusicRequest(text)`, which returns
a typed intent (`help`, `beat`, `drums`, `bass`, `chords`, `melody`,
`chordProgression`, `tempo`, `preview`, `stop`, `undo`, `clear`) or null.
`tryExecute()` calls it once, applies the Full-Control gate and clear prompt,
then dispatches through `executeMusicRequest()`. The old `trySlashCommand()` and
`tryNaturalCommand()` matchers are gone. The pure beat-argument and chord
progression parsers moved to module scope so the classifier can use them
without touching service state. `isMusicRequest()` keeps the composition
intent checks and otherwise returns `classifyMusicRequest(trimmed) !== null`.

### 66.2 Agreement test

Added `agrees between the interview screen and the music router` to
`chat-music-command-engine.service.spec.ts`. It checks 25 phrases — creation
requests, slash commands, playback/undo commands and non-music replies — and
requires `service.isMusicRequest(text)` to equal `service.tryExecute(text) !==
null` for every phrase. This guards the two paths against drift.

### 66.3 Next open gap closed: §29.6 browser coverage

`studio-quality-sweep.spec.ts` already runs mixer and Sampler checks in
Chromium at four viewports, so the remaining uncovered piece was the
Performance pad MIDI mapping panel. Added a browser test that opens the panel,
checks eight rows and the `MIDI NOTE MAP` title, changes the first pad slider to
42, and checks the stored `smuve_performance_pad_midi_map_v1` record. The same
flow was run in preview Chromium after rebuilding: 8 rows, first number `42`,
stored value `42`, stored version `1`.

### 66.4 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/services/chat-music-command-engine.service.spec.ts src/app/components/chatbot/chatbot.component.spec.ts --runInBand --silent` | **167/167 passed**, including the agreement test |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/studio-quality-sweep.spec.ts --list` | **83 tests listed**, including the new MIDI mapping test |
| Preview Chromium after rebuild | `MIDI NOTE MAP`, 8 rows, slider set to `42` updated the row and stored `42` in `smuve_performance_pad_midi_map_v1` |
| Development build | **passed** |
| `git diff --check` | **clean** |

The MIDI mapping browser test was not run through the local Playwright runner;
its flow was run in preview Chromium against the rebuilt bundle.


## 67. Sixty-first pass — per-track LFO modulation matrix

### 67.1 Verified gap

§10.4 said the per-track LFO had three rack controls but no modulation matrix.
Code verification agreed: `LfoState` held one `target` and one `depth`, and
`buildVoiceGraph()` created one LFO depth gain for that single destination.

### 67.2 What changed

- `LfoState` now accepts an optional `routes` map for cutoff, pitch, volume and
  pan. `resolveLfoRoutes()` returns active routes; when no matrix exists it
  falls back to the legacy single target/depth route.
- `buildVoiceGraph()` creates one LFO oscillator and one depth gain per active
  matrix route. Each route writes its own depth into filter cutoff, pitch,
  volume or pan. A saved matrix replaces the legacy single route.
- Effects Rack adds a **Modulation matrix** block under Track LFO with four
  depth sliders. Edits save into the selected track's `synthParams.lfo.routes`.
  The single Target/Depth controls in Effects Rack, Channel Rack and Synth view
  clear the matrix when touched, so they return to one destination.

### 67.3 Checks

| Check | Result |
| --- | --- |
| `npx jest src/app/services/audio-engine.service.spec.ts src/app/studio/effects-rack-ui/effects-rack-ui.component.spec.ts src/app/studio/channel-rack/channel-rack.component.spec.ts src/app/studio/synthesizer/synthesizer.component.spec.ts --runInBand --silent` | **181/181 passed** |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `npx playwright test tests/e2e/studio-quality-sweep.spec.ts --list` | **84 tests listed**, including the new modulation matrix test |
| Preview Chromium after rebuild | Effects Rack showed 4 matrix rows for Velvet Rhodes; setting cutoff 25% and pitch 50% stored `routes: {cutoff: 0.25, pitch: 0.5, volume: 0, pan: 0}` and both values survived a reload |
| Development build | **passed** |
| `git diff --check` | **clean** |

The modulation matrix browser test was not run through the local Playwright
runner; the flow was run in preview Chromium against the rebuilt bundle.


## 68. Sixty-second pass — knowledge base behind an on-demand chunk

### 68.1 Verified gap

§12.4 said the 30 added entries made the initial bundle heavier and that moving
knowledge data behind a lazy boundary was the fix. Code verification found the
chatbot is already a deferred chunk, so the entries were not in the index
scripts. The production build measured `chatbot-component` at **281.12 kB raw /
74.76 kB transfer**, with the 77 entries packed into that chunk and loaded at
startup by `@defer (on immediate)`.

### 68.2 What changed

- Moved the 77 reviewed entries to `src/app/services/smuve-knowledge-data.ts`.
- `SmuveKnowledgeEngine` now loads that module through dynamic `import()` once
  and caches the promise. All query methods (`getAllKnowledge`, `getByCategory`,
  `getByTags`, `search`, `getRandomByCategory`, `getCounts`, `generateLesson`)
  return promises.
- Updated chatbot prompt grounding, offline fallback, lesson actions and the
  Total Control `/knowledge`, `/teach`, `/sync-kb` and `/market-intel` paths to
  await the engine. Tests were updated for the async API.

### 68.3 Measured result

| Build | Before | After |
| --- | --- | --- |
| `chatbot-component` chunk | 281.12 kB raw / 74.76 kB transfer | **230.42 kB raw / 60.63 kB transfer** |
| Knowledge data chunk | inside chatbot chunk | **51 kB raw, separate chunk** |
| Initial total | 1.60 MB | 1.60 MB (unchanged) |

### 68.4 Checks

| Check | Result |
| --- | --- |
| `npx jest src/app/components/chatbot/chatbot.component.spec.ts src/app/services/smuve-knowledge-engine.spec.ts src/app/services/smuve-total-control.service.spec.ts --runInBand --silent` | **136/136 passed** |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Production build | **passed**; no budget warning; knowledge entries found in one 51 kB chunk, not in `index.html` |
| Preview Chromium | after opening the assistant, the knowledge chunk was not requested; `/knowledge mixing` loaded it and returned `Gain Staging Without Rituals` with its action and related entries |
| `npx playwright test tests/e2e/chatbot-control-flow.spec.ts --list` | **3 tests listed**, including the new on-demand knowledge test |
| `git diff --check` | **clean** |

The new browser test was not run through the local Playwright runner; the flow
was run in preview Chromium against the production build.


## 69. Sixty-third pass — failed knowledge chunk fails softly, and dead synth cleanup verified

### 69.1 Soft failure after the lazy knowledge split

`SmuveKnowledgeEngine.loadKnowledgeBase()` used to reject when the dynamic
import failed, so a missing or offline chunk could bubble through the chat and
knowledge paths. It now catches the failure, sets `loadFailed`, returns an empty
list, and retries on the next call instead of caching the error.

The chatbot and Total Control now use that flag to reply instead of failing:
- Chatbot: explicit teach/learn requests, offline fallback, ALL-CAPS domain
  requests and lesson actions say `The knowledge library is unavailable right
  now` while keeping the session and studio controls available.
- Total Control: `/knowledge`, `/knowledge [topic]`, `/teach`, `/sync_kb` and
  `/market-intel` return `Knowledge library is unavailable right now. Studio
  commands still work; try again when the connection is back.`
- Live prompt grounding still builds when the chunk is missing; it simply has no
  curated entries to add.

New tests cover the rejected loader in the engine (empty results, `loadFailed`
true, retry succeeds), soft knowledge command replies, and soft chat and lesson
replies.

### 69.2 Next open gap closed: §15.3 unreferenced synth files

Code verification found `advanced-synth.ts`, `subtractive-synth.ts` and
`synth-classes.spec.ts` are already absent from the tree; the legacy synth stack
was removed in `1652faa5`, and `git ls-files` plus a repository grep show no
references left. The only stale reference was a comment in
`audio-engine.service.ts`, which now describes the removed legacy stack without
naming the deleted spec. §15.3 is marked closed.

### 69.3 Checks

| Check | Result |
| --- | --- |
| `npx jest src/app/services/smuve-knowledge-engine.spec.ts src/app/services/smuve-total-control.service.spec.ts src/app/components/chatbot/chatbot.component.spec.ts --runInBand --silent` | **139/139 passed**, including the failed-loader and soft-reply tests |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Production build | **passed**; no budget warning; `chatbot-component` **232.01 kB raw / 60.89 kB transfer**, knowledge data still a separate **51 kB** chunk, initial total **1.60 MB** |
| Preview Chromium, knowledge chunk request aborted | `/knowledge mixing` replied `Knowledge library is unavailable right now`; after unblocking, the retry loaded the chunk and returned `Gain Staging Without Rituals`; a fresh offline question with the chunk blocked returned the soft offline message with `aria-busy=false` |
| `git diff --check` | **clean** |


## 70. Sixty-fourth pass — fallback-font Studio header and project-menu fit

### 70.1 Verified gap

With Google Fonts blocked in preview Chromium, the fallback font exposed two
layout defects from §15.3:
- At 1280×720, `.comp-topbar-right` was 422 px wide with 424 px of scrollable
  content. The `.comp-ai-btn` LED ring used `inset: -1px` on its `::before` and
  its notification pip sat at `top/right: -2px`, so the last button overflowed
  its own box.
- At short landscape widths the two-row top bar is 105 px tall. With the menu
  at `top: 100%` (104 px) and the old `max-height: calc(100dvh - 96px)`, the
  project menu ended at 368 px on a 360 px viewport and 383 px on a 375 px
  viewport — below the screen edge.

### 70.2 What changed

- `.comp-project-menu` now uses `max-height: calc(100dvh - 160px)` while keeping
  `overflow-y: auto`, so it scrolls inside the viewport instead of past it.
- `.comp-topbar-right` gained `padding-right: 3px` to absorb the notification
  pip, and `.comp-topbar-right .comp-ai-btn.led-strip::before` uses `inset: 0`
  so the LED ring stays inside the button.
- Added `classic project menu stays inside short landscape viewports` to
  `tests/e2e/studio-quality-sweep.spec.ts`, covering 740×360, 667×375, 844×390
  and 1440×900 with the menu rect inside the viewport and vertical scrolling.

### 70.3 Checks

| Check | Result |
| --- | --- |
| Production build | **passed**; no budget warning; initial total **1.60 MB** |
| Preview Chromium with Google Fonts blocked | `.comp-topbar-right` client = scroll at 1025, 1152, 1280 and 1440 px (**425/425** at 1280; was 422/424); page overflow 0 |
| Preview Chromium project menu with fonts blocked | inside viewport and `overflow-y: auto` at 740×360 (bottom 304), 667×375 (319), 844×390 (284) and 1440×900 (699); previously 368 and 383 at the two short sizes |
| `npx playwright test tests/e2e/studio-quality-sweep.spec.ts --list` | **85 tests listed**, including the new project-menu test |
| `git diff --check` | **clean** |

The new browser test was not run through the local Playwright runner; its flow
was run in preview Chromium against the production build.


## 71. Sixty-fifth pass — safe-area inset effect under Chromium emulation

### 71.1 Verified gap

§14.3 and §15.3 noted that `env(safe-area-inset-*)` only had its CSS binding
asserted because desktop Chromium reports 0 px. Code inspection found the
bindings across the shell, top bar, bottom bar and fixed sheets. Chromium 158 in
preview accepts the CDP command `Emulation.setSafeAreaInsetsOverride`, so the
actual effect was measured instead of inferred.

### 71.2 Measured result

With `{ top: 47, bottom: 34 }` at 390×844, the shell computed `padding-top: 47px`,
the top bar started at y=74, the bottom bar ended at 844 with `padding-bottom:
34px`, and all 7 tab buttons ended at y=810 — the safe bottom edge. With `{
left: 47, right: 47, bottom: 21 }` at 667×375, the shell computed 47 px left/right
padding, the top bar and bottom bar both spanned x=47..620, and page overflow
was 0. A 844×390 check showed the same side insets; the transport strip's extra
controls are clipped by its scrolling parent at the safe edge.

No app CSS needed to change. Added the Chromium-only e2e test `safe-area insets
keep classic Studio chrome clear of the notch` to
`tests/e2e/studio-quality-sweep.spec.ts` to lock the effect.

### 71.3 Checks

| Check | Result |
| --- | --- |
| Preview Chromium 158 with CDP safe-area override | 390×844 portrait and 667×375 landscape matched the safe edges above; page overflow 0 |
| `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 npx playwright test tests/e2e/studio-quality-sweep.spec.ts -g "safe-area insets"` | **could not launch** — the host browser cache lacks `libglib-2.0.so.0`; the test itself was not run through the local runner |
| `npx playwright test tests/e2e/studio-quality-sweep.spec.ts --list` | 86 tests listed |
| `git diff --check` | clean |

The test uses Chromium's experimental CDP override, so it skips other browsers.
Its portrait and landscape checks were run step by step in preview Chromium 158
against the production build. No physical notched device was tested.


## 72. Sixty-sixth pass — compressed stream windows and self-hosted fonts

### 72.1 Compressed imports stream 30 s windows

Long compressed audio no longer calls `decodeAudioData` for the whole file.
A new `compressed-audio-source.ts` lazily imports the existing `mediabunny`
dependency (`BlobSource`, `ALL_FORMATS`, `Input`, `AudioBufferSink.buffers`),
reads duration/sample rate/channels, and decodes only a requested window
from the stored Blob. `SampleStreamer.attachCompressedSource()` keeps aligned
30 s windows with window 0 pinned plus the latest window (at most two decoded
windows), exposes `isAsyncWindowed()` and `prepareWindowAt()`, and clears the
reader on detach. WAV and raw sources stay synchronous.

`AudioImportService` routes imports and arrangement drops longer than 10 s
for MP3/Ogg/FLAC/M4A/AAC to the compressed streamer; the old probe-based
`streamCompressed` branch is gone. If opening fails (unsupported codec or
container, such as AIFF), the streamer is destroyed, the URL revoked and the
file falls back to the full decode path.

Playback: `AudioEngineService` schedules the resident window synchronously,
then uses a lookahead timer (0.5–5 s) to decode and schedule the next window
just before the previous ends, with late-start offset adjustment and
`allNotesOff()` cancelling pending timers and sources. Offline export awaits
`prepareWindowAt()` for the origin and every following window.

### 72.2 Fonts self-hosted; no Google Fonts dependency

All Google Font families loaded by `src/index.html` (Inter, Public Sans,
Space Grotesk, Orbitron, Rajdhani, Cinzel, Italiana, Marcellus, Cormorant
Garamond and Material Symbols Outlined) are now local woff2 files under
`src/assets/fonts/` with `fonts.css`. The external Google preconnect/preload/
stylesheet links were removed, Inter's local variable font is preloaded, and
the Google Fonts URL groups were removed from both service-worker configs.
The Font Awesome cdnjs stylesheet remains external; it is not Google Fonts.

### 72.3 Checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Compressed streamer and import specs | **31/31 passed** (window caching, pinned window 0, detach/failure fallback, import/drop routing, fallback) |
| Filtered engine/export compressed-stream specs | **7/7 passed** (live lookahead scheduling, cancel, offline export) |
| Production build | **passed, 0 errors, 0 warnings**; initial total **1.60 MB** (389.91 kB transfer); warning line set to **1.61 MB** because the new streaming scheduler was 902 bytes over the old 1.60 MB line (error 1.8 MB unchanged) |
| Preview Chromium with Google Fonts domains aborted | **0 Google Font requests**, 6 local `/assets/fonts/` resources; `document.fonts.load` returned 1 face for Inter, Public Sans, Cinzel, Marcellus and Material Symbols; body computed font `Inter, "Public Sans", system-ui, -apple-system, sans-serif` |
| Preview Chromium online-font layout with Google blocked | Desktop `.comp-topbar-right` **425/425** at 1280; project menu fits with `overflow-y: auto` at 1440×900 (96–699), 667×375 (104–319) and 390×844 (76–760); page overflow 0 at 1440, 390 and 667 widths; phone top bar y=27..77 |
| Preview Chromium compressed import | Real 12 s WebM/Opus recording (289,496 bytes, saved as `long-stream.ogg`) dropped on Arrangement: **0 `decodeAudioData` calls**, **0 full `Blob.arrayBuffer` calls**, `long-stream` track added, lazy chunk `chunk-KPW76WDC.js` loaded |
| Local Playwright runner | **not run** — cached browser still lacks `libglib-2.0.so.0`; all browser checks above ran in preview Chromium 158 against the production build |
| `git diff --check` | **clean** |

---

## 73. Compressed streaming verified with real MP3/Ogg/FLAC/M4A files

### 73.1 Real-file preview verification

Downloaded real 19.2 s fixtures from samplelib (MP3 307,453 B, Ogg Vorbis 224,911 B, FLAC 920,048 B, M4A/AAC 310,051 B) and served them locally. In preview Chromium against the production build, each format was dropped on Arrangement in a clean origin (cookies kept, storage cleared between formats); the new `SAMPLE-15S` track was soloed. Spies wrapped `BaseAudioContext.decodeAudioData` and `Blob.prototype.arrayBuffer`; an analyser tap on the `AudioContext` destination measured live output; WAV was exported from the transport Details control and the downloaded RIFF/WAVE PCM was parsed in Python.

| Format | Source bytes | Import + playback `decodeAudioData` | Max live RMS | Live peak | Exported WAV (bytes / duration / RMS first 20 s / peak) | Export `decodeAudioData` |
| --- | --- | --- | --- | --- | --- | --- |
| MP3 | 307,453 | **0** | 0.1097 | 0.3339 | 3,857,836 / 21.87 s / 0.0471 / 0.1988 | **0** |
| Ogg Vorbis | 224,911 | **0** | 0.1133 | 0.3116 | 3,857,836 / 21.87 s / 0.0490 / 0.2007 | **0** |
| FLAC | 920,048 | **0** | 0.1111 | 0.3995 | 3,857,836 / 21.87 s / 0.0491 / 0.2015 | **0** |
| M4A/AAC | 310,051 | **0** | 0.1499 | 0.3778 | 3,857,836 / 21.87 s / 0.0489 / 0.1997 | **0** |

All exports were stereo 44.1 kHz 16-bit RIFF/WAVE. The arrangement is 21.87 s long (the 19.2 s clip plus the project's bar-quantized tail). The `Blob.arrayBuffer` spy saw no reads during import or playback; during export the only read was the final 3,857,836-byte WAV buffer from `WavEncoder`, never a source-sized full read.

Two defects found while verifying and fixed:

- **Playback stayed silent until a second gesture.** `AudioEngineService.resume()` cached a pre-gesture pending `AudioContext.resume()` promise; after the first user gesture it returned the same pending promise, leaving the context suspended. `resume()` now retries when `navigator.userActivation?.isActive` is true; unit test `retries a pre-gesture pending resume when a user gesture arrives` pins it.
- **Low-bitrate Ogg and FLAC fell back to a full decode.** `AudioImportService` estimated duration from file size at 192 kbps, so the 225 KB Ogg estimated 9.4 s and FLAC 2.4 s and missed the >10 s streaming threshold. Every compressed container except AIFF now routes to the lazy `SampleStreamer` regardless of the estimate; WAV keeps the >10 s threshold and AIFF fell back then (closed in §76). Unit test `streams a low-bitrate compressed file even when the size estimate is under 10 seconds` pins it.

### 73.2 Checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `audio-import.service.spec.ts` | **29/29 passed** |
| Filtered engine resume/compressed specs | **3 passed** (resume retry included) |
| Preview Chromium real files | MP3, Ogg, FLAC, M4A: **0 source decodes**, live RMS 0.11–0.15, audible WAV export with PCM RMS 0.047–0.049 |
| Production build | **passed** (exit 0); initial total **1.60 MB**; one asset warning: `Unable to locate stylesheet: /assets/fonts/fonts.css` |
| `git diff --check` | **clean** |

---

## 74. Remaining auxiliary decode contexts share the Studio graph

Closed the last decode-only auxiliary contexts named in audit §1. `SampleStreamer` accepts an `auxAudio` policy, borrows `AuxAudioContextService.acquireContext('playback')` for its rare chunk decode, never closes a borrowed engine graph, and releases only an owned fallback in `destroy()`. `AudioImportService` and `DawprojectMaterializeService` pass the injected service. `StudioExportSurfaceComponent.addAlbumFiles()` now passes `AuxAudioContextService.analysisContext()` to `decodeAlbumFiles()`, so album sequencing decodes on the open Studio graph instead of creating and closing its own context. System screen capture remains the only owned capture context, and it closes when capture stops.

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Sample streamer, album sequencing, audio import and export surface specs | **88/88 passed** |
| New tests | streamer borrows/releases shared context without closing engine; album decode uses caller context and leaves it open |
| Production build | **passed** (exit 0) |
| `git diff --check` | **clean** |

---

## 75. Saved streamed clips reload as playable buffered clips

### 75.1 Change

A live `SampleStreamer` cannot survive JSON/IndexedDB persistence. Saving a
project with a streamed clip used to serialize a plain `clipStreamer` stub;
after reload playback (`MusicManagerService.playStep`, split/insert) and
export (`ExportService`) called methods on that stub and threw.

- `SampleStreamer.captureFullBuffer()` reads the whole source for saving;
  `ProjectWorkspaceService` captures full PCM before durable saves, strips
  `clipStreamer`, writes the PCM to `audioAssets`, and converts
  `clipOriginSeconds` to the classic `offset`.
- Restore normalizes older serialized `clipStreamer` stubs into classic clips
  reading `offset`; `isLiveSampleStreamer()` guards playback/export so a plain
  object stub never throws.
- Regression tests cover save/reload, legacy stub normalization, restored-clip
  export and restored-clip `playStep`.

### 75.2 Verification

The cloud preview host returned HTTP 404 for the browser tab (stale preview
session; the panel iframe still reached the local server), so the check ran in
local headless Chromium 148 against the production build served at
`127.0.0.1:3000`. A real 19.2 s MP3 (307,453 B) was dropped on Arrangement in
a clean profile, the existing tracks were muted and the imported track soloed,
then the project was saved, reloaded, reopened and played, and WAV was exported
from the transport Details panel.

| Check | Result |
| --- | --- |
| Saved IndexedDB record | 47,363,351 chars; 0 `clipStreamer` occurrences; clip has `offset: 0`, no `clipOriginSeconds`; one `audioAssets` entry with 846,720 frames / 19.2 s / 2 ch / 44.1 kHz |
| Reload | auto-opened the saved set with all 4 tracks, including `SAMPLE-15S` |
| Live playback | peak analyser RMS **0.4389**, 16 analysers, 0 page errors |
| Export WAV | 3,857,836 B; stereo 44.1 kHz 16-bit RIFF/WAVE; 21.87 s; PCM RMS **0.045054**, peak 0.198853, 1,894,470 non-zero samples |
| Screenshot | `test-results/verify/restored-studio.png` (ignored build evidence) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest suites | **4 suites, 349/349 passed** (`project-workspace.service`, `sample-streamer.service`, `export.service`, `music-manager.service`) |
| Production build | **passed** (exit 0); initial total **1.61 MB**; one warning: `Unable to locate stylesheet: /assets/fonts/fonts.css` |
| `git diff --check` | **clean** |

---

## 76. Streamed AIFF imports and drops

### 76.1 Change

Long AIFF files were the remaining uncompressed import/drop format that
decoded a whole PCM `AudioBuffer` through `decodeAudioData` (MediaBunny rejects
AIFF).

- New `aiff-format.util.ts` parses FORM AIFF/AIFF-C `COMM`/`SSND` chunks,
  including the 80-bit extended sample rate and word-aligned chunk walking.
  It supports 8/16/24/32-bit integer PCM (big-endian AIFF/twos and AIFF-C
  little-endian `sowt`) and `fl32`/`fl64`; compression codes match
  case-insensitively. Compressed AIFF-C codecs and malformed headers return
  null.
- `SampleStreamer.attachAiffSource()` windows PCM directly from the file bytes
  (same bounded resident model as WAV); `captureFullBuffer()` returns full PCM.
- `AudioImportService` reads AIFF duration from `COMM` and routes files longer
  than 10 s through the streamer for both import-library entries and drops;
  `.aif`, `.aiff` and `.aifc` extensions plus `audio/aiff`/`audio/aifc` MIME
  types are accepted. Short AIFF and unsupported headers keep the full decode
  fallback.

### 76.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `sample-streamer.service.spec.ts` + `audio-import.service.spec.ts` + `audio-drop.util.spec.ts` | **55/55 passed**; AIFF/AIFF-C coverage includes NONE, twos, sowt at 8/16/24/32-bit, `fl32`/`FL32`/`fl64`/`FL64`, compressed-codec rejection, full capture, COMM duration, `.aifc` extension/MIME drop routing and short fallback |
| Local Chromium 148 against production build, 19.2 s stereo AIFF (3,386,934 B) | drop added `SAMPLE-15S`; **0 `decodeAudioData` calls** during import, live playback and export; peak analyser RMS **0.1795**; 0 page errors |
| Exported WAV | 3,857,836 B; stereo 44.1 kHz 16-bit RIFF/WAVE; 21.87 s; PCM RMS **0.08899**, peak 0.170319, 1,896,923 non-zero samples |
| Production build | **passed** (exit 0); initial total **1.61 MB** (391.24 kB transfer); one warning: `Unable to locate stylesheet: /assets/fonts/fonts.css` |
| `git diff --check` | **clean** |

---

## 77. Comp waveform strips read WAV takes in bounded slices

### 77.1 Change

`VocalCompViewComponent` decoded every visible comp take into a full
`AudioBuffer` just to draw its 48-bar waveform strip, so opening a long vocal
comp pass put the whole take's PCM into the heap beside its recorder file.

- `computeWavPeaksFromBlob()` in `waveform-peaks.ts` parses PCM/IEEE-float WAV
  headers (8/16/24/32-bit PCM, 32-bit float), then streams the data chunk in
  bounded aligned Blob slices and folds the same peak buckets as
  `computeWaveformPeaks()`: max absolute sample across channels, clamped to 1,
  including the short-take bucket rule.
- `loadTakePeaks()` tries the WAV path first; compressed, foreign or malformed
  blobs still use the existing `decodeAudioData` fallback and failure cache.
- Tests cover stereo WAV parity with the full-buffer computation, forced chunk
  boundaries, short takes, non-WAV/malformed headers and the component drawing a
  WAV take with zero `decodeAudioData` calls.

### 77.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `waveform-peaks.spec.ts` + `vocal-comp-view.component.spec.ts` | **51/51 passed** |
| Production build | **passed** (exit 0); initial total **1.61 MB**; one warning: `Unable to locate stylesheet: /assets/fonts/fonts.css` |
| `git diff --check` | **clean** |

---

## 78. Recorded takes place as bounded streamed clips

### 78.1 Change

Long recorded takes were still decoded back into one full PCM `AudioBuffer`
when placed on the arrangement, undoing the bounded capture and streaming WAV
encode work. The recorded-take placement paths now keep the WAV in bounded
windows:

- `createWavSampleStreamer()` and `createWavSampleStreamerFromArrayBuffer()`
  build a `SampleStreamer` from recorded WAV bytes and return null for
  malformed or non-WAV blobs so each caller keeps its decode fallback.
- `MusicManagerService.placeRecordedTake()` accepts an optional streamer, sets
  its playhead to the trimmed clip origin, caches the bounded resident window,
  and stamps `clipStreamer`, `clipOriginSeconds`, `clipLengthSeconds`,
  `clipSampleRate` and `clipChannels` on the recorded clip. Pre-roll trims now
  become a stream origin instead of copying a second trimmed buffer.
- Transport takes (`AudioSessionService`), recovered takes placed from the
  recorder bank, Quick Recorder add-to-arrangement, component recordings and
  flattened comps all use the streamer path. Malformed/non-WAV blobs keep the
  existing decode path.
- `AudioEngineLatencyService.compensationSeconds()` exposes record
  compensation as seconds; recorder add-to-arrangement uses it as the stream
  origin so latency compensation stays intact without decoding the take.

### 78.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`music-manager`, `audio-session`, `component-recording`, `vocal-comp-view`, `audio-recorder-view`, `audio-engine-latency`, `sample-streamer`) | **7 suites, 381/381 passed** |
| New tests | WAV transport take, recovered take, recorder add-to-arrangement (trim origin 0.25 s), component recording and flattened comp place as bounded clips with **0 `decodeAudioData` calls**; `placeRecordedTake` trims from the stream origin, keeps the resident window <= 2 s and reports the trimmed 3 s length |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 3.25 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 79. Recorder take stats read WAV in bounded slices

### 79.1 Change

Every finished recorder WAV was fully decoded twice on arrival: the comp lane
measured duration and L/R peaks in `SmartRecordingService.measureTake()`, and
the recorder bank classified the take level in
`AudioRecorderViewComponent.measureBlob()`. A long take paid the full PCM heap
cost twice just to show numbers.

- `measureWavSignalFromBlob()` parses PCM/IEEE-float WAV headers and reads
  1 MiB aligned Blob slices. It returns duration, sample rate, channel count,
  overall/L/R peaks and RMS; mono mirrors its peak to both channels. Non-WAV or
  malformed blobs return null.
- `SmartRecordingService.measureTake()` uses the bounded summary for WAV takes;
  other blobs keep the existing `decodeTake()` fallback.
- `AudioRecorderViewComponent.measureBlob()` uses the same summary for WAV
  takes; other blobs keep the `decodeAudioData` fallback.

### 79.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`waveform-peaks`, `smart-recording`, `audio-recorder-view`, `take-level`) | **4 suites, 138/138 passed** |
| New tests | Stereo and mono WAV summaries match expected peaks/RMS across forced 8-byte slices; fed comp takes and recorder take-level audit measure real WAV with **0 `decodeAudioData` calls**; non-WAV returns null for the fallback |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 3.25 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 80. Comp render reads WAV takes in bounded slices

### 80.1 Change

`SmartRecordingService.renderCompAssembly()` decoded every take in the comp to
full L/R `Float32Array`s and kept them all until the render finished. Long WAV
takes paid that heap cost even when they only needed one segment.

- `openWavPcmReader()` opens a PCM/IEEE-float WAV and reads requested frame
  ranges through bounded Blob slices. It returns null for non-WAV or unsupported
  layouts. Mono frames mirror to both channels; reads clamp to the file bounds.
- `openCompSource()` uses the reader when the WAV sample rate matches the
  AudioContext rate. Other takes, including WAVs at another rate that need
  resampling, keep the `decodeTake()` full-decode fallback.
- The comp render loop fills output in 65 536-frame blocks and reads only the
  source range each block needs. Crossfade, pre-roll, post-roll, splice and
  short-take behavior are unchanged; the output is still written by
  `WavEncoder.encodeMultiChannel()`.

### 80.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`waveform-peaks`, `smart-recording`, `audio-recorder-view`, `vocal-comp-view`) | **4 suites, 173/173 passed** |
| New tests | Matching-rate stereo WAV comp renders with **0 `decodeAudioData` calls**, every slice <= 1 MiB and many data slices; a WAV at 44.1 kHz still falls back to decode; reader range/mono/bounds/non-WAV cases covered |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 3.25 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 81. Comp render streams its WAV output in blocks

### 81.1 Change

`renderCompAssembly()` still allocated full L/R `Float32Array`s for the whole
output span before encoding, even after source reads moved to bounded slices.

- The render loop now walks the comp timeline in 65 536-frame blocks. Each
  block holds only that block's L/R samples, sums every segment that overlaps
  it, and pushes the block to `WavStreamWriter`.
- `WavStreamWriter.end()` writes the header from the frames it received. The
  delivered WAV stays 16-bit stereo at the AudioContext rate.
- Crossfade, pre-roll, post-roll, splice, short-take and failed-read behavior
  stay the same. Only one output block is in memory at a time.

### 81.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`smart-recording`, `wav-stream-encoder`, `waveform-peaks`, `vocal-comp-view`) | **4 suites, 123/123 passed** |
| New tests | `WavStreamWriter.push` receives multiple blocks of <= 65 536 frames summing to the comp span; `WavEncoder.encodeMultiChannel` is not called; rendered blob decodes to the expected channels and size |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 3.26 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 82. Recorder WAV takes transcribe through bounded slices

### 82.1 Change

The recorder's "To MIDI" button fetched the whole take and decoded it to an
`AudioBuffer` before running the monophonic transcriber, even though the
analysis reads only channel 0 once.

- `transcribeWavMonophonic()` reads channel 0 through `openWavPcmReader()` in
  16 384-frame source chunks, box-downsamples each chunk with a carry buffer,
  and analyses frames incrementally. Pitch detection, five-frame median
  smoothing, note segmentation and velocity normalization match
  `transcribeMonophonic()`.
- `AudioRecorderViewComponent.latestTakeToMidi()` uses the bounded WAV path when
  the take carries a blob. Non-WAV blobs and read failures keep the
  `decodeAudioData` fallback; a valid silent WAV returns no notes without
  falling back to decode.

### 82.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`audio-to-midi`, `audio-recorder-view`, `waveform-peaks`) | **3 suites, 92/92 passed** |
| New tests | A 48 kHz 440 Hz WAV crossing two source chunks transcribes to MIDI 69; recorder WAV transcription adds the MIDI track and note with **0 `decodeAudioData` calls**; a non-WAV blob still decodes once; a silent WAV reports no pitch with 0 decode calls; non-WAV util input returns null |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 9.78 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 83. Deck library AI study reads WAV tracks in bounded slices

### 83.1 Change

`LibraryService.putOffline()` full-decoded every saved track on the shared
analysis graph before calling `AiService.studyTrack()`, even when the track was
an uncompressed WAV whose statistics come from a single channel scan.

- Added `track-study.util.ts` with `analyzeWavTrackFromBlob()`. It reads
  channel 0 through `openWavPcmReader()` in 65 536-frame chunks and computes
  duration, channels, sample rate, peak/RMS, silence ratio, clipped samples and
  the same first-60-second onset BPM estimate as the decoded-buffer path.
- `AiService.analyseBuffer()` and the WAV path share `estimateBpmFromChannel()`,
  `estimateBpmFromEnergy()` and `formatTrackStudyAnalysis()` so both report the
  same numbers. `AiService.studyTrackFromBlob()` records the bounded analysis,
  and `LibraryService.putOffline()` calls it first. Non-WAV tracks keep the
  decode fallback.

### 83.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`track-study.util`, `library.service`, `ai.service`) | **3 suites, 16/16 passed** |
| New tests | WAV track analysis measures duration, peak, silence and clipping; BPM matches the decoded channel across a chunk boundary; non-WAV returns null; `AiService.studyTrackFromBlob()` records the track-analysis point and notification; `LibraryService.putOffline()` studies a WAV through the bounded path with **0 `analysisContext`/decode calls**, while the existing non-WAV case still decodes once |
| Production build | **passed** (exit 0); existing budget warning (1.61 MB, over by 9.78 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 84. WAV streamer windows read Blob slices instead of full bytes

### 84.1 Change

Long WAV imports and recorded WAV takes copied the entire file into an
`ArrayBuffer` before attaching the bounded streamer. The decoded window was
bounded, but the raw source copy was still full size.

- `SampleStreamer.attachWavBlobSource()` opens a WAV through
  `openWavPcmReader()` and decodes only the requested window with bounded Blob
  slices. Window 0 stays pinned plus the latest window. `isAsyncWindowed()` is
  true for these tracks; the engine and export paths already await
  `prepareWindowAt()`.
- `createWavSampleStreamer()` uses this Blob reader. Non-WAV Blobs return null
  without a full read. WAV layouts outside the 1-2 channel reader keep the
  full-byte attach fallback (for example 3+ channel WAV).
- `AudioImportService.prepareImportedAudio()` attaches long WAV imports from the
  File Blob first, so normal long WAV imports make no full `arrayBuffer()` read.
  `AudioRecorderViewComponent.exportToArrangement()` uses a stored recording
  blob before fetching its URL, so recovered and live WAV takes stay bounded.

### 84.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`sample-streamer`, `audio-import`, `audio-recorder-view`) | **3 suites, 123/123 passed** |
| Additional affected suites (`music-manager`, `component-recording`, `audio-session`, `vocal-comp-view`) | **4 suites, 270/270 passed** |
| New tests | A 60 s WAV opens through bounded slices with **0 full `arrayBuffer()` calls**, uses async windows, decodes a middle window, keeps the cache at 2 windows and captures the full source only when asked; a non-WAV Blob returns null with **0 full reads**; a long WAV import makes **0 full reads** and 0 decode calls; recorder export from a stored WAV blob makes **0 fetch, full-read or decode calls** |
| Production build | **passed** (exit 0); existing budget warning (1.62 MB, over by 12.57 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 85. Non-WAV tracks study in bounded slices

### 85.1 Change

`AiService.studyTrackFromBlob()` only understood WAV, so every AIFF and
compressed deck/library track fell back to a full `decodeAudioData()`.

- `track-study.util.ts` now shares one streaming accumulator for peak, RMS,
silence, clipping and the first-60-second onset envelope. `analyzeTrackFromBlob()`
tries WAV (`openWavPcmReader`), AIFF/AIFF-C (`openAiffPcmReader`) and then
compressed containers (`openCompressedAudioSource`).
- `analyzeCompressedTrackFromBlob()` consumes MediaBunny packets one at a time
and keeps only the statistics counters and the small energy envelope. The
reader is disposed in `finally`.
- `AiService.studyTrackFromBlob()` records the shared analysis for every
supported format; unsupported or malformed Blobs still return null so
`LibraryService.putOffline()` keeps its decode fallback.

### 85.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`track-study.util`, `ai.service`, `library.service`) | **3 suites, 19/19 passed** |
| New tests | AIFF Blob study measures duration, peak and clipping; compressed packets split across 4096-frame chunks report the same BPM as the decoded channel and dispose the source; `AiService.studyTrackFromBlob()` records an AIFF track in the knowledge base |
| Production build | **passed** (exit 0); existing budget warning (1.62 MB, over by 14.11 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 86. AIFF imports stream from Blob slices

### 86.1 Change

Long AIFF/AIFF-C imports copied the whole file into an `ArrayBuffer` for
`attachAiffSource()` even though playback already used bounded windows.

- `openAiffPcmReader()` in `aiff-format.util.ts` parses a bounded header slice
and reads PCM frames in bounded Blob slices. `readAiffSample()` is shared with
the in-memory AIFF window builder.
- `SampleStreamer.attachAiffBlobSource()` uses the shared PCM Blob state so
window 0 stays pinned plus the latest window, and `isAsyncWindowed()` is true.
  Compressed AIFF-C codecs and >2-channel layouts return false for the byte
  fallback.
- `AudioImportService.prepareImportedAudio()` attaches long AIFF/AIFF-C imports
from the File Blob first. AIFF-C `sowt` little-endian files stream through the
  same reader.

### 86.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`sample-streamer`, `audio-import`) | **2 suites, 55/55 passed** |
| New tests | An 8 s AIFF Blob attaches with **0 full `arrayBuffer()` calls**, decodes a middle window to 0.375 and runs async-windowed; long AIFF and AIFF-C imports make **0 full reads** and 0 decode calls |
| Production build | **passed** (exit 0); existing budget warning (1.62 MB, over by 14.11 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 87. Comp renders decode matching-rate compressed takes in bounded windows

### 87.1 Change

`SmartRecordingService.openCompSource()` read matching-rate WAV takes from
bounded slices but full-decoded every compressed take before rendering a comp.

- `openCompressedCompSource()` opens a compressed take with
  `openCompressedAudioSource()` when its sample rate matches the session rate.
  `readFrames()` decodes only the requested 10 s windows, keeps at most two
  windows in memory and disposes the MediaBunny source after the render.
- `openCompSource()` order is matching-rate WAV, matching-rate compressed, then
  decode fallback for mismatched sample rates, unsupported codecs or
  unreadable files.
- Comp source cleanup runs when no segment is playable and after the WAV writer
  ends.

### 87.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`smart-recording`, `waveform-peaks`, `vocal-comp-view`) | **3 suites, 116/116 passed** |
| New tests | A 4 s matching-rate compressed take renders to the expected stereo comp with **0 `decodeAudioData` calls**, bounded `buffers()` requests, a 0.5/0.25 stereo pass-through and one `dispose()` call; a 22 s compressed take crosses the 10 s and 20 s windows at exact samples with calls `[0,10]`, `[10,20]`, `[20,22]`; reading window 0 after window 2 re-decodes it through MediaBunny, proving the 2-window cache evicts the oldest window; mismatched-rate WAV still falls back to decode |
| Production build | **passed** (exit 0); existing budget warning (1.63 MB, over by 16.77 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 88. Compressed vocal comp waveforms use bounded packets

### 88.1 Change

The vocal comp view drew WAV peaks from bounded slices but full-decoded every
compressed take just to draw 48 bars.

- `computeCompressedPeaksFromBlob()` in `waveform-peaks.ts` consumes
  MediaBunny packets one at a time and folds channel peaks by max into the same
  buckets as `computeWaveformPeaks()`. Short takes map every bar through a tiny
  frame buffer, and the compressed source is disposed in `finally`.
- `VocalCompViewComponent.loadTakePeaks()` tries the compressed reader after
  the WAV slice reader and keeps the decode fallback only for unreadable or
  unsupported blobs.

### 88.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`waveform-peaks`, `vocal-comp-view`, `smart-recording`) | **3 suites, 116/116 passed** |
| New tests | Compressed packets split at 37 frames match `computeWaveformPeaks` exactly for 48 buckets; a short 4-frame compressed take maps every bar like the decoded path; an unsupported source returns null; the vocal comp view draws a compressed take with **0 `decodeAudioData` calls**, **0 full Blob reads** and one `dispose()` call |
| Production build | **passed** (exit 0); existing budget warning (1.63 MB, over by 16.77 kB) and `Unable to locate stylesheet: /assets/fonts/fonts.css` warning |
| `git diff --check` | **clean** |

---

## 89. Mismatched-rate comps resample bounded sources

### 89.1 Change

WAV and compressed comp takes at another sample rate used to full-decode
because the comp timeline expected session-rate frames.

- `SmartRecordingService.resampleCompSource()` wraps a native-rate
  `CompAudioSource` and maps target-rate frame reads to the source frames they
  need with linear interpolation. Length is scaled to the session rate.
- `openCompSource()` keeps WAV takes on bounded slices even at another rate;
  `openCompressedCompSource()` keeps compressed takes on 10 s MediaBunny
  windows at their native rate and wraps them in the same resampler.
- Dispose still clears the compressed window cache and releases MediaBunny.
  The full-decode fallback remains only for containers the bounded readers
  cannot open.

### 89.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`smart-recording`, `waveform-peaks`, `vocal-comp-view`, `audio-recorder-view`) | **4 suites, 192/192 passed** |
| New tests | Direct resampler test pins target length and linear interpolation with one bounded source read; a 44.1 kHz WAV take renders at 48 kHz with **0 `decodeAudioData` calls** and the full 4 s length; a 44.1 kHz compressed take renders through bounded `buffers()` windows (each ≤ 10 s) with **0 `decodeAudioData` calls**, correct stereo levels and one `dispose()` call |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 90. Non-WAV take stats read bounded compressed packets

### 90.1 Change

`SmartRecordingService.measureTake()` and
`AudioRecorderViewComponent.measureBlob()` read WAV stats from bounded slices
but full-decoded every compressed take just for duration and level.

- `measureCompressedSignalFromBlob()` in `waveform-peaks.ts` consumes
  MediaBunny packets one at a time and keeps only running peak, L/R peak, RMS
  and sample count. It disposes the source in `finally` and returns null for
  unreadable blobs so the decode fallback stays.
- Both callers try the WAV slice summary, then the compressed packet summary,
  then fall back to decode only when neither reader can open the blob.

### 90.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`smart-recording`, `waveform-peaks`, `vocal-comp-view`, `audio-recorder-view`) | **4 suites, 192/192 passed** |
| New tests | Compressed packets split across ranges give the expected duration, channel peaks and RMS and dispose once; an unsupported source and an empty blob return null; `SmartRecordingService` measures a compressed take with **0 `decodeAudioData` calls**; the recorder view banks a compressed take level with **0 `decodeAudioData` calls** |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 91. Non-WAV recorded takes place as streamed clips

### 91.1 Change

Component passes, transport takes, recorder exports and flattened comps used
`createWavSampleStreamer()` before placement. WAV blobs streamed, but AIFF and
compressed takes still full-decoded into an `AudioBuffer`.

- `createBlobSampleStreamer()` in `sample-streamer.service.ts` tries the WAV
  slice reader, then the AIFF slice reader, then bounded MediaBunny windows.
  It returns null for unsupported blobs so callers keep their decode fallback.
- `ComponentRecordingService`, `AudioSessionService`,
  `AudioRecorderViewComponent` (export and place paths) and
  `VocalCompViewComponent.flattenCompToClip()` now use the shared factory.
  The recorder export still keeps its stored-URL and array-buffer fallbacks for
  blobs that are not available as a local `Blob`.

### 91.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`sample-streamer`, `component-recording`, `audio-recorder-view`, `vocal-comp-view`, `audio-session`) | **5 suites, 198/198 passed** |
| New tests | The shared factory opens WAV, AIFF and compressed blobs from bounded readers without a full read and disposes the compressed source on destroy; an unsupported blob returns null; component recording, recorder export and comp flatten each place a compressed pass as a streamed clip with **0 `decodeAudioData` calls**, correct length and format, and one `dispose()` after destroy |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 92. Non-WAV takes transcribe to MIDI through bounded reads

### 92.1 Change

The Audio Recorder's To MIDI action used `transcribeWavMonophonic()` for WAV
blobs and full-decoded every other take.

- `audio-to-midi.util.ts` now has a shared `transcribeBoundedSource()` loop
  used by WAV, AIFF/AIFF-C and compressed readers. Each caller supplies a
  bounded mono frame reader, so the pitch analysis is identical across formats.
- `transcribeCompressedMonophonic()` decodes only the requested 10 s mono
  window through MediaBunny, caches that one window while 16 KiB analysis reads
  run, and disposes the source in `finally`.
- `transcribeBlobMonophonic()` tries WAV slices, then AIFF slices, then
  compressed windows. `AudioRecorderViewComponent.latestTakeToMidi()` uses it
  before the decode fallback for unreadable blobs.

### 92.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`audio-to-midi`, `audio-recorder-view`) | **2 suites, 82/82 passed** |
| New tests | A compressed 440 Hz take split across 0.13 s packets transcribes to MIDI 69 with one bounded `buffers()` call and one `dispose()`; a 12 s compressed take reads only `[0,10]` and `[10,12]` windows and disposes once; the blob helper transcribes a 523.25 Hz compressed take to MIDI 72; the recorder view writes the MIDI notes with **0 `decodeAudioData` calls**; the existing unreadable-blob decode fallback still passes |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 93. Imported audio transcribes trimmed regions through bounded reads

### 93.1 Change

`transcribeSelectedToMidi()` needed a decoded buffer, so a long streamed import
with no resident buffer reported no decoded audio, and trim selection was tied
to the resident window.

- `TranscribeRange` adds optional `startSeconds` and `endSeconds` to
  `transcribeWavMonophonic()`, `transcribeAiffMonophonic()`,
  `transcribeCompressedMonophonic()` and `transcribeBlobMonophonic()`. The
  shared bounded loop starts reading at the range start and stops at its end, so
  only the selected region is decoded and analysed.
- `AudioImportService` transcribes unprocessed imports from their source blob
  with the selected trim range capped to 30 s. Rendered, enhanced, stretched,
  pitched or edited imports keep the existing buffer-based path.
- The 30 s truncation notice uses the bounded window length as well.

### 93.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suites (`audio-import`, `audio-to-midi`) | **2 suites, 46/46 passed** |
| New tests | A bounded range over a two-note WAV returns only the second note (MIDI 72); an imported long-take object with no decoded buffer and trim `0.5..1` transcribes the second half from bounded slices with **0 `decodeToAudioBuffer` calls** and writes one MIDI track |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 94. Edited imports stream into the arrangement

### 94.1 Change

Adding the current edited import to the arrangement rendered a WAV, read it
whole and called `decodeAudioData` to resample it before adding the track.

- `AudioImportService.addToProject()` now opens the rendered edited WAV with
  `createBlobSampleStreamer()` and adds its resident window as a streamed clip.
  The edited streamer starts at origin 0 and uses the streamer's sample rate and
  channel count without resampling.
- The decode path remains as a fallback when the edited blob cannot be opened
  by a bounded reader. `addTrack()` now accepts an explicit streamer and origin
  so the original-import and edited-clip paths share one admission path.

### 94.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suite (`audio-import`) | **1 suite, 36/36 passed** |
| New test | Adding a half-trimmed import creates an async streamed clip at origin 0, with 0.4 s length, 44.1 kHz, mono and **0 `decodeAudioData` calls** |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 95. Untouched vocal takes stream into the arrangement

### 95.1 Change

Routing a recorded vocal take always decoded the whole blob. Even a take with
no edits paid for a full `decodeAudioData` pass and held the full PCM buffer.

- `VocalSuiteComponent.routeTakeToArrangement()` now tries
  `createBlobSampleStreamer()` for an untouched take. The clip starts at the
trimmed head plus the latency compensation offset and lasts to the trimmed tail.
- The streamed clip carries the streamer, origin, length, sample rate and
  channel count. Edited takes, unsupported blobs and cases where the offset
  leaves no audio still use the existing decode and buffer-trim path.

### 95.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused suite (`vocal-suite`) | **1 suite, 50/50 passed** |
| New test | A 2 s WAV take trimmed to 25–75% with 0.1 s latency routes as a streamed clip at origin 0.6 s, length 0.9 s, 8 kHz mono, offset 0.25 bar, with **0 `decodeAudioData` calls** |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 96. Vocal Suite edits, relink and audition run on bounded reads

### 96.1 Change

Editing a Vocal Suite take (Normalize, Trim silence, Voice changer, Reset) and
routing the edited take decoded the whole blob; relinking a missing take did
the same; audition copied the kept region into one full-length buffer.

- `bounded-take-edit.ts` (commit `9d37da72`): bounded readers
  (`openBoundedTakeSource`) back normalize, trim, a streaming WSOLA voice shift
  that matches `AudioStretchService.pitchShift`, the waveform envelope and
  region reads. Every edit returns `null` for formats no reader opens, so the
  decode fallback remains.
- `VocalSuiteComponent` keeps the edited take as a blob
  (`workingTakeBlob()`, `adoptEditedTakeBlob()`, `clearEditedTake()`), so
  Normalize, Trim, Voice changer and Reset run on bounded reads and routing an
  edited take streams it into the arrangement.
- `ProjectWorkspaceService.relinkMissingTake()` now opens the relinked file
  with `createBlobSampleStreamer()` first. On success the clip gets
  `clipStreamer`, `clipOriginSeconds` (the clip's current source offset),
  `clipLengthSeconds`, `clipSampleRate`, `clipChannels` and `audioRefId`; no
  full buffer goes into `stemAudioCache`. Files no bounded reader opens keep
  the `decodeAudioData` fallback. Durable saves still capture the full PCM with
  `captureFullBuffer()` like every streamed clip (§75).
- New `BoundedTakePlayer` opens the working take with `openBoundedTakeSource`
  and schedules 0.25 s chunks 1.5 s ahead on exact audio-context times. It
  supports region start and length, looping with the pre-roll bar as cycle
  lead silence, stop/dispose, and one `onEnded` call for non-looping regions.
  `auditionTake()` uses it for takes the bounded readers can open; formats they
  cannot open keep the buffer fallback. The component no longer calls
  `readTakeRegionBuffer`.
- `downloadRecording()` renders the kept region with `renderTakeRegion()` for
  readable takes, so the WAV export comes from bounded reads; formats no reader
  opens keep the decode fallback.

### 96.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest (`bounded-take-edit`, `bounded-take-player`, `vocal-suite`, `project-workspace`) | **4 suites, 165/165 passed** (10 + 4 + 54 + 97) |
| New relink test | A 1 s 8 kHz WAV relink sets `clipStreamer`, origin 0 s, length 1 s, 8 kHz mono, **0 `decodeAudioData` calls**, no `stemAudioCache` entry, and clears the integrity report |
| New player tests | Two 2000-frame chunks scheduled at 0.06 s and 0.31 s for a 4000-frame region (no 4000-frame buffer); loop cycle schedules the next chunk after the lead silence; non-looping region calls `onEnded` once; unsupported blob returns `null` |
| WAV audition test | A 25–75% trimmed 8 kHz take schedules 2000-frame chunks at 0.06 s and 0.31 s with **0 `decodeAudioData` calls**; the existing invalid-blob audition test still covers the decode fallback |
| WAV download test | A 25–75% trimmed 2 s 8 kHz WAV downloads a 16 044-byte `audio/wav` blob with a `.wav` name and **0 `decodeAudioData` calls** |
| Browser check (`tests/e2e/vocal-suite-edited-takes.spec.ts`) | **1 passed (6.1 s)** in local headless Chromium 148 against `ng serve` at `http://127.0.0.1:4200`: a 4 s 8 kHz WAV take went through Normalize, Trim silence and the deep Voice changer, stayed WAV, shrank on trim, and made **0 `decodeAudioData` calls**; solo audition created at least 2 buffers, all ≤ 0.25 s + ceil and far below half the 3 s region, scheduled at least 2 ordered source starts, and Stop cleared the audition state; no page errors |
| Local browser setup | `npx playwright install chromium` (148.0.7778.96); shared objects unpacked from Ubuntu 24.04 debs to `/tmp/pwqa/sysroot` with `apt-get download` + `dpkg-deb -x`, and `FONTCONFIG_PATH=/tmp/pwqa/fontsdir` (no root, same method as §42) |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |
| Not checked | Live microphone capture (the browser test injects a WAV into `MicrophoneService.recordedBlob` on the mounted component); long compressed takes in the browser; relink in the browser (covered by unit tests only) |

---

## 97. Vocal AI take analysis reads bounded samples

### 97.1 Change

`VocalAiService.describeVocalTake()` decoded the uploaded take into a full
`AudioBuffer` to compute seven numbers for the model.

- `analyzeVocalBlob()` reads WAV frames through `openWavPcmReader()` slices and
  compressed packets through `openCompressedAudioSource()` windows, counting
  peak, RMS, silence and clipped samples with the same rules as
  `analyzeVocalBuffer()`. `analyzeVocalBuffer()` now shares the same counting
  helper so both paths report the same values.
- `describeVocalTake()` uses the bounded path first and keeps the decoded path
  (on the shared analysis context) as the fallback for unreadable blobs.

### 97.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest (`bounded-take-edit`, `bounded-take-player`, `vocal-suite`, `vocal-ai`) | **4 suites, 76/76 passed** |
| New tests | A WAV take reports duration 1 s, 50.0% silence, 2 clipped samples and 1ch @ 8 Hz through `analyzeVocalPerformance()` with **0 analysis-context/decode calls**; an unreadable blob returns null and keeps the decode fallback |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 98. Bounded reference, stems, DAWproject import and album export

### 98.1 Change

Four remaining Studio follow-ups now avoid holding full decoded audio when a
bounded reader can do the work:

- **Mastering reference:** `analyzeBoundedReference()` reads WAV/AIFF slices and
  compressed windows via `openBoundedTakeSource()` and feeds chunks to
  `LoudnessMeter`. It computes peak, RMS and chunked true peak, keeps only the
  centered 32,768-frame window for `spectralProfileFromBuffer()`, and returns
  `null` for formats no bounded reader opens so the decode fallback still runs.
  `toggleReferenceAudition()` uses `BoundedTakePlayer` and bypasses the master
  chain. Clear/destroy stop the player and release its gain. The decoded
  fallback still uses `ExportService.analyzeBuffer()` and `playAudition()`.
- **Stem split:** `ArrangementViewComponent` no longer keeps `stemSourceBuffer`.
  It keeps the original bytes for original A/B (an `HTMLAudioElement` with
  object-URL cleanup) and passes those bytes to `StemCacheService`. The cache
  stores raw source bytes and MIME type, encodes only the five stems to WAV on
  disk, and restores by decoding stems only. The source `AudioBuffer` is released
  after separation.
- **DAWproject import:** `materializeAudioClips()` tries
  `createBlobSampleStreamer()` on each embedded clip first. Readable clips over
  10 s attach as streamed clips with no decode call, using bounded duration,
  sample rate and channel count. Readable short clips cache the resident window
  and release the streamer. Unreadable blobs keep the decode and injected-stream
  fallback.
- **Album sequencing:** `decodeAlbumFiles()` uses `openBoundedTakeSource()` for
  readable files and stores the file handle plus duration, not an `AudioBuffer`.
  `renderAlbumWav()` opens one master at a time and pushes 16-bit stereo chunks
  through `WavStreamWriter`, inserting gap silence and resampling linearly when
  needed. `exportAlbumWav()` downloads the resulting WAV Blob directly.
  `renderAlbumBuffer()` stays for legacy decoded tracks.

### 98.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest (`mastering-suite`, `dawproject-materialize`, `arrangement-view`, `stem-cache` x3, `album-sequencing`, `studio-export-surface`) | **8 suites, 201/201 passed** |
| Mastering test | WAV reference measured with **0 `decodeAudioData` calls**, **0 `arrayBuffer()` calls**, **0 `analyzeBuffer` calls**, finite stats, 9-band spectrum, bounded A/B start/stop |
| DAWproject tests | Readable long clip streams with **0 decode calls**; readable short clip caches resident window with **0 decode calls**; invalid blob still decodes; unavailable streaming still caches long audio |
| Stem split test | One decode for separation only; no source buffer retained; raw source bytes cached; original A/B plays without another decode |
| Album tests | Readable WAV queue/export has **0 `decodeAudioData` calls**, valid stereo 44.1 kHz RIFF output and correct gap length; bounded resampling covered |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 99. Video bed, captions and cached stems stay bounded

### 99.1 Change

- **Cinema Engine audio bed:** `loadAudioOverlay()` opens readable files with
  `openBoundedTakeSource()` and gets duration/sample rate/channels without
  `decodeAudioData`. `analyzeBoundedAudioTransients()` reads bounded chunks and
  shares hit picking with the decoded analyzer. Playback uses an
  `HTMLAudioElement` object URL routed through `createMediaElementSource()` ->
  gain -> `masterGain`, so the bed still follows seek/loop/volume and lands in
  exports. Blobs no bounded reader opens keep the decoded fallback.
- **Whisper captions:** `transcribeBlob()` reads one 30-second source window at
  a time through `openBoundedTakeSource()`, mixes to mono and linearly
  resamples to 16 kHz per window. It reuses the model, progress text, abort
  checks, cue timing and transcriber options. Unreadable blobs fall back to
  `decodeToMono16k()` + `transcribeAudio()`. `ImageVideoLabComponent` calls the
  new method.
- **Cached stem streaming:** `StemCacheService` entries now hold five encoded
  WAV blobs with duration/sample rate/channel metadata, not decoded
  `AudioBuffer`s. `restore()` validates WAV headers and never decodes stems;
  `persist()` reuses the same WAV bytes; `rememberEncoded()` stores splits
  encoded once. Stem audition plays a WAV blob through an `HTMLAudioElement`.
  `MusicManagerService.addStreamedStemsAsAudioTracks()` creates five audio
  tracks with `clipStreamer` values from `createBlobSampleStreamer()`, leaving
  `stemAudioCache` empty and keeping undo/redo references live. A host that
  cannot open a blob keeps the per-stem decode fallback.

### 99.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest (`video-engine`, `audio-transients`, `whisper-transcription`, `image-video-lab`, `stem-cache` x3, `arrangement-view`, `music-manager`) | **9 suites, 733/733 passed** |
| Video tests | Valid WAV overlay loads with **0 `decodeAudioData` calls**, bounded transient hits match decoded analysis, media-element routing/seek/pause cleanup covered; decode fallback retained |
| Caption tests | 32 s WAV transcribes in two bounded windows with **0 decode/AudioContext/OfflineAudioContext calls** and correct cue timing; decode fallback retained |
| Stem tests | Cache restore creates no `AudioBuffer`; applying five WAV blobs creates five `clipStreamer` clips with **0 `decodeAudioData` calls**, empty `stemAudioCache`, and working undo/redo |
| Production build | **passed** (exit 0); existing budget warning and fonts stylesheet warning |
| `git diff --check` | **clean** |

---

## 100. Streamed video bed: browser check and export audio fix

### 100.1 Real-browser check

A new Playwright spec (`tests/e2e/cinema-streamed-audio-bed.spec.ts`) loads a
6 s WAV bed through the Cinema Engine's real file input. It checks the bed
loads with **0 `decodeAudioData` calls** into a blob URL and media-element
source, then uses the real transport to play, scrubs to 1.5 s, toggles
`Loop · on/off`, lowers the volume slider, and exports a 1 s WebM at 6 fps.
The export is checked for an `A_OPUS` track and its decoded audio must cover
the window with non-silent RMS and peak.

### 100.2 Fixes

- **Suspended audio context:** `VideoEngineService.startAudioOverlay()` now
  resumes a suspended `AudioContext` when the overlay starts. A media element
  routed into a suspended Web Audio graph stalled at 0 s after Play. The browser
  test initially found this on the first transport click.
- **Dropped MediaRecorder clusters:** `extractWebmOpus()` now walks every
  unknown-size Cluster until the next Cluster ID instead of treating the first
  one as the rest of the Segment. Export captured only the first ~0.3 s of
  startup silence when MediaRecorder split its audio into several clusters,
  which made exported bed audio intermittently silent. A multi-cluster
  regression test was added to `webm-opus.spec.ts`.

### 100.3 Vocal take edits

Normalize, Trim silence, Voice shift, Reset, route-to-arrangement, audition and
download already use the bounded readers in `bounded-take-edit.ts` for readable
WAV/AIFF and compressed takes; only unreadable blobs keep the
`decodeAudioData` fallback. Existing focus tests and
`tests/e2e/vocal-suite-edited-takes.spec.ts` cover these paths. The stale audit
line that listed take edits as full-buffer processing was corrected.

### 100.4 Verification

| Check | Result |
| --- | --- |
| `tests/e2e/cinema-streamed-audio-bed.spec.ts` | **passed** in Chromium 148 after the fixes; repeated runs passed 3/3 |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Focused Jest (`webm-opus`, `video-engine`, `bounded-take-edit`, `vocal-suite`) | **4 suites, 127/127 passed** |
| Production build | **passed** (exit 0; existing budget warning and fonts stylesheet warning) |
| `git diff --check` | **clean** |

---

## 101. Stem split streams readable files in bounded chunks

### 101.1 Change

- **Chunked stem split:** `src/app/studio/bounded-stem-split.ts` opens WAV,
  AIFF/AIFF-C and compressed files through `openBoundedTakeSource()`, reads one
  32,768-frame chunk plus 2,048 frames of STFT context on each side, runs the
  existing `separateIntoStems()` DSP on that chunk, and pushes each of the five
  results straight into `WavStreamWriter`. The STFT constants are exported from
  `stem-separation.dsp.ts` so chunk boundaries stay on the hop grid.
- **Arrangement wiring:** `ArrangementViewComponent.onStemFile()` reads the
  upload bytes once, builds a cache key from the bytes (SHA-256, with a
  synchronous fallback), and tries `splitBlobToEncodedStems()` first. Readable
  uploads never call `decodeAudioData`, never copy channels into the worker and
  never allocate five full Float32 or `AudioBuffer` stems. Original bytes stay
  for A/B and the cache. Unreadable blobs keep the decode + worker fallback.
  Progress updates run through the existing splitter panel.
- **Compressed priming trim:** `openCompressedAudioSource()` keeps the track's
  presentation timeline starting at timestamp 0. A negative first timestamp
  (MP3 encoder delay or Ogg Vorbis pre-skip) is treated as priming, so bounded
  readers trim the negative overlap instead of shifting it into the first
  audible samples. Before this fix, the 23.35 s MP3 was offset by 1,105 samples
  against a single full decode.
- **Compressed trailing trim:** `openCompressedAudioSource()` trims trailing
  encoder padding. For MP3 it reads the Xing/Info LAME/Lavf encoder delay and
  padding fields from the first 256 KiB and trims `padding - 529` samples (57,
  1,178 and 1,037 samples on the three factory fixtures). For Ogg Vorbis it
  reads the final Ogg page granule from the last 128 KiB and trims to the exact
  PCM end (43 samples on the 15.94 s fixture). Before this fix, MP3 stems ended
  57 to 1,178 frames late and the OGG stems ended 43 frames past the final
  granule and past Firefox's full decode.
- **Opus, FLAC and M4A/AAC end trim:** Ogg Opus trims to
  `(final granule - OpusHead pre-skip) / 48,000`. On the 15.94 s fixture the
  pre-skip is 312, the final granule is 765,201 and the valid output is 764,889
  frames at 48 kHz; before this fix the stems ended 879 frames late at 765,768
  frames. FLAC and M4A/AAC fixtures already end at the single full-decode
  length of 702,741 frames at 44.1 kHz, so they need no trailing trim.
- **Cache identity:** `StemCacheService.keyFor()` includes a SHA-256 digest of
  the upload bytes, so two files with the same name, type, size and
  modification time cannot restore each other's stems.
- **Cancel and errors:** a bounded split accepts an `AbortSignal` and checks it
  between chunks. The dialog shows a Cancel button while busy; Cancel and Close
  abort the active controller and reset progress. A failed split shows an
  inline error, resets progress and clears on the next upload.

### 101.2 Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| `bounded-stem-split.spec.ts` + `stem-cache.service.spec.ts` + `compressed-audio-source.spec.ts` | **3 suites, 19/19 passed** (includes aborted signal, missing-stem cache record, MP3 LAME trim, Ogg Vorbis granule and Opus pre-skip/granule parsing) |
| Related compressed-reader specs | `bounded-take-edit`, `smart-recording`, `waveform-peaks`, `audio-to-midi`, `sample-streamer`, `track-study`: **6 suites, 135/135 passed** |
| Vocal Suite browser spec (`vocal-suite-edited-takes.spec.ts`, Chromium 148) | **2/2 passed** (WAV edit and long compressed playback still pass after the priming trim) |
| Chunked DSP exactness | A 70,000-frame mono WAV crosses three chunks; every stem WAV matches full-buffer separation within 2/32768 across chunk boundaries |
| Stereo + unsupported blobs | Stereo output keeps 2 channels and valid WAV metadata; an unreadable blob returns null for the fallback |
| Arrangement + cache tests | A readable WAV splits with **0 `decodeAudioData` calls** and **0 `StemSeparationService.separate` calls**; 101/101 tests passed with cache restore/eviction |
| Real-browser check (`tests/e2e/stem-split-bounded.spec.ts`, Chromium 148 and Firefox 150.0.2) | **passed (Chromium 148: 11 tests across runs; Firefox 150.0.2: 10 passed, 1 skipped)**: a 1 s stereo WAV, a 2.56 s mono 44.1 kHz MP3, a 16 s stereo 44.1 kHz MP3, 15.94 s stereo Ogg Vorbis, Ogg Opus, FLAC and M4A/AAC files, and a 23.35 s stereo 44.1 kHz MP3 each produce 5 visible stem cards with valid 16-bit WAV metadata; split and post-reload cache restore both have **0 `decodeAudioData` calls** and **0 worker `separate` calls**; the cached badge shows after reload. The 23.35 s MP3 crosses the 10 s and 20 s boundaries, evicts the first cached window, and keeps non-silent audio after 20 s in the stems and after cache restore. The M4A/AAC test is skipped in Firefox because this Firefox build cannot decode AAC on this host |
| Boundary sample accuracy | Samples in ±4,096 frames at each 10 s and 20 s MP3 boundary and the 10 s OGG boundary match one full decode + full separation with **zero lag**, max **≤ 4/32768** (observed 2) and mean **< 1 LSB**; before the priming trim the 23.35 s MP3 was shifted by 1,105 samples and failed this check |
| End sample accuracy and trailing trim | MP3 stems end at the full-decode length on all three fixtures (**111,734**, **702,741** and **1,027,746** frames) after trimming 57, 1,178 and 1,037 LAME padding frames. OGG Vorbis stems end at **702,741** frames, the final granule (43 below the last packet end and Chromium's 702,784-frame decode; equal to Firefox's full decode). The last ±4,096 frames of all five stems match the full decode at the same frame indices with max **≤ 4/32768** and mean **< 1 LSB**, and `stemFrames <= decodedFrames` passes in Chromium 148 and Firefox 150.0.2. Before this trim, MP3 stems ended 57–1,178 frames late and OGG stems ended 43 frames past the granule |
| Opus, FLAC and M4A/AAC end accuracy | Ogg Opus stems end at **764,889** frames (48 kHz), equal to one full decode after trimming 879 late frames using the OpusHead pre-skip (312) and final granule (765,201); the last 4,096 frames match at the same 48 kHz frame indices in Chromium 148 and Firefox 150.0.2. FLAC and M4A/AAC stems end at **702,741** frames (44.1 kHz), equal to the full decode, with the same tail thresholds; FLAC passed in Chromium and Firefox, and M4A/AAC passed in Chromium (Firefox skipped: full AAC decode is unavailable on this host). Before the Opus trim, its stems ended 879 frames late |
| Cache identity, cancel and error checks | In Chromium and Firefox: two same-name, same-size, same-time WAV files produce different stems and two saved rows; Cancel during a 23.35 s split stops progress, leaves no stems or saved row, and makes 0 decode calls; a broken MP3 shows an inline error with progress 0, then a valid WAV recovers with 5 cards and no extra decode call |
| WebKit browser check | **not run**: WebKit 2287 could not launch in this VM (missing system libraries). `PLAYWRIGHT_BROWSERS=firefox,webkit` selects extra projects; default stays `chromium` |
| Production build | **passed** (exit 0; existing budget warning and fonts stylesheet warning) |
| `git diff --check` | **clean** |

---

## 102. Bounded playback and export end checks after trailing trims

### 102.1 Change

- **End timer no longer cuts the tail:** `BoundedTakePlayer.armEndTimer()`
  used one wall-clock `setTimeout` based on `ctx.currentTime`. A timer that
  fired before the audio clock reached `schedule.nextTime` called `finish()`,
  and `stop()` stopped the last active chunk early. The timer now checks the
  audio clock and re-arms for the remaining time until the clock passes the
  final scheduled chunk. A unit test covers the early-timer case.
- **Browser end coverage:** `tests/e2e/bounded-compressed-ends.spec.ts`
  drives the Vocal Suite audition and WAV download for MP3, Ogg Vorbis, Ogg
  Opus, FLAC and M4A/AAC fixtures. Each file crosses the 10 s compressed
  decode window and carries its format's trailing trim. For each format the
  spec checks:
  - playback and export make **0 `decodeAudioData` calls**;
  - playback schedules the full take in bounded chunks at exact audio times
    with start drift **< 1e-6 s**;
  - playback does not stop before the final scheduled chunk ends
    (`stoppedAt >= scheduledEnd - 0.01 s`);
  - the last playback chunk matches one full decode in level and peaks;
  - the exported WAV is 16-bit stereo at the source rate with exact frame
    count and a quiet tail matching one full decode within **4 LSB** max and
    **< 1 LSB** mean.

### 102.2 Verification

| Check | Result |
| --- | --- |
| `npx jest src/app/studio/bounded-take-player.spec.ts --runInBand` | **6/6 passed** (includes a wall timer that fires before the audio-clock end) |
| `tests/e2e/bounded-compressed-ends.spec.ts` (Chromium 148) | **5/5 passed** after the end-timer fix; before the fix FLAC could stop about 0.11 s before the scheduled end |
| Firefox | skipped: headless Firefox keeps `AudioContext` suspended in this VM, so the bounded audio clock does not run |
| WebKit | not run (missing system libraries in this VM) |
| `npx tsc --noEmit -p tsconfig.spec.json` | **0 errors** |
| Production build | **passed** (exit 0; existing budget warning and fonts stylesheet warning) |
| `git diff --check` | **clean** |
