import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type AppDeps, buildApp } from '../src/app.ts';
import type { Database } from '../src/db/client.ts';
import type { Env } from '../src/env.ts';

describe('GET /api/auth/reauth', () => {
  const testEnv: Env = {
    DATABASE_URL: 'postgres://localhost/test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    OFF_USER_AGENT: 'BodyTrackerTest/1.0',
    INVITE_BOOTSTRAP_CODE: 'test-invite',
    GEMINI_MODEL: 'gemini-3.5-flash',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    PUBLIC_URL: 'http://127.0.0.1:3000',
    PORT: 3000,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
  };

  let app: Awaited<ReturnType<typeof buildApp>>;

  before(async () => {
    app = await buildApp({
      db: {} as Database,
      env: testEnv,
      off: {} as AppDeps['off'],
    });
  });

  after(async () => {
    await app.close();
  });

  it('redirects to / by default', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/reauth' });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, '/');
  });

  it('preserves a safe relative next path and query string', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/auth/reauth?next=%2Fadd%3Fdate%3D2026-12-14',
    });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, '/add?date=2026-12-14');
  });

  it('blocks external and protocol-relative redirect targets', async () => {
    for (const bad of ['https://evil.example/', '//evil.example/phish', '/\\evil.example', 'javascript:alert(1)']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/auth/reauth?next=${encodeURIComponent(bad)}`,
      });
      assert.equal(res.statusCode, 302);
      assert.equal(res.headers.location, '/');
    }
  });
});
