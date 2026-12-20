// Local use only:  npm run knowledge:sync            one sync run
//                  npm run knowledge:reindex -- all  (or a file id)  read files again
// It runs against the DATABASE_URL in your .env. It refuses a hosted database (Supabase, Railway ...): the live
// library is synced by the server itself, never from a laptop.
require('dotenv').config();
const MANAGED = ['render.com', 'supabase.co', 'supabase.com', 'railway.app', 'rlwy.net', 'neon.tech'];
const url = process.env.DATABASE_URL || '';
if (MANAGED.some((h) => url.includes(h)) && process.env.KNOWLEDGE_ALLOW_REMOTE !== '1') {
  console.error('Refusing to run against a hosted database. Point DATABASE_URL at a local Postgres.');
  process.exit(1);
}
const { runSync, requeue } = require('../services/knowledge/sync');
const { installUsageLog } = require('../services/knowledge/usage');

(async () => {
  installUsageLog();
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'reindex') {
    if (!arg) { console.error('Usage: npm run knowledge:reindex -- all | <file id>'); process.exit(1); }
    console.log(`Queued ${await requeue(arg === 'all' ? { all: true } : { fileId: arg })} file(s)`);
  }
  console.log(JSON.stringify(await runSync({ trigger: 'cli' }), null, 2));
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
