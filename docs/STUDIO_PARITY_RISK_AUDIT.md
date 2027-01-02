# Studio Parity Risk Audit — top Play store DAWs

*Audit date: 2026-10-16 · Scope: the 8 risk areas raised for Play-store parity
(latency/CPU, memory + sample streaming, battery/thermal, background recording,
audio I/O + device compatibility, touch UX, instrument quality, licensing).*

Method: read the shipped code, not the plan. Every finding below names the file
and line the claim comes from, so the same claims can be re-checked after a fix.
Where a risk is already closed by existing work it is marked **SHIPPED** — the
goal of this document is to stop us re-solving solved problems and to price the
ones that are still open.

Reproduce the evidence:

```bash
# AudioWorklet DSP surface
rg -n "addModule|new AudioWorkletNode" src/app src/assets/worklets
# Main-thread DSP call sites (only the no-Web-Audio capability shim is left)
rg -n "createScriptProcessor" src/app --glob '!*.spec.ts'
# WASM kernels + SIMD build
rg -n "simd128|EXPORTED_FUNCTIONS" scripts/build-wasm.sh
# Memory model: every sample fully decoded to an AudioBuffer
rg -n "decodeAudioData" src/app
# Recording take: streamed out of the capture buffer, never reassembled
rg -n "drainGroups|WavStreamWriter|recordedPeaks" src/app/studio --glob '!*.spec.ts'
# Native shell
cat android/app/src/main/AndroidManifest.xml
```

---

## 1. Real-time latency & CPU — **SHIPPED for main-thread DSP** (two smaller gaps open)

**Already shipped.** Critical DSP already leaves the main thread: nine worklet
processors in `src/assets/worklets/` (synth, sampler, master bus, effects,
sidechain, recording, pitch corrector, stem separator, plugin chain) plus the generic
`src/assets/audio-processor.worklet.js`, wired
from `sampler.ts:79`, `subtractive-synth.ts:86`, `audio-engine.service.ts:836`
(master) and `:3071` (sidechain), `effects/dynamic-effects-rack.ts:351`,
`pitch-correction.service.ts:126`, `studio-recording-engine.service.ts:77`,
`stem-separation.service.ts:405`. The engine detects a host without
AudioWorklet and degrades loudly to a `setInterval` scheduler
(`audio-engine.service.ts:732`, `:1053`) instead of silently failing. WASM is a
first-class path: `studio/wasm/wasm-loader.service.ts` (fetch + instantiate,
JS fallback), JS kernels in `studio/wasm/wasm-dsp-kernels.ts`, C kernels with
`-msimd128` in `scripts/build-wasm.sh:68` and `studio/wasm/c/*.cpp`.

**Closed in this pass — the live plugin chain ran on the main thread.** This was
the single highest-ROI item in the audit. A 512-frame `createScriptProcessor`
block at 48 kHz is ~10.7 ms of kernel work done on the thread that renders the
arrangement, the piano roll and the mixer, so every enabled plugin made
note-entry jitter worse — the "feels cheap on Android" symptom.

| Was (line at audit time) | Disposition |
| --- | --- |
| Master-bus plugin insert, spliced after the width stage (`:2041`) | now the `plugin-chain-processor` worklet |
| Per-track plugin insert (`:2729`) | now the `plugin-chain-processor` worklet |
| Master-bus plugin insert, legacy splice at `masterGain` (`:2789`) | **deleted** — superseded by the width-preserving insert and called from nowhere but its own spec |
| Row 4 (`:2569`), listed here as a "sidechain tap" | **corrected:** that line was the dither noise generator, not a sidechain tap. It is now a looping `AudioBufferSourceNode` |

`rg -n "createScriptProcessor" src/app --glob '!*.spec.ts'` now matches only
`createSilentAudioContext()`, the capability shim the engine hands to callers in
a host with no Web Audio at all — never a live DSP path. See §9f for the design,
and for the parity spec that keeps the worklet's DSP identical to the kernels the
offline render uses.

**Open — low-power adaptation was wired to nothing.** `performanceTier` only
ever changed via `updateAdaptivePerformance(load)`
(`audio-engine.service.ts:3031`), which had **no caller anywhere in the app**:
`rg -n "updateAdaptivePerformance"` matched the definition only. So every device
booted at `ultra`. The Studio already reacts correctly when the tier *does*
change — `studio.component.ts:1375-1403` disables Stage FX with an explanatory
snackbar and `studioClass` switches to `studio-perf`. Closed in this pass by
`StudioDeviceProfileService` (see §9).

**Closed in this pass — six extra AudioContexts** (see §9e). Every non-engine
graph used to call `new AudioContext()` with no `latencyHint`
(`cowrite.service.ts:317`, `vocal-ai.service.ts:112`,
`peer-networking.service.ts:227`, `stem-separation.service.ts:422`,
`audio-recorder-view.component.ts:674`, `haptic.service.ts:222`), so each one
asked the host for an interactive (small-buffer, CPU-hungry) output stream that
competes with the primary engine for the audio device. Each site now states its
latency intent, decode-only work shares a single playback-hinted context instead
of opening one per call, and the two graphs that stayed open for the life of the
app (the call analyser and the separation worklet context) are closed when their
work ends.

**Closed (verified 2026-12-19) — remaining unhinted or unclosed auxiliary
contexts.** The six-site fix above missed more decode/playback helpers.
`LibraryService.putOffline()` opened a fresh interactive `AudioContext` for
every saved deck track and never closed it; it now decodes on the shared
`AuxAudioContextService.analysisContext()`. `FileLoaderService`'s fallback
decoder uses the same shared context, `SampleStreamer` keeps one
playback-hinted chunk-decode context and closes it in `destroy()`, album
sequencing asks for `playback` on its owned decode context, and Android screen
capture states `interactive` on the context it closes when capture stops.
Tests pin the shared analysis context in `LibraryService` and
`FileLoaderService`.

**Closed in part (verified 2026-12-23) — decode and measurement work reuses the
engine graph.** `AudioEngineService` now registers its `ctx` with
`AuxAudioContextService.registerEngineContext()`, and `analysisContext()`
returns that open graph for the decode/measure helpers (`FileLoaderService`,
`LibraryService`, `VocalAiService`) instead of opening a second output stream.
With no engine present, or after its context closes, it falls back to one shared
playback-hinted context. `aux-audio-context.service.spec.ts` pins engine reuse,
the closed-engine fallback and that aux teardown never closes the engine
context; `audio-engine.service.spec.ts` pins the registration.

**Closed in part (verified 2026-12-24) — recorder input monitoring shares the
engine graph.** `AudioRecorderViewComponent` now builds its input meter, noise
gate, capture destination and monitor path on the open Studio engine
`AudioContext`. It closes only a fallback context it created itself, so
stopping a take never closes the engine graph; when the engine is absent or
its context is closed, the fallback still asks for `interactive`. The
component spec pins capture through the engine graph and asserts the engine
context is left open on destroy.

**Closed in code (verified 2026-12-24) — remaining auxiliary graphs share the
engine graph.** `AuxAudioContextService.acquireContext(hint)` returns the open
engine context as an unowned lease, or creates an owned fallback with the
requested hint; `releaseContext()` closes only an owned fallback. Co-write
preview, haptic click, call voice activity, the stem-separation worklet, the
live tuner and the guide completion chime all use it. Each caller detaches its
own nodes, worklet or silent sink and never closes the engine graph. Specs pin
engine reuse and cleanup in `aux-audio-context`, `cowrite`, `haptic`,
`peer-networking`, `stem-separation`, `tuner-live` and
`studio-guide-completion`. System screen capture still keeps its own capture context and closes it when
capture stops. **Closed (verified 2026-12-24):** `SampleStreamer` now borrows
`AuxAudioContextService.acquireContext('playback')` for chunk decode (passed by
`AudioImportService` and `DawprojectMaterializeService`), never closing the
borrowed engine graph, and album sequencing passes
`AuxAudioContextService.analysisContext()` to `decodeAlbumFiles()`. Every audio
fallback now opens only when the engine graph is unavailable.

