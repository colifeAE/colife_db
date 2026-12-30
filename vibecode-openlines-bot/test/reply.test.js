import test from 'node:test';
import assert from 'node:assert/strict';
import {
  debouncePartsHaveFileOrVideo,
  isConnectorNonClientMessage,
  isConnectorOlUser,
  isIgnoreMessage,
  authorFlagsConclusive,
  isStaffOlUser,
  messageFileIds,
  messageHasFileOrVideo,
  parseIgnoreMessages,
  parseModelReply,
  shouldHandleMessageEvent,
  shouldInspectMessageAuthor,
  staffPickedOpenlineSession,
  stripIgnoreMessages,
  userHasAuthorFlags,
} from '../lib/reply.js';
import { applyClientIntent, clientIntentFlag, normalizeClientIntent } from '../lib/clientIntent.js';
import { createDialogState } from '../lib/state.js';

test('routes customer message and skips system/own', () => {
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'hello', isSystem: false, authorId: 5 },
        chat: { dialogId: 'chat1' },
      },
    }),
    true,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'x', isSystem: true, authorId: 5 },
      },
    }),
    false,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'x', isSystem: false, authorId: 10 },
      },
    }),
    false,
  );
});

test('skips Wazzup operator/device echoes and connector system notices', () => {
  const wazzupEcho =
    '=== Исходящее сообщение, автор: WAZZUP ===\nHi Eddie, this is Kiran from Colife.';
  const phoneEcho =
    '=== Исходящее сообщение, автор: Телефон ===\nWe have 20+ cozy rooms.';
  const deleted =
    '=== SYSTEM WZ === Сообщение удалено. Посмотрите в чатах Wazzup, какое сообщение удалил клиент';
  assert.equal(isConnectorNonClientMessage(wazzupEcho), true);
  assert.equal(isConnectorNonClientMessage(phoneEcho), true);
  assert.equal(isConnectorNonClientMessage(deleted), true);
  assert.equal(isConnectorNonClientMessage('Hi, I need a room from March'), false);
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: wazzupEcho, isSystem: false, authorId: 49899 },
      },
    }),
    false,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: phoneEcho, isSystem: false, authorId: 46321 },
      },
    }),
    false,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: 'Hi, looking for a studio', isSystem: false, authorId: 49899 },
      },
    }),
    true,
  );
});

test('staff open-line author is an intranet employee, not the connector client', () => {
  assert.equal(isStaffOlUser({
    id: 27023,
    bot: false,
    connector: false,
    type: 'user',
    intranetUser: true,
    extranet: false,
    externalAuthId: 'socservices',
  }), true);
  assert.equal(isStaffOlUser({
    id: 50415,
    bot: false,
    connector: true,
    type: 'extranet',
    intranetUser: false,
    extranet: true,
    externalAuthId: 'imconnector',
  }), false);
  assert.equal(isStaffOlUser({
    id: 47785,
    bot: true,
    connector: false,
    type: 'bot',
    intranetUser: false,
  }), false);
  assert.equal(isStaffOlUser({
    id: 27023,
    bot: '0',
    connector: '0',
    type: 'user',
    intranetUser: '1',
    extranet: '0',
  }), true);
  assert.equal(isStaffOlUser({
    id: 25139,
    bot: false,
    extranet: false,
    type: 'employee',
  }), true);
  assert.equal(isStaffOlUser({
    id: 25139,
    userType: 'employee',
  }), true);
  assert.equal(isStaffOlUser({ id: 1, name: 'Guest' }), false);
  assert.equal(authorFlagsConclusive({ id: 25139, type: 'employee' }), false);
  assert.equal(authorFlagsConclusive({
    id: 27023,
    connector: false,
    intranetUser: true,
    externalAuthId: 'socservices',
  }), true);
  assert.equal(isConnectorOlUser({ id: 1, name: 'Guest' }), false);
  assert.equal(isConnectorOlUser({
    id: 50415,
    bot: false,
    connector: true,
    type: 'extranet',
    externalAuthId: 'imconnector',
  }), true);
  assert.equal(userHasAuthorFlags({ id: 1, name: 'Guest' }), false);
  assert.equal(userHasAuthorFlags({ id: 50415, connector: true }), true);
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: 'My name is Kate, your manager from Colife', isSystem: false, authorId: 27023 },
        user: {
          id: 27023,
          bot: false,
          connector: false,
          type: 'user',
          intranetUser: true,
          extranet: false,
        },
      },
    }),
    true,
  );
});

test('operator and booking intents keep only classified flags', () => {
  const normalized = normalizeClientIntent({
    wants_operator: true,
    wants_booking: false,
    offer_reject: true,
    language_switch: 'fr',
    kb_question: 'weather',
  });
  assert.equal(normalized.wantsOperator, true);
  assert.equal(normalized.offerReject, false);
  const ended = normalizeClientIntent({ wants_end: true, offer_reject: true });
  assert.equal(ended.wantsEnd, true);
  assert.equal(ended.offerReject, false);
  const namedReason = normalizeClientIntent({
    offer_reject: 'yes',
    offer_reject_reason: 'area',
  });
  assert.equal(namedReason.offerReject, true);
  assert.equal(namedReason.offerRejectReason, true);
  assert.equal(normalizeClientIntent({ wants_operator: 'yes' }).wantsOperator, true);
  const bareReason = normalizeClientIntent({ offer_reject_reason: 'no' });
  assert.equal(bareReason.offerRejectReason, false);
  assert.equal(normalized.languageSwitch, null);
  assert.equal(normalized.kbQuestion, null);
  const state = createDialogState();
  applyClientIntent(state, { wants_booking: true });
  assert.equal(clientIntentFlag(state, 'wantsBooking'), true);
  assert.equal(clientIntentFlag(state, 'wantsOperator'), false);
});

