# Installateur RLFaster pour Windows 10/11 (x64)

Interface graphique, aucun Node.js nécessaire. Le joueur copie son jeton personnel dans l'installateur, sélectionne le dossier du jeu si nécessaire et confirme l'installation. Pour Steam, le SteamID64 du joueur est nécessaire ; en Epic, le compte est identifié à partir du jeton.

Le jeton est protégé par DPAPI pour l'utilisateur Windows courant. Le connecteur s'exécute sans fenêtre au démarrage de Windows (clé Run HKCU), collecte les données du socket TCP local 127.0.0.1:49123, sélectionne le joueur par son identifiant et transmet les matchs terminés à l'API HTTPS RLFaster. Aucun autre identifiant Epic n'est envoyé dans les résultats. Les matchs non transmis restent dans une file par compte, dans %LOCALAPPDATA%\\RLFaster\\Connecteur. Le fichier de configuration du jeu est sauvegardé avant modification ; l'autorisation administrateur n'est demandée que si nécessaire pour ce fichier.

Lancer à nouveau l'installateur pour reconfigurer ou désactiver le programme. Lors d'une désinstallation, le jeton local est supprimé, mais les statistiques et sauvegardes ne sont pas effacées. Ne pas installer en parallèle d'un ancien connecteur.

Compilation : `dotnet publish RLFaster.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o dist`. Le binaire accepte `--self-test` pour vérifier la configuration INI, le découpage TCP, l'identité du joueur, la déduplication et la protection du jeton.

Source de l'API : https://www.rocketleague.com/developer/stats-api
