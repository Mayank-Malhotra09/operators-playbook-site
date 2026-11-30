// Cloudflare Worker (Static Assets model).
// - Serves the static sales pages from /public via the ASSETS binding.
// - Handles the Razorpay payment API routes itself.
// Secrets come from the Worker's env vars (dashboard → Variables and secrets), never from code.

const PRICE_PAISE = 99900; // ₹999 launch price — server-authoritative. Flip to 169900 for ₹1,699 on 15 Sep.
const CURRENCY = "INR";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/create-order" && request.method === "POST") {
      return createOrder(env);
    }
    if (url.pathname === "/api/verify-payment" && request.method === "POST") {
      return verifyPayment(request, env);
    }
    if (url.pathname === "/api/razorpay-webhook" && request.method === "POST") {
      return handleWebhook(request, env);
    }
    if (url.pathname === "/api/lead" && request.method === "POST") {
      return handleLead(request, env);
    }
    if (url.pathname.startsWith("/free/")) {
      return handleFree(request, env, url);
    }
    if (url.pathname === "/api/health") {
      return health(env);
    }

    // Everything else: serve the static site.
    return env.ASSETS.fetch(request);
  },

  // Cron (see wrangler.jsonc "triggers"): Instagram comment keyword → DM.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCommentDMs(env));
  },
};

// ---------- Instagram comment-to-DM (cron) ----------
// Someone comments a keyword on an @operators.playbook post → we send them ONE private reply
// (Instagram allows exactly one per comment, within 7 days) with the free resource link, then
// reply publicly "Sent" on the comment. That public reply is also the "already handled" marker,
// so no database is needed: a comment that already has a reply from us is skipped.
// Needs the Worker secret IG_ACCESS_TOKEN (the Facebook user token from the project .env).
// Without it the job does nothing.
const IG_USER_ID = "17841421941722747";
const IG_USERNAME = "operators.playbook";
const IG_GRAPH = "https://graph.facebook.com/v21.0/";
const IG_RECENT_POSTS = "10"; // the 10 newest posts are checked, whatever their age
const IG_COMMENT_MAX_AGE_MS = 6.5 * 24 * 3600 * 1000; // private replies close at 7 days

// Free resources. Each page lives at /free/<slug> and only opens through the signed link in the DM
// (see handleFree). keyword = the comment word (whole word, case-insensitive).
// post = the Instagram post to comment on (shown on the locked page); null = "our latest post".
const FREE = {
  different: {
    keyword: "DIFFERENT",
    title: "The creative diversity check",
    post: null, // set to the R04 v2 permalink after it publishes (2 Dec 2026)
    intros: [
      "Here's your creative diversity checklist 👇",
      "Your checklist is ready 👇",
      "As promised, the creative diversity check:",
      "Here you go, the full checklist:",
      "Thanks for commenting! Here's the checklist:",
      "The cover-the-logo checklist, as promised 👇",
    ],
  },
  prompts: {
    keyword: "PROMPTS",
    title: "The Meta Ads Prompt Pack",
    post: null, // set to the Post 22 permalink after it publishes (3 Dec 2026)
    intros: [
      "Here's your Meta Ads Prompt Pack 👇",
      "Your 5 prompts are ready 👇",
      "As promised, all 5 prompts:",
      "Here you go, the full Prompt Pack:",
      "Thanks for commenting! Here are the prompts:",
      "The Prompt Pack, with copy buttons 👇",
    ],
  },
};
const IG_KEYWORDS = Object.fromEntries(Object.entries(FREE).map(([slug, f]) => [f.keyword, slug]));

const IG_FOLLOW_LINES = [
  "Follow @operators.playbook so you don't miss the next one.",
  "A new one drops every week. Follow @operators.playbook to catch it.",
  "More like this every week on @operators.playbook.",
  "If it helps, a follow on @operators.playbook means you'll see the next one.",
  "Follow along: next week's resource is already in the works.",
];

