// Copies the scoring rules into the Supabase function so the browser and server always judge identically.
import { copyFileSync } from 'node:fs';
for (const f of ['analysis.js', 'ranks.js', 'moves.js']) copyFileSync(new URL(`../shared/${f}`, import.meta.url), new URL(`../supabase/functions/api/${f}`, import.meta.url));
console.log('shared → supabase/functions/api');
