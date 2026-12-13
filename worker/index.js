const OWNER = '1cascade';
const REPO = 'zhiroba-covers';
const WORKFLOW = 'import-audio.yml';
const BRANCH = 'main';
const ALLOWED_ORIGINS = new Set([
  'https://1cascade.github.io',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
]);

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.has(origin) ? origin : 'https://1cascade.github.io';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

const TRANSLIT = {
  'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'yo','ж':'zh','з':'z',
  'и':'i','й':'y','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r',
  'с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh',
  'щ':'shch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'
};

function slugify(text) {
  const lower = String(text || '').toLowerCase();
  let out = '';
  for (const c of lower) out += (TRANSLIT[c] ?? c);
  return out.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'track';
}

function normalizeDirectUrl(url) {
  const trimmed = String(url || '').trim();
  const ghBlob = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
  if (ghBlob) {
    return `https://raw.githubusercontent.com/${ghBlob[1]}/${ghBlob[2]}/${ghBlob[3]}/${ghBlob[4]}`;
  }
  return trimmed;
}

function ghHeaders(tok, withJson = false) {
  const h = {
    'Authorization': `Bearer ${tok}`,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'frontpolemc-audio-worker',
  };
  if (withJson) h['Content-Type'] = 'application/json';
  return h;
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function readCommunity(tok) {
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/community.json?ref=${BRANCH}`;
  const res = await fetch(apiUrl, { headers: ghHeaders(tok) });
  if (res.status === 404) {
    return { sha: undefined, doc: { version: 1, updatedAt: new Date().toISOString(), tracks: [] } };
  }
  if (!res.ok) {
    throw new Error(`GitHub community.json read failed (${res.status})`);
  }
  const data = await res.json();
  const doc = JSON.parse(base64ToUtf8(data.content || 'e30='));
  if (!Array.isArray(doc.tracks)) doc.tracks = [];
  return { sha: data.sha, doc };
}

async function upsertCommunityTrack(tok, entry, commitMsg) {
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/community.json`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { sha, doc } = await readCommunity(tok);
    doc.tracks = doc.tracks.filter(t => t.url !== entry.url);
    doc.tracks.unshift(entry);
    doc.updatedAt = new Date().toISOString();

    const putBody = {
      message: commitMsg,
      content: utf8ToBase64(JSON.stringify(doc, null, 2) + '\n'),
      branch: BRANCH,
    };
    if (sha) putBody.sha = sha;

    const putRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: ghHeaders(tok, true),
      body: JSON.stringify(putBody),
    });

    if (putRes.ok) return doc;
    if (putRes.status === 409) continue;
    throw new Error(`community.json update failed (${putRes.status}): ${await putRes.text()}`);
  }
  throw new Error('Concurrent write conflict on community.json, please retry');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const headers = { ...corsHeaders(origin), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    const tok = String(env.GH_TOKEN || '').trim();

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const urlObj = new URL(request.url);

    // GET /community -> instant fresh community.json (no 60 req/hr anon limit, no Fastly 5m cache)
    if (request.method === 'GET' && urlObj.pathname === '/community') {
      try {
        const { doc } = await readCommunity(tok);
        return new Response(JSON.stringify(doc), { status: 200, headers });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 502, headers });
      }
    }

    // GET /status -> return latest workflow runs
    if (request.method === 'GET' && urlObj.pathname === '/status') {
      const res = await fetch(
        `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=5`,
        { headers: ghHeaders(tok) }
      );
      const data = await res.text();
      return new Response(data, { status: res.status, headers });
    }

    // POST /add-link -> save external direct MP3/OGG or radio stream to shared community.json
    if (request.method === 'POST' && urlObj.pathname === '/add-link') {
      let body;
      try { body = await request.json(); }
      catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers }); }

      const title = String(body.title || '').trim().slice(0, 90);
      const url = normalizeDirectUrl(body.url);
      const addedBy = String(body.addedBy || 'Игрок').trim().slice(0, 32) || 'Игрок';
      const sourceType = body.sourceType === 'radio' ? 'radio' : 'direct';

      if (!title || !/^https?:\/\/.+/.test(url)) {
        return new Response(JSON.stringify({ error: 'Укажите название и корректную http/https ссылку' }), { status: 400, headers });
      }

      const extMatch = url.split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
      const format = extMatch ? extMatch[1].toUpperCase() : (sourceType === 'radio' ? 'LIVE' : 'STREAM');
      const entry = {
        id: `fp_${Date.now().toString(36)}_${slugify(title).slice(0, 16)}`,
        title,
        url,
        format,
        sourceType,
        duration: 0,
        sizeBytes: 0,
        addedBy,
        addedAt: new Date().toISOString(),
      };

      try {
        const doc = await upsertCommunityTrack(tok, entry, `Add community link: ${title}`);
        return new Response(JSON.stringify({ ok: true, track: entry, total: doc.tracks.length }), { status: 200, headers });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers });
      }
    }

    // POST /upload -> upload audio file to custom/ AND register in community.json
    if (request.method === 'POST' && urlObj.pathname === '/upload') {
      let body;
      try { body = await request.json(); }
      catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers }); }

      const rawName = String(body.filename || 'track.mp3');
      const displayTitle = String(body.title || '').trim().slice(0, 90);
      const addedBy = String(body.addedBy || 'Игрок').trim().slice(0, 32) || 'Игрок';
      const extMatch = rawName.match(/\.(mp3|ogg|wav|m4a|aac)$/i);
      if (!extMatch) {
        return new Response(JSON.stringify({ error: 'Разрешены форматы: mp3, ogg, wav, m4a, aac' }), { status: 400, headers });
      }
      const ext = extMatch[1].toLowerCase();
      const base = slugify(rawName.replace(/\.[^.]+$/, ''));
      const content = String(body.contentBase64 || '').replace(/\s+/g, '');
      if (!content || content.length > 42 * 1024 * 1024) {
        return new Response(JSON.stringify({ error: 'Пустой файл или превышен лимит 30 МБ' }), { status: 400, headers });
      }

      const filePath = `custom/${base}.${ext}`;
      const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;

      let sha;
      const check = await fetch(`${apiUrl}?ref=${BRANCH}`, { headers: ghHeaders(tok) });
      if (check.ok) {
        const existing = await check.json();
        sha = existing.sha;
      }

      const putBody = {
        message: `Upload ${base}.${ext} by ${addedBy}`,
        content,
        branch: BRANCH,
      };
      if (sha) putBody.sha = sha;

      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers: ghHeaders(tok, true),
        body: JSON.stringify(putBody),
      });

      if (!putRes.ok) {
        const err = await putRes.text();
        return new Response(JSON.stringify({ error: err }), { status: putRes.status, headers });
      }

      const rawUrl = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${filePath}`;
      const approxBytes = Math.floor((content.length * 3) / 4);
      const entry = {
        id: `fp_${base}`,
        title: displayTitle || rawName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
        url: rawUrl,
        path: filePath,
        format: ext.toUpperCase(),
        sourceType: 'upload',
        duration: 0,
        sizeBytes: approxBytes,
        addedBy,
        addedAt: new Date().toISOString(),
      };

      try {
        await upsertCommunityTrack(tok, entry, `Register ${base}.${ext} in community.json`);
      } catch (err) {
        // File uploaded even if community.json update fails transiently
        return new Response(JSON.stringify({ ok: true, path: filePath, url: rawUrl, track: entry, warning: err.message }), { status: 200, headers });
      }

      return new Response(JSON.stringify({ ok: true, path: filePath, url: rawUrl, track: entry }), { status: 200, headers });
    }

    // POST / -> trigger workflow_dispatch (YouTube / SoundCloud / VK / etc.)
    if (request.method === 'POST') {
      let body;
      try { body = await request.json(); }
      catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers }); }

      const trackUrl = String(body.url || '').trim();
      const filename = String(body.filename || '').trim().slice(0, 64);
      const format = body.format === 'ogg' ? 'ogg' : 'mp3';
      const addedBy = String(body.addedBy || 'Игрок').trim().slice(0, 32) || 'Игрок';

      if (!/^https?:\/\/.+/.test(trackUrl)) {
        return new Response(JSON.stringify({ error: 'Некорректная ссылка' }), { status: 400, headers });
      }

      const disp = await fetch(
        `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
        {
          method: 'POST',
          headers: ghHeaders(tok, true),
          body: JSON.stringify({
            ref: BRANCH,
            inputs: { url: trackUrl, filename, format, addedBy },
          }),
        }
      );

      if (!disp.ok) {
        const err = await disp.text();
        return new Response(JSON.stringify({ error: err }), { status: disp.status, headers });
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers });
  },
};
