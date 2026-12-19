import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// The server function must judge with exactly the same rules the site shows. Run `npm run sync-shared` after editing shared/.
test('server scoring files match shared/', () => {
  for (const f of ['analysis.js', 'ranks.js', 'moves.js'])
    assert.equal(readFileSync(new URL(`../supabase/functions/api/${f}`, import.meta.url), 'utf8'), readFileSync(new URL(`../shared/${f}`, import.meta.url), 'utf8'), `${f} out of sync`);
});