// Public replies on the comment. Many variations so the account never posts the same text
// over and over (Instagram treats identical repeated replies as spam).
const IG_PUBLIC_REPLIES = [
  "Sent! Check your DMs 📩",
  "Just sent it to your DMs 🙌",
  "Done ✅ check your inbox",
  "It's in your DMs now 📬",
  "Sent it over! Look in Message requests if you don't see it",
  "Check your DMs 👀",
  "Just DM'd you the link",
  "Sent 🔥 enjoy",
  "On its way to your inbox 📩",
  "Done! It's in your DMs",
  "Sent you the link 🙌",
  "Check your messages ✉️",
  "DM sent! Let me know what you think",
  "Just sent it, check your requests folder too",
  "In your DMs 👊",
  "Sent ✅",
  "You've got mail 📬",
  "Shared it in your DMs!",
  "Sent! Hope it helps",
  "Link's in your DMs 👆",
  "Done, check your inbox 🙏",
  "Sent it your way",
  "Just messaged you 📩",
  "Check DMs, it's there",
  "Sent! Try it on your live ads",
  "It's waiting in your DMs",
  "Sent 🙌 tell me how it goes",
  "DM'd you! Might be under Message requests",
  "Just sent 👌",
  "All yours, check your DMs",
  "Sent the link over ✉️",
  "Done 🔥",
  "Check your inbox, just sent it",
  "Sent! Save it for your next ad review",
  "In your inbox now",
  "Sent it ✅ enjoy",
  "Just dropped it in your DMs",
  "Done! Look for my message",
  "Sent 📩 happy testing",
  "Delivered to your DMs 🙌",
  "Sent, let me know if the link doesn't open",
  "Check your DMs for the link 👀",
  "Sent it! Use it before your next launch",
  "On its way ✉️",
  "Just sent the link your way",
  "Sent ✅ check Message requests if it's not in your inbox",
  "There you go, it's in your DMs",
  "Sent! Thanks for commenting 🙏",
  "Done, sent the link 📬",
  "It's in your messages 👊",
  "Sent! Go get it",
  "Your DMs have it now",
  "Just sent it across 🙌",
  "Sent 👍",
  "DM sent ✅",
];

// Deterministic pick from a list, keyed on the comment id (spreads variations evenly).
function igPick(list, key, salt) {
  let h = 2166136261;
  const s = String(key) + "|" + (salt || "");
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return list[(h >>> 0) % list.length];
}

// Signed, comment-specific link: /free/<slug>?t=<commentId>.<sig>
async function freeLink(env, slug, commentId) {
  const base = "https://operatorsplaybook.com/free/" + slug;
  if (!env.FREE_LINK_SECRET) return base; // gate off until the secret exists
  const sig = (await hmacSha256Hex(env.FREE_LINK_SECRET, slug + "|" + commentId)).slice(0, 24);
  return base + "?t=" + encodeURIComponent(commentId) + "." + sig;
}

async function igDmText(env, slug, commentId) {
  const f = FREE[slug];
  return igPick(f.intros, commentId, "intro") + "\n" + (await freeLink(env, slug, commentId)) +
    "\n\n" + igPick(IG_FOLLOW_LINES, commentId, "follow");
}

// ---------- /free/<slug>: only through the DM link ----------
// The DM link carries ?t=<commentId>.<sig>. A valid one sets a cookie for that resource and
// redirects to the clean URL; later visits pass on the cookie. Anyone else gets the locked page
// ("comment KEYWORD on the post"). /free/ (the index), free.css and free.js stay public.
// Needs the Worker secret FREE_LINK_SECRET; without it the pages are open (gate off).
const FREE_COOKIE_MAX_AGE = 365 * 24 * 3600;

