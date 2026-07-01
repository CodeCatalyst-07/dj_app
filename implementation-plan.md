# Phase 4 Implementation Plan — DeckFlow Web

---

## High-Level Overview

Phase 4 adds the "DJ feel" layer on top of the Phase 3 two-deck mixer. Three features
land together because they are tightly connected at the audio-graph and state level:

| Feature | User-visible change | Core mechanism |
|---|---|---|
| **Varispeed tempo** | TEMPO knob per deck in the mixer strip | `tempo` field already exists in `DeckState`; `buildDeckSignal` already multiplies `incPerSample` by it — the knob just lets the user change it |
| **Cue point** | Set Cue / ⏮ Cue buttons in each deck panel | New `cuePoint: number | null` field in state; a seek action tied to a button |
| **Manual loop** | Loop In / Loop Out / ⊙ Loop ON buttons | New `loopIn`, `loopOut`, `loopActive` fields; audio graph conditionally wraps the transport position using a floored-mod computed at audio rate inside Elementary nodes |
| **Waveform markers** | Yellow cue line, green IN line, orange OUT line, tinted loop region on the canvas | New props on `Waveform`; drawn each frame after the waveform bitmap blit |

### What already exists in Phase 3

The Phase 3 code was written with Phase 4 in mind:

- [`deck.ts`](src/deck.ts:33) — `DeckState.tempo` is already a field, always `1.0`, with a
  comment: *"varispeed arrives in P4"*.
- [`deck.ts`](src/deck.ts:122) — `buildDeckSignal` already computes
  `incPerSample = s.tempo / (totalFrames - 1)`, so changing `tempo` automatically
  varies the playback speed.
- [`Knob.tsx`](src/components/Knob.tsx:12) — already has a `defaultValue` prop and
  double-click-to-reset behaviour, so the TEMPO knob needs no changes to the component.

Every Phase 4 change is **additive**. A deck with `tempo = 1`, `cuePoint = null`,
`loopIn = null`, `loopOut = null`, and `loopActive = false` behaves identically to
Phase 3.

### Files touched

| File | Change |
|---|---|
| [`src/deck.ts`](src/deck.ts) | Add 4 new fields to `DeckState` + `initialDeckState`; extend `buildDeckSignal` with loop-wrap branch |
| [`src/useDeck.ts`](src/useDeck.ts) | Add 6 new `Action` types + reducer cases + 6 new callbacks in `UseDeck` |
| [`src/components/DeckControls.tsx`](src/components/DeckControls.tsx) | Add TEMPO `Knob` |
| [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx) | Add cue row and loop row with buttons and time labels |
| [`src/components/Waveform.tsx`](src/components/Waveform.tsx) | Add 4 new props; draw markers in the `draw` callback |
| [`src/index.css`](src/index.css) | Add `.cue-row`, `.loop-row`, `.btn.active` styles |

### Implementation order

```
1. State layer  (deck.ts + useDeck.ts)
       ↓
2. Audio graph  (deck.ts — loop-wrap branch)
       ↓
3. UI controls  (DeckControls.tsx + DeckPanel.tsx)
       ↓
4. Waveform markers  (Waveform.tsx)
       ↓
5. CSS          (index.css)
```

Steps 3–5 are pure UI and can be merged into one implementation pass once steps 1–2 are
solid.

---

## Feature 1 — Varispeed Tempo

### What it does

A TEMPO knob in each deck's mixer strip lets the user speed up or slow down a track
between 50 % and 200 % of its original speed. Because this is varispeed (no
time-stretching), pitch moves with tempo — as noted in the spec. The knob displays the
current rate as a percentage and double-clicks to reset to 100 %.

### How it works (audio)

The transport increment is already parameterised by `tempo`:

```
incPerSample = tempo / (totalFrames - 1)
```

When `tempo = 1.0` the deck plays at normal speed. When `tempo = 1.5` the increment per
sample is 50 % larger, so the `el.accum` transport advances faster and the `el.table`
read position moves through the buffer 1.5× as fast. No other graph changes are needed.

### State changes — [`src/deck.ts`](src/deck.ts) and [`src/useDeck.ts`](src/useDeck.ts)

