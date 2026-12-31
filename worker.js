// Config forwarder bot on Cloudflare Workers (free, always on, no sleep).
//
// Three ways configs are collected:
// 1. Webhook: groups the bot is a member of (Privacy Mode off).
// 2. Forward: the admin forwards any group message to the bot in private
//    chat; the bot extracts and posts its configs. Works for groups the
//    bot cannot join.
// 3. Cron: public channels listed in SOURCE_CHANNELS are read through
//    Telegram's public preview page (t.me/s/<channel>) every few minutes.
//    No membership or admin permission needed. Public groups have no such
//    preview, so groups still need the bot as a member.
//
// Configs are renamed with your brand and posted to your channel.
// Optional D1 binding "DB" removes duplicates permanently (recommended
// when cron is on, otherwise old configs may be reposted).

const CONFIG_RE = /(?:vmess|vless|trojan|ss|ssr|hysteria2|hy2|tuic):\/\/[^\s<>()\[\]{}|"'`]+/gi;

function renameConfig(config, brand) {
  config = config.replace(/[.,!?;:'"]+$/, "");
  const scheme = config.split("://")[0].toLowerCase();
  if (scheme === "vmess") {
    try {
      const payload = config.split("://")[1].split("#")[0];
      const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
      const data = JSON.parse(decodeURIComponent(escape(atob(padded))));
      data.ps = brand;
      return "vmess://" + btoa(unescape(encodeURIComponent(JSON.stringify(data))));
    } catch (e) { /* fall through */ }
  }
  return config.split("#")[0] + "#" + brand;
}

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}

function extractConfigs(text) {
  const found = [];
  for (const m of decodeEntities(text || "").matchAll(CONFIG_RE)) {
    const cfg = m[0].replace(/[.,!?;:'"]+$/, "");
    if (!found.includes(cfg)) found.push(cfg);
  }
  return found;
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function tg(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}


// Canonical form for dedupe: same server with a different display name
// (fragment / vmess "ps") must count as the same config.
function canonicalConfig(cfg) {
  const trimmed = cfg.trim();
  if (trimmed.startsWith("vmess://")) {
    try {
      const json = JSON.parse(atob(trimmed.slice(8)));
      delete json.ps;
      return "vmess://" + JSON.stringify(json, Object.keys(json).sort());
    } catch { return trimmed.split("#")[0]; }
  }
  const base = trimmed.split("#")[0];
  const q = base.indexOf("?");
  if (q === -1) return base;
  const params = base.slice(q + 1).split("&").filter(Boolean).sort();
  return base.slice(0, q) + "?" + params.join("&");
}


// --- Server country lookup (flag in the config name) ---
function configHost(cfg) {
  try {
    if (cfg.startsWith("vmess://")) {
      const payload = cfg.slice(8).split("#")[0];
      const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
      return JSON.parse(atob(padded)).add || null;
    }
    return new URL(cfg).hostname || null;
  } catch { return null; }
}

function flagEmoji(countryCode) {
  if (!countryCode || countryCode.length !== 2) return "";
  return [...countryCode.toUpperCase()]
    .map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65))
    .join("");
}


const COUNTRY_FA = {
  DE: "آلمان", NL: "هلند", FR: "فرانسه", GB: "انگلیس", US: "آمریکا",
  CA: "کانادا", FI: "فنلاند", SE: "سوئد", CH: "سوئیس", AT: "اتریش",
  PL: "لهستان", CZ: "چک", RO: "رومانی", BG: "بلغارستان", TR: "ترکیه",
  AE: "امارات", SG: "سنگاپور", JP: "ژاپن", KR: "کره", HK: "هنگ_کنگ",
  IN: "هند", RU: "روسیه", UA: "اوکراین", ES: "اسپانیا", IT: "ایتالیا",
  BE: "بلژیک", DK: "دانمارک", NO: "نروژ", IE: "ایرلند", LT: "لیتوانی",
  LV: "لتونی", EE: "استونی", HU: "مجارستان", GR: "یونان", PT: "پرتغال",
  AU: "استرالیا", BR: "برزیل", MX: "مکزیک", ZA: "آفریقای_جنوبی",
  IL: "اسرائیل", QA: "قطر", KZ: "قزاقستان", GE: "گرجستان", AM: "ارمنستان",
  AZ: "آذربایجان", MD: "مولداوی", RS: "صربستان", HR: "کرواسی", SK: "اسلواکی",
  SI: "اسلوونی", LU: "لوکزامبورگ", IS: "ایسلند", MT: "مالت", CY: "قبرس",
};

const geoCache = new Map();
async function countryInfo(host) {
  if (!host) return { flag: "", code: "", nameFa: "", nameEn: "" };
  if (geoCache.has(host)) return geoCache.get(host);
  let info = { flag: "", code: "", nameFa: "", nameEn: "" };
  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(host)}?fields=status,country,countryCode`);
    const data = await res.json();
    if (data.status === "success") {
      info = {
        flag: flagEmoji(data.countryCode),
        code: data.countryCode,
        nameFa: COUNTRY_FA[data.countryCode] || "",
        nameEn: (data.country || "").replace(/\s+/g, "_"),
      };
    }
  } catch { /* lookup is best-effort */ }
  geoCache.set(host, info);
  return info;
}


function postText(parts, tags, brand) {
  // MarkdownV2: configs in one code block, hashtags, then a colored
  // blockquote footer whose Join text links to the channel.
  const code = parts.map((c) => c.replace(/\\/g, "\\\\").replace(/`/g, "\\`")).join("\n");
  const username = brand.replace(/^@/, "");
  const footer = `>✦ [Join ➜ ${brand}](https://t.me/${username})`;
  return "```\n" + code + "\n```" + (tags.size ? "\n" + [...tags].join(" ") : "") + "\n" + footer;
}


