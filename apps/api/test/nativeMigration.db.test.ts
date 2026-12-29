import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import postgres from 'postgres';
import { runMigrations } from '../src/db/migrate.ts';
import { rollbackNative } from '../src/db/rollback.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();

/** 0037 out and back in, on a database of its own with data in it. */
describe('native migration rollback', { skip: !DATABASE_URL }, () => {
  const base = new URL(DATABASE_URL ?? 'postgres://localhost/x_test');
  const name = `${base.pathname.slice(1).replace(/_test$/, '')}_rollback_test`;
  const url = new URL(base);
  url.pathname = `/${name}`;
  let admin: postgres.Sql;
  let sql: postgres.Sql;

  before(async () => {
    admin = postgres(base.href, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`create database ${name}`);
    sql = postgres(url.href, { max: 1, onnotice: () => {} });
  });
  after(async () => {
    await sql.end();
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.end();
  });

  const shape = async () => ({
    columns: (await sql`
      select table_name, column_name, data_type, column_default, is_nullable
      from information_schema.columns where table_schema = 'public' order by 1, 2`).map((r) => ({ ...r })),
    routines: (await sql`select routine_name from information_schema.routines where routine_schema = 'public' order by 1`).map((r) => r.routine_name),
    triggers: (await sql`select distinct trigger_name from information_schema.triggers order by 1`).map((r) => r.trigger_name),
    indexes: (await sql`select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1`).map((r) => ({ ...r })),
    sequences: (await sql`select sequence_name from information_schema.sequences where sequence_schema = 'public' order by 1`).map((r) => r.sequence_name),
  });

  it('returns to the schema it started from, keeps every row, and applies again', async () => {
    await runMigrations(url.href);
    const withNative = await shape();
    assert.ok(withNative.triggers.includes('log_entries_native_changed'));

    const [u] = await sql`insert into users (email, password_hash, display_name) values ('r@example.invalid', 'x', 'R') returning id`;
    const [s] = await sql`insert into meal_slots (user_id, name) values (${u!.id}, 'Slot') returning id`;
    const [f] = await sql`insert into foods (source, name, created_by, kcal_100g, fat_100g, carbs_100g, protein_100g)
      values ('custom', 'Thing', ${u!.id}, 100, 1, 2, 3) returning id`;
    await sql`insert into native_accounts (user_id, health_from) values (${u!.id}, '2020-01-01')`;
    await sql`insert into log_entries (user_id, food_id, logged_on, slot_id, grams, kcal, fat_g, carbs_g, protein_g)
      values (${u!.id}, ${f!.id}, '2026-12-20', ${s!.id}, 100, 100, 1, 2, 3)`;
    await sql`insert into weights (user_id, measured_on, weight_kg) values (${u!.id}, '2026-12-20', 78)`;
    assert.equal((await sql`select 1 from healthkit_ops`).length, 2);
    const rows = async () => ({
      entries: (await sql`select id, grams, kcal, logged_on from log_entries`).map((r) => ({ ...r })),
      weights: (await sql`select id, weight_kg, measured_on from weights`).map((r) => ({ ...r })),
    });
    const before = await rows();

    assert.equal(await rollbackNative(url.href), 'rolled back');
    const without = await shape();
    assert.deepEqual(await rows(), before);
    assert.ok(!JSON.stringify(without).includes('native'));
    assert.ok(!JSON.stringify(without).includes('healthkit'));
    assert.ok(!without.columns.some((c) => c.column_name === 'revision' || c.column_name === 'capture_source'));
    assert.equal(await rollbackNative(url.href), 'not applied');

    // Writes work without the triggers, as they did before 0037.
    await sql`update log_entries set grams = 120`;
    await sql`update log_entries set grams = 100`;

    await runMigrations(url.href);
    const order = (x: Awaited<ReturnType<typeof shape>>) => x;
    assert.deepEqual(order(await shape()), order(withNative));
    assert.deepEqual(await rows(), before);
  });
});
