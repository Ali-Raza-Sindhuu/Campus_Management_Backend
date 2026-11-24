# MySQL setup

The API uses Sequelize with the MySQL driver in both supported environments. Only the backend `.env` connection values change.

For an existing CMS installation, keep the current `.env` target and use that single database for all modules, including HRMS. Do not follow the provisioning steps below to create another database for QA, testing, or one module. The XAMPP and Docker instructions are for first-time installation only.

## XAMPP

1. Open XAMPP Control Panel and start **MySQL**.
2. Create `campus_management` in phpMyAdmin if it does not exist.
3. In `.env`, use `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_USER=root`, and the local XAMPP password.
4. Run `npm.cmd run migrate`, then start the API with `npm.cmd run dev`.

## Docker without YAML

Set `MYSQL_VERSION`, `MYSQL_HOST_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and `MYSQL_ROOT_PASSWORD` in the backend `.env`. Then run:

```powershell
.\scripts\start-mysql.ps1
```

For the API running directly on Windows, use `DB_HOST=127.0.0.1` and `DB_PORT` equal to `MYSQL_HOST_PORT` (the default is 3307). For an API container on the same Docker network, use the MySQL container name as `DB_HOST` and port `3306`.

The script creates/reuses the named volume `campus-management-mysql-data`, enables `unless-stopped` restart behavior, and waits for `mysqladmin ping`. It never removes volumes or records.

Stop without deleting data:

```powershell
docker stop campus-management-mysql
```

Start it again with `docker start campus-management-mysql` or rerun the script.

## Verification

Run `npm.cmd run migrate:status`, call `GET /api/v1/health/ready`, and check that the response reports database readiness. Run migrations with `npm.cmd run migrate` whenever the schema needs applying.

## Intentionally update administrator credentials

The normal `npm.cmd run seed:admin` command never overwrites an existing password. To intentionally update an existing administrator, set the new values in `.env`. If the email is changing, set the current email in `ADMIN_OLD_EMAIL`; otherwise leave it blank. Then run:

```powershell
npm.cmd run admin:update
```

This command updates the existing account, preserves the `SUPER_ADMIN` role, creates the administration-domain link if missing, and never prints the password or password hash.
