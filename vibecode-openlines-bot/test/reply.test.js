import test from 'node:test';
import assert from 'node:assert/strict';
import {
  debouncePartsHaveFileOrVideo,
  isConnectorNonClientMessage,
  isConnectorOlUser,
  isIgnoreMessage,
  authorFlagsConclusive,
  isStaffOlUser,
  messageHasFileOrVideo,
  parseIgnoreMessages,
  parseModelReply,
  shouldHandleMessageEvent,
  shouldInspectMessageAuthor,
  staffPickedOpenlineSession,
  stripIgnoreMessages,
  userHasAuthorFlags,
  wantsBookingHandoff,
  wantsOperator,
} from '../lib/reply.js';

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

test('operator request detection', () => {
  assert.equal(wantsOperator('/operator'), true);
  assert.equal(wantsOperator('нужен оператор'), true);
  assert.equal(wantsOperator('call a human please'), true);
  assert.equal(wantsOperator('скоро направите?'), true);
  assert.equal(wantsOperator('how much is rent'), false);
  assert.equal(wantsOperator('I want an operator'), true);
  assert.equal(wantsOperator('operator?'), true);
  assert.equal(
    wantsOperator('Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request.'),
    false,
  );
  assert.equal(
    wantsOperator(
      'Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request. нужен оператор',
    ),
    true,
  );
});

test('booking handoff detection', () => {
  assert.equal(wantsBookingHandoff('хочу забронировать'), true);
  assert.equal(wantsBookingHandoff('записываюсь на просмотр'), true);
  assert.equal(wantsBookingHandoff('берём'), true);
  assert.equal(wantsBookingHandoff('ready to book'), true);
  assert.equal(wantsBookingHandoff('2 is good, can i book it ?'), true);
  assert.equal(wantsBookingHandoff('can I book this room'), true);
  assert.equal(wantsBookingHandoff('Can we visit the one in Mong Kok?'), true);
  assert.equal(wantsBookingHandoff('Can schedule a visit for these rooms ?'), true);
  assert.equal(wantsBookingHandoff('how much is rent'), false);
  assert.equal(wantsBookingHandoff('2 is good'), false);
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
