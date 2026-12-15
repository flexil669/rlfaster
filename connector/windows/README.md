# Connecteur Windows RLFaster (expérimental)

Ce connecteur utilise l'API Stats officielle intégrée à Rocket League. Il fonctionne avec Rocket League installé via Steam ou Epic Games. Il ne lit pas les fichiers de logs et ne nécessite pas BakkesMod.

## Données collectées

À la fin d'un match, il envoie à RLFaster : identifiant du match, mode, arène, équipe, score, buts, tirs, passes, arrêts, touches et démolitions. Le compte Epic est déterminé côté serveur par le jeton personnel ; le connecteur ne peut pas choisir un autre compte.

L'API Stats locale fournit ces statistiques en direct. Elle ne fournit pas le MMR ni les rangs compétitifs : ceux-ci restent gérés séparément par RLFaster.

## Installation

1. Installer Node.js 20 ou plus récent.
2. Dans le dossier du connecteur, copier `config.example.json` vers `config.json`.
3. Renseigner le jeton personnel RLFaster dans `connectorToken`.
4. Laisser temporairement `playerPrimaryId` et `playerName` vides pour le premier lancement.
5. Ouvrir PowerShell dans ce dossier et exécuter `npm install`, puis `npm start`. Lors du premier match, le connecteur affiche les noms et identifiants de plateforme détectés. Arrêter le programme, copier l'identifiant correspondant à ton joueur dans `playerPrimaryId` de `config.json`, puis relancer `npm start`. Le nom exact peut aussi être utilisé dans `playerName`, mais l'identifiant est préférable.

Le jeton est conservé uniquement dans le fichier local `config.json`, ignoré par Git. Ne le partage pas. Après chaque match enregistré, RLFaster prolonge sa validité de 90 jours sans changer le jeton sur le PC. Après 90 jours sans match enregistré, ou si tu génères un nouveau jeton, tu dois configurer le nouveau jeton manuellement.

## Activer l'API Stats de Rocket League

Dans le dossier **d'installation du jeu** (pas dans Documents), ouvrir :

`<dossier Rocket League>\TAGame\Config\TAStatsAPI.ini`

Sur Steam, ce dossier se trouve généralement sous `steamapps\common\rocketleague\TAGame\Config`. Créer `TAStatsAPI.ini` s'il n'existe pas, puis y mettre :

```ini
[TAGame.MatchStatsExporter_TA]
PacketSendRate=1
Port=49123
WebPort=49124
```

Si le fichier existe déjà, conserver les autres réglages et ajouter ou modifier uniquement cette section. Enregistrer, puis redémarrer complètement Rocket League.

Le connecteur se connecte au WebSocket local `ws://127.0.0.1:49124`. Il ne rend pas ce port accessible sur Internet.

## Limites connues

- Le joueur doit être identifié sans ambiguïté par son identifiant de plateforme ou son nom exact. Le nom peut changer ; l'identifiant de plateforme est préférable.
- Rocket League ne fournit `MatchGuid` que pour les matchs en ligne ou LAN. L'entraînement libre et certains modes locaux ne peuvent donc pas être synchronisés par ce connecteur.
- Un match quitté avant l'événement officiel de fin peut ne pas être transmis.
- Le connecteur utilise le dernier état reçu avant la fin du match. Le premier essai réel doit confirmer le comportement sur une partie en ligne.
- Le connecteur n'envoie rien si le joueur n'est pas identifié ou si les statistiques finales manquent.

Documentation officielle : https://www.rocketleague.com/developer/stats-api
