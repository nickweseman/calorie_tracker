import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { type AppDeps, buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { invites, users } from '../src/db/schema.ts';
import { type Env, loadEnv } from '../src/env.ts';
import { getTestDatabaseUrl } from './test-db.ts';

describe('runtime directory env configuration', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    DATABASE_URL: 'postgres://localhost/calories_test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    NODE_ENV: 'test',
  };

  it('defaults LOGS_DIR, CAPTURES_DIR, and BACKUPS_DIR to undefined when unset or empty', () => {
    const unset = loadEnv(baseEnv);
    assert.equal(unset.LOGS_DIR, undefined);
    assert.equal(unset.CAPTURES_DIR, undefined);
    assert.equal(unset.BACKUPS_DIR, undefined);

    const empty = loadEnv({ ...baseEnv, LOGS_DIR: '', CAPTURES_DIR: '', BACKUPS_DIR: '' });
    assert.equal(empty.LOGS_DIR, undefined);
    assert.equal(empty.CAPTURES_DIR, undefined);
    assert.equal(empty.BACKUPS_DIR, undefined);
  });

  it('accepts custom LOGS_DIR, CAPTURES_DIR, and BACKUPS_DIR overrides', () => {
    const env = loadEnv({
      ...baseEnv,
      LOGS_DIR: 'C:\\ProgramData\\BodyTracker\\logs',
      CAPTURES_DIR: 'C:\\ProgramData\\BodyTracker\\captures',
      BACKUPS_DIR: 'C:\\ProgramData\\BodyTracker\\backups',
    });
    assert.equal(env.LOGS_DIR, 'C:\\ProgramData\\BodyTracker\\logs');
    assert.equal(env.CAPTURES_DIR, 'C:\\ProgramData\\BodyTracker\\captures');
    assert.equal(env.BACKUPS_DIR, 'C:\\ProgramData\\BodyTracker\\backups');
  });
});

const TEST_DB_URL = getTestDatabaseUrl();

describe('/api/ops/status with custom BACKUPS_DIR and CAPTURES_DIR', { skip: !TEST_DB_URL }, () => {
  let tmpRoot: string;
  let backupsDir: string;
  let capturesDir: string;
  let dbHandle: ReturnType<typeof createDb>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let cookie = '';
  const email = `ops-paths-${Date.now()}@example.test`;

  before(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'bt-runtime-paths-'));
    backupsDir = join(tmpRoot, 'backups');
    capturesDir = join(tmpRoot, 'captures');
    const fs = await import('node:fs');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.mkdirSync(capturesDir, { recursive: true });

    writeFileSync(join(backupsDir, 'calories-2026-12-21-031500.dump'), Buffer.alloc(4096, 1));
    writeFileSync(
      join(capturesDir, 'scale-heartbeat.json'),
      JSON.stringify({ updatedAt: new Date().toISOString(), status: 'ok' }),
      'utf8',
    );

    dbHandle = createDb(TEST_DB_URL!);
    const env: Env = loadEnv({
      DATABASE_URL: TEST_DB_URL!,
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      INVITE_BOOTSTRAP_CODE: 'ops-test-invite',
      NODE_ENV: 'test',
      BACKUPS_DIR: backupsDir,
      CAPTURES_DIR: capturesDir,
    });
    app = await buildApp({
      db: dbHandle.db,
      env,
      off: {} as AppDeps['off'],
    });

    const inviteCode = `ops-paths-${Date.now()}`;
    await dbHandle.db.insert(invites).values({ code: inviteCode });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, password: 'test-password-1234', displayName: 'Ops Tester', inviteCode },
    });
    assert.equal(reg.statusCode, 200);
    const setCookie = reg.headers['set-cookie'];
    cookie = Array.isArray(setCookie) ? setCookie[0]!.split(';')[0]! : String(setCookie).split(';')[0]!;
  });

  after(async () => {
    if (dbHandle) {
      await dbHandle.db.delete(users).where(eq(users.email, email));
      await app?.close();
      await dbHandle.close();
    }
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('reads lastBackup and listenerHeartbeat from overridden directories', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/ops/status',
      headers: { cookie },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.lastBackup?.filename, 'calories-2026-12-21-031500.dump');
    assert.equal(body.lastBackup?.sizeKb, 4);
    assert.equal(body.listenerHeartbeat?.status, 'ok');
    assert.equal(body.listenerHeartbeat?.lastError, null);
  });
});
