import { readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildPlugin } from '@songloft/plugin-builder';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const { name } = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
const { values } = parseArgs({
  options: { mode: { type: 'string', default: 'production' }, sourcemap: { type: 'boolean' } },
});
const { zipPath } = await buildPlugin({ cwd, mode: values.mode, sourcemap: values.sourcemap });
const releaseZip = join(dirname(zipPath), `${name}.jsplugin.zip`);
await rename(zipPath, releaseZip);
console.log(`安装包 ${releaseZip}`);
