# Sondages en direct — Web Temps Réel

Outil de sondages d'un salon de conférences. Les participants votent depuis leur téléphone, les résultats évoluent sans rechargement, et l'animateur ouvre ou clôt les sondages. Tout le temps réel passe par socket.io, en WebSocket uniquement.

## Dépôt Git

Lien du dépôt : à remplacer par l’URL HTTPS du dépôt distant avant le rendu.

## Lancement

Prérequis : Docker, et la commande `docker compose`.

```bash
cp .env.example .env
docker compose up --build -d
```

- Participants : http://localhost:3000
- Animateur : http://localhost:3000/animateur
- Token de test de l'animateur : `salon-demo` (variable `ANIMATOR_TOKEN` dans `.env`)

Le serveur socket.io écoute sur le port **3001**. Le navigateur s'y connecte directement en WebSocket. Arrêt :

```bash
docker compose down
```

Les données restent en mémoire : un redémarrage du serveur repart d'un salon vide.

## Salles

Trois salles : **Salle A**, **Salle B**, **Salle C**. Un participant n'est jamais dans deux salles à la fois.

## Exigences

| Code | Statut |
| --- | --- |
| F1 Pseudo contrôlé à la connexion | fait |
| F2 Au moins 3 salles, une seule à la fois | fait |
| F3 Liste des présents à jour | fait |
| F4 Espace animateur protégé par token | fait |
| F5 Ouverture d'un sondage, confirmation ou refus motivé | fait |
| F6 Clôture, plus aucun vote, résultats finaux | fait |
| F7 Sondage reçu par la salle et par les arrivants | fait |
| F8 Réponse directe au vote, avec la raison du refus | fait |
| F9 Résultats diffusés à la salle et à l'animateur seulement | fait |
| F10 Un seul vote par pseudo et par sondage | fait |
| B1 Retour après coupure : salle, sondage, choix déjà voté | fait |
| B2 Durée, clôture automatique, temps restant | fait |
| B3 Présents et votants par salle, en direct | fait |
| B4 Message privé à un seul participant | fait |

## Événements socket.io

Le transport est **websocket** uniquement (pas de long polling, pas de SSE).

### Connexion

La poignée de main `auth` n'est pas un message applicatif, mais c'est elle qui accepte ou refuse la socket.

| Sens | Données | Refus |
| --- | --- | --- |
| Client participant → serveur | `{ pseudo: string, sessionKey: string }` | `connect_error` : « Pseudo absent ou vide », « Pseudo déjà pris » ou « Pseudo trop long (24 caractères maximum) » |
| Client animateur → serveur | `{ role: "animator", token: string }` | `connect_error` : « Token animateur invalide » |

`sessionKey` est un identifiant stable du navigateur. Il sert uniquement à reconnaître le même participant après une coupure. Deux navigateurs différents ne peuvent pas prendre un pseudo déjà connecté.

### `session:ready`

Serveur → participant, juste après la connexion.

```json
{
  "pseudo": "Ada",
  "rooms": ["Salle A", "Salle B", "Salle C"],
  "state": null,
  "serverNow": 1710000000000
}
```

Si le participant revient avec le même pseudo, `state` est un `RoomState` (salle précédente, sondage, résultats, `myVote`).

### `room:join`

Participant → serveur, avec accusé de réception.

Données : `{ "room": "Salle A" }`

Réponse :

```json
{ "ok": true, "state": { "room": "Salle A", "participants": ["Ada"], "poll": null, "endsAt": null, "results": null, "myVote": null, "serverNow": 1710000000000 } }
```

ou `{ "ok": false, "reason": "Salle inconnue" }`.

### `room:presence`

Serveur → membres de la salle concernée, à chaque arrivée, changement de salle ou déconnexion.

```json
{ "room": "Salle A", "participants": ["Ada", "Basile"] }
```

### `poll:open`

Animateur → serveur, avec accusé.

```json
{
  "room": "Salle A",
  "question": "Quelle piste ce soir ?",
  "choices": ["Atelier", "Conférence"],
  "durationSeconds": 60
}
```

