#!/usr/bin/env bash
#
# Installs a TURN relay (coturn) on a fresh Debian/Ubuntu VPS.
#
#   ssh root@YOUR_VPS_IP
#   curl -fsSL ... (or scp this file over) bash setup-coturn.sh
#
#   bash setup-coturn.sh --password 'choose-a-long-password'
#
# What it does:
#   * installs coturn and locks it down (no CLI, no multicast, credential auth),
#   * restricts relay ports to a small range so the firewall is simple,
#   * opens those ports in ufw when ufw is active,
#   * prints the exact ice.json entry the app needs.
#
# After it finishes you must also open these in your cloud provider's firewall
# / security group:
#   3478/udp, 3478/tcp, and the relay range printed at the end (49160-49200/udp).
#
# Then publish the printed JSON to Supabase so every app picks it up:
#   npm run publish:ice -- --file ./ice.json
# (or paste it into app-updates/ice.json in the Storage dashboard).

set -euo pipefail

USER_NAME="livon"
PASSWORD=""
REALM="livon"
MIN_PORT=49160
MAX_PORT=49200

while [[ $# -gt 0 ]]; do
  case "$1" in
    --password)
      PASSWORD="${2:-}"
      shift 2
      ;;
    --user)
      USER_NAME="${2:-}"
      shift 2
      ;;
    --realm)
      REALM="${2:-}"
      shift 2
      ;;
    -h | --help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run this as root (or with sudo)." >&2
  exit 1
fi

if [[ -z "$PASSWORD" ]]; then
  # Long, URL-safe so it survives query strings and JSON unchanged.
  PASSWORD="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 40)"
fi

PUBLIC_IP="$(curl -fsS --max-time 10 https://api.ipify.org || true)"
if [[ -z "$PUBLIC_IP" ]]; then
  PUBLIC_IP="$(hostname -I | awk '{print $1}')"
fi
echo "Public IP: ${PUBLIC_IP}"

echo "Installing coturn…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq coturn ufw curl >/dev/null

# Debian/Ubuntu ship coturn disabled by default.
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn

cat > /etc/turnserver.conf <<CONF
# Managed by tools/setup-coturn.sh
listening-port=3478
fingerprint
lt-cred-mech
user=${USER_NAME}:${PASSWORD}
realm=${REALM}
server-name=${REALM}

# The VPS has its public address on the interface; pin it so candidates are
# never advertised with a private 10.x/172.x address.
external-ip=${PUBLIC_IP}

# Relay allocations. 40 ports is plenty for this user count and keeps the
# firewall rules short; raise if you ever see "no relay ports available".
min-port=${MIN_PORT}
max-port=${MAX_PORT}

# Refuse to relay to the server itself or to multicast addresses.
no-multicast-peers
no-loopback-peers
no-cli

# Cap abuse: this relay is reachable by anyone holding the app's credentials.
total-quota=100
stale-nonce=600
CONF

chmod 600 /etc/turnserver.conf

if ufw status 2>/dev/null | grep -q "Status: active"; then
  echo "Opening firewall ports…"
  ufw allow 3478/udp >/dev/null
  ufw allow 3478/tcp >/dev/null
  ufw allow "${MIN_PORT}:${MAX_PORT}"/udp >/dev/null
fi

systemctl enable coturn >/dev/null 2>&1 || true
systemctl restart coturn

sleep 1
if ! systemctl is-active --quiet coturn; then
  echo "coturn failed to start:" >&2
  journalctl -u coturn -n 30 --no-pager >&2
  exit 1
fi

echo
echo "coturn is running."
ss -lunp 2>/dev/null | grep -E ":3478|:${MIN_PORT}" || true
echo
echo "Open these in your cloud firewall / security group as well:"
echo "  UDP 3478, TCP 3478, UDP ${MIN_PORT}-${MAX_PORT}"
echo
echo "ice.json for livOn:"
cat <<JSON
{
  "iceServers": [
    {
      "urls": [
        "turn:${PUBLIC_IP}:3478?transport=udp",
        "turn:${PUBLIC_IP}:3478?transport=tcp"
      ],
      "username": "${USER_NAME}",
      "credential": "${PASSWORD}"
    }
  ]
}
JSON