**Closed (verified 2026-12-19) — sample-rate normalisation.** Decoded imports
(`FileLoaderService.decodeToAudioBuffer`, edited re-decodes and fallback paths
in `AudioImportService`) already resampled to the graph rate. The remaining
cached/network sample path (`FileLoaderService.loadAudio`) now also passes the
decoded buffer through `resampleToRate(ctx, buffer, ctx.sampleRate)` before it
enters the cache. Unit tests pin 44.1→48 kHz and 48→44.1 kHz. The existing
`AudioEngineLatencyService` sample-rate warning remains diagnostic.

## 2. Memory & sample streaming — **PARTIAL** (long WAV, AIFF and MP3/Ogg/FLAC/M4A imports and drops stream; stem split chunks readable files; short one-shots and unreadable fallbacks still decode)

`decodeAudioData` appears in 20+ places (`file-loader.service.ts:64/81/133`,
`library.service.ts:59`, `audio-import.service.ts:770`,
`arrangement-view.component.ts:1037`, `vocal-suite.component.ts:294`,
`drum-machine.component.ts:1442`, `sampler.ts` load path, …). Every import is
decoded to a full PCM `AudioBuffer` in the JS heap and then shipped whole to the
worklet (`sampler.ts:129` and `:167` post the entire `Float32Array`).
`src/assets` is only 2.5 MB and `src/assets/instruments` is 8 KB, so today this
is an **imported-material** problem rather than a bundled-bank problem: a
5-minute 48 kHz stereo stem is ~115 MB decoded (14.4 M frames × 2 ch × 4 B),
and a 12-track arrangement of imported stems is ~1.4 GB before any effects —
far past what a mobile WebView heap survives, even on a 4 GB phone.

**Shipped — the recording capture buffer is now bounded.** The engine used to
push every render quantum into `leftChannel`/`rightChannel` and never spill,
cap or page it: ~23 MB of Float32 per minute, ~1.4 GB for a 60-minute session,
with the join at `stopRecording()` doubling the peak transiently. It now
captures into `RecordingCaptureBuffer`, which holds a 64 MB resident window
(≈2.8 min of 48 kHz stereo) and spills the overflow to IndexedDB; the take is
encoded group by group straight out of the store and the resident window, so it
is never reassembled — see §9. A failed or unavailable spill puts its chunks
back in memory rather than dropping audio, so the worst case is the old
behaviour, never a truncated take.

**Also shipped — the stop-time join is gone, and so is the rehydration. The
take is encoded as it streams.** `stopRecording()` walks the capture buffer's
groups and feeds a `WavStreamWriter` (`wav-stream-encoder.util.ts`, §9b), so the
PCM is never joined into two contiguous `Float32Array`s and never held as a
second copy. Each spilled group is **unlinked from IndexedDB the moment its
bytes are in the WAV**, so the end-of-take footprint is the bounded resident
window (~64 MB) plus the encoded file itself: for the 60-minute 48 kHz stereo
case above, ~750 MB at stop against ~2.1 GB before (the whole performance pulled
back into memory as PCM, with the encoded file built beside it), and during the
take itself ~64 MB rather than ~1.4 GB. Nothing is rebuilt or re-decoded, and
there is no longer a spike at the instant the artist presses stop. The per-channel peak is measured during that same encode, so the
comp lane reads a level instead of decoding or re-scanning the performance.

**Shipped in this item:**
1. ~~A `SampleStreamer` for long imports: keep a bounded preview buffer resident,~~
   **shipped (`src/app/services/sample-streamer.service.ts` +
   `src/app/studio/audio-import.service.ts` +
   `src/app/services/music-manager.service.ts` +
   `src/app/services/audio-engine.service.ts`):** a bounded preview buffer is
   resident for long uncompressed imports (>10 s), playback windows are served from the stored
   file via `AudioBufferSourceNode` slices, and the worklet sampler is kept for
   short one-shots only. Import-side and playback-side wiring are both connected:
   the import path probes the file to attach the real sample rate / channel count,
   the resident window is surfaced through `ImportedAudio.sampleStreamer`,
   `addToProject` stamps `clipStreamer` (`clipOriginSeconds`,
   `clipLengthSeconds`, `clipSampleRate`, `clipChannels`) onto the arrangement
   clip, and `playStep` / `triggerSampler` schedule from the streamer's resident
   window while advancing its playhead.
2. ~~Surface a live memory estimate (resident bytes from the capture buffer, plus
   `performance.memory` where available) in the Engine Metrics card~~
   **shipped 2 Nov 2026:** the `/produce` Engine Metrics card shows JS heap
   used/limit when Chromium exposes `performance.memory`, the recorder's
   resident PCM window, and spilled PCM as a separate label so IndexedDB bytes
   are never counted as RAM. Browsers that hide heap counters say "Not
   exposed" instead of inventing a number.

**Also shipped:** comp-take audition now plays the encoded take through a
`MediaElementAudioSourceNode` routed into the master bus, rather than decoding
the whole take into an `AudioBuffer` first. Auditioning a long comp pass no
longer duplicates its PCM in the heap; the decoded path remains only as a
fallback for hosts without media-element routing.

**Shipped 19 Dec 2026 — Arrangement drops share the streaming import path.**
Dropping audio onto the Arrangement timeline now routes through
`AudioImportService.addDroppedFilesToArrangement()` (called by
`ArrangementViewComponent.onAudioDrop()`), which extracts the picker's
`prepareImportedAudio()` path instead of decoding every dropped file with
`decodeAudioData` in the component. A long uncompressed WAV dropped on the
timeline keeps its `SampleStreamer` and stamps `clipStreamer`,
`clipOriginSeconds`, `clipLengthSeconds`, `clipSampleRate` and `clipChannels`,
so it streams like an imported clip. `audio-import.service.spec.ts` asserts a
12 s mono WAV drop adds a streamed clip with no full `decodeToAudioBuffer`
call; the component spec asserts the drop handler delegates to the service.

**Closed 24 Dec 2026 — compressed containers stream bounded windows.**
`openCompressedAudioSource()` lazily imports MediaBunny (`BlobSource`,
`ALL_FORMATS`, `AudioBufferSink.buffers`) and decodes only requested windows.
`SampleStreamer.attachCompressedSource()` keeps 30 s aligned windows, pins
window 0 plus the latest window (two decoded windows at most) and exposes
`prepareWindowAt()`; the engine schedules the first resident window now and
decodes following windows just before the previous one ends, `allNotesOff()`
cancels pending timers, and offline export awaits each window. Long
MP3/Ogg/FLAC/M4A imports and arrangement drops route here instead of calling
`decodeAudioData`; every compressed container except AIFF now uses this path
regardless of its size-based duration estimate (low-bitrate Ogg and FLAC used
to miss the 10 s threshold and fall back). A container/codec failure falls back
to the full decode path. MediaBunny rejects AIFF, so uncompressed AIFF/AIFF-C
also has a native parser (below) instead of a full decode.

**Verified 24 Dec 2026 in preview Chromium with real 19.2 s files:** MP3
(307,453 B), Ogg Vorbis (224,911 B), FLAC (920,048 B) and M4A/AAC (310,051 B)
each imported and played with **0 `decodeAudioData` calls**, audible live
output (max RMS 0.1097 / 0.1133 / 0.1111 / 0.1499), and exported a 3,857,836 B,
21.87 s stereo 16-bit WAV with PCM RMS 0.0471 / 0.0490 / 0.0491 / 0.0489 and
**0 decode calls** during export. The export only read back the finished WAV
blob, never a source-sized buffer.

