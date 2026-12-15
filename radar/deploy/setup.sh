#!/usr/bin/env bash
# Установка радара на чистый сервер Ubuntu 22.04 / 24.04 (или Debian 12).
# Сначала скопируйте папку радара в /opt/radar (вместе с data/), потом от root:
#   bash /opt/radar/deploy/setup.sh radar.example.com
# Скрипт ставит Node.js 24 и Caddy, создаёт пользователя radar, службу radar и открывает порты 80/443.
set -euo pipefail
DOMAIN="${1:?Укажите домен: bash setup.sh radar.example.com}"
APP=/opt/radar
[ -f "$APP/server/index.js" ] || { echo "Нет $APP/server/index.js — сначала скопируйте папку радара в $APP"; exit 1; }

echo "== Проверка доступа к Binance Futures с этого сервера"
if ! curl -fsS --max-time 10 https://fapi.binance.com/fapi/v1/ping >/dev/null; then
  echo "Binance Futures недоступен с этого сервера (часто так у серверов в США). Возьмите сервер в другой стране."
  exit 1
fi

echo "== Node.js"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 23 ]; then
  apt-get update
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "== Caddy (HTTPS)"
if ! command -v caddy >/dev/null; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

echo "== Пользователь и файлы"
id radar >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin radar
cd "$APP"
[ -d node_modules/lightweight-charts ] || npm install --omit=dev --no-fund --no-audit
mkdir -p data
chown -R radar:radar "$APP"
chmod 700 "$APP/data"

echo "== Служба radar"
cp "$APP/deploy/radar.service" /etc/systemd/system/radar.service
systemctl daemon-reload
systemctl enable radar
systemctl restart radar

echo "== Caddy для $DOMAIN"
sed "s/radar.example.com/$DOMAIN/" "$APP/deploy/Caddyfile" > /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

if command -v ufw >/dev/null; then
  echo "== Брандмауэр: открыты только SSH, 80 и 443"
  ufw allow OpenSSH
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw --force enable
fi

echo
echo "Готово. Через минуту откройте https://$DOMAIN"
echo "Журнал радара: journalctl -u radar -f"
