/**
 * Candidature BAC — Secours Parisien (GTA RP)
 * Worker Cloudflare : connexion Discord + envoi de la demande dans le salon des candidatures.
 *
 * Variables à créer dans Cloudflare (Worker → Settings → Variables and Secrets) :
 *   DISCORD_CLIENT_ID      ID de l'application Discord                         (texte)
 *   DISCORD_CLIENT_SECRET  Secret OAuth2 de l'application Discord              (secret)
 *   WEBHOOK_URL            URL du webhook du salon des candidatures            (secret)
 *   SITE_URL               Adresse du formulaire, ex. https://pseudo.github.io/candidature-bac/
 *   GUILD_ID               ID du serveur Discord : seuls ses membres peuvent candidater
 * Facultatif :
 *   REQUIRED_ROLE_IDS      IDs de rôles autorisés à candidater, séparés par des virgules
 *   PING_ROLE_ID           ID du rôle à mentionner à chaque demande (ex. formateurs BAC)
 *   FORUM                  "oui" si le webhook pointe vers un salon forum (un post par demande)
 *   FORUM_TAG_ID           ID du tag de forum à poser sur chaque post (ex. « À traiter »)
 *   COOLDOWN_MIN           Minutes entre deux envois d'un même compte (défaut 60).
 *                          Ne marche que si un espace KV est lié au worker sous le nom KV.
 *
 * Le worker ne garde rien : le jeton Discord est révoqué dès que le pseudo est lu.
 */

const API = "https://discord.com/api/v10";
const SESSION_HOURS = 12;
// Doit correspondre aux créneaux de index.html
const DAYS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const VACS = [
  ["v1", "06 h – 14 h", "BAC jour, en banalisé"],
  ["v2", "14 h – 20 h 50", "BAC jour"],
  ["v3", "20 h 50 – 05 h", "BAC de nuit"],
];

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/login") return login(url, env);
      if (url.pathname === "/callback") return await callback(url, env, ctx);
      if (url.pathname === "/submit") return await submit(req, env);
      if (url.pathname === "/") return new Response("Worker candidature BAC : en ligne.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      return new Response("Introuvable", { status: 404 });
    } catch (e) {
      console.error(e && e.stack ? e.stack : e);
      if (url.pathname === "/submit") return reply(env, { ok: false, error: "Erreur interne du worker. Réessaie dans un instant." }, 500);
      return back(env, { error: "server" });
    }
  },
};

/* ---------- Connexion Discord ---------- */

function login(url, env) {
  const state = (url.searchParams.get("state") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const q = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    redirect_uri: url.origin + "/callback",
    scope: env.GUILD_ID ? "identify guilds.members.read" : "identify",
    state,
  });
  return Response.redirect("https://discord.com/oauth2/authorize?" + q, 302);
}

async function callback(url, env, ctx) {
  const state = (url.searchParams.get("state") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  if (url.searchParams.get("error")) return back(env, { error: "denied", state });
  const code = url.searchParams.get("code");
  if (!code) return back(env, { error: "denied", state });

  const tr = await fetch(API + "/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: url.origin + "/callback",
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
    }),
  });
  if (!tr.ok) {
    console.error("Échange du code refusé", tr.status, await tr.text());
    return back(env, { error: "token", state });
  }
  const { access_token } = await tr.json();
  const auth = { Authorization: "Bearer " + access_token };

  try {
    const ur = await fetch(API + "/users/@me", { headers: auth });
    if (!ur.ok) return back(env, { error: "discord", state });
    const user = await ur.json();

    let member = null;
    if (env.GUILD_ID) {
      const mr = await fetch(`${API}/users/@me/guilds/${env.GUILD_ID}/member`, { headers: auth });
      if (mr.status === 404 || mr.status === 403) return back(env, { error: "not_member", state });
      if (!mr.ok) return back(env, { error: "discord", state });
      member = await mr.json();
      const need = list(env.REQUIRED_ROLE_IDS);
      if (need.length && !need.some((r) => (member.roles || []).includes(r))) return back(env, { error: "missing_role", state });
    }

    const session = await sign({
      id: user.id,
      u: user.username,
      n: (member && member.nick) || user.global_name || user.username,
      a: user.avatar || "",
      g: member ? 1 : 0,
      exp: Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600,
    }, env);
    return back(env, { session, state });
  } finally {
    // On ne garde pas le jeton Discord : il est révoqué tout de suite.
    ctx.waitUntil(fetch(API + "/oauth2/token/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: access_token, token_type_hint: "access_token", client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET }),
    }).catch(() => {}));
  }
}