`tempo` already lives in `DeckState` and defaults to `1`. One new reducer action and one
new callback are needed:

- **Action** `SET_TEMPO { value: number }` — clamps value to `[0.5, 2.0]` and stores it
  in `tempo`.
- **Callback** `setTempo(value: number)` — dispatches `SET_TEMPO`.

The `LOAD` reducer case already resets `tempo` to `1` when a new track loads.

### UI change — [`src/components/DeckControls.tsx`](src/components/DeckControls.tsx)

Add one `Knob` after the FILTER knob in the mixer strip:

```
<Knob
  label="TEMPO"
  value={state.tempo}
  min={0.5}
  max={2.0}
  defaultValue={1}
  onChange={deck.setTempo}
  format={(v) => Math.round(v * 100) + '%'}
/>
```

The existing `Knob` component already supports `defaultValue` (double-click resets to
it), so no change to [`Knob.tsx`](src/components/Knob.tsx) is needed.

One subtlety: `Knob` currently rounds values to 1 decimal place
(`Math.round(next * 10) / 10`). For a `[0.5, 2.0]` range with 150 px full sweep this
gives 15 usable steps of 0.1 — coarse but sufficient for a teaching build. No change to
`Knob`'s drag math is required.

### Verification

Loading a track, dragging the TEMPO knob to `150%`, then pressing Play should produce
audibly faster (higher-pitched) playback. Dragging to `75%` should slow it down. Double-
clicking should snap back to `100%`.

---

## Feature 2 — In-Mix Cue Point

### What it does

The user can stamp a **cue point** at any moment during playback or while paused.
Pressing "Set Cue" saves the current playhead position. Pressing "⏮ Cue" jumps back to
it instantly (a seek). The cue point persists until a new one is set or a new track is
loaded. A yellow vertical line labelled "CUE" appears on the waveform at the cue
position.

### State changes — [`src/deck.ts`](src/deck.ts) and [`src/useDeck.ts`](src/useDeck.ts)

One new field in `DeckState`:

```ts
cuePoint: number | null;   // normalized [0..1]; null until the user sets one
```

`initialDeckState` sets it to `null`. The `LOAD` reducer case resets it to `null` when
a new track loads.

Two new reducer actions:

| Action | Payload | What the reducer does |
|---|---|---|
| `SET_CUE` | `{ norm: number }` | Stores `norm` as `cuePoint` |
| `GO_CUE` | — | If `cuePoint != null`, seeks to it: sets `baseNorm = cuePoint`, bumps `seekGen` |

Two new callbacks in `UseDeck`:

- `setCue(norm: number)` — dispatches `SET_CUE` with the current live position.
- `goCue()` — dispatches `GO_CUE`.

### Audio graph — [`src/deck.ts`](src/deck.ts)

No audio graph changes. A cue point is just a seek — it uses the existing `seekGen` /
`baseNorm` mechanism already in `buildDeckSignal`.

### UI change — [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx)

Add a `.cue-row` div below the existing `.transport` row:

```
[ Set Cue ]  [ ⏮ Cue ]   Cue: 0:04
```

- **Set Cue** — calls `deck.setCue(deck.position)`. Gets the `.btn.active` class
  (green background) when `deck.state.cuePoint != null`.
- **⏮ Cue** — calls `deck.goCue()`. Disabled when `deck.state.cuePoint == null`.
- Label — `"Cue: " + fmt(cuePoint * track.duration)` when set; hidden otherwise.

### Waveform marker — [`src/components/Waveform.tsx`](src/components/Waveform.tsx)

New prop: `cuePoint: number | null`.

In the `draw` callback, after the playhead line:

```
if cuePoint != null:
  x = markerX(cuePoint)
  draw vertical line in yellow (#facc15) at x, full canvas height
  draw small "CUE" label in yellow near the top of the canvas at x
```

`markerX` is a small helper that applies the same `windowFor` math as the playhead:

```ts
const markerX = (norm: number) => ((norm * total - start) / win) * cssW;
```

---

## Feature 3 — Manual Loop

### What it does

The user marks a **loop in** point and a **loop out** point by pressing buttons at the
desired moments. Pressing "⊙ Loop ON" activates looping: the transport wraps back to
the loop-in position the instant it would pass the loop-out position. The loop region
is shaded on the waveform with green IN and orange OUT marker lines.

