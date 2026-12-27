#!/bin/sh
# Starts a second homeserver, localhost:8009, that signs people in through OAuth. QR sign-in needs one.
# Usage: dev/oauth/setup.sh [username ...]   creates accounts with the password kite-dev-password
set -e
cd "$(dirname "$0")"
image=ghcr.io/element-hq/matrix-authentication-service:latest
[ -f secrets.yaml ] || docker run --rm "$image" config generate 2>/dev/null | awk '/^[a-z]/ { on = /^secrets:/ } on' > secrets.yaml
docker compose -f ../docker-compose.yml --profile oauth up -d
until curl -sf http://localhost:8090/health >/dev/null && curl -sf http://localhost:8009/health >/dev/null; do sleep 1; done
for user in "$@"; do
  docker compose -f ../docker-compose.yml --profile oauth exec -T mas mas-cli manage register-user --yes --password kite-dev-password "$user"
done
