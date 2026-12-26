import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBitrixDealCardPreview, ensureDeal } from '../lib/crm.js';
import { seedHandbooks } from '../lib/handbook.js';
import { createDialogState } from '../lib/state.js';
import { crmApartmentTypeKey } from '../lib/types.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();
seedHandbooks(2, {
  crm: {
    category: {
      target: 'Target',
      short_term: 'Short-term',
      no_information: 'No information',
      supertarget: 'Supertarget',
    },
    chatStatus: { connected: 'Connected', not_connected: 'Not connected' },
    apartmentType: { studio: 'Studio', room: 'Room' },
    residents: { alone: 'Alone' },
    stayDuration: { '1_month': '1 month', '2-3_months': '2-3 month' },
    planningToMove: { urgent: 'Urgent', within_two_weeks: 'Within two weeks' },
    budgetRanges: [[0, 19999, '15000-19999'], [20000, 999999, '20000+']],
    budgetUnlimitedLabel: '20000+',
    budgetUnknownLabel: 'No information',
  },
  areas: { aliases: {}, names: [] },
});

test('bitrix deal card preview maps dialog state to handbook labels', async () => {
  const state = createDialogState();
  state.extras.botDbId = 2;
  state.extras.sandbox = true;
  state.extras.botChatStatus = 'connected';
  state.statusConnected = true;
  state.category = 'target';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'studio';
  const today = new Date();
  const todayDd = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  state.routingMoveInDate = todayDd;
  state.savedMoveInDate = todayDd;
  state.extras.days_to_checkin = 0;

  const card = await buildBitrixDealCardPreview(state);
  assert.equal(card.sandbox, true);
  assert.equal(card.would_write_to_bitrix, false);
  assert.equal(card.card['OL Bot Lead Category'], 'Target');
  assert.equal(card.card['OL Bot Chat Status'], 'Connected');
  assert.equal(card.card['OL Bot Budget'], '20000+');
  assert.equal(card.card['OL Bot Stay Duration'], '1 month');
  assert.equal(card.card['OL Bot Planning To Move'], 'Urgent');
  assert.equal(card.card['OL Bot Move-in Date'], todayIso);
  assert.equal(card.card['OL Bot Apartment Type'], 'Studio');
  assert.match(card.display, /OL Bot Lead Category: Target/);
  assert.match(card.display, /OL Bot Budget: 20000\+/);

  state.apartmentType = 'single_room';
  const roomCard = await buildBitrixDealCardPreview(state);
  assert.equal(roomCard.card['OL Bot Apartment Type'], 'Room');

  state.apartmentType = 'apartment';
  const apartmentCard = await buildBitrixDealCardPreview(state);
  assert.equal(apartmentCard.card['OL Bot Apartment Type'], undefined);
  assert.equal(apartmentCard.card['OL Bot Budget'], '20000+');
});

test('generic apartment has no CRM apartment type enum', () => {
  assert.equal(crmApartmentTypeKey('apartment'), null);
  assert.equal(crmApartmentTypeKey('studio'), 'studio');
  assert.equal(crmApartmentTypeKey('1_bedroom'), '1_bedroom');
  assert.equal(crmApartmentTypeKey('single_room'), 'room');
  assert.equal(crmApartmentTypeKey('ensuite_room'), 'room');
});

test('ensureDeal never creates a missing open-line deal', async () => {
  const state = createDialogState();
  state.extras.sandbox = false;
  state.extras.crmEnabled = true;
  await assert.rejects(() => ensureDeal(state), /Open line deal missing/);
  state.dealId = '29595';
  assert.equal(await ensureDeal(state), '29595');
});
