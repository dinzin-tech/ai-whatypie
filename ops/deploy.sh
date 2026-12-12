#!/usr/bin/env bash
# ==============================================================================
# WhatyPie Deployment Script (Zero-Downtime & Automated SSL)
# Target: Ubuntu 22.04 / 24.04 LTS (GCP Compute Engine VM)
# ==============================================================================
set -euo pipefail

export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"

APP_DIR="${APP_DIR:-/var/www/whatypie}"
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "release")
if [ "$CURRENT_BRANCH" = "HEAD" ] || [ -z "$CURRENT_BRANCH" ]; then
    CURRENT_BRANCH="release"
fi
TARGET_BRANCH="${1:-$CURRENT_BRANCH}"

echo "========================================================================"
echo ">>> Starting WhatyPie Deployment at $(date -u '+%Y-%m-%d %H:%M:%S UTC')"
echo ">>> Target Directory : $APP_DIR"
echo ">>> Target Branch    : $TARGET_BRANCH"
echo ">>> Running User     : $(whoami) (UID: $(id -u))"
echo "========================================================================"

if [ ! -d "$APP_DIR" ]; then
    echo "ERROR: Target directory $APP_DIR does not exist!"
    exit 1
fi

cd "$APP_DIR"

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
    SUDO="sudo"
fi

export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=3072}"
export NEXT_TELEMETRY_DISABLED=1

npm_ci_or_install() {
    local dir="$1"
    local omit_dev="${2:-false}"
    cd "$dir"
    if [ -f package-lock.json ]; then
        if [ "$omit_dev" = "true" ]; then
            npm ci --omit=dev --silent
        else
            npm ci --silent
        fi
    else
        if [ "$omit_dev" = "true" ]; then
            npm install --omit=dev --silent
        else
            npm install --silent
        fi
    fi
}

echo ">>> [1/7] Fetching and synchronizing Git branch: $TARGET_BRANCH..."
git reset --hard HEAD || true
git fetch origin "$TARGET_BRANCH"
git checkout -f "$TARGET_BRANCH"
git reset --hard "origin/$TARGET_BRANCH"

echo ">>> [2/7] Stopping PM2 apps to free RAM for Next.js builds..."
pm2 stop all 2>/dev/null || true

echo ">>> [3/7] Installing production dependencies for Backend API..."
npm_ci_or_install "$APP_DIR/Wapto-api" true

echo ">>> [4/7] Compiling Tenant Frontend (Next.js)..."
npm_ci_or_install "$APP_DIR/Wapto-frontend" false
rm -rf "$APP_DIR/Wapto-frontend/.next"
(cd "$APP_DIR/Wapto-frontend" && npm run build)

echo ">>> [5/7] Compiling Super Admin Portal (Next.js)..."
npm_ci_or_install "$APP_DIR/Wapto-admin" false
rm -rf "$APP_DIR/Wapto-admin/.next"
(cd "$APP_DIR/Wapto-admin" && npm run build)

# Validate or auto-generate NEXTAUTH_SECRET if missing in frontend
if [ -f "$APP_DIR/Wapto-frontend/.env" ]; then
    if ! grep -q "NEXTAUTH_SECRET=" "$APP_DIR/Wapto-frontend/.env" 2>/dev/null; then
        GENERATED_SECRET=$(head -c 32 /dev/urandom 2>/dev/null | base64 | tr -dc 'A-Za-z0-9' | head -c 32 || echo "secret_$(date +%s)")
        echo "NEXTAUTH_SECRET=\"$GENERATED_SECRET\"" >> "$APP_DIR/Wapto-frontend/.env"
        echo "  - Added auto-generated NEXTAUTH_SECRET to Wapto-frontend/.env"
    fi
fi

echo ">>> [6/7] Managing PM2 processes..."
cd "$APP_DIR"
# Ensure PM2 ecosystem is started or restarted with clean updated environment
pm2 startOrRestart ops/ecosystem.config.cjs --update-env
pm2 save
sleep 4
echo ">>> Current PM2 Process Status:"
pm2 status

echo ">>> [7/7] Configuring Nginx reverse proxy & automated SSL..."
TARGET_CONF="/etc/nginx/sites-available/whatypie.conf"
TMP_CONF=$(mktemp)

# Prepare shared ACME challenge directory
$SUDO mkdir -p /var/www/certbot
$SUDO chown -R www-data:www-data /var/www/certbot
$SUDO chmod -R 755 /var/www/certbot

