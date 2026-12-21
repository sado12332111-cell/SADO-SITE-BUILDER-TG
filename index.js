import express from 'express';
import crypto from 'crypto';

const app = express();
app.use(express.json({ limit: '64kb' }));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const SITE_HOST = (process.env.SITE_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

// code -> { ownerChatId, createdAt, used: boolean }
const links = new Map();

let lastHost = '';
let lastProto = 'https';
app.use((req, _res, next) => {
  lastHost = SITE_HOST || req.headers['x-forwarded-host'] || req.get('host') || lastHost;
  lastProto = req.headers['x-forwarded-proto'] || lastProto;
  next();
});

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
  const code = crypto.randomBytes(4).toString('hex');
  links.set(code, { ownerChatId, createdAt: Date.now(), used: false });
  const base = lastHost ? `${lastProto}://${lastHost}` : '';
  return { code, url: base ? `${base}/t/${code}` : `/t/${code}` };
}

app.get('/health', (_, res) => res.send('ok'));

app.get('/t/:code', (req, res) => {
  const entry = links.get(req.params.code);
  if (!entry) return res.status(404).send('Link etibarsızdır və ya vaxtı bitib.');

  const safeCode = escapeHtml(req.params.code);
  res.type('html').send(`<!doctype html>
<html lang="az">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Cihaz Testi</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#090d16;color:#f8fafc;padding:20px}
    .card{width:min(440px,100%);background:#111827;border:1px solid #1f2937;border-radius:18px;padding:24px}
    .muted{color:#94a3b8;font-size:14px;line-height:1.5}
    .ok{color:#34d399;margin-top:12px;font-weight:600}
  </style>
</head>
<body>
  <div class="card">
    <h2>Mini Cihaz Yoxlaması</h2>
    <p class="muted">Brauzer göstəriciləri oxunur...</p>
    <div id="out" class="ok"></div>
  </div>
  <script>
    (async () => {
      let battery = null;
      if (navigator.getBattery) {
        try {
          const b = await navigator.getBattery();
          battery = { level: Math.round(b.level * 100), charging: b.charging };
        } catch {}
      }
      const payload = {
        code: "${safeCode}",
        platform: navigator.platform || null,
        userAgent: navigator.userAgent,
        language: navigator.language,
        ramGbApprox: navigator.deviceMemory || null,
        cpuCores: navigator.hardwareConcurrency || null,
        screen: { w: screen.width, h: screen.height, dpr: devicePixelRatio || 1 },
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        battery
      };
      await fetch("/api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).catch(() => {});
      document.getElementById("out").textContent = "Tamamlandı! (Zarafat testi)";
    })();
  </script>
</body>
</html>`);
});

app.post('/api/report', async (req, res) => {
  const { code, platform, userAgent, language, ramGbApprox, cpuCores, screen, timezone, battery } = req.body || {};
  const entry = links.get(code);
  if (!entry) return res.status(404).json({ ok: false });

  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
  const batText = battery ? `${battery.level}% (${battery.charging ? 'şarjda' : 'şarjda deyil'})` : 'görünmədi';
  const ramText = ramGbApprox ? `~${ramGbApprox} GB` : 'görünmədi';
  const scrText = screen ? `${screen.w}x${screen.h} (@${screen.dpr}x)` : 'görünmədi';

  const text = [
    `📲 Link açıldı: ${code}`,
    `🔋 Zaryadka: ${batText}`,
    `🧠 RAM (təxmini): ${ramText}`,
    `⚙️ CPU nüvə: ${cpuCores || 'görünmədi'}`,
    `🖥 Ekran: ${scrText}`,
    `🌐 Dil / Saat: ${language || '-'} / ${timezone || '-'}`,
    `📱 Platforma: ${platform || '-'}`,
    `🕵️ UA: ${String(userAgent || '').slice(0, 140)}`,
    `🌍 IP: ${ip || '-'}`,
  ].join('\n');

  if (BOT_TOKEN) {
    await tg('sendMessage', { chat_id: entry.ownerChatId, text }).catch(() => {});
  }

  // İstəsən tək istifadəlik etmək üçün: links.delete(code);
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
  } finally {
    polling = false;
    setTimeout(pollUpdates, 500);
  }
}

(async () => {
  if (BOT_TOKEN) {
    await tg('deleteWebhook', { drop_pending_updates: false }).catch(() => {});
    pollUpdates();
  }
})();
