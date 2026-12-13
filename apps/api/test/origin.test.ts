import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ORIGINS, originFromClientName, originLabel } from '@eats/shared';

describe('originFromClientName', () => {
  it('recognises the assistants by name, ignoring case', () => {
    assert.equal(originFromClientName('Claude'), 'claude');
    assert.equal(originFromClientName('claude.ai'), 'claude');
    assert.equal(originFromClientName('Claude Code (laptop)'), 'claude');
    assert.equal(originFromClientName('GEMINI'), 'gemini');
    assert.equal(originFromClientName('Google Gemini app'), 'gemini');
    assert.equal(originFromClientName('Meta Muse'), 'muse');
    assert.equal(originFromClientName('muse'), 'muse');
    assert.equal(originFromClientName('Meta AI'), 'muse');
  });

  it('calls anything else, or no name, the API', () => {
    assert.equal(originFromClientName('my script'), 'api');
    assert.equal(originFromClientName('ChatGPT'), 'api');
    assert.equal(originFromClientName(''), 'api');
    assert.equal(originFromClientName(null), 'api');
    assert.equal(originFromClientName(undefined), 'api');
  });

  it('never returns web or scale: those are set by the app and the listener', () => {
    for (const name of ['web', 'scale', 'Scale listener', 'Web app']) {
      assert.equal(originFromClientName(name), 'api', name);
    }
  });

  it('has a label for every origin', () => {
    for (const o of ORIGINS) assert.ok(originLabel(o).length > 0, o);
    assert.equal(originLabel('claude'), 'Claude');
  });
});
