import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { TOOLS } from '../src/routes/mcp.ts';
import {
  clientSecretValid,
  expandScopes,
  hash,
  hasScope,
  parseRequestedScope,
  READ_TOOLS,
  redirectAllowed,
  redirectUriProblem,
  s256,
  scopeForTool,
  staticClientFromEnv,
  staticClientRowId,
  type OAuthClient,
} from '../src/lib/oauth.ts';

const client = (uris: string[]): OAuthClient => ({
  id: 'c1',
  clientName: 'Test',
  redirectUris: uris,
});

describe('PKCE', () => {
  it('computes the S256 challenge RFC 7636 specifies', () => {
    // The worked example from RFC 7636 appendix B.
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    assert.equal(s256(verifier), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });

  it('is base64url, so it survives a query string intact', () => {
    for (let i = 0; i < 50; i++) {
      const challenge = s256(randomBytes(32).toString('base64url'));
      assert.match(challenge, /^[A-Za-z0-9_-]+$/);
      assert.ok(!challenge.includes('='));
    }
  });

  it('separates verifiers that differ by one character', () => {
    assert.notEqual(s256('verifier-a'), s256('verifier-b'));
  });
});

describe('token hashing', () => {
  it('stores a digest, never the token', () => {
    const token = randomBytes(32).toString('base64url');
    assert.equal(hash(token), createHash('sha256').update(token).digest('hex'));
    assert.ok(!hash(token).includes(token));
  });

  it('is deterministic, because lookup is by exact hash', () => {
    const token = randomBytes(32).toString('base64url');
    assert.equal(hash(token), hash(token));
  });
});

describe('redirect_uri matching', () => {
  const hosted = client(['https://claude.ai/api/mcp/auth_callback']);

  it('accepts the exact registered URI', () => {
    assert.ok(redirectAllowed(hosted, 'https://claude.ai/api/mcp/auth_callback'));
  });

  it('rejects anything else, which is what stops an open redirect', () => {
    for (const bad of [
      'https://evil.example/cb',
      'https://claude.ai.evil.example/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback/../../steal',
      'https://claude.ai/api/mcp/auth_callback?next=https://evil.example',
      'http://claude.ai/api/mcp/auth_callback',
      'not a url',
      '',
    ]) {
      assert.ok(!redirectAllowed(hosted, bad), `${bad} should be rejected`);
    }
  });

  it('ignores the port on loopback, which native clients need', () => {
    // Claude Code listens on an ephemeral port, so RFC 8252 section 7.3 says
    // the port cannot be part of the comparison.
    const native = client(['http://localhost/callback', 'http://127.0.0.1/callback']);
    assert.ok(redirectAllowed(native, 'http://localhost:3118/callback'));
    assert.ok(redirectAllowed(native, 'http://127.0.0.1:52341/callback'));
    assert.ok(redirectAllowed(native, 'http://localhost/callback'));
  });

  it('does not let the loopback exception widen anything else', () => {
    const native = client(['http://localhost/callback']);
    // A different path is still a different redirect.
    assert.ok(!redirectAllowed(native, 'http://localhost:3118/elsewhere'));
    // A different scheme is not the same client.
    assert.ok(!redirectAllowed(native, 'https://localhost:3118/callback'));
    // And a hostname that merely contains "localhost" is not loopback.
    assert.ok(!redirectAllowed(native, 'http://localhost.evil.example/callback'));
    // A hosted client does not get loopback redirects thrown in.
    assert.ok(!redirectAllowed(hosted, 'http://localhost:3118/callback'));
  });
});

describe('scopes (dual auth, 2026-12-21)', () => {
  it('treats the legacy log scope as read + write, so old grants keep working', () => {
    assert.deepEqual([...expandScopes('log offline_access')].sort(), [
      'health:read',
      'health:write',
    ]);
    assert.deepEqual([...expandScopes('health:read offline_access')], ['health:read']);
    assert.equal(expandScopes('offline_access').size, 0);
  });

  it('defaults to read + write when nothing is asked for', () => {
    assert.deepEqual(parseRequestedScope(undefined), {
      ok: true,
      resource: ['health:read', 'health:write'],
      offline: false,
    });
    assert.deepEqual(parseRequestedScope('offline_access'), {
      ok: true,
      resource: ['health:read', 'health:write'],
      offline: true,
    });
  });

  it('grants only what was asked for, in canonical order', () => {
    assert.deepEqual(parseRequestedScope('health:read'), {
      ok: true,
      resource: ['health:read'],
      offline: false,
    });
    assert.deepEqual(parseRequestedScope('health:write health:read offline_access'), {
      ok: true,
      resource: ['health:read', 'health:write'],
      offline: true,
    });
    assert.deepEqual(parseRequestedScope('log'), {
      ok: true,
      resource: ['health:read', 'health:write'],
      offline: false,
    });
  });

  it('refuses scopes it does not know', () => {
    assert.deepEqual(parseRequestedScope('health:read admin'), {
      ok: false,
      unknown: ['admin'],
    });
  });

  it('classifies every MCP tool, and anything unlisted needs write', () => {
    for (const name of READ_TOOLS) {
      assert.ok(
        TOOLS.some((t) => t.name === name),
        `${name} is not a tool`,
      );
    }
    for (const write of [
      'log_food',
      'log_dish',
      'log_meal',
      'log_saved_meal',
      'log_weight',
      'create_food',
      'set_goals',
      'set_portions',
      'set_day_note',
      'move_entry',
      'delete_entry',
      'merge_foods',
    ]) {
      assert.equal(scopeForTool(write), 'health:write', write);
    }
    assert.equal(scopeForTool('get_day'), 'health:read');
    assert.equal(scopeForTool('some_future_tool'), 'health:write');
  });

  it('gives a secret phrase (no scope set) full access, and an OAuth token only its scopes', () => {
    assert.ok(hasScope({}, 'health:write'));
    const readOnly = { scopes: new Set(['health:read']) };
    assert.ok(hasScope(readOnly, 'health:read'));
    assert.ok(!hasScope(readOnly, 'health:write'));
  });
});

describe('static client fallback', () => {
  it('is off unless configured', () => {
    assert.equal(staticClientFromEnv({}), null);
  });

  it('hashes the secret and never keeps it', () => {
    const cfg = staticClientFromEnv({
      OAUTH_STATIC_CLIENT_ID: 'gemini-body',
      OAUTH_STATIC_CLIENT_SECRET: 'shh-very-secret',
    });
    assert.ok(cfg);
    assert.equal(cfg.clientName, 'Gemini');
    assert.equal(cfg.secretHash, hash('shh-very-secret'));
    assert.ok(!JSON.stringify(cfg).includes('shh-very-secret'));
  });

  it('lives under a stable uuid row id', () => {
    const id = staticClientRowId('gemini-body');
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(id, staticClientRowId('gemini-body'));
  });

  it('refuses a configured redirect that is not https', () => {
    assert.throws(() =>
      staticClientFromEnv({
        OAUTH_STATIC_CLIENT_ID: 'x',
        OAUTH_STATIC_REDIRECT_URIS: 'http://evil.example/cb',
      }),
    );
  });

  it('with no redirects configured, accepts only Gemini callback paths', () => {
    const s: OAuthClient = { id: 'c', clientName: 'Gemini', redirectUris: [], isStatic: true };
    assert.ok(
      redirectAllowed(
        s,
        'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-abc123',
      ),
    );
    for (const bad of [
      'https://oauth-redirect.googleusercontent.com.evil.example/r/x',
      'http://oauth-redirect.googleusercontent.com/r/x',
      'https://oauth-redirect.googleusercontent.com/r/x/../../steal',
      'https://oauth-redirect.googleusercontent.com/elsewhere',
      'https://oauth-redirect.googleusercontent.com:8443/r/x',
      'https://evil.example/r/x',
    ]) {
      assert.ok(!redirectAllowed(s, bad), bad);
    }
    // A registered (non-static) client with no URIs gets nothing.
    assert.ok(
      !redirectAllowed(
        { id: 'c', clientName: 'x', redirectUris: [] },
        'https://oauth-redirect.googleusercontent.com/r/x',
      ),
    );
  });

  it('checks a confidential client secret and lets a public client through', () => {
    const pub: OAuthClient = { id: 'c', clientName: 'p', redirectUris: [] };
    assert.ok(clientSecretValid(pub, undefined));
    const conf: OAuthClient = { ...pub, secretHash: hash('right') };
    assert.ok(clientSecretValid(conf, 'right'));
    assert.ok(!clientSecretValid(conf, 'wrong'));
    assert.ok(!clientSecretValid(conf, undefined));
  });
});

describe('dynamic registration redirect rules', () => {
  it('accepts https and loopback, refuses the rest', () => {
    assert.equal(redirectUriProblem('https://claude.ai/api/mcp/auth_callback'), null);
    assert.equal(redirectUriProblem('http://localhost:3118/callback'), null);
    assert.ok(redirectUriProblem('http://evil.example/cb'));
    assert.ok(redirectUriProblem('javascript:alert(1)'));
    assert.ok(redirectUriProblem('https://x.example/cb#frag'));
    assert.ok(redirectUriProblem(`https://x.example/${'a'.repeat(2100)}`));
  });
});