async function handleFree(request, env, url) {
  const path = url.pathname;
  if (path === "/free/" || path === "/free/index.html" || /^\/free\/free\.(css|js)$/.test(path)) {
    return env.ASSETS.fetch(request);
  }
  const slug = path.replace(/^\/free\//, "").replace(/(\.html|\/)$/, "");
  const f = FREE[slug];
  if (!f || !env.FREE_LINK_SECRET) return env.ASSETS.fetch(request);

  const cookieName = "opf_" + slug;
  const cookieVal = (await hmacSha256Hex(env.FREE_LINK_SECRET, "cookie|" + slug)).slice(0, 32);
  const cookies = Object.fromEntries((request.headers.get("Cookie") || "").split(/;\s*/).filter(Boolean)
    .map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));

  const t = url.searchParams.get("t");
  if (t) {
    const dot = t.lastIndexOf(".");
    const cid = t.slice(0, dot), sig = t.slice(dot + 1);
    const want = (await hmacSha256Hex(env.FREE_LINK_SECRET, slug + "|" + cid)).slice(0, 24);
    if (dot > 0 && sig === want) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/free/" + slug,
          "Set-Cookie": `${cookieName}=${cookieVal}; Path=/free; Max-Age=${FREE_COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`,
          "Cache-Control": "no-store",
        },
      });
    }
  }

  if (cookies[cookieName] === cookieVal) {
    const asset = await env.ASSETS.fetch(new Request(url.origin + "/free/" + slug, request));
    const res = new Response(asset.body, asset);
    res.headers.set("Cache-Control", "private, no-store");
    res.headers.set("X-Robots-Tag", "noindex");
    return res;
  }
  return lockedPage(f);
}

