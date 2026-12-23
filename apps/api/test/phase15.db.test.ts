import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { foodPhotos, invites, users } from '../src/db/schema.ts';
import { createOffClient } from '../src/lib/off.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const dbUrl = getTestDatabaseUrl();

async function makeSolidPng(size: number, r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: size, height: size, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer();
}

describe('Phase 15 audit DB end-to-end: non-destructive originals, remote pick, proxy hardening', { skip: !dbUrl }, () => {
  let conn: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  let cookie = '';
  let userId = '';

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
    });

  before(async () => {
    if (!dbUrl) return;
    conn = createDb(dbUrl);
    app = await buildApp({
      db: conn.db,
      off: createOffClient({ userAgent: 'eats-test/1.0' }),
      env: {
        DATABASE_URL: dbUrl,
        SESSION_SECRET: '0123456789abcdef0123456789abcdef',
        OFF_USER_AGENT: 'eats-test/1.0',
        PORT: 0,
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        PUBLIC_URL: 'http://localhost:3000',
        GEMINI_MODEL: 'gemini-3.5-flash',
        ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      },
    });
    const code = `p15-${Date.now()}`;
    await conn.db.insert(invites).values({ code });
    const reg = await call('POST', '/api/auth/register', {
      email: `p15-${Date.now()}@example.com`,
      password: 'password123',
      displayName: 'P15 Tester',
      inviteCode: code,
    });
    assert.equal(reg.statusCode, 200);
    userId = reg.json().id;
    const setCookie = reg.headers['set-cookie'];
    cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)!.split(';')[0]!;
  });

  after(async () => {
    if (!dbUrl) return;
    if (userId) await conn.db.delete(users).where(eq(users.id, userId));
    await app.close();
    await conn.close();
  });

  it('crop -> save -> re-crop from original preserves the exact original bytes untouched', async () => {
    const f = (
      await call('POST', '/api/foods', {
        name: 'Half and Half Carton',
        kcal100g: 130,
        fat100g: 11.5,
        carbsG: 4.3,
        carbs100g: 4.3,
        protein100g: 3.0,
      })
    ).json();

    const originalBuf = await makeSolidPng(500, 180, 60, 40);
    const crop1Buf = await makeSolidPng(360, 40, 120, 200);
    const crop2Buf = await makeSolidPng(360, 30, 180, 90);

    // 1. Initial upload + crop #1
    const save1 = await call('PATCH', `/api/foods/${f.id}/prefs`, {
      iconOverride: 'photo',
      photoDataUrl: `data:image/png;base64,${crop1Buf.toString('base64')}`,
      originalPhotoDataUrl: `data:image/png;base64,${originalBuf.toString('base64')}`,
      croppedByUser: true,
      cleanupBackground: false,
      curated: true,
    });
    assert.equal(save1.statusCode, 200);

    const origAfter1 = await call('GET', `/api/foods/${f.id}/photo?original=1`);
    assert.equal(origAfter1.statusCode, 200);
    assert.equal(Buffer.compare(origAfter1.rawPayload, originalBuf), 0, 'original must match uploaded original');

    const master1 = (await call('GET', `/api/foods/${f.id}/photo`)).rawPayload;
    // What FoodIcon asks for: a small copy, cached for good once versioned.
    const small = await call('GET', `/api/foods/${f.id}/photo?w=192&v=1`);
    assert.equal(small.statusCode, 200);
    assert.equal((await sharp(small.rawPayload).metadata()).width, 192);
    assert.match(String(small.headers['cache-control']), /immutable/);

    // 2. Re-crop #2 with keepExistingOriginal: true
    const save2 = await call('PATCH', `/api/foods/${f.id}/prefs`, {
      iconOverride: 'photo',
      photoDataUrl: `data:image/png;base64,${crop2Buf.toString('base64')}`,
      keepExistingOriginal: true,
      croppedByUser: true,
      cleanupBackground: false,
    });
    assert.equal(save2.statusCode, 200);

    const master2 = (await call('GET', `/api/foods/${f.id}/photo`)).rawPayload;
    assert.notEqual(Buffer.compare(master1, master2), 0, 're-cropped master should update');

    const origAfter2 = await call('GET', `/api/foods/${f.id}/photo?original=1`);
    assert.equal(origAfter2.statusCode, 200);
    assert.equal(
      Buffer.compare(origAfter2.rawPayload, originalBuf),
      0,
      're-cropping saved photo must NEVER overwrite the retained original',
    );
  });

  it('rejects disallowed remote url: override without leaving a hotlink, and flips isManual when picking auto-cached Current', async () => {
    const f = (
      await call('POST', '/api/foods', {
        name: 'Audit Remote Test Food',
        kcal100g: 100,
        fat100g: 2,
        carbs100g: 15,
        protein100g: 5,
      })
    ).json();

    // Disallowed host must return 400 and never persist a `url:` hotlink
    const badPick = await call('PATCH', `/api/foods/${f.id}/prefs`, {
      iconOverride: 'url:https://evil.example.com/hotlink.jpg',
    });
    assert.equal(badPick.statusCode, 400);
    const afterBad = (await call('GET', `/api/foods/${f.id}`)).json();
    assert.equal(afterBad.iconOverride ?? null, null);

    // icon-proxy rejects non-allowlisted host with 400
    const badProxy = await call('GET', '/api/foods/icon-proxy?url=https%3A%2F%2Fevil.example.com%2Fa.jpg');
    assert.equal(badProxy.statusCode, 400);

    // Seed an auto-cached (isManual: false) photo, then explicitly pick 'photo' -> must flip isManual = true
    const cachedBuf = await makeSolidPng(200, 120, 120, 120);
    await conn.db.insert(foodPhotos).values({
      foodId: f.id,
      mime: 'image/png',
      dataBase64: cachedBuf.toString('base64'),
      isManual: false,
      updatedAt: new Date(),
    });

    const pickCurrent = await call('PATCH', `/api/foods/${f.id}/prefs`, {
      iconOverride: 'photo',
    });
    assert.equal(pickCurrent.statusCode, 200);
    const [photoRow] = await conn.db
      .select({ isManual: foodPhotos.isManual })
      .from(foodPhotos)
      .where(eq(foodPhotos.foodId, f.id))
      .limit(1);
    assert.equal(photoRow?.isManual, true, 'explicitly picking auto-cached Current photo must flip isManual = true');
  });
});
