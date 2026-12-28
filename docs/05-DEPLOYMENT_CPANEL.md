# 05 — Deploying on cPanel (frontend + backend)

Written 2026-12-22. It covers any cPanel host with **Setup Node.js App** (Phusion Passenger, CloudLinux), MySQL/MariaDB and AutoSSL. The API needs **Node 22 or newer** (`package.json` engines). If your host offers only older Node, ask them to enable 22+ before going further.

## 1. Choose a layout (two options)

| | **A — website + API subdomain (recommended)** | **B — one domain, Node serves both** |
|---|---|---|
| Website | `https://northbridge.edu.pk`, static files in `public_html`, served by Apache | `https://northbridge.edu.pk`, served by Node from `web/` |
| API | `https://api.northbridge.edu.pk/api/v1`, a Node app | same domain, `/api/v1` |
| Package | `npm run package:cpanel -- --api-url=https://api.northbridge.edu.pk/api/v1` | `npm run package:cpanel -- --one-domain` |
| Why pick it | Apache serves the site quickly and keeps serving it if the Node app restarts; this is the usual cPanel pattern | One SSL certificate, no subdomain; simplest when the host limits subdomains |
| Watch out | Both hosts must be HTTPS. They are the same site (`*.northbridge.edu.pk`), so `SameSite=Lax` session cookies work | Every page request passes through Node, so a crashed app takes the whole site down |

Pick **A** unless the host blocks subdomains. The cookie is first-party in both layouts because the website and API share a registrable domain. Do **not** put the API on an unrelated domain: the browser would block the session cookie.

## 2. Build the packages (on your computer)

```bash
cd Campus_Management_Backend
npm run package:cpanel -- --api-url=https://api.northbridge.edu.pk/api/v1   # A
# or
npm run package:cpanel -- --one-domain                                      # B
```

The script builds the frontend with the right `VITE_API_BASE_URL` and writes to `dist/cpanel/`:

- `northbridge-web.zip` (A only): the built React site plus `.htaccess`. The `.htaccess` sends every React route (`/admin/…`, `/print/voucher/…`) to `index.html`, forces HTTPS and sets cache headers.
- `northbridge-api.zip`: `src/`, `package.json`, `package-lock.json`, `passenger.cjs`, `.env.example` (from `deploy/cpanel.env.example`) and empty `storage/` folders. In option B it also holds `web/`, the built site.

The website address (`FRONTEND_ORIGIN`) in `.env.example` is filled in from the API address: `api.example.pk` gives `https://example.pk,https://www.example.pk`. If the website has another address, add `--site=https://…`.

The zips never contain `.env`, `node_modules`, `storage/` data, tests or docs.

## 3. One-time server setup

1. **Database.** In cPanel → *MySQL Databases*:
   - Create the database, e.g. `cpuser_northbridge`.
   - Create a user with a strong password.
   - Add the user to the database with **ALL PRIVILEGES**.

   (`npm run db:create` is for local machines. On shared hosting the database is made here.)
2. **Subdomain (A).** In *Domains*, create `api.northbridge.edu.pk`. Its document root can be anything, e.g. `api_public`: Passenger serves the app, not that folder.
3. **SSL.** In *SSL/TLS Status*, run **AutoSSL** for the domain, `www` and `api`. Session cookies are `Secure` in production, so nothing works over plain HTTP.
4. **Upload the API.**
   - In *File Manager*, create the folder `northbridge-api` in your home directory, **not** inside `public_html`.
   - Upload `northbridge-api.zip` there and extract it.
5. **Create the Node app.** In *Setup Node.js App* → *Create Application*:

   | Field | Value |
   |---|---|
   | Node.js version | 22.x or newer |
   | Application mode | Production |
   | Application root | `northbridge-api` |
   | Application URL | `api.northbridge.edu.pk` (A) or `northbridge.edu.pk` (B) |
   | Application startup file | `passenger.cjs` |

   `passenger.cjs` is a 3-line CommonJS shim that loads the ES-module server. Passenger needs a CommonJS startup file, and it takes over `listen()`, so `APP_PORT` is ignored there.
