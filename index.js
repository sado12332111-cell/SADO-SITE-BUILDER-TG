import express from 'express';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import crypto from 'crypto';

const app = express();
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const CUSTOM_HOST = (process.env.SITE_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

const ROOT_DIR = path.resolve('/tmp/sado-sites');
fs.mkdirSync(ROOT_DIR, { recursive: true });

// chatId -> { slug, title, step: null | 'wait_name' | 'wait_code', pendingName: '', files: {} }
const drafts = new Map();

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function sanitizeRelPath(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');
  if (!cleaned || cleaned.includes('..')) return null;
  return cleaned;
}

function makeSlug(title) {
  const clean = String(title || 'site')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  const id = crypto.randomBytes(2).toString('hex');
  return `${clean || 'site'}-${id}`;
}

function getBaseUrl(req) {
  if (CUSTOM_HOST) return `https://${CUSTOM_HOST}`;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
  };
  return map[ext] || 'application/octet-stream';
}

function validateFile(relPath, content) {
  const ext = path.extname(relPath).toLowerCase();

  if (ext === '.json') {
    try {
      JSON.parse(content);
      return null;
    } catch (err) {
      return `${relPath} (JSON): ${err.message}`;
    }
  }

  if (ext === '.js' || ext === '.mjs') {
    try {
      new vm.Script(content, { filename: relPath });
      return null;
    } catch (err) {
      return `${relPath} (JS Syntax): ${err.message}`;
    }
  }

  if (ext === '.html' || ext === '.htm') {
    const openScript = (content.match(/<script\b[^>]*>/gi) || []).length;
    const closeScript = (content.match(/<\/script>/gi) || []).length;
    if (openScript !== closeScript) {
      return `${relPath} (HTML): <script> və </script> sayı uyğun deyil`;
    }
  }

  return null;
}

async function tg(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

function panelKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '📁 Fayllar', callback_data: 'files' },
        { text: '➕ Yeni fayl', callback_data: 'new_file' },
      ],
      [
        { text: '🚀 Yarat', callback_data: 'build' },
        { text: '🗑 Ləğv et', callback_data: 'cancel' },
      ],
    ],
  };
}

function serveSiteFile(slug, rawSubPath, res) {
  const safeSlug = path.basename(slug);
  const siteDir = path.resolve(ROOT_DIR, safeSlug);
  if (!fs.existsSync(siteDir)) {
    return res.status(404).send('Sayt tapılmadı.');
  }

  const rel = sanitizeRelPath(rawSubPath || 'index.html') || 'index.html';
  let target = path.resolve(siteDir, rel);

  if (!target.startsWith(siteDir)) {
    return res.status(403).send('İcazə yoxdur.');
  }

  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!fs.existsSync(target)) {
    const files = fs.readdirSync(siteDir);
    const entry = files.includes('index.js') ? 'index.js' : files[0];
    if (!entry) return res.status(404).send('Fayl tapılmadı.');

    const code = escapeHtml(fs.readFileSync(path.join(siteDir, entry), 'utf8'));
    return res.type('html').send(`<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(safeSlug)} — ${escapeHtml(entry)}</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:24px}
    .box{max-width:820px;margin:0 auto;background:#1e293b;border-radius:14px;padding:20px}
    pre{overflow:auto;background:#0b1120;padding:16px;border-radius:10px}
    a{color:#38bdf8}
  </style>
</head>
<body>
  <div class="box">
    <h3>index.html tapılmadı — fayl: ${escapeHtml(entry)}</h3>
    <p>Fayllar: ${files.map((f) => `<a href="./${encodeURIComponent(f)}">${escapeHtml(f)}</a>`).join(' · ')}</p>
    <pre><code>${code}</code></pre>
  </div>
</body>
</html>`);
  }

  res.setHeader('Content-Type', getContentType(target));
  return res.sendFile(target);
}

app.get('/health', (_, res) => res.send('ok'));
app.get('/site/:slug', (req, res) => serveSiteFile(req.params.slug, 'index.html', res));
app.get(/^\/site\/([^/]+)\/(.*)$/, (req, res) => serveSiteFile(req.params[0], req.params[1], res));

let lastBaseUrl = '';
app.use((req, _res, next) => {
  lastBaseUrl = getBaseUrl(req);
  next();
});

app.listen(PORT, () => {
  console.log('HTTP server listening on', PORT);
});

let offset = 0;
let polling = false;

