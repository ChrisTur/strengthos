#!/usr/bin/env node
/**
 * Apply schema.sql to the database.
 *
 * Two ways to run it:
 *
 * 1. Automatically on every production deploy (netlify.toml's build command):
 *      node scripts/migrate.js --deploy
 *    Uses the DATABASE_URL Netlify already has, so nobody ever needs to copy
 *    it out. Only runs when Netlify's CONTEXT is "production" — deploy
 *    previews and branch deploys skip it, so an unmerged change can never
 *    alter the live database. If it fails, the build fails and the new code
 *    isn't published against a database that doesn't match it.
 *
 * 2. By hand:  npm run db:migrate
 *    Asks you to paste a database URL into a hidden prompt (not read from
 *    .env, which may point at a different database than Netlify's, and not an
 *    argument, which would leave the password in your shell history), and to
 *    confirm the target before anything runs.
 *
 * schema.sql is written to be re-runnable (CREATE ... IF NOT EXISTS, ADD
 * COLUMN IF NOT EXISTS, ...) and is applied in one transaction, so a failure
 * part-way leaves the database exactly as it was.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { Pool, neonConfig } = require('@neondatabase/serverless');
neonConfig.webSocketConstructor = require('ws');

function ask(question, { hidden = false } = {}) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Echo nothing while the URL (which contains the password) is pasted.
      rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s); };
    }
    rl.question(question, answer => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function main() {
  const deploy = process.argv.includes('--deploy');
  let url;
  if (deploy) {
    if (process.env.CONTEXT !== 'production') {
      console.log(`migrate: skipped (Netlify context "${process.env.CONTEXT || 'none'}" — schema changes only apply on production deploys)`);
      return;
    }
    url = process.env.DATABASE_URL || process.env.NETLIFY_DATABASE_URL;
    if (!url) {
      console.error('❌  migrate: DATABASE_URL isn\u2019t available during the build. In Netlify → Environment variables, edit DATABASE_URL and make sure its scopes include "Builds".');
      process.exit(1);
    }
  } else {
    url = process.env.MIGRATE_DATABASE_URL || await ask('Paste the DATABASE_URL from Netlify (input hidden): ', { hidden: true });
  }
  let target;
  try {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error();
    target = `${u.hostname}/${u.pathname.replace(/^\//, '') || '(default database)'}`;
  } catch {
    console.error('❌  That doesn\u2019t look like a postgres:// URL. Nothing was changed.');
    process.exit(1);
  }

  if (deploy) {
    console.log(`migrate: applying schema.sql to ${target}`);
  } else {
    const ok = await ask(`Apply schema.sql to ${target}? (y/N) `);
    if (!/^y(es)?$/i.test(ok)) { console.log('Cancelled. Nothing was changed.'); return; }
  }

  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  const pool = new Pool({ connectionString: url });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('COMMIT');
      console.log('✅  schema.sql applied.');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.error(`❌  Failed — rolled back, nothing was changed.\n    ${e.message}`);
      process.exitCode = 1;
      return;
    } finally {
      client.release();
    }

    // Verify what sign-in depends on.
    const { rows: [r] } = await pool.query(`
      SELECT to_regclass('public.user_identities') IS NOT NULL AS identities,
             (SELECT is_nullable FROM information_schema.columns
               WHERE table_schema='public' AND table_name='users' AND column_name='password_hash') = 'YES' AS passwordless_ok`);
    console.log(`    user_identities table: ${r.identities ? 'present' : 'MISSING'}`);
    console.log(`    accounts without a password allowed: ${r.passwordless_ok ? 'yes' : 'NO'}`);
    if (!r.identities || !r.passwordless_ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch(e => { console.error('❌ ', e.message); process.exit(1); });
