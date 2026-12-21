import express from 'express';

const app = express();
app.get('/health', (_, res) => res.send('ok'));
app.listen(process.env.PORT || 3000, () => {
  console.log('HTTP server listening');
});

const BOT_TOKEN = process.env.BOT_TOKEN;
const GH_TOKEN = process.env.GH_TOKEN;
const GH_OWNER = process.env.GH_OWNER || 'sado12332111-cell';
const GH_REPO = process.env.GH_REPO || 'SADO-SITE-BUILDER-TG';
const GH_BRANCH = process.env.GH_BRANCH || 'main';

async function tg(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

function escapeHtml(str) {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function updateIndexHtml(title) {
  const apiUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/index.html`;
  const encBranch = encodeURIComponent(GH_BRANCH);

  const check = await fetch(`${apiUrl}?ref=${encBranch}`, {
    headers: { Authorization: `Bearer ${GH_TOKEN}`, 'User-Agent': 'sado-bot' },
  });

  let sha;
  if (check.ok) {
    const existing = await check.json();
    sha = existing.sha;
  } else if (check.status !== 404) {
    console.error('GitHub GET error:', check.status, await check.text());
    return false;
  }

  const safeTitle = escapeHtml(title);
  const html = `<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#f5f7fa;color:#111827;display:grid;place-items:center;min-height:100vh;margin:0}
    .card{width:min(420px,92vw);background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:24px}
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>Bot tərəfindən yenilənmiş açıq səhifə.</p>
  </div>
</body>
</html>`;

  const res = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'sado-bot',
    },
    body: JSON.stringify({
      message: `Update index.html: ${title}`,
      content: Buffer.from(html, 'utf8').toString('base64'),
      branch: GH_BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });

  if (!res.ok) {
    console.error('GitHub PUT error:', res.status, await res.text());
    return false;
  }
  return true;
}

let offset = 0;
let polling = false;

async function pollUpdates() {
  if (!BOT_TOKEN) {
    console.error('BOT_TOKEN missing');
    return;
  }
  if (polling) return;
  polling = true;

  try {
    const data = await tg('getUpdates', { offset, timeout: 20 });
    if (!data.ok) {
      console.error('getUpdates failed:', data);
      return;
    }

    for (const upd of data.result || []) {
      offset = upd.update_id + 1;
      const msg = upd.message;
      if (!msg?.text) continue;

      if (msg.text.startsWith('/start')) {
        await tg('sendMessage', {
          chat_id: msg.chat.id,
          text: 'Hazırdır! Saytı yeniləmək üçün: /buildsite Başlıq',
        });
        continue;
      }

      if (msg.text.startsWith('/buildsite')) {
        const title = msg.text.replace(/^\/buildsite(@\w+)?/i, '').trim() || 'SADO Site';
        const ok = await updateIndexHtml(title);
        await tg('sendMessage', {
          chat_id: msg.chat.id,
          text: ok ? `index.html yeniləndi: ${title}` : 'GitHub yeniləməsində xəta oldu. Render loguna bax.',
        });
      }
    }
  } catch (err) {
    console.error('Polling error:', err);
  } finally {
    polling = false;
    setTimeout(pollUpdates, 500);
  }
}

(async () => {
  if (BOT_TOKEN) {
    await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
    console.log('Bot polling started');
  }
  pollUpdates();
})();
