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

## 2. Files (repository root `Campus_Management_System/`)

| File | Purpose |
|---|---|
| `Dockerfile` | Stage 1 builds the website (`VITE_API_BASE_URL=/api/v1`), stage 2 installs API packages, stage 3 = Node 22 + MariaDB runtime |
| `docker/entrypoint.sh` | First start: creates the database files, database and app user, a data key; every start: migrates, then runs MariaDB + API together and stops both cleanly |
| `docker-compose.yml` | One service `campus`, volume `campus-data`, port 8080 → website + API |
| `docker/docker.env.example` | Settings to copy into `docker/docker.env` (optional) |
| `.dockerignore` | Keeps `node_modules`, builds, storage and **every `.env` file** out of the image |

## 3. Use

```bash
cd Campus_Management_System
cp docker/docker.env.example docker/docker.env   # optional; edit passwords
docker compose up --build -d
docker compose logs -f campus                    # first start prints the admin sign-in
```

Open **http://localhost:8080** (website), `/admin/login`, `/student/login`, `/teacher/login`. API health: `http://localhost:8080/api/v1/health`.

Without Compose: `docker build -t northbridge-cms . && docker run -d -p 8080:8000 -v campus-data:/data --name campus northbridge-cms`.

## 4. Settings (environment)

| Variable | Default | Meaning |
|---|---|---|
| `DB_PASSWORD` | `northbridge-docker` | App user `cms` password (set before the first start) |
| `MYSQL_ROOT_PASSWORD` | random, printed once | MariaDB root password |
| `ADMIN_PASSWORD` | unset → one-time password printed in the log | First Super Admin (12+ characters) |
| `DATA_ENCRYPTION_KEY` | generated once, kept in `/data/secrets` | Encrypts CNICs. **Back it up** — losing it makes CNICs unreadable |
| `SEED_DEMO` | `true` | First start loads the demo university (staff, applicants, students incl. seniors, Finance, registration). `false` = empty production university |
| `SESSION_COOKIE_SECURE` | `false` | Set `true` when served over HTTPS (behind a TLS proxy) |
| `FRONTEND_ORIGIN` | `http://localhost:8080` | The address users open (CORS) |
| `TRUST_PROXY` | `loopback` | `1` behind one reverse proxy (Nginx/Traefik) |

Everything persistent lives in the `/data` volume: `mysql/` (database files), `storage/` (uploads, photos, site media), `secrets/` (generated keys).

## 5. Operations

- **Update:** `docker compose up --build -d` — migrations run on start; data stays in the volume.
- **Backup:** `docker compose exec campus sh -c 'mariadb-dump -ucms -p"$DB_PASSWORD" northbridge_cms' > backup.sql` and copy the volume's `storage/` and `secrets/`.
- **Database tools:** the database listens on `127.0.0.1:3307` of the host (Compose publishes it to this computer only) — connect with HeidiSQL/Workbench as `cms`.
- **Reset the demo:** `docker compose down -v` deletes the volume (all data) — then `up` again.
- Demo seeds run only on the very first start (marker `/data/.seeded`); later starts only migrate.
