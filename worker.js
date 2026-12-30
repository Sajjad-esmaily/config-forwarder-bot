// Config forwarder bot on Cloudflare Workers (free, always on, no sleep).
// Telegram sends each update to this Worker via webhook. Configs found in
// source groups are renamed with your brand and posted to your channel.
// Optional D1 binding "DB" removes duplicates permanently.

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
  const base = config.split("#")[0];
  return base + "#" + encodeURIComponent(brand);
}

function extractConfigs(text) {
  const found = [];
  for (const m of (text || "").matchAll(CONFIG_RE)) {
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "POST") return new Response("Config bot is running ✅");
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
    if (env.SOURCE_CHAT_IDS) {
      const allowed = env.SOURCE_CHAT_IDS.split(",").map((s) => s.trim());
      if (!allowed.includes(String(chatId))) return new Response("ok");
    }
    for (const cfg of extractConfigs(text)) {
      const renamed = renameConfig(cfg, env.BRAND_NAME || "MyChannel");
      if (env.DB) {
        const key = await sha256(renamed);
        await env.DB.prepare(
          "CREATE TABLE IF NOT EXISTS seen (hash TEXT PRIMARY KEY)"
        ).run();
        const existing = await env.DB.prepare("SELECT hash FROM seen WHERE hash = ?")
          .bind(key).first();
        if (existing) continue;
        await env.DB.prepare("INSERT INTO seen (hash) VALUES (?)").bind(key).run();
      }
      await tg(env, "sendMessage", {
        chat_id: env.TARGET_CHANNEL,
        text: "```\n" + renamed + "\n```\n" + (env.BRAND_NAME || ""),
        parse_mode: "Markdown",
      });
    }
    return new Response("ok");
  },
};