async function sendPost(env, parts, tags, brand) {
  const res = await tg(env, "sendMessage", {
    chat_id: env.TARGET_CHANNEL,
    text: postText(parts, tags, brand),
    parse_mode: "MarkdownV2",
  });
  if (res.ok) return res;
  console.log("MarkdownV2 send failed:", JSON.stringify(res));
  // Fallback: plain legacy format so one bad batch cannot stall the queue.
  return tg(env, "sendMessage", {
    chat_id: env.TARGET_CHANNEL,
    text: "```\n" + parts.join("\n") + "\n```" +
      (tags.size ? "\n" + [...tags].join(" ") : "") + "\n" + brand,
    parse_mode: "Markdown",
  });
}

async function postConfigs(env, configs) {
  const brand = env.BRAND_NAME || "MyChannel";
  const BATCH = 5;
  if (!env.DB) {
    // No D1: no queue/dedupe possible, post what we have in batches.
    let posted = 0;
    for (let i = 0; i < configs.length; i += BATCH) {
      const chunk = configs.slice(i, i + BATCH);
      const parts = [];
      const tags = new Set();
      for (const cfg of chunk) {
        const info = env.GEOIP === "0" ? { flag: "" } : await countryInfo(configHost(cfg));
        if (info.nameEn) tags.add("#" + info.nameEn.replace(/_/g, "\\_"));
        parts.push(renameConfig(cfg, info.flag ? `[${info.flag}]${brand}` : brand));
      }
      const res = await sendPost(env, parts, tags, brand);
      if (res.ok) posted += chunk.length;
    }
    return posted;
  }

  await env.DB.prepare("CREATE TABLE IF NOT EXISTS seen (hash TEXT PRIMARY KEY)").run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY AUTOINCREMENT, cfg TEXT, flag TEXT, name_fa TEXT, name_en TEXT)"
  ).run();

  // 1) Claim new configs and queue them. Nothing is posted until at
  //    least BATCH configs are waiting.
  for (const cfg of configs) {
    const key = await sha256(canonicalConfig(cfg));
    const claim = await env.DB.prepare("INSERT OR IGNORE INTO seen (hash) VALUES (?)").bind(key).run();
    if (!claim.meta || claim.meta.changes === 0) continue;
    const info = env.GEOIP === "0"
      ? { flag: "", nameFa: "", nameEn: "" }
      : await countryInfo(configHost(cfg));
    await env.DB.prepare(
      "INSERT INTO pending (cfg, flag, name_fa, name_en) VALUES (?, ?, ?, ?)"
    ).bind(cfg, info.flag, info.nameFa, info.nameEn).run();
  }

  // 2) Flush full batches of 5, oldest first.
  let posted = 0;
  while (true) {
    // Atomically claim one full batch: concurrent runs (cron + userbot)
    // cannot take the same rows, so a batch is posted exactly once.
    const rows = await env.DB.prepare(
      "DELETE FROM pending WHERE id IN (SELECT id FROM pending ORDER BY id LIMIT ?) " +
      "AND (SELECT COUNT(*) FROM pending) >= ? " +
      "RETURNING id, cfg, flag, name_fa, name_en"
    ).bind(BATCH, BATCH).all();
    const batch = (rows.results || []).sort((a, b) => a.id - b.id);
    if (batch.length < BATCH) break;
    const tags = new Set();
    const parts = batch.map((row) => {
      if (row.name_en) tags.add("#" + row.name_en.replace(/_/g, "\\_"));
      const name = row.flag ? `[${row.flag}]${brand}` : brand;
      return renameConfig(row.cfg, name);
    });
    const res = await sendPost(env, parts, tags, brand);
    if (!res.ok) {
      // Sending failed: put the claimed batch back for a later retry.
      for (const row of batch) {
        await env.DB.prepare(
          "INSERT INTO pending (cfg, flag, name_fa, name_en) VALUES (?, ?, ?, ?)"
        ).bind(row.cfg, row.flag, row.name_fa, row.name_en).run();
      }
      break;
    }
    posted += batch.length;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return posted;
}

