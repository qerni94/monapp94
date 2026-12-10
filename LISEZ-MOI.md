# Mon IPTV — version TV (Fire TV / Android TV)

## 1. Fabriquer l'appli avec GitHub (une seule fois, ~15 min)

1. Crée un compte gratuit sur **github.com**.
2. Clique sur **+** (en haut à droite) > **New repository**.
   - Nom : `moniptv-tv`
   - Coche **Public** (indispensable pour que la Fire TV puisse télécharger l'appli ;
     le code ne contient aucun identifiant, ils restent sur ta TV).
   - Clique sur **Create repository**.
3. Sur la page du dépôt, clique sur **uploading an existing file**.
4. Décompresse `MonIPTV-TV-code.zip` sur ton PC, ouvre le dossier `MonIPTV-TV`,
   sélectionne **tout son contenu** (y compris le dossier `.github`) et fais-le glisser
   dans la page GitHub. Clique sur **Commit changes**.
5. Va dans l'onglet **Actions** : la fabrication démarre toute seule (5 à 10 min).
   Si GitHub demande d'activer les « workflows », accepte.
6. Quand c'est vert ✅, l'appli est disponible à cette adresse (remplace TON-PSEUDO) :
   `https://github.com/TON-PSEUDO/moniptv-tv/releases/latest/download/MonIPTV-TV.apk`

Si c'est rouge ❌ : clique dessus, puis sur l'étape en erreur, et envoie une capture à Claude.

## 2. Installer sur la Fire TV

1. Vérifie ta clé : Paramètres > Ma Fire TV > À propos. Si la version commence par « 1. »
   (Vega OS, ex. Fire TV Stick 4K **Select**), l'installation est impossible.
2. Active le mode développeur : Paramètres > Ma Fire TV > À propos > clique **7 fois**
   sur le nom de ta Fire TV.
3. Installe l'appli **Downloader** depuis l'Appstore d'Amazon.
4. Paramètres > Ma Fire TV > Options pour les développeurs > **Installer des applis
   inconnues** > active **Downloader**.
5. Ouvre Downloader, tape l'adresse de l'étape 1.6, puis **Installer**.
6. L'appli « Mon IPTV » apparaît dans « Vos applis » (tu peux la déplacer en tête).

## 3. Utilisation à la télécommande

- **Flèches** : se déplacer · **OK** : ouvrir / lancer · **Retour** : revenir
- **≡ (Menu)** sur une chaîne, un film ou une série : ajouter / retirer des favoris
- **Mes listes** : ajouter une 2e liste, changer de liste, retirer une liste
- Connexion : tu peux taper le lien complet `…/get.php?username=…&password=…` dans
  « Adresse » : l'utilisateur et le mot de passe sont remplis tout seuls.

**Dans le lecteur**
- TV en direct : **haut / bas** = chaîne précédente / suivante, **OK** = nom de la chaîne
- Films / séries : **OK** = pause, **gauche / droite** = -10 s / +30 s,
  reprise là où tu t'étais arrêté, épisode suivant automatique
- Volume : celui de la télécommande

**Image** (réglé automatiquement par l'appli)
- toujours la meilleure qualité disponible du flux (pas de démarrage en basse définition)
- décodage matériel de la Fire TV (4K / HDR si ta clé et ta TV le permettent)
- la fréquence de l'écran se cale sur celle de la vidéo (24 i/s pour les films, 25/50 pour
  la TV) : mouvements sans saccades. L'écran peut devenir noir 1 seconde au lancement.

**À régler une fois de ton côté**
- Fire TV : Paramètres > Affichage et sons > Affichage > Résolution vidéo : **Auto**
- Télé : mode d'image **Cinéma / Film / Filmmaker** (pas « Dynamique » ni « Vif »)
- Brancher la clé sur le port HDMI marqué 4K / HDR / ARC si ta TV en a un

## 4. Mettre à jour plus tard

Remplace les fichiers modifiés sur GitHub (Add file > Upload files) : une nouvelle version
est fabriquée automatiquement. Sur la TV, relance Downloader avec la même adresse.
