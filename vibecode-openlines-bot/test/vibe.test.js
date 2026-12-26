import test from 'node:test';
import assert from 'node:assert/strict';
import { setVibeTestHooks, transferSessionToUser } from '../lib/vibe.js';

test('staff session transfer targets the employee who wrote', async () => {
  /** @type {object|null} */
  let seen = null;
  setVibeTestHooks({
    transferSessionToUser: async (apiKey, botId, chatId, userId) => {
      seen = { apiKey, botId, chatId, userId };
      return { success: true };
    },
  });
  const result = await transferSessionToUser('key', 47785, 102447, 17017);
  assert.deepEqual(result, { success: true });
  assert.deepEqual(seen, { apiKey: 'key', botId: 47785, chatId: 102447, userId: 17017 });
  setVibeTestHooks(null);
});
