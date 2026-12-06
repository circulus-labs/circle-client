#!/usr/bin/env bash
# Publishes circulus.top's pages: the introduction (site/) at the root and the web app
# (desktop `pnpm web:build`) under /client/. The relay (/v2), the account server (/api) and the
# rest of the edge stay as they are.
#
# The edge is a docker compose project in /opt/circle on the server (Caddy in front of the relay
# and circle-server). The first run mounts ./web into Caddy and puts the page routes into the
# Caddyfile; later runs only replace the files. Caddyfile and compose.yaml are backed up first
# (*.bak-<time>). New routes are reloaded without dropping connections; only a new mount
# recreates the caddy container (a few seconds; agents and devices reconnect by themselves).
#
# Usage: scripts/deploy-circulus.sh            (ssh host from CIRCULUS_HOST, default circle-sg-aliyun)
# Undo:  on the server, cd /opt/circle, copy the .bak-<time> files back, docker compose up -d caddy
set -euo pipefail
HOST=${CIRCULUS_HOST:-circle-sg-aliyun}
REPO="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

(cd "$REPO" && PATH=/usr/bin:$PATH pnpm --dir core build >/dev/null && PATH=/usr/bin:$PATH pnpm --dir desktop web:build >/dev/null)
cp -R "$REPO/site/." "$STAGE/"
mkdir "$STAGE/client"
cp -R "$REPO/desktop/dist-web/." "$STAGE/client/"
test -f "$STAGE/index.html" && test -f "$STAGE/client/index.html"

# The server has no rsync: unpack next to the live copy, then replace the contents of web/. The
# directory itself stays (Caddy's bind mount holds on to it; a new one would not be seen).
COPYFILE_DISABLE=1 tar -C "$STAGE" -cf - . | ssh "$HOST" 'set -e; rm -rf /opt/circle/web.new; mkdir -p /opt/circle/web.new /opt/circle/web; tar -C /opt/circle/web.new -xf - 2>/dev/null; chmod -R a+rX /opt/circle/web.new; find /opt/circle/web -mindepth 1 -delete; cp -a /opt/circle/web.new/. /opt/circle/web/; rm -rf /opt/circle/web.new'

ssh "$HOST" 'bash -s' <<'REMOTE'
set -euo pipefail
cd /opt/circle
ts=$(date +%Y%m%d-%H%M%S)
cp Caddyfile "Caddyfile.bak-$ts"
cp compose.yaml "compose.yaml.bak-$ts"

changed=$(python3 - <<'PY'
import re, pathlib
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "font-src 'self' data:; media-src 'self' blob:; "
       "connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*; "
       "worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; "
       "frame-ancestors 'none'")
PAGES = f'''\t# circulus.top pages (circle-client scripts/deploy-circulus.sh): the web app under /client/,
\t# the introduction (circle-client site/) everywhere else.
\tredir /client /client/ 308
\thandle /client/* {{
\t\timport circle_page_headers
\t\t@app not path /client/assets/*
\t\theader @app Cache-Control "no-cache"
\t\theader /client/assets/* Cache-Control "public, max-age=31536000, immutable"
\t\troot * /srv/web
\t\ttry_files {{path}} /client/index.html
\t\tfile_server
\t}}
\thandle {{
\t\timport circle_page_headers
\t\theader Cache-Control "no-cache"
\t\troot * /srv/web
\t\ttry_files {{path}} {{path}}/index.html /index.html
\t\tfile_server
\t}}
\t# end circulus.top pages
'''
HEADERS = f'''(circle_page_headers) {{
\theader {{
\t\tContent-Security-Policy "{CSP}"
\t\tX-Content-Type-Options nosniff
\t\tReferrer-Policy no-referrer
\t}}
}}

'''
c = pathlib.Path('Caddyfile'); s = c.read_text(); before = s
# Whatever serves the root now: the pages from an earlier run, the first web-app block, or the
# original JSON reply.
for pattern in (r'\t# circulus\.top pages.*?\t# end circulus\.top pages\n',
                r'\t# The web client.*?\n\t\tfile_server\n\t\}\n',
                r'\thandle \{\n\t\theader Content-Type application/json\n.*?\n\t\}\n'):
    m = re.search(pattern, s, re.S)
    if m:
        s = s[:m.start()] + PAGES + s[m.end():]
        break
else:
    raise SystemExit('no root handler found in Caddyfile')
s = re.sub(r'\(circle_page_headers\) \{\n.*?\n\}\n\n', '', s, flags=re.S)
s = HEADERS + s
c.write_text(s)
y = pathlib.Path('compose.yaml'); t = y.read_text(); tb = t
if './web:/srv/web' not in t:
    anchor = '      - ./Caddyfile:/etc/caddy/Caddyfile:ro\n'
    assert anchor in t, 'caddy volume line not found'
    t = t.replace(anchor, anchor + '      - ./web:/srv/web:ro\n', 1)
    y.write_text(t)
print('compose' if t != tb else 'caddyfile' if s != before else 'no')
PY
)
echo "backups: Caddyfile.bak-$ts compose.yaml.bak-$ts; config changed: $changed"
docker run --rm -v /opt/circle/Caddyfile:/etc/caddy/Caddyfile:ro caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -1
# A new mount needs a new container; new routes only a reload (no dropped connections).
if [ "$changed" = compose ]; then docker compose up -d caddy; fi
if [ "$changed" = caddyfile ]; then docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; fi
REMOTE

sleep 3
curl -fsS https://circulus.top/ | grep -q 'class="hero"' && echo "site: ok"
curl -fsS https://circulus.top/client/ | grep -q '<div id="root">' && echo "client: ok"
test "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' https://circulus.top/client)" = "308 https://circulus.top/client/" && echo "redirect: ok"
curl -fsS https://circulus.top/v2/info >/dev/null && echo "relay: ok"
curl -fsS -o /dev/null https://circulus.top/api/docs && echo "api: ok"