function siteUrl(env) {
  let s = (env.SITE_URL || "").trim();
  if (s && !s.endsWith("/") && !/\.html?$/i.test(s)) s += "/";
  return s;
}

function back(env, params) {
  return Response.redirect(siteUrl(env) + "#" + new URLSearchParams(params), 302);
}

/* ---------- Envoi de la demande ---------- */

async function submit(req, env) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });
  if (req.method !== "POST") return reply(env, { ok: false, error: "Méthode non autorisée." }, 405);
  if (req.headers.get("Origin") !== new URL(siteUrl(env)).origin) return reply(env, { ok: false, error: "Origine refusée." }, 403);

  const raw = await req.text();
  if (raw.length > 20000) return reply(env, { ok: false, error: "Demande trop longue." }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return reply(env, { ok: false, error: "Demande illisible." }, 400); }

  const who = await verify(body && body.session, env);
  if (!who) return reply(env, { ok: false, error: "Ta connexion Discord a expiré. Reconnecte-toi.", relogin: true }, 401);

  const cdMin = Math.max(1, parseInt(env.COOLDOWN_MIN || "60", 10) || 60);
  const cdKey = "envoi:" + who.id;
  if (env.KV) {
    const last = await env.KV.get(cdKey);
    if (last) {
      const left = Math.max(1, Math.ceil((+last + cdMin * 60000 - Date.now()) / 60000));
      return reply(env, { ok: false, error: `Tu as déjà envoyé une demande. Tu pourras en renvoyer une dans ${left} min.` }, 429);
    }
  }

  const f = clean(body.form);
  if (f.error) return reply(env, { ok: false, error: f.error }, 400);

  const hook = new URL(env.WEBHOOK_URL);
  hook.searchParams.set("wait", "true");
  const ping = (env.PING_ROLE_ID || "").trim();
  const payload = {
    username: "BAC de Paris · Candidatures",
    avatar_url: new URL("bac.png", siteUrl(env)).href,
    content: ping ? `<@&${ping}> nouvelle demande de formation.` : "",
    allowed_mentions: { parse: [], roles: ping ? [ping] : [] },
    embeds: [embed(f, who)],
  };
  if (/^(oui|true|1)$/i.test(env.FORUM || "")) {
    payload.thread_name = `Candidature — ${f.nom}`.slice(0, 100);
    const tag = (env.FORUM_TAG_ID || "").trim();
    if (tag) payload.applied_tags = [tag];
  }

  const r = await fetch(hook.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    console.error("Webhook refusé", r.status, await r.text());
    return reply(env, { ok: false, error: `Discord a refusé l'envoi (code ${r.status}). Préviens un responsable BAC.` }, 502);
  }
  if (env.KV) await env.KV.put(cdKey, String(Date.now()), { expirationTtl: Math.max(60, cdMin * 60) });
  return reply(env, { ok: true });
}

