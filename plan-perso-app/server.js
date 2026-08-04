require("dotenv").config();
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const USERS_DIR = path.join(DATA_DIR, "users");
fs.mkdirSync(USERS_DIR, { recursive: true });

app.use(express.json());
app.set("trust proxy", 1);
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      maxAge: 1000 * 60 * 60 * 24 * 60, // 60 jours — l'utilisateur reste connecté
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    },
  })
);

// ---------- Helpers ----------
function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}
function emailToId(email) {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 24);
}
function userFile(userId) {
  return path.join(USERS_DIR, `${userId}.json`);
}
function loadUser(userId) {
  return readJSON(userFile(userId), null);
}
function saveUser(userId, data) {
  writeJSON(userFile(userId), data);
}
function requireAuth(req, res, next) {
  if (req.session && req.session.userId && loadUser(req.session.userId)) return next();
  res.status(401).json({ error: "unauthenticated" });
}
function publicUser(u) {
  return { email: u.email, config: u.config || null, theme: u.theme || "combat" };
}

// ---------- Auth ----------
app.post("/api/signup", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email et mot de passe requis" });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: "Email invalide" });
  if (password.length < 6) return res.status(400).json({ error: "Mot de passe : 6 caractères minimum" });

  const userId = emailToId(email);
  if (loadUser(userId)) return res.status(409).json({ error: "Un compte existe déjà avec cet email" });

  const hash = await bcrypt.hash(password, 10);
  const user = {
    email: email.trim().toLowerCase(),
    passwordHash: hash,
    createdAt: new Date().toISOString(),
    config: null,
    theme: "combat",
    checks: {},
    meals: {},
  };
  saveUser(userId, user);
  req.session.userId = userId;
  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email et mot de passe requis" });
  const userId = emailToId(email);
  const user = loadUser(userId);
  if (!user) return res.status(401).json({ error: "Email ou mot de passe incorrect" });
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) return res.status(401).json({ error: "Email ou mot de passe incorrect" });
  req.session.userId = userId;
  res.json({ ok: true, user: publicUser(user) });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/me", (req, res) => {
  if (!req.session || !req.session.userId) return res.json({ authed: false });
  const user = loadUser(req.session.userId);
  if (!user) return res.json({ authed: false });
  res.json({ authed: true, user: publicUser(user) });
});

// ---------- Config / theme ----------
app.post("/api/config", requireAuth, (req, res) => {
  const user = loadUser(req.session.userId);
  user.config = req.body.config;
  if (req.body.theme) user.theme = req.body.theme;
  saveUser(req.session.userId, user);
  res.json({ ok: true });
});

app.post("/api/theme", requireAuth, (req, res) => {
  const user = loadUser(req.session.userId);
  user.theme = req.body.theme || "combat";
  saveUser(req.session.userId, user);
  res.json({ ok: true });
});

// ---------- Données par jour ----------
app.get("/api/week", requireAuth, (req, res) => {
  const user = loadUser(req.session.userId);
  const dates = (req.query.dates || "").split(",").filter(Boolean);
  const out = {};
  dates.forEach((d) => {
    out[d] = { checks: (user.checks || {})[d] || {}, meals: (user.meals || {})[d] || [] };
  });
  res.json(out);
});

app.post("/api/checks/:date", requireAuth, (req, res) => {
  const user = loadUser(req.session.userId);
  user.checks = user.checks || {};
  user.checks[req.params.date] = req.body;
  saveUser(req.session.userId, user);
  res.json({ ok: true });
});

app.post("/api/meals/:date", requireAuth, (req, res) => {
  const user = loadUser(req.session.userId);
  user.meals = user.meals || {};
  user.meals[req.params.date] = req.body;
  saveUser(req.session.userId, user);
  res.json({ ok: true });
});

// ---------- IA ----------
async function callClaude(system, userContent, maxTokens = 900) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      // Vérifie l'ID de modèle courant sur la doc Anthropic si besoin.
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5",
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: userContent }],
    }),
  });
  const data = await r.json();
  const block = (data.content || []).find((b) => b.type === "text");
  if (!block) throw new Error(data?.error?.message || "Pas de réponse du modèle");
  const match = block.text.match(/[\{\[][\s\S]*[\}\]]/);
  if (!match) throw new Error("Réponse illisible");
  return JSON.parse(match[0]);
}

app.post("/api/estimate", requireAuth, async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: "IA non configurée sur ce serveur" });
  const { description } = req.body || {};
  if (!description) return res.status(400).json({ error: "Description manquante" });
  const user = loadUser(req.session.userId);
  const ctx = user.config ? `Contexte : objectif "${user.config.goalLabel}", poids ${user.config.curWeight || "?"}kg.` : "";

  const system = `Tu es un assistant nutritionniste. Tu estimes les macros d'un plat décrit en français, même informellement, avec ou sans quantités.
${ctx}
Si aucune quantité n'est donnée, suppose une portion standard adulte.
Réponds UNIQUEMENT en JSON strict, sans texte ni balises autour :
{"kcal":number,"protein":number,"carbs":number,"fat":number,"summary":"résumé court en français (5-8 mots)"}`;

  try {
    const out = await callClaude(system, description, 400);
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
});

app.post("/api/suggest-meal", requireAuth, async (req, res) => {
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: "IA non configurée sur ce serveur" });
  const { remaining, prefs } = req.body || {};
  if (!remaining) return res.status(400).json({ error: "Quota restant manquant" });

  const system = `Tu es un assistant nutritionniste. On te donne le quota de macros restant pour la journée d'un sportif.
Propose 3 repas concrets et réalistes qui rentrent dans ce quota (à ±10% près), avec des quantités précises en grammes.
${prefs ? "Préférences alimentaires à respecter : " + prefs : ""}
Privilégie des aliments simples et courants. Chaque repas doit être décrit en une phrase claire avec les quantités.
Réponds UNIQUEMENT en JSON strict, un tableau, sans texte autour :
[{"titre":"nom court du plat","details":"aliments avec quantités précises","kcal":number,"protein":number,"carbs":number,"fat":number}]`;

  const prompt = `Quota restant : ${remaining.kcal} kcal, ${remaining.protein}g protéines, ${remaining.carbs}g glucides, ${remaining.fat}g lipides.`;

  try {
    const out = await callClaude(system, prompt, 1200);
    res.json({ suggestions: Array.isArray(out) ? out : [] });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
});

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3210;
app.listen(PORT, () => console.log(`Serveur en écoute sur le port ${PORT}`));