**Closed 24 Dec 2026 — saved streamed clips reopen as classic buffered clips.**
A live `SampleStreamer` (Blob URL, reader, caches) cannot survive JSON or
IndexedDB persistence: a saved clip used to carry a serialized `clipStreamer`
stub, and playback/export then called missing methods on it. Before durable
saves `ProjectWorkspaceService` now captures the full PCM from each live
streamer via `SampleStreamer.captureFullBuffer()`, stores it in `audioAssets`,
strips `clipStreamer`, and moves `clipOriginSeconds` to the classic `offset`.
Legacy snapshots with a serialized stub are normalized on restore into a
buffered clip reading `offset`; `MusicManagerService.playStep` and
`ExportService` also check `isLiveSampleStreamer()` so a plain object stub
cannot throw. Save/reload, legacy-stub, export and playback regression tests
pin the round-trip. Local Chromium 148 against the production build saved a
19.2 s streamed MP3 as 47 MB of JSON with **no `clipStreamer` key**, reloaded
auto-opening the set, played it (peak analyser RMS 0.439) and exported a
3,857,836 B / 21.87 s stereo WAV (PCM RMS 0.045).

**Closed 24 Dec 2026 — long AIFF/AIFF-C imports and drops stream.**
`aiff-format.util.ts` parses FORM AIFF/AIFC `COMM`/`SSND` headers (80-bit
extended sample rate, chunk alignment) for integer PCM (8/16/24/32-bit,
big-endian AIFF/twos and little-endian `sowt`) plus `fl32`/`fl64`. Compression
four-character codes are matched case-insensitively.
`SampleStreamer.attachAiffSource()` builds bounded windows straight from the
file bytes, `captureFullBuffer()` returns the whole PCM for saving, and
`AudioImportService` reads the duration from `COMM` and routes files longer
than 10 s through the streamer instead of `decodeAudioData`. `.aif`, `.aiff` and
`.aifc` extensions and `audio/aiff` / `audio/aifc` MIME types get this path.
Compressed AIFF-C codecs and malformed headers still fall back to full decode.
Tests cover NONE, twos, sowt at 8/16/24/32-bit, `fl32`/`FL32`/`fl64`/`FL64`,
compressed-codec rejection, `.aifc` extension/MIME routing and short-file
fallback. Local Chromium against the production build dropped a real 19.2 s
stereo AIFF (3,386,934 B): **0 `decodeAudioData` calls** during import,
playback and export, peak analyser RMS 0.1795, and a 3,857,836 B / 21.87 s
stereo WAV with PCM RMS 0.08899.

**Closed 24 Dec 2026 — comp-view waveform strips read WAV takes in bounded slices.**
`computeWavPeaksFromBlob()` parses PCM/IEEE-float WAV headers and folds peaks
bucket-by-bucket from 1 MiB Blob slices (8/16/24/32-bit PCM and 32-bit float),
matching `computeWaveformPeaks`. `VocalCompViewComponent` uses it before
`decodeAudioData`, so long recorded comp takes draw their 48-row strips without
decoding full PCM; non-WAV or malformed blobs keep the decode fallback.

**Closed 24 Dec 2026 — recorded takes place as streamed clips.**
Recorded-take placement used to decode the whole finished WAV back into an
`AudioBuffer`, undoing the bounded capture and streaming encode work.
`createWavSampleStreamer()` / `createWavSampleStreamerFromArrayBuffer()` build
a bounded `SampleStreamer` from recorded WAV bytes (and return null for
non-WAV or malformed blobs so the decode fallback stays).
`MusicManagerService.placeRecordedTake()` now accepts that streamer, sets its
playhead to the trimmed origin, caches only the resident window and stamps the
clip streamer metadata. Transport takes, recovered takes, component
recordings, flattened comps and Quick Recorder add-to-arrangement all use the
streamed path; `AudioEngineLatencyService.compensationSeconds()` supplies the
latency trim origin in seconds.

**Closed 24 Dec 2026 — recorder take stats read WAV in bounded slices.**
Every finished recorder WAV used to be full-decoded twice for statistics:
`SmartRecordingService.addTakeFromRecording()` decoded it for duration and L/R
peaks, and `AudioRecorderViewComponent.auditTakeLevel()` decoded it again for
the level verdict. `measureWavSignalFromBlob()` now reads PCM/IEEE-float WAV
in 1 MiB aligned slices and returns duration, sample rate, channels, overall and
L/R peaks and RMS; mono mirrors its peak to both channels. Both callers use the
summary for WAV and keep their decode fallback for other blobs.

**Closed 24 Dec 2026 — comp rendering reads matching-rate WAV takes in bounded
slices.** `SmartRecordingService.renderCompAssembly()` used to full-decode
every take in the comp and keep all decoded PCM until the render ended.
`openWavPcmReader()` now reads frame ranges through bounded Blob slices, and
the render fills output in 65 536-frame blocks from only the needed source
range. Takes at other sample rates, compressed blobs and non-WAV files keep
the `decodeTake()` fallback because they need resampling or container parsing.
The render still allocated its full output channels before encoding.

**Closed 24 Dec 2026 — comp output streams through `WavStreamWriter`.** The
render now walks the output timeline in 65 536-frame blocks, builds only one
block's L/R samples at a time and pushes it to `WavStreamWriter`. The delivered
WAV is still 16-bit stereo at the AudioContext rate, with the same crossfade,
roll and splice behavior.

**Closed 24 Dec 2026 — recorder WAV takes transcribe in bounded slices.**
The recorder's To MIDI path fetched and full-decoded the whole take before
`transcribeMonophonic()`. `transcribeWavMonophonic()` now reads channel 0 in
16 384-frame chunks through `openWavPcmReader()`, downsamples each chunk with a
carry buffer and runs the same frame analysis, median smoothing and note
segmentation. `AudioRecorderViewComponent.latestTakeToMidi()` uses it when a
take has a blob; non-WAV blobs and read failures keep the decode fallback.

**Closed 24 Dec 2026 — deck library AI study reads WAV tracks in bounded
slices.** `LibraryService.putOffline()` used to full-decode every saved track
before `AiService.studyTrack()`. `analyzeWavTrackFromBlob()` in
`track-study.util.ts` now reads channel 0 in 65 536-frame chunks through
`openWavPcmReader()` and computes duration, peak/RMS, silence, clipping and the
same first-60-second onset BPM estimate. `AiService.studyTrackFromBlob()`
records the analysis; `putOffline()` calls it first and keeps the decode path
for non-WAV tracks. BPM and formatting helpers are shared with
`AiService.analyseBuffer()` so both paths agree.

**Closed 24 Dec 2026 — WAV streamer windows read Blob slices.** Long WAV
imports and recorded WAV takes used to copy the whole file into an
`ArrayBuffer` before attaching the bounded streamer.
`SampleStreamer.attachWavBlobSource()` now reads the header and each decoded
window through `openWavPcmReader()` and bounded Blob slices. The streamer marks
these tracks as async-windowed, so playback and export fetch each window with
`prepareWindowAt()` while pinning window 0 and the latest window.
`AudioImportService.prepareImportedAudio()` uses this path for long WAV files,
and `AudioRecorderViewComponent.exportToArrangement()` reads a stored recording
blob without fetching its URL. Non-WAV Blobs return null without a full read;
3+ channel WAV layouts still use the full-byte attach fallback.

**Closed 24 Dec 2026 — non-WAV track study reads bounded slices.**
`analyzeTrackFromBlob()` now studies WAV, AIFF/AIFF-C and compressed tracks
(packet by packet through `openCompressedAudioSource`) with one shared
streaming accumulator for peak, RMS, silence, clipping and BPM.
`AiService.studyTrackFromBlob()` records all supported formats; malformed or
unsupported data keeps the decode fallback.