function lockedPage(f) {
  const where = f.post
    ? `<a href="${f.post}">this post</a>`
    : `our latest post on <a href="https://www.instagram.com/operators.playbook/">@operators.playbook</a>`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" /><meta name="robots" content="noindex" />
<title>${f.title} — Operator's Playbook</title>
<link rel="preconnect" href="https://fonts.googleapis.com" /><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
<link rel="stylesheet" href="/free/free.css" /></head><body><div class="wrap">
<div class="top"><a class="brand" href="/free/"><i>OP</i>Operator's Playbook</a><a class="all" href="/free/">All free resources &rarr;</a></div>
<p class="kicker">Free, for commenters</p><h1>${f.title}</h1>
<p class="lede">This one is free, and it comes straight to your Instagram DMs.</p>
<div class="card accent"><h3>How to get it</h3>
<ul class="list steps"><li>Comment <strong>${f.keyword}</strong> on ${where}.</li>
<li>Within a few minutes you'll get a DM with your link (check Message requests too).</li>
<li>Open it from the DM and it's yours.</li></ul></div>
<p class="source">Already got the DM? Open the link from the message itself; it unlocks this page on your phone.</p>
</div></body></html>`;
  return new Response(html, {
    status: 403,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

const IG_MAX_DMS_PER_RUN = 12; // keeps bursts small; the rest wait for the next run (3 min)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function igGet(env, path, params) {
  const qs = new URLSearchParams(params || {}).toString();
  const r = await fetch(IG_GRAPH + path + (qs ? "?" + qs : ""), {
    headers: { Authorization: "Bearer " + env.IG_ACCESS_TOKEN },
  });
  return r.json();
}

async function igPost(env, path, body) {
  const r = await fetch(IG_GRAPH + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.IG_ACCESS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

function igMatchKeyword(text) {
  const words = String(text || "").toUpperCase().match(/[A-Z0-9]+/g) || [];
  return words.find((w) => Object.prototype.hasOwnProperty.call(IG_KEYWORDS, w)) || null;
}

async function runCommentDMs(env, opts) {
  const dry = !!(opts && opts.dry);
  const report = [];
  let sent = 0;
  if (!env.IG_ACCESS_TOKEN) return { error: "no token" };
  const media = await igGet(env, IG_USER_ID + "/media", { fields: "id,timestamp,comments_count", limit: IG_RECENT_POSTS });
  if (!media.data) {
    console.log("IG media error", JSON.stringify(media).slice(0, 300));
    return { error: "media", detail: JSON.stringify(media).slice(0, 300) };
  }
  for (const m of media.data) {
    if (!m.comments_count) continue;
    const comments = await igGet(env, m.id + "/comments", {
      fields: "id,text,username,timestamp,replies{username}",
      limit: "50",
    });
    if (!comments.data) report.push({ media: m.id, error: JSON.stringify(comments).slice(0, 300) });
    for (const c of comments.data || []) {
      if (c.username === IG_USERNAME) continue;
      if (Date.now() - Date.parse(c.timestamp) > IG_COMMENT_MAX_AGE_MS) continue;
      const kw = igMatchKeyword(c.text);
      if (!kw) continue;
      const handled = ((c.replies && c.replies.data) || []).some((r) => r.username === IG_USERNAME);
      if (handled) continue;
      if (dry) { report.push({ comment: c.id, keyword: kw, would_dm: true }); continue; }
      if (sent >= IG_MAX_DMS_PER_RUN) return { checked: media.data.length, report, capped: true };
      if (sent > 0) await sleep(2500 + (parseInt(String(c.id).slice(-3), 10) % 4000)); // 2.5–6.5 s apart
      sent++;

      const dm = await igPost(env, IG_USER_ID + "/messages", {
        recipient: { comment_id: c.id },
        message: { text: await igDmText(env, IG_KEYWORDS[kw], c.id) },
      });
      const errMsg = (dm.data && dm.data.error && dm.data.error.message) || "";
      // Already privately replied (e.g. a previous run died before the public reply): still mark it.
      if (!dm.ok && !/already|only one/i.test(errMsg)) {
        console.log("IG DM failed", c.id, kw, errMsg.slice(0, 200));
        report.push({ comment: c.id, dm_error: errMsg.slice(0, 200) });
        continue; // retry on the next run
      }
      await sleep(1500);
      const pub = await igPost(env, c.id + "/replies", { message: igPick(IG_PUBLIC_REPLIES, c.id, "public") });
      console.log("IG DM sent", c.id, kw, "public reply", pub.ok);
      report.push({ comment: c.id, keyword: kw, sent: true, public_reply: pub.ok });
    }
  }
  return { checked: media.data.length, report };
}

// ---------- POST /api/create-order ----------
async function createOrder(env) {
  const KEY_ID = env.RAZORPAY_KEY_ID;
  const KEY_SECRET = env.RAZORPAY_KEY_SECRET;
  const headers = { "Content-Type": "application/json" };

  if (!KEY_ID || !KEY_SECRET) {
    return json({ error: "Server not configured: Razorpay keys missing." }, 500, headers);
  }
  if (PRICE_PAISE < 100) {
    return json({ error: "Invalid price configuration." }, 500, headers);
  }

  try {
    const auth = btoa(`${KEY_ID}:${KEY_SECRET}`);
    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: PRICE_PAISE,
        currency: CURRENCY,
        receipt: "opb_" + Date.now(),
        notes: { product: "Meta Ads Playbook (Beginner)" },
      }),
    });

    if (res.status === 401) return json({ error: "Razorpay authentication failed." }, 401, headers);
    if (!res.ok) {
      const detail = await res.text();
      return json({ error: "Razorpay order creation failed.", detail }, 500, headers);
    }

    const order = await res.json();
    // key_id is public and required by the frontend — returning it here means the
    // live/test key is never hardcoded in HTML and swaps automatically with the env var.
    return json(
      { order_id: order.id, amount: order.amount, currency: order.currency, key_id: KEY_ID },
      200,
      headers
    );
  } catch (e) {
    return json({ error: "Unexpected error creating order.", detail: String(e) }, 500, headers);
  }
}

// ---------- POST /api/verify-payment ----------
async function verifyPayment(request, env) {
  const KEY_SECRET = env.RAZORPAY_KEY_SECRET;
  const headers = { "Content-Type": "application/json" };

  if (!KEY_SECRET) return json({ error: "Server not configured: Razorpay secret missing." }, 500, headers);

  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: "Invalid JSON body." }, 400, headers);
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = data || {};
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return json({ verified: false, error: "Missing required fields." }, 400, headers);
  }

  const expected = await hmacSha256Hex(KEY_SECRET, `${razorpay_order_id}|${razorpay_payment_id}`);
  if (!timingSafeEqual(expected, razorpay_signature)) {
    return json({ verified: false, error: "Signature verification failed." }, 400, headers);
  }

  // Verified. NEXT PHASE: trigger Notion delivery email + add buyer to Brevo here (or via webhook).
  return json({ verified: true, payment_id: razorpay_payment_id }, 200, headers);
}

// ---------- POST /api/razorpay-webhook ----------
// Razorpay calls this server-to-server on payment events. This is the AUTHORITATIVE
// trigger for delivery (fires even if the buyer closes the tab). It:
//   1. verifies the webhook signature (HMAC-SHA256 of the raw body w/ the webhook secret)
//   2. on payment.captured, adds the buyer to Brevo + sends the delivery email.
async function handleWebhook(request, env) {
  const WEBHOOK_SECRET = env.RAZORPAY_WEBHOOK_SECRET;
  if (!WEBHOOK_SECRET) return new Response("Webhook secret not configured", { status: 500 });

  const raw = await request.text(); // must verify against the RAW body
  const headerSig = request.headers.get("x-razorpay-signature") || "";
  const expected = await hmacSha256Hex(WEBHOOK_SECRET, raw);
  if (!timingSafeEqual(expected, headerSig)) {
    return new Response("Invalid signature", { status: 400 });
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  // Fulfil on payment.captured only. Razorpay also sends order.paid for the same
  // payment (site checkout and Payment Links both create an order), and with no
  // PROCESSED KV bound there is no idempotency guard, so handling both events sent
  // every buyer two identical delivery emails.
  if (body.event !== "payment.captured") {
    return new Response("Ignored event", { status: 200 });
  }

  const payment = body && body.payload && body.payload.payment && body.payload.payment.entity;
  if (!payment) {
    return new Response("No payment entity; nothing to deliver", { status: 200 });
  }

  const notes = payment.notes || {};
  const paymentId = payment.id;
  const name = notes.name || "";

  // Razorpay's mobile flow can complete on phone number alone and then report the
  // payment email as the placeholder void@razorpay.com. Delivery is an emailed link,
  // so prefer the address the buyer typed on our own form (checkout.js → notes.email).
  const email = firstDeliverableEmail(notes.email, payment.email);
  if (!email) {
    // A real, paid-for sale we cannot fulfil. Shout about it rather than 200-ing quietly.
    await alertUndeliverable(env, paymentId, payment).catch(() => {});
    return new Response("No deliverable email; alerted support", { status: 200 });
  }

  // Idempotency (optional): if a KV namespace named PROCESSED is bound, skip duplicates.
  if (env.PROCESSED) {
    if (await env.PROCESSED.get(paymentId)) return new Response("Already processed", { status: 200 });
  }

  try {
    await brevoUpsertContact(env, email, name);
    await brevoSendDeliveryEmail(env, email, name);
  } catch (e) {
    // Non-2xx makes Razorpay retry the webhook, so a transient failure self-heals.
    return new Response("Delivery failed: " + String(e), { status: 500 });
  }

  if (env.PROCESSED) {
    await env.PROCESSED.put(paymentId, "1", { expirationTtl: 60 * 60 * 24 * 30 });
  }
  return new Response("OK", { status: 200 });
}

// Add/update the buyer in Brevo and (optionally) drop them in the buyers list.
async function brevoUpsertContact(env, email, name) {
  if (!env.BREVO_API) throw new Error("BREVO_API not set");
  const payload = { email, updateEnabled: true };
  if (name) payload.attributes = { FIRSTNAME: name };
  if (env.BREVO_BUYER_LIST_ID) payload.listIds = [parseInt(env.BREVO_BUYER_LIST_ID, 10)];

  const r = await fetch("https://api.brevo.com/v3/contacts", {
    method: "POST",
    headers: { "api-key": env.BREVO_API, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
  });
  // 201 created / 204 updated = fine. Ignore "already exists" races.
  if (!r.ok && r.status !== 204) {
    const t = await r.text();
    if (!t.includes("duplicate_parameter")) throw new Error("Brevo contact error: " + t);
  }
}

// Razorpay substitutes placeholder addresses when it doesn't collect a real one.
// Anything on this list is a black hole: mailing it bounces and pollutes the Buyers list.
const PLACEHOLDER_EMAILS = ["void@razorpay.com", "voidforward@razorpay.com"];

function firstDeliverableEmail(...candidates) {
  for (const c of candidates) {
    const e = (c || "").trim().toLowerCase();
    if (!e) continue;
    if (PLACEHOLDER_EMAILS.includes(e)) continue;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) continue;
    return e;
  }
  return "";
}

// A payment captured with no usable email is money taken for an undelivered product.
// Mail the operator so it can be fixed by hand within minutes.
async function alertUndeliverable(env, paymentId, payment) {
  if (!env.BREVO_API) return;
  const to = env.REPLY_TO || "operators.playbook2020s@gmail.com";
  await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: "Operator's Playbook", email: env.SENDER_EMAIL || "hello@operatorsplaybook.com" },
      to: [{ email: to }],
      subject: `⚠️ Paid order with no email — ${paymentId}`,
      htmlContent:
        `<p>A payment was captured but carried no deliverable email address, so the playbook was NOT sent.</p>` +
        `<p><strong>Payment id:</strong> ${paymentId}<br>` +
        `<strong>Contact:</strong> ${payment.contact || "(none)"}<br>` +
        `<strong>Razorpay email:</strong> ${payment.email || "(none)"}<br>` +
        `<strong>Amount:</strong> ₹${(payment.amount || 0) / 100}</p>` +
        `<p>Find them in the Razorpay dashboard and deliver manually.</p>`,
    }),
  });
}

// Send the product-delivery email (the Notion course link) via Brevo transactional API.
async function brevoSendDeliveryEmail(env, email, name) {
  if (!env.BREVO_API) throw new Error("BREVO_API not set");
  const courseUrl = env.NOTION_COURSE_URL;
  if (!courseUrl) throw new Error("NOTION_COURSE_URL not set");

  // From must be on an authenticated domain (Brevo → Senders/Domains), or Gmail files it as spam.
  // Replies go somewhere a human reads — hello@ is send-only unless a forwarder is set up.
  const senderEmail = env.SENDER_EMAIL || "hello@operatorsplaybook.com";
  const senderName = env.SENDER_NAME || "Operator's Playbook";
  const replyTo = env.REPLY_TO || "operators.playbook2020s@gmail.com";
  const hi = name ? `Hi ${name},` : "Hi,";

  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;max-width:560px">` +
    `<p>${hi}</p>` +
    `<p>Thanks for picking up the <strong>Meta Ads Playbook (Beginner)</strong>. Here's your copy:</p>` +
    `<p style="margin:26px 0">` +
    `<a href="${courseUrl}" style="background:#E8893A;color:#1a1206;text-decoration:none;font-weight:bold;padding:13px 24px;border-radius:8px;display:inline-block">Open the playbook in Notion →</a>` +
    `</p>` +
    `<p>Click <strong>Duplicate</strong> (top-right in Notion) and it's yours to keep, edit, and mark up. Start with Chapter 0, then actually do the task at the end of each chapter inside your own ad account — that's the whole point of a read-and-do playbook.</p>` +
    `<p>Trouble opening it? Just reply to this email, or write to <a href="mailto:${replyTo}">${replyTo}</a>.</p>` +
    `<p>— Mayank<br>Operator's Playbook</p>` +
    `</div>`;

  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API, "Content-Type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      replyTo: { email: replyTo, name: senderName },
      to: [{ email, name: name || email }],
      subject: "Your Meta Ads Playbook (Beginner) — access inside",
      htmlContent: html,
    }),
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error("Brevo email error: " + t);
  }
}