test('strips handbook ignore-message connector stubs', () => {
  const phrases = parseIgnoreMessages([
    '# ignore',
    'Customer sent you a message. However, this message type is temporarily not supported. Please use your Instagram app to read the message.',
    'Customer sent you a message. However, this message type is temporarily not supported. Please use your Facebook app to read the message.',
  ].join('\n'));
  const instagram =
    'Customer sent you a message. However, this message type is temporarily not supported. Please use your Instagram app to read the message.';
  const facebook =
    'Customer sent you a message. However, this message type is temporarily not supported. Please use your Facebook app to read the message.';
  assert.equal(isIgnoreMessage(instagram, phrases), true);
  assert.equal(isIgnoreMessage(facebook, phrases), true);
  assert.equal(stripIgnoreMessages(instagram, phrases), '');
  assert.equal(stripIgnoreMessages(`${instagram}\nHi, this David....`, phrases), 'Hi, this David....');
  assert.equal(stripIgnoreMessages('Hi, this David....', phrases), 'Hi, this David....');
  const systemPhrases = parseIgnoreMessages('System message: * is connected to an open channel');
  assert.equal(
    stripIgnoreMessages('System message: +85269160792 is connected to an open channel', systemPhrases),
    '',
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: instagram, isSystem: false, authorId: 50423 },
      },
    }),
    true,
  );
});

test('file or video in the event is detected from FILE_ID and fileId', () => {
  assert.equal(messageHasFileOrVideo({ params: { FILE_ID: ['156177'] } }), true);
  assert.equal(messageHasFileOrVideo({ params: { fileId: [156177] } }), true);
  assert.equal(messageHasFileOrVideo({ params: { fileId: '156177' } }), true);
  assert.deepEqual(messageFileIds({ params: { fileId: [156973] } }), ['156973']);
  assert.equal(messageHasFileOrVideo({ params: [] }), false);
  assert.equal(messageHasFileOrVideo({ params: { connectorMid: 'ig-1' } }), false);
  assert.equal(messageHasFileOrVideo({ text: 'I sent a photo of the room' }), false);
  assert.equal(
    debouncePartsHaveFileOrVideo([
      { event: { data: { message: { text: 'Where is this?', params: { fileId: [156177] } } } } },
      { event: { data: { message: { text: 'Whole apartment 9xxx?', params: [] } } } },
    ]),
    true,
  );
  assert.equal(
    debouncePartsHaveFileOrVideo([
      { event: { data: { message: { text: 'I sent a photo', params: [] } } } },
    ]),
    false,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: '', isSystem: false, authorId: 50423, params: { fileId: [156177] } },
      },
    }),
    true,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: '', isSystem: false, authorId: 50423, params: [] },
      },
    }),
    true,
  );
});

test('staff author is inspected before text filters', () => {
  const staffEmpty = {
    type: 'ONIMBOTV2MESSAGEADD',
    data: {
      bot: { id: 47785 },
      message: { text: '', isSystem: false, authorId: 27023, params: [] },
      user: { id: 27023, connector: false, intranetUser: true, type: 'user' },
    },
  };
  const staffWazzupLooking = {
    type: 'ONIMBOTV2MESSAGEADD',
    data: {
      bot: { id: 47785 },
      message: {
        text: '=== Исходящее сообщение, автор: WAZZUP ===\nHi',
        isSystem: false,
        authorId: 27023,
      },
      user: { id: 27023, connector: false, intranetUser: true, type: 'user' },
    },
  };
  assert.equal(shouldInspectMessageAuthor(staffEmpty), true);
  assert.equal(shouldHandleMessageEvent(staffEmpty), true);
  assert.equal(isStaffOlUser(staffEmpty.data.user), true);
  assert.equal(shouldInspectMessageAuthor(staffWazzupLooking), true);
  assert.equal(shouldHandleMessageEvent(staffWazzupLooking), false);
  assert.equal(isStaffOlUser(staffWazzupLooking.data.user), true);
  assert.equal(
    shouldInspectMessageAuthor({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 47785 },
        message: { text: 'hello', isSystem: false, authorId: 47785 },
      },
    }),
    false,
  );
});

test('staff pickup is the session operator not being this bot', () => {
  assert.equal(staffPickedOpenlineSession({ operatorId: 47785 }, 47785), false);
  assert.equal(staffPickedOpenlineSession({ operatorId: null }, 47785), false);
  assert.equal(staffPickedOpenlineSession({ operatorId: 14621 }, 47785), true);
});

test('model reply parsing and outside-kb handoff', () => {
  assert.deepEqual(
    parseModelReply('{"answer":"Rent is fixed in contract","handoff":false}'),
    { answer: 'Rent is fixed in contract', handoff: false, scenario: null },
  );
  assert.equal(parseModelReply('{"answer":"","handoff":true}').handoff, true);
  assert.equal(parseModelReply('HANDOFF').handoff, true);
  assert.equal(
    parseModelReply('{"answer":"ok","scenario":"sharing"}').scenario,
    'sharing',
  );
});