**Closed 24 Dec 2026 — AIFF imports stream from Blob slices.**
`openAiffPcmReader()` parses a bounded header and reads PCM frames through Blob
slices. `SampleStreamer.attachAiffBlobSource()` makes AIFF/AIFF-C tracks
async-windowed, and `AudioImportService.prepareImportedAudio()` uses the Blob
path before its byte fallback. Compressed AIFF-C codecs and >2-channel layouts
still use the full-byte fallback.

**Closed 24 Dec 2026 — compressed comp renders and mismatched-rate takes.**
`SmartRecordingService.openCompSource()` opens compressed takes at their native
rate through MediaBunny and decodes bounded 10 s windows during the render.
`resampleCompSource()` maps native-rate frames to the session rate with linear
interpolation while fetching only the needed source frames, so both WAV and
compressed takes at other sample rates render without a full decode. Unsupported
containers still fall back to a full decode.

**Closed 24 Dec 2026 — compressed vocal comp waveforms.**
`computeCompressedPeaksFromBlob()` now draws compressed take peaks packet by
packet through MediaBunny with the same buckets as `computeWaveformPeaks()`.
`VocalCompViewComponent.loadTakePeaks()` uses it before the decode fallback.

**Closed 24 Dec 2026 — non-WAV take stats read bounded packets.**
`measureCompressedSignalFromBlob()` measures duration, L/R peaks and RMS from
MediaBunny packets one at a time. `SmartRecordingService.measureTake()` and
`AudioRecorderViewComponent.measureBlob()` use it after the WAV slice reader
and keep decode only for unreadable containers.

**Closed 24 Dec 2026 — non-WAV recorded takes place as streamed clips.**
`createBlobSampleStreamer()` tries WAV slices, AIFF slices and then bounded
MediaBunny windows for a recorded or compiled Blob. Component recording,
transport take placement, recorder export/placement and comp flatten now use
it, so AIFF and compressed takes become streamed clips without a full decode.
Unsupported containers still keep the decode fallback.

**Closed 24 Dec 2026 — non-WAV take MIDI transcription reads bounded windows.**
`transcribeBoundedSource()` runs the shared pitch analysis for WAV, AIFF/AIFF-C
and compressed readers. `transcribeCompressedMonophonic()` decodes one bounded
10 s mono window at a time through MediaBunny and disposes the source;
`transcribeBlobMonophonic()` picks the first bounded reader that opens the
Blob, and `AudioRecorderViewComponent.latestTakeToMidi()` uses it before the
fallback for unreadable blobs.

**Closed 24 Dec 2026 — imported audio MIDI reads bounded ranges.**
`transcribeBoundedSource()` accepts a start/end range in seconds, and
`AudioImportService.transcribeSelectedToMidi()` uses it on the source blob for
unprocessed imports. The selected trim region is read from bounded slices or
compressed windows without needing a decoded buffer, capped at 30 s; rendered,
enhanced, stretched, pitched or edited imports keep the existing buffer path.

**Closed 24 Dec 2026 — edited imports stream into the arrangement.**
`AudioImportService.addToProject()` opens the rendered edited WAV with
`createBlobSampleStreamer()` and adds a streamed clip with the resident window,
streamer sample rate and channel count. Unsupported blobs still use the decode
fallback.

**Closed 24 Dec 2026 — untouched vocal takes stream into the arrangement.**
`VocalSuiteComponent.routeTakeToArrangement()` opens an untouched take with
`createBlobSampleStreamer()` and places it with the trimmed head, latency
offset and kept length as streamed clip fields. Edited takes and unsupported
blobs keep the full decode path.

**Closed 2 Jan 2027 — vocal take edits stay bounded.**
`VocalSuiteComponent.normalizeTake()`, `trimTakeSilence()`, `shiftVoice()`,
`resetTakeEdits()` and `routeTakeToArrangement()` use `bounded-take-edit.ts`
helpers over WAV/AIFF slices and compressed windows; the browser check makes
no `decodeAudioData` calls for Normalize, Trim silence, Voice shift and
audition of a readable take. Only unreadable blobs keep the decode fallback.

**Closed 2 Jan 2027 — vocal take preview, download and reset stay bounded.**
`VocalSuiteComponent.auditionTake()` plays takes the bounded readers can open
through `BoundedTakePlayer`, which schedules short chunks on the audio clock
over the trimmed region. `downloadRecording()` renders the kept region with
`renderTakeRegion()` from bounded reads, so it never decodes the whole take.
`resetTakeEdits()` clears the edited copies and rebuilds the waveform with
`computeBoundedTakeEnvelope()`. Edited takes and unsupported blobs keep the
decode fallback. A focused test covers the trimmed WAV download with **0
`decodeAudioData` calls**.

**Closed 2 Jan 2027 — Vocal AI take evidence reads bounded samples.**
`analyzeVocalBlob()` measures WAV frames through `openWavPcmReader()` slices
and compressed packets through `openCompressedAudioSource()` windows, so
`VocalAiService.describeVocalTake()` no longer decodes the uploaded take when a
bounded reader can open it. The shared analysis-context decode remains the
fallback for unreadable blobs.

**Closed 2 Jan 2027 — mastering reference and album export stay bounded.**
`analyzeBoundedReference()` reads WAV/AIFF slices and compressed windows through
`openBoundedTakeSource()`, feeds chunks to `LoudnessMeter`, computes peak/RMS/
chunked true peak, and reads only the centered 32,768-frame window for the
spectrum. `MasteringSuiteComponent.toggleReferenceAudition()` plays streamed
references through `BoundedTakePlayer`. `decodeAlbumFiles()` stores source
handles and durations instead of decoded buffers, and `renderAlbumWav()` writes
one 16-bit stereo WAV chunk group at a time with gap silence. Unreadable blobs
keep the decode fallback.

**Closed 2 Jan 2027 — stem split source PCM is released.**
`ArrangementViewComponent.onStemFile()` keeps the original upload bytes for
original-version A/B (through an `HTMLAudioElement`) and for the cache.
`StemCacheService` stores raw source bytes and encodes only the five stems, and
restore decodes stems only. The source `AudioBuffer` is released after
separation.

**Closed 2 Jan 2027 — DAWproject import opens a bounded reader first.**
`DawprojectMaterializeService.materializeAudioClips()` opens embedded clips with
`createBlobSampleStreamer()` before decoding. Long readable clips stream
straight into the arrangement with no full decode; short readable clips use the
resident window; unreadable blobs keep the decode fallback.

**Closed 2 Jan 2027 — stem split streams readable files in chunks.**
`splitBlobToEncodedStems()` opens readable WAV, AIFF/AIFF-C and compressed
files with `openBoundedTakeSource()`, separates 32,768-frame chunks with
2,048-frame STFT context on both sides, and writes each of the five stems
through `WavStreamWriter`. `ArrangementViewComponent.onStemFile()` reads the
upload bytes once for a content-hash cache key and for A/B/cache storage, and
tries this path before any full decode. Unreadable blobs keep the decode +
worker fallback. Chunked output matches full-buffer separation across chunk
boundaries in tests, and the component test makes **0 `decodeAudioData` calls**.
The real-browser check confirms five stem cards and IndexedDB cache restore
after reload for WAV, MP3 and OGG files (including 16 s MP3 and 15.94 s OGG
files that cross one 10 s compressed decode window, and a 23.35 s MP3 that
crosses two windows and evicts the first cached window), all with **0
`decodeAudioData` calls**.

