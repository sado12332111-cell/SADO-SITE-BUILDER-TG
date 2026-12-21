import express from 'express';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import crypto from 'crypto';

const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.PUBLIC_URL || 'https://sado-site-builder-tg.onrender.com';
const SITES_DIR = '/tmp/sado-sites';
const BOT_TOKEN = process.env.BOT_TOKEN;

fs.mkdirSync(SITES_DIR, { recursive: true });

// chatId -> { slug, title, files: { [relPath]: content } }
const drafts = new Map();

function sanitizeRelPath(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');
  if (!cleaned || cleaned.includes('..')) return null;
  return cleaned;
}

function makeSlug(title) {
  const clean = String(title || 'sayt')
    .toLowerCase()
    .replace(/[^a-z0-9əüöğıçş\s-]/gi, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 28);
  const id = crypto.randomBytes(2).toString('hex');
  return `${clean || 'sayt'}-${id}`;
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
      // Syntax-only check without executing code
      new vm.Script(content, { filename: relPath });
      return null;
    } catch (err) {
      const loc = err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err.message;
      return `${relPath} (JS Syntax): ${loc}`;
    }
  }

  if (ext === '.html' || ext === '.htm') {
    const openScript = (content.match(/<script\b[^>]*>/gi) || []).length;
    const closeScript = (content.match(/<\/script>/gi) || []).length;
    if (openScript !== closeScript) {
      return `${relPath} (HTML): <script> və </script> sayı uyğun gəlmir (${openScript} vs ${closeScript})`;
    }
    const openStyle = (content.match(/<style\b[^>]*>/gi) || []).length;
    const closeStyle = (content.match(/<\/style>/gi) || []).length;
    if (openStyle !== closeStyle) {
      return `${relPath} (HTML): <style> və </style> sayı uyğun gəlmir (${openStyle} vs ${closeStyle})`;
    }
  }

  return null;
}

function parseFileBlocks(text) {
  // Dəstəklənən formatlar:
  // file: index.js
  // ```js
  // ...
  // ```
  // və ya:
  // --- file: package.json ---
  const results = [];
  const regex = /(?:---\s*)?(?:create\s+file|file)\s*:\s*([^\n-]+?)(?:\s*---)?\s*\n(?:```[\w-]*\n)?([\s\S]*?)(?:\n```|$)/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const rel = sanitizeRelPath(match[1]);
    if (rel) {
      results.push({ rel, content: match[2] });
    }
  }
  return results;
}

