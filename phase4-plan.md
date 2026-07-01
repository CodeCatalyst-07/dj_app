# Phase 4 Implementation Plan — DeckFlow Web

## Overview

Phase 4 adds the three "DJ feel" features described in the spec to the existing Phase 3
two-deck mixer: **varispeed tempo control**, **manual loop in/out with floored-mod
wrapping**, and an **in-mix cue point**. The waveform canvas also gains visual markers
for all three (loop region shading, a loop-in line, a loop-out line, and a cue-point
line).

The existing Phase 3 code already has `tempo: number` in `DeckState` (always `1.0`) and
a comment noting that "scaling it later gives varispeed (P4)". Every other change is
additive: new state fields, new reducer actions, new UI buttons, and an extended
`buildDeckSignal` that conditionally wraps the transport with the floored-mod loop.

No existing behaviour is broken — a deck with no cue point, no loop, and tempo = 1.0
behaves identically to Phase 3.

---

## Feature Summary (from SPEC.md §7 and the phase4 screenshot images)

| Feature | What it is |
|---|---|
| **Varispeed** | A TEMPO knob (±50 % range, so `tempo` in `[0.5, 2.0]`) in `DeckControls`. Scaling `incPerSample` by `tempo` already works because `buildDeckSignal` uses `s.tempo` in the increment formula. |
| **Cue point** | A "Set Cue" button saves the current playhead position as `cuePoint` in state. A "⏮ Cue" button seeks back to it. A yellow vertical line is drawn on the waveform at the cue position. |
| **Manual loop** | "Loop In" saves the current position as `loopIn`. "Loop Out" saves it as `loopOut`. A "⊙ Loop ON" toggle activates looping. The active loop region is tinted on the waveform; green IN and red OUT marker lines are drawn. The transport uses a floored-mod to wrap position back to `loopIn` when it would exceed `loopOut`. |

---

## Sub-Tasks

---

### Sub-Task 1 — Extend `DeckState` and the reducer

**Intent**
Add the three new state fields (`cuePoint`, `loopIn`, `loopOut`, `loopActive`) and the
four new reducer actions (`SET_CUE`, `GO_CUE`, `SET_LOOP_IN`, `SET_LOOP_OUT`,
`TOGGLE_LOOP`, `SET_TEMPO`) to the state machine. This is purely data — no audio graph
or UI change yet. All new fields default to `null` / `false` / `1` so Phase 3 behaviour
is untouched.

**Expected Outcomes**
- `DeckState` has the four new fields with correct TypeScript types.
- `initialDeckState` sets sensible defaults (`cuePoint: null`, `loopIn: null`, `loopOut: null`, `loopActive: false`; `tempo` already exists at `1`).
- Reducer handles all new actions without touching existing ones.
- `useDeck` exposes the new callbacks (`setCue`, `goCue`, `setLoopIn`, `setLoopOut`, `toggleLoop`, `setTempo`) in the `UseDeck` interface.

**Todo List**
1. In [`deck.ts`](src/deck.ts), add `cuePoint: number | null`, `loopIn: number | null`, `loopOut: number | null`, `loopActive: boolean` to `DeckState`.
2. Update `initialDeckState` to set all four new fields.
3. In [`useDeck.ts`](src/useDeck.ts), add `Action` union members: `SET_TEMPO`, `SET_CUE`, `GO_CUE`, `SET_LOOP_IN`, `SET_LOOP_OUT`, `TOGGLE_LOOP`.
4. Implement each case in `reducer`.
   - `SET_TEMPO`: clamp value to `[0.5, 2.0]`, store in `tempo`.
   - `SET_CUE`: save current `position` (passed in payload) as `cuePoint`.
   - `GO_CUE`: if `cuePoint != null`, seek to it (bump `seekGen`, set `baseNorm`).
   - `SET_LOOP_IN`: save position as `loopIn`.
   - `SET_LOOP_OUT`: save position as `loopOut`.
   - `TOGGLE_LOOP`: flip `loopActive`; on deactivate, if currently inside the loop, re-base the transport so playback continues from the current live position (pass current position as payload).
5. Extend `UseDeck` interface and add the six callbacks in the `useDeck` return.

**Relevant Context**
- [`src/deck.ts`](src/deck.ts) — `DeckState`, `initialDeckState`
- [`src/useDeck.ts`](src/useDeck.ts) — `Action`, `reducer`, `UseDeck`, `useDeck`
- The spec §6 on loop exit re-basing: "Loop exit re-bases the transport in JS so playback continues from the current spot rather than the run-on phase."

**Status**: [ ] pending

---

### Sub-Task 2 — Varispeed in the audio graph

**Intent**
`buildDeckSignal` already computes `incPerSample = s.tempo / (totalFrames - 1)` — so
`s.tempo` is already wired in. The only thing missing is letting `tempo` differ from
`1.0`. This sub-task confirms the formula is correct and adds a loop-wrap around the
position when `loopActive` is true.

