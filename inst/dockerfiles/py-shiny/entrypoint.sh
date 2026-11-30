#!/bin/bash
set -e

PORT=${PORT:-3838}
HOST=${HOST:-0.0.0.0}

# Install dependencies from manifest if present
if [ -f /app/dependencies.json ]; then
  echo "Installing Python package dependencies..."
  python3 -c "
import json
with open('/app/dependencies.json') as f:
    deps = json.load(f)
pkgs = deps.get('requirements') or deps.get('packages')
if pkgs:
    import subprocess
    urls = deps.get('index_urls') or ['https://pypi.org/simple']
    index_args = ['-i', urls[0]]
    for url in urls[1:]:
        index_args += ['--extra-index-url', url]
    subprocess.run(['pip', 'install', '--only-binary', ':all:'] + index_args + pkgs, check=True)
"
fi

echo "Starting Shiny app on $HOST:$PORT..."
exec python3 -m shiny run --port "$PORT" --host "$HOST" --app-dir /app --no-dev-mode app:app
