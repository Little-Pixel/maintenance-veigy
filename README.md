# Registre de maintenance

Application web installable (PWA) pour le service maintenance : relevés de température, rondes et listes de contrôle (quotidiennes, hebdomadaires, mensuelles), semainier, anomalies, contre-validation et exports Excel.

- Fonctionne sur iPhone, iPad, Android et PC. Une fois installée sur l'écran d'accueil, elle s'ouvre comme une application.
- **Hors ligne** : les saisies (relevés, rondes, anomalies, photos) sont gardées sur l'appareil et envoyées automatiquement au retour du réseau.
- **Comptes individuels**. Chaque saisie est horodatée et signée (initiales). Rôles :
  - technicien : saisies et anomalies ;
  - manager : en plus, pilotage, contre-validation, exports, annulation motivée d'un relevé ;
  - administrateur : en plus, comptes et paramétrage.
- **Paramétrable dans l'app** : points de relevé, seuils, consignes, rondes et points de contrôle. Rien n'est figé dans le code, et ce dépôt ne contient aucune donnée.
- **Traçabilité** :
  - un relevé n'est jamais effacé : une annulation est motivée et reste visible, barrée ;
  - un point de contrôle déjà utilisé est désactivé, pas supprimé ;
  - un journal d'audit est tenu.

## Installation sur le VPS

```bash
curl -fsSL https://raw.githubusercontent.com/Little-Pixel/maintenance-veigy/main/deploy/install.sh -o /tmp/mi.sh && sudo bash /tmp/mi.sh
```

Le script :
- installe Node.js si besoin ;
- crée le service `maintenance` (port local 8090) ;
- ajoute à Caddy l'adresse `https://maintenance.<ip-avec-tirets>.sslip.io`, sans toucher aux autres sites ;
- active la mise à jour automatique (toutes les 5 min) et la sauvegarde quotidienne ;
- crée ton compte administrateur. Le mot de passe se tape au clavier et n'est jamais affiché.

Pour utiliser un autre nom de domaine : `sudo MAINT_HOST=maintenance.mondomaine.fr bash /tmp/mi.sh`. Le nom doit pointer vers l'IP du VPS.

État de la dernière mise à jour : `https://<adresse>/update.json`.

## Sauvegardes

- Chaque nuit (02:47), une sauvegarde de la base et des photos est écrite dans `/var/backups/maintenance/`. Les 30 derniers jours sont conservés.
- Sauvegarde immédiate avec lien de téléchargement valable 30 minutes : `sudo bash /opt/maintenance/deploy/backup.sh --lien`.
- Restauration :
  ```bash
  sudo systemctl stop maintenance
  sudo tar -xzf /var/backups/maintenance/maintenance-AAAAMMJJ-HHMM.tar.gz -C /var/lib/maintenance
  sudo rm -f /var/lib/maintenance/maintenance.db-wal /var/lib/maintenance/maintenance.db-shm
  sudo chown -R maint:maint /var/lib/maintenance
  sudo systemctl start maintenance
  ```

Les sauvegardes restent sur le VPS. Pour une copie hors serveur, télécharge régulièrement une archive avec `--lien`.

## Mot de passe administrateur perdu

```bash
cd /opt/maintenance && sudo -u maint env DATA_DIR=/var/lib/maintenance node src/cli.js create-admin <identifiant> "<Nom>" <INITIALES>
```

## Développement

```bash
npm install
TZ=Europe/Paris DATA_DIR=./data COOKIE_SECURE=0 node src/server.js   # http://127.0.0.1:8090
```

- Pile technique : Node.js (Fastify), SQLite (better-sqlite3), client en JavaScript sans compilation.
- Code serveur : `src/`. Client : `public/`. Tests navigateur : `test/e2e.mjs`.
