#!/bin/sh
# Starts MariaDB, prepares the database, then runs the API (which also serves the website). docs/06.
set -eu

DATA=/data
DB_DIR="$DATA/mysql"
SECRETS="$DATA/secrets"
mkdir -p "$DB_DIR" "$SECRETS" "$DATA/storage/private" "$DATA/storage/public"
chown -R mysql:mysql "$DB_DIR"
chmod 700 "$SECRETS"

log() { echo "[campus] $*"; }
random() { node -e "process.stdout.write(require('crypto').randomBytes($1).toString('hex'))"; }

# ---- Keys that must survive restarts -----------------------------------------
if [ -z "${DATA_ENCRYPTION_KEY:-}" ]; then
  [ -s "$SECRETS/data-key" ] || { random 32 > "$SECRETS/data-key"; log "Generated DATA_ENCRYPTION_KEY in $SECRETS/data-key — back it up."; }
  DATA_ENCRYPTION_KEY=$(cat "$SECRETS/data-key"); export DATA_ENCRYPTION_KEY
fi

# First Super Admin (and the demo users' password): generated once if not given, printed in the log.
if [ -z "${ADMIN_PASSWORD:-}" ]; then
  [ -s "$SECRETS/admin-password" ] || { printf 'Nb%sA1' "$(random 8)" > "$SECRETS/admin-password"; chmod 600 "$SECRETS/admin-password"; }
  ADMIN_PASSWORD=$(cat "$SECRETS/admin-password"); export ADMIN_PASSWORD
  ADMIN_GENERATED=true
fi

# ---- MariaDB -----------------------------------------------------------------
FIRST_START=false
if [ ! -d "$DB_DIR/mysql" ]; then
  FIRST_START=true
  log "First start: creating database files"
  mariadb-install-db --user=mysql --datadir="$DB_DIR" --auth-root-authentication-method=normal --skip-test-db >/dev/null
fi

mariadbd --user=mysql --datadir="$DB_DIR" --bind-address=0.0.0.0 --port=3306 \
  --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --skip-name-resolve &
DB_PID=$!
APP_PID=""
# On any failure, stop MariaDB cleanly so its files stay consistent.
on_exit() {
  status=$?
  [ -n "$APP_PID" ] && kill -TERM "$APP_PID" 2>/dev/null && wait "$APP_PID" 2>/dev/null
  kill -TERM "$DB_PID" 2>/dev/null && wait "$DB_PID" 2>/dev/null
  exit "$status"
}
trap on_exit EXIT

i=0
until mariadb-admin --protocol=socket ping >/dev/null 2>&1 || mariadb-admin -uroot -p"$(cat "$SECRETS/root-password" 2>/dev/null)" ping >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { log "MariaDB did not start"; exit 1; }
  sleep 1
done
log "MariaDB is up"

if [ "$FIRST_START" = true ]; then
  ROOT_PASSWORD="${MYSQL_ROOT_PASSWORD:-$(random 16)}"
  printf '%s' "$ROOT_PASSWORD" > "$SECRETS/root-password"; chmod 600 "$SECRETS/root-password"
  mariadb --protocol=socket -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'%' IDENTIFIED BY '$DB_PASSWORD';
CREATE USER IF NOT EXISTS '$DB_USER'@'localhost' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'%';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'localhost';
ALTER USER 'root'@'localhost' IDENTIFIED BY '$ROOT_PASSWORD';
FLUSH PRIVILEGES;
SQL
  log "Database '$DB_NAME' and user '$DB_USER' created (root password in $SECRETS/root-password)"
fi

# ---- Schema, access control, site content, demo data -------------------------
cd /app
node src/db/cli.js migrate
# Every start adds the seeds this database does not have yet (docs/06 §5). Demo data must never stop the system.
SEED_ARGS=""; [ "${SEED_DEMO:-true}" = true ] && SEED_ARGS="--demo"
if node src/db/cli.js seed $SEED_ARGS; then
  [ -f "$DATA/.seeded" ] || date > "$DATA/.seeded"
elif [ ! -f "$DATA/.seeded" ] && [ "${SEED_DEMO:-true}" != true ]; then
  log "The reference data could not be loaded"; exit 1
else
  log "Some demo data was not added (see above). The system works without it; it is tried again at the next start."
fi

# ---- Run the API; stop both cleanly on docker stop ---------------------------
node src/server.js &
APP_PID=$!
shutdown() { log "Stopping"; exit 0; }   # on_exit stops the API, then MariaDB
trap shutdown TERM INT
log "Ready: website + API on port ${APP_PORT} (http://localhost:8080 with docker compose)"
if [ "${ADMIN_GENERATED:-false}" = true ]; then
  log "Sign in at /admin/login as ${ADMIN_USERNAME:-superadmin} with password: $ADMIN_PASSWORD  (saved in $SECRETS/admin-password; you will be asked to change it)"
  [ "${SEED_DEMO:-true}" = true ] && log "Demo staff and students use the same password (e.g. registrar, finance.manager, NBU-FA24-000101)."
fi
# If either process dies, stop the container so Docker can restart it.
while kill -0 "$APP_PID" 2>/dev/null && kill -0 "$DB_PID" 2>/dev/null; do sleep 2; done
log "A process exited — stopping the container"
exit 1
