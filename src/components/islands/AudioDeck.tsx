import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Disc3,
  ExternalLink,
  Link2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Share2,
  Star,
  Upload,
  User,
  Users,
  X,
  Globe,
} from 'lucide-react';
import {
  ARCHIVE_TRACKS,
  BASE_RAW,
  CATEGORY_MIXES,
  INITIAL_COMMUNITY_TRACKS,
  RADIO_STATIONS,
  WORKER_URL,
  formatBytes,
  formatDuration,
  type TrackItem,
} from '../../data/catalog';
import { getPlayerState, onPlayerStateChange, requestPlay } from '../../lib/playerBus';

type TabId = 'community' | 'saved' | 'radio' | 'archive';
type AddMode = 'import' | 'upload' | 'link';

const LS_SAVED = 'fp_saved_tracks_v2';
const LS_NICK = 'fp_player_nick_v1';
const LS_CACHE_COMMUNITY = 'fp_community_cache_v1';

function readJsonLS<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function normalizeDirectUrl(url: string): string {
  const trimmed = url.trim();
  const ghBlob = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
  if (ghBlob) {
    return `https://raw.githubusercontent.com/${ghBlob[1]}/${ghBlob[2]}/${ghBlob[3]}/${ghBlob[4]}`;
  }
  return trimmed;
}

function sourceBadgeLabel(sourceType: TrackItem['sourceType']): string {
  switch (sourceType) {
    case 'youtube':
      return 'YouTube';
    case 'import':
      return 'Импорт';
    case 'upload':
      return 'Файл';
    case 'radio':
      return 'LIVE';
    case 'direct':
      return 'Ссылка';
    case 'mix':
      return 'Сборник';
    default:
      return 'Архив';
  }
}

function formatDisplayUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === 'raw.githubusercontent.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      // /owner/repo/branch/... -> show ".../custom/file.mp3" or ".../smeshariki.mp3"
      const tail = parts.slice(3).join('/');
      if (tail) return `raw.github/…/${tail}`;
    }
    const clean = `${u.hostname}${u.pathname}`;
    return clean.length > 46 ? `${u.hostname}/…/${u.pathname.split('/').filter(Boolean).slice(-1)[0] || ''}` : clean;
  } catch {
    return url;
  }
}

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

const ALLOWED_UPLOAD_EXTS = new Set(['mp3', 'ogg', 'wav', 'm4a', 'aac']);
const MIME_TO_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
};

function stripAudioExt(name: string): string {
  return name.replace(/\.(mp3|ogg|wav|m4a|aac|mpeg|mpga)$/i, '');
}

function resolveUploadExt(file: File): string | null {
  const dotIdx = file.name.lastIndexOf('.');
  let ext = dotIdx > 0 ? file.name.slice(dotIdx + 1).toLowerCase() : '';
  if (ext === 'mpeg' || ext === 'mpga') ext = 'mp3';
  if (ALLOWED_UPLOAD_EXTS.has(ext)) return ext;
  return MIME_TO_EXT[(file.type || '').toLowerCase()] || null;
}

function sendXhrPost(
  url: string,
  body: string,
  contentType: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.timeout = 180_000;
    xhr.setRequestHeader('Content-Type', contentType);
    if (onProgress) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onProgress(ev.loaded, ev.total);
      };
    }
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText || '' });
    xhr.onerror = () => reject(new TypeError('Failed to fetch'));
    xhr.ontimeout = () =>
      reject(new Error('Превышено время ожидания загрузки (3 мин). Проверьте скорость интернета.'));
    xhr.onabort = () => reject(new Error('Загрузка была прервана.'));
    xhr.send(body);
  });
}

type WorkerProbeResult =
  | { reachable: false; streamV2: false }
  | { reachable: true; streamV2: boolean };

async function probeWorker(): Promise<WorkerProbeResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(`${WORKER_URL}/health?t=${Date.now()}`, { signal: ctrl.signal });
    if (res.ok) {
      try {
        const d = (await res.json()) as { uploadMode?: string };
        return { reachable: true, streamV2: d.uploadMode === 'stream-v2' };
      } catch {
        return { reachable: true, streamV2: false };
      }
    }
    // Any HTTP response (e.g. 405 from older Worker before /health existed) proves reachability
    return { reachable: res.status > 0, streamV2: false };
  } catch {
    return { reachable: false, streamV2: false };
  } finally {
    clearTimeout(timer);
  }
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
}

