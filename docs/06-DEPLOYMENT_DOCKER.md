# 06 — Running everything in one Docker container

One image holds the whole system: **MariaDB** (MySQL-compatible, the same engine family as XAMPP), the **API** (Node) and the **website** (the built React app, served by the API — docs/05 option B). One `docker compose up` starts all three; nothing else needs installing.

## 1. Options considered

| | A. One container (chosen) | B. Three containers (db, api, web) |
|---|---|---|
| Start | `docker compose up` — one container | `docker compose up` — three containers |
| Moving parts | 1 image, 1 volume, 1 port | 3 images, a network, 2–3 ports, CORS |
| Mirrors | cPanel option B (one domain, same code path) | a larger cloud setup |
| Scaling | not separately | each part separately |

A is lower risk for a campus demo and a single server: the API already serves the website on one origin, so there is no CORS or cookie-domain setup. B can be added later from the same Dockerfile stages.

## 2. Files (each repository carries its own)

Both repositories sit side by side: `Campus_Management_System/{Campus_Management_Backend, Campus_Management_Frontend}`.

| Repository | File | Purpose |
|---|---|---|
| Backend | `docker-compose.yml` | One service `campus`, volume `campus-data`, port 8080; passes `../Campus_Management_Frontend` as the named build context `frontend` |
| Backend | `docker/Dockerfile` | Stage 1 builds the website from `frontend` (`VITE_API_BASE_URL=/api/v1`), stage 2 installs API packages, stage 3 = Node 22 + MariaDB runtime |
| Backend | `docker/entrypoint.sh` | First start: database files, database + app user, data key, admin password; every start: migrate, then MariaDB + API together, stopped cleanly |
| Backend | `docker/docker.env.example` | Settings to copy into `docker/docker.env` (git-ignored) |
| Both | `.dockerignore` | Keeps `node_modules`, builds, storage and **every `.env` file** out of images |
| Frontend | `Dockerfile`, `nginx.conf` | The website alone (Nginx), for a split setup (option B); not needed for the one container |

## 3. Use

```bash
cd Campus_Management_System/Campus_Management_Backend
cp docker/docker.env.example docker/docker.env   # optional; edit passwords
docker compose up -d --build
docker compose logs -f campus                    # waits for "[campus] Ready"; next line = admin sign-in
```

Open **http://localhost:8080** (website), `/admin/login`, `/student/login`, `/teacher/login`. API health: `http://localhost:8080/api/v1/health`. First start ≈ 5–10 minutes (build + demo data); later starts ≈ 1 minute.

After pulling new code on another computer: pull **both** repositories, then `docker compose up -d --build` in the backend folder — migrations run on start, new demo data is added and the data you entered is kept.

## 4. Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `DB_PASSWORD` | `northbridge-docker` | App user `cms` password (set before the first start) |
| `MYSQL_ROOT_PASSWORD` | random, printed once | MariaDB root password |
| `ADMIN_PASSWORD` | unset → generated once, kept in `/data/secrets/admin-password`, printed in the log | First Super Admin (12+ characters, changed at first sign-in); demo users share it |
| `DATA_ENCRYPTION_KEY` | generated once, kept in `/data/secrets` | Encrypts CNICs. **Back it up** — losing it makes CNICs unreadable |
| `SEED_DEMO` | `true` | Loads the demo university: staff for every role, applicants, students, graduates, Finance and records on every page. New demo data that comes with a later version is added at the next start. `false` = empty production university. **Set `false` before real use** |
| `SESSION_COOKIE_SECURE` | `false` | Set `true` when served over HTTPS (behind a TLS proxy) |
| `FRONTEND_ORIGIN` | `http://localhost:8080` | The address users open (CORS) |
| `TRUST_PROXY` | `loopback` | `1` behind one reverse proxy (Nginx/Traefik) |

Everything persistent lives in the `/data` volume: `mysql/` (database files), `storage/` (uploads, photos, site media), `secrets/` (generated keys).

## 5. Operations

- **Update:** `docker compose up --build -d` — migrations run on start and new demo data is added (`SEED_DEMO=true`); data stays in the volume.
- **Backup:** `docker compose exec campus sh -c 'mariadb-dump -ucms -p"$DB_PASSWORD" northbridge_cms' > backup.sql` and copy the volume's `storage/` and `secrets/`.
- **Database tools:** the database listens on `127.0.0.1:3307` of the host (Compose publishes it to this computer only) — connect with HeidiSQL/Workbench as `cms`.
- **Reset the demo:** `docker compose down -v` deletes the volume (all data) — then `up` again.
- **Forgot the admin password:** `docker compose exec campus cat /data/secrets/admin-password`.
- Every start runs `seed`. A seed file runs once and is then written to the table `schema_seeds`, so an update adds only what is new. A new part fills a list only while that list is empty: nothing you entered is changed or deleted. If a demo seed fails, the reason is in the log, the system still starts, and the seed is tried again at the next start.
- Seeds must still use valid values (e.g. no `08:60` times): a fresh database exposes what an old one hid.
- The API sets `sql_mode = NO_ZERO_IN_DATE,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION` on every connection (`src/db/connection.js`), the XAMPP mode the system is tested with, so Docker and cPanel behave the same. Open item before go-live: make date inputs strict-safe and drop this.