**Closed 2 Jan 2027 — compressed stem alignment, cache identity, cancel and
errors.** `openCompressedAudioSource()` now keeps timestamp 0 as the presentation
start and lets callers trim negative priming timestamps; the previous shift put
1,105 MP3 encoder-delay samples (or Ogg Vorbis pre-skip) at the front. Browser
samples around the 10 s and 20 s decode windows now match one full decode within
4/32768 with zero lag. `StemCacheService.keyFor()` includes a SHA-256 digest of
the upload bytes, so equal metadata with different content cannot restore the
wrong stems. The splitter has an AbortSignal-aware bounded split, a Cancel
button, abort on Close, and an inline error with progress reset; Chromium 148
and Firefox 150.0.2 pass all 8 stem-split browser tests. WebKit was not run
because its browser binary could not launch in this VM.

**Closed 2 Jan 2027 — compressed stem trailing padding is trimmed.**
`openCompressedAudioSource()` reads the MP3 Xing/Info LAME padding and trims
`padding - 529` samples (57, 1,178 and 1,037 samples on the factory fixtures).
For Ogg Vorbis it reads the final Ogg page granule and trims the last packet
block to the exact PCM end (43 samples on the 15.94 s fixture). For Ogg Opus
it reads OpusHead pre-skip (312) and the final granule (765,201), trimming 879
late frames to end at 764,889 frames at 48 kHz. FLAC and M4A/AAC fixtures
already end at the full-decode length (702,741 frames at 44.1 kHz). Bounded
stems now end at the full-decode frame count on all tested formats and never
extend past a single full decode; tail samples match the full decode at the
same frame indices in Chromium 148 and Firefox 150.0.2 (M4A/AAC in Chromium;
Firefox cannot decode AAC on this host).

**Closed 2 Jan 2027 — streamed video bed plays and exports audibly.**
`VideoEngineService.startAudioOverlay()` resumes a suspended AudioContext so a
media element routed into the master bus does not stall at 0 s. The real-browser
check loads a WAV bed, plays, seeks, toggles loop, changes volume and exports a
WebM whose Opus track decodes to non-silent bed audio. `extractWebmOpus()` now
walks every unknown-size Cluster in a MediaRecorder WebM; it previously stopped
at the first Cluster, dropping later packets and sometimes exporting silence.

**Closed 2 Jan 2027 — video bed, captions and cached stems stay bounded.**
`VideoEngineService.loadAudioOverlay()` opens readable beds with
`openBoundedTakeSource()`, runs `analyzeBoundedAudioTransients()` over bounded
chunks and plays through a media element source into `masterGain`; unreadable
beds keep the decode fallback. `WhisperTranscriptionService.transcribeBlob()`
reads one 30-second window at a time from bounded sources and resamples each
window to 16 kHz mono. `StemCacheService` stores the five stems as encoded WAV
blobs with header metadata, restores without decoding them, and
`MusicManagerService.addStreamedStemsAsAudioTracks()` attaches streamed clips
from the WAV blobs; stem audition plays the WAV blob directly.

**Still open:** other `decodeAudioData` call sites (short one-shots and
unreadable-blob fallbacks) still load whole files. The new readout makes their
heap cost visible; moving those paths onto the streamer is the remaining work.

## 3. Battery / thermal — **PARTIAL**

Visual work is the main main-thread cost and it is already tiered: the DJ deck
drops its scopes to 30 fps on mobile/low-power
(`dj-deck.component.ts:385`, `:437`), `UIService.isLowPower`
(`ui.service.ts:86`) drives the `perf-mode-active` body class, and the Studio
has a `studio-ultra` / `studio-perf` shell split (`studio.component.ts:979`).
**Closed (verified 2026-12-19) — thermal proxy tiering.** `AudioEngineLatencyService`
compares the earlier and later halves of the last four `runOfflineBenchmark()`
runs. When both later runs average at most 65% of the baseline, it sets
`thermalState = 'throttled'`, latches the state for the session and calls
`updateAdaptivePerformance(100)` so the engine drops to the low-power tier; the
Studio's existing tier guard turns Stage FX off with its explanation, and the
Engine Metrics card shows **Thermal Proxy · Throttled** with a recommendation.
A single noisy benchmark does not trigger it. Unit tests pin the pure detector,
the downgrade call, the latch and the nominal/improving case.

## 4. Background recording / long-running tasks — **COVERED in code** (playback and capture ship; physical-device verification pending)

**Already shipped:** background *playback* is real, not a WebView trick.
`radio-background-audio.service.ts:29-96` binds
`@mediagrid/capacitor-native-audio`, and `AndroidManifest.xml` declares the
`MediaSessionService` with `android:foregroundServiceType="mediaPlayback"`, the
matching `FOREGROUND_SERVICE_MEDIA_PLAYBACK` permission, `WAKE_LOCK` and
`POST_NOTIFICATIONS`. Studio transport playback uses the same native model:
`.StudioPlaybackService` is started/stopped by `NativePlaybackService`, and
`AudioSessionService.finalizeForBackground` keeps playback alive while
`nativePlayback.active()`.

**Shipped — the take no longer dies with the process.** The session already
answered `visibilitychange` by stopping the transport (`AudioSessionService`
`handleVisibilityChange`), but the save was fire-and-forget:
`MusicManagerService.stopRecording()` called
`this.recordingEngine.stopRecording()` and returned `Promise.resolve(null)`, so
nothing could know whether the worklet had flushed, the WAV was encoded or
IndexedDB had committed — a WebView frozen mid-flush lost the performance while
every caller reported success. Now (§9c): the promise is awaited; `freeze`
(Page Lifecycle API — fires just before the WebView is suspended) and `pagehide`
(which covers tab discard/swipe-away, where `visibilitychange` never fires) both
finalize a live session through the same path; a capture that outlived the
transport is caught too; and the in-flight save is exposed so a caller can await
durability.

**Closed in code (verified 2026-12-19) — capture *continues* in the background
on Android.** `AndroidManifest.xml` declares `FOREGROUND_SERVICE_MICROPHONE`,
`FOREGROUND_SERVICE`, `RECORD_AUDIO` and `.StudioCaptureService` with
`foregroundServiceType="microphone"`. `StudioNativePlugin.startCapture()`
checks `RECORD_AUDIO` and starts that foreground service;
`NativeCaptureService` tracks it; `AudioSessionService` starts it when a
microphone pass is armed (`toggleRecord`), and `finalizeForBackground` leaves
recording running while `nativeCapture.active()`. The microphone stream is still
owned by Chromium in the WebView; the foreground service supplies the Android
process guarantee and notification. The native service and a physical
locked-screen recording pass were not built or tested in this VM (no
Java/Android SDK).

## 5. Audio I/O permissions & device compatibility — **COVERED**

Capture already asks for the right constraints — `echoCancellation: false`,
`noiseSuppression: false`, `autoGainControl: false`
(`studio-recording-engine.service.ts:62-70`) — which is what a DAW needs and
what most web apps get wrong. A headless/no-mic host is classified as an
environment, not a fault (`NotFoundError` → warn, `:118`).
**Measurement — closed.** The Settings "Calibrate This Device" action already
ran `calibrateFromCurrentDevice()`, but the run died with the tab: only the
single `latencyCompensation` number reached the profile. The run now also
persists a durable per-device baseline —
`{ deviceModel, apiLevel, totalLatencyMs, benchmarkSpeedRatio, capturedAt }`,
identity from `resolveDeviceIdentity()` — User-Agent Client Hints
(`model`/`platformVersion`) where the host grants them, falling back to the UA.
Chrome's reduced `Android 10; K` UA names no real handset, so it is recorded as
an unknown Android device with a null API level rather than a fabricated model
and release; other platforms report their platform and a null API level —
into localStorage (`smuve_device_latency_baseline`), reloaded on construction
into `storedBaseline()`. An effect pre-fills
`settings.studio.latencyCompensation` from that baseline the first time a
**hydrated** profile (`ProfileStoreService.hydrated`, set by
`loadProfile()`) settles in with compensation still 0 — never against the
pre-load placeholder, whose stock compensation of 0 would otherwise be writtenback over the artist's stored profile. A value the artist already set is never
overwritten, and a fresh calibration run marks itself applied so it cannot
echo back. Settings → Studio carries the explicit opt-out
(`studio.autoLatencyCompensation`; absent counts as on for existing profiles),
so a deliberate 0 ms is not re-filled behind the artist's back. 12 unit tests
pin the UA parsing (including the reduced UA and the client-hint recovery), the
persist/reload cycle, the hydration gate, the pre-fill, the opt-out and the
non-zero guard.