Pressing "⊙ Loop ON" a second time deactivates the loop. Playback continues from the
current position rather than jumping (the transport is re-based in JS at the moment of
deactivation).

### State changes — [`src/deck.ts`](src/deck.ts) and [`src/useDeck.ts`](src/useDeck.ts)

Three new fields in `DeckState`:

```ts
loopIn:     number | null;  // normalized [0..1]
loopOut:    number | null;  // normalized [0..1]
loopActive: boolean;
```

All default to `null` / `false`. The `LOAD` reducer case resets all three.

Four new reducer actions:

| Action | Payload | What the reducer does |
|---|---|---|
| `SET_LOOP_IN` | `{ norm: number }` | Stores `norm` as `loopIn` |
| `SET_LOOP_OUT` | `{ norm: number }` | Stores `norm` as `loopOut` |
| `TOGGLE_LOOP` | `{ norm: number }` | Flips `loopActive`; on deactivation re-bases transport to `norm` (bumps `seekGen`, sets `baseNorm = norm`) so playback continues from where it is |
| — | — | `END` detection in `useDeck` must also check `!state.loopActive` before dispatching `END` (a looping deck never naturally ends) |

Four new callbacks in `UseDeck`:

- `setLoopIn(norm: number)` — dispatches `SET_LOOP_IN`.
- `setLoopOut(norm: number)` — dispatches `SET_LOOP_OUT`.
- `toggleLoop(norm: number)` — dispatches `TOGGLE_LOOP`.

### Audio graph — [`src/deck.ts`](src/deck.ts) — the core change

This is the most technically significant change in Phase 4. When `loopActive` is true
and both `loopIn` and `loopOut` are set, the raw transport `position` must be wrapped at
**audio rate** inside the Elementary graph — not in JS, because JS runs at control rate
and would introduce clicks every ~20 ms.

The spec (§6) prescribes a **floored modulo** because `el.mod` in Elementary is `fmod`,
which keeps the dividend's sign and gives wrong results for negative offsets:

```
loopLen  = loopOut - loopIn            // a JS scalar
offset   = position - loopIn           // el.sub
floored  = floor(offset / loopLen)     // el.floor(el.div(...))
wrapped  = loopIn + offset - loopLen * floored   // el.add / el.sub / el.mul
```

In Elementary node form:

```ts
const liConst  = el.const({ key: `${id}_loopIn`,  value: s.loopIn  });
const lenConst = el.const({ key: `${id}_loopLen`, value: s.loopOut - s.loopIn });
const offset   = el.sub(position, liConst);
const tablePos = el.add(liConst, el.sub(offset, el.mul(lenConst, el.floor(el.div(offset, lenConst)))));
```

The graph shape differs structurally between the looping and non-looping cases (`tablePos`
vs the raw `position` node), so the Elementary diff will rebuild the subgraph when
`loopActive` toggles. This is expected and correct — the accumulator state is preserved
in the `el.accum` node, which is upstream of the wrap.

**Snapshot position:** When looping is active, `el.snapshot` should report `tablePos`
(the wrapped position), not the raw accumulator position, so the waveform playhead stays
inside the loop region visually. `END` detection in `useDeck` should be skipped when
`state.loopActive` is true (the snapshot handler checks this via `playingRef`).

Keyed consts (`${id}_loopIn`, `${id}_loopLen`) ensure Elementary can update their values
without a full graph rebuild when the user moves the loop boundaries while looping.

### UI change — [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx)

Add a `.loop-row` div below the `.cue-row`:

```
[ Loop In ]  [ Loop Out ]  [ ⊙ Loop ON ]   0:21 - 0:42
```

- **Loop In** — calls `deck.setLoopIn(deck.position)`. No toggle state.
- **Loop Out** — calls `deck.setLoopOut(deck.position)`. No toggle state.
- **⊙ Loop ON** — calls `deck.toggleLoop(deck.position)`. Gets the `.btn.active` class
  when `deck.state.loopActive` is true.
- Range label — shown when `loopIn` and `loopOut` are both set:
  `fmt(loopIn * duration) + " - " + fmt(loopOut * duration)`.

