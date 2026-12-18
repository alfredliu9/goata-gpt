// Vercel build: the site is static. Copy public/ and shared/ (scoring rules the browser also uses) into dist/.
import { cpSync, rmSync } from 'node:fs';
const p = f => new URL(`../${f}`, import.meta.url);
rmSync(p('dist'), { recursive: true, force: true });
cpSync(p('public'), p('dist'), { recursive: true });
cpSync(p('shared'), p('dist/shared'), { recursive: true });
console.log('built dist/');
