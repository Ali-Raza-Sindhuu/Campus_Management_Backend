# cPanel LiteSpeed deployment

## Application layout

The application root is `Campus_Management_Backend`. Configure cPanel's **Setup Node.js App** / Application Manager with:

- **Application root:** the absolute server path to `Campus_Management_Backend`
- **Startup file:** `src/server.js`
- **Application URL:** the backend API URL
- **Node.js version:** a version satisfying `package.json` (`>=22`)
- **Environment:** `NODE_ENV=production` and the existing production variables entered in cPanel's environment-variable UI

The source entry point is `src/server.js`, and `npm start` runs `node src/server.js`. The checked-in `dist/` directory is not the declared entry point and is ignored by Git; do not change the startup file to `dist/server.js` unless the hosting configuration is deliberately changed to use a separately built artifact.

The server reads cPanel/Passenger's `PORT` first. `APP_PORT` remains available as the local fallback when `PORT` is not supplied. Do not hardcode a production port in cPanel or in the application.

## Deploy and request a restart

Run these commands from the application root after uploading or pulling the new application files:

```sh
cd /home/CPANEL_USER/path/to/Campus_Management_Backend
npm ci --omit=dev
npm run migrate
npm run deploy:restart
```

`deploy:restart` creates `tmp` if needed and writes a fresh timestamp to `tmp/restart.txt`. LiteSpeed uses that file as the Passenger restart trigger. The command is safe to run repeatedly and does not alter application data or credentials.

If migrations are not part of a particular release, omit `npm run migrate`; do not run `npm run seed` against production unless that is an intentional, separately reviewed operation.

Keep production secrets in cPanel environment variables or a server-only environment file. Never paste `.env` or `.env.production` contents into source control, deployment output, or public documentation.

## Verification

Creating or updating `tmp/restart.txt` only requests a LiteSpeed restart. It does not prove that LiteSpeed accepted the request, that the process restarted, or that the new code is serving traffic; LiteSpeed defers activation and Passenger API verification is not assumed here.

After the deployment command:

1. Confirm the marker exists and has the current deployment time: `ls -l tmp/restart.txt` (or `stat tmp/restart.txt`).
2. Inspect the cPanel Node.js application/error log for a new startup message from `src/server.js` and any startup or database errors.
3. Request the deployed health endpoint, for example:

   ```sh
   curl -i https://api.example.com/api/v1/health
   ```

   A successful response should be HTTP 200 with `success: true`. Use `/api/v1/health/ready` as well when database readiness is relevant; it returns 503 until the database is ready.

The reliable evidence that the latest version is active is a new startup entry in the cPanel application log together with the expected behavior or response from the deployed endpoint. `restart.txt` alone is not deployment-success evidence.
