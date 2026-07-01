// useDeck — React state + transport for a single deck.
//
// Owns the reducer-backed DeckState (the serializable transport + mixer controls) plus
// two pieces of live, high-rate state that must NOT live in the reducer (they update
// ~30x/sec and would otherwise trigger graph re-renders): the playhead position and
// the meter level. Both arrive asynchronously from the audio graph's analysis events.

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { getRuntime } from './audio';
import { loadTrackToVFS } from './track';
import {
  DeckState,
  initialDeckState,
  METER_EVENT_SUFFIX,
  POS_EVENT_SUFFIX,
} from './deck';

type EqBand = 'eqLow' | 'eqMid' | 'eqHigh';

type Action =
  | { type: 'LOAD'; track: DeckState['track'] }
  | { type: 'PLAY' }
  | { type: 'PAUSE' }
  | { type: 'SEEK'; norm: number }
  | { type: 'END' }
  | { type: 'SET_VOLUME'; value: number }
  | { type: 'SET_EQ'; band: EqBand; value: number }
  | { type: 'SET_FILTER'; value: number }
  | { type: 'SET_TEMPO'; value: number }
  | { type: 'SET_CUE'; position: number }
  | { type: 'GO_CUE' }
  | { type: 'SET_LOOP_IN'; position: number }
  | { type: 'SET_LOOP_OUT'; position: number }
  | { type: 'TOGGLE_LOOP'; position: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function reducer(s: DeckState, a: Action): DeckState {
  switch (a.type) {
    case 'LOAD':
      // New track: stop, rewind, and bump seekGen so the transport accumulator resets.
      return {
        ...s,
        track: a.track,
        playing: false,
        baseNorm: 0,
        seekGen: s.seekGen + 1,
        tempo: 1,
        cuePoint: null,
        loopIn: null,
        loopOut: null,
        loopActive: false,
      };
    case 'PLAY':
      return s.track ? { ...s, playing: true } : s;
    case 'PAUSE':
      return { ...s, playing: false };
    case 'SEEK':
      return s.track ? { ...s, baseNorm: clamp01(a.norm), seekGen: s.seekGen + 1 } : s;
    case 'END':
      // Reached the end: stop and rewind to the start.
      return { ...s, playing: false, baseNorm: 0, seekGen: s.seekGen + 1 };
    case 'SET_VOLUME':
      return { ...s, volume: clamp01(a.value) };
    case 'SET_EQ':
      return { ...s, [a.band]: a.value };
    case 'SET_FILTER':
      return { ...s, filterCutoff: Math.max(-1, Math.min(1, a.value)) };
    case 'SET_TEMPO':
      return { ...s, tempo: Math.max(0.5, Math.min(2.0, a.value)) };
    case 'SET_CUE':
      return { ...s, cuePoint: clamp01(a.position) };
    case 'GO_CUE':
      if (s.cuePoint == null) return s;
      return { ...s, baseNorm: s.cuePoint, seekGen: s.seekGen + 1 };
    case 'SET_LOOP_IN':
      return { ...s, loopIn: clamp01(a.position) };
    case 'SET_LOOP_OUT':
      return { ...s, loopOut: clamp01(a.position) };
    case 'TOGGLE_LOOP': {
      const turningOff = s.loopActive;
      if (turningOff) {
        // Re-base the transport so playback continues from the current live position
        // (avoids a jump when the loop exit un-wraps the transport).
        return {
          ...s,
          loopActive: false,
          baseNorm: clamp01(a.position),
          seekGen: s.seekGen + 1,
        };
      }
      return { ...s, loopActive: true };
    }
    default:
      return s;
  }
}

export interface UseDeck {
  state: DeckState;
  position: number; // live normalized playhead 0..1
  level: number; // live meter level 0..1
  load: (file: File) => Promise<void>;
  togglePlay: () => void;
  seek: (norm: number) => void;
  setVolume: (value: number) => void;
  setEq: (band: EqBand, value: number) => void;
  setFilter: (value: number) => void;
  setTempo: (value: number) => void;
  setCue: (position: number) => void;
  goCue: () => void;
  setLoopIn: (position: number) => void;
  setLoopOut: (position: number) => void;
  toggleLoop: (position: number) => void;
}

export function useDeck(id: string, audioReady: boolean): UseDeck {
  const [state, dispatch] = useReducer(reducer, id, initialDeckState);
  const [position, setPosition] = useState(0);
  const [level, setLevel] = useState(0);

  // Refs so snapshot/loop handlers read live state without re-subscribing.
  const playingRef = useRef(state.playing);
  playingRef.current = state.playing;
  const loopActiveRef = useRef(state.loopActive);
  loopActiveRef.current = state.loopActive;

  // Route this deck's analysis events (playhead + meter) into local state.
  useEffect(() => {
    if (!audioReady) return;
    const rt = getRuntime();
    if (!rt) return;

    const posSource = `${id}${POS_EVENT_SUFFIX}`;
    const meterSource = `${id}${METER_EVENT_SUFFIX}`;

    const onSnapshot = (e: { source?: string; data: number }) => {
      if (e.source !== posSource) return;
      const p = clamp01(e.data);
      setPosition(p);
      // Skip end detection while looping — the loop wraps the audio, so the
      // position can momentarily read near 1.0 inside the graph without actually
      // reaching the end of the track.
      if (p >= 0.9999 && playingRef.current && !loopActiveRef.current) {
        dispatch({ type: 'END' });
      }
    };

    const onMeter = (e: { source?: string; min: number; max: number }) => {
      if (e.source !== meterSource) return;
      setLevel(clamp01(Math.max(Math.abs(e.min), Math.abs(e.max))));
    };

    rt.core.on('snapshot', onSnapshot);
    rt.core.on('meter', onMeter);
    return () => {
      rt.core.off('snapshot', onSnapshot);
      rt.core.off('meter', onMeter);
    };
  }, [id, audioReady]);

  const load = useCallback(
    async (file: File) => {
      const rt = getRuntime();
      if (!rt) return;
      const track = await loadTrackToVFS(rt, id, file);
      setPosition(0);
      dispatch({ type: 'LOAD', track });
    },
    [id],
  );

  const togglePlay = useCallback(() => {
    dispatch(playingRef.current ? { type: 'PAUSE' } : { type: 'PLAY' });
  }, []);

  const seek = useCallback((norm: number) => {
    setPosition(clamp01(norm));
    dispatch({ type: 'SEEK', norm });
  }, []);

  const setVolume = useCallback((value: number) => dispatch({ type: 'SET_VOLUME', value }), []);
  const setEq = useCallback((band: EqBand, value: number) => dispatch({ type: 'SET_EQ', band, value }), []);
  const setFilter = useCallback((value: number) => dispatch({ type: 'SET_FILTER', value }), []);
  const setTempo = useCallback((value: number) => dispatch({ type: 'SET_TEMPO', value }), []);

  // Position is passed in from the live playhead ref so the reducer can re-base correctly.
  const positionRef = useRef(0);
  positionRef.current = position;

  const setCue = useCallback((pos: number) => dispatch({ type: 'SET_CUE', position: pos }), []);
  const goCue = useCallback(() => dispatch({ type: 'GO_CUE' }), []);
  const setLoopIn = useCallback((pos: number) => dispatch({ type: 'SET_LOOP_IN', position: pos }), []);
  const setLoopOut = useCallback((pos: number) => dispatch({ type: 'SET_LOOP_OUT', position: pos }), []);
  const toggleLoop = useCallback(
    (pos: number) => dispatch({ type: 'TOGGLE_LOOP', position: pos }),
    [],
  );

  return {
    state,
    position,
    level,
    load,
    togglePlay,
    seek,
    setVolume,
    setEq,
    setFilter,
    setTempo,
    setCue,
    goCue,
    setLoopIn,
    setLoopOut,
    toggleLoop,
  };
}