async function fetchPreview(channel, before) {
  const url = `https://t.me/s/${channel}` + (before ? `?before=${before}` : "");
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) return null;
  return res.text();
}

function oldestPostId(html, channel) {
  // Preview pages tag each post with data-post="channel/123"
  const ids = [...html.matchAll(new RegExp(`data-post="${channel}/(\\d+)"`, "g"))]
    .map((m) => parseInt(m[1], 10));
  return ids.length ? Math.min(...ids) : null;
}

async function scanPublicChannels(env) {
  const channels = (env.SOURCE_CHANNELS || "")
    .split(",").map((s) => s.trim().replace(/^@/, "")).filter(Boolean);
  for (const channel of channels) {
    try {
      // 1) newest posts
      const latest = await fetchPreview(channel, null);
      if (latest) await postConfigs(env, extractConfigs(latest));

      // 2) backfill: walk one page older each run until the first post.
      // Needs D1 to remember the cursor; set BACKFILL="1" to enable.
      if (env.DB && env.BACKFILL === "1") {
        await env.DB.prepare(
          "CREATE TABLE IF NOT EXISTS cursors (channel TEXT PRIMARY KEY, before_id INTEGER)"
        ).run();
        const row = await env.DB.prepare(
          "SELECT before_id FROM cursors WHERE channel = ?").bind(channel).first();
        const before = row ? row.before_id : oldestPostId(latest || "", channel);
        if (before && before > 1) {
          const page = await fetchPreview(channel, before);
          if (page) {
            await postConfigs(env, extractConfigs(page));
            const next = oldestPostId(page, channel);
            await env.DB.prepare(
              "INSERT INTO cursors (channel, before_id) VALUES (?, ?) " +
              "ON CONFLICT(channel) DO UPDATE SET before_id = excluded.before_id"
            ).bind(channel, next && next < before ? next : 1).run();
          }
        }
      }
    } catch (e) { /* skip this channel this round */ }
  }
}


// Allowed group/channel IDs live in D1 (private), never in the repo.
// Manage them from private chat with the bot (admin only):
//   /allow -1001234567890   /deny -1001234567890   /allowed
async function allowedChatIds(env) {
  const ids = new Set((env.SOURCE_CHAT_IDS || "")
    .split(",").map((x) => x.trim()).filter(Boolean));
  if (env.DB) {
    await env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS allowed_chats (chat_id TEXT PRIMARY KEY)").run();
    const rows = await env.DB.prepare("SELECT chat_id FROM allowed_chats").all();
    for (const row of rows.results || []) ids.add(String(row.chat_id));
  }
  return ids;
}