async function tg(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function downloadTelegramFile(fileId) {
  const info = await tg('getFile', { file_id: fileId });
  if (!info.ok || !info.result?.file_path) {
    throw new Error('Telegram fayl yolu alınmadı');
  }
  const url = `https://api.telegram.org/file/bot${BOT_TOKEN}/${info.result.file_path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fayl yüklənmədi: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer()).toString('utf8');
}

app.get('/health', (_, res) => res.send('ok'));

// Yaradılmış saytın fayllarını servis edir: /p/<slug>/ və ya /p/<slug>/app.js
app.get('/p/:slug/*', (req, res) => {
  const safeSlug = path.basename(req.params.slug);
  const subPath = sanitizeRelPath(req.params[0] || 'index.html');
  if (!subPath) return res.status(400).send('Yanlış yol.');

  const baseDir = path.join(SITES_DIR, safeSlug);
  const target = path.join(baseDir, subPath);
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    return res.status(404).send('Fayl tapılmadı.');
  }
  res.sendFile(target);
});

app.get('/p/:slug', (req, res) => {
  const safeSlug = path.basename(req.params.slug);
  const indexPath = path.join(SITES_DIR, safeSlug, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  return res.status(404).send('index.html tapılmadı.');
});

app.listen(PORT, () => {
  console.log('HTTP server listening on', PORT);
});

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
        const msg = upd.message;
        if (!msg) continue;
        const chatId = msg.chat.id;
        const text = (msg.text || '').trim();

        if (text.startsWith('/start')) {
          await tg('sendMessage', {
            chat_id: chatId,
            text: [
              'Əmrlər:',
              '1) /buildsite <ad> — yeni layihə qaralaması açır',
              '2) Fayl at (document) və ya mətnlə yaz:',
              '   file: package.json',
              '   { ... }',
              '3) /done — sintaksisi yoxlayır, səhv yoxdursa saytı yaradır',
              '4) /cancel — qaralamanı silir',
            ].join('\n'),
          });
          continue;
        }

        if (/^\/build(\s*site)?(\s|$)/i.test(text)) {
          const title = text.replace(/^\/build(\s*site)?(@\w+)?/i, '').trim() || 'SADO Site';
          const slug = makeSlug(title);
          drafts.set(chatId, { slug, title, files: {} });
          await tg('sendMessage', {
            chat_id: chatId,
            text: `Qaralama açıldı: ${title} (${slug})\nİndi faylları at və ya "file: index.js" formatında yaz. Bitəndə /done yaz.`,
          });
          continue;
        }

        if (text.startsWith('/cancel')) {
          drafts.delete(chatId);
          await tg('sendMessage', { chat_id: chatId, text: 'Qaralama ləğv edildi.' });
          continue;
        }

        if (text.startsWith('/done')) {
          const draft = drafts.get(chatId);
          if (!draft) {
            await tg('sendMessage', { chat_id: chatId, text: 'Aktiv qaralama yoxdur. Əvvəl /buildsite <ad> yaz.' });
            continue;
          }

          const entries = Object.entries(draft.files);
          if (entries.length === 0) {
            await tg('sendMessage', { chat_id: chatId, text: 'Heç bir fayl əlavə edilməyib. Yaratma dayandırıldı.' });
            continue;
          }

          const errors = [];
          for (const [rel, content] of entries) {
            const err = validateFile(rel, content);
            if (err) errors.push(err);
          }

          if (errors.length > 0) {
            await tg('sendMessage', {
              chat_id: chatId,
              text: `❌ Sintaksis xətası tapıldı, sayt YARADILMADI:\n\n${errors.join('\n\n').slice(0, 3500)}`,
            });
            continue;
          }

          const targetDir = path.join(SITES_DIR, draft.slug);
          fs.rmSync(targetDir, { recursive: true, force: true });
          fs.mkdirSync(targetDir, { recursive: true });

          for (const [rel, content] of entries) {
            const fullPath = path.join(targetDir, rel);
            fs.mkdirSync(path.dirname(fullPath), { recursive: true });
            fs.writeFileSync(fullPath, content, 'utf8');
          }

          drafts.delete(chatId);
          await tg('sendMessage', {
            chat_id: chatId,
            text: `✅ Sayt yaradıldı (${entries.length} fayl): ${BASE_URL}/p/${draft.slug}/`,
          });
          continue;
        }

        // Telegram fayl (document) qəbulu
        if (msg.document) {
          const draft = drafts.get(chatId);
          if (!draft) {
            await tg('sendMessage', { chat_id: chatId, text: 'Əvvəl /buildsite <ad> yaz, sonra fayl at.' });
            continue;
          }
          const rel = sanitizeRelPath(msg.document.file_name);
          if (!rel) {
            await tg('sendMessage', { chat_id: chatId, text: 'Fayl adı düzgün deyil.' });
            continue;
          }
          try {
            const content = await downloadTelegramFile(msg.document.file_id);
            draft.files[rel] = content;
            await tg('sendMessage', { chat_id: chatId, text: `Əlavə olundu: ${rel}` });
          } catch (e) {
            await tg('sendMessage', { chat_id: chatId, text: `Fayl oxunmadı: ${e.message}` });
          }
          continue;
        }

        // Mətn daxilində fayl blokları
        if (text) {
          const draft = drafts.get(chatId);
          const blocks = parseFileBlocks(text);
          if (draft && blocks.length > 0) {
            for (const b of blocks) draft.files[b.rel] = b.content;
            await tg('sendMessage', {
              chat_id: chatId,
              text: `Əlavə olundu: ${blocks.map((b) => b.rel).join(', ')}`,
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