---

## Feature 4 — Waveform Markers

### What it does

Visual feedback for all Phase 4 state is painted directly onto the waveform canvas.
All markers respect the zoom/scroll window so they stay in the correct visual position
as the user zooms in.

| Marker | Colour | Condition |
|---|---|---|
| Loop region fill | Semi-transparent cyan `rgba(76,194,255,0.15)` | `loopActive && loopIn != null && loopOut != null` |
| Loop-in line + "IN" label | Green `#4ade80` | `loopIn != null` |
| Loop-out line + "OUT" label | Orange `#fb923c` | `loopOut != null` |
| Cue line + "CUE" label | Yellow `#facc15` | `cuePoint != null` |

The loop region fill is drawn first (underneath the marker lines); all markers are drawn
after the existing playhead line so the playhead always sits on top.

### Props change — [`src/components/Waveform.tsx`](src/components/Waveform.tsx)

Extend the `Props` interface:

```ts
cuePoint:   number | null;
loopIn:     number | null;
loopOut:    number | null;
loopActive: boolean;
```

These are also added to the `useCallback` dependency array of `draw` so React
re-draws the canvas whenever any marker position changes.

### Draw logic

A private helper converts any normalized `[0..1]` position to a canvas X pixel using
the same `windowFor` calculation already used for the playhead:

```ts
const markerX = (norm: number): number =>
  ((norm * total - start) / win) * cssW;
```

The `draw` callback gains the following block, inserted **after** the waveform blit and
**before** returning:

```
1. If loopActive && loopIn != null && loopOut != null:
     ctx.fillStyle = 'rgba(76,194,255,0.15)'
     ctx.fillRect(markerX(loopIn), 0, markerX(loopOut) - markerX(loopIn), cssH)

2. For each marker in [loopIn/green/"IN", loopOut/orange/"OUT", cuePoint/yellow/"CUE"]:
     if value != null:
       const x = markerX(value)
       ctx.strokeStyle = colour; ctx.lineWidth = 1.5
       ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH); ctx.stroke()
       ctx.fillStyle = colour; ctx.font = 'bold 9px monospace'
       ctx.fillText(label, x + 2, 10)   // top-left of the canvas, just right of the line
```

Markers that fall outside the visible window (i.e. `markerX` < 0 or > `cssW`) are
naturally clipped by the canvas.

### Prop wiring — [`src/components/DeckPanel.tsx`](src/components/DeckPanel.tsx)

The `<Waveform>` call gains four new props:

```tsx
<Waveform
  peaks={track?.peaks ?? null}
  position={deck.position}
  onSeek={deck.seek}
  cuePoint={deck.state.cuePoint}
  loopIn={deck.state.loopIn}
  loopOut={deck.state.loopOut}
  loopActive={deck.state.loopActive}
/>
```

---

## CSS Changes — [`src/index.css`](src/index.css)

Three additions, all minimal:

### `.cue-row` and `.loop-row`

```css
.cue-row,
.loop-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.4rem;
}
```

### `.btn.active` — green button state

Used by "Set Cue" (when a cue is stored) and "⊙ Loop ON" (when looping is on):

```css
.btn.active {
  background: #22c55e;
}
```

The existing `.btn:hover { filter: brightness(1.1) }` and
`.btn:disabled { opacity: 0.6 }` rules continue to apply on top of this colour, so no
interaction state regressions.

---

## Sub-Task Checklist

| # | Scope | Files | Status |
|---|---|---|---|
| 1 | State layer — new `DeckState` fields + `initialDeckState` | `deck.ts` | [ ] pending |
| 2 | Reducer layer — new actions + cases + `UseDeck` callbacks | `useDeck.ts` | [ ] pending |
| 3 | Audio graph — floored-mod loop wrap in `buildDeckSignal` | `deck.ts` | [ ] pending |
| 4 | TEMPO knob | `DeckControls.tsx` | [ ] pending |
| 5 | Cue buttons + loop buttons in DeckPanel | `DeckPanel.tsx` | [ ] pending |
| 6 | Waveform marker props + draw logic | `Waveform.tsx` | [ ] pending |
| 7 | CSS for new rows and active button state | `index.css` | [ ] pending |