## 6. UX polish & touch ergonomics — **PARTIAL**

Covered by real work: `enhanced-touch-gesture.service.ts`,
`studio/shared/platform-ux.css`, `tests/e2e/studio-touch-gestures.spec.ts`, the
touch-oriented sound-pad grids, and the shipped 5-step onboarding tour (Master
Plan C3).**Closed for the named fine-motor controls (2 Nov 2026):** short piano-roll notes keep a centre move zone inside the 20px touch resize band; velocity bars accept the nearest bar within a finger-sized radius; arrangement trim/fade buttons get 44px coarse-pointer boxes; transport loop chips are 44px and waveform loop handles use a 22px touch radius. **Fine-fader mode closed in code (19 Dec 2026):** the Mixer header now has an explicit `Fine` toggle (`aria-pressed`, active style, 44px target in phone portrait and landscape) and it drives `fineFaderMode`; every track strip and the master strip bind `.fine-mode` for the toggle or slow-drag/Shift precision, the fader cap gets the existing violet indicator, and the master fader gained the same precision state and feedback. Unit tests cover toggle state, visible strip/master classes, fast drags using the 1/600 ratio in explicit Fine mode, and slow-drag master feedback; a headless browser phone pass at 390×844, 360×640, 844×390 and 320×568 showed the Fine button inside the viewport, 44px high, with no header or document horizontal overflow. Remaining: physical on-device verification of the mixer's fine-fader mode on a 5" screen. These were CSS/`pointer`-level fixes, not architecture.

## 7. Instrument / plugin sound quality — **PARTIAL**

The JS→WASM duality is already honest: `wasm-dsp-kernels.ts:6` documents that the
JS kernels are the reference implementation and `saturation.cpp:6` mirrors them
"exactly", with `WasmLoaderService` falling back automatically and the UI
badging the runtime (`plugin-store.component.html:19-25`). **Open:** quality
upside is still on the table in two places — (a) the C kernels are a subset
(dynamics, EQ, saturation, master chain, algorithmic reverb) while granular /
convolution / wavetable interpolation remain JS
(`studio/granular-synth.ts`, `studio/wavetable-synth.ts`,
`studio/effects/convolution-reverb.service.ts`), and (b) there is no bundled
instrument content at all (`src/assets/instruments` is 8 KB of presets), so
"ship curated sample banks or native-rendered synths" is untouched. The store's
sound-pack SKUs are a seeded catalog (`docs/MASTER_PLAN.md` C2) and need a real
content pipeline before they can be sold.

## 8. Legal / licensing — **CLOSED in repository (2026-12-19)**

The repository had **no `LICENSE` and no `NOTICE`/`THIRD_PARTY_NOTICES` file**,
while the app bundles third-party audio and UI code
(`@mediagrid/capacitor-native-audio`, `tone`, Angular) and ships media samples.
**Closed (verified 2026-12-19):** `LICENSE` records the proprietary
all-rights-reserved decision (`package.json` now declares
`"license": "UNLICENSED"`), and `THIRD_PARTY_NOTICES.md` lists every direct
`package.json` dependency with its license text plus the bundled sample credits;
`scripts/generate-third-party-notices.mjs` regenerates the file. The unused
`com.google.android.gms.permission.AD_ID` permission was already removed in the
2026-12-16 packaging pass (see `STUDIO_PLAY_PARITY_AUDIT` §20), so the manifest
matches the no-ads build. Sample-bank provenance remains a release task for any
new commercial pack.

---

## Prioritized backlog

| # | Item | Area | Effort | Payoff |
| --- | --- | --- | --- | --- |
| P0 | ~~Move the live plugin chain (track + master inserts) from `ScriptProcessor` to an AudioWorklet hosting the existing kernels~~ **shipped (§9f)** | 1 | — | No main-thread DSP left in the engine; input→output jitter on Android |
| P0 | ~~Bound / page the recording capture buffer before it OOMs a 3 GB phone~~ **shipped (§9)** | 2 | — | Long takes no longer crash the WebView |
| P1 | ~~Stream the WAV encode from the collected chunks (removes the stop-time join)~~ **shipped (§9b)** | 2 | — | Stop-time peak is the take, not 2× it |
| P0 | ~~Microphone foreground service so capture *continues* while backgrounded (permission + `microphone` FGS type + native plugin)~~ **shipped in code (§4)**: `.StudioCaptureService` + `FOREGROUND_SERVICE_MICROPHONE`, started by `NativeCaptureService`; device run not available in this VM | 4 | — | Recording parity with FL Mobile / Cubasis |
| P1 | ~~Backgrounding silently destroyed a live take~~ **shipped (§9c)**: durable finalize on hidden/freeze/pagehide; the engine's stop promise is no longer dropped | 4 | — | The captured audio survives backgrounding |
| P1 | **Shipped in this pass:** device-class detection driving the adaptive engine tier (§9) | 1, 3 | — | Low-end devices stop booting the full budget |
| P1 | ~~Cap the "extra AudioContext" count / pass `latencyHint` at the six non-engine call sites~~ **shipped (§9e)**; decode/measure helpers now reuse the engine graph when it exists (23 Dec 2026, §1) | 1, 3 | — | Every auxiliary graph states its latency intent; decode work reuses the engine or one shared context; call/separation graphs are released |
| P1 | ~~Sample streaming for long imports (bounded preview + windowed playback)~~ **shipped (§2)**: `SampleStreamer` resident window + clip-streamer admission & playback coupling | 2 | — | Multi-stem projects on low-RAM devices |
| P1 | ~~Device calibration run persisted into the profile (latency baseline per model/API level)~~ **shipped (§5)**: durable per-device baseline + compensation pre-fill | 5 | — | Accurate record compensation without guesswork |
| P2 | Piano-roll / arrangement / mixer touch ergonomics pass — **mixer fine-fader toggle + strip/master feedback shipped 19 Dec 2026 (§6)** | 6 | 2–3 d | Visible polish; table stakes vs the leaders |
| P2 | Granular / convolution / wavetable kernels to WASM with SIMD | 7 | 3–5 d | Quality + CPU on the heaviest instruments |
| P2 | ~~`LICENSE` + third-party notices + AD_ID decision~~ **shipped (§8)** | 8 | — | Play Data Safety + legal hygiene |
| P3 | ~~Thermal-proxy tiering from the rolling benchmark window~~ **shipped (§3)** | 1, 3 | — | Sustained-session stability |
| P3 | Curated sample-bank content pipeline | 7 | — | Commercial content store |

## Measurement plan (what to run, and what "good" is)

Nothing in this document should be closed by opinion; each P0/P1 item has a
number attached:

