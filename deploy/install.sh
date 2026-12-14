#!/usr/bin/env bash
# Installation du registre de maintenance sur le VPS (à côté de Conquer, sans y toucher).
# Usage :  curl -fsSL https://raw.githubusercontent.com/Little-Pixel/maintenance-veigy/main/deploy/install.sh -o /tmp/mi.sh && sudo bash /tmp/mi.sh
set -euo pipefail
REPO="https://github.com/Little-Pixel/maintenance-veigy.git"
APP=/opt/maintenance
DATA=/var/lib/maintenance
PORT=8090
say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Lance ce script avec sudo."; exit 1; }

PUBLIC_IP="$(curl -fsS4 https://api.ipify.org || hostname -I | awk '{print $1}')"
HOST="${MAINT_HOST:-maintenance.${PUBLIC_IP//./-}.sslip.io}"

say "Paquets"
apt-get update -q
apt-get install -y -q git curl ca-certificates build-essential python3 caddy ufw >/dev/null
NODE_MAJOR="$(node -v 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 18 ]; then
  say "Node.js 20 (la version du système est trop ancienne)"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -q nodejs >/dev/null
fi
echo "Node $(node -v)"

say "Code de l'application"
id maint >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin maint
mkdir -p "$DATA" && chown maint:maint "$DATA" && chmod 750 "$DATA"
if [ -d "$APP/.git" ]; then git -C "$APP" fetch -q origin main && git -C "$APP" reset -q --hard origin/main
else git clone -q "$REPO" "$APP"; fi
cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error
chown -R root:root "$APP"

say "Service"
cat > /etc/systemd/system/maintenance.service <<UNIT
[Unit]
Description=Registre de maintenance
After=network.target
[Service]
User=maint
WorkingDirectory=$APP
Environment=TZ=Europe/Paris NODE_ENV=production DATA_DIR=$DATA PORT=$PORT
ExecStart=/usr/bin/node src/server.js
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT
# Mise à jour automatique (toutes les 5 min) et sauvegarde quotidienne
cat > /etc/systemd/system/maintenance-update.service <<UNIT
[Unit]
Description=Mise à jour du registre de maintenance
[Service]
Type=oneshot
ExecStart=/bin/bash $APP/deploy/update.sh
UNIT
cat > /etc/systemd/system/maintenance-update.timer <<UNIT
[Unit]
Description=Mise à jour du registre de maintenance (5 min)
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
UNIT
cat > /etc/systemd/system/maintenance-backup.service <<UNIT
[Unit]
Description=Sauvegarde du registre de maintenance
[Service]
Type=oneshot
ExecStart=/bin/bash $APP/deploy/backup.sh
UNIT
cat > /etc/systemd/system/maintenance-backup.timer <<UNIT
[Unit]
Description=Sauvegarde quotidienne du registre de maintenance
[Timer]
OnCalendar=*-*-* 02:47
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable -q --now maintenance maintenance-update.timer maintenance-backup.timer
systemctl restart maintenance

say "Adresse web : https://$HOST"
CF=/etc/caddy/Caddyfile
touch "$CF"
if ! grep -q "# maintenance-veigy" "$CF"; then
  cat >> "$CF" <<CADDY

# maintenance-veigy
$HOST {
  encode gzip
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options nosniff
    X-Frame-Options DENY
    Referrer-Policy same-origin
    X-Robots-Tag "noindex, nofollow"
  }
  reverse_proxy 127.0.0.1:$PORT
}
# fin maintenance-veigy
CADDY
fi
caddy validate --config "$CF" --adapter caddyfile >/dev/null
systemctl enable -q caddy && systemctl reload caddy || systemctl restart caddy
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null

for i in $(seq 1 20); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null || { echo "Le service ne répond pas : journalctl -u maintenance -n 50"; exit 1; }

if ! (cd "$APP" && sudo -u maint env DATA_DIR="$DATA" node src/cli.js has-admin); then
  say "Création de ton compte administrateur"
  read -r -p "Identifiant (ex. alexis.muffat) : " L </dev/tty
  read -r -p "Nom affiché (ex. Alexis Muffat) : " N </dev/tty
  read -r -p "Initiales (ex. AM) : " I </dev/tty
  cd "$APP" && sudo -u maint env DATA_DIR="$DATA" node src/cli.js create-admin "$L" "$N" "$I" </dev/tty
fi

say "Terminé !"
echo "Ouvre : https://$HOST"
echo "(Le certificat HTTPS peut mettre une minute à être délivré la première fois.)"
echo "Sauvegardes quotidiennes : /var/backups/maintenance"
