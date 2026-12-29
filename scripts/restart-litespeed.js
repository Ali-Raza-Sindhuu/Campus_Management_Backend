import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const restartDirectory = path.resolve(process.cwd(), 'tmp');
const restartFile = path.join(restartDirectory, 'restart.txt');

await mkdir(restartDirectory, { recursive: true });
await writeFile(restartFile, `${new Date().toISOString()}\n`, 'utf8');

console.log(`LiteSpeed restart marker updated: ${restartFile}`);
