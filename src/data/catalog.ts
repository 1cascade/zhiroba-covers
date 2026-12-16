import archiveRaw from '../../playlist.json';
import communityRaw from '../../community.json';

export const OWNER = '1cascade';
export const REPO = 'zhiroba-covers';
export const BRANCH = 'main';
export const BASE_RAW = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}`;
export const WORKER_URL = 'https://zhiroba-covers.cold-sweat8474.workers.dev';

export interface TrackItem {
  id: string;
  title: string;
  subtitle?: string;
  url: string;
  format: string;
  sourceType: 'mix' | 'radio' | 'upload' | 'youtube' | 'import' | 'direct' | 'archive';
  category?: string;
  duration?: number;
  sizeBytes?: number;
  addedBy?: string;
  addedAt?: string;
}

export const CATEGORY_MIXES: TrackItem[] = [
  {
    id: 'mix_smeshariki',
    title: 'Смешарики',
    subtitle: '5 треков · 19.79 MiB · сборник < 30 МБ',
    url: `${BASE_RAW}/smeshariki.mp3`,
    format: 'MP3',
    sourceType: 'mix',
    category: 'Сборник',
    sizeBytes: 20755629,
  },
  {
    id: 'mix_rock_classics',
    title: 'Рок / Классика',
    subtitle: '6 треков · 26.59 MiB · сборник < 30 МБ',
    url: `${BASE_RAW}/rock-classics.mp3`,
    format: 'MP3',
    sourceType: 'mix',
    category: 'Сборник',
    sizeBytes: 27882477,
  },
  {
    id: 'mix_rap_memes',
    title: 'Рэп / Мемы / Мультфильмы',
    subtitle: '7 треков · 26.11 MiB · сборник < 30 МБ',
    url: `${BASE_RAW}/rap-memes.mp3`,
    format: 'MP3',
    sourceType: 'mix',
    category: 'Сборник',
    sizeBytes: 27378477,
  },
];

export const RADIO_STATIONS: TrackItem[] = [
  { id: 'rad_piterfm', title: 'Питер FM', subtitle: 'Санкт-Петербург 100.9 FM', format: 'MP3 160k', sourceType: 'radio', url: 'http://icecast-piterfm.cdnvideo.ru/piterfm' },
  { id: 'rad_shanson', title: 'Радио Шансон', subtitle: 'Прямой поток .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'http://chanson.hostingradio.ru:8041/chanson128.mp3' },
  { id: 'rad_dorognoe', title: 'Дорожное радио', subtitle: 'Прямой поток', format: 'MP3', sourceType: 'radio', url: 'http://dorognoe.hostingradio.ru:8000/dorognoe' },
  { id: 'rad_nashe', title: 'Наше Радио', subtitle: 'Прямой поток .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'http://nashe.streamr.ru/nashe-128.mp3' },
  { id: 'rad_europaplus', title: 'Европа Плюс', subtitle: 'Прямой поток', format: 'MP3 128k', sourceType: 'radio', url: 'http://ep128server.streamr.ru:8030/ep128' },
  { id: 'rad_retro80', title: 'Ретро FM 80е', subtitle: 'HTTPS поток .mp3', format: 'MP3 HTTPS', sourceType: 'radio', url: 'https://retro80.hostingradio.ru:8025/retro80-128.mp3' },
  { id: 'rad_avtoradio', title: 'Авторадио', subtitle: 'Прямой поток', format: 'MP3 128k', sourceType: 'radio', url: 'http://87.244.47.90:8000/ABTO' },
  { id: 'rad_dacha', title: 'Радио Дача', subtitle: 'Прямой поток', format: 'MP3', sourceType: 'radio', url: 'http://listen13.vdfm.ru:8000/dacha' },
  { id: 'rad_hermitage', title: 'Радио Эрмитаж', subtitle: 'Джаз · HTTPS .mp3', format: 'MP3 HTTPS', sourceType: 'radio', url: 'https://hermitage.hostingradio.ru/hermitage128.mp3' },
  { id: 'rad_record', title: 'Radio Record (Russian Hits)', subtitle: 'HTTPS поток', format: 'AAC HTTPS', sourceType: 'radio', url: 'https://radiorecord.hostingradio.ru/russianhits96.aacp' },
  { id: 'rad_humor', title: 'Юмор FM', subtitle: 'Прямой поток', format: 'AAC', sourceType: 'radio', url: 'http://pub0101.101.ru:8000/stream/air/aac/64/102' },
  { id: 'rad_dfm', title: 'DFM Дискач 90-х', subtitle: 'HTTPS поток', format: 'AAC+ HTTPS', sourceType: 'radio', url: 'https://dfm-disc90.hostingradio.ru/disc9096.aacp' },
  { id: 'rad_zfm', title: 'Z-FM Фронтовое радио', subtitle: 'Прямой поток · Icecast .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'http://node0.craftradio.ru:8000/193_CB039DF9' },
  { id: 'rad_phonk_nation', title: 'Phonk Nation Radio (NATO)', subtitle: 'Phonk · HTTPS поток .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'https://radio.mxnticek.eu/listen/phonk/128.mp3' },
  { id: 'rad_nightride', title: 'Nightride FM (Synthwave)', subtitle: 'Cyberpunk / Synthwave · HTTPS 320k', format: 'MP3 320k', sourceType: 'radio', url: 'https://stream.nightride.fm/nightride.mp3' },
  { id: 'rad_181power', title: '181.FM Power (US Hits)', subtitle: 'US Top 40 · HTTPS поток .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'https://listen.181fm.com/181-power_128k.mp3' },
  { id: 'rad_eurodance90', title: 'EuroDance 90 (Pan-European)', subtitle: 'Eurodance / Italo · HTTPS .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'https://stream-eurodance90.fr/radio/8000/128.mp3' },
  { id: 'rad_darksynth', title: 'Nightride FM — Darksynth', subtitle: 'TFR Vibe / Darksynth · HTTPS 320k', format: 'MP3 320k', sourceType: 'radio', url: 'https://stream.nightride.fm/darksynth.mp3' },
  { id: 'rad_sprawl_hard', title: 'Sprawl FM — SLAG', subtitle: 'Industrial / EBM / Darksynth · HTTPS', format: 'MP3 128k', sourceType: 'radio', url: 'https://sprawlfm.com/sprawl-hard' },
  { id: 'rad_listen_moe', title: 'LISTEN.moe (J-Pop / Anime)', subtitle: 'Anime & J-Pop · HTTPS OGG 192k', format: 'OGG 192k', sourceType: 'radio', url: 'https://listen.moe/stream' },
  { id: 'rad_yumi_citypop', title: 'Yumi Co. Radio (City Pop)', subtitle: 'City Pop / Future Funk · HTTPS 256k', format: 'MP3 256k', sourceType: 'radio', url: 'https://yumicoradio.net/stream' },
  { id: 'rad_japan_citypop', title: 'Japan City Pop (日本のシティポップ)', subtitle: '80s City Pop Vibe · HTTPS .mp3', format: 'MP3 HTTPS', sourceType: 'radio', url: 'https://play.streamafrica.net/japancitypop' },
  { id: 'rad_j1_hits', title: 'J1 HITS (Japan)', subtitle: 'Японские хиты · HTTPS .mp3', format: 'MP3 128k', sourceType: 'radio', url: 'https://jenny.torontocast.com:2000/stream/J1HITS' },
];

export const ARCHIVE_TRACKS: TrackItem[] = (archiveRaw as Array<{
  index: number;
  title: string;
  category: string;
  duration: number;
  mp3: string;
}>).map((t) => ({
  id: `arch_${String(t.index).padStart(2, '0')}`,
  title: `${String(t.index).padStart(2, '0')}. ${t.title}`,
  subtitle: t.category,
  url: t.mp3,
  format: 'MP3',
  sourceType: 'archive',
  category: t.category,
  duration: t.duration,
}));

export const INITIAL_COMMUNITY_TRACKS: TrackItem[] = (
  (communityRaw as { tracks?: TrackItem[] }).tracks || []
);

export function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
