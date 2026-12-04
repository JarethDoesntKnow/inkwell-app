#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ ! -f "$project_dir/.env.production" ]; then
  echo "Copy .env.production.example to .env.production and set your hostname and email first." >&2
  exit 1
fi

exec docker compose --env-file "$project_dir/.env.production" -f "$project_dir/compose.production.yml" "$@"
