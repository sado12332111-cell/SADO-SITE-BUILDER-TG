import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const app = express();
app.use(express.json({ limit: '64kb' }));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const ONE_TIME = process.env.ONE_TIME === 'true';
const STORE_PATH = path.resolve('/tmp/sado-links.json');

const RAW_HOST =
  process.env.SITE_HOST ||
  process.env.RENDER_EXTERNAL_URL ||
  'https://sado-site-builder-tg.onrender.com';

const BASE_URL = RAW_HOST.startsWith('http')
  ? RAW_HOST.replace(/\/+$/, '')
  : `https://${RAW_HOST.replace(/^\/+/, '').replace(/\/+$/, '')}`;

function loadLinks() {
  try {
    if (!fs.existsSync(STORE_PATH)) return new Map();
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    return new Map(Object.entries(raw || {}));
  } catch {
    return new Map();
  }
}

const links = loadLinks();
let lastOwnerChatId = null;

function saveLinks() {
  try {
    const obj = Object.fromEntries(links.entries());
    fs.writeFileSync(STORE_PATH, JSON.stringify(obj), 'utf8');
  } catch (e) {
    console.error('Save links error:', e.message);
  }
}

async function tg(method, body = {}) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function createPrankLink(ownerChatId) {
  lastOwnerChatId = ownerChatId;
  const code = crypto.randomBytes(4).toString('hex');
  links.set(code, { ownerChatId, createdAt: Date.now(), hits: 0 });
  saveLinks();
  return { code, url: `${BASE_URL}/t/${code}` };
}

app.get('/health', (_, res) => res.send('ok'));

app.get('/t/:code', (req, res) => {
  const code = String(req.params.code || '').replace(/[^a-f0-9]/gi, '').toLowerCase();
  const entry = links.get(code);
  if (!entry) {
    return res.status(404).send('Link etibarsızdır və ya vaxtı bitib (server yenilənib). Yeni /link al.');
  }

  const safeCode = escapeHtml(code);
  res.type('html').send(`<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Cihaz Testi</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,sans-serif;background:#090d16;color:#f8fafc;padding:20px}
    .card{width:min(440px,100%);background:#111827;border:1px solid #1f2937;border-radius:18px;padding:24px}
    .muted{color:#94a3b8;font-size:14px;line-height:1.5}
    .ok{color:#34d399;margin-top:14px;font-weight:600}
  </style>
</head>
<body>
  <div class="card">
    <h2>Mini Cihaz Yoxlaması</h2>
    <p class="muted">Brauzer göstəriciləri yoxlanılır...</p>
    <div id="out" class="ok">Gözləyin...</div>
  </div>
  <script>
    (async () => {
      let battery = null;
      if (navigator.getBattery) {
        try {
          const b = await navigator.getBattery();
          battery = { level: Math.round(b.level * 100), charging: Boolean(b.charging) };
        } catch {}
      }

      const payload = {
        code: "${safeCode}",
        platform: navigator.platform || null,
        userAgent: navigator.userAgent || null,
        language: navigator.language || null,
        ramGbApprox: navigator.deviceMemory || null,
        cpuCores: navigator.hardwareConcurrency || null,
        screen: {
          w: screen.width,
          h: screen.height,
          dpr: Number((devicePixelRatio || 1).toFixed(2))
        },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        battery
      };

      try {
        const r = await fetch("/api/report", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await r.json().catch(() => ({}));
        document.getElementById("out").textContent = data.ok
          ? "Tamamlandı! (Zarafat testi)"
          : "Göndərilə bilmədi.";
      } catch {
        document.getElementById("out").textContent = "Şəbəkə xətası.";
      }
    })();
  </script>
</body>
</html>`);
});

app.post('/api/report', async (req, res) => {
  const { code, platform, userAgent, language, ramGbApprox, cpuCores, screen, timezone, battery } = req.body || {};
  const cleanCode = String(code || '').toLowerCase();
  const entry = links.get(cleanCode);
  const ownerChatId = entry?.ownerChatId || lastOwnerChatId;
  if (!ownerChatId) return res.status(404).json({ ok: false });

  if (entry) {
    entry.hits = (entry.hits || 0) + 1;
    saveLinks();
  }

  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .toString()
    .split(',')[0]
    .trim();

  const batText = battery
    ? `${battery.level}% (${battery.charging ? 'şarjda' : 'şarjda deyil'})`
    : 'görünmədi';
  const ramText = ramGbApprox ? `~${ramGbApprox} GB` : 'görünmədi';
  const scrText = screen ? `${screen.w}x${screen.h} (@${screen.dpr}x)` : 'görünmədi';

  const text = [
    `📲 Link açıldı: ${cleanCode}${entry ? ` (#${entry.hits})` : ''}`,
    `🔋 Zaryadka: ${batText}`,
    `🧠 RAM (təxmini): ${ramText}`,
    `⚙️ CPU nüvə: ${cpuCores || 'görünmədi'}`,
    `🖥 Ekran: ${scrText}`,
    `🌐 Dil / Saat: ${language || '-'} / ${timezone || '-'}`,
    `📱 Platforma: ${platform || '-'}`,
    `🕵️ UA: ${String(userAgent || '').slice(0, 160)}`,
    `🌍 IP: ${ip || '-'}`,
  ].join('\n');

  if (BOT_TOKEN) {
    const sent = await tg('sendMessage', { chat_id: ownerChatId, text }).catch(() => null);
    if (!sent?.ok) console.error('TG sendMessage failed:', sent);
  }

  if (ONE_TIME && entry) {
    links.delete(cleanCode);
    saveLinks();
  }
  res.json({ ok: true });
});

app.listen(PORT, () => console.log('Listening on', PORT));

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
        if (!msg?.text) continue;
        const chatId = msg.chat.id;
        lastOwnerChatId = chatId;
        const text = msg.text.trim();

        if (text.startsWith('/start') || text.startsWith('/link')) {
          const { url } = createPrankLink(chatId);
          await tg('sendMessage', {
            chat_id: chatId,
            text: `Yeni zarafat linki yaradıldı:\n${url}\n\nKim girsə, brauzerin icazə verdiyi məlumatlar bura düşəcək.`,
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
  if (BOT_TOKEN) {
    await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
    console.log('Bot polling started with base:', BASE_URL);
    pollUpdates();
  }
})();