The loop uses **floored modulo** as described in spec §6:
```
loopLen = loopOut - loopIn
wrappedPos = loopIn + (pos - loopIn) - loopLen * floor((pos - loopIn) / loopLen)
```
This must be built from Elementary DSP nodes, not plain JS, so the wrap happens at
audio rate.

**Expected Outcomes**
- Changing `tempo` to `1.5` audibly speeds the track up (pitch rises — this is varispeed by design).
- Changing `tempo` to `0.75` slows it down.
- When `loopActive && loopIn != null && loopOut != null`, the playhead wraps within `[loopIn, loopOut)` at audio rate.
- When looping is off, the graph is identical to Phase 3.

**Todo List**
1. In [`deck.ts`](src/deck.ts) `buildDeckSignal`, add a conditional branch: if `s.loopActive && s.loopIn != null && s.loopOut != null`, wrap `position` using Elementary floored-mod nodes before passing it to `el.table`.
2. The floored-mod formula in Elementary:
   ```
   offset = el.sub(position, loopInConst)
   loopLen = loopOut - loopIn   // JS scalar → el.const
   wrapped = el.add(loopInConst, el.sub(offset, el.mul(loopLen, el.floor(el.div(offset, loopLen)))))
   ```
   Use the wrapped position for `el.table` reads when looping; use the raw position otherwise (Elementary graph is structural, so this means two separate graph shapes based on the JS flag).
3. Add keyed consts for `loopIn` and `loopOut` (e.g. `${id}_loopIn`, `${id}_loopOut`) so Elementary can diff them without rebuilding the graph nodes unnecessarily.
4. The `el.snapshot` still reports the raw (unwrapped) transport position so the `END` detection in `useDeck` remains correct — when `loopActive` is true the snapshot can report the non-looped position but the audio will be looped. Alternatively, snapshot the *wrapped* position to show the correct playhead inside the loop. Choose: snapshot the **wrapped** position (cleaner for the waveform) and disable `END` detection while looping.

**Relevant Context**
- [`src/deck.ts`](src/deck.ts) — `buildDeckSignal`, the `incPerSample` formula
- SPEC §6 — floored-mod loop design and the note about `el.mod` keeping the dividend's sign
- Elementary `el.floor`, `el.div`, `el.sub`, `el.mul`, `el.add` are all available in `@elemaudio/core`

**Status**: [ ] pending

---

### Sub-Task 3 — TEMPO knob in `DeckControls`

**Intent**
Expose the varispeed control to the user. The screenshots show a "TEMPO" knob in the
mixer strip between FILTER and VOL, displaying the current rate as a percentage (e.g.
`100%`, `75%`, `150%`). It is a `Knob` with `min=0.5`, `max=2.0`, `default=1.0`.