async function createSiteFromDraft(chatId, draft, baseUrl) {
  const entries = Object.entries(draft.files);
  if (!entries.length) {
    await tg('sendMessage', {
      chat_id: chatId,
      text: 'Heç bir fayl əlavə olunmayıb.',
      reply_markup: panelKeyboard(),
    });
    return;
  }

  const errors = [];
  for (const [rel, content] of entries) {
    const err = validateFile(rel, content);
    if (err) errors.push(err);
  }

  if (errors.length) {
    await tg('sendMessage', {
      chat_id: chatId,
      text: `❌ Sintaksis xətası — sayt YARADILMADI:\n\n${errors.join('\n').slice(0, 3500)}`,
      reply_markup: panelKeyboard(),
    });
    return;
  }

  const siteDir = path.resolve(ROOT_DIR, draft.slug);
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });

  for (const [rel, content] of entries) {
    const fullPath = path.resolve(siteDir, rel);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }

  drafts.delete(chatId);
  const url = `${baseUrl || lastBaseUrl}/site/${draft.slug}/`;
  await tg('sendMessage', {
    chat_id: chatId,
    text: `✅ Sayt hazırlandı (${entries.length} fayl)\n${url}`,
  });
}

async function pollUpdates() {
  if (!BOT_TOKEN || polling) return;
  polling = true;

  try {
    const data = await tg('getUpdates', { offset, timeout: 20 });
    if (data.ok) {
      for (const upd of data.result || []) {
        offset = upd.update_id + 1;

        if (upd.callback_query) {
          const cq = upd.callback_query;
          const chatId = cq.message?.chat?.id;
          const action = cq.data;
          await tg('answerCallbackQuery', { callback_query_id: cq.id }).catch(() => {});
          if (!chatId) continue;

          const draft = drafts.get(chatId);
          if (!draft) {
            await tg('sendMessage', { chat_id: chatId, text: 'Əvvəl /buildsite <ad> yaz.' });
            continue;
          }

          if (action === 'files') {
            const names = Object.keys(draft.files);
            await tg('sendMessage', {
              chat_id: chatId,
              text: names.length ? `Fayllar:\n• ${names.join('\n• ')}` : 'Hələ fayl yoxdur.',
              reply_markup: panelKeyboard(),
            });
          } else if (action === 'new_file') {
            draft.step = 'wait_name';
            draft.pendingName = '';
            await tg('sendMessage', {
              chat_id: chatId,
              text: 'Yuxarı xana — faylın adını yaz (məsələn: index.html və ya index.js):',
            });
          } else if (action === 'build') {
            await createSiteFromDraft(chatId, draft, lastBaseUrl);
          } else if (action === 'cancel') {
            drafts.delete(chatId);
            await tg('sendMessage', { chat_id: chatId, text: 'Qaralama silindi.' });
          }
          continue;
        }

        const msg = upd.message;
        if (!msg) continue;
        const chatId = msg.chat.id;
        const text = (msg.text || '').trim();

        if (/^\/build(\s*site)?(\s|$)/i.test(text)) {
          const title = text.replace(/^\/build(\s*site)?(@\w+)?/i, '').trim() || 'SADO Site';
          const slug = makeSlug(title);
          drafts.set(chatId, { slug, title, step: null, pendingName: '', files: {} });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `🛠 Panel: ${title}\nFayl əlavə et və ya yarat:`,
            reply_markup: panelKeyboard(),
          });
          continue;
        }

        const draft = drafts.get(chatId);
        if (!draft) continue;

        if (draft.step === 'wait_name' && text) {
          const rel = sanitizeRelPath(text);
          if (!rel) {
            await tg('sendMessage', { chat_id: chatId, text: 'Ad səhvdir. Yenidən yaz (məsələn: app.js):' });
            continue;
          }
          draft.pendingName = rel;
          draft.step = 'wait_code';
          await tg('sendMessage', {
            chat_id: chatId,
            text: `Ad: ${rel}\nİndi aşağıya kodunu/mətnini göndər:`,
          });
          continue;
        }

        if (draft.step === 'wait_code' && text) {
          const rel = draft.pendingName;
          draft.files[rel] = text;
          draft.step = null;
          draft.pendingName = '';
          await tg('sendMessage', {
            chat_id: chatId,
            text: `💾 Yazıldı: ${rel}`,
            reply_markup: panelKeyboard(),
          });
          continue;
        }

        if (msg.document) {
          const rel = sanitizeRelPath(msg.document.file_name);
          if (!rel) continue;
          const info = await tg('getFile', { file_id: msg.document.file_id });
          if (info.ok && info.result?.file_path) {
            const fileRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${info.result.file_path}`);
            draft.files[rel] = Buffer.from(await fileRes.arrayBuffer()).toString('utf8');
            await tg('sendMessage', {
              chat_id: chatId,
              text: `📥 Fayl əlavə olundu: ${rel}`,
              reply_markup: panelKeyboard(),
            });
          }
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