| Metric | Target | How |
| --- | --- | --- |
| Round-trip latency (input → monitored output) | < 20 ms musician-acceptable, < 30 ms OK | `AudioEngineLatencyService.captureSnapshot()` on device; `/produce` Engine Metrics card already renders it |
| Concurrent tracks + live plugin inserts before audible glitching | ≥ 8 tracks / ≥ 4 inserts on a mid phone | Load a fixed 8-track project, sweep plugin count, log dropouts |
| Offline render speed ratio | ≥ 1.0 (faster than real-time) | `runOfflineBenchmark(1)` — existing rolling window |
| Memory with a representative 5-minute multi-stem project | < 400 MB and flat over 10 min | Chrome DevTools memory timeline over USB + Capacitor WebView debugging |
| Battery | < 8 %/h playback, < 15 %/h with capture armed | `adb shell dumpsys batterystats` before/after a scripted 30-minute session |
| Tier stability | No unintended tier flips in a 30-minute session | `StudioDeviceProfileService.profile()` + the DEVICE reason list in Engine Metrics |

Device matrix to run before the next Play upload: the capacitor config targets
API 36 (`capacitor.config.ts`), so cover at least one API 33/34 device (the
Android 14 FGS-type rules), one budget device (≤ 4 cores / 3 GB), one mid phone
and one tablet — plus the WebView-only path with AudioWorklet disabled, which is
what `StudioDeviceProfileService` now classifies.

## 9. Delivered in this pass

### 9a. Bounded recording capture (`RecordingCaptureBuffer`)

`src/app/studio/recording-capture-buffer.ts` (+ `recording-spill.store.ts`,
`recording_chunks` store, DB v8) — the recording engine no longer holds a whole
session in RAM:

- Resident PCM is capped at 64 MB; overflow is spilled **oldest first**, one
  group in flight at a time, so spilled records are contiguous and always older
  than anything resident. `drainGroups()` streams records-by-index followed by
  the resident window, i.e. capture order, with no gap when a spill happened
  mid-take, and unlinks each record once its group has been handed to the
  encoder.
- `IdbRecordingSpillStore` **verifies each write**: `LocalStorageService.saveItem()`
  is a deliberate silent no-op when IndexedDB is missing/blocked, which would
  otherwise let the buffer discard audio it never stored. The store checks
  `persistenceStatus()` first and reads the record back, throwing on either
  failure — the buffer then restores the chunks in front of the resident queue
  and stops spilling for that take.
- `clear()`/`beginSession()` filter by `sessionId`, so finishing one take can
  never unlink another take's audio; each new take retires the previous
  session's chunks in the background once its WAV exists.
- Tests: 10 in `recording-capture-buffer.spec.ts` (budget, ordering, no-spill
  store, write-failure recovery, session retirement, release, streaming the take
  out of the store while unlinking each group, no double yield on a second
  drain, channel mirroring)
  and 6 in `recording-spill.store.spec.ts` (write verification, blocked
  persistence, per-session read/clear isolation), plus an end-to-end engine test
  in `studio-recording-engine.service.spec.ts` that drives the real worklet
  message path with a tiny budget and asserts the finished WAV still carries
  every captured frame.

### 9b. Streaming WAV encode + per-take peaks (`WavStreamWriter`)

`src/app/studio/wav-stream-encoder.util.ts` — the take is encoded as it streams
out of the capture buffer instead of being joined and encoded in one pass.
`StudioRecordingEngineService.stopRecording()` walks `capture.drainGroups()` and
pushes each group into a `WavStreamWriter`, so the stop-time allocation is one
group rather than the whole file, and the take is never reassembled.

- Each group becomes its own Blob part, and the **header is written from the
  frames that actually arrived** (`end()`), so a RIFF length that disagrees with
  the data chunk is unrepresentable. The old shape — join the take, allocate
  the encoded copy, write a header from a frame count the caller tracked
  separately — could report a length the data chunk did not have.
- `drainGroups()` **unlinks each spilled record as its bytes land in the WAV**,
  so a 60-minute take does not leave its PCM on IndexedDB after the file exists.
  Unlinking is by record id (`CaptureSpillStore.remove`), not a full store read
  per group, and a failed unlink is recorded (a storage leak) rather than thrown
  — the caller already holds the audio.
- The writer **measures each channel's peak as it writes** (`stats.peakLeft` /
  `peakRight`, converted by `peakDbFs()`), published as
  `recordingEngine.recordedPeaks()`. `SmartRecordingService` comp captures read
  `recordedBlob()` + `recordedPeaks()` and now only rehydrate
  (`getRecordedBuffers()`) as a fallback for the case where the engine produced
  no blob at all — a long comp pass no longer pays for a second copy of itself.
- `WavStreamEncoder` (chunk-array in, Blob out) is kept as the thin wrapper the
  other capture callers use; it and the writer are **proven byte-identical** to
  `WavEncoder.encodeMultiChannel(joined, …)`: 7 spec cases compare raw bytes
  across uniform chunks, ragged/odd chunk boundaries (what a 50 ms worklet chunk
  plus a short flush actually produces), mono, the 16-bit clamp/scale range,
  group-by-group feeding, and non-`wav-16` formats. Anything the streaming path
  cannot prove identical (different chunk layouts per channel) falls back to the
  contiguous encoder rather than guessing.
- `end()` is idempotent, so a retried save reuses the finished file instead of
  building a second copy, a group whose channels do not line up is rejected
  rather than silently interleaved wrong, and a mono writer mirrors its one
  channel as the right peak. 14 spec cases in
  `wav-stream-encoder.util.spec.ts`.
- The engine spec keeps the end-to-end guarantee: the same performance run
  through a 64-byte budget (spilling) and through a 64 MB budget (no spill)
  produces **byte-identical take audio**, the spilled record is unlinked once
  the take is out, and the finished blob is published with its measured peaks;
  `smart-recording.spec.ts` covers the comp lane taking that streamed blob and
  its peaks instead of calling `getRecordedBuffers()`.

### 9c. Background-safe take finalize

`audio-session.service.ts` + `music-manager.service.ts`:

- `MusicManagerService.stopRecording()` now **awaits** the recording engine
  (worklet FLUSH → WAV encode → IndexedDB commit) instead of dropping that
  promise and resolving instantly, so "the take is saved" is a statement a
  caller can act on. Guarded, so the empty engine doubles in the existing specs
  stay valid.
- `AudioSessionService` finalizes a live session on `freeze` and `pagehide` in
  addition to `visibilitychange`, and the guard now also catches a capture graph
  that outlived the transport (`recordingEngine.isRecording()`, which is the
  case for a pass started outside the record button). `lastBackgroundStopAt`
  records when it happened so the Studio can explain why the transport stopped,
  and `whenTakeSaved()` resolves once the audio is durable.
- Tests: 6 new cases (pagehide saves a live pass, freeze saves, a capture that
  outlived the transport is caught, an idle session is left alone, a pass that
  captured nothing is *not* faked as saved, and the save promise really gates on
  the engine), plus 2 in `music-manager.service.spec.ts` pinning that
  `stopRecording()` resolves only after the engine's stop settles, and resolves
  without throwing against a double with no `stopRecording`.

### 9d. Device capability detection (`StudioDeviceProfileService`)

`src/app/services/studio-device-profile.service.ts` — capability classifier +
budget, wired into the Studio Engine Metrics card. It closes the "detection"
half of the low-power item:

- Deterministic classification from `hardwareConcurrency`, `deviceMemory`,
  mobile WebView, AudioWorklet availability, WebAssembly + SIMD validation
  (standard `wasm-feature-detect` probe), Data Saver and reduced-motion.
- Per-tier budgets (`high` 32 voices / 8 effects, `mid` 16 / 4, `low` 8 / 2;
  `maxTracks` is `Infinity` on every tier, with the guard still honoring a finite
  value if a profile supplies one) that consumers can opt into.
- It is the missing caller of `AudioEngineService.updateAdaptivePerformance()`:
  a ground-floor device now boots at the `performance` tier, which the Studio
  already handles (`studio.component.ts:1375` disables Stage FX and explains
  why; the shell switches to `studio-perf`). Mid phones deliberately keep
  `ultra` plus a smaller budget, so the common device is not punished.