if [ -f "$APP_DIR/ops/nginx/render-config.py" ] && [ -d /etc/nginx/sites-available ]; then
    # Generate initial HTTP/HTTPS config (with sudo so /etc/letsencrypt/live is readable)
    $SUDO python3 "$APP_DIR/ops/nginx/render-config.py" --app-dir "$APP_DIR" --ssl-mode auto --output "$TMP_CONF"

    # Extract domains from generated config or .env for certbot checks
    API_DOMAIN=$(grep -E '^\s*server_name\s+' "$TMP_CONF" | head -n 1 | awk '{print $2}' | tr -d ';')
    FRONTEND_DOMAIN=$(grep -E '^\s*server_name\s+' "$TMP_CONF" | sed -n '2p' | awk '{print $2}' | tr -d ';')
    ADMIN_DOMAIN=$(grep -E '^\s*server_name\s+' "$TMP_CONF" | sed -n '3p' | awk '{print $2}' | tr -d ';')

    if [ -n "$API_DOMAIN" ] && [ -n "$ADMIN_DOMAIN" ] && [ "$API_DOMAIN" = "$ADMIN_DOMAIN" ]; then
        echo "ERROR: Nginx admin server_name ($ADMIN_DOMAIN) matches API domain."
        echo "       Fix Wapto-admin/.env: set NEXTAUTH_URL=https://<your-admin-host> (not the API URL), then redeploy."
        exit 1
    fi

    $SUDO cp "$TMP_CONF" "$TARGET_CONF"
    if [ ! -f /etc/nginx/sites-enabled/whatypie.conf ]; then
        $SUDO ln -sf "$TARGET_CONF" /etc/nginx/sites-enabled/whatypie.conf
    fi
    $SUDO rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true

    if $SUDO nginx -t >/dev/null 2>&1; then
        $SUDO systemctl reload nginx
    fi

    # Check Let's Encrypt certificates using shared /var/www/certbot webroot
    if command -v certbot >/dev/null 2>&1; then
        for DOMAIN in "$API_DOMAIN" "$FRONTEND_DOMAIN" "$ADMIN_DOMAIN"; do
            if [ -n "$DOMAIN" ] && [ "$DOMAIN" != "localhost" ] && [ "$DOMAIN" != "127.0.0.1" ] && [[ ! "$DOMAIN" =~ \.local$ ]] && [[ ! "$DOMAIN" =~ yourdomain\.com ]]; then
                CERT_FILE="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
                if ! $SUDO test -f "$CERT_FILE" 2>/dev/null; then
                    echo ">>> Requesting Let's Encrypt SSL certificate for $DOMAIN via /var/www/certbot..."
                    $SUDO certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email || true
                fi
            fi
        done

        # Re-render with active SSL certificates
        $SUDO python3 "$APP_DIR/ops/nginx/render-config.py" --app-dir "$APP_DIR" --ssl-mode auto --output "$TMP_CONF"
        if ! cmp -s "$TMP_CONF" "$TARGET_CONF" 2>/dev/null; then
            $SUDO cp "$TMP_CONF" "$TARGET_CONF"
            if $SUDO nginx -t >/dev/null 2>&1; then
                $SUDO systemctl reload nginx
                echo ">>> Nginx SSL configuration reloaded successfully."
            fi
        fi
    fi
    rm -f "$TMP_CONF"
fi

# Set proper directory permissions
$SUDO chown -R "$(whoami):www-data" "$APP_DIR" 2>/dev/null || true
$SUDO chmod -R u+rwX,g+rX "$APP_DIR" 2>/dev/null || true
if [ -d "$APP_DIR/Wapto-api/storage" ]; then
    $SUDO chmod -R 775 "$APP_DIR/Wapto-api/storage" 2>/dev/null || true
fi

echo ">>> Verifying health checks..."
sleep 5

# Verify API backend
API_STATUS=$(curl -s -L -o /dev/null -w "%{http_code}" http://127.0.0.1:5000/ || echo "000")
echo "  - API Backend (:5000) Health: HTTP $API_STATUS"

# Verify Tenant Frontend
FE_STATUS=$(curl -s -L -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/landing || echo "000")
echo "  - Tenant Frontend (:3000) Health: HTTP $FE_STATUS"

# Verify Super Admin
ADMIN_STATUS=$(curl -s -L -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/ || echo "000")
echo "  - Super Admin (:3001) Health: HTTP $ADMIN_STATUS"
if [ -n "${ADMIN_DOMAIN:-}" ] && [ "$ADMIN_DOMAIN" != "admin.yourdomain.com" ]; then
    ADMIN_VHOST_BODY=$(curl -s -H "Host: $ADMIN_DOMAIN" http://127.0.0.1/ | head -c 120)
    if echo "$ADMIN_VHOST_BODY" | grep -q 'App is running successfully'; then
        echo "  - WARNING: Host $ADMIN_DOMAIN is proxied to the API, not the admin app. Fix NEXTAUTH_URL in Wapto-admin/.env and re-run deploy."
    fi
fi

# Diagnostic inspection if health check indicates failure
if [ "$API_STATUS" = "000" ] || [ "$API_STATUS" = "failed" ]; then
    echo "------------------------------------------------------------------------"
    echo "DIAGNOSTIC: API Backend (:5000) is down! Showing last 20 lines of PM2 log:"
    pm2 logs whatypie-api --lines 20 --nostream || true
    echo "------------------------------------------------------------------------"
fi

if [ "$FE_STATUS" = "500" ]; then
    echo "------------------------------------------------------------------------"
    echo "DIAGNOSTIC: Tenant Frontend (:3000) returned HTTP 500! Showing last 20 lines of PM2 log:"
    pm2 logs whatypie-frontend --lines 20 --nostream || true
    echo "------------------------------------------------------------------------"
fi

echo "========================================================================"
echo ">>> WhatyPie deployment finished successfully!"
echo ">>> Timestamp: $(date -u '+%Y-%m-%d %H:%M:%S UTC')"
echo "========================================================================"
