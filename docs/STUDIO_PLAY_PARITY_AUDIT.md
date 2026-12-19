# Studio parity audit — every component vs. professional Play Store DAWs

*Audit date: 2026-10-23 · Method: read the shipped code and templates, then compare
against the current Android feature set of the apps a Play Store user will judge us
against. Every finding cites the file that produces the behaviour, so it can be
re-verified after a fix. This document is a gap map and a priced backlog, not a plan
of record — `docs/STUDIO_PARITY_RISK_AUDIT.md` remains the latency/CPU/memory
risk register and `docs/STUDIO_QUALITY_SWEEP.md` the UI sweep.*

## Baseline apps (verified October 2026)

| App | Android version evidence | Why it is the baseline |
|---|---|---|
| FL Studio Mobile | 5.0.2, 21 Oct 2026 ([release history](https://forum.image-line.com/viewtopic.php?t=260871)) | The default "real DAW on a phone": 8 instruments, 1 000+ sounds, 30+ effects, `.flp` export |
| Cubasis 3 | docs 3.8.x ([Steinberg](https://www.steinberg.help/r/cubasis/3.8/en/cubasis/topics/version_history_x.html)) | The pro multitrack reference: unlimited tracks, 8 inserts, DAWproject, Ableton Link |
| Audio Evolution Mobile | Play listing 8 Oct 2026 ([Play](https://play.google.com/store/apps/details?id=com.extreamsd.aemobile)) | The audio-engineering reference: USB audio, routing, punch-in, stems |
| n-Track Studio | Play listing 21 Sep 2026 ([Play](https://play.google.com/store/apps/details?id=com.ntrack.studio.demo)) | The best-value multitrack: background audio, group/aux channels, USB audio |
| BandLab | Play listing 23 Oct 2026 ([Play](https://play.google.com/store/apps/details?id=com.bandlab.bandlab)) | The social/cloud reference: free unlimited projects, community, distribution |
| Koala Sampler | Play listing 17 Oct 2026 ([Play](https://play.google.com/store/apps/details?id=com.elf.koalasampler)) | The sampling/chop reference: auto-chop, time-stretch, Ableton Link |
| Voloco | Play listing 13 Oct 2026 ([Play](https://play.google.com/store/apps/details?id=com.jazarimusic.voloco)) | The vocal reference: real-time tuning, 50+ vocal FX, fast export |
| Music Maker JAM | Play listing 13 Aug 2026 ([Play](https://play.google.com/store/apps/details?id=com.magix.android.mmjam)) | The beginner loop reference: 500 000+ loops, guided arrangement |

Ableton Note is **iOS-only** and is used here only as a workflow reference.

## Scorecard

Verdict scale: **Ahead** (we ship something the baseline apps do not), **At parity**,
**Behind** (a pro user would notice), **Blocking** (would stop a pro user adopting
us, or stop Play review from shipping us).

| # | Component | Verdict | The single most important gap | Effort |
|---|---|---|---|---|
| 1 | Shell / navigation / onboarding | At parity | Four genre starters and the task-based Studio Guide ship; no first-run template tour | S |
| 2 | Transport bar | At parity | Tempo and meter maps, note-repeat, REC long-press punch-in and separate audio/play vs MIDI count-in ship | S |
| 3 | Arrangement view | At parity | Timeline follows the song; crossfades, ripple delete, insert-time range edit, track freeze and clip gain/reverse ship | M |
| 4 | Session view (clip launcher) | At parity | Follow-actions, per-clip quantize/loop/launch modes, per-scene tempo overrides and external MIDI clock launch sync ship | S |
| 5 | Piano roll | At parity | Humanize, Strum, Arp, Note Repeat, Randomise, MIDI-file drop and scale lock ship | S |
| 6 | Channel rack + step sequencer | At parity | Per-lane swing, cycle length, pattern transforms and long-press step velocity ship | S |
| 7 | Drum machine | **Ahead** | Nothing structural; needs pattern library breadth | S |
| 8 | Mixer | Behind | Group buses sum and export; user-defined 1–16 aux buses route live and offline; per-strip Peak/RMS/LUFS meter scaling ships | M |
| 9 | Effects + plugin store | Behind | No third-party plugin hosting; factory and user insert presets, per-slot preset browser, live meters, gain-reduction readouts and 4× true-peak master detection ship | M |
| 10 | Instruments (synth/sampler/browser) | At parity | Patch search spans all instruments; tracks now play up to four multi-timbral layers with transpose and key range | S |
| 11 | Audio recording + vocal suite | **Ahead** | Guided latency wizard, punch-region handles, input trim, clip indicator and headphone feedback guard ship | S |
| 12 | Comping (take lane / vocal comp) | **Ahead** | Arrangement strips expose take lanes on every track; comps flatten to a normal audio clip and the score is an inline banner | S |
| 13 | DJ deck | **Ahead** | Live-set recording/download, external MIDI-clock input, Link-style session phase grid and a persistent BPM/key deck library ship; true Ableton Link protocol remains open | S |
| 14 | Mastering suite | Ahead | Reference A/B with loudness matching, spectral delta, one-tap delivery-target conform, idempotent presets and FLAC export ship | M |
| 15 | Performance mode / pads / performer | At parity | All audited gaps closed: pad MIDI map, note repeat, scale lock and chord latch ship | S |
| 16 | Automation | At parity | Aux returns, master volume and selected compressor/limiter/filter/tone parameters are lane targets; per-band threshold, ratio, attack, release and knee lanes are exposed and editable on each Mastering Suite band card | S |
| 17 | Export / bounce / share | Behind | Stems, 24-bit, 48 kHz, FLAC, selectable lossy bitrates, DAWproject export/import and an export job sheet with progress/cancel/share-when-done ship; no `.flp`/AAF interchange | **L** |
| 18 | Project workspace / cloud | At parity | Authenticated `HttpCloudServer` calls `/api/cloud` routes for push, resumable uploads, projects, snapshots and version history; release needs a deployed origin and storage credentials | S |
| 19 | MIDI hardware + sync | At parity | Web MIDI plus native Android `MidiManager` bridge (`StudioNativePlugin` → `NativeMidiService`) for USB/BLE; true Ableton Link remains open | M |
| 20 | Store/packaging (billing, background, signing) | At parity | Play Billing 7 native client is the default, background playback and microphone foreground services ship, release signing and crash reporting are wired; bundle budget remains | S |

Everything below expands one row at a time: what actually ships, what the baseline
apps do, and the concrete improvement with an effort estimate (S ≤ 1 day, M ≤ 1 week,
L > 1 week of focused work).

---

## 1. Shell, navigation and onboarding

**Ships**
- Ten-plus surfaces behind a persistent shell (`src/app/studio/studio.component.ts`),
  Android system-back unwinding one surface per press (`registerNativeBackButton`, `confirmDirtyExit`).
- Beginner mode (`beginner-wizard/`), a creation sheet with recent-memory
  (`shared/smart-creation-sheet/`), an AI assistant with personas and action chips
  (`shared/ai-assistant/`), a global shortcuts sheet (`toggleShortcuts`).
- Adaptive display and pane budgeting (`src/studio-adaptive-display.css`, `tests/e2e/studio-pane-budget.spec.ts`).

**Baseline**
- FL Mobile 5 added portrait mode and live UI scaling; Cubasis ships a project
  template picker and interactive help; BandLab onboards with a genre pick instead of a manual.

**Gaps**
- ~~There is no "start from a template" path that creates tracks, instruments and a
  loop in one tap.~~ **Closed (verified 2026-12-15)** — `SmartCreationSheet`
  `genreStarters` gives four genre starters (trap, R&B, lo-fi, drill);
  `loadStarter` applies a generated recipe via `applyGeneratedRecipe` and sets the
  starter BPM.
- ~~Help is a keyboard-shortcut overlay, not task help ("how do I comp a vocal?").~~
  **Closed (verified 2026-12-15)** — `studio-guide/` ships task lessons (first
  loop, full song, whole-app) with steps, controls and auto-check completion,
  alongside the shortcuts sheet.
- ~~Beginner mode is a toggle, not a progressive disclosure of advanced controls;
  the same dense panels remain mounted.~~ **Closed (verified 2026-12-19)** — in
  Beginner Mode the Mixer now shows only the core strip controls (fader, pan,
  mute, solo, record arm, basic meter) and keeps Advanced behind a per-visit
  **Advanced** toggle in the console header. Advanced reveals the Sends and
  Routing views, pan law, Solo in Place, global/hold A/B, level matching, phase
  bar, VCA rack, group buses, AUX sends and sidechain chip; Pro Mode still shows
  every control immediately. Evidence: `mixer.component.ts` (`showAdvanced`,
  `displayView`, `toggleAdvanced`), `mixer.component.html`, tests in
  `mixer.component.spec.ts`.

**Improvements**
- ~~**S** — Template launch: 4 genre templates that build tracks + instruments +
  a 4-bar pattern, reusing `SmartCreationSheet.loadStarter` and `MusicManagerService.addTrack`.~~
  **Shipped (verified 2026-12-15)** — four `genreStarters` with generated recipes.
- ~~**S** — Contextual coach marks on first visit per surface, stored in the same local memory key the creation sheet already uses.~~ **Closed (verified 2026-12-16)** — Pro Mode shows a compact first-visit tip on each surface (`app-surface-coach`); dismissing it saves the surface in `smuve_smart_sheet_memory` under `surfaceTips`, and the creation sheet preserves and merges that field.
- ~~**S** — Surface-level "what changed" badge after updates (FL/Cubasis both do this
  and it measurably reduces one-star "it broke" reviews).~~ **Closed (verified
  2026-12-16)** — the status strip shows a **What's new** badge until the current
  release note (`studio-release-notes.ts`) is opened; the bottom sheet lists the
  recent changes and the seen release id is kept in local storage.

## 2. Transport bar

**Ships** (`transport-bar/transport-bar.component.ts`)
- Play/stop/record, tap tempo, tempo nudge, loop toggle, loop markers, count-in,
  punch-in (Controls button and REC long-press with an armed badge),
  metronome + volume, master volume, undo/redo, ideas sheet, WAV/MIDI export +
  share, output-device picker.
- Play modes (song/pattern) and song-end acknowledgement in the arrangement.

**Baseline**
- Cubasis: tempo **and time-signature tracks**, multiple tempo changes, metronome
  with per-beat accents, Ableton Link and MIDI clock output.
- FL Mobile: tempo changes per project, count-in, metronome, MMC transport.
- Audio Evolution: gradual tempo changes and time-signature changes.

**Gaps**
1. ~~**Fixed 4/4 and one global tempo.**~~ **Closed** — tempo and meter maps ship
   in the arrangement and the transport. Both have full edit panels in the
   transport: add at the playhead bar, edit, remove, clear, with undo.
2. ~~**No note-repeat / arpeggiator in the transport.**~~ **Closed** — note-repeat
   ships in the transport and the performer.
3. ~~**No Ableton Link or Link-style phase grid.**~~ **Partly closed (verified
   2026-12-16)** — the transport follows an external MIDI clock with a status
   readout (`MidiClockSyncService`), the DJ booth has a listen mode with a beat
   phase meter, and MIDI clock out ships from the transport (`DjMidiService`)
   with a visible IN/OUT sync pill and transport start/stop messages. A
   Link-style network phase grid now ships over the studio collaboration socket
   (`LinkPhaseService`); the Session View and DJ booth now consume it for launch
   sync and beat phase (verified 2026-12-19). True Ableton Link protocol
   interoperability remains open.
4. ~~**Count-in is global, not per-record-mode** (audio vs MIDI).~~ **Closed
   2026-12-15** — count-in has separate audio/play and MIDI recording rows. REC
   uses the count-in for the armed or selected destination track type. Both bar
   choices and the count-in level persist in the transport prefs. Punch-in still
   shows on the record button and a long press arms/disarms it.

**Improvements**
- ~~**M** — Tempo map: `TempoEvent[]` on the project, consulted by
  `AudioEngineService.secondsPerStep` call sites and by `ExportService.renderProjectOffline`
  (which currently assumes a single `tempo`), plus a tempo lane in the arrangement.~~
  **Shipped** — the transport has the full tempo map panel.
- ~~**S** — Time-signature events with a 6/8 and 7/8 grid in the piano roll/arrangement.~~
  **Shipped 2026-12-15** — the transport meter map panel edits the whole map.
- ~~**S** — Note-repeat control on the transport that arms the existing
  `performer` arpeggiator-lite path for the focused track.~~ **Shipped.**
- ~~**S** — Link/clock status pill fed by the DJ MIDI service, so sync state is visible
  instead of a hidden setting.~~ **Shipped (verified 2026-12-16)** — the main
  transport row shows an IN/OUT sync pill, and the Controls panel has a CLOCK OUT
  toggle that follows the studio tempo and sends start/stop.

## 3. Arrangement view

**Ships** (`arrangement-view/`)
- WebGL timeline with lanes, clip draw/move/trim/slip/split/duplicate/glue,
  grid snap, quantise selection, consolidate, bounce-track-to-audio, markers,
  track groups and folders, automation lane entry, take-lane toggle, stem splitter,
  pinch zoom, two-finger pan, `requestViewChange` for empty-state CTAs.
- Clip fades (`fadeIn`/`fadeOut` in bars), per-clip offset and streamer admission
  fields for long imports.

**Baseline**
- Cubasis: unlimited length, crossfades, range/ripple editing, tempo track lane.
- FL Mobile: playlist with audio/automation clips, per-clip stretch, unlimited length.
- Audio Evolution: unlimited tracks/groups, non-destructive clip editing, crossfades.

**Gaps**
1. ~~**64-bar ceiling is hard-coded.**~~ **Closed 2026-10-23; floor removed
   2026-12-19.** `totalBars` is computed from `songStructureEnd`, the live song
   boundary (`effectiveBars`), last clip/note + 8 bars and manual extension; the
   `MIN_TIMELINE_BARS` floor is now 4 bars and `MusicManagerService.activeLoopBars`
   defaults to 0, so an empty or short project no longer reserves 64 bars.
   `MusicManagerService.songStructureEnd` feeds both the timeline and the engine song
   length, and `arrangementEndBar` keeps a clip at bar 90 reachable by the loop
   markers. Evidence: `arrangement-view.component.ts` (`totalBars`,
   `songStructureEnd`, `songEndBar`, `extendTimeline`), `music-manager.service.ts`
   (`songStructureEnd`, `activeLoopBars`, `arrangementEndBar`), tests in both specs.
2. ~~**No crossfade between adjacent audio clips.**~~ **Closed 2026-11-03.** Two
   overlapping audio clips selected together now get a persisted `fadeCurve:
   "equalPower"` envelope across their shared overlap (`crossfadeSelected()`); live
   `triggerSampler`, export and offline bounce use the same 24-step equal-power
   scheduler, removing the ~3 dB centre dip from the old linear pair. The X-Fade
   tool draws a shorter equal-power crossfade inside the overlap.
3. ~~**No range insert-time editing.**~~ **Closed 2026-12-15.** The selected
   clips mark a time range; the INS toolbar action and phone Clip actions sheet
   insert that span of blank time at its start across every track. Later clips
   shift right and clips crossing the insertion point split in place, as one
   undoable edit.
4. ~~**No track freeze / bounce-in-place for MIDI.**~~ **Closed 2026-12-15.**
   `MusicManagerService.freezeTrack` renders a MIDI track through the bounce path
   and swaps in a `frozenBackup` state; the Channel Rack freeze button thaws it
   back. Live voices are bypassed because the frozen clip replaces the notes and
   pattern, not the audio.
5. ~~**No clip gain envelope or reverse.** Reverse appears only in sampler/audio
   tooling, not as a clip operation.~~ **Closed 2026-12-15.** Selected audio clips
   now have a clip-gain cycle (0, −3, −6, −12, +3, +6, +12 dB) and a reverse
   toggle in the Arrangement toolbar and the phone Clip actions sheet. Both write
   the existing `clipGain` / `reversed` clip fields that `triggerSampler` and
   `ExportService` already apply; streamed clips stay forward with a hint.

**Improvements**
- ~~**M** — Dynamic song length: drop the 64 constant, derive bars from
  `songStructureEnd`, virtualise the WebGL draw range by viewport.~~ **Closed
  2026-12-19** — `MIN_TIMELINE_BARS` is 4, `activeLoopBars` defaults to 0 and
  `totalBars` follows `songStructureEnd` + `arrangementEndBar` + tail; the
  renderer culls grid, backgrounds, clips and playhead to the visible window and
  Arrangement repaints on scroll. ~~The "end of song" marker~~ **Closed 2026-12-19** — the
  Arrangement timeline now draws an amber dashed boundary and `END · BAR n` flag
  at `songEndBar * barWidth` inside the scrolling grid, so the artist can see
  where the song ends without a separate readout.
- ~~**M** — Crossfade tool: when two audio clips touch, draw the overlap and apply an
  equal-power fade on both edges.~~ **Shipped 2026-11-03** — selected clips use a
  full-overlap action, and the X-Fade tool lets the artist drag a shorter
  equal-power crossfade inside the overlap. **Touching-clip drag added
  2026-12-16** — dragging the X-Fade tool left from a touching pair pulls the
  later clip into the earlier one and writes the equal-power fade in one gesture.
- ~~**S** — Range selection + ripple delete / insert-time on the selected range.~~
  **Shipped 2026-12-15** — ripple delete and insert-time both use the selected
  clip span.
- **M** — Track freeze: render a MIDI track through `OfflineBounceService`, store the
  buffer in `stemAudioCache`, mark the track `frozen`, and bypass live voices.
- ~~**S** — Clip reverse + clip gain (a `clipGain` field applied in `triggerSampler`).~~
  **Shipped 2026-12-15** with toolbar and Clip actions sheet controls.

## 4. Session view (clip launcher)

**Ships** (`session-view/`, `performance-grid/`)
- Scene/clip grid, launch quantise, scene rename/duplicate, follow-actions,
  per-clip automation points and curves, long-press move/reorder, level meters.
- Per-clip launch quantization, launch mode (repeat, trigger or toggle) and
  loop length (1, 2, 4 or 8 bars, or full pattern) live on the pattern slot, so
  the engine repeats a short pattern inside a longer scene or clip, stops a
  toggled channel, plays one cycle for a trigger and project save/undo carry the
  settings.
- Per-scene tempo overrides are keyed by scene identity and saved with the set.
  Launching a scene applies its tempo, and stopping the session or launching a
  scene without an override returns to song tempo.
- `PerformanceGridComponent` adds a second, pad-style launcher.

**Baseline**
- Ableton Note: 8×8 grid, scene follow actions, Link.
- BandLab/Loop apps: loop-grid launching with quantised starts.
- FL Mobile: performance mode with clip triggering.

**Gaps**
- ~~No external sync: launching with a hardware sequencer or another app is impossible
  (see §19).~~ **Closed 2026-12-15** — scene and clip launches now wait for the
  next 1/2/4-bar boundary of a locked external MIDI clock through
  `MidiClockSyncService.waitForBar`; the header shows EXT CLOCK while locked,
  hardware START resets the bar phase, and clock stop or source loss cancels a
  queued launch with a message. When the shared Link-style phase grid is
  synced, scene and clip launches wait for its next whole-bar boundary too
  (`LinkPhaseService.waitForBar`, verified 2026-12-19) and the header shows
  LINK GRID. True Ableton Link protocol remains open (§19).
- ~~Scenes cannot be exported as a performance arrangement ("capture as
  arrangement").~~ **Closed (verified 2026-12-15)** — the scene actions sheet
  includes Capture to Song, which appends the scene's channels to the arrangement
  at the song end with its follow length.

**Improvements**
- ~~**S** — Per-clip launch mode (trigger/toggle/repeat); per-clip quantize and loop
  length ship on the pattern slot.~~ **Closed (verified 2026-12-16)** — the cell
  sheet sets Repeat, Trigger (one pattern cycle then stop) or Toggle (second tap
  stops that channel); the mode lives on the pattern slot with undo, duplicate
  and project save/load.
- ~~**S** — "Capture to arrangement": replay the launch history into clips on the
  timeline, which turns a jam into an editable song.~~ **Shipped** — the scene
  actions sheet has Capture to Song.
- ~~**S** — Per-scene tempo override for transitions.~~ **Closed (verified
  2026-12-16)** — the scene sheet sets, nudges and clears a per-scene tempo
  (20–300 BPM), the scene header shows the badge, and the override is saved in
  `bundle.session.sceneTempoOverrides`. Launch, follow-advance and stop apply or
  restore the tempo.

## 5. Piano roll

**Ships** (`piano-roll/`, 2 177 lines)
- WebGL note grid, draw/resize/velocity, ghost notes from other tracks, quantise
  presets (`QuantizationService`), key/scale detection (Krumhansl–Kessler),
  articulations (legato/staccato/pizzicato/accent/portamento), slide notes,
  per-note probability, CC lanes with MIDI learn and recording, pitch-bend lane,
  bezier automation hand-off, note preview audition.

**Baseline**
- Cubasis: draw/move, velocity, quantise, transpose, CC/parameter editing.
- FL Mobile: pitch, length, velocity + note effects; stamp/chop tools.
- Koala Samurai: piano-roll editor for chopped samples.

**Gaps**
1. ~~**No randomise note generator.**~~ **Closed 2026-12-15.** The Random button
   generates a scale-locked pattern in the current bar at the active Snap grid.
   Notes outside that bar stay untouched, and the whole pattern is one undoable
   edit. Humanize, Strum, Arpeggiate and Note Repeat stay selection-scoped;
   Humanize falls back to the whole track when nothing is selected.
2. ~~**No scale-lock on drawing.**~~ **Closed (verified 2026-12-15).**
   `scaleLockEnabled` + `constrainMidiToScale` snap drawing and resizing to the
   selected key and scale, and the key/scale bar ships a Lock toggle.
3. ~~**No MIDI file drop into the roll.**~~ **Closed 3 Nov 2026.** Dropping a
   `.mid`/`.midi` file on the selected track's roll merges its notes at the
   playhead as one undoable edit, keeps existing notes, selects the import, and
   grows the grid to cover it.
4. ~~**Some note-group operations remain missing.**~~ **Closed 3 Nov 2026.**
   Legato-join, clip-to-scale, octave transposition, pitch inversion, time
   mirroring and one-gesture duplicate-to-next-bar all ship.
5. ~~**Velocity shaping was linear only.**~~ **Closed 3 Nov 2026.** The
   selection inspector ramps velocities up or down in one undoable step, ordered
   by note start and pitch, with Linear, Ease In, Ease Out and S-Curve shapes.

**Improvements**
- **M** — Arpeggiator + note-repeat as *clip processors* (pattern → notes on commit),
  reusing `MusicManagerService.arpeggiateTrack` but scoped to a selection.
  **Shipped 2026-12-15** — Arp, Strum and Humanize are selection-scoped, and
  the Repeat processor repeats the selected notes across their own span as one
  undoable command at 1/4, 1/8, 1/8T or 1/16, with a rate cycle beside the chip.
- **S** — Scale lock toggle that snaps new/resized notes to the detected or chosen scale.
- ~~**S** — Randomise note generator.~~ **Shipped 2026-12-15** — the Random button
  writes a scale-locked pattern in the current bar at the active Snap grid,
  keeps notes outside the bar, and records one undo step.
- ~~**S** — Selection ops: legato, scale-clip, transpose, invert, mirror and
  duplicate-to-next-bar.~~ **Shipped 3 Nov 2026**, alongside the velocity ramp.
- ~~**S** — Curve-shaped velocity ramps on the existing selection ramp.~~
  **Shipped 3 Nov 2026** — linear, ease-in, ease-out and S-curve.
- ~~**S** — Drag-and-drop `.mid` onto the roll at the playhead.~~ **Shipped
  3 Nov 2026** — merged into the selected track in one undo step.

## 6. Channel rack and step sequencer

**Ships** (`channel-rack/`)
- Per-track channel strip with instrument picker, mute/solo, volume/pan, clone,
  reorder, drag-and-drop, a 16-step-per-bar sequencer grid with paint-drag,
  bar windowing and per-step pitch entry.
- Per-lane swing slider and lane-length buttons in the selected channel's
  pattern menu. Swing delays odd 16th steps on that lane, and the cycle length
  applies to live playback, scene playback and offline render.
- Long-press a lit step to edit its velocity. The sheet has a slider and four
  presets; it updates every hit on that step as one undoable edit.

**Baseline**
- FL Mobile's channel rack is the direct ancestor of this design and remains the
  benchmark for fast pattern work.

**Gaps**
- ~~No per-lane step count UI.~~ **Closed 2026-12-15** — the pattern menu sets a
  channel cycle length (5, 7, 9, 11, 13, 16, 32 or 64 steps) for any lane.
- ~~No swing/shuffle per lane.~~ **Closed 2026-12-15** — every channel stores its
  own swing amount, and the pattern menu edits it for the selected lane.
- ~~No pattern *length* control per lane beyond the bar window.~~ **Closed
  2026-12-15** — same lane-length control; notes beyond the cycle stay saved.
- ~~No "flip/rotate/shift" pattern transforms.~~ **Closed 2026-12-15** — shift
  left/right, invert pitches, double and halve act on the visible bar from the
  pattern menu, with undo.
- ~~No per-step velocity editing.~~ **Closed 2026-12-15** — hold a lit step to
  open its velocity sheet; quick taps still toggle and drag still paints.

**Improvements**
- ~~**S** — Swing per lane.~~ **Shipped 2026-12-15** — slider in the channel pattern
  menu, stored on the track and applied to all channel types.
- ~~**S** — Lane length per lane.~~ **Shipped 2026-12-15** — step-count buttons
  mirror `DrumMachineComponent.setPolymeter` and apply to all channel types.
- ~~**S** — Pattern transforms (shift left/right, invert, double/halve) with undo.~~
  **Shipped 2026-12-15.**
- ~~**S** — Step velocity via long-press.~~ **Shipped 2026-12-15** — velocity
  sheet with a slider and Soft/Medium/Loud/Full presets, applied to note
  playback as one undoable edit.

## 7. Drum machine

**Ships** (`drum-machine/`, 1 457 lines)
- 16 pads, per-step probability, ratchet, polymeter, swing, groove presets,
  pattern copy/paste, genre generation, evolve-rhythm, pad cross-linking,
  tap tempo, per-step sheet, WebGL-free canvas pads.

**Baseline**
- FL Mobile: step sequencer + drum pads; Cubasis: drum pads + note repeat;
  Koala: 64-pad sampling and sequencing.

**Verdict: ahead on per-step musicality** (probability + ratchet + polymeter + evolve
is more than FL Mobile's step editor). The gap is content, not engine.

**Gaps**
- ~~No drag-a-sample-onto-a-pad flow (sampler has drop zones; drum pads do not).~~
  **Closed 2026-12-15** — every pad accepts a dragged audio file: `onPadDragOver`
  highlights the target, `onPadDrop` selects that pad and decodes the file through
  the shared `importSampleForPad` path (32 MB / 30 s limits, sample metadata,
  project descriptor and undo-free pad update). The one-shot panel shows the drop
  hint.
- ~~No per-pad polyphony voice cap; choke groups cover the common cut-off behavior, while the device voice budget is global.~~ **Closed (verified 2026-12-16)** — the pad inspector has OFF / 1 / 2 / 4 / 8 voice caps. The cap is stored on the pad and its steps, and the engine steals that pad's oldest hit before the global device budget. Sampler and synth pads both obey it.

**Improvements**
- ~~**S** — Kit browser with preview + "load into project".~~ **Shipped
  (verified 2026-12-15)** — the `.dm-kit-bar` kit chips load factory kits into the
  project.
- ~~**S** — Drop-to-pad sample assignment, reusing `SamplerComponent.onDrop`.~~
  **Shipped 2026-12-15** — pads accept dropped audio files through the shared
  `importSampleForPad` decoder, with a highlighted drop target.
- ~~**S** — Choke per pad.~~ **Shipped 2026-12-15** — the pad inspector has
  OFF / G1–G4 controls. The choice writes `params.chokeGroup`, updates existing
  steps, and drives the engine's click-free choke groups.
- ~~**S** — Per-pad choke groups UI.~~ **Closed 2026-12-15** — same inspector
  control; pads in one group cut each other off.

## 8. Mixer

**Ships** (`mixer/`, `vca-bus.service.ts`, `mixer-strip.ts`)
- Horizon-style strips: fader, pan, mute/solo, peak hold, master fader, AUX A/B
  send view with dB readouts, VCA bus rack (create/delete, assignments, multiplier),
  group bus routing and summing, mobile inspector, drag/keyboard/typed fader
  input, haptics.
- Per-strip mono-compatibility correlation from a post-fader L/R tap; silence is
  unavailable and one-sided mono sources read safe.

**Baseline**
- Cubasis: channel strips with 8 inserts, 8 global send buses, 8 master inserts,
  record-arm per channel, automation on every control.
- n-Track/Audio Evolution: group channels, aux channels, routing matrix.
- FL Mobile: mixer with per-track FX rack and sends.

**Gaps**
1. ~~**Bus routing is an unfinished path, not a feature.**~~ **Closed (verified
   2026-12-15).** The Mixer has a Group Buses panel, track-to-bus routing and
   bus strips; `AudioEngineService` sums members into the bus, and
   `ExportService` handles `track.busId`.
2. ~~**Sends are fixed A/B.** Cubasis exposes eight global send buses with their own
   FX; we have two hard-wired destinations.~~ **Closed (verified 2026-12-16)** —
   every track now has eight aux sends: A reverb, B tempo-synced echo, C chorus,
   D room reverb, E plate reverb, F ping-pong delay, G flanger and H spring
   reverb. The mixer strips, Sends view, automation targets, live engine and
   offline bounce all carry A–H. ~~Per-bus effect-type selection remains a later
   extension~~ **Closed 2026-12-19** — each bus (A–H) now chooses any of eight
   effect processors (reverb, echo, chorus, room, plate, ping-pong, flanger,
   spring) from the Mixer Sends view; the live engine gates each return into the
   chosen effect, the choice persists in localStorage, and the offline bounce
   follows the same routing. **Re-closed 2026-12-19** — bus count is now
   user-defined from 1 to 16 (A–P) in the Mixer Sends view and persisted in
   localStorage; the live engine gates returns, per-track sends, `updateSend`
   (`auxSends` for I–P) and the offline bounce all follow the selected count.
3. ~~**No insert count per channel in the mixer UI.**~~ **Shipped 3 Nov 2026** —
   every strip shows its macro + live insert count, per-strip, global and
   momentary A/B bypass with measured per-strip and global level matching
   (strip calibration uses an isolated per-strip reverb/echo return), and a
   slot popover with per-slot bypass and direct jumps into that track's rack.
4. ~~**No pan law or mono-compatibility control.**~~ **Pan law shipped 3 Nov
   2026** with 0 / −3 / −4.5 dB options; per-track mono-compatibility metering
   now flags wide and out-of-phase channels, and global mono monitoring ships.
5. ~~**No numeric fader entry beyond the drag readout.**~~ **Closed 2026-12-15** —
   tap a track or master readout to type an exact percent; Enter applies, Escape
   cancels, and values clamp to the fader range.
6. ~~**No meter scaling options** (peak/RMS/LUFS per strip); strips show peak meters
   only.~~ **Closed 2026-12-15.** Every strip has a meter-mode button that cycles
   Peak → RMS → LUFS. Peak reads the post-fader analyser, RMS uses the engine's
   per-strip momentary level (including sends), and LUFS uses a per-strip
   BS.1770 K-weighted momentary meter on a dead-end track tap. The mobile
   inspector label shows the selected scale.

**Improvements**
- ~~**M** — Finish bus channels end to end: assign tracks from the strip (`setTrackBus`),
  sum them in `AudioEngineService.getTrackOutput`, show a bus strip with its own
  inserts in the mixer, and mix buses in `ExportService.renderProjectOffline`.~~
  **Shipped** — the Mixer routes tracks to group buses and the engine/export sum
  them.
- ~~**M** — Expand sends to N aux buses with a send matrix.~~ **Closed
  (verified 2026-12-19)** — A–P (1–16) aux buses run live and offline; the
  Mixer Sends view chooses the bus count, engine and export route every active
  bus, and I–P sends persist in `TrackModel.auxSends`. Per-bus effect-type
  selection and eight effect processors are shared across all active buses.
- ~~**M** — Meter scaling selector (peak/RMS/LUFS) per strip.~~ **Shipped
  2026-12-15** with a per-strip mode button and shared BS.1770 loudness math.
- ~~**S** — Insert slots on the strip that open `EffectsRackUiComponent` in a sheet.~~
  **Shipped 3 Nov 2026** as a per-strip count, slot list and direct rack jump.
- ~~**S** — Pan law selector (0 / −3 / −4.5 dB) applied in the track panner.~~
  **Shipped 3 Nov 2026.**

## 9. Effects and plugin store

**Ships** (`effects/`, `effects-rack-ui/`, `plugin-store/`, `assets/worklets/`)
- Built-in dynamics/EQ/reverb/delay/chorus/saturation/sidechain, a
  `DynamicEffectsRack` with worklet-hosted inserts, master worklet (EQ, compressor,
  saturation, lookahead limiter), per-slot enable/remove, param specs, A/B mix,
  community plugin import/export with parameter mapping.

**Baseline**
- FL Mobile: 30+ built-in effects, no third-party plugins.
- Cubasis Android: built-in effects, **no third-party plug-in support**.
- Audio Evolution: optional ToneBoosters packs + Vocal Tune Studio as IAP.

**Gaps**
- No third-party plugin format (none of the Android DAWs have one either — parity).
- ~~No insert preset browser ("Vocal air", "808 glue") — FL and Cubasis both ship
  effect presets; we ship parameter specs only.~~ **Closed 2026-12-15** — the rack
  offers factory sounds for every macro effect type plus saved user presets, and
  the Add Effect menu can add a slot with a factory sound selected.
- ~~No per-insert gain-reduction/reduction meter in the rack UI.~~ **Shipped 2026-12-15** — compressor and mastering-chain inserts show a live GR meter and dB readout.
- ~~Master worklet has no true-peak oversampling readout, so the limiter ceiling is
  a target, not a measured guarantee (see §14).~~ **Closed (verified 2026-12-16)**
  — `master-processor.worklet.js` runs a 4× oversampled true-peak detector on the
  emitted master signal and reports it every 8 blocks; `AudioEngineService`
  (`masterWorkletTruePeak`, `masterWorkletTruePeakOver`) surfaces it in the
  Mastering Suite with an over-ceiling flag.

**Improvements**
- ~~**S** — Factory insert presets per effect type, exposed in the rack's add menu.~~ **Shipped 2026-12-15** — factory banks for Reverb, Delay, Compressor, EQ, Saturation, Chorus, Filter and Limiter; readable from the preset browser and Add Effect menu.
- ~~**S** — GR meter on compressor/limiter slots (the analyser tap already exists).~~ **Shipped 2026-12-15** for compressor and mastering-chain inserts.
- ~~**M** — Optional 4× oversampled true-peak detector in the master worklet, surfaced
  as "TP" in the mastering suite.~~ **Shipped (verified 2026-12-16)** — worklet
  true-peak report feeds `outputTruePeak` peak-hold and the Mastering Suite has a
  dedicated 4× Master Worklet TP row.

## 10. Instruments, sampler, sound browser

**Ships**
- `synthesizer/` (subtractive, wavetable, FM, granular, physical-modelling classes,
  patch load, LFOs, ADSR visualisation, beginner toggle).
- `sampler/` (zones, round-robin, ADSR, loop with crossfade, pitch-shift, tempo-match,
  drag/drop import, MIDI note mapping).
- `sound-browser/` (presets, tags, favourites, similar, AI search, drag to track),
  `sample-library/` (tags, audition, drag), `chord-editor/`, `score-view/`.

**Baseline**
- FL Mobile: 8 instruments, 1 000+ sounds, 30+ effects, direct drag-and-drop from
  other apps, streamed sound previews.
- Cubasis: HALion Sonic SE-style instrument set, MediaBay file browser.
- BandLab: 436+ instruments and a 250k sample library (membership-gated).

**Gaps**
1. **Library size and curation.** We ship a preset set, not a 1 000-sound library with
   genre packs; FL and BandLab win the "open it and something sounds good" test.
2. ~~**No multi-timbral instrument** (one instance per track only).~~ **Closed
   (verified 2026-12-16)** — a track plays its main instrument plus up to four
   `instrumentLayers` in live playback and offline export, each with transpose,
   gain, key range, mute and its own synth patch or sample map. The Sound Matrix
   has a layer button on cards and a Layers strip for the selected track.
3. ~~**No streamed audition** for large samples in the browser (Koala/FL both preview
   without downloading); `SoundBrowser.previewPreset` synthesises, so this is only a
   gap for audio libraries.~~ **Closed (verified 2026-12-16)** — stored pack and
   folder samples preview through an `HTMLAudioElement` and object URL, so a
   large file starts without decoding the whole buffer. The decoded path stays
   as a fallback.
4. ~~**No patch-level search across instruments** (search filters presets of one instrument).~~
   **Closed (verified 2026-12-15)** — `SoundBrowser.allPresets` is computed from
   `instruments.getPresets()` and `presets` filters that full set by name, id, tags,
   category and pack.
5. ~~**No user sample folders** with rescan/relink (import is per-file).~~
   **Closed (verified 2026-12-16)** — the Sample Library has **Watch folder**.
   It imports WAV/MP3/OGG files as a folder pack, keeps each source path, and
   shows **Rescan** for that pack. If stored audio is missing, the pack shows
   **Relink** and the same folder picker restores it.

**Improvements**
- ~~**S** — Multi-timbral instrument layers on one track.~~ **Shipped (verified
  2026-12-16)** — `addInstrumentLayer` / `updateInstrumentLayer` /
  `removeInstrumentLayer` (undoable, max 4), live and offline scheduling, sample
  preloading for layered presets, and the Sound Matrix Layers strip.
- ~~**M** — Ship 3 genre packs (trap/afrobeats/lo-fi) as JSON + audio, with a
  "load pack" action; this is content work, not engine work.~~ **Shipped
  (verified 2026-12-16)** — Trap Essentials, Lo-Fi Chill Study and the new
  Afrobeats Essentials pack are in the curated catalog; the Sound Matrix has an
  Afrobeats genre chip.
- ~~**S** — Global patch search across all instruments and sample tags.~~
  **Shipped (verified 2026-12-15)** — `allPresets` spans every instrument preset.
- ~~**S** — Sample folder watch with relink on project load (reuse `SampleStreamer` source URL).~~
  **Shipped (verified 2026-12-16)** — Watch folder, Rescan and Relink in the
  Sample Library; source paths are saved with the pack.

## 11. Audio recording, microphone interface and vocal suite

**Ships** (`audio-recorder-view/`, `vocal-suite/`, `microphone-interface/`,
`recording-capture-buffer.ts`, `smart-recording.service.ts`)
- Input device picker, monitoring toggle with monitor nodes, noise gate with
  threshold, level meter, take list with rename/mute/delete/select, promote-to-take,
  spill-safe capture buffer, background-safe take finalize, WAV write via
  `wav-stream-encoder.util.ts`, export to arrangement, retry/keep-latest paths.
- Vocal suite: tuning (`PitchCorrectionService`, worklet), de-esser, exciter,
  presence/air, spectrograph, take envelope, normalize/trim-silence, download.
- Latency service with per-device calibration (`audio-engine-latency.service.ts`).

**Baseline**
- Voloco: 50+ voice effects, 12 packs, real-time correction, harmonies, vocoder,
  noise removal, auto-mix/master.
- Cubasis: input monitoring, offset compensation, multi-track arm.
- Audio Evolution: punch-in/out, Vocal Tune Studio, latency compensation.

**Verdict: ahead on capture engineering** (bounded capture buffer + spill + background
finalize is better than most Android DAWs), **behind on surface polish**.

**Gaps**
- ~~No in-app latency **wizard**.~~ **Closed 2026-12-15** — the recorder's
  CALIBRATE button opens a three-step wizard: connect, run the 3-click loopback
  (`calibrateWithLoopback`), then show the median, confidence and per-click
  results. A quick device estimate is the fallback when no loopback path exists.
- ~~Monitoring is a plain toggle: no headphone/feedback guard, no one-tap mute on
  feedback, and no "monitor through the interface, not the speaker" hint.~~
  **Closed (verified 2026-12-15)** — `audio-recorder-view` shows `monitorRisk` /
  `monitorWarning` (headphones vs speakers), a one-tap `muteMonitoring` button and
  the "Use headphones for live monitoring" hint.
- ~~No input gain/trim before the gate (clipping is unrecoverable).~~ **Closed
  (verified 2026-12-15)** — pre-capture `inputTrimDb` (± gain before the noise gate)
  plus a latched `inputClipping` indicator ship in `audio-recorder-view`.
- ~~No punch-in/out region UI on the recorder (transport has the flag only).~~
  **Closed 2026-12-15** — the recorder has a punch lane with draggable IN/OUT
  handles, keyboard arrow support, bar readouts and ARM/CLEAR controls. The
  handles write the same `SmartRecordingService` punch signals the transport uses.

**Improvements**
- ~~**S** — Latency calibration wizard with click-track loopback and a stored offset.~~
  **Shipped 2026-12-15** — guided loopback wizard with a quick-estimate fallback.
- ~~**S** — Input trim + clip indicator before the capture buffer.~~ **Shipped
  (verified 2026-12-15)** — `inputTrimDb` + `inputClipping` in the recorder.
- ~~**S** — Punch region handles on the recorder waveform, wired to transport punch.~~
  **Shipped 2026-12-15** — draggable IN/OUT handles on the recorder punch lane.

## 12. Comping (take lane and vocal comp view)

**Ships**
- `take-lane/` (comp mode, per-bar sections, punch-in stamp, take select/mute/delete),
  `vocal-comp-view/` (groups, reference take, compare, assemble comp, AI best-take
  suggestion, export comp and all takes).
- `vocal-comp-suggester.service.ts` scores takes.

**Baseline**
- Cubasis 3.8 documentation does not describe a Cubase-style take-lane comping system;
  FL Mobile does not advertise comping; Audio Evolution does not advertise take comping.
  BandLab ships "Takes" for comping.

**Verdict: ahead of every dedicated Android DAW here, at parity with BandLab.**
The gap is discovery and reach: comping lives in the vocal flow, not on every audio track.

**Improvements**
- ~~**S** — Enable take-lane comping on any audio track from the arrangement strip,
  not only the vocal path.~~ **Shipped (verified 2026-12-15)** — every arrangement
  track strip has a TAKES toggle that expands `app-take-lane` for that track.
- ~~**S** — Comp flatten-to-clip command so a comp becomes a normal audio clip for export.~~
  **Shipped 2026-12-15** — `flattenCompToClip()` renders split comps through
  `renderCompAssembly`, decodes the result and adds a normal audio track/clip via
  `MusicManagerService.addAudioTrack`. Unsplit comps use the selected take blob.
- ~~**S** — Show the comp score ("take 3 is best for bars 5–8") as a chip, not a modal.~~
  **Closed (verified 2026-12-15)** — `suggestBestTake` shows an inline suggestion
  banner with the score and reasons; it is not a modal.

## 13. DJ deck

**Ships** (`dj-deck/`, 2 359 lines)
- Two decks with platters, waveform overviews, hot cues, loops, beat-jump, FX pads,
  sampler pads, crossfader, channel meters, stem gains, scratch monitor,
  deck loop region scaling, MIDI clock output, external MIDI clock listen mode
  with a beat phase meter, reactive visuals.

**Baseline**
- FL Mobile performance mode; Koala for live sample triggering; dedicated DJ apps
  (djay, Cross DJ) are a different category.

**Verdict: ahead** — no Android DAW ships a deck this complete.

**Gaps**
- ~~No Ableton Link beat phase; external clock input follows hardware MIDI clock
  only (`MidiClockSyncService`), not network Link peers.~~ **Closed (verified
  2026-12-19)** — the booth has a LINK GRID strip with toggle, peer status,
  phase meter and beat count driven by `LinkPhaseService`; it follows the shared
  session phase grid and peer tempo. True Ableton Link protocol remains open
  (§19).
- ~~No library analysis persistence (BPM/key) across sessions in a visible form.~~
  **Closed 2026-12-15** — loading a record runs `analyzeDeckTrack` (onset-envelope
  BPM + Goertzel chroma key), saves the audio blob in IndexedDB and BPM/key in
  guarded localStorage, and the Deck Library panel lists saved tracks with BPM,
  key and Load A/B actions. Manual tap tempo updates the saved BPM.

**Improvements**
- ~~**S** — Clock input (listen) mode with a phase meter.~~ **Shipped 2026-12-15** —
  the booth has a CLOCK IN button, live status, beat phase meter and 4/4 beat
  count driven by `MidiClockSyncService`. A second LINK GRID strip now shows
  the Link-style session phase and peer status (2026-12-19).
- ~~**S** — Persist analysed BPM/key per track and show it in the deck library.~~
  **Shipped 2026-12-15** — persistent Deck Library with analysis and reloadable audio.

## 14. Mastering suite

**Ships** (`mastering-suite/`, `loudness-meter.ts`, `export.service.ts`)
- BS.1770-style gated integrated LUFS, true peak (inter-sample aware), LRA,
  correlation, spectrogram, genre presets with band deltas, target LUFS/ceiling,
  offline render-and-master, AI roast, master worklet limiter with ceiling.
- Reference-track A/B (2026-10-23): import a commercial master, decode and measure
  it with the same BS.1770 meter, A/B audition it, and one-tap match loudness.

**Baseline**
- FL Mobile: basic master chain; Cubasis: master inserts; Audio Evolution: master
  effects + Vocal Tune; dedicated mastering apps (e.g. Mastergrade-style) offer
  reference matching and delivery targets.

**Gaps**
1. ~~**No reference-track A/B.**~~ **Closed 2026-10-23.** A "Reference A/B" card
   decodes a picked file through the live context, measures it with
   `ExportService.analyzeBuffer` (the same BS.1770 meter that grades the mix), shows
   reference LUFS / true peak / length next to the master's meters, A/B auditions the
   reference through the existing audition path, and offers one-tap loudness matching
   via the new `AudioEngineService.setMasterMakeupDb` (a ±12 dB makeup on
   `_preMasterGain`, in front of both master paths, with the limiter still holding the
   ceiling). Clearing the reference resets the makeup to 0 dB. Evidence:
   `mastering-suite.component.ts` (`onReferenceChosen`, `referenceDeltaDb`,
   `matchReferenceLoudness`, `toggleReferenceAudition`, `clearReference`),
   `audio-engine.service.ts` (`setMasterMakeupDb`), new spec
   `mastering-suite.component.spec.ts`. `measureSpectralDelta` + the SPECTRAL DELTA
   section also show per-band delta against the decoded reference.
2. ~~**No delivery targets.**~~ **Closed 2026-10-23.** A "Delivery Targets" card lists
   the specs the platforms publish (Spotify −14/−1, Apple Music −16/−1, YouTube
   −14/−1, Podcast −16/−1.5, Club −9/−0.3); tapping one conforms `targetLufs` +
   `safeCeiling` (which routes to the live limiter through
   `AudioEngineService.setMasteringTargets`), marks the chip active, deactivates the
   genre preset, and — when the last Render & Master pass has measured the bounce —
   applies the shortfall as master makeup so the next render lands on the target
   rather than just aiming at it. Evidence: `mastering-suite.component.ts`
   (`DeliveryTarget`, `applyDeliveryTarget`), suite spec (5 conform tests).
3. ~~**Presets overwrite targets only** — `applyPreset` sets goals but per-band deltas
   are additive on current gains, so repeated preset taps drift the EQ.~~ **Closed
   (verified 2026-12-15)** — `presetAnchorBands` stores the base bands for each
   preset, so applying the same preset again sets absolute gains instead of
   accumulating deltas.
4. ~~**No 24-bit master**~~ **Closed 2026-10-23.** The transport's export menu now
   carries "Export WAV (24-bit)", the stem set writes 24-bit WAVs, and lossless
   FLAC master export ships through `flac-encoder.util.ts` (§17).
5. ~~**No album sequencing / DDP**~~ **Album sequencing ships (2026-12-16)** — the Export surface has an Album Sequencer that orders picked audio masters, sets the gap between tracks, renders one continuous WAV and writes a matching CUE sheet. DDP remains a niche format for a phone app.

**Improvements**
- ~~**M** — Reference lane: import a track, loudness-match it.~~ **Shipped.**
- ~~**M** — Spectrum/EQ delta overlay against the reference (`analyzeBuffer` already
  measures both sides).~~ **Shipped (verified 2026-12-15)** — `spectral-delta.util`,
  `measureSpectralDelta` and the SPECTRAL DELTA bars.
- ~~**S** — Delivery target table + conform-to-target action.~~ **Shipped.**
- ~~**S** — Preset application should set absolute band gains (store base gains with
  the preset) so it is idempotent.~~ **Shipped (verified 2026-12-15)** —
  `presetAnchorBands` anchors absolute band gains.
- ~~**M** — 24-bit WAV master export (§17).~~ **Shipped.**
- ~~**M** — FLAC master export (needs a lossless encoder; WebCodecs has no FLAC
  `AudioEncoder` to fall back on).~~ **Shipped (verified 2026-12-15)** —
  `flac-encoder.util.ts` writes lossless 16-bit FLAC.

## 15. Performance mode, pads and performer

**Ships** (`performance-mode/`, `performer/`, `sound-pad/`, `sound-pad-grid/`)
- 4×4/8×8 pad grids with velocity from touch position, long-press reassign,
  MIDI learn per pad, persistent pad MIDI map with JSON import/export/reset,
  performer CC mappings with JSON import/export, keyboard view with pitch
  bend/mod wheel/velocity, smart chords, chord latch with sustain handling,
  scene launch, arpeggiator/note repeat, scale lock, Performance Mode pad
  note-repeat with 1/4, 1/8 and 1/16 rates, live engine routing, visualiser.

**Baseline**
- Cubasis: on-screen keyboard, chord and drum pads, note repeat.
- FL Mobile: performance mode with pads and clip triggering.

**Gaps**
- None open from this audit; all audited performance gaps are closed.

**Improvements**
- ~~**S** — JSON MIDI-map import/export shared across the remaining performance
  surfaces.~~ **Closed (verified 2026-12-16)** — the Performer CC mapping editor
  now exports and imports `smuve-performer-cc-map.json`; the Performance Mode
  pad map already had the same JSON flow.

## 16. Automation

**Ships** (`automation/`, `automation.service.ts`)
- Per-lane automation with bezier curves, WebGL curve editor, presets, commit,
  record-arm from the piano roll, automation points on session clips, lane toggle
  from the arrangement, a tempo automation lane with step/ramp points, and an
  Automated only filter in the parameter lane picker.

**Baseline**
- Cubasis: automation on every mixer/instrument parameter, tempo and signature tracks.
- FL Mobile: automation clips in the playlist.

**Gaps**
- VCA fader moves, aux return trims, master volume and selected master worklet parameters now write lanes; per-band threshold, ratio, attack, release and knee lanes now write. The offline master chain schedules the selected master lanes.
- ~~No automation lane for tempo (same gap as §2).~~ **Closed (verified
  2026-12-16)** — the arrangement has a TEMPO AUTOMATION lane with draggable
  points, BPM entry, step/ramp curves and playhead insertion.
- Touch and latch write modes exist with adjustable, persisted write smoothing.

**Improvements**
- **S** — Expose per-band mastering internals to the same lane model.
- **M** — Touch/latch write with adjustable smoothing.
- ~~**S** — "Show automated params" filter in the lane picker.~~ **Closed
  (verified 2026-12-16)** — the Automation Curves toolbar has an Automated only
  toggle that limits the parameter picker to params that already have lanes for
  the active target.

## 17. Export, bounce and share

**Ships** (`export.service.ts`, `offline-bounce.service.ts`, `transport-bar`)
- Offline render (deterministic, streamed clips supported, clip fades applied),
  WAV 16-bit and 24-bit at 44.1 or 48 kHz, MP3 192 k / AAC / Opus via WebCodecs with
  WAV fallback, MIDI export, canvas video export with master audio, Web
  Share/download fallback, mastering polish pass, project MIDI. Stems are 24-bit at
  the same chosen rate as the master; a 32-bit-float master is available through
  `OfflineBounceService` and the mastering suite. A job sheet lists recent exports
  with live progress, cancel on running jobs, and Share on retained finished files.

**Baseline**
- FL Mobile: WAV, MP3, AAC, FLAC, MIDI, `.flp` interchange, cloud backup, device-to-device share.
- Cubasis: WAV, FLAC, MP3, MIDI, stems, **DAWproject** import/export.
- Audio Evolution: WAV, MP3, AIFF, FLAC, OGG, stems, iOS project interchange.
- n-Track: WAV/MP3, `.sng` interchange, DAWproject in v10.2.2.

**Gaps (this is the biggest functional cluster)**
1. ~~**No stem/by-track export.**~~ **Closed 2026-10-23.** `ExportService.exportStems()`
   renders the master plus one WAV per unmuted, non-bus track through the same offline
   graph and length, ignores solo so a stem set is complete, sanitises names, skips
   collisions, and bundles everything with `zip.util.ts`; the transport exposes
   "Export Stems (.zip)" and reuses the existing `isExporting` guard. Evidence:
   `export.service.ts` (`exportStems`, `renderProjectOffline` options), transport
   component/template, `tests/export.service.spec.ts`.
2. ~~**No 24-bit WAV.**~~ **Closed 2026-10-23.** `audioBufferToWav(buffer, 24)`
   writes packed 24-bit PCM through the existing `WavEncoder` 24-bit path, `wav24` is
   an `EXPORT_FORMATS` entry, `exportProjectWav(24)` renders once and tags the filename
   `_24bit`, the transport exposes "Export WAV (24-bit)", and stems are 24-bit so a
   receiving engineer never starts from truncated samples. Evidence:
   `export.service.ts`, `wav-encoder.util.ts`, `transport-bar`, both export specs.
   FLAC is now lossless 16-bit through `flac-encoder.util.ts`.
3. ~~**Fixed 44.1 kHz.**~~ **Closed 2026-10-23.** `renderProjectOffline` takes a
   `sampleRate` (the offline context itself is created at 44.1 or 48 kHz, so the
   audio is synthesised at that rate rather than a relabelled bounce),
   `exportProjectWav(bitDepth, sampleRate)` tags non-default files `_48k`, and
   `exportStems({ bitDepth, sampleRate })` renders every stem at the same rate as the
   master. The transport exposes a persistent "Export rate: 44.1 kHz / 48 kHz"
   toggle used by the WAV and stem actions. The Export surface now offers
   96–320 kbps for MP3, AAC and Opus, persists the choice in delivery presets,
   and passes both that bitrate and the chosen 44.1/48 kHz render rate through
   mixdown and `exportAndShare`.
4. **No `.flp` or AAF interchange**; DAWproject export and import ship (§19).
5. ~~**Export progress — partly closed 2 Nov 2026.**~~ **Closed (verified
   2026-12-16)** — the Export surface's mixdown consumes
   `renderProjectOffline({ onProgress })`, shows real percentages through render,
   polish and encode, and adds an ETA plus best-effort Cancel. The transport's
   16/24-bit WAV and stem exports show the same render percentage and cancel.
   The new EXPORT JOBS sheet keeps the last five jobs with live progress, cancel
   on a running job, and Share on a finished file whose bytes are retained.
6. ~~**Video export is a separate flow** without a "share to social" preset (9:16 vs 16:9).~~
   **Closed (verified 2026-12-15)** — `video-engine.service.ts` has
   `DELIVERY_PRESETS` and `SOCIAL_CUTDOWNS`; the Image & Video Lab exposes a
   delivery preset picker and a Social Cutdowns rack that applies 9:16 cuts.

**Improvements**
- ~~**L** — Stem export.~~ **Shipped** — see gap 1 above. Stem files and the ZIP
  now carry the project BPM (for example `_124BPM_`), so a receiving engineer
  can see the tempo without opening the session.
- ~~**M** — 16/24-bit choice.~~ **Shipped.**
- ~~**M** — Sample-rate choice (44.1/48 kHz).~~ **Shipped.**
- ~~**M** — FLAC encoder and a bitrate choice for MP3.~~ **Shipped
  (verified 2026-12-15)** — lossless 16-bit FLAC via `flac-encoder.util.ts`, and
  MP3/AAC/Opus bitrate selection in the export surface and delivery presets.
- ~~**S** — Export job sheet with progress, cancel and "share when done".~~
  **Closed (verified 2026-12-16)** — the Export surface has a job sheet with
  recent jobs, live progress, Cancel and Share for retained finished files.
- ~~**M** — DAWproject export first (XML + media, no licensing), then import.~~
  **Shipped (verified 2026-12-15)** — `exportDawproject()` and
  `importDawproject()` are wired to the Export surface and project menu.

## 18. Project workspace, autosave and cloud

**Ships** (`project-workspace.service.ts`, `services/cloud-sync.service.ts`)
- Save/load with source attribution (manual/autosave/recovery), 30 s autosave,
  dirty tracking, recovery snapshot restore, version history list, offline queue,
  conflict map with mine/theirs/merge strategies, timeline log, local manifest mirror.
- Project bundles via `zip.util.ts`.

**Baseline**
- BandLab: automatic cloud save across devices, unlimited projects, collaboration.
- Cubasis/FL: cloud backup and device-to-device transfer.
- Music Maker JAM: **local-only** projects and documented data loss — the cautionary tale.

**Gap (closed in code; release deployment required)**
- ~~`CloudSyncService` injects **`MockCloudServer`**, not a network backend.~~
  **Closed in code (verified 2026-12-19)** — `app.config.ts` provides
  `{ provide: CLOUD_SERVER, useClass: HttpCloudServer }`. `HttpCloudServer` calls
  the authenticated `/api/cloud` endpoints mounted in `src/app.ts`:
  `POST /push`, resumable multipart uploads (`/uploads`,
  `/uploads/:id/parts/:n`, `/uploads/:id/complete`, abandon), `GET /projects`,
  `/projects/:projectId/latest` and `/projects/:projectId/snapshots`.
  `cloud.routes.ts` requires auth, scopes objects to the user, keeps small
  manifests inline in Postgres and large payloads in object storage.
  `MockCloudServer` remains only as a test double. A release still needs a
  deployed API origin, database and storage configuration; no live cross-device
  run was possible in this VM.
- ~~No multi-device conflict UX beyond the resolver modal.~~ **Closed
  (verified 2026-12-16)** — Studio shows an inline conflict banner with
  **Use cloud**, **Keep this device** and a Cloud Vault link; the service pushes
  a cloud-safe local snapshot when this device wins, and the existing resolver
  still handles merge. Restoring a saved version from the project screen ships
  in the Versions panel and the My Sets version strip. A failed or offline
  conflict resolve restores the prior manifest, keeps the conflict visible and
  does not queue a hidden push; retry pushes once.
- ~~No collaboration/invite model (BandLab's core loop).~~ **Closed
  (verified 2026-12-19)** — the host can invite a producer by user ID from the
  presence bar or the phone tools sheet; incoming invites show a Join / Dismiss
  banner, Join leaves any current session and joins the invited one, and
  invites are deduplicated and cleared on dismissal. **Offline persistence
  added 2026-12-19** — pending invites are restored from persisted
  `studio_session_invite` notifications on `notification_sync`, and dismissing
  or joining marks the notification read on the server so it does not return.
  Verified in a real browser with two signed-in tabs and at 390×844, 360×640 and
  844×390 with no overflow.

**Improvements**
- ~~**L** — Replace `MockCloudServer` with the real API: authenticated
  push/pull, ETag/version concurrency, resumable upload for large audio, and a
  migration path for existing local projects.~~ **Closed in code (verified
  2026-12-19)** — `HttpCloudServer` + `/api/cloud` routes cover push/pull,
  resumable uploads, version history and per-user object storage; deploy the
  API with DB/storage credentials and verify two signed-in devices.
- ~~**S** — Surface "last backed up / not backed up" in the project header, so the state
  is honest even when offline.~~ **Closed (verified 2026-12-15)** — the project
  header shows `Saved locally` plus the sync pill (`Local only`, `In cloud`,
  `Queued`, `Cloud conflict`), and its details show the last cloud save time.
- **M** — Collaboration: share a project link with per-device push/pull and a review
  pass (BandLab parity); the billing client now ships (§20), but release still
  needs Play Console products and server receipt validation.

## 19. MIDI hardware, sync and interchange

**Ships**
- Web MIDI via `navigator.requestMIDIAccess` (`services/hardware.service.ts`,
  `permission.service.ts`, `dj-midi.service.ts`), MIDI learn per control,
  MIDI file import (`midi-import.service.ts`) and export (`midi-writer.util.ts`),
  DJ-side MIDI clock **output**.

**Baseline**
- FL Mobile: wired/Bluetooth MIDI controllers, CC mapping, MMC; explicitly **cannot**
  sync to external MIDI clock.
- Cubasis: MIDI hardware, MIDI clock out, MIDI Thru, Learn, Mackie/HUI, **Ableton Link**.
- Audio Evolution: USB MIDI + USB audio driver, MIDI remote.
- Koala: Ableton Link.

**Gaps**
1. ~~**Android System WebView does not expose `requestMIDIAccess`.**~~ **Closed
   in code (verified 2026-12-19)** — `StudioNativePlugin.java` uses
   `android.media.midi.MidiManager` for USB/BLE MIDI with device callbacks and
   hot-plug; `NativeMidiService` and `HardwareService.initNativeMidi` use it when
   Web MIDI is unavailable. The manifest declares the optional MIDI feature, USB
   device attach intent filter and Bluetooth permissions. A physical controller
   run was not available in this VM.
2. **No USB/class-compliant audio input** (Audio Evolution and n-Track both support it;
   our recording path is the device microphone/WebRTC input).
3. ~~**No Ableton Link** for the studio transport; external MIDI clock input ships
   (`MidiClockSyncService`, transport/session/DJ listen mode and beat phase).~~
   **Partly closed (verified 2026-12-16)** — a Link-style network phase grid ships
   over the studio collaboration socket: peers exchange bar phase, the transport
   shows peer count and a phase meter, and tempo follows the shared grid. The
   DJ booth shows the same phase and the Session View queues launches on it
   (2026-12-19). It is not the Ableton Link protocol (no discovery or audio
   clock), so true Ableton Link interoperability remains open.
4. **No AAF interchange**; DAWproject export/import ships (Cubasis ships DAWproject
   since 3.7.5).

**Improvements**
- ~~**M** — Capacitor MIDI bridge that implements the same interface
  `hardware.service.ts` already expects, including Bluetooth MIDI and hot-plug.~~
  **Closed in code (verified 2026-12-19)** — custom `StudioNativePlugin`
  `MidiManager` bridge is registered in `MainActivity` and consumed by
  `NativeMidiService`; physical-device verification remains.
- **M** — USB audio input via `@mediagrid/capacitor-native-audio` or an Android
  `AudioRecord` bridge feeding `RecordingCaptureBuffer`.
- ~~**M** — Link/clock sync service consumed by transport and session view.~~
  **Clock-in shipped 2026-12-15** — transport, Session View and DJ booth follow
  external MIDI clock; the Link-style network phase grid ships, while true
  Ableton Link protocol interoperability remains open.
- ~~**M** — DAWproject export (then import), which buys interchange with Cubasis,
  Bitwig, Studio One and Reaper without inventing a format.~~ **Shipped
  (verified 2026-12-15)** — export and import both ship.

## 20. Store readiness: packaging, billing, background, signing

**Ships**
- Capacitor Android project, targetSdk 36 / minSdk 24 (`android/variables.gradle`),
  manifest with RECORD_AUDIO, media audio read, WAKE_LOCK, foreground playback and
  microphone services, Bluetooth connect and notifications
  (`android/app/src/main/AndroidManifest.xml`).
- `ScreenWakeLockService` during playback. Background playback is kept alive by
  `.StudioPlaybackService` (`foregroundServiceType="mediaPlayback"` + `WAKE_LOCK`),
  started/stopped by `NativePlaybackService` from the transport, and
  `AudioSessionService.finalizeForBackground` keeps playback running while
  `nativePlayback.active()`. Capture uses `.StudioCaptureService`
  (`microphone` foreground service) the same way. In a browser/PWA without a
  native service, backgrounding still finalizes the session safely.

**Baseline**
- Cubasis and n-Track document background playback; Audio Evolution explicitly
  requires foreground. FL Mobile's background playback is iOS-only.
- All the commercial apps monetise through Play Billing (subscription or IAP packs).

**Gaps and release requirements**
1. ~~**Billing is a shim.**~~ **Closed in code (verified 2026-12-19)** —
   `StorefrontService` injects `NativePlayBillingClient` by default;
   `PlayBillingPlugin.java` is registered in `MainActivity`,
   `android/app/build.gradle` includes `com.android.billingclient:billing:7.1.1`,
   and the plugin implements purchase, restore and acknowledge.
   `MockPlayBillingClient` remains only as an injectable test client. Release
   still needs Play Console product IDs, a signed build and server-side receipt
   validation; the Android build and a Play test purchase were not possible in
   this VM.
2. ~~**Background playback stops.**~~ **Closed in code (verified 2026-12-19)** —
   `.StudioPlaybackService` (media-playback foreground service + partial wake
   lock) is started on play and stopped on stop through `NativePlaybackService`;
   `finalizeForBackground` keeps playback alive while `nativePlayback.active()`.
   Lock-screen playback still needs a physical Android run.
3. ~~**No release signing config.** `android/app/build.gradle` has only a `release`
   block with `minifyEnabled false` and no `signingConfig`; versionCode/versionName
   are `1` / `"1.0"`.~~ **Closed (verified 2026-12-16)** — `build.gradle` reads
   `android/version.properties` and applies a release signing config when the
   `SMUVE_RELEASE_*` Gradle properties or environment values are set. Run
   `npm run android:bump-version` to bump the build number or set a new version
   name.
4. ~~**AD_ID permission declared with no ads SDK** (`AndroidManifest.xml` line ~83,
   no AdMob dependency). Play's Data Safety form will be inconsistent with the manifest.~~
   **Closed (verified 2026-12-16)** — the unused `com.google.android.gms.permission.AD_ID`
   permission is removed, so the manifest matches the no-ads build.
5. ~~**No crash/ANR telemetry wiring in the store build** beyond the in-app telemetry
   service; Play vitals will be the only signal.~~ **Partly closed (verified
   2026-12-16)** — `GlobalErrorHandler` now records uncaught Angular errors, window
   errors and unhandled rejections as `studio_error` in Studio telemetry, with
   repeat throttling and teardown-noise exclusion. The crash-free metric now
   reflects real uncaught failures. **External reporting added 2026-12-19** —
   `CrashReportingService` posts uncaught JS/WebView errors as a Sentry envelope
   when `SENTRY_DSN` is configured in the runtime env (`window.env.SENTRY_DSN` or
   `APP_SECURITY_CONFIG.sentry_dsn`), with `SENTRY_ENVIRONMENT` optional and no
   SDK added to the bundle; `GlobalErrorHandler` forwards each throttled crash.
   **Native crash/ANR added 2026-12-19** — `StudioCrashReporter` installs from
   `MainActivity.onCreate` before the WebView starts, posts uncaught Java
   exceptions and main-thread ANRs as Sentry envelopes, commits failed sends
   synchronously to a `SharedPreferences` queue for retry, also watches ANRs
   while a foreground service (playback/capture/screen share) keeps the process
   alive behind a hidden Activity, and stays off without `SMUVE_SENTRY_DSN`.
   `android/app/build.gradle` exposes `SMUVE_SENTRY_DSN` and
   `SMUVE_SENTRY_ENVIRONMENT` as string resources. The Android build and a
   physical-device crash/ANR run were not available in this VM; the JS client
   and native reporter share the same envelope endpoint and DSN setting.
6. **Bundle budget already exceeded** (1.97 MB initial vs 1.75 MB budget) — Play
   doesn't care, but cold start on a low-end phone does.

**Improvements**
- ~~**M** — Real Play Billing client with a single subscription SKU, entitlement
  check on launch, restore-purchases, and server-side receipt validation against
  `src/routes`.~~ **Closed in code (verified 2026-12-19)** — Billing 7.1.1 native
  client and plugin ship; release still needs Play Console setup and server
  receipt validation.
- ~~**M** — Background playback via a foreground media service that keeps the
  AudioContext alive (or a native audio bridge), with an explicit "playback may stop
  in background" setting for battery-sensitive users.~~ **Closed in code
  (verified 2026-12-19)** — `.StudioPlaybackService` foreground media service
  keeps playback alive behind a locked screen; physical-device verification
  remains.
- ~~**S** — Release keystore + `signingConfig` + versioning script; strip AD_ID or add
  the ad SDK deliberately.~~ **Closed (verified 2026-12-16)** — release signing
  reads `SMUVE_RELEASE_*` values, `android/version.properties` drives the build
  number and name, and `scripts/bump-android-version.mjs` bumps them. AD_ID is
  removed.
- ~~**S** — Crash reporting (Sentry/Crashlytics) in the release build.~~
  **Closed in code 2026-12-19** — set `SENTRY_DSN` for the WebView envelope
  client (`CrashReportingService`) and `SMUVE_SENTRY_DSN` for the native Java
  crash/ANR reporter (`StudioCrashReporter`).

## 21. Cross-cutting: performance and visual layer

**Ships** — WebGL timeline/piano-roll/automation renderers, a visual scheduler with
FPS budget (`StudioVisualSchedulerService`), device profiling
(`studio-device-profile.service.ts`), adaptive display CSS, worklet DSP.

**Gaps**
- ~~The timeline renderer redraws all 64 bars every frame when dirty; a longer
  song (§3) makes this the next performance cliff.~~ **Closed (verified
  2026-12-19)** — renderer bounds are converted from pixels to bars and lane /
  ruler backgrounds, bar and beat grid lines, clips and the playhead are culled
  to the visible scroll window; Arrangement marks the canvas dirty on horizontal
  scroll. Browser check confirmed the scrolled timeline repaints at desktop and
  phone widths.
- ~~No explicit "low power" mode that disables WebGL visuals while keeping audio
  (FL Mobile has battery-saving options).~~ **Closed (verified 2026-12-15)** —
  `UIService.performanceMode` / `isLowPower` plus the device profile's
  `performance` tier throttle `StudioVisualSchedulerService`, the spectrum analyzer
  and DJ meters; the shell auto-disables stage FX with a snackbar.
- ~~Visual layers (stage FX, atmosphere) are separate from the audio power profile.~~
  **Closed (verified 2026-12-15)** — the adaptive profile turns stage FX off when
  the performance tier is active.

**Improvements**
- ~~**S** — Low-power toggle: drop to 30 fps DOM meters, disable atmosphere/stage FX.~~
  **Shipped (verified 2026-12-15)** — `performanceMode` setting, throttled meter
  loops and adaptive stage-FX off.
- **M** — Viewport-culled draw range when the 64-bar cap is removed.

---

## Prioritized backlog

### P0 — ship blockers (a pro user or Play review stops here)
1. ~~Real cloud backend instead of `MockCloudServer` (§18).~~ **Closed in code
   2026-12-19** — `HttpCloudServer` + `/api/cloud` routes; deploy the server to enable.
2. ~~Android MIDI bridge so hardware controllers work (§19).~~ **Closed in code
   2026-12-19** — native `MidiManager` bridge; physical-device test pending.
3. ~~Play Billing client + entitlements (§20).~~ **Closed in code 2026-12-19**
   — `NativePlayBillingClient` + `PlayBillingPlugin` (Billing 7.1.1); Play Console
   setup pending.
4. ~~Release signing + version code strategy (§20).~~ **Closed 2026-12-16** —
   `SMUVE_RELEASE_*` signing and `android/version.properties`.
5. ~~Remove the 64-bar ceiling.~~ **Done 2026-10-23.**
6. ~~Stem export.~~ **Done 2026-10-23.**

### P1 — what reviewers compare first
7. ~~Tempo map + note repeat~~ **Tempo automation and note repeat ship**; ~~time-signature automation~~ **Meter automation shipped 2026-11-03**, including meter-aware clip and export retiming (§2, §3).
8. ~~FLAC export (§17)~~ — 24-bit WAV, lossless FLAC and 44.1/48 kHz ship.
9. Group/bus channels and N aux sends (§8).
10. ~~Drawn clip crossfade~~ **Equal-power crossfade shipped 2026-11-03**, including the drag-drawn X-Fade tool; ripple delete and insert-time range editing ship 2026-12-15 (§3).
11. Latency calibration wizard (§11).
12. ~~Background playback (§20)~~ — **closed in code 2026-12-19**:
    `.StudioPlaybackService` foreground media service keeps playback alive;
    physical-device lock-screen run pending.
13. ~~Mastering preset idempotence + spectral delta vs reference (§14)~~ **Done 2026-12-15.**
14. Track freeze / bounce-in-place (§3) — promoted from P2 because the longer
    timeline makes long MIDI projects the next CPU cliff.

### P2 — depth and differentiation
15. ~~Generator tools in the piano roll~~ **Humanize, Strum, Arp (2026-11-03), Note Repeat and Randomise (2026-12-15) ship** (§5).
16. DAWproject export (§19).
17. ~~Ableton Link / clock in (§19)~~ — clock in, transport clock out and the
    Link-style network phase grid ship; true Ableton Link protocol
    interoperability remains open.
18. ~~Genre sound packs (§10)~~ — trap, lo-fi and Afrobeats packs ship.
19. ~~Insert presets + GR meters (§9).~~ **Shipped 2026-12-15** — factory and user per-insert presets, Add Effect factory sounds and live compressor/mastering-chain GR meters.
20. ~~Capture-to-arrangement from session view (§4).~~ **Shipped 2026-11-03** — the scene action appends its pattern clips to the song end as one undoable edit.

### P3 — polish
21. Scale lock, pad note-repeat, MIDI map import/export (§5, §15).
22. Automation for VCA/send/master params (§16).
23. DJ set recording + clock input (§13).
24. Low-power mode (§21).
25. Onboarding templates and coach marks (§1).

## Where we are already ahead (protect these)

- **Comping**: take lanes + vocal comp view + best-take suggestion is beyond FL Mobile,
  Cubasis Android and Audio Evolution; at parity with BandLab's Takes.
- **Capture engineering**: bounded `RecordingCaptureBuffer`, spill-to-disk, and
  background-safe finalize are stronger than what the commercial Android DAWs document.
- **Stem separation** in-app: BandLab has it, the dedicated Android DAWs do not.
- **Per-step musicality** in the drum machine (probability, ratchet, polymeter, evolve).
- **A full DJ deck inside the DAW** — no Play Store DAW ships this.
- **AI copilot, session musicians, mastering roast** — no baseline app has an
  assistant that acts on the project graph rather than a chat sidebar.
- **Loudness analysis** (gated LUFS, true peak, LRA, correlation) is measurable and
  standards-based; most mobile DAWs show only peak/RMS.

## What not to copy

- **BandLab's ad pressure** — its Play reviews are dominated by complaints about ads
  and paywalled features. Monetise with a clear subscription or one-time unlock.
- **Music Maker JAM's local-only projects** — documented project loss on device change.
  This is exactly the failure mode §18 must close before launch.
- **Voloco's hidden latency problem** — calibration must be discoverable, not a doc page.
- **FL Mobile's no-MIDI-clock limitation** — if we add sync, do it bidirectionally.
- **Loop-pack dependency** — Music Maker JAM cannot import external audio for remixing;
  our import path is a genuine advantage, keep it first-class.

## Closed in the 2026-10-23 parity pass

Seven items from this audit were implemented and verified in the same working tree:

1. **Song-length timeline** (§3). The arrangement no longer stops at 64 bars. Length
   follows clips and notes (`songEndBar`), the song boundary (`effectiveBars`), a
   manual `+ 16 BARS` control, and grows automatically when a clip is dragged or
   drawn past the end. Song length in `MusicManagerService` now includes
   `arrangementEndBar`, so playback and loop markers reach the new content.
   - Tests: `arrangement-view.component.spec.ts` ("grows the timeline from the
     song structure and clips, not a 64-bar floor", "extends the timeline when a
     clip is drawn past the end"), `music-manager.service.spec.ts` ("reports the
     last occupied bar", "starts with no 64-bar loop floor").
2. **Stem export** (§17). `ExportService.exportStems()` renders master + one WAV per
   audible track, ignores solo, keeps every stem the same length/sample rate, and
   zips them; exposed as "Export Stems (.zip)" in the transport menu.
   - Tests: `tests/export.service.spec.ts` (bundle shape, skipped muted/bus tracks,
     solo ignored for stems, solo honoured for a full render).
3. **24-bit WAV export** (§14, §17). `WavEncoder` gained a `wav-24` format,
   `audioBufferToWav(buffer, 24)` writes packed 24-bit PCM, `wav24` joined
   `EXPORT_FORMATS`, `exportProjectWav(24)` renders once and tags the download
   `_24bit`, the transport menu gained "Export WAV (24-bit)", and every stem is now
   24-bit so a receiving engineer never starts from 16-bit truncation.
   - Tests: `export.service.spec.ts` (24-bit header/block-align/byte-rate, packed
     ±0.5 frames, 1.5× payload vs 16-bit, `_24bit` filename),
     `tests/export.service.spec.ts` (every stem encoded at 24-bit).
4. **Fades survive export** (§3). The offline render used to sum audio clips straight
   into the track bus, so a clip fade heard live came out of the bounce and every stem
   as a hard edge. Each clip now owns a panner + fade gain whose envelope is copied
   from `triggerSampler` (same clamps, same linear/equal-power curve scheduling,
   same "fade-out never starts before the fade-in ends"), which also makes an
   overlapping pair sum as a crossfade.
   - Tests: `tests/export.service.spec.ts` ("bounces an audio clip's fades instead of
     exporting a hard edge" asserts the 0→1 @ 2 s and 1→0 @ 6–8 s ramps at 120 BPM;
     "renders a persisted equal-power crossfade without a centre dip" asserts 24-step
     ramps and √½ at both midpoints).
5. **44.1/48 kHz delivery rate** (§17). `renderProjectOffline` accepts a
   `sampleRate` and builds the `OfflineAudioContext` at that rate, so a 48 kHz master
   is synthesised at 48 kHz; `exportProjectWav(bitDepth, sampleRate)` tags the file
   `_48k`, `exportStems({ bitDepth, sampleRate })` renders every stem at the master's
   rate, and the transport carries a persistent "Export rate" toggle.
   - Tests: `tests/export.service.spec.ts` (the offline context is constructed as
     `[2, 5 s × 48 000, 48 000]`, stems render at the requested rate),
     `export.service.spec.ts` (`renderProjectOffline` receives 48 000, `_48k`
     filename), `transport-bar.component.spec.ts` (toggle label + arguments passed to
     the WAV and stem exports).
6. **Reference-track A/B + loudness matching** (§14). A "Reference A/B" card in the
   mastering suite decodes a picked file, measures it with the shared BS.1770 meter,
   A/B auditions it, shows the measured delta, and applies it as master makeup
   (`setMasterMakeupDb`, ±12 dB on `_preMasterGain`, in front of both master paths);
   clearing the reference resets the makeup.
   - Tests: new `mastering-suite.component.spec.ts` (decode + shared-meter analysis,
     decode failure cleanup, delta math both directions, matching through the makeup
     stage and reset, refusal to match an unmeasured master, A/B play/stop through the
     audition path).
7. **Delivery-target table + conform** (§14). The suite has a "Delivery Targets"
   card with the published platform specs; conforming sets the loudness target and
   limiter ceiling, and reuses the render measurement to compute and apply makeup.
   - Tests: `mastering-suite.component.spec.ts` (spec table values, conform wiring
     with chip highlight + preset deactivation, measured-shortfall makeup, refusal to
     fabricate a delta without a render, unknown-id guard).

Verification run for this pass: `npx tsc --noEmit -p tsconfig.json` (clean),
`npm test -- --runInBand` across the whole project (217 suites, 3 337 tests, all
passing; run with a 4 GB heap — the default 2 GB heap is borderline for the full
suite), and `npm run build` (exit 0, pre-existing 1.97 MB vs 1.75 MB bundle-budget
warning only).

### Release verification still required (code shipped)

| Gap | Blocker |
|---|---|
| Real cloud backend (§18) | Client and routes ship (`HttpCloudServer`, `/api/cloud`). A release still needs a deployed API origin, database and object-storage credentials, and a two-device test with real accounts |
| Play Billing (§20) | Native Billing 7.1.1 client and plugin ship (`NativePlayBillingClient`, `PlayBillingPlugin`). Release still needs Play Console product IDs, a signed build and server-side receipt validation; no Play purchase was possible in this VM |
| Release signing (§20) | Config ships (`SMUVE_RELEASE_*` + `android/version.properties`); the owner must supply the upload keystore and secrets at build time |
| Android MIDI bridge (§19) | Native `MidiManager` bridge ships (`StudioNativePlugin`, `NativeMidiService`). It was not built or tested with a physical USB/BLE controller in this VM |
| Background playback and capture (§20) | Foreground services ship (`.StudioPlaybackService`, `.StudioCaptureService`). Lock-screen playback and recording need a physical Android run |
| True Ableton Link, `.flp`/AAF interchange, DDP | Protocol/exchange gaps remain. Tempo map, meter automation, freeze, aux buses, FLAC, DAWproject export/import and the X-Fade tool now ship |

## Verification appendix

Re-check the claims in this document with:

```bash
# timeline length now follows the song (no literal 64 in the renderer)
rg -n "totalBars|songEndBar|extendTimeline|ensureTimelineCovers" src/app/studio/arrangement-view
rg -n "arrangementEndBar" src/app/services/music-manager.service.ts

# tempo map and meter automation ship
rg -n "timeSignature|beatMap|meterMap" src/app/studio/transport-bar src/app/services/audio-engine.service.ts

# no note repeat / no arp insert
rg -n "noteRepeat|note repeat" src/app

# export surface (stems, 24-bit and 48 kHz ship; no FLAC)
rg -n "exportStems|EXPORT_FORMATS|wav24|applyClipFade|SAMPLE_RATES|sampleRate" src/app/services/export.service.ts
rg -n 'wav-24|wav-32-float' src/app/studio/wav-encoder.util.ts

# reference A/B ships (mastering suite, shared meter)
rg -n "onReferenceChosen|referenceDeltaDb|matchReferenceLoudness" src/app/studio/mastering-suite/mastering-suite.component.ts
rg -n "setMasterMakeupDb|masterMakeupDb" src/app/services/audio-engine.service.ts
rg -n "DeliveryTarget|applyDeliveryTarget" src/app/studio/mastering-suite/mastering-suite.component.ts

# cloud uses the authenticated HTTP client (MockCloudServer is a test double)
rg -n "provide: CLOUD_SERVER|HttpCloudServer" src/app/app.config.ts src/app/services/http-cloud-server.ts
rg -n "app.use\(\"/api/cloud\"|router\.(post|get|put|delete)" src/app.ts src/routes/cloud.routes.ts

# Web MIDI plus native Android MidiManager bridge
rg -n "requestMIDIAccess|initNativeMidi" src/app/services/hardware.service.ts
rg -n "MidiManager|startCapture|startPlayback" android/app/src/main/java/com/smuve/smuve2/StudioNativePlugin.java
rg -n "FOREGROUND_SERVICE_MICROPHONE|StudioCaptureService|StudioPlaybackService" android/app/src/main/AndroidManifest.xml

# native Play Billing and release signing config
rg -n "NativePlayBillingClient|PlayBillingPlugin" src/app/services/play-billing.client.ts android/app/src/main/java/com/smuve/smuve2/MainActivity.java
rg -n "billing:7.1.1|SMUVE_RELEASE_|version.properties" android/app/build.gradle

# background playback/capture continue while native services are active
rg -n "nativePlayback.active|nativeCapture.active|finalizeForBackground" src/app/studio/audio-session.service.ts

# beginner mode progressively discloses Mixer advanced controls
rg -n "showAdvanced|displayView|mix-beginner-toggle" src/app/studio/mixer

# external crash reporting wiring
rg -n "SENTRY_DSN|CrashReportingService|sentry_dsn" src/app/app.security.ts src/app/services
```
