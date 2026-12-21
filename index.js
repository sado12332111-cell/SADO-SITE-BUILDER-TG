import express from 'express';

const app = express();
app.get('/health', (_, res) => res.send('ok'));
app.listen(process.env.PORT || 3000);

const BOT_TOKEN = process.env.BOT_TOKEN;
const GH_TOKEN = process.env.GH_TOKEN;
const GH_OWNER = process.env.GH_OWNER || 'sado12332111-cell';
const GH_REPO = process.env.GH_REPO || 'SADO-SAYT-QURUCU-TG';
const GH_BRANCH = process.env.GH_BRANCH || 'əsas';

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function updateIndexHtml(title) {
  const apiUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/index.html`;
  const encBranch = encodeURIComponent(GH_BRANCH);

  const check = await fetch(`${apiUrl}?ref=${encBranch}`, {
    headers: { Authorization: `Bearer ${GH_TOKEN}`, 'User-Agent': 'sado-bot' },
  });
  const sha = check.ok ? (await check.json()).sha : undefined;

  const html = `<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#f5f7fa;color:#111827;display:grid;place-items:center;min-height:100vh;margin:0}
    .card{width:min(420px,92vw);background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:24px}
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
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
  return res.ok;
}

let offset = 0;
setInterval(async () => {
  if (!BOT_TOKEN) return;
  try {
    const data = await tg('getUpdates', { offset, timeout: 10 });
    if (!data.ok) return;
    for (const upd of data.result) {
      offset = upd.update_id + 1;
      const msg = upd.message;
      if (!msg?.text) continue;

      if (msg.text.startsWith('/buildsite')) {
        const title = msg.text.replace('/buildsite', '').trim() || 'SADO Site';
        const ok = await updateIndexHtml(title);
        await tg('sendMessage', {
          chat_id: msg.chat.id,
          text: ok ? `index.html yeniləndi: ${title}` : 'GitHub yeniləməsində xəta oldu.',
        });
      }
    }
  } catch {}
}, 2000);
