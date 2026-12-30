# Telegram Config Forwarder Bot

[فارسی](#فارسی)

A free, always-on Telegram bot that watches source groups you add it to,
extracts proxy configs (VMess, VLESS, Trojan, Shadowsocks, Hysteria2, TUIC),
renames each config with your channel brand, and posts it to your channel
automatically. Duplicate configs are skipped permanently with Cloudflare D1.

Runs on **Cloudflare Workers** free plan: no server, no sleeping, no monthly
credit to run out.

## How it works

1. Groups: you add the bot to source groups (Privacy Mode off in BotFather)
   and Telegram sends every message to the Worker through a webhook.
2. Public channels: list them in `SOURCE_CHANNELS` and a cron trigger reads
   their public preview page (`t.me/s/<channel>`) every 5 minutes. No
   membership or admin permission needed.
3. The Worker extracts config links, replaces the config name with your
   brand, checks D1 for duplicates, and posts new configs to your channel.

> Note: public groups have no preview page, so a bot can only read groups
> it is a member of, and many groups do not let members add bots. Public
> channels are the reliable source. Only repost configs you own or have
> permission to share.

## Deploy

### 1. Create the bot

- Create a new bot with [@BotFather](https://t.me/BotFather).
- Send `/setprivacy`, choose the bot, and select **Disable**.
- Add the bot to your source groups.
- Make the bot an admin of your destination channel with **Post Messages**
  permission.

### 2. Deploy to Cloudflare Workers

Option A, from GitHub (recommended):

1. Fork or upload this repository to your GitHub account.
2. In the Cloudflare dashboard: **Workers & Pages → Create application →
   From Git repository**, and select the repository.
3. Cloudflare reads `wrangler.toml` and deploys automatically. Every push
   to GitHub redeploys the bot.

Option B, manual:

1. **Workers & Pages → Create application → Start with Hello World!**
2. Name it `config-forwarder-bot` and deploy.
3. **Edit code**, replace the default code with `worker.js`, deploy again.

### 3. Configuration

Set these in **Settings → Variables and Secrets** in the Cloudflare
dashboard. Never commit secrets to GitHub.

| Variable | Type | Description |
| --- | --- | --- |
| `BOT_TOKEN` | Secret | Telegram bot token from BotFather |
| `WEBHOOK_SECRET` | Secret | Any random text you choose |
| `TARGET_CHANNEL` | Variable | Destination channel, e.g. `@ConfigRayegan` |
| `BRAND_NAME` | Variable | Name stamped on configs, e.g. `@ConfigRayegan` |
| `SOURCE_CHAT_IDS` | Variable (optional) | Comma-separated source group IDs; empty = all groups |
| `SOURCE_CHANNELS` | Variable | Public channels to scan via cron, comma-separated, without `@` |

Send `/id` inside a group to get its chat ID.

### 4. Connect the webhook

Open this address once in your browser, replacing the placeholders:

```text
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=<WORKER_URL>&secret_token=<WEBHOOK_SECRET>
```

If you see `{"ok":true,...}`, the bot is connected. This address contains
your token; never share it.

### 5. Duplicate removal (optional, recommended)

Create a **D1** database in Cloudflare and bind it to the Worker in
**Settings → Bindings** with the name `DB`. The table is created
automatically. Without D1 the bot still works, but a repeated config may be
posted again.

## Files

- `worker.js` — the whole bot
- `wrangler.toml` — Cloudflare deployment config

---

## فارسی

رباتی رایگان و همیشه‌روشن که گروه‌های مبدأ را زیر نظر می‌گیرد، کانفیگ‌های
VMess و VLESS و Trojan و Shadowsocks و Hysteria2 و TUIC را پیدا می‌کند، اسم
کانال شما را روی آن‌ها می‌گذارد و خودکار در کانالتان پست می‌کند. کانفیگ
تکراری با دیتابیس D1 برای همیشه حذف می‌شود.

روی پلن رایگان **Cloudflare Workers** اجرا می‌شود: بدون سرور، بدون خواب و
بدون تمام‌شدن اعتبار ماهانه.

### راه‌اندازی

۱. با BotFather یک ربات جدید بسازید و با `/setprivacy` گزینه **Disable**
را بزنید. ربات را عضو گروه‌های مبدأ کنید و ادمین کانال مقصد با دسترسی
**Post Messages** کنید.

۲. در داشبورد Cloudflare از مسیر **Workers & Pages ← Create application ←
From Git repository** این ریپو را انتخاب کنید تا خودکار دیپلوی شود. هر
تغییر در GitHub دوباره دیپلوی می‌شود.

۳. در **Settings ← Variables and Secrets** این‌ها را بگذارید. سکرت‌ها را
هرگز در GitHub نگذارید:

| متغیر | نوع | توضیح |
| --- | --- | --- |
| `BOT_TOKEN` | Secret | توکن ربات از BotFather |
| `WEBHOOK_SECRET` | Secret | یک متن تصادفی دلخواه |
| `TARGET_CHANNEL` | Variable | کانال مقصد، مثل `@ConfigRayegan` |
| `BRAND_NAME` | Variable | اسمی که روی کانفیگ‌ها می‌نشیند |
| `SOURCE_CHAT_IDS` | Variable (اختیاری) | آیدی گروه‌های مبدأ با کاما؛ خالی یعنی همه گروه‌ها |

با دستور `/id` داخل هر گروه می‌توانید آیدی عددی آن را بگیرید.

۴. این آدرس را یک بار در مرورگر باز کنید تا وب‌هوک وصل شود:

```text
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=<WORKER_URL>&secret_token=<WEBHOOK_SECRET>
```

اگر `{"ok":true}` دیدید، ربات وصل شده است. این آدرس شامل توکن است؛ برای
کسی نفرستید.

۵. برای خواندن کانال‌های عمومی بدون عضویت، آیدی آن‌ها را بدون `@` در متغیر `SOURCE_CHANNELS` با کاما جدا کنید؛ ربات هر ۵ دقیقه صفحه پیش‌نمایش عمومی آن‌ها را چک می‌کند. گروه عمومی چنین صفحه‌ای ندارد و ربات باید عضوش باشد.

۶. برای حذف دائمی کانفیگ تکراری، یک دیتابیس **D1** بسازید و در
**Settings ← Bindings** با اسم `DB` به Worker وصل کنید. جدول خودکار
ساخته می‌شود.

نکته: ربات فقط پیام گروه‌هایی را می‌بیند که عضوشان است؛ برای کانال مبدأ
باید ادمین آن کانال باشد. فقط کانفیگ‌هایی را بازنشر کنید که مال خودتان
است یا اجازه انتشارشان را دارید.
