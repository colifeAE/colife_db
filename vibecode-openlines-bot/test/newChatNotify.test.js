import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNewChatNotifyMessage,
  isLiveOlChat,
  isNotifyUserWebhook,
  openLineHistoryUrl,
} from '../lib/newChatNotify.js';

test('live notify skips sandbox and synthetic test chats', () => {
  assert.equal(isLiveOlChat({ dialogId: 'chat101991', chatId: '101991' }), true);
  assert.equal(isLiveOlChat({ dialogId: 'sandbox:colife-hong-kong:s1', chatId: 'sandbox-s1', sandbox: true }), false);
  assert.equal(isLiveOlChat({ dialogId: 'chat1', chatId: '1', sandbox: true }), false);
  assert.equal(isLiveOlChat({ dialogId: 'sandbox:colife-hong-kong:s1', chatId: '101991' }), false);
});

test('notify webhook must belong to user 106926', () => {
  assert.equal(isNotifyUserWebhook('https://colifeae.bitrix24.eu/rest/106926/token/'), true);
  assert.equal(isNotifyUserWebhook('https://colifeae.bitrix24.eu/rest/4/token/'), false);
});

test('notify message prefers chat history link and adds deal when present', () => {
  const historyUrl = openLineHistoryUrl('colifepacific.bitrix24.com', 'chat101991');
  assert.equal(historyUrl, 'https://colifepacific.bitrix24.com/online/?IM_DIALOG=chat101991');
  const withDeal = buildNewChatNotifyMessage({
    historyUrl,
    dealId: '29595',
    dealUrl: 'https://colifepacific.bitrix24.com/crm/deal/details/29595/',
    botName: 'Colife Hong Kong',
  });
  assert.match(withDeal, /IM_DIALOG=chat101991/);
  assert.match(withDeal, /deal\/details\/29595/);
  const withoutDeal = buildNewChatNotifyMessage({ historyUrl });
  assert.match(withoutDeal, /История:/);
  assert.doesNotMatch(withoutDeal, /Сделка:/);
});