**Expected Outcomes**
- A TEMPO knob appears in each deck's mixer strip.
- Dragging it calls `deck.setTempo(value)`.
- The label below the knob shows the rate as `Math.round(value * 100) + '%'`.
- Double-clicking resets to `1.0` (handled by `Knob`'s existing reset behaviour if we pass `defaultValue`).

**Todo List**
1. In [`DeckControls.tsx`](src/components/DeckControls.tsx), add a `Knob` for TEMPO after the FILTER knob.
   - `value={state.tempo}`, `min={0.5}`, `max={2.0}`, `onChange={(v) => deck.setTempo(v)}`
   - `format={(v) => Math.round(v * 100) + '%'}`
2. Check the existing `Knob` component for a `defaultValue` prop (for double-click reset). If it does not exist, add it to `Knob.tsx` so double-click resets to `1.0`.

**Relevant Context**
- [`src/components/DeckControls.tsx`](src/components/DeckControls.tsx)
- [`src/components/Knob.tsx`](src/components/Knob.tsx)
- Phase 4 screenshot (feature1, feature3) — TEMPO knob visible in the mixer strip

**Status**: [ ] pending

---

### Sub-Task 4 — Cue and Loop transport buttons in `DeckPanel`

**Intent**
Add the transport controls for cue and loop beneath the existing play/pause row in
`DeckPanel`. The screenshots show:
- Row 1: **Set Cue** (green when cue is set) | **⏮ Cue** (active when cue exists) | "Cue: M:SS" label
- Row 2: **Loop In** | **Loop Out** | **⊙ Loop ON** (active/highlighted when looping) | "M:SS - M:SS" range label

These buttons call the new `UseDeck` callbacks from Sub-Task 1.

**Expected Outcomes**
- "Set Cue" stores the current playhead position. Its background turns green (active state) when a cue is stored, matching the screenshots.
- "⏮ Cue" seeks to the cue point; disabled when no cue is set.
- "Loop In" stamps `loopIn` at the current position.
- "Loop Out" stamps `loopOut` at the current position.
- "⊙ Loop ON" toggles looping; visually highlighted (outline/active class) when `loopActive` is true.
- Time labels update reactively from `deck.state` and `deck.position`.

**Todo List**
1. In [`DeckPanel.tsx`](src/components/DeckPanel.tsx), add a `.cue-row` `<div>` below `.transport` with the Set Cue + ⏮ Cue buttons and the cue time label.
2. Add a `.loop-row` `<div>` with Loop In, Loop Out, ⊙ Loop ON buttons and the loop range label.
3. Wire each button to the matching `deck` callback (`deck.setCue(deck.position)`, `deck.goCue()`, `deck.setLoopIn(deck.position)`, `deck.setLoopOut(deck.position)`, `deck.toggleLoop(deck.position)`).
4. Apply an `active` or `on` CSS class to "Set Cue" when `deck.state.cuePoint != null` and to "⊙ Loop ON" when `deck.state.loopActive`.
5. Format cue/loop time labels using the existing `fmt()` helper.

**Relevant Context**
- [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx)
- Phase 4 screenshots (feature2, feature3, feature4) — show exact button layout and labels
- [`src/index.css`](src/index.css) — existing button styles; may need `.active` variant

**Status**: [ ] pending

---

### Sub-Task 5 — Waveform markers (cue line, loop region, loop markers)

**Intent**
Extend `Waveform.tsx` to draw cue and loop markers on top of the cached waveform bitmap.
The screenshots show:
- A **yellow vertical line** at the cue position (labelled "CUE" near the top).
- A **green vertical line** at loop-in (labelled "IN") and a **red/orange vertical line** at loop-out (labelled "OUT").
- A **tinted overlay** (semi-transparent fill) covering the loop region between loop-in and loop-out.

These are drawn every frame on top of the blitted waveform bitmap, so they only require
passing a few extra props to the component.

**Expected Outcomes**
- When `cuePoint` is set, a yellow line + "CUE" label appears at that normalized position.
- When `loopIn` and/or `loopOut` are set, their marker lines appear.
- When `loopActive` is true, the loop region is tinted (semi-transparent cyan/teal fill).
- Markers move correctly with zoom/scroll (they are transformed via the same `windowFor` calculation that positions the playhead).
- No markers are drawn if the corresponding state is `null`.

**Todo List**
1. Extend `Waveform`'s `Props` interface to accept `cuePoint: number | null`, `loopIn: number | null`, `loopOut: number | null`, `loopActive: boolean`.
2. In the `draw` callback, after blitting the waveform and drawing the playhead, add:
   a. A helper `markerX(norm)` that maps a normalized position through the same `windowFor` math to a canvas X pixel.
   b. If `loopActive && loopIn != null && loopOut != null`: fill the region between `markerX(loopIn)` and `markerX(loopOut)` with a semi-transparent tint.
   c. Draw loop-in marker (green line + "IN" label) if `loopIn != null`.
   d. Draw loop-out marker (orange/red line + "OUT" label) if `loopOut != null`.
   e. Draw cue marker (yellow line + "CUE" label) if `cuePoint != null`.
3. Pass the new props from [`DeckPanel.tsx`](src/components/DeckPanel.tsx): `deck.state.cuePoint`, `deck.state.loopIn`, `deck.state.loopOut`, `deck.state.loopActive`.
4. Add any needed CSS for the marker label text (small, monospace, positioned near the top of the waveform).

**Relevant Context**
- [`src/components/Waveform.tsx`](src/components/Waveform.tsx) — existing `draw`, `windowFor`, `Props`
- [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx) — where `<Waveform>` is rendered
- Phase 4 screenshot (feature4) — shows exact marker colours and "IN", "OUT", "CUE" label placement

**Status**: [ ] pending

---

### Sub-Task 6 — CSS polish for new controls

**Intent**
Add minimal CSS to [`index.css`](src/index.css) so the new cue/loop rows and button
states look like the Phase 4 screenshots. This includes the active (green) state for
"Set Cue" and the highlighted state for "⊙ Loop ON".

**Expected Outcomes**
- `.cue-row` and `.loop-row` are flex rows with consistent spacing matching the rest of the deck layout.
- `.btn.active` or a `.btn-on` class turns the button background green (matching "Set Cue" in the screenshots when a cue is set).
- "⊙ Loop ON" when active shows a highlighted/outlined style.
- No regressions to existing Phase 3 styles.

**Todo List**
1. Add `.cue-row` and `.loop-row` layout rules (flex, gap, align-items).
2. Add a `.btn.active` rule with a green background (e.g. `#22c55e`) matching the screenshots.
3. Verify the existing `.btn` hover/disabled states still apply.

**Relevant Context**
- [`src/index.css`](src/index.css) — existing button, deck, and transport styles
- Phase 4 screenshots (feature2, feature3) — green "Set Cue" button and highlighted "⊙ Loop ON"

**Status**: [ ] pending

---

## Implementation Order

```
Sub-Task 1 (state/reducer)
    ↓
Sub-Task 2 (audio graph — loop wrap + varispeed confirms)
    ↓
Sub-Task 3 (TEMPO knob UI)
    ↓
Sub-Task 4 (Cue + Loop buttons in DeckPanel)
    ↓
Sub-Task 5 (Waveform markers)
    ↓
Sub-Task 6 (CSS)
```

Each sub-task builds on the previous one, but Sub-Tasks 3, 4, 5 and 6 can be merged
into a single implementation pass once Sub-Tasks 1 and 2 are solid, since they are
purely UI/rendering concerns.