// ---------- POST /api/lead ----------
// Free Chapter 1 opt-in AND abandoned-checkout capture (body.source === "checkout").
// Adds the email to the Brevo "Leads" list (env.BREVO_LEADS_LIST_ID), which triggers the
// nurture automation in Brevo. For the opt-in, the frontend then opens Chapter 1 immediately.
// Email validation. The old check was /^[^@\s]+@[^@\s]+\.[^@\s]+$/, which accepted
// "gulfanali7881@gmail.comkk" — a real signup that reached the Leads list and would
// have hard-bounced. Bounces cost sender reputation, and email is the channel that
// actually produced the first sale, so it is worth protecting.
//
// Two additions over a structural check:
//   1. A typo guard on the big providers. "gmail.comkk", "gmail.con", "yahoo.co"
//      are unambiguously mistakes; any other domain is left alone so we never
//      reject a legitimate rare TLD.
//   2. A short disposable-domain list.
const BIG_PROVIDERS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in",
  "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "icloud.com",
  "me.com", "rediffmail.com", "protonmail.com", "proton.me",
]);
const BIG_STEMS = new Set([
  "gmail", "googlemail", "yahoo", "hotmail", "outlook", "live",
  "icloud", "rediffmail", "protonmail",
]);
const DISPOSABLE = [
  "mailinator", "tempmail", "temp-mail", "10minutemail", "guerrillamail",
  "yopmail", "trashmail", "sharklasers", "dispostable", "getnada",
  "maildrop", "throwaway", "crybio.com",
];

