# Candidature BAC — Secours Parisien (GTA RP)

Site de candidature à la Brigade Anti-Criminalité du serveur GTA RP **Secours Parisien** : un formulaire de demande de formation et le guide de préparation à télécharger.
Site de jeu de rôle, sans lien avec la Police nationale.

| Fichier | Rôle |
|---|---|
| `index.html` | Le formulaire |
| `config.js` | Le seul réglage : l'adresse du worker (étape 2) |
| `bac.png` | Logo de la BAC |
| `guide-preparation-candidat-bac.pdf` | Guide de préparation, téléchargeable depuis le site |
| `worker/worker.js` | Code qui envoie les demandes sur Discord (à copier dans Cloudflare) |

---

## 1. Mettre le site en ligne (GitHub Pages)

1. Crée un repo **public** et ajoute tous les fichiers, en gardant le dossier `worker`.
2. **Settings → Pages** : *Deploy from a branch*, branche `main`, dossier `/ (root)`, puis **Save**.
3. Au bout d'une minute, le site est en ligne : `https://<ton-pseudo>.github.io/<nom-du-repo>/`

À ce stade, le formulaire marche déjà en mode copier-coller : le candidat copie sa demande et la colle dans un ticket.

---

## 2. Envoi direct sur Discord (facultatif, gratuit, environ 15 minutes)

Le candidat se connecte avec son compte Discord, clique sur **Envoyer ma demande**, et elle arrive dans le salon des candidatures.

Il faut un petit serveur gratuit (un *worker* Cloudflare) parce que l'adresse du webhook doit rester secrète : mise dans la page, n'importe qui pourrait écrire dans le salon. Le worker garde les secrets, vérifie le compte Discord du candidat et son appartenance au serveur, puis poste la demande.

### a. Le salon et son webhook

1. Crée le salon des candidatures, par exemple `#candidatures-bac`. Un **salon forum** est pratique : chaque demande devient un post où les formateurs peuvent répondre.
2. **Modifier le salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL du webhook.** Garde-la pour l'étape c.

### b. L'application Discord

1. Va sur <https://discord.com/developers/applications> → **New Application** (par exemple « Candidature BAC »).
2. Onglet **OAuth2** : copie le **Client ID**, puis clique sur **Reset Secret** et copie le **Client Secret**.
3. Laisse la page ouverte : tu ajouteras l'adresse de retour à l'étape c.

Aucun bot n'est nécessaire.

### c. Le worker Cloudflare

1. Crée un compte gratuit sur <https://dash.cloudflare.com>, puis **Workers & Pages → Create → Hello World**. Nomme-le `bac-candidature` et clique sur **Deploy**.
2. **Edit code** : remplace tout le code par le contenu de `worker/worker.js`, puis **Deploy**.
3. **Settings → Variables and Secrets → Add**, une ligne par variable :

| Nom | Type | Valeur |
|---|---|---|
| `DISCORD_CLIENT_ID` | Text | le Client ID (étape b) |
| `DISCORD_CLIENT_SECRET` | Secret | le Client Secret (étape b) |
| `WEBHOOK_URL` | Secret | l'URL du webhook (étape a) |
| `SITE_URL` | Text | l'adresse du site, par exemple `https://pseudo.github.io/candidature-bac/` |
| `GUILD_ID` | Text | l'ID du serveur Discord (voir plus bas) |

4. Copie l'adresse du worker (`https://bac-candidature.<ton-compte>.workers.dev`).
5. Retourne dans l'application Discord, onglet **OAuth2 → Redirects → Add Redirect**, et colle l'adresse du worker suivie de `/callback` :
   `https://bac-candidature.<ton-compte>.workers.dev/callback`, puis **Save Changes**.

**Trouver l'ID du serveur :** dans Discord, *Paramètres utilisateur → Avancés → Mode développeur*, puis clic droit sur l'icône du serveur → **Copier l'identifiant du serveur**.

### d. Brancher le site

Dans `config.js`, mets l'adresse du worker, sans `/` à la fin, puis enregistre (commit) :

```js
window.BAC_CONFIG = {
  WORKER_URL: "https://bac-candidature.ton-compte.workers.dev"
};
```

Le site affiche alors **Se connecter avec Discord**. Fais un essai complet avec ton propre compte.

### Options

Ces variables s'ajoutent dans le worker, comme à l'étape c :

| Variable | Effet |
|---|---|
| `PING_ROLE_ID` | Mentionne un rôle à chaque demande, par exemple les formateurs BAC (clic droit sur le rôle → *Copier l'identifiant*). |
| `FORUM` = `oui` | **Obligatoire si le salon est un forum** : crée un post « Candidature — Nom du personnage » par demande. |
| `REQUIRED_ROLE_IDS` | N'accepte que les membres qui ont l'un de ces rôles (IDs séparés par des virgules), par exemple le rôle Police. |
| `COOLDOWN_MIN` | Anti-doublon : délai en minutes entre deux envois d'un même compte (60 par défaut). Il faut créer un espace KV (*Storage & Databases → KV → Create*) et le lier au worker (*Settings → Bindings → Add → KV namespace*) sous le nom `KV`. |
| `FORUM_TAG_ID` | Pose un tag du forum sur chaque post (ID du tag, réglage avancé). |

Les intitulés des menus Cloudflare et Discord peuvent varier légèrement.

---

## En cas de problème

| Ce qui se passe | Solution |
|---|---|
| Discord affiche « redirect_uri invalide » | L'adresse dans *OAuth2 → Redirects* doit être exactement celle du worker suivie de `/callback`. |
| Le site dit « pas membre du serveur » | Vérifie `GUILD_ID` et que le compte est bien sur le serveur. |
| « Discord a refusé l'envoi (code 404) » | Le webhook a été supprimé ou `WEBHOOK_URL` est fausse. |
| « Discord a refusé l'envoi (code 400) » avec un forum | Ajoute `FORUM` = `oui`. |
| Retour sur une mauvaise page après la connexion | Corrige `SITE_URL` (adresse complète du formulaire). |
| Autre erreur | Dans Cloudflare, ouvre le worker → **Logs** pour voir le message exact. |

**Données :** le worker ne garde rien. Le jeton Discord du candidat est révoqué dès que son pseudo est lu ; seule la demande est postée dans le salon. Avec l'anti-doublon, l'identifiant Discord est gardé le temps du délai.

**Modifier les créneaux de vacation :** ils sont écrits dans `index.html` et dans `worker/worker.js` (constante `VACS`). Change les deux.
