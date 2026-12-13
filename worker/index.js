const OWNER = '1cascade';
const REPO = 'zhiroba-covers';
const WORKFLOW = 'import-audio.yml';
const BRANCH = 'main';
const ALLOWED_ORIGIN = 'https://1cascade.github.io';

function corsHeaders(origin) {
  const allow = origin === ALLOWED_ORIGIN ? origin : ALLOWED_ORIGIN;
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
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
  return out.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'track';
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const headers = { ...corsHeaders(origin), 'Content-Type': 'application/json' };
    const tok = String(env.GH_TOKEN || '').trim();

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const urlObj = new URL(request.url);

    // GET /status -> return latest workflow runs
    if (request.method === 'GET' && urlObj.pathname === '/status') {
      const res = await fetch(
        `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=3`,
        {
          headers: {
            'Authorization': `Bearer ${tok}`,
            'Accept': 'application/vnd.github+json',
            'User-Agent': 'zhiroba-covers-worker',
          },
        }
      );
      const data = await res.text();
      return new Response(data, { status: res.status, headers });
    }

    // POST /upload -> upload audio file directly to custom/
    if (request.method === 'POST' && urlObj.pathname === '/upload') {
      let body;
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers });
      }

      const rawName = String(body.filename || 'track.mp3');
      const extMatch = rawName.match(/\.(mp3|ogg|wav|m4a|aac)$/i);
      if (!extMatch) {
        return new Response(JSON.stringify({ error: 'Allowed formats: mp3, ogg, wav, m4a, aac' }), { status: 400, headers });
      }
      const ext = extMatch[1].toLowerCase();
      const base = slugify(rawName.replace(/\.[^.]+$/, ''));
      const content = String(body.contentBase64 || '').replace(/\s+/g, '');
      if (!content || content.length > 42 * 1024 * 1024) {
        return new Response(JSON.stringify({ error: 'Empty file or exceeds ~30 MB limit' }), { status: 400, headers });
      }

      const filePath = `custom/${base}.${ext}`;
      const apiUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;

      let sha;
      const check = await fetch(`${apiUrl}?ref=${BRANCH}`, {
        headers: {
          'Authorization': `Bearer ${tok}`,
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'zhiroba-covers-worker',
        },
      });
      if (check.ok) {
        const existing = await check.json();
        sha = existing.sha;
      }

      const putBody = {
        message: `Upload ${base}.${ext} to custom/`,
        content,
        branch: BRANCH,
      };
      if (sha) putBody.sha = sha;

      const putRes = await fetch(apiUrl, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${tok}`,
          'Accept': 'application/vnd.github+json',
          'User-Agent': 'zhiroba-covers-worker',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(putBody),
      });

      if (!putRes.ok) {
        const err = await putRes.text();
        return new Response(JSON.stringify({ error: err }), { status: putRes.status, headers });
      }

      const rawUrl = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${filePath}`;
      return new Response(JSON.stringify({ ok: true, path: filePath, url: rawUrl }), { status: 200, headers });
    }

    // POST / -> trigger workflow_dispatch
    if (request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers });
      }

      const trackUrl = String(body.url || '').trim();
      const filename = String(body.filename || '').trim().slice(0, 64);
      const format = body.format === 'ogg' ? 'ogg' : 'mp3';

      if (!/^https?:\/\/.+/.test(trackUrl)) {
        return new Response(JSON.stringify({ error: 'Invalid URL' }), { status: 400, headers });
      }

      const disp = await fetch(
        `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${tok}`,
            'Accept': 'application/vnd.github+json',
            'User-Agent': 'zhiroba-covers-worker',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ref: BRANCH,
            inputs: { url: trackUrl, filename, format },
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