function validEmail(raw) {
  const e = String(raw || "").trim().toLowerCase();
  // Structure: one @, a dotted domain, and an alphabetic TLD of 2-24 chars.
  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)*\.[A-Za-z]{2,24}$/.test(e)) return false;
  const domain = e.slice(e.lastIndexOf("@") + 1);
  if (DISPOSABLE.some((d) => domain.includes(d))) return false;
  const stem = domain.slice(0, domain.indexOf("."));
  if (BIG_STEMS.has(stem) && !BIG_PROVIDERS.has(domain)) return false;
  return true;
}

async function handleLead(request, env) {
  const headers = { "Content-Type": "application/json" };
  if (!env.BREVO_API) return json({ error: "Email service not configured." }, 500, headers);

  let data;
  try {
    data = await request.json();
  } catch {
    return json({ error: "Invalid request." }, 400, headers);
  }

  const email = ((data && data.email) || "").trim();
  const name = ((data && data.name) || "").trim();
  // source: "checkout" = the buy-modal fired this (abandoned-checkout capture, see checkout.js).
  // Anything else = the free Chapter 1 opt-in.
  const fromCheckout = data && data.source === "checkout";
  if (!validEmail(email)) {
    return json({ error: "Please enter a valid email." }, 400, headers);
  }

  try {
    const attributes = {};
    if (name) attributes.FIRSTNAME = name;
    if (fromCheckout) {
      // Both attributes must exist in Brevo (Contacts -> Settings -> Contact attributes):
      //   CHECKOUT_STARTED  boolean     CHECKOUT_AT  date
      // A Brevo automation on CHECKOUT_STARTED = true (wait 12h, skip if in Buyers list)
      // is the abandoned-checkout email. If the attributes don't exist yet, Brevo rejects the
      // whole upsert — so we retry without them rather than lose the lead.
      attributes.CHECKOUT_STARTED = true;
      attributes.CHECKOUT_AT = new Date().toISOString().slice(0, 10);
    }
    // Everyone lands in Leads. Checkout-starters ALSO join a dedicated list, and that
    // list join is what the abandoned-checkout automation triggers on.
    //
    // WHY A LIST AND NOT THE CHECKOUT_STARTED ATTRIBUTE: this Brevo plan has no
    // "contact attribute updated" trigger — the Contacts triggers are list-based only.
    // A list join also fires for a brand-new contact and a returning lead alike,
    // whereas an attribute written during contact CREATION never "changes" and so
    // would silently never fire for anyone who goes straight to buy.
    // The attribute is still written: it drives segmentation and reporting.
    // Free resource pages (/free/...) send source "free-<slug>". Those sign-ups must NOT join
    // Leads (that starts the course nurture): they go to BREVO_FREE_LIST_ID, or, until that list
    // exists, are saved as contacts with no list.
    const fromFree = !!(data && typeof data.source === "string" && data.source.startsWith("free-"));
    const lists = [];
    if (fromFree) {
      if (env.BREVO_FREE_LIST_ID) lists.push(parseInt(env.BREVO_FREE_LIST_ID, 10));
    } else if (env.BREVO_LEADS_LIST_ID) lists.push(parseInt(env.BREVO_LEADS_LIST_ID, 10));
    if (fromCheckout && env.BREVO_CHECKOUT_LIST_ID) {
      lists.push(parseInt(env.BREVO_CHECKOUT_LIST_ID, 10));
    }
    const listIds = lists.length ? lists : undefined;

    const upsert = (attrs) =>
      fetch("https://api.brevo.com/v3/contacts", {
        method: "POST",
        headers: { "api-key": env.BREVO_API, "Content-Type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          email,
          updateEnabled: true,
          ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
          ...(listIds ? { listIds } : {}),
        }),
      });

    let r = await upsert(attributes);
    if (!r.ok && r.status !== 204) {
      const t = await r.text();
      if (fromCheckout && !t.includes("duplicate_parameter")) {
        // Most likely the CHECKOUT_* attributes haven't been created in Brevo yet. Keep the lead.
        const fallback = name ? { FIRSTNAME: name } : {};
        r = await upsert(fallback);
        if (!r.ok && r.status !== 204) {
          const t2 = await r.text();
          if (!t2.includes("duplicate_parameter")) return json({ error: "Could not sign you up. Please try again." }, 500, headers);
        }
      } else if (!t.includes("duplicate_parameter")) {
        return json({ error: "Could not sign you up. Please try again." }, 500, headers);
      }
    }
  } catch (e) {
    return json({ error: "Could not sign you up. Please try again." }, 500, headers);
  }

  return json({ ok: true }, 200, headers);
}