- Engine Metrics gained `Device class` + `Voice budget` cells and a `DEVICE`
  reason list, so a tier change is never unexplained.
- 13 unit tests (`studio-device-profile.service.spec.ts`) pin the tier
  boundaries, the safe fallback for browsers that report nothing, the
  AudioWorklet/Data-Saver downgrades, and the engine wiring.

**Voice ceiling — closed.** The integration point this audit first suggested
(the `Instrument` constructors) turned out to be dead code: those subclasses
are imported only by `synth-classes.spec.ts`, while every audible note runs
`AudioEngineService.triggerAttack` → `buildVoiceGraph`. Enforcement lives
there instead: `StudioDeviceProfileService.applyToEngine()` pushes
`budget().maxVoices` down the same road it already walks for
`updateAdaptivePerformance`; the live path prunes expired voices and steals
the oldest one whenever the ceiling is full; and `setVoiceBudget()` sheds
voices immediately when a re-classification lowers the ceiling. The offline
bounce passes no voice handle, so an export is never throttled by the
interactive ceiling.

**Effect and track budgets — closed in code (verified 2026-12-19).**
`MusicManagerService` computes `effectLimit` from
`deviceProfile.budget().maxActiveEffects` and enforces it through `canAddEffect`:
adding or enabling macro effects, adding or enabling plugin inserts, restoring a
bypassed insert and the plugin-chain update paths all refuse once the active
count reaches the limit and show the limit message. `EffectsRackUiComponent`
checks the same `canAddEffect` budget and message before adding or enabling.
`trackLimit` reads the profile's `maxTracks` and guards `canAddTrack`, `addTrack`
and `duplicateTrack`; every shipped tier is unlimited, so the track guard only
bites when a finite profile limit is supplied. The native code and these paths
were verified in source; a low-tier Android device run was not available in
this VM.

### 9e. Auxiliary audio-graph policy (`AuxAudioContextService`)

`src/app/services/aux-audio-context.service.ts` — the single place the
non-engine graphs are created, so "what buffer does this ask for, and when is it
torn down" is one decision instead of six copies:

- `analysisContext()` — one shared, playback-hinted context for work that only
decodes or measures. `VocalAiService.describeVocalTake()` used to build and
discard a whole interactive output stream per uploaded take; it now decodes on
the shared one, which is never connected to the destination and so never
competes for playback.
- `createAuxContext(hint)` — an owned, one-shot context, defaulting to
  `'playback'` because a stale interactive stream is the costly mistake. The
call voice-activity analyser and the stem-separation worklet both ask for it;
both used to leave their context open for the life of the app.
- `attachSilentSink()` — a zero-gain path to the destination. Web Audio only
pulls a node that reaches the destination, so the call analyser (and a
`numberOfInputs: 0` worklet) reported silence until it was wired through this;
the recording engine already relied on the same trick.
- `acquireContext(hint)` / `releaseContext(lease)` — borrow the open engine
  graph when it exists, otherwise create and later close an owned fallback with
  the requested hint. Every auxiliary graph now follows this path: co-write
  preview, haptic click, call voice activity, stem-separation worklet, live
  tuner, guide chime and recorder input monitoring. The one-shot graphs detach
  their own nodes/worklet/sink and never close the engine graph; owned decode
  utilities and Android screen capture keep their separate contexts.
- `PeerNetworkingService.endCall()` now closes the analyser context (it stayed
open and running for the life of the app after the first call) and the
separation worklet closes its context on every exit path (success, message
error, module-load failure).
- 6 unit tests (`aux-audio-context.service.spec.ts`) pin the default hint, the
  explicit-interactive pass-through, the shared analysis instance, the zero-gain
  sink, the degrade-to-`null` path when the graph cannot be wired, and full
  release on destroy.

### 9f. Live plugin inserts hosted on the audio thread (`plugin-chain-processor`)

`src/assets/worklets/plugin-chain-processor.worklet.js` hosts the plugin
framework's DSP for both insert points, and the engine hosts the node:

- **Kernels, not closures.** An AudioWorklet cannot receive JS closures, so the
  chain crosses the thread as data — `{ type: 'chain', slots: [{ id, kernel,
  params }] }` — and the worklet resolves `kernel` by name (`compressor`,
  `limiter`, `eq`, `saturate`, `process`, the monolithic mastering chain).
  `LivePluginSlot` / `LivePluginChainProvider`
  (`audio-engine.service.ts`) are the hand-off types;
  `PluginStoreService.liveInsertSlot(id)` builds a slot from a manifest, so the
  effects rack and the track chain resolve params through one code path.
- **The worklet owns the state.** `wasm-dsp-kernels.ts` declares its compressor
  envelope, biquad memory and limiter gain *inside* the function body, because
  the offline path treats one call as the whole signal. A real-time host cannot:
  a per-quantum reset re-attacks the compressor every 2.7 ms. Each slot is
  therefore built once by a factory that owns its state for the life of the
  chain, and `plugin-chain-processor.spec.ts` pins the first render quantum to
  the offline kernel sample for sample (max diff < 1e-9, every kernel) — the two
  copies of the DSP can no longer drift apart silently. The same spec pins the
  streaming state (gain reduction carries into the next quantum and releases),
  the biquad memory, the mono track path and the pass-through cases.
- **The chain is polled, not pulled from an audio callback.** The providers used
  to be called per render quantum, which was cheap but meant the only way a
  param could reach the DSP was to re-resolve it on the main thread every block.
  Now the engine polls the provider every 200 ms (`PLUGIN_CHAIN_POLL_MS`) and
  posts only a changed signature; the poller stops the moment the insert is
  removed, and `releaseTrackPluginInsert(trackId)` is called by
  `MusicManagerService.removeTrack` so a deleted track does not leave a timer
  behind (undo re-installs it).
- **No main-thread fallback.** When the host has no AudioWorklet the insert is
  not spliced at all, `masterPluginIds` does not change, and the engine logs a
  warning — the same "degrade loudly, never run main-thread DSP" rule §1 states,
  rather than a silent second implementation.
- **Two live-path bugs fell out of the move.** The insert passed an *empty*
  `Float32Array` as kernel params, so the live chain ignored every knob and ran
  on kernel defaults — the params now come from the plugin store. And the
  per-track `onaudioprocess` returned early when its kernel provider resolved
  nothing, *without* writing its output buffer, i.e. enabling a plugin on a track
  silenced that track; an unresolved slot is now the worklet's identity kernel.
  Community plugins were also invisible to the live and offline paths
  (`valuesFor`/`kernelParamsFor`/`loadModule` searched the built-in catalog only);
  they now resolve through `manifestFor`, so an imported plugin's declared kernel
  name and params are honoured.
- 17 new/rewritten engine-spec cases (master splice, chain order and params,
  dry-host behaviour in both directions, no double install, poller re-post and
  stop, identity fallback, track release) plus 4 store cases
  (`plugin-store.service.spec.ts`) and 4 caller cases
  (`music-manager.service.spec.ts`, `effects-rack-ui.component.spec.ts`).

### 9g. Bounded compressed playback/export end check (2027-01-02)

- **Early stop fix:** `BoundedTakePlayer.armEndTimer()` now re-checks the audio
  clock and re-arms instead of finishing on one wall-clock timer. A timer that
  fired before the final scheduled chunk ended stopped active sources early
  (observed about 0.11 s early on FLAC).
- **Coverage:** `tests/e2e/bounded-compressed-ends.spec.ts` checks MP3, Vorbis,
  Opus, FLAC and M4A/AAC bounded playback and WAV export against one full
  decode. All five Chromium cases pass with exact frame counts, zero start
  drift, no early stop and matching tails; `bounded-take-player.spec.ts` covers
  the early-timer case.
