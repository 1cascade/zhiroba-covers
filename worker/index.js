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

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const headers = { ...corsHeaders(origin), 'Content-Type': 'application/json' };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const urlObj = new URL(request.url);

    // GET /status -> return latest workflow runs
    if (request.method === 'GET' && urlObj.pathname === '/status') {
      const tok = String(env.GH_TOKEN || '').trim();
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
      return new Response(data, { status: res.status, headers: { ...headers, 'X-Token-Present': String(Boolean(tok)), 'X-Token-Len': String(tok.length), 'X-Token-Prefix': tok.slice(0, 4) } });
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
// deploy trigger 1797153315
