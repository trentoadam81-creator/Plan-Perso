# Plan de combat — dashboard perso

Petit site perso (login par mot de passe unique, pas de multi-comptes) qui affiche ton plan
de séances + suivi macros, avec estimation IA des repas via l'API Anthropic.

## Stack

- Node.js + Express (backend, ~150 lignes, pas de framework lourd)
- Stockage en fichiers JSON (pas de base de données à gérer — largement suffisant pour un usage perso)
- Frontend HTML/CSS/JS vanilla, un seul fichier (`public/index.html`)
- Auth : un seul mot de passe (toi), session cookie — pas de vrai système multi-utilisateurs

## Installation sur ton VPS Hostinger

### 1. Prérequis sur le VPS

```bash
# Vérifie que Node.js 18+ est installé
node -v
# Si absent ou trop vieux :
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# pm2 pour garder l'app en vie (comme pour n8n probablement déjà en place)
sudo npm install -g pm2
```

### 2. Copier le projet sur le serveur

Depuis ta machine locale (remplace `user@ton-vps` par tes identifiants SSH) :

```bash
scp -r plan-perso-app user@ton-vps:/home/user/plan-perso-app
```

Ou clone-le depuis un repo Git privé si tu préfères versionner.

### 3. Configuration

Sur le VPS, dans le dossier du projet :

```bash
cd plan-perso-app
npm install
cp .env.example .env
nano .env   # remplis APP_PASSWORD, SESSION_SECRET, ANTHROPIC_API_KEY
```

Pour générer un `SESSION_SECRET` solide :
```bash
openssl rand -hex 32
```

### 4. Lancer avec pm2

```bash
pm2 start server.js --name plan-perso
pm2 save
pm2 startup   # suit les instructions affichées pour que ça redémarre après un reboot serveur
```

### 5. Reverse proxy nginx + HTTPS

Si nginx tourne déjà pour n8n, ajoute un nouveau bloc serveur (ex: `/etc/nginx/sites-available/plan-perso`) :

```nginx
server {
    listen 80;
    server_name plan.ton-domaine.fr;

    location / {
        proxy_pass http://localhost:3210;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/plan-perso /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx

# HTTPS gratuit avec certbot (si pas déjà fait pour n8n)
sudo certbot --nginx -d plan.ton-domaine.fr
```

Il te faut un sous-domaine (`plan.ton-domaine.fr`) qui pointe vers l'IP de ton VPS —
si tu as déjà un domaine pour n8n, ajoute juste un enregistrement DNS A supplémentaire.

### 6. Vérifier

Va sur `https://plan.ton-domaine.fr`, mets ton mot de passe, configure ton plan.
Tes données (config, séances cochées, repas) sont dans `data/` sur le serveur —
pense à sauvegarder ce dossier de temps en temps (`scp` ou petit script cron).

## Sans clé API Anthropic

Le site fonctionne sans — tout marche sauf "Chercher un aliment" et "Journal repas" (l'IA),
qui afficheront une erreur claire si `ANTHROPIC_API_KEY` n'est pas configurée.
Tu peux ajouter la clé plus tard sans rien casser.

## Limites de cette version

- Un seul utilisateur (toi), pas de comptes multiples — volontaire, pour rester simple
- Pas de HTTPS out-of-the-box tant que le DNS + certbot ne sont pas faits
- Pas de sauvegarde automatique des données — à toi de les backuper (le dossier `data/`)