// ---------- GET /api/health ----------
// Exists because of the 3-5 Sep 2026 outage: the Brevo API key was rotated, the Worker
// secret was not, and /api/lead returned 500 for two days. Ads kept spending, every
// Chapter 1 download silently failed, and two buyers were lost before anyone noticed.
//
// It deliberately does NOT post to /api/lead: a synthetic signup would create a real
// Brevo contact and trigger the nurture on every check. Instead it calls Brevo's
// read-only /v3/account with the SAME secret /api/lead uses, so an expired key, a
// revoked key, or an IP allowlist that starts rejecting the Worker all surface here.
//
// Returns 200 when healthy and 503 when not, so any uptime checker can watch it.
// Body is coarse on purpose — status codes only, never key material or account data.
let HEALTH_CACHE = null; // { at, body, status } — throttles the upstream call per isolate.

async function health(env) {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  const now = Date.now();
  if (HEALTH_CACHE && now - HEALTH_CACHE.at < 60000) {
    return json({ ...HEALTH_CACHE.body, cached: true }, HEALTH_CACHE.status, headers);
  }

  const checks = { brevo: "unknown", razorpay_key: "unknown", price_paise: PRICE_PAISE };

  if (!env.BREVO_API) {
    checks.brevo = "missing_secret";
  } else {
    try {
      const r = await fetch("https://api.brevo.com/v3/account", {
        headers: { "api-key": env.BREVO_API, accept: "application/json" },
      });
      // 401 is the exact signature of the September outage (rotated key / IP block).
      checks.brevo = r.ok ? "ok" : String(r.status);
    } catch (e) {
      checks.brevo = "unreachable";
    }
  }

  // Cheap config assertion — catches a half-configured deploy without calling Razorpay.
  checks.razorpay_key = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET ? "ok" : "missing_secret";

  // Instagram comment-to-DM token. Informational only: it does not affect "ok" (payments).
  if (!env.IG_ACCESS_TOKEN) {
    checks.instagram = "missing_secret";
  } else {
    try {
      const r = await fetch(IG_GRAPH + IG_USER_ID + "?fields=id", {
        headers: { Authorization: "Bearer " + env.IG_ACCESS_TOKEN },
      });
      checks.instagram = r.ok ? "ok" : String(r.status);
    } catch (e) {
      checks.instagram = "unreachable";
    }
  }

  checks.free_gate = env.FREE_LINK_SECRET ? "on" : "off"; // informational

  const ok = checks.brevo === "ok" && checks.razorpay_key === "ok";
  const body = { ok, checks, ts: new Date().toISOString() };
  const status = ok ? 200 : 503;
  HEALTH_CACHE = { at: now, body, status };
  return json(body, status, headers);
}

// ---------- helpers ----------
async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers });
}