export default function AudioDeck() {
  const [community, setCommunity] = useState<TrackItem[]>(INITIAL_COMMUNITY_TRACKS);
  const [savedTracks, setSavedTracks] = useState<TrackItem[]>([]);
  const [nickname, setNickname] = useState('Игрок');
  const [editingNick, setEditingNick] = useState(false);

  const [tab, setTab] = useState<TabId>('community');
  const [search, setSearch] = useState('');
  const [archiveCat, setArchiveCat] = useState('all');

  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');
  const [copiedUrl, setCopiedUrl] = useState('');

  const [activeUrl, setActiveUrl] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);

  // Add Track Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [addMode, setAddMode] = useState<AddMode>('import');

  // Share/Import saved list modal
  const [shareOpen, setShareOpen] = useState(false);
  const [importCode, setImportCode] = useState('');
  const [shareNote, setShareNote] = useState('');

  // Import (YouTube/SC) form state
  const [impUrl, setImpUrl] = useState('');
  const [impName, setImpName] = useState('');
  const [impFmt, setImpFmt] = useState<'mp3' | 'ogg'>('mp3');
  const [impBusy, setImpBusy] = useState(false);
  const [impStatus, setImpStatus] = useState<{ text: string; err?: boolean; logUrl?: string } | null>(null);

  // Upload MP3/OGG form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [upFile, setUpFile] = useState<File | null>(null);
  const [upTitle, setUpTitle] = useState('');
  const [upBusy, setUpBusy] = useState(false);
  const [upStatus, setUpStatus] = useState<{ text: string; err?: boolean; progress?: number } | null>(null);

  // Direct link / Radio form state
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkType, setLinkType] = useState<'direct' | 'radio'>('direct');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkStatus, setLinkStatus] = useState<{ text: string; err?: boolean } | null>(null);

  // Hydrate persisted player preferences & cached community tracks
  useEffect(() => {
    const storedSaved = readJsonLS<TrackItem[]>(LS_SAVED, []);
    setSavedTracks(storedSaved);

    const storedNick = localStorage.getItem(LS_NICK);
    if (storedNick && storedNick.trim()) setNickname(storedNick.trim());

    const cachedComm = readJsonLS<TrackItem[]>(LS_CACHE_COMMUNITY, []);
    if (cachedComm.length > INITIAL_COMMUNITY_TRACKS.length) {
      setCommunity(cachedComm);
    }

    const pState = getPlayerState();
    setActiveUrl(pState.current?.url || '');
    setIsPlaying(pState.isPlaying);

    return onPlayerStateChange((st) => {
      setActiveUrl(st.current?.url || '');
      setIsPlaying(st.isPlaying);
    });
  }, []);

  const persistSaved = useCallback((next: TrackItem[]) => {
    setSavedTracks(next);
    try {
      localStorage.setItem(LS_SAVED, JSON.stringify(next));
    } catch {}
  }, []);

  const saveNick = (val: string) => {
    const clean = val.trim().slice(0, 28) || 'Игрок';
    setNickname(clean);
    setEditingNick(false);
    try {
      localStorage.setItem(LS_NICK, clean);
    } catch {}
  };

  // Fetch fresh community.json (Worker /community has zero 60 req/hr limit & zero CDN cache delay;
  // fallback to raw.githubusercontent.com if Worker hasn't been updated with /community yet)
  const fetchCommunity = useCallback(async (showSpinner = false) => {
    if (showSpinner) setSyncing(true);
    try {
      let tracks: TrackItem[] | null = null;

      try {
        const wRes = await fetch(`${WORKER_URL}/community?t=${Date.now()}`);
        if (wRes.ok) {
          const wDoc = await wRes.json();
          if (Array.isArray(wDoc.tracks)) tracks = wDoc.tracks;
        }
      } catch {}

      if (!tracks) {
        const rRes = await fetch(`${BASE_RAW}/community.json?t=${Date.now()}`);
        if (rRes.ok) {
          const rDoc = await rRes.json();
          if (Array.isArray(rDoc.tracks)) tracks = rDoc.tracks;
        }
      }

      if (tracks) {
        setCommunity(tracks);
        try {
          localStorage.setItem(LS_CACHE_COMMUNITY, JSON.stringify(tracks));
        } catch {}
        setSyncNote(`Обновлено · ${tracks.length} шт.`);
      }
    } catch {
      setSyncNote('Офлайн-кэш');
    } finally {
      if (showSpinner) setSyncing(false);
    }
  }, []);

  useEffect(() => {
    fetchCommunity(false);
  }, [fetchCommunity]);

  // Close modals on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false);
        setShareOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const savedUrlSet = useMemo(() => new Set(savedTracks.map((t) => t.url)), [savedTracks]);

  const toggleSave = (track: TrackItem) => {
    if (savedUrlSet.has(track.url)) {
      persistSaved(savedTracks.filter((t) => t.url !== track.url));
    } else {
      persistSaved([track, ...savedTracks]);
    }
  };

  const ensureSaved = (track: TrackItem) => {
    if (!savedUrlSet.has(track.url)) {
      persistSaved([track, ...savedTracks]);
    }
  };

  const copyUrl = (url: string) => {
    copyToClipboard(url).then((ok) => {
      if (ok) {
        setCopiedUrl(url);
        setTimeout(() => setCopiedUrl((cur) => (cur === url ? '' : cur)), 1500);
      }
    });
  };

  // Merge community radio streams into Radio tab + keep community non-radio in Community tab
  const allRadios = useMemo(() => {
    const communityRadios = community.filter((t) => t.sourceType === 'radio');
    const seen = new Set<string>();
    return [...communityRadios, ...RADIO_STATIONS].filter((r) => {
      if (seen.has(r.url)) return false;
      seen.add(r.url);
      return true;
    });
  }, [community]);

  const archiveCategories = useMemo(
    () => Array.from(new Set(ARCHIVE_TRACKS.map((t) => t.category || 'Прочее'))),
    []
  );

  const visibleTracks = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list: TrackItem[] = [];
    if (tab === 'community') list = community;
    else if (tab === 'saved') list = savedTracks;
    else if (tab === 'radio') list = allRadios;
    else if (tab === 'archive') {
      list =
        archiveCat === 'all'
          ? ARCHIVE_TRACKS
          : ARCHIVE_TRACKS.filter((t) => t.category === archiveCat);
    }

    if (!q) return list;
    return list.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.addedBy || '').toLowerCase().includes(q) ||
        (t.subtitle || '').toLowerCase().includes(q) ||
        t.url.toLowerCase().includes(q)
    );
  }, [tab, community, savedTracks, allRadios, archiveCat, search]);

  // Handler: YouTube / SoundCloud / VK import via Worker -> GitHub Actions
  const handleImport = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const url = impUrl.trim();
    if (!url) return;

    setImpBusy(true);
    setImpStatus({ text: 'Отправляю задачу на сервер импорта...' });

    try {
      const startedAt = Date.now() - 6000;
      const res = await fetch(WORKER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          filename: impName.trim(),
          format: impFmt,
          addedBy: nickname,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Ошибка сервера (${res.status}): ${errBody.slice(0, 160)}`);
      }

      setImpStatus({ text: 'Скачиваю и конвертирую трек (обычно 30–50 сек)...' });

      for (let i = 0; i < 35; i++) {
        await new Promise((r) => setTimeout(r, 3500));
        const stRes = await fetch(`${WORKER_URL}/status?t=${Date.now()}`);
        if (!stRes.ok) continue;
        const stData = await stRes.json();
        const run = (stData.workflow_runs || []).find(
          (r: { created_at: string }) => new Date(r.created_at).getTime() >= startedAt
        );
        if (!run) continue;

        if (run.status === 'completed') {
          if (run.conclusion === 'success') {
            await fetchCommunity(true);
            setImpStatus({
              text: 'Готово! Трек сохранён в общую базу игроков и доступен для всех.',
            });
            setImpUrl('');
            setImpName('');
            setTab('community');
          } else {
            setImpStatus({
              text: `Не удалось скачать (${run.conclusion}) — возможен DRM (SoundCloud Go+) или блок YouTube.`,
              err: true,
              logUrl: run.html_url,
            });
          }
          break;
        } else {
          setImpStatus({ text: `Обработка на сервере (${run.status})...` });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Сетевая ошибка при импорте';
      const isNet = /failed to fetch|networkerror|load failed/i.test(msg);
      setImpStatus({
        text: isNet
          ? 'Нет связи с сервером импорта (workers.dev может быть ограничен провайдером). Включите VPN / Zapret и повторите.'
          : msg,
        err: true,
      });
    } finally {
      setImpBusy(false);
    }
  };

  // Handler: Upload MP3 / OGG file via zero-copy streaming Worker (/upload-stream) with progress & retry
  const handleUpload = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!upFile) return;

    if (upFile.size === 0) {
      setUpStatus({ text: 'Выбранный файл пустой (0 байт).', err: true });
      return;
    }

    if (upFile.size > 30 * 1024 * 1024) {
      setUpStatus({ text: 'Файл превышает лимит 30 МБ для бумбокса.', err: true });
      return;
    }

    const ext = resolveUploadExt(upFile);
    if (!ext) {
      setUpStatus({
        text: 'Неподдерживаемый формат файла. Разрешены: .mp3, .ogg, .wav, .m4a, .aac.',
        err: true,
      });
      return;
    }

    setUpBusy(true);
    setUpStatus({ text: 'Проверяю связь с сервером загрузки...', progress: 0 });

    try {
      const probe = await probeWorker();
      if (!probe.reachable) {
        setUpStatus({
          text: 'Нет связи с сервером загрузки (workers.dev заблокирован провайдером или обрыв сети). Включите VPN / Zapret и повторите, либо добавьте трек через «Прямой URL».',
          err: true,
        });
        return;
      }

      setUpStatus({ text: 'Читаю файл...', progress: 0 });

      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const str = String(reader.result || '');
          const comma = str.indexOf(',');
          resolve(comma >= 0 ? str.slice(comma + 1) : str);
        };
        reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
        reader.readAsDataURL(upFile);
      });

      if (!contentBase64) {
        throw new Error('Не удалось закодировать файл');
      }

      const cleanTitle = upTitle.trim() || stripAudioExt(upFile.name);
      const filename = `${stripAudioExt(cleanTitle) || 'track'}.${ext}`;
      const sizeMb = (upFile.size / (1024 * 1024)).toFixed(1);

      const qs = new URLSearchParams({
        filename,
        title: cleanTitle,
        addedBy: nickname,
        len: String(contentBase64.length),
        size: String(upFile.size),
      });
      const useStream = probe.streamV2;
      const targetUrl = useStream
        ? `${WORKER_URL}/upload-stream?${qs.toString()}`
        : `${WORKER_URL}/upload`;
      const targetType = useStream ? 'text/plain' : 'application/json';
      const targetBody = useStream
        ? contentBase64
        : JSON.stringify({ filename, title: cleanTitle, addedBy: nickname, contentBase64 });

      let resp: { status: number; text: string } | null = null;
      let lastErr: unknown = null;

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          if (attempt > 1) {
            setUpStatus({ text: `Сбой передачи, повторяю отправку (попытка ${attempt}/2)...`, progress: 0 });
            await new Promise((r) => setTimeout(r, 1500));
          } else {
            setUpStatus({ text: `Отправляю файл (${sizeMb} МБ)...`, progress: 1 });
          }

          const out = await sendXhrPost(targetUrl, targetBody, targetType, (loaded, total) => {
            const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
            if (pct >= 100) {
              setUpStatus({ text: 'Файл передан, сохраняю в общую базу GitHub...', progress: 100 });
            } else {
              const sentMb = ((upFile.size * (loaded / total)) / (1024 * 1024)).toFixed(1);
              setUpStatus({ text: `Загрузка: ${pct}% (${sentMb} / ${sizeMb} МБ)...`, progress: pct });
            }
          });

          // Retry once on transient 502/503/504/429
          if ((out.status === 502 || out.status === 503 || out.status === 504 || out.status === 429) && attempt < 2) {
            lastErr = new Error(`Временная ошибка сервера (${out.status})`);
            continue;
          }

          resp = out;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt >= 2) throw err;
        }
      }

      if (!resp) {
        throw (lastErr instanceof Error ? lastErr : new Error('Failed to fetch'));
      }

      let data: { error?: string; url?: string; track?: TrackItem } = {};
      try { data = JSON.parse(resp.text); } catch {}
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(data.error || `Ошибка загрузки (${resp.status})`);
      }

      const newTrack: TrackItem = data.track || {
        id: `fp_${Date.now().toString(36)}`,
        title: cleanTitle,
        url: data.url || '',
        format: ext.toUpperCase(),
        sourceType: 'upload',
        sizeBytes: upFile.size,
        addedBy: nickname,
        addedAt: new Date().toISOString(),
      };

      setCommunity((prev) => {
        const next = [newTrack, ...prev.filter((t) => t.url !== newTrack.url)];
        try {
          localStorage.setItem(LS_CACHE_COMMUNITY, JSON.stringify(next));
        } catch {}
        return next;
      });
      ensureSaved(newTrack);
      copyUrl(newTrack.url);

      setUpStatus({ text: 'Загружено! Прямая ссылка скопирована и трек добавлен в «★ Мои».' });
      setUpFile(null);
      setUpTitle('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setTab('community');
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Ошибка загрузки файла';
      const isNetworkErr = /failed to fetch|networkerror|load failed/i.test(rawMsg);
      if (isNetworkErr) {
        const afterProbe = await probeWorker();
        setUpStatus({
          text: afterProbe.reachable
            ? 'Соединение оборвалось во время отправки файла (нестабильный канал или ограничение провайдера). Повторите попытку, уменьшите размер/битрейт файла или включите VPN / Zapret.'
            : 'Нет связи с сервером загрузки (workers.dev заблокирован провайдером или обрыв сети). Включите VPN / Zapret и повторите, либо добавьте трек через «Прямой URL».',
          err: true,
        });
      } else {
        setUpStatus({ text: rawMsg, err: true });
      }
    } finally {
      setUpBusy(false);
    }
  };

  // Handler: Add direct link / radio to shared community.json
  const handleAddLink = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const title = linkTitle.trim();
    const url = normalizeDirectUrl(linkUrl);
    if (!title || !/^https?:\/\/.+/.test(url)) {
      setLinkStatus({ text: 'Введите название и корректную http/https ссылку.', err: true });
      return;
    }

    setLinkBusy(true);
    setLinkStatus({ text: 'Сохраняю ссылку в общую базу игроков...' });

    try {
      const res = await fetch(`${WORKER_URL}/add-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          url,
          sourceType: linkType,
          addedBy: nickname,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const newTrack: TrackItem = data.track;
        setCommunity((prev) => {
          const next = [newTrack, ...prev.filter((t) => t.url !== newTrack.url)];
          try {
            localStorage.setItem(LS_CACHE_COMMUNITY, JSON.stringify(next));
          } catch {}
          return next;
        });
        ensureSaved(newTrack);
        setLinkStatus({ text: 'Ссылка сохранена в общую базу и закреплена в «★ Мои»!' });
      } else {
        // Fallback if Worker hasn't been updated with /add-link yet: save to personal shelf
        const extMatch = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
        const fallbackTrack: TrackItem = {
          id: `local_${Date.now().toString(36)}`,
          title,
          url,
          format: extMatch ? extMatch[1].toUpperCase() : linkType === 'radio' ? 'LIVE' : 'STREAM',
          sourceType: linkType,
          addedBy: nickname,
          addedAt: new Date().toISOString(),
        };
        ensureSaved(fallbackTrack);
        setLinkStatus({
          text: 'Сохранено локально в «★ Мои» (обновите worker/index.js в Cloudflare, чтобы ссылки сохранялись для всех).',
        });
      }

      setLinkTitle('');
      setLinkUrl('');
      setTab(linkType === 'radio' ? 'radio' : 'community');
    } catch {
      setLinkStatus({ text: 'Не удалось связаться с сервером.', err: true });
    } finally {
      setLinkBusy(false);
    }
  };

  // Export/Import personal "★ Мои" share code
  const exportSavedCode = () => {
    const compact = savedTracks.map((t) => ({
      t: t.title,
      u: t.url,
      f: t.format,
      s: t.sourceType,
      a: t.addedBy || '',
    }));
    const bytes = new TextEncoder().encode(JSON.stringify(compact));
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    const code = 'FP1:' + btoa(bin);
    navigator.clipboard.writeText(code).then(() => {
      setShareNote(`Код подборки (${savedTracks.length} треков) скопирован в буфер!`);
    });
  };

  const applyImportCode = () => {
    const raw = importCode.trim();
    if (!raw.startsWith('FP1:')) {
      setShareNote('Неверный формат кода (должен начинаться с FP1:).');
      return;
    }
    try {
      const bin = atob(raw.slice(4));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const arr = JSON.parse(new TextDecoder().decode(bytes)) as Array<{
        t: string;
        u: string;
        f?: string;
        s?: TrackItem['sourceType'];
        a?: string;
      }>;
      const incoming: TrackItem[] = arr
        .filter((x) => x.t && x.u && /^https?:\/\//.test(x.u))
        .map((x, idx) => ({
          id: `imp_${Date.now().toString(36)}_${idx}`,
          title: x.t,
          url: x.u,
          format: x.f || 'MP3',
          sourceType: x.s || 'direct',
          addedBy: x.a || undefined,
        }));
      const merged = [...savedTracks];
      const existing = new Set(merged.map((m) => m.url));
      let added = 0;
      for (const item of incoming) {
        if (!existing.has(item.url)) {
          merged.unshift(item);
          existing.add(item.url);
          added++;
        }
      }
      persistSaved(merged);
      setImportCode('');
      setShareNote(`Добавлено ${added} треков в «★ Мои»!`);
    } catch {
      setShareNote('Ошибка чтения кода — проверьте, что он скопирован целиком.');
    }
  };

  return (
    <div className="space-y-8">
      {/* Studio Hero Strip */}
      <section className="flex flex-col justify-between gap-5 border-b border-[var(--color-border)] pb-7 lg:flex-row lg:items-end">
        <div className="max-w-2xl space-y-2.5">
          <div className="font-mono-num inline-flex items-center gap-2 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-1 text-[11px] text-[var(--color-muted)]">
            <span className="h-2 w-2 rounded-full bg-[var(--color-signal)] led-live" />
            <span>BOOMBOX READY · ПРЯМЫЕ .MP3 / .OGG ДО 30 МБ</span>
          </div>
          <h1 className="font-display text-[clamp(1.65rem,4vw,2.75rem)] leading-[1.05] font-bold tracking-[-0.03em] text-[var(--color-ink)]">
            Аудио-дека FrontPoleMC
          </h1>
          <p className="max-w-[60ch] text-sm leading-relaxed text-[var(--color-muted)] sm:text-base">
            Копируйте прямые ссылки на сборники, радиостанции и треки других игроков в 1 клик.
            Закрепляйте понравившиеся через <span className="text-[var(--color-accent)]">★</span> — они останутся с вами после перезахода.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Player Nickname Pill */}
          {editingNick ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveNick(nickname);
              }}
              className="flex items-center gap-1.5 rounded-lg border border-[var(--color-accent)] bg-[var(--color-surface)] px-2.5 py-1.5"
            >
              <User className="h-3.5 w-3.5 text-[var(--color-accent)]" />
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                onBlur={() => saveNick(nickname)}
                autoFocus
                maxLength={28}
                placeholder="Твой ник"
                className="w-28 bg-transparent text-xs text-[var(--color-ink)] outline-none"
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setEditingNick(true)}
              title="Изменить ник (подписывает добавленные треки)"
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium text-[var(--color-ink)] transition-colors hover:border-[var(--color-accent)]"
            >
              <User className="h-3.5 w-3.5 text-[var(--color-accent)]" />
              <span>@{nickname}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => fetchCommunity(true)}
            disabled={syncing}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium text-[var(--color-ink)] transition-colors hover:bg-[var(--color-surface-raised)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin text-[var(--color-accent)]' : ''}`} />
            <span>{syncNote || 'Обновить'}</span>
          </button>

          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--color-accent)] px-4 py-2 text-sm font-semibold text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] active:scale-[0.98]"
          >
            <Plus className="h-4 w-4" />
            <span>Добавить трек</span>
          </button>
        </div>
      </section>

      {/* Section 1: 3 Category Mixes (<30 MB) */}
      <section aria-labelledby="mixes-heading" className="space-y-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="mixes-heading" className="font-display text-sm font-semibold tracking-tight text-[var(--color-ink)] uppercase sm:text-base">
            Сборники по категориям
          </h2>
          <span className="font-mono-num text-xs text-[var(--color-muted)]">3 микса · каждый &lt; 30 МБ</span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {CATEGORY_MIXES.map((mix, i) => {
            const active = activeUrl === mix.url;
            const saved = savedUrlSet.has(mix.url);
            const copied = copiedUrl === mix.url;
            return (
              <article
                key={mix.id}
                className={`deck-card deck-card-enter flex flex-col justify-between gap-4 rounded-xl border p-4 ${
                  active
                    ? 'border-[var(--color-signal)] bg-[var(--color-surface-raised)]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-border-strong)]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono-num text-[11px] font-medium text-[var(--color-accent)]">
                      DECK 0{i + 1}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono-num rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted)]">
                        {mix.format}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleSave(mix)}
                        aria-label={saved ? 'Убрать из Моих' : 'Сохранить в Мои'}
                        className={`rounded-md p-1 transition-colors ${
                          saved
                            ? 'text-[var(--color-accent)]'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                        }`}
                      >
                        <Star className="h-4 w-4" fill={saved ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  </div>

                  <h3 className="font-display text-base font-bold text-[var(--color-ink)]">{mix.title}</h3>
                  <p className="font-mono-num text-xs text-[var(--color-muted)]">{mix.subtitle}</p>
                </div>

                <div className="space-y-2.5">
                  <div
                    title={mix.url}
                    className="font-mono-num truncate rounded-md border border-[var(--color-border)] bg-[var(--color-surface-inset)] px-2.5 py-1.5 text-[11px] text-[var(--color-muted)]"
                  >
                    {formatDisplayUrl(mix.url)}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => requestPlay(mix, CATEGORY_MIXES)}
                      aria-label={`Слушать ${mix.title}`}
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border transition-colors ${
                        active && isPlaying
                          ? 'border-[var(--color-signal)] bg-[var(--color-signal)]/15 text-[var(--color-signal)]'
                          : 'border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-ink)] hover:border-[var(--color-accent)]'
                      }`}
                    >
                      {active && isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyUrl(mix.url)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition-colors active:scale-[0.98] ${
                        copied
                          ? 'bg-[var(--color-signal)] text-[var(--color-accent-ink)]'
                          : 'bg-[var(--color-accent)] text-[var(--color-accent-ink)] hover:bg-[var(--color-accent-hover)]'
                      }`}
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copied ? 'Скопировано!' : 'Копировать .mp3'}</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 2: Main Catalog Tabs + Search */}
      <section aria-label="Каталог треков и радио" className="space-y-4">
        <div className="flex flex-col justify-between gap-3 border-b border-[var(--color-border)] pb-3 sm:flex-row sm:items-center">
          <div role="tablist" className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'community', label: 'Треки игроков', count: community.length, Icon: Users },
                { id: 'saved', label: 'Мои сохранённые', count: savedTracks.length, Icon: Star },
                { id: 'radio', label: 'Радио', count: allRadios.length, Icon: Radio },
                { id: 'archive', label: 'Архив', count: ARCHIVE_TRACKS.length, Icon: Disc3 },
              ] as const
            ).map(({ id, label, count, Icon }) => {
              const selected = tab === id;
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={selected}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
                    selected
                      ? 'border border-[var(--color-accent)]/60 bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                      : 'border border-transparent bg-[var(--color-surface)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                  <span className="font-mono-num rounded bg-[var(--color-surface-inset)] px-1.5 py-0.5 text-[10px]">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            {tab === 'saved' && (
              <button
                type="button"
                onClick={() => {
                  setShareNote('');
                  setShareOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium text-[var(--color-ink)] hover:border-[var(--color-accent)]"
              >
                <Share2 className="h-3.5 w-3.5 text-[var(--color-accent)]" />
                <span>Код подборки</span>
              </button>
            )}

            <label className="relative flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-muted)]" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск по названию или нику..."
                className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] py-2 pr-3 pl-8 text-xs text-[var(--color-ink)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-accent)] focus:outline-none"
              />
            </label>
          </div>
        </div>

        {/* Archive category filter pills */}
        {tab === 'archive' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setArchiveCat('all')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                archiveCat === 'all'
                  ? 'bg-[var(--color-surface-raised)] text-[var(--color-ink)] border border-[var(--color-border-strong)]'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
              }`}
            >
              Все (18)
            </button>
            {archiveCategories.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setArchiveCat(c)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  archiveCat === c
                    ? 'bg-[var(--color-surface-raised)] text-[var(--color-ink)] border border-[var(--color-border-strong)]'
                    : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        )}

        {/* Cards Grid */}
        {visibleTracks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface)]/50 px-6 py-12 text-center">
            <p className="text-sm font-medium text-[var(--color-ink)]">
              {tab === 'saved'
                ? 'В «Моих сохранённых» пока пусто'
                : 'Ничего не найдено по вашему запросу'}
            </p>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              {tab === 'saved'
                ? 'Нажмите ★ на любом треке, сборнике или радио — они сохранятся здесь и не исчезнут после перезахода.'
                : 'Попробуйте другой запрос или добавьте свой трек кнопкой «+ Добавить трек».'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visibleTracks.map((track) => {
              const active = activeUrl === track.url;
              const saved = savedUrlSet.has(track.url);
              const copied = copiedUrl === track.url;
              const durText = formatDuration(track.duration);
              const sizeText = formatBytes(track.sizeBytes);
              const dateText = formatShortDate(track.addedAt);
              const isRadio = track.sourceType === 'radio';

              return (
                <article
                  key={`${tab}-${track.url}`}
                  className={`deck-card deck-card-enter flex flex-col justify-between gap-3 rounded-xl border p-3.5 ${
                    active
                      ? 'border-[var(--color-signal)] bg-[var(--color-surface-raised)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-border-strong)]'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-[var(--color-ink)]">
                        {track.title}
                      </h3>
                      <button
                        type="button"
                        onClick={() => toggleSave(track)}
                        aria-label={saved ? 'Убрать из Моих' : 'Закрепить в Моих'}
                        title={saved ? 'Убрать из «★ Мои»' : 'Сохранить в «★ Мои»'}
                        className={`shrink-0 rounded-md p-1 transition-colors ${
                          saved
                            ? 'text-[var(--color-accent)]'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                        }`}
                      >
                        <Star className="h-4 w-4" fill={saved ? 'currentColor' : 'none'} />
                      </button>
                    </div>

                    <div className="font-mono-num flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-muted)]">
                      {isRadio ? (
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--color-signal)]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-signal)]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-signal)] led-live" />
                          LIVE
                        </span>
                      ) : (
                        <span className="rounded border border-[var(--color-border)] bg-[var(--color-surface-inset)] px-1.5 py-0.5 text-[10px] text-[var(--color-accent)]">
                          {sourceBadgeLabel(track.sourceType)}
                        </span>
                      )}
                      <span className="rounded bg-[var(--color-surface-inset)] px-1.5 py-0.5 text-[10px]">
                        {track.format}
                      </span>
                      {durText && <span>{durText}</span>}
                      {sizeText && <span>· {sizeText}</span>}
                      {track.addedBy && <span>· @{track.addedBy}</span>}
                      {!track.addedBy && track.subtitle && <span className="truncate">· {track.subtitle}</span>}
                      {dateText && <span className="opacity-70">· {dateText}</span>}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div
                      title={track.url}
                      className="font-mono-num truncate rounded-md border border-[var(--color-border)] bg-[var(--color-surface-inset)] px-2 py-1 text-[10.5px] text-[var(--color-muted)]"
                    >
                      {formatDisplayUrl(track.url)}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => requestPlay(track, visibleTracks)}
                        aria-label={`Воспроизвести ${track.title}`}
                        className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors ${
                          active && isPlaying
                            ? 'border-[var(--color-signal)] bg-[var(--color-signal)]/15 text-[var(--color-signal)]'
                            : 'border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-ink)] hover:border-[var(--color-accent)]'
                        }`}
                      >
                        {active && isPlaying ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5 translate-x-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => copyUrl(track.url)}
                        className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition-colors active:scale-[0.98] ${
                          copied
                            ? 'bg-[var(--color-signal)] text-[var(--color-accent-ink)]'
                            : 'border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-ink)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]'
                        }`}
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? 'Скопировано!' : 'Копировать ссылку'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Modal: Add Track (YouTube/SC, File Upload, Direct Link) */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-modal-title"
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-4 shadow-2xl sm:p-5">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] pb-3.5">
              <div>
                <h2 id="add-modal-title" className="font-display text-base font-bold text-[var(--color-ink)]">
                  Добавить в общую базу
                </h2>
                <p className="text-xs text-[var(--color-muted)]">
                  Добавляется от ника <span className="text-[var(--color-accent)]">@{nickname}</span> и сразу доступно всем игрокам
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Закрыть"
                className="rounded-lg p-1.5 text-[var(--color-muted)] hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div role="tablist" aria-label="Способ добавления трека" className="mt-4 grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--color-surface-inset)] p-1">
              {(
                [
                  { id: 'import', label: 'YT / SC', Icon: Globe },
                  { id: 'upload', label: 'MP3 / OGG', Icon: Upload },
                  { id: 'link', label: 'Прямой URL', Icon: Link2 },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={addMode === id}
                  type="button"
                  onClick={() => setAddMode(id)}
                  className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-2 text-[11px] font-semibold transition-colors sm:text-xs ${
                    addMode === id
                      ? 'bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {addMode === 'import' && (
              <form onSubmit={handleImport} className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                    Ссылка на YouTube, SoundCloud, VK, Bandcamp или TikTok
                  </label>
                  <input
                    type="url"
                    required
                    value={impUrl}
                    onChange={(e) => setImpUrl(e.target.value)}
                    placeholder="https://youtube.com/watch?v=... или soundcloud.com/..."
                    className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                      Название трека (необязательно)
                    </label>
                    <input
                      type="text"
                      value={impName}
                      onChange={(e) => setImpName(e.target.value)}
                      placeholder="Автоматически, если пусто"
                      className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">Формат</label>
                    <select
                      value={impFmt}
                      onChange={(e) => setImpFmt(e.target.value as 'mp3' | 'ogg')}
                      className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                    >
                      <option value="mp3">MP3</option>
                      <option value="ogg">OGG</option>
                    </select>
                  </div>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--color-muted)]">
                  Загрузчик использует yt-dlp + PO-токен (bgutil) и автосжатие до &lt; 30 МБ.
                  После импорта трек сам появится в «Треки игроков».
                </p>
                <button
                  type="submit"
                  disabled={impBusy}
                  className="w-full rounded-lg bg-[var(--color-accent)] py-2.5 text-sm font-semibold text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
                >
                  {impBusy ? 'Импортирую...' : 'Скачать в прямую ссылку'}
                </button>
                {impStatus && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      impStatus.err
                        ? 'border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-[var(--color-danger)]'
                        : 'border-[var(--color-signal)]/40 bg-[var(--color-signal)]/10 text-[var(--color-signal)]'
                    }`}
                  >
                    <span>{impStatus.text}</span>
                    {impStatus.logUrl && (
                      <a
                        href={impStatus.logUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-2 inline-flex items-center gap-1 underline"
                      >
                        Лог <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                )}
              </form>
            )}

            {addMode === 'upload' && (
              <form onSubmit={handleUpload} className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                    Название трека (опционально)
                  </label>
                  <input
                    type="text"
                    value={upTitle}
                    onChange={(e) => setUpTitle(e.target.value)}
                    placeholder="Например: Сектор Газа — Лирика"
                    className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                    Аудиофайл (.mp3, .ogg, .wav, .m4a, .aac — до 30 МБ)
                  </label>
                  <input
                    ref={fileInputRef}
                    type="file"
                    required
                    accept=".mp3,.ogg,.wav,.m4a,.aac,audio/*"
                    onChange={(e) => setUpFile(e.target.files?.[0] || null)}
                    className="w-full rounded-lg border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-3 text-xs text-[var(--color-ink)] file:mr-3 file:rounded-md file:border-0 file:bg-[var(--color-surface-raised)] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[var(--color-ink)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={upBusy || !upFile}
                  className="w-full rounded-lg bg-[var(--color-accent)] py-2.5 text-sm font-semibold text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
                >
                  {upBusy ? 'Загружаю...' : 'Загрузить на FrontPoleMC'}
                </button>
                {upStatus && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      upStatus.err
                        ? 'border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-[var(--color-danger)]'
                        : 'border-[var(--color-signal)]/40 bg-[var(--color-signal)]/10 text-[var(--color-signal)]'
                    }`}
                  >
                    <div>{upStatus.text}</div>
                    {typeof upStatus.progress === 'number' && !upStatus.err && (
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-inset)]">
                        <div
                          className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-200"
                          style={{ width: `${Math.max(2, upStatus.progress)}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </form>
            )}

            {addMode === 'link' && (
              <form onSubmit={handleAddLink} className="mt-4 space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                    Название трека или радиостанции
                  </label>
                  <input
                    type="text"
                    required
                    value={linkTitle}
                    onChange={(e) => setLinkTitle(e.target.value)}
                    placeholder="Например: Новое Радио / Мой трек"
                    className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--color-muted)]">
                    Прямая ссылка (.mp3, .ogg, радиопоток или github.com/.../blob/...)
                  </label>
                  <input
                    type="url"
                    required
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://...track.mp3"
                    className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] px-3 py-2 text-sm text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setLinkType('direct')}
                    className={`flex-1 rounded-lg border py-2 text-xs font-semibold ${
                      linkType === 'direct'
                        ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface-inset)] text-[var(--color-muted)]'
                    }`}
                  >
                    Трек (.mp3 / .ogg)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinkType('radio')}
                    className={`flex-1 rounded-lg border py-2 text-xs font-semibold ${
                      linkType === 'radio'
                        ? 'border-[var(--color-signal)] bg-[var(--color-signal)]/15 text-[var(--color-signal)]'
                        : 'border-[var(--color-border)] bg-[var(--color-surface-inset)] text-[var(--color-muted)]'
                    }`}
                  >
                    Радиопоток (LIVE)
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={linkBusy}
                  className="w-full rounded-lg bg-[var(--color-accent)] py-2.5 text-sm font-semibold text-[var(--color-accent-ink)] transition-colors hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
                >
                  {linkBusy ? 'Сохраняю...' : 'Сохранить для всех игроков'}
                </button>
                {linkStatus && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      linkStatus.err
                        ? 'border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-[var(--color-danger)]'
                        : 'border-[var(--color-signal)]/40 bg-[var(--color-signal)]/10 text-[var(--color-signal)]'
                    }`}
                  >
                    {linkStatus.text}
                  </div>
                )}
              </form>
            )}
          </div>
        </div>
      )}

      {/* Modal: Export/Import Personal Saved List */}
      {shareOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-modal-title"
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShareOpen(false);
          }}
        >
          <div className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="share-modal-title" className="font-display text-base font-bold text-[var(--color-ink)]">
                Перенос «★ Моих сохранённых»
              </h2>
              <button
                type="button"
                onClick={() => setShareOpen(false)}
                aria-label="Закрыть"
                className="rounded-lg p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[var(--color-muted)]">
              Ваша вкладка «★ Мои» уже сохраняется в браузере и не пропадает после перезахода.
              Чтобы перенести её на другой ПК или поделиться с другом — скопируйте или вставьте код подборки:
            </p>
            <button
              type="button"
              onClick={exportSavedCode}
              disabled={savedTracks.length === 0}
              className="w-full rounded-lg bg-[var(--color-accent)] py-2 text-xs font-semibold text-[var(--color-accent-ink)] hover:bg-[var(--color-accent-hover)] disabled:opacity-40"
            >
              Скопировать код моей подборки ({savedTracks.length})
            </button>
            <div className="space-y-2 border-t border-[var(--color-border)] pt-3">
              <textarea
                rows={3}
                value={importCode}
                onChange={(e) => setImportCode(e.target.value)}
                placeholder="Вставьте код FP1:..."
                className="font-mono-num w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-inset)] p-2.5 text-xs text-[var(--color-ink)] focus:border-[var(--color-accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={applyImportCode}
                className="w-full rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] py-2 text-xs font-semibold text-[var(--color-ink)] hover:border-[var(--color-accent)]"
              >
                Импортировать код в «★ Мои»
              </button>
            </div>
            {shareNote && <p className="text-xs text-[var(--color-signal)]">{shareNote}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
