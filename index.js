import express from 'express';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import crypto from 'crypto';

const app = express();
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const SITE_HOST = (process.env.SITE_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

const ROOT_DIR = path.resolve('/tmp/sado-sites');
fs.mkdirSync(ROOT_DIR, { recursive: true });

// chatId -> { slug, title, step, pendingName, files, history }
const drafts = new Map();
const chats = new Map();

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
  const clean = String(title || 'sado')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 22);
  const id = crypto.randomBytes(2).toString('hex');
  return `${clean || 'sado'}-${id}`;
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

async function tgSendDocument(chatId, fileName, content, caption = '') {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  const blob = new Blob([Buffer.from(content, 'utf8')], { type: 'application/octet-stream' });
  form.append('document', blob, path.basename(fileName));

  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
    method: 'POST',
    body: form,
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

function getPublicUrl(req, slug) {
  const host = SITE_HOST || req.headers['x-forwarded-host'] || req.get('host') || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}/v/${slug}/`;
}

function renderFallbackViewer(siteDir, slug, rawSubPath) {
  const files = fs.readdirSync(siteDir).filter((f) => fs.statSync(path.join(siteDir, f)).isFile());
  const entry =
    files.find((f) => f.toLowerCase().endsWith('.js')) ||
    files[0];
  if (!entry) return null;

  const code = escapeHtml(fs.readFileSync(path.join(siteDir, entry), 'utf8'));
  return `<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(slug)} — ${escapeHtml(entry)}</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#0b1120;color:#e2e8f0;margin:0;padding:20px}
    .box{max-width:860px;margin:0 auto;background:#111827;border:1px solid #1f2937;border-radius:14px;padding:18px}
    pre{overflow:auto;background:#020617;padding:14px;border-radius:10px}
    a{color:#38bdf8}
  </style>
</head>
<body>
  <div class="box">
    <h3>${escapeHtml(entry)}</h3>
    <p>Fayllar: ${files.map((f) => `<a href="./${encodeURIComponent(f)}">${escapeHtml(f)}</a>`).join(' · ')}</p>
    <pre><code>${code}</code></pre>
  </div>
</body>
</html>`;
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
    const fallbackIndex = path.join(siteDir, 'index.html');
    if (fs.existsSync(fallbackIndex)) {
      target = fallbackIndex;
    } else {
      const viewer = renderFallbackViewer(siteDir, safeSlug, rel);
      if (viewer) return res.type('html').send(viewer);
      return res.status(404).send('Fayl tapılmadı.');
    }
  }

  res.setHeader('Content-Type', getContentType(target));
  return res.sendFile(target);
}

app.get('/health', (_, res) => res.send('ok'));
app.get('/v/:slug', (req, res) => serveSiteFile(req.params.slug, 'index.html', res));
app.get(/^\/v\/([^/]+)\/(.*)$/, (req, res) => serveSiteFile(req.params[0], req.params[1], res));

let lastHost = '';
let lastProto = 'https';
app.use((req, _res, next) => {
  lastHost = SITE_HOST || req.headers['x-forwarded-host'] || req.get('host') || lastHost;
  lastProto = req.headers['x-forwarded-proto'] || lastProto;
  next();
});

app.listen(PORT, () => {
  console.log('HTTP server listening on', PORT);
});

async function askAi(chatId, userText) {
  const hist = chats.get(chatId) || [];
  hist.push({ role: 'user', text: userText });
  if (hist.length > 10) hist.splice(0, hist.length - 10);
  chats.set(chatId, hist);

  if (GEMINI_API_KEY) {
    try {
      const contents = hist.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      }));
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: 'Sən SADO AI-sən. Azərbaycan dilində qısa, aydın və təbii cavab ver.' }],
            },
            contents,
          }),
        }
      );
      const data = await r.json();
      const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (reply) {
        hist.push({ role: 'assistant', text: reply });
        return reply;
      }
    } catch {}
  }

  const reply = `Anladım: "${userText}". İstəsən «sayt yarat ...» yaz, dərhal hazırlayım; ya da /buildsite ilə paneli aç.`;
  hist.push({ role: 'assistant', text: reply });
  return reply;
}

function generateSiteFilesFromPrompt(prompt) {
  const cleanPrompt = prompt.replace(/^(sayt\s*yarat|site\s*yarat|yarat)\s*/i, '').trim() || 'SADO Sayt';
  const title = cleanPrompt.slice(0, 60);
  const safeTitle = escapeHtml(title);

  const indexHtml = `<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="./style.css" />
</head>
<body>
  <main class="wrap">
    <span class="tag">SADO AI</span>
    <h1>${safeTitle}</h1>
    <p id="desc">Sorğuna uyğun avtomatik yaradılmış səhifə.</p>
    <button id="btn" type="button">Aksiyanı yoxla</button>
    <div id="status" class="status"></div>
  </main>
  <script src="./app.js"></script>
</body>
</html>`;

  const styleCss = `*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#090d16;color:#f8fafc;padding:20px}
.wrap{width:min(520px,100%);background:#111827;border:1px solid #1f2937;border-radius:20px;padding:28px}
.tag{display:inline-block;font-size:12px;padding:4px 10px;border-radius:999px;background:#2563eb22;color:#60a5fa;border:1px solid #2563eb55}
h1{margin:14px 0 8px;font-size:28px}
p{color:#94a3b8;line-height:1.5}
button{margin-top:14px;border:0;border-radius:12px;padding:12px 18px;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
.status{margin-top:14px;color:#34d399;font-size:14px}`;

  const appJs = `const btn = document.getElementById('btn');
const statusEl = document.getElementById('status');
let count = 0;
if (btn && statusEl) {
  btn.addEventListener('click', () => {
    count += 1;
    statusEl.textContent = 'Aktivdir · klik: ' + count;
  });
}`;

  return {
    title,
    files: {
      'index.html': indexHtml,
      'style.css': styleCss,
      'app.js': appJs,
    },
  };
}

function writeAndValidateDraft(chatId, draft) {
  const entries = Object.entries(draft.files);
  if (!entries.length) {
    return { ok: false, message: 'Heç bir fayl yoxdur.' };
  }

  const errors = [];
  for (const [rel, content] of entries) {
    const err = validateFile(rel, content);
    if (err) errors.push(err);
  }
  if (errors.length) {
    return { ok: false, message: `❌ Sintaksis xətası — yaradılmadı:\n\n${errors.join('\n').slice(0, 3500)}` };
  }

  const siteDir = path.resolve(ROOT_DIR, draft.slug);
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });

  for (const [rel, content] of entries) {
    const fullPath = path.resolve(siteDir, rel);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }

  const base = lastHost ? `${lastProto}://${lastHost}` : '';
  const url = base ? `${base}/v/${draft.slug}/` : `/v/${draft.slug}/`;
  return { ok: true, url, count: entries.length };
}

let offset = 0;
let polling = false;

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
            const entries = Object.entries(draft.files);
            if (!entries.length) {
              await tg('sendMessage', {
                chat_id: chatId,
                text: 'Hələ fayl yoxdur.',
                reply_markup: panelKeyboard(),
              });
            } else {
              for (const [rel, content] of entries) {
                await tgSendDocument(chatId, rel, content, `📄 ${rel}`);
              }
              await tg('sendMessage', {
                chat_id: chatId,
                text: `Cəmi ${entries.length} fayl göndərildi.`,
                reply_markup: panelKeyboard(),
              });
            }
          } else if (action === 'new_file') {
            draft.step = 'wait_name';
            draft.pendingName = '';
            await tg('sendMessage', {
              chat_id: chatId,
              text: 'Faylın adını yaz (məsələn: index.html, style.css, app.js):',
            });
          } else if (action === 'build') {
            const res = writeAndValidateDraft(chatId, draft);
            if (!res.ok) {
              await tg('sendMessage', { chat_id: chatId, text: res.message, reply_markup: panelKeyboard() });
            } else {
              drafts.delete(chatId);
              await tg('sendMessage', {
                chat_id: chatId,
                text: `✅ Hazırdır (${res.count} fayl)\n${res.url}`,
              });
            }
          } else if (action === 'cancel') {
            drafts.delete(chatId);
            await tg('sendMessage', { chat_id: chatId, text: 'Ləğv edildi.' });
          }
          continue;
        }

        const msg = upd.message;
        if (!msg) continue;
        const chatId = msg.chat.id;
        const text = (msg.text || '').trim();

        if (text.startsWith('/start')) {
          const rest = text.replace(/^\/start(@\w+)?/i, '').trim();
          if (rest) {
            const built = generateSiteFilesFromPrompt(rest);
            const slug = makeSlug(built.title);
            const res = writeAndValidateDraft(chatId, { slug, title: built.title, files: built.files });
            await tg('sendMessage', {
              chat_id: chatId,
              text: res.ok ? `✅ Sayt yaradıldı: ${res.url}` : res.message,
            });
          } else {
            await tg('sendMessage', {
              chat_id: chatId,
              text: 'Salam! Mənimlə normal AI kimi danışa bilərsən, «sayt yarat ...» deyə bilərsən və ya /buildsite <ad> ilə panel aça bilərsən.',
              reply_markup: panelKeyboard(),
            });
          }
          continue;
        }

        if (/^\/build(\s*site)?(\s|$)/i.test(text)) {
          const title = text.replace(/^\/build(\s*site)?(@\w+)?/i, '').trim() || 'SADO Site';
          const slug = makeSlug(title);
          drafts.set(chatId, { slug, title, step: null, pendingName: '', files: {} });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `🛠 Panel: ${title}`,
            reply_markup: panelKeyboard(),
          });
          continue;
        }

        const draft = drafts.get(chatId);

        if (draft?.step === 'wait_name' && text) {
          const rel = sanitizeRelPath(text);
          if (!rel) {
            await tg('sendMessage', { chat_id: chatId, text: 'Ad səhvdir. Yenidən yaz:' });
            continue;
          }
          draft.pendingName = rel;
          draft.step = 'wait_code';
          await tg('sendMessage', { chat_id: chatId, text: `${rel} üçün kodu göndər:` });
          continue;
        }

        if (draft?.step === 'wait_code' && text) {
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
          const targetDraft = draft || (() => {
            const d = { slug: makeSlug(rel), title: rel, step: null, pendingName: '', files: {} };
            drafts.set(chatId, d);
            return d;
          })();
          const info = await tg('getFile', { file_id: msg.document.file_id });
          if (info.ok && info.result?.file_path) {
            const fileRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${info.result.file_path}`);
            targetDraft.files[rel] = Buffer.from(await fileRes.arrayBuffer()).toString('utf8');
            await tg('sendMessage', {
              chat_id: chatId,
              text: `📥 Əlavə olundu: ${rel}`,
              reply_markup: panelKeyboard(),
            });
          }
          continue;
        }

        if (text) {
          if (/^(sayt\s*yarat|site\s*yarat|yarat)\b/i.test(text)) {
            const built = generateSiteFilesFromPrompt(text);
            const slug = makeSlug(built.title);
            const res = writeAndValidateDraft(chatId, { slug, title: built.title, files: built.files });
            await tg('sendMessage', {
              chat_id: chatId,
              text: res.ok ? `✅ Sayt yaradıldı: ${res.url}` : res.message,
              reply_markup: panelKeyboard(),
            });
            continue;
          }

          const reply = await askAi(chatId, text);
          await tg('sendMessage', { chat_id: chatId, text: reply });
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
