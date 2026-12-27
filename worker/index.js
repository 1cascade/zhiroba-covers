const OWNER = '1cascade';
const REPO = 'zhiroba-covers';
const WORKFLOW = 'import-audio.yml';
const BRANCH = 'main';
const MAX_BASE64_BYTES = 42 * 1024 * 1024; // ~31.5 MiB binary (> 30 MiB UI limit)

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
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonResp(payload, status, headers) {
  return new Response(JSON.stringify(payload), { status, headers });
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

function parseUploadMeta(rawNameInput, titleInput, addedByInput) {
  const rawName = String(rawNameInput || 'track.mp3').trim();
  const displayTitle = String(titleInput || '').trim().slice(0, 90);
  const addedBy = String(addedByInput || 'Игрок').trim().slice(0, 32) || 'Игрок';
  const extMatch = rawName.match(/\.(mp3|ogg|wav|m4a|aac|mpeg|mpga)$/i);
  if (!extMatch) {
    return { error: 'Разрешены форматы: mp3, ogg, wav, m4a, aac' };
  }
  let ext = extMatch[1].toLowerCase();
  if (ext === 'mpeg' || ext === 'mpga') ext = 'mp3';
  const nameNoExt = rawName.replace(/\.(mp3|ogg|wav|m4a|aac|mpeg|mpga)$/i, '');
  let base = slugify(nameNoExt);
  if (base === 'track') {
    base = `track-${Date.now().toString(36).slice(-5)}`;
  }
  const title = displayTitle || nameNoExt.replace(/[-_]+/g, ' ').trim() || base;
  return { ext, base, title, addedBy, filePath: `custom/${base}.${ext}` };
}

// Read community.json via GitHub raw media type (supports up to 100 MB, no base64 overhead)
async function readCommunity(tok, ref = BRANCH) {
  const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/community.json?ref=${encodeURIComponent(ref)}`;
  const res = await fetch(apiUrl, {
    headers: {
      ...ghHeaders(tok),
      'Accept': 'application/vnd.github.raw+json',
    },
  });
  if (res.status === 404) {
    return { version: 1, updatedAt: new Date().toISOString(), tracks: [] };
  }
  if (!res.ok) {
    throw new Error(`GitHub community.json read failed (${res.status})`);
  }
  const doc = await res.json();
  if (!Array.isArray(doc.tracks)) doc.tracks = [];
  return doc;
}

// Atomically commit audio blob (optional) + updated community.json in a single Git commit.
// Avoids the 1 MB GET /contents/ limit on overwrites and retries fast-forward conflicts without re-uploading the blob.
async function commitAtomic(tok, { audioFile, entry, commitMsg }) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const refRes = await fetch(
      `https://api.github.com/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`,
      { headers: ghHeaders(tok) }
    );
    if (!refRes.ok) {
      throw new Error(`Git ref read failed (${refRes.status}): ${(await refRes.text()).slice(0, 160)}`);
    }
    const refData = await refRes.json();
    const headSha = refData.object?.sha;
    if (!headSha) throw new Error('Missing HEAD commit SHA');

    const [commitRes, doc] = await Promise.all([
      fetch(`https://api.github.com/repos/${OWNER}/${REPO}/git/commits/${headSha}`, {
        headers: ghHeaders(tok),
      }),
      readCommunity(tok, headSha),
    ]);
    if (!commitRes.ok) {
      throw new Error(`Git commit read failed (${commitRes.status})`);
    }
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree?.sha;
    if (!baseTreeSha) throw new Error('Missing base tree SHA');

    doc.tracks = doc.tracks.filter((t) => t.url !== entry.url);
    doc.tracks.unshift(entry);
    doc.updatedAt = new Date().toISOString();
    const communityText = JSON.stringify(doc, null, 2) + '\n';

    const treeEntries = [
      {
        path: 'community.json',
        mode: '100644',
        type: 'blob',
        content: communityText,
      },
    ];
    if (audioFile) {
      treeEntries.unshift({
        path: audioFile.path,
        mode: '100644',
        type: 'blob',
        sha: audioFile.sha,
      });
    }

    const treeRes = await fetch(
      `https://api.github.com/repos/${OWNER}/${REPO}/git/trees`,
      {
        method: 'POST',
        headers: ghHeaders(tok, true),
        body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
      }
    );
    if (!treeRes.ok) {
      throw new Error(`Git tree create failed (${treeRes.status}): ${(await treeRes.text()).slice(0, 160)}`);
    }
    const { sha: newTreeSha } = await treeRes.json();

    const newCommitRes = await fetch(
      `https://api.github.com/repos/${OWNER}/${REPO}/git/commits`,
      {
        method: 'POST',
        headers: ghHeaders(tok, true),
        body: JSON.stringify({
          message: commitMsg,
          tree: newTreeSha,
          parents: [headSha],
        }),
      }
    );
    if (!newCommitRes.ok) {
      throw new Error(`Git commit create failed (${newCommitRes.status}): ${(await newCommitRes.text()).slice(0, 160)}`);
    }
    const { sha: newCommitSha } = await newCommitRes.json();

    const patchRes = await fetch(
      `https://api.github.com/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`,
      {
        method: 'PATCH',
        headers: ghHeaders(tok, true),
        body: JSON.stringify({ sha: newCommitSha, force: false }),
      }
    );
    if (patchRes.ok) return doc;
    if (patchRes.status === 422 || patchRes.status === 409) {
      continue;
    }
    throw new Error(`Git ref update failed (${patchRes.status}): ${(await patchRes.text()).slice(0, 160)}`);
  }
  throw new Error('Конфликт одновременной записи community.json, повторите попытку');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const headers = {
      ...corsHeaders(origin),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    };

    try {
      const tok = String(env.GH_TOKEN || '').trim();

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers });
      }

      const urlObj = new URL(request.url);

      // GET /health -> instant connectivity probe
      if (request.method === 'GET' && urlObj.pathname === '/health') {
        return jsonResp({ ok: true, uploadMode: 'stream-v2' }, 200, headers);
      }

      // GET /community -> instant fresh community.json
      if (request.method === 'GET' && urlObj.pathname === '/community') {
        try {
          const doc = await readCommunity(tok);
          return jsonResp(doc, 200, headers);
        } catch (err) {
          return jsonResp({ error: err.message }, 502, headers);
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
        catch { return jsonResp({ error: 'Invalid JSON' }, 400, headers); }

        const title = String(body.title || '').trim().slice(0, 90);
        const url = normalizeDirectUrl(body.url);
        const addedBy = String(body.addedBy || 'Игрок').trim().slice(0, 32) || 'Игрок';
        const sourceType = body.sourceType === 'radio' ? 'radio' : 'direct';

        if (!title || !/^https?:\/\/.+/.test(url)) {
          return jsonResp({ error: 'Укажите название и корректную http/https ссылку' }, 400, headers);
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

        const doc = await commitAtomic(tok, {
          audioFile: null,
          entry,
          commitMsg: `Add community link: ${title}`,
        });
        return jsonResp({ ok: true, track: entry, total: doc.tracks.length }, 200, headers);
      }

      // POST /upload-stream -> zero-copy streaming base64 upload directly into GitHub Git Blobs API
      // Uses ~1 MB RAM and ~1 ms CPU even for 30 MB files (avoids Cloudflare Worker 1102 OOM/CPU limits).
      if (request.method === 'POST' && urlObj.pathname === '/upload-stream') {
        if (!tok) {
          return jsonResp({ error: 'Сервер загрузки не настроен (GH_TOKEN)' }, 500, headers);
        }
        const meta = parseUploadMeta(
          urlObj.searchParams.get('filename'),
          urlObj.searchParams.get('title'),
          urlObj.searchParams.get('addedBy')
        );
        if (meta.error) {
          return jsonResp({ error: meta.error }, 400, headers);
        }

        const clHeader = Number(request.headers.get('content-length') || 0);
        const qsLen = Number(urlObj.searchParams.get('len') || 0);
        const b64Len = Number.isFinite(clHeader) && clHeader > 0
          ? Math.trunc(clHeader)
          : Math.trunc(qsLen);

        if (!request.body || !Number.isFinite(b64Len) || b64Len <= 0 || b64Len > MAX_BASE64_BYTES) {
          return jsonResp({ error: 'Пустой файл или превышен лимит 30 МБ' }, 400, headers);
        }

        const encoder = new TextEncoder();
        const prefixBytes = encoder.encode('{"content":"');
        const suffixBytes = encoder.encode('","encoding":"base64"}');
        const totalBytes = prefixBytes.byteLength + b64Len + suffixBytes.byteLength;
        const { readable, writable } = new FixedLengthStream(totalBytes);

        let pipeErr = null;
        const pipeAbort = new AbortController();
        const pipePromise = (async () => {
          let activeWriter = null;
          try {
            activeWriter = writable.getWriter();
            await activeWriter.write(prefixBytes);
            activeWriter.releaseLock();
            activeWriter = null;

            await request.body.pipeTo(writable, {
              preventClose: true,
              signal: pipeAbort.signal,
            });

            activeWriter = writable.getWriter();
            await activeWriter.write(suffixBytes);
            await activeWriter.close();
            activeWriter = null;
          } catch (err) {
            pipeErr = err;
            try {
              if (activeWriter) {
                await activeWriter.abort(err);
              } else if (!writable.locked) {
                await writable.abort(err);
              }
            } catch {}
          }
        })();

        let blobRes;
        try {
          blobRes = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/git/blobs`, {
            method: 'POST',
            headers: ghHeaders(tok, true),
            body: readable,
          });
        } catch (fetchErr) {
          pipeAbort.abort(fetchErr);
          try {
            if (!readable.locked) await readable.cancel(fetchErr);
          } catch {}
          await pipePromise;
          throw fetchErr;
        }
        if (!blobRes.ok) {
          pipeAbort.abort();
          try {
            if (!readable.locked) await readable.cancel();
          } catch {}
          await pipePromise;
          const errText = await blobRes.text();
          const st = blobRes.status >= 400 && blobRes.status < 600 ? blobRes.status : 502;
          return jsonResp({ error: `GitHub upload failed (${blobRes.status}): ${errText.slice(0, 200)}` }, st, headers);
        }
        await pipePromise;
        if (pipeErr) {
          return jsonResp({ error: `Поток передачи прерван: ${pipeErr.message || 'stream error'}` }, 400, headers);
        }

        const blobData = await blobRes.json();
        if (!blobData.sha) {
          return jsonResp({ error: 'GitHub не вернул SHA загруженного файла' }, 502, headers);
        }

        const rawUrl = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${meta.filePath}`;
        const qsSize = Number(urlObj.searchParams.get('size') || 0);
        const approxBytes = Number.isFinite(qsSize) && qsSize > 0
          ? Math.trunc(qsSize)
          : Math.floor((b64Len * 3) / 4);

        const entry = {
          id: `fp_${meta.base}`,
          title: meta.title,
          url: rawUrl,
          path: meta.filePath,
          format: meta.ext.toUpperCase(),
          sourceType: 'upload',
          duration: 0,
          sizeBytes: approxBytes,
          addedBy: meta.addedBy,
          addedAt: new Date().toISOString(),
        };

        await commitAtomic(tok, {
          audioFile: { path: meta.filePath, sha: blobData.sha },
          entry,
          commitMsg: `Upload ${meta.base}.${meta.ext} by ${meta.addedBy}`,
        });

        return jsonResp({ ok: true, path: meta.filePath, url: rawUrl, track: entry }, 200, headers);
      }

      // POST /upload -> legacy JSON upload (kept for cached clients; uses Git Blobs API + atomic commit)
      if (request.method === 'POST' && urlObj.pathname === '/upload') {
        let body;
        try { body = await request.json(); }
        catch { return jsonResp({ error: 'Invalid JSON' }, 400, headers); }

        const meta = parseUploadMeta(body.filename, body.title, body.addedBy);
        if (meta.error) {
          return jsonResp({ error: meta.error }, 400, headers);
        }

        let content = String(body.contentBase64 || '');
        body.contentBase64 = '';
        if (content.includes('\n') || content.includes('\r') || content.includes(' ')) {
          content = content.replace(/\s+/g, '');
        }
        if (!content || content.length > MAX_BASE64_BYTES) {
          return jsonResp({ error: 'Пустой файл или превышен лимит 30 МБ' }, 400, headers);
        }

        const approxBytes = Math.floor((content.length * 3) / 4);
        const blobRes = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/git/blobs`, {
          method: 'POST',
          headers: ghHeaders(tok, true),
          body: `{"content":"${content}","encoding":"base64"}`,
        });
        content = '';

        if (!blobRes.ok) {
          const errText = await blobRes.text();
          const st = blobRes.status >= 400 && blobRes.status < 600 ? blobRes.status : 502;
          return jsonResp({ error: `GitHub upload failed (${blobRes.status}): ${errText.slice(0, 200)}` }, st, headers);
        }

        const blobData = await blobRes.json();
        if (!blobData.sha) {
          return jsonResp({ error: 'GitHub не вернул SHA загруженного файла' }, 502, headers);
        }

        const rawUrl = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${meta.filePath}`;
        const entry = {
          id: `fp_${meta.base}`,
          title: meta.title,
          url: rawUrl,
          path: meta.filePath,
          format: meta.ext.toUpperCase(),
          sourceType: 'upload',
          duration: 0,
          sizeBytes: approxBytes,
          addedBy: meta.addedBy,
          addedAt: new Date().toISOString(),
        };

        await commitAtomic(tok, {
          audioFile: { path: meta.filePath, sha: blobData.sha },
          entry,
          commitMsg: `Upload ${meta.base}.${meta.ext} by ${meta.addedBy}`,
        });

        return jsonResp({ ok: true, path: meta.filePath, url: rawUrl, track: entry }, 200, headers);
      }

      // POST / -> trigger workflow_dispatch (YouTube / SoundCloud / VK / etc.)
      if (request.method === 'POST') {
        let body;
        try { body = await request.json(); }
        catch { return jsonResp({ error: 'Invalid JSON' }, 400, headers); }

        const trackUrl = String(body.url || '').trim();
        const filename = String(body.filename || '').trim().slice(0, 64);
        const format = body.format === 'ogg' ? 'ogg' : 'mp3';
        const addedBy = String(body.addedBy || 'Игрок').trim().slice(0, 32) || 'Игрок';

        if (!/^https?:\/\/.+/.test(trackUrl)) {
          return jsonResp({ error: 'Некорректная ссылка' }, 400, headers);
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
          return jsonResp({ error: err }, disp.status, headers);
        }

        return jsonResp({ ok: true }, 200, headers);
      }

      return jsonResp({ error: 'Method not allowed' }, 405, headers);
    } catch (err) {
      return jsonResp(
        { error: err instanceof Error ? err.message : 'Внутренняя ошибка сервера загрузки' },
        500,
        headers
      );
    }
  },
};