function clean(form) {
  if (!form || typeof form !== "object") return { error: "Formulaire vide." };
  const t = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/\r/g, "").trim().slice(0, max);
  const f = {
    nom: t(form.nom, 60), grade: t(form.grade, 40), unite: t(form.unite, 50), rio: t(form.rio, 20),
    entree: t(form.entree, 10), exp: t(form.exp, 500), moti: t(form.moti, 600),
    pr: t(form.pr, 40), sa: t(form.sa, 10), sdet: t(form.sdet, 120), av: t(form.av, 40),
    fo: (Array.isArray(form.fo) ? form.fo : []).slice(0, 10).map((x) => t(x, 40)).filter(Boolean),
    d: {},
  };
  if (form.d && typeof form.d === "object") for (const k of Object.keys(form.d)) if (/^v[1-3]-[0-6]$/.test(k) && form.d[k]) f.d[k] = 1;
  const missing = [];
  if (!f.nom) missing.push("nom du personnage");
  if (!f.grade) missing.push("grade");
  if (!f.unite) missing.push("unité");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.entree)) missing.push("date d'entrée");
  if (f.exp.length < 20) missing.push("expérience");
  if (f.moti.length < 80) missing.push("motivations (80 caractères minimum)");
  if (!f.pr) missing.push("vacation souhaitée");
  if (!Object.keys(f.d).length) missing.push("disponibilités");
  if (!f.sa) missing.push("sanction en cours");
  if (!f.av) missing.push("avis du supérieur");
  if (!(form.e1 && form.e2)) missing.push("engagements");
  if (missing.length) return { error: "Il manque : " + missing.join(", ") + "." };
  return f;
}

function embed(f, who) {
  const avatar = who.a
    ? `https://cdn.discordapp.com/avatars/${who.id}/${who.a}.png?size=128`
    : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(who.id) >> 22n) % 6n)}.png`;
  const dispo = VACS.map(([k, h, l]) => {
    const ds = DAYS.filter((_, j) => f.d[`${k}-${j}`]);
    return ds.length ? `**${h}** (${l}) : ${ds.join(", ")}` : null;
  }).filter(Boolean).join("\n");
  const [y, m, d] = f.entree.split("-").map(Number);
  const since = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y} (${seniority(y, m, d)})`;
  return {
    title: "Demande de formation — BAC",
    color: 0x1b3d8f,
    author: { name: `${who.n} (@${who.u})`.slice(0, 256), icon_url: avatar },
    description: `<@${who.id}> demande à intégrer la BAC.` + (who.g ? " Membre du serveur vérifié." : ""),
    fields: [
      { name: "Personnage", value: f.nom, inline: true },
      { name: "Grade et unité", value: `${f.grade} — ${f.unite}`, inline: true },
      { name: "RIO RP", value: f.rio || "—", inline: true },
      { name: "Dans la police depuis", value: since, inline: true },
      { name: "Vacation souhaitée", value: f.pr, inline: true },
      { name: "Avis du supérieur", value: f.av, inline: true },
      { name: "Sanction en cours", value: f.sa + (f.sa === "Oui" && f.sdet ? ` — ${f.sdet}` : ""), inline: false },
      { name: "Formations suivies", value: f.fo.length ? f.fo.join(", ") : "aucune", inline: false },
      { name: "Disponibilités", value: dispo, inline: false },
      { name: "Expérience", value: f.exp, inline: false },
      { name: "Motivations", value: f.moti, inline: false },
    ],
    footer: { text: "Formulaire de candidature · Secours Parisien (GTA RP)" },
    timestamp: new Date().toISOString(),
  };
}

function seniority(y, m, d) {
  const now = new Date();
  const days = Math.round((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(y, m - 1, d)) / 864e5);
  if (days < 0) return "date à venir";
  if (days < 7) return days <= 1 ? `${days} jour` : `${days} jours`;
  const w = Math.floor(days / 7);
  return w === 1 ? "1 semaine" : `${w} semaines`;
}

/* ---------- Outils ---------- */

function list(v) {
  return String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function cors(env) {
  return {
    "Access-Control-Allow-Origin": new URL(siteUrl(env)).origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function reply(env, data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(env) } });
}

const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const hmacKey = (env) => crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET || env.DISCORD_CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

async function sign(payload, env) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(body));
  return body + "." + b64u(sig);
}

async function verify(token, env) {
  try {
    if (typeof token !== "string" || token.length > 2000) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(env), unb64u(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(body)));
    if (!p.id || !/^\d{5,25}$/.test(p.id) || !p.exp || p.exp < Date.now() / 1000) return null;
    return p;
  } catch {
    return null;
  }
}