`durationSeconds` vaut `null` s'il n'y a pas de durée. La durée, si elle est présente, est un entier entre 1 et 3600 secondes. Il faut 2 à 4 choix.

Réponse : `{ "ok": true, "poll": { "id": 1, "room": "Salle A", "question": "...", "choices": ["..."], "open": true }, "endsAt": 1710000060000 }`

ou `{ "ok": false, "reason": "Un sondage est déjà ouvert dans cette salle" }`.

Autres raisons possibles : « Sondage invalide », « Salle inconnue », « La question est absente ou vide », « Un sondage comporte entre 2 et 4 choix », « Chaque choix doit être renseigné », « Les choix doivent être distincts », « La durée doit être un nombre entier de secondes », « La durée doit être comprise entre 1 et 3600 secondes », « Action réservée à l'animateur ».

### `poll:close`

Animateur → serveur, avec accusé.

Données : `{ "room": "Salle A" }`

Réponse : `{ "ok": true, "poll": { "id": 1, "open": false }, "results": { "pollId": 1, "counts": { "Atelier": 2 }, "total": 2 } }`

ou `{ "ok": false, "reason": "Aucun sondage ouvert dans cette salle" }`.

### `poll:opened`, `poll:results`, `poll:closed`

Serveur → membres de la salle du sondage **et** aux animateurs connectés. Aucune autre salle ne les reçoit.

```json
{
  "poll": { "id": 1, "room": "Salle A", "question": "...", "choices": ["Atelier", "Conférence"], "open": true },
  "endsAt": 1710000060000,
  "results": { "pollId": 1, "counts": { "Atelier": 1, "Conférence": 0 }, "total": 1 },
  "serverNow": 1710000000000
}
```

`endsAt` est `null` sans minuteur, et redevient `null` à la clôture. `poll.open` passe à `false` dans `poll:closed`.

### `vote:cast`

Participant → serveur, avec accusé direct (pas seulement une diffusion).

Données : `{ "pollId": 1, "choice": "Atelier" }`

Réponse acceptée : `{ "ok": true, "choice": "Atelier", "results": { "pollId": 1, "counts": { "Atelier": 1 }, "total": 1 } }`

Réponse refusée : `{ "ok": false, "reason": "Vote déjà fait" }`

Raisons : « Sondage clos », « Choix inconnu », « Participant hors de la salle », « Vote déjà fait », « Sondage inconnu ». Un vote accepté est ensuite diffusé avec `poll:results`.

Le vote est conservé par pseudo, même après une déconnexion.

### `rooms:overview`

Serveur → animateurs, à la connexion d'un animateur et à chaque changement de présence, d'ouverture, de clôture ou de vote.

```json
{
  "serverNow": 1710000000000,
  "rooms": [
    {
      "room": "Salle A",
      "participants": ["Ada"],
      "presentCount": 1,
      "votedCount": 1,
      "poll": null,
      "endsAt": null,
      "results": null
    }
  ]
}
```

`votedCount` compte les votes du dernier sondage de la salle.

### `message:send`

Animateur → serveur, avec accusé.

Données : `{ "room": "Salle A", "pseudo": "Ada", "text": "On vous entend mal." }`

Réponse : `{ "ok": true }` ou `{ "ok": false, "reason": "Ce participant n'est pas dans la salle" }`.

Autres raisons : « Message vide », « Message trop long », « Salle inconnue », « Message invalide ».

### `message:private`

Serveur → **un seul** participant, celui choisi parmi les présents de la salle.

```json
{ "text": "On vous entend mal." }
```

## Types

Le serveur utilise les trois types du sujet (`Participant`, `Poll`, `Vote`) sans `any`. Les champs `endsAt`, les résultats et les vues envoyées au client sont des types supplémentaires : ils ne remplacent pas ces trois-là.

## Bonus B1

Le navigateur mémorise le pseudo et une clé de session. Après un rechargement ou une reconnexion, le serveur replace le participant dans sa dernière salle et lui renvoie le sondage, les résultats et le choix déjà enregistré (`myVote`).
