import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.PUBLIC_URL || 'https://sado-site-builder-tg.onrender.com';
const SITES_DIR = '/tmp/sado-sites';

fs.mkdirSync(SITES_DIR, { recursive: true });

const BOT_TOKEN = process.env.BOT_TOKEN;
const GH_TOKEN = process.env.GH_TOKEN;
const GH_OWNER = process.env.GH_OWNER || 'sado12332111-cell';
const GH_REPO = process.env.GH_REPO || 'SADO-SITE-BUILDER-TG';
const GH_BRANCH = process.env.GH_BRANCH || 'main';
const SYNC_GITHUB = process.env.SYNC_GITHUB === 'true'; // true etsen GitHub-a da yazir

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function makeSlug(title) {
  const clean = title
    .toLowerCase()
    .replace(/[^a-z0-9əüöğıçş\s-]/gi, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 32);
  const id = crypto.randomBytes(3).toString('hex');
  return `${clean || 'sayt'}-${id}`;
}

function buildHtml(title, subtitle = 'Bot tərəfindən yaradılmış səhifə') {
  const safeTitle = escapeHtml(title);
  const safeSub = escapeHtml(subtitle);
  return `<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: system-ui, -apple-system, sans-serif;
      background: linear-gradient(135deg, #0f172a, #1e293b);
      color: #f8fafc;
      padding: 20px;
    }
    .card {
      width: min(460px, 100%);
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 20px;
      padding: 28px;
      backdrop-filter: blur(8px);
    }
    h1 { margin: 0 0 10px; font-size: 28px; }
    p { margin: 0; color: #cbd5e1; line-height: 1.5; }
    .badge {
      display: inline-block;
      margin-top: 18px;
      font-size: 12px;
      padding: 6px 10px;
      border-radius: 999px;
      background: #22c55e22;
      color: #4ade80;
      border: 1px solid #22c55e55;
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeSub}</p>
    <div class="badge">SADO SITE BUILDER • LIVE</div>
  </div>
</body>
</html>`;
}

app.get('/health', (_, res) => res.send('ok'));

app.get('/s/:slug', (req, res) => {
  const safeSlug = path.basename(req.params.slug);
  const filePath = path.join(SITES_DIR, `${safeSlug}.html`);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('Sayt tapılmadı.');
  }
  res.type('html').sendFile(filePath);
});

app.listen(PORT, () => {
  console.log('HTTP server listening on', PORT);
});

async function tg(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function syncGithubIndex(html, title) {
  if (!SYNC_GITHUB || !GH_TOKEN) return;
  const apiUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/index.html`;
  const encBranch = encodeURIComponent(GH_BRANCH);
  const check = await fetch(`${apiUrl}?ref=${encBranch}`, {
    headers: { Authorization: `Bearer ${GH_TOKEN}`, 'User-Agent': 'sado-bot' },
  });
  const sha = check.ok ? (await check.json()).sha : undefined;
  await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': 'sado-bot',
    },
    body: JSON.stringify({
      message: `Create site: ${title}`,
      content: Buffer.from(html, 'utf8').toString('base64'),
      branch: GH_BRANCH,
      ...(sha ? { sha } : {}),
    }),
  }).catch(() => {});
}

let offset = 0;
let polling = false;

async function pollUpdates() {
  if (!BOT_TOKEN) return;
  if (polling) return;
  polling = true;

  try {
    const data = await tg('getUpdates', { offset, timeout: 20 });
    if (data.ok) {
      for (const upd of data.result || []) {
        offset = upd.update_id + 1;
        const msg = upd.message;
        if (!msg?.text) continue;

        if (msg.text.startsWith('/start')) {
          await tg('sendMessage', {
            chat_id: msg.chat.id,
            text: 'Hazırdır! Yeni sayt yaratmaq üçün:\n/buildsite Başlıq | Qısa mətn',
          });
          continue;
        }

        if (msg.text.startsWith('/buildsite')) {
          const raw = msg.text.replace(/^\/buildsite(@\w+)?/i, '').trim() || 'SADO Site';
          const [titlePart, subtitlePart] = raw.split('|').map((s) => s.trim());
          const title = titlePart || 'SADO Site';
          const slug = makeSlug(title);
          const html = buildHtml(title, subtitlePart || 'Bot tərəfindən birbaşa yaradılmış səhifə.');

          fs.writeFileSync(path.join(SITES_DIR, `${slug}.html`), html, 'utf8');
          syncGithubIndex(html, title);

          const url = `${BASE_URL}/s/${slug}`;
          await tg('sendMessage', {
            chat_id: msg.chat.id,
            text: `Sayt yaradıldı!\nLink: ${url}`,
          });
        }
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
  await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
  console.log('Bot polling started');
  pollUpdates();
})();
