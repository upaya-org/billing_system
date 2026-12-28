#!/usr/bin/env sh
# Packs themes/upaya into upaya-theme.jar for Keycloak's providers folder (docs/keycloak.md, "Login page theme").
# A theme jar is a zip: META-INF/keycloak-themes.json plus theme/<name>/<type>/...
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/META-INF" "$work/theme"
printf '{ "themes": [ { "name": "upaya", "types": [ "login" ] } ] }\n' > "$work/META-INF/keycloak-themes.json"
cp -R themes/upaya "$work/theme/"
rm -f upaya-theme.jar
(cd "$work" && zip -qr - META-INF theme) > upaya-theme.jar
echo "built $(pwd)/upaya-theme.jar"
