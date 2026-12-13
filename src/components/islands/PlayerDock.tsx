import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { formatDuration, type TrackItem } from '../../data/catalog';
import { broadcastPlayerState, onPlayRequest } from '../../lib/playerBus';

function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => legacyCopy(text));
  }
  return Promise.resolve(legacyCopy(text));
}

function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function PlayerDock() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [current, setCurrent] = useState<TrackItem | null>(null);
  const [queue, setQueue] = useState<TrackItem[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [playNote, setPlayNote] = useState('');

  useEffect(() => {
    try {
      const savedVol = localStorage.getItem('fp_player_vol');
      if (savedVol) {
        const v = Number(savedVol);
        if (!Number.isNaN(v) && v >= 0 && v <= 1) setVolume(v);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
    try {
      localStorage.setItem('fp_player_vol', String(volume));
    } catch {}
  }, [volume, muted]);

  useEffect(() => {
    broadcastPlayerState({ current, queue, isPlaying });
  }, [current, queue, isPlaying]);

  const startTrack = (track: TrackItem, nextQueue: TrackItem[]) => {
    setPlayNote('');
    setCurrent(track);
    setQueue(nextQueue);
    setCurrentTime(0);
    setDuration(track.duration || 0);

    const audio = audioRef.current;
    if (!audio) return;

    const isHttpOnHttps =
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      track.url.startsWith('http://');

    if (isHttpOnHttps) {
      audio.pause();
      setIsPlaying(false);
      setPlayNote('HTTP-поток заблокирован браузером на HTTPS — скопируйте ссылку в бумбокс/VLC.');
      return;
    }

    audio.src = track.url;
    audio.volume = muted ? 0 : volume;
    audio
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => {
        setIsPlaying(false);
        setPlayNote('Не удалось воспроизвести в браузере — скопируйте ссылку напрямую.');
      });

    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.addedBy || track.subtitle || 'FrontPoleMC Audio Deck',
      });
    }
  };

  useEffect(() => {
    return onPlayRequest(({ track, queue: nextQueue }) => {
      if (current && current.url === track.url && audioRef.current) {
        if (isPlaying) {
          audioRef.current.pause();
          setIsPlaying(false);
        } else {
          audioRef.current.play().then(() => setIsPlaying(true)).catch(() => {});
        }
        return;
      }
      startTrack(track, nextQueue);
    });
  }, [current, isPlaying, muted, volume]);

  // Global keyboard shortcuts (strictly ignoring inputs/textareas/selects)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!current || !audioRef.current) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (isPlaying) {
          audioRef.current.pause();
        } else {
          audioRef.current.play().catch(() => {});
        }
      } else if (e.code === 'ArrowRight' && current.sourceType !== 'radio') {
        audioRef.current.currentTime = Math.min(duration || 0, audioRef.current.currentTime + 5);
      } else if (e.code === 'ArrowLeft' && current.sourceType !== 'radio') {
        audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 5);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, isPlaying, duration]);

  const stepQueue = (delta: number) => {
    if (!current || queue.length < 2) return;
    const idx = queue.findIndex((t) => t.url === current.url);
    const nextIdx = (idx + delta + queue.length) % queue.length;
    startTrack(queue[nextIdx], queue);
  };

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio.play().then(() => setIsPlaying(true)).catch(() => {});
    }
  };

  const copyCurrent = () => {
    if (!current) return;
    copyToClipboard(current.url).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }
    });
  };

  const isLive = current?.sourceType === 'radio';

  return (
    <aside
      aria-label="Аудиоплеер"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--color-border-strong)] bg-[var(--color-surface-inset)]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
    >
      <audio
        ref={audioRef}
        preload="none"
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onError={() => {
          setIsPlaying(false);
          if (current) {
            setPlayNote('Поток недоступен в браузере (404 / CORS) — проверьте ссылку напрямую.');
          }
        }}
        onEnded={() => {
          if (queue.length > 1) {
            stepQueue(1);
          } else {
            setIsPlaying(false);
          }
        }}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-2.5 sm:px-6 lg:px-10">
        {playNote && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10 px-2.5 py-1 text-xs text-[var(--color-accent)]">
            <span>{playNote}</span>
            <button
              type="button"
              onClick={() => setPlayNote('')}
              aria-label="Скрыть уведомление"
              className="text-[var(--color-muted)] hover:text-[var(--color-ink)]"
            >
              ✕
            </button>
          </div>
        )}

        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_auto]">
          {/* Active track info */}
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                isPlaying
                  ? 'bg-[var(--color-signal)] led-live shadow-[0_0_8px_var(--color-signal)]'
                  : 'bg-[var(--color-border-strong)]'
              }`}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--color-ink)]">
                {current ? current.title : 'Дека готова'}
              </div>
              <div className="font-mono-num truncate text-[11px] text-[var(--color-muted)]">
                {current
                  ? `${current.format}${current.addedBy ? ` · @${current.addedBy}` : ''}${
                      isLive ? ' · LIVE' : ''
                    }`
                  : 'Нажмите ▶ на карточке'}
              </div>
            </div>
          </div>

          {/* Transport + scrubber */}
          <div className="flex items-center gap-1.5 md:flex-col md:gap-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => stepQueue(-1)}
                disabled={!current || queue.length < 2}
                aria-label="Предыдущий трек"
                className="grid h-8 w-8 place-items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink)] transition-colors hover:border-[var(--color-border-strong)] disabled:opacity-35"
              >
                <SkipBack className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={togglePlay}
                disabled={!current}
                aria-label={isPlaying ? 'Пауза' : 'Воспроизвести'}
                className="grid h-9 w-9 place-items-center rounded-lg bg-[var(--color-accent)] text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] disabled:opacity-35"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
              </button>
              <button
                type="button"
                onClick={() => stepQueue(1)}
                disabled={!current || queue.length < 2}
                aria-label="Следующий трек"
                className="grid h-8 w-8 place-items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-ink)] transition-colors hover:border-[var(--color-border-strong)] disabled:opacity-35"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
            </div>

            {!isLive && (
              <div className="hidden w-full items-center gap-2 md:flex">
                <span className="font-mono-num w-9 text-right text-[10px] text-[var(--color-muted)]">
                  {formatDuration(currentTime) || '0:00'}
                </span>
                <input
                  type="range"
                  aria-label="Позиция трека"
                  min={0}
                  max={duration || 100}
                  step={1}
                  value={Math.min(currentTime, duration || 100)}
                  disabled={!current || !duration}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setCurrentTime(val);
                    if (audioRef.current) audioRef.current.currentTime = val;
                  }}
                  className="deck-slider touch-none flex-1"
                />
                <span className="font-mono-num w-9 text-[10px] text-[var(--color-muted)]">
                  {formatDuration(duration) || '0:00'}
                </span>
              </div>
            )}
          </div>

          {/* Volume + quick copy */}
          <div className="hidden items-center gap-2.5 md:flex">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Включить звук' : 'Выключить звук'}
                className="text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                aria-label="Громкость"
                min={0}
                max={1}
                step={0.02}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  setMuted(false);
                  setVolume(Number(e.target.value));
                }}
                className="deck-slider touch-none w-20"
              />
            </div>

            <button
              type="button"
              onClick={copyCurrent}
              disabled={!current}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-35 ${
                copied
                  ? 'bg-[var(--color-signal)] text-[var(--color-accent-ink)]'
                  : 'border border-[var(--color-border-strong)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:border-[var(--color-accent)]'
              }`}
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Скопировано' : 'URL'}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
