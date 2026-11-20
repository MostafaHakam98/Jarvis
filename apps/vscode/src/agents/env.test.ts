import { test } from 'node:test';
import assert from 'node:assert/strict';
import { childEnv } from './env.js';

test('provider CLIs never receive Jarvis credentials but keep everything else', () => {
  process.env.JARVIS_TELEGRAM_BOT_TOKEN = 'token'; process.env.JARVIS_SMTP_URL = 'smtps://u:p@h'; process.env.JARVIS_TEST_PATH_KEEP = undefined as never;
  try {
    const env = childEnv({ EXTRA: '1' });
    assert.equal(env.JARVIS_TELEGRAM_BOT_TOKEN, undefined); assert.equal(env.JARVIS_SMTP_URL, undefined);
    assert.equal(env.PATH, process.env.PATH); assert.equal(env.EXTRA, '1');
  } finally { delete process.env.JARVIS_TELEGRAM_BOT_TOKEN; delete process.env.JARVIS_SMTP_URL; delete process.env.JARVIS_TEST_PATH_KEEP; }
});