6. **Environment.** Copy `.env.example` to `.env` in `northbridge-api` and fill it in. You can also enter each value as an *Environment variable* on the app screen; those take precedence. The required values are:

   | Variable | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `FRONTEND_ORIGIN` | the exact website origins, comma-separated: `https://northbridge.edu.pk,https://www.northbridge.edu.pk`. List both, with and without `www`. A trailing `/` is ignored. |
   | `TRUST_PROXY` | `1`. Apache is one hop in front of Node, so client IPs used for login lockout and rate limits are real. |
   | `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | from step 1. `DB_HOST` is usually `localhost`. |
   | `ADMIN_PASSWORD` | 12+ characters. It creates the first Super Admin, who must change it at first sign-in. |
   | `DATA_ENCRYPTION_KEY` | 64 hex characters. Generate it with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. **Keep an offline copy**: without it, encrypted CNICs cannot be read. Never change it after data exists. |
   | `SERVE_FRONTEND_DIR` | `web`, in option B only |

7. **Install and migrate.** On the app screen, press **Run NPM Install**, or use *Terminal*:

   ```bash
   source ~/nodevenv/northbridge-api/22/bin/activate && cd ~/northbridge-api   # the exact line is shown at the top of the app screen
   npm install --omit=dev
   npm run migrate          # schema, roles and permissions, first Super Admin, website content and photos
   ```

   No *Terminal* on your plan? On the app screen, **Run JS script** runs the same `package.json` scripts: `migrate`, then `seed:demo` if wanted.

   For a **demo server only**, also run `npm run seed:demo`. It adds the demo programmes, students, admissions cycle, HR staff and Finance records. Never run it on the live university server: the demo users share the `ADMIN_PASSWORD`, so it must be set (12+ characters) or the command refuses to run. Without `--demo`, production runs only the production-safe seeds.
8. **Start.** Press **Restart** on the app screen. Then check `https://api.northbridge.edu.pk/api/v1/health/ready`, which should return `{"success":true,"data":{"status":"ready"}}`.
9. **Website (A).**
   - Upload `northbridge-web.zip` into `public_html` and extract it.
   - Show hidden files in File Manager and confirm `.htaccess` is there.
   - Open the site, then go straight to a deep link such as `/admissions`. It must load, not show a 404.

## 4. Updating (each release)

1. Run `npm run package:cpanel …` again on your computer.
2. Back up first: export the database in *phpMyAdmin* and download `storage/` (§5).
3. API:
   - Delete the old `src` folder, then upload and extract `northbridge-api.zip` over the app folder. Your `.env` and `storage/` stay, because the zip has neither.
   - Run `npm install --omit=dev` only if `package.json` changed.
   - Run `npm run migrate`: new migrations only, and content items already placed are never restored.
   - Demo server only: run `npm run seed:demo` again. It adds only the demo parts this database does not have yet.
   - Press **Restart**.
4. Website (A): delete the old `public_html/assets` folder, then extract the new `northbridge-web.zip`. File names are content-hashed and `index.html` is sent with `no-cache`, so users get the new version on their next page load.

## 5. Files, backups, logs

- **Uploads**:
  - `storage/public` holds photos and the site gallery, served at `/media/…`.
  - `storage/private` holds applicant documents, served only through the API with permissions. Its `.htaccess` denies direct web access as a second line of defence.
  - Both live in the app folder, outside `public_html`.
- **Backups.** Use cPanel *Backup* or a cron job, with nightly runs and a weekly off-site copy:

  ```bash
  mysqldump --single-transaction -u cpuser_cms -p'…' cpuser_northbridge | gzip > ~/backups/cms-$(date +\%F).sql.gz
  tar -czf ~/backups/storage-$(date +\%F).tgz -C ~/northbridge-api storage
  ```

  Keep `DATA_ENCRYPTION_KEY` with the backups, but stored separately from them.
- **Logs.** Passenger writes application output to the log file shown on the app screen (often `~/northbridge-api/stderr.log` or `~/logs/`). The API logs one line per request.
- **Memory.** Shared plans often cap a Node process at 512 MB–1 GB, and the API runs well inside that. `DB_POOL_MAX=5` keeps MySQL connections within shared-host limits.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The site loads, but every sign-in says the request is not allowed (`ORIGIN_NOT_ALLOWED`) | `FRONTEND_ORIGIN` does not exactly match the address in the browser. Check for `www` and `https`, then restart. |
| The site opens, but lists are empty or say they could not load, and the browser console mentions CORS | The same cause: `FRONTEND_ORIGIN` does not name the website. |
| Sign-in succeeds, but the next page says signed out | Plain HTTP, or the API sits on an unrelated domain. Use HTTPS on both, with the API on a subdomain of the site (§1). |
| *Incomplete response* or *We're sorry, but something went wrong* (Passenger) | Open the app's log. Usual causes: Node older than 22, `DATA_ENCRYPTION_KEY` missing in production, wrong DB credentials, or the startup file not set to `passenger.cjs`. |
| Deep links such as `/admin/finance` give an Apache 404 | `.htaccess` was not uploaded (hidden file), or the host has `mod_rewrite` disabled; ask the host to enable it. |
| Login lockout or rate limits hit everyone at once | `TRUST_PROXY` is not `1`, so every visitor looks like the proxy's IP. |
| Photos missing on the public site | `npm run migrate` was not run, or `PUBLIC_STORAGE_DIR` is not writable. Run migrate again; it only copies missing photos. |
| Printed vouchers show the wrong university name or banks | Set them in Admin → Settings (institution profile) and Admin → Finance → Fee setup → Policies (collection banks). Vouchers read both live. |
