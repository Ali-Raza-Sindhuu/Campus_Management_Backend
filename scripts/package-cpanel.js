/**
 * Builds upload-ready zips for cPanel (docs/05-DEPLOYMENT_CPANEL.md).
 *
 *   npm run package:cpanel -- --api-url=https://api.northbridge.edu.pk/api/v1   # option A: website + api subdomain
 *   npm run package:cpanel -- --one-domain                                     # option B: Node serves both
 *
 * The website address in .env.example comes from --site, or from the API address (api.example.pk -> example.pk).
 *
 * Output in dist/cpanel/: northbridge-api.zip (+ northbridge-web.zip for option A).
 * Never packed: .env files, node_modules, storage/, tests, docs, .git. Run `npm install --omit=dev` on the server.
 */
import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontend = path.resolve(backend, '../Campus_Management_Frontend');
const out = path.join(backend, 'dist', 'cpanel');
const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const oneDomain = process.argv.includes('--one-domain');
const apiUrl = oneDomain ? '/api/v1' : arg('api-url');

if (!apiUrl || (!oneDomain && !/^https:\/\/[^/]+\/api\/v1$/.test(apiUrl))) {
  console.error('Give the public API address, e.g. --api-url=https://api.northbridge.edu.pk/api/v1  (or --one-domain)');
  process.exit(1);
}
if (!existsSync(path.join(frontend, 'package.json'))) {
  console.error(`Frontend not found next to the backend: ${frontend}`);
  process.exit(1);
}

// The exact website addresses the API must accept, with and without www.
const host = (arg('site') ?? (oneDomain ? '' : new URL(apiUrl).host.replace(/^api\./, ''))).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
const origins = host && `https://${host},https://www.${host}`;

const run = (command, cwd, env = {}) => execSync(command, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
function zip(folder, file) {
  rmSync(file, { force: true });
  if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', file, '-C', folder, '.'], { stdio: 'inherit' });
  else execFileSync('zip', ['-qr', file, '.'], { cwd: folder, stdio: 'inherit' });
  console.log(`  → ${path.relative(backend, file)}`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log(`1/3 Building the frontend with VITE_API_BASE_URL=${apiUrl}`);
run('npm run build', frontend, { VITE_API_BASE_URL: apiUrl });

console.log('2/3 Staging the API');
const api = path.join(out, 'api');
for (const item of ['package.json', 'package-lock.json', 'passenger.cjs', 'src']) cpSync(path.join(backend, item), path.join(api, item), { recursive: true });
let settings = readFileSync(path.join(backend, 'deploy', 'cpanel.env.example'), 'utf8');
if (origins) settings = settings.replace(/^FRONTEND_ORIGIN=.*$/m, `FRONTEND_ORIGIN=${origins}`);
if (oneDomain) settings = settings.replace(/^# (SERVE_FRONTEND_DIR=web)$/m, '$1');
writeFileSync(path.join(api, '.env.example'), settings);
mkdirSync(path.join(api, 'storage', 'private'), { recursive: true });
mkdirSync(path.join(api, 'storage', 'public'), { recursive: true });
writeFileSync(path.join(api, 'storage', 'private', '.htaccess'), 'Require all denied\n');
if (oneDomain) cpSync(path.join(frontend, 'dist'), path.join(api, 'web'), { recursive: true });

console.log('3/3 Zipping');
zip(api, path.join(out, 'northbridge-api.zip'));
if (!oneDomain) zip(path.join(frontend, 'dist'), path.join(out, 'northbridge-web.zip'));
rmSync(api, { recursive: true, force: true });
console.log(`Website address in .env.example: ${origins || 'not set; pass --site=https://your-domain'}`);
console.log(oneDomain
  ? 'Done. Upload northbridge-api.zip to the Node app folder and set SERVE_FRONTEND_DIR=web (docs/05 option B).'
  : 'Done. northbridge-web.zip → public_html, northbridge-api.zip → the API app folder (docs/05 option A).');
