require("dotenv").config();
const express = require("express");
const session = require("express-session");
const fs = require("fs");
const path = require("path");

const app = express();
const DATA_DIR = path.join(__dirname, "data");
const CHECKS_DIR = path.join(DATA_DIR, "checks");
const MEALS_DIR = path.join(DATA_DIR, "meals");
[DATA_DIR, CHECKS_DIR, MEALS_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));

app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || "change-me-please",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 24 * 30 }, // 30 days
  })
);

function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  res.status(401).json({ error: "unauthenticated" });
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// ---------- Auth ----------
app.post("/api/login", (req, res) => {
  const { password } = req.body || {};
  if (!process.env.APP_PASSWORD) {
    return res.status(500).json({ error: "APP_PASSWORD non configuré côté serveur" });
  }
  if (password === process.env.APP_PASSWORD) {
    req.session.authed = true;
    return res.json({ ok: true });
  }
  res.status(401).json({ error: "Mot de passe incorrect" });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/session", (req, res) => {
  res.json({ authed: !!(req.session && req.session.authed) });
});

// ---------- Config ----------
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

app.get("/api/config", requireAuth, (req, res) => {
  res.json(readJSON(CONFIG_FILE, null));
});

app.post("/api/config", requireAuth, (req, res) => {
  writeJSON(CONFIG_FILE, req.body);
  res.json({ ok: true });
});

// ---------- Checks & meals (per date) ----------
app.get("/api/day/:date", requireAuth, (req, res) => {
  const { date } = req.params;
  res.json({
    checks: readJSON(path.join(CHECKS_DIR, `${date}.json`), {}),
    meals: readJSON(path.join(MEALS_DIR, `${date}.json`), []),
  });
});

app.post("/api/checks/:date", requireAuth, (req, res) => {
  writeJSON(path.join(CHECKS_DIR, `${req.params.date}.json`), req.body);
  res.json({ ok: true });
});

app.post("/api/meals/:date", requireAuth, (req, res) => {
  writeJSON(path.join(MEALS_DIR, `${req.params.date}.json`), req.body);
  res.json({ ok: true });
});

// ---------- AI meal estimation (server-side, key never exposed to client) ----------
app.post("/api/estimate", requireAuth, async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY non configurée côté serveur" });
  }
  const { description, profileText } = req.body || {};
  if (!description) return res.status(400).json({ error: "description manquante" });

  const system = `Tu es un assistant nutritionniste. Tu estimes les macros d'un plat décrit en français, même de façon informelle, avec ou sans quantités précises.
${profileText || ""}
Réponds UNIQUEMENT avec un JSON strict, sans texte avant/après, sans balises markdown, au format exact :
{"kcal":number,"protein":number,"carbs":number,"fat":number,"summary":"résumé court en français (5-8 mots)"}`;

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        // Vérifie l'ID de modèle courant sur console.anthropic.com/docs avant déploiement,
        // les identifiants API changent avec le temps.
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
        max_tokens: 500,
        system,
        messages: [{ role: "user", content: description }],
      }),
    });
    const data = await r.json();
    const block = (data.content || []).find((b) => b.type === "text");
    if (!block) return res.status(502).json({ error: "Pas de réponse du modèle", raw: data });
    const match = block.text.match(/\{[\s\S]*\}/);
    if (!match) return res.status(502).json({ error: "JSON introuvable dans la réponse" });
    res.json(JSON.parse(match[0]));
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3210;
app.listen(PORT, () => console.log(`plan-perso-app en écoute sur le port ${PORT}`));
