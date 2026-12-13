import type { TrackItem } from '../data/catalog';

export interface PlayerState {
  current: TrackItem | null;
  queue: TrackItem[];
  isPlaying: boolean;
}

const EVENT_PLAY = 'fp:player:play';
const EVENT_STATE = 'fp:player:state';

declare global {
  interface Window {
    __fpPlayerState?: PlayerState;
  }
}

export function requestPlay(track: TrackItem, queue?: TrackItem[]) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(EVENT_PLAY, {
      detail: { track, queue: queue && queue.length ? queue : [track] },
    })
  );
}

export function broadcastPlayerState(state: PlayerState) {
  if (typeof window === 'undefined') return;
  window.__fpPlayerState = state;
  window.dispatchEvent(new CustomEvent(EVENT_STATE, { detail: state }));
}

export function getPlayerState(): PlayerState {
  if (typeof window === 'undefined') {
    return { current: null, queue: [], isPlaying: false };
  }
  return window.__fpPlayerState || { current: null, queue: [], isPlaying: false };
}

export function onPlayRequest(handler: (detail: { track: TrackItem; queue: TrackItem[] }) => void) {
  const fn = (e: Event) => handler((e as CustomEvent).detail);
  window.addEventListener(EVENT_PLAY, fn);
  return () => window.removeEventListener(EVENT_PLAY, fn);
}

export function onPlayerStateChange(handler: (state: PlayerState) => void) {
  const fn = (e: Event) => handler((e as CustomEvent).detail);
  window.addEventListener(EVENT_STATE, fn);
  return () => window.removeEventListener(EVENT_STATE, fn);
}