export default {
  async scheduled(event, env, ctx) {
    // Cron minimum is 1 minute; scan twice per run for an effective
    // 30-second interval.
    ctx.waitUntil((async () => {
      await scanPublicChannels(env);
      await new Promise((r) => setTimeout(r, 30000));
      await scanPublicChannels(env);
    })());
  },

  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Config bot is running ✅");
    // Direct collect endpoint for the userbot: it sends configs over HTTPS
    // instead of messaging the bot in Telegram, so the account never sends
    // any Telegram message. Protected by COLLECT_SECRET.
    if (new URL(request.url).pathname === "/collect") {
      if (!env.COLLECT_SECRET ||
          request.headers.get("x-collect-secret") !== env.COLLECT_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      let body;
      try { body = await request.json(); } catch { return new Response("bad json", { status: 400 }); }
      const configs = Array.isArray(body.configs) ? body.configs : [];
      const posted = await postConfigs(env, configs.flatMap((c) => extractConfigs(c)));
      return Response.json({ ok: true, posted });
    }
    if (env.WEBHOOK_SECRET &&
        request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    let update;
    try { update = await request.json(); } catch { return new Response("ok"); }
    const message = update.message || update.channel_post;
    if (!message) return new Response("ok");
    const chatId = message.chat.id;
    const text = message.text || message.caption || "";

    if (text.startsWith("/id")) {
      await tg(env, "sendMessage", { chat_id: chatId, text: `Chat ID: ${chatId}` });
      return new Response("ok");
    }
    if (String(chatId) === String(env.TARGET_CHANNEL)) return new Response("ok");
    // Private chat: only the admin may feed configs by forwarding messages.
    if (message.chat.type === "private") {
      const admins = (env.ADMIN_IDS || env.ADMIN_ID || "")
        .split(",").map((x) => x.trim()).filter(Boolean);
      if (admins.includes(String(message.from.id)) && env.DB &&
          /^\/(allow|deny|allowed)\b/.test(text)) {
        await env.DB.prepare(
          "CREATE TABLE IF NOT EXISTS allowed_chats (chat_id TEXT PRIMARY KEY)").run();
        const arg = (text.split(/\s+/)[1] || "").trim();
        if (text.startsWith("/allow") && /^-?\d+$/.test(arg)) {
          await env.DB.prepare("INSERT OR IGNORE INTO allowed_chats (chat_id) VALUES (?)")
            .bind(arg).run();
          await tg(env, "sendMessage", { chat_id: chatId, text: `✅ Allowed: ${arg}` });
        } else if (text.startsWith("/deny") && /^-?\d+$/.test(arg)) {
          await env.DB.prepare("DELETE FROM allowed_chats WHERE chat_id = ?").bind(arg).run();
          await tg(env, "sendMessage", { chat_id: chatId, text: `🚫 Removed: ${arg}` });
        } else {
          const rows = await env.DB.prepare("SELECT chat_id FROM allowed_chats").all();
          const list = (rows.results || []).map((r) => r.chat_id);
          await tg(env, "sendMessage", {
            chat_id: chatId,
            text: list.length ? "Allowed chats:\n" + list.join("\n") : "No allowed chats yet.",
          });
        }
        return new Response("ok");
      }
      if (admins.includes(String(message.from.id))) {
        const posted = await postConfigs(env, extractConfigs(text));
        await tg(env, "sendMessage", {
          chat_id: chatId,
          text: posted ? `✅ ${posted} config(s) posted to the channel.`
                       : "No new config found in that message.",
        });
      }
      return new Response("ok");
    }
    // Groups/channels via webhook are ignored entirely. Group sources
    // are read only by the userbot on Railway (its SOURCE_CHATS list is
    // private there), so adding this bot to a group posts nothing.
    return new Response("ok");
  },
};
