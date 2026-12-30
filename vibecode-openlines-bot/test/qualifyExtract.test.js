import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import {
  applyClientQualifyExtract,
  clientPeriodAllowed,
  clientTextHasAmount,
  extractClientQualify,
  parseQualifyExtractPayload,
  setKbQuestionConfirmTestHook,
  setQualifyExtractTestHook,
  validateClientQualifyExtract,
  confirmClientKbQuestion,
  confirmClientAllOptions,
  setAllOptionsConfirmTestHook,
  confirmClientMoreOptions,
  setMoreOptionsConfirmTestHook,
  confirmClientWantsBooking,
  setBookingConfirmTestHook,
  confirmClientWantsOperator,
  setOperatorConfirmTestHook,
  confirmClientWantsEnd,
  setEndConfirmTestHook,
  confirmClientTenantIntent,
  setTenantConfirmTestHook,
  confirmClientOfferReject,
  setOfferRejectConfirmTestHook,
  confirmClientSharingAccept,
  setSharingAcceptConfirmTestHook,
  confirmClientAffirmative,
  setAffirmativeConfirmTestHook,
  confirmClientNegative,
  setNegativeConfirmTestHook,
  confirmClientFlexAccept,
  setFlexAcceptConfirmTestHook,
  confirmClientFlexReject,
  setFlexRejectConfirmTestHook,
  confirmClientShortTermAccept,
  setShortTermAcceptConfirmTestHook,
  confirmClientOfferRejectReason,
  setOfferRejectReasonConfirmTestHook,
  confirmClientLeadIntent,
  setLeadIntentConfirmTestHook,
  confirmClientHousingRoom,
  setHousingRoomConfirmTestHook,
  confirmClientGuests,
  setGuestsConfirmTestHook,
  confirmClientWholeApartment,
  setWholeApartmentConfirmTestHook,
  confirmClientHousingBoth,
  setHousingBothConfirmTestHook,
  confirmClientQualifyRefusal,
  setQualifyRefusalConfirmTestHook,
  confirmClientGreetingOnly,
  setGreetingOnlyConfirmTestHook,
  confirmClientImageMention,
  setImageMentionConfirmTestHook,
  confirmClientAreaFlexible,
  setAreaFlexibleConfirmTestHook,
} from '../lib/qualifyExtract.js';
import { matchAreasInText, resolveHandbookArea, seedHandbooks } from '../lib/handbook.js';
import { warmTestHandbooks } from './helpers.js';
import {
  askedFieldsFromClassifyPayload,
  classifyAskedQualifyFields,
  normalizeAskedQualifyFields,
  setAskedQualifyFieldsTestHook,
} from '../lib/askedQualifyFields.js';

warmTestHandbooks();

test('CWB maps to Causeway Bay', () => {
  seedHandbooks(0, {
    areas: {
      aliases: { causeway_bay: ['Causeway Bay', 'CWB'] },
      names: ['Causeway Bay'],
    },
  });
  assert.equal(matchAreasInText('CWB, Wan Chai, Central', 0, null).includes('Causeway Bay'), true);
  warmTestHandbooks();
});

test('parseQualifyExtractPayload reads the last JSON object', () => {
  const parsed = parseQualifyExtractPayload(
    'note {"budget":1000}\n{"move_in_date":null,"budget":12000,"types":[1],"area":["JVC"]}',
  );
  assert.equal(parsed.budget, 12000);
  assert.deepEqual(parsed.types, [1]);
});

test('validate drops a budget the client did not write', () => {
  const invented = validateClientQualifyExtract('looking for a studio', {
    budget: 15000,
    budget_currency: 'HKD',
  });
  assert.equal(invented.budget, null);
  const year = validateClientQualifyExtract('I leave in 2027', { budget: 2027 });
  assert.equal(year.budget, null);
  const stated = validateClientQualifyExtract('budget 12000 HKD', {
    budget: 12000,
    budget_currency: 'AED',
  });
  assert.equal(stated.budget, 12000);
  assert.equal(stated.budgetCurrency, 'HKD');
});

test('validate keeps 15k and 1,000 usd amounts that appear in the text', () => {
  assert.equal(clientTextHasAmount('year 15k 1br', 15000), true);
  assert.equal(clientTextHasAmount('1,000 usd it can be really small', 1000), true);
  const k = validateClientQualifyExtract('year 15k 1br', { budget: 15000 });
  assert.equal(k.budget, 15000);
  const usd = validateClientQualifyExtract('1,000 usd it can be really small', {
    budget: 1000,
    budget_currency: 'HKD',
  });
  assert.equal(usd.budget, 1000);
  assert.equal(usd.budgetCurrency, 'USD');
});

test('validate keeps listing_price from extract and does not write it as budget', () => {
  const listing = validateClientQualifyExtract(
    'interested in the listing that i commented on the $8400 property 1 month deposit',
    { budget: 8400, listing_price: 8400, budget_currency: 'HKD', period_months: 1 },
  );
  assert.equal(listing.budget, null);
  assert.equal(listing.listingPrice, 8400);
  assert.equal(listing.periodMonths, null);
  const availability = validateClientQualifyExtract(
    'hi 請問你地呢個8900hkd仲有無得租？',
    { budget: null, listing_price: 8900, budget_currency: 'HKD' },
  );
  assert.equal(availability.budget, null);
  assert.equal(availability.listingPrice, 8900);
  const invented = validateClientQualifyExtract(
    'hi 請問你地呢個8900hkd仲有無得租？',
    { listing_price: 9900 },
  );
  assert.equal(invented.listingPrice, null);
  assert.equal(clientPeriodAllowed('1 month deposit', 1), false);
  assert.equal(clientPeriodAllowed('for 1 month, 1 month deposit', 1), true);
  assert.equal(clientPeriodAllowed('如果ok的話我地應該會租一年以上', 12), true);
  assert.equal(clientPeriodAllowed('around April next year', 12), false);
  const stated = validateClientQualifyExtract('budget 8400 HKD', {
    budget: 8400,
    listing_price: null,
    budget_currency: 'HKD',
  });
  assert.equal(stated.budget, 8400);
  assert.equal(stated.listingPrice, null);
  const listingFollowup = validateClientQualifyExtract(
    '9400 hkd',
    { budget: 9400, listing_price: null, budget_currency: 'HKD' },
    { previousClientText: 'How many sq ft', previousBotText: 'When do you plan to move in?' },
  );
  assert.equal(listingFollowup.listingPrice, 9400);
  assert.equal(listingFollowup.budget, null);
  const startingFrom = validateClientQualifyExtract(
    'apartments from 8,400hkd I am moving on February 13',
    { budget: 8400, listing_price: 8400, budget_currency: 'HKD' },
  );
  assert.equal(startingFrom.listingPrice, null);
  assert.equal(startingFrom.budget, null);
  const datedRoom = validateClientQualifyExtract(
    'I need a room from 20 January for 3 months under 10000 HKD',
    { budget: 10000, listing_price: null, budget_currency: 'HKD', period_months: 3 },
  );
  assert.equal(datedRoom.budget, 10000);
  assert.equal(datedRoom.listingPrice, null);
  const stayUntil = validateClientQualifyExtract(
    'I will stay until around mid May',
    { period_months: null },
    { previousDate: '21-02-2027' },
  );
  assert.equal(stayUntil.periodMonths, 3);
});

test('validate drops a stay delay and keeps a model stay length', () => {
  assert.equal(clientPeriodAllowed('in 2 months', 2), false);
  assert.equal(clientPeriodAllowed('for 3 months', 3), true);
  const delay = validateClientQualifyExtract('in 2 months', { period_months: 2 });
  assert.equal(delay.periodMonths, null);
  const stay = validateClientQualifyExtract('for 3 months', { period_months: 3 });
  assert.equal(stay.periodMonths, 3);
  const invented = validateClientQualifyExtract('for 3 months', { period_months: 6 });
  assert.equal(invented.periodMonths, null);
  const yearCn = validateClientQualifyExtract('如果ok的話我地應該會租一年以上', { period_months: 12 });
  assert.equal(yearCn.periodMonths, 12);
  const longTerm = validateClientQualifyExtract(
    'I am looking for a long-term apartment located in Central.',
    { period_months: 12 },
  );
  assert.equal(longTerm.periodMonths, 12);
  const monthsCn = validateClientQualifyExtract('租3個月', { period_months: 3 });
  assert.equal(monthsCn.periodMonths, 3);
  const dateAndStay = validateClientQualifyExtract('1月15日入住，租3個月', { period_months: 3 });
  assert.equal(dateAndStay.periodMonths, 3);
  const dateOnly = validateClientQualifyExtract('1月15日入住', { period_months: 1 });
  assert.equal(dateOnly.periodMonths, 1);
});

test('validate keeps a model district when the client mistyped the handbook name', () => {
  seedHandbooks(0, {
    areas: {
      aliases: { happy_valley: ['Happy Valley'] },
      names: ['Happy Valley', 'Causeway Bay'],
    },
  });
  assert.equal(resolveHandbookArea('Happy Vale', 0, null), 'Happy Valley');
  const typed = validateClientQualifyExtract(
    'whether they are closer to Happy Vale—those areas',
    { area: ['Happy Valley'] },
    { botId: 0, portalId: null },
  );
  assert.deepEqual(typed.area, ['Happy Valley']);
  const rawTypo = validateClientQualifyExtract(
    'Happy Vale',
    { area: ['Happy Vale'] },
    { botId: 0, portalId: null },
  );
  assert.deepEqual(rawTypo.area, ['Happy Valley']);
  const invented = validateClientQualifyExtract(
    'Happy Vale',
    { area: ['Causeway Bay'] },
    { botId: 0, portalId: null },
  );
  assert.deepEqual(invented.area, []);
  warmTestHandbooks();
});

test('validate keeps model catalog types and handbook areas named in the text', () => {
  const types = validateClientQualifyExtract('1 bedroom in JVC', {
    types: [1],
    area: ['JVC', 'Dubai Marina'],
  }, { botId: 0, portalId: null });
  assert.deepEqual(types.types, [1]);
  assert.deepEqual(types.area, ['JVC']);
  const room = validateClientQualifyExtract('想租套房', { types: [11] });
  assert.deepEqual(room.types, [11]);
  const both = validateClientQualifyExtract('Apartment and room too', {
    types: [1, 11],
    housing_both: true,
  });
  assert.equal(both.housingBoth, true);
  assert.deepEqual(both.types, []);
});

test('short_term accept does not overwrite an already saved stay', () => {
  const state = createDialogState();
  state.period = 3;
  state.extras.shortTermNoticeSent = true;
  applyClientQualifyExtract(state, {
    shortTermAccept: true,
    periodMonths: null,
  });
  assert.equal(state.period, 3);
  assert.equal(state.extras.shortTermAccepted, true);
});

test('validate keeps short_term_accept from extract', () => {
  const accept = validateClientQualifyExtract(
    'Yes I am',
    { short_term_accept: true },
    { shortTermNoticeSent: true },
  );
  assert.equal(accept.shortTermAccept, true);
  const early = validateClientQualifyExtract('Yes I am', { short_term_accept: true });
  assert.equal(early.shortTermAccept, false);
  const invent = validateClientQualifyExtract(
    'I can increase my budget',
    { short_term_accept: false },
    { shortTermNoticeSent: true },
  );
  assert.equal(invent.shortTermAccept, false);
});

test('validate keeps a stay-range period even when the model leaves it empty', () => {
  const range = validateClientQualifyExtract(
    'We are planning to be in HK from 26th of Dec to Jan 4th',
    { period_months: null },
  );
  assert.ok(Number(range.periodMonths) > 0 && Number(range.periodMonths) < 1);
});

test('validate keeps model residents and guests', () => {
  const family = validateClientQualifyExtract('2 adults+ 1 child', {
    residents: 'family',
    guests: 3,
  });
  assert.equal(family.residents, 'family');
  assert.equal(family.guests, 3);
  const couple = validateClientQualifyExtract('我地兩個人', {
    residents: 'couple',
    guests: 2,
  });
  assert.equal(couple.residents, 'couple');
  assert.equal(couple.guests, 2);
  const inventedGuests = validateClientQualifyExtract('budget 12000', {
    guests: 21,
  });
  assert.equal(inventedGuests.guests, null);
});

test('rental dialog does not switch to non_target from a later extract', () => {
  const state = createDialogState();
  state.routingMoveInDate = '15-01-2027';
  state.period = 6;
  state.budget = 7800;
  state.extras.leadIntent = 'rental';
  applyClientQualifyExtract(state, validateClientQualifyExtract('Are you on Whatsapp?', {
    lead_intent: 'non_target',
  }));
  assert.equal(state.extras.leadIntent, 'rental');
});

test('first extract keeps non_target when the same message also names stay slots', () => {
  const state = createDialogState();
  applyClientQualifyExtract(state, validateClientQualifyExtract(
    'Hi! I am planning to visit Hong Kong in early March, and I would be happy to collaborate with you!',
    {
      lead_intent: 'non_target',
      period_months: 0.25,
      whole_apartment: true,
    },
  ));
  assert.equal(state.extras.leadIntent, 'non_target');
  assert.equal(state.period, 0.25);
});

test('whole apartment after shown rooms declines a second sharing offer', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.extras.oobRoomsOffered = true;
  applyClientQualifyExtract(state, validateClientQualifyExtract('I only want an apartment, not a room', {
    whole_apartment: true,
    housing_room: false,
    housing_both: false,
  }));
  assert.equal(state.apartmentType, 'apartment');
  assert.equal(state.extras.oobSharingDeclined, true);
});

test('confirmed whole apartment keeps already saved apartment types', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  applyClientQualifyExtract(state, validateClientQualifyExtract('I only want an apartment, not a room', {
    whole_apartment: true,
    housing_room: false,
    housing_both: false,
  }));
  assert.deepEqual(state.types, [0, 1, 2, 3]);
});

test('a private-options question does not decline sharing or clear types', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  state.extras.oobRoomsOffered = true;
  applyClientQualifyExtract(state, validateClientQualifyExtract('There won\'t be any private options within 10k?', {
    whole_apartment: false,
    housing_room: false,
    housing_both: false,
  }));
  assert.deepEqual(state.types, [0, 1, 2, 3]);
  assert.equal(state.extras.oobSharingDeclined, undefined);
});

test('null extract does not clear a saved budget or period', () => {
  const state = createDialogState();
  state.budget = 12000;
  state.period = 3;
  applyClientQualifyExtract(state, validateClientQualifyExtract('still looking', {
    budget: null,
    period_months: null,
  }));
  assert.equal(state.budget, 12000);
  assert.equal(state.period, 3);
});

test('hydrate does not fill budget period type or area from regex', () => {
  const state = createDialogState();
  hydrateStateFromText(state, '1 bedroom for 3 months budget 12000 HKD in JVC');
  assert.equal(state.budget, null);
  assert.equal(state.period, null);
  assert.deepEqual(state.types, []);
  assert.deepEqual(state.area, []);
});

test('usd budget converts after a validated extract', () => {
  const state = createDialogState();
  state.extras.currency = 'HKD';
  applyClientQualifyExtract(
    state,
    validateClientQualifyExtract('1,000 usd it can be really small', {
      budget: 1000,
      budget_currency: 'USD',
    }),
  );
  assert.equal(state.budget, 7800);
});

test('qualify hook still finalizes the move-in date', async () => {
  setQualifyExtractTestHook(() => ({
    move_in_date: '2027-01-25',
    budget: 999999,
    period_months: 9,
    types: [3],
    area: ['Nowhere'],
  }));
  const hit = await extractClientQualify({
    apiKey: 'test',
    model: 'test',
    text: 'around Christmas',
  });
  assert.equal(hit.moveInDate, '25-01-2027');
  assert.equal(hit.budget, null);
  assert.equal(hit.listingPrice, null);
  assert.equal(hit.periodMonths, 9);
  assert.deepEqual(hit.types, [3]);
  assert.deepEqual(hit.area, []);
  setQualifyExtractTestHook(null);
});

test('asked qualify fields keep only known names from the model', async () => {
  assert.deepEqual(
    normalizeAskedQualifyFields(['move_in', 'area', 'period', 'move_in', 'budget']),
    ['move_in', 'area', 'period', 'budget'],
  );
  assert.deepEqual(askedFieldsFromClassifyPayload({ asked_fields: false }), []);
  assert.deepEqual(normalizeAskedQualifyFields({ asked_fields: false, showed_catalog: true }), []);
  setAskedQualifyFieldsTestHook(() => ({ asked_fields: ['move_in', 'stay', 'type'] }));
  const classified = await classifyAskedQualifyFields({
    apiKey: 'test',
    model: 'test',
    text: 'When do you want to arrive?',
  });
  assert.deepEqual(classified.fields, ['move_in', 'type']);
  setAskedQualifyFieldsTestHook(() => ({ asked_fields: false, showed_catalog: true }));
  const catalogReply = await classifyAskedQualifyFields({
    apiKey: 'test',
    model: 'test',
    text: 'Here are the options. How do they look?',
  });
  assert.deepEqual(catalogReply.fields, []);
  setAskedQualifyFieldsTestHook(null);
});

test('shared-room question after an apartment offer does not switch type to room', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.types = [0];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  applyClientQualifyExtract(state, validateClientQualifyExtract('This is shared living room and bathrr?', {
    housing_room: true,
    sharing_accept: false,
  }));
  assert.equal(state.apartmentType, 'apartment');
  assert.deepEqual(state.types, [0]);
});

test('kb question confirm keeps only a matching knowledge question', async () => {
  setKbQuestionConfirmTestHook(() => ({ kb_question: null, states_own_stay: false }));
  const bathroom = await confirmClientKbQuestion({
    apiKey: 'test',
    model: 'test',
    text: 'May I check if the bathroom is private or shared?',
  });
  assert.equal(bathroom.kbQuestion, null);
  setKbQuestionConfirmTestHook(() => ({ kb_question: 'long_stay', states_own_stay: false }));
  const stay = await confirmClientKbQuestion({
    apiKey: 'test',
    model: 'test',
    text: '可以長租嗎',
  });
  assert.equal(stay.kbQuestion, 'long_stay');
  assert.equal(stay.statesOwnStay, false);
  setKbQuestionConfirmTestHook(null);
});

test('all options confirm keeps only a request to see every listing', async () => {
  setAllOptionsConfirmTestHook(() => ({ all_options: false }));
  const review = await confirmClientAllOptions({
    apiKey: 'test',
    model: 'test',
    text: 'Will check all',
  });
  assert.equal(review.allOptions, false);
  setAllOptionsConfirmTestHook(() => ({ all_options: true }));
  const ask = await confirmClientAllOptions({
    apiKey: 'test',
    model: 'test',
    text: 'Show me all available options',
  });
  assert.equal(ask.allOptions, true);
  setAllOptionsConfirmTestHook(null);
});

test('more options confirm keeps only a request for the next listings', async () => {
  setMoreOptionsConfirmTestHook(() => ({ more_options: false }));
  const budgetAsk = await confirmClientMoreOptions({
    apiKey: 'test',
    model: 'test',
    text: 'There won\'t be any private options within 10k?',
  });
  assert.equal(budgetAsk.moreOptions, false);
  setMoreOptionsConfirmTestHook(() => ({ more_options: true }));
  const more = await confirmClientMoreOptions({
    apiKey: 'test',
    model: 'test',
    text: 'Can you send more options?',
  });
  assert.equal(more.moreOptions, true);
  setMoreOptionsConfirmTestHook(null);
});

test('booking confirm keeps only a viewing or booking request', async () => {
  setBookingConfirmTestHook(() => ({ wants_booking: false }));
  const interest = await confirmClientWantsBooking({
    apiKey: 'test',
    model: 'test',
    text: 'Interested in unit 42.2',
  });
  assert.equal(interest.wantsBooking, false);
  const wantUnit = await confirmClientWantsBooking({
    apiKey: 'test',
    model: 'test',
    text: 'I want unit 42.2 from 15 May 2027 for 5 months',
  });
  assert.equal(wantUnit.wantsBooking, false);
  const quotedViewing = await confirmClientWantsBooking({
    apiKey: 'test',
    model: 'test',
    text: '>>In the meantime, our support team is working on the issue and will confirm a date and time to fix it shortly. Would it be possible for us to come by for two quick viewings: today at 4:30 pm and tomorrow at 3:00 pm?\nToday is not possible. Let\'s do another day',
  });
  assert.equal(quotedViewing.wantsBooking, false);
  setBookingConfirmTestHook(() => ({ wants_booking: true }));
  const book = await confirmClientWantsBooking({
    apiKey: 'test',
    model: 'test',
    text: 'Can I book this unit?',
  });
  assert.equal(book.wantsBooking, true);
  setBookingConfirmTestHook(null);
});

test('operator confirm keeps only a request for a human', async () => {
  setOperatorConfirmTestHook(() => ({ wants_operator: false }));
  const interest = await confirmClientWantsOperator({
    apiKey: 'test',
    model: 'test',
    text: 'Interested in unit 42.2',
  });
  assert.equal(interest.wantsOperator, false);
  setOperatorConfirmTestHook(() => ({ wants_operator: true }));
  const manager = await confirmClientWantsOperator({
    apiKey: 'test',
    model: 'test',
    text: 'Can I speak to a manager?',
  });
  assert.equal(manager.wantsOperator, true);
  setOperatorConfirmTestHook(null);
});

test('end confirm rejects look-first thanks and keeps a close', async () => {
  setEndConfirmTestHook(() => ({ wants_end: false }));
  const look = await confirmClientWantsEnd({
    apiKey: 'test',
    model: 'test',
    text: 'I see, I will have a look first thanks',
  });
  assert.equal(look.wantsEnd, false);
  setEndConfirmTestHook(() => ({ wants_end: true }));
  const close = await confirmClientWantsEnd({
    apiKey: 'test',
    model: 'test',
    text: 'no need then, it is too high and out of my budget, thank you',
  });
  assert.equal(close.wantsEnd, true);
  setEndConfirmTestHook(null);
});

test('tenant confirm rejects quoted support text', async () => {
  setTenantConfirmTestHook(() => ({ tenant: false }));
  const quoted = await confirmClientTenantIntent({
    apiKey: 'test',
    model: 'test',
    text: '>>In the meantime, our support team is working on the issue and will confirm a date and time to fix it shortly. Would it be possible for us to come by for two quick viewings: today at 4:30 pm and tomorrow at 3:00 pm?\nToday is not possible. Let\'s do another day',
  });
  assert.equal(quoted.tenant, false);
  setTenantConfirmTestHook(() => ({ tenant: true }));
  const resident = await confirmClientTenantIntent({
    apiKey: 'test',
    model: 'test',
    text: 'I already live in your apartment, the tap is leaking',
  });
  assert.equal(resident.tenant, true);
  setTenantConfirmTestHook(null);
});

test('offer reject confirm keeps only a refusal of shown options', async () => {
  setOfferRejectConfirmTestHook(() => ({ offer_reject: false }));
  const price = await confirmClientOfferReject({
    apiKey: 'test',
    model: 'test',
    text: '$22000 per month? 23900??',
  });
  assert.equal(price.offerReject, false);
  const budgetAsk = await confirmClientOfferReject({
    apiKey: 'test',
    model: 'test',
    text: 'There won\'t be any private options within 10k?',
  });
  assert.equal(budgetAsk.offerReject, false);
  setOfferRejectConfirmTestHook(() => ({ offer_reject: true }));
  const reject = await confirmClientOfferReject({
    apiKey: 'test',
    model: 'test',
    text: 'No, these do not suit me, show other options',
  });
  assert.equal(reject.offerReject, true);
  setOfferRejectConfirmTestHook(null);
});

test('sharing accept confirm rejects a bathroom question', async () => {
  setSharingAcceptConfirmTestHook(() => ({ sharing_accept: false }));
  const bathroom = await confirmClientSharingAccept({
    apiKey: 'test',
    model: 'test',
    text: 'This is shared living room and bathrr?',
  });
  assert.equal(bathroom.sharingAccept, false);
  setSharingAcceptConfirmTestHook(() => ({ sharing_accept: true }));
  const room = await confirmClientSharingAccept({
    apiKey: 'test',
    model: 'test',
    text: 'Ok, a room in a shared apartment is fine',
  });
  assert.equal(room.sharingAccept, true);
  setSharingAcceptConfirmTestHook(null);
});

test('affirmative confirm keeps only agreement with the previous question', async () => {
  setAffirmativeConfirmTestHook(() => ({ affirmative: false }));
  const budget = await confirmClientAffirmative({
    apiKey: 'test',
    model: 'test',
    text: 'What is your monthly budget?',
  });
  assert.equal(budget.affirmative, false);
  setAffirmativeConfirmTestHook(() => ({ affirmative: true }));
  const yes = await confirmClientAffirmative({
    apiKey: 'test',
    model: 'test',
    text: 'Yes I am',
  });
  assert.equal(yes.affirmative, true);
  setAffirmativeConfirmTestHook(null);
});

test('negative confirm keeps only a refusal of the previous question', async () => {
  setNegativeConfirmTestHook(() => ({ negative: false }));
  const price = await confirmClientNegative({
    apiKey: 'test',
    model: 'test',
    text: '$22000 per month?',
  });
  assert.equal(price.negative, false);
  setNegativeConfirmTestHook(() => ({ negative: true }));
  const no = await confirmClientNegative({
    apiKey: 'test',
    model: 'test',
    text: 'No, I cannot move in earlier',
  });
  assert.equal(no.negative, true);
  setNegativeConfirmTestHook(null);
});

test('flex confirms keep only agreement or refusal of a shown alternative', async () => {
  setFlexAcceptConfirmTestHook(() => ({ flex_accept: false }));
  const ask = await confirmClientFlexAccept({
    apiKey: 'test',
    model: 'test',
    text: 'How much is this one?',
  });
  assert.equal(ask.flexAccept, false);
  setFlexAcceptConfirmTestHook(() => ({ flex_accept: true }));
  const accept = await confirmClientFlexAccept({
    apiKey: 'test',
    model: 'test',
    text: 'Yes, that stay works',
  });
  assert.equal(accept.flexAccept, true);
  setFlexAcceptConfirmTestHook(null);
  setFlexRejectConfirmTestHook(() => ({ flex_reject: false }));
  const dateAsk = await confirmClientFlexReject({
    apiKey: 'test',
    model: 'test',
    text: 'Is this available in January?',
  });
  assert.equal(dateAsk.flexReject, false);
  setFlexRejectConfirmTestHook(() => ({ flex_reject: true }));
  const reject = await confirmClientFlexReject({
    apiKey: 'test',
    model: 'test',
    text: 'No, I cannot stay that long',
  });
  assert.equal(reject.flexReject, true);
  setFlexRejectConfirmTestHook(null);
});

test('short term accept confirm keeps only agreement to 30 days', async () => {
  setShortTermAcceptConfirmTestHook(() => ({ short_term_accept: false }));
  const weeks = await confirmClientShortTermAccept({
    apiKey: 'test',
    model: 'test',
    text: 'I still need 2 weeks',
  });
  assert.equal(weeks.shortTermAccept, false);
  setShortTermAcceptConfirmTestHook(() => ({ short_term_accept: true }));
  const yes = await confirmClientShortTermAccept({
    apiKey: 'test',
    model: 'test',
    text: 'Yes I am',
  });
  assert.equal(yes.shortTermAccept, true);
  setShortTermAcceptConfirmTestHook(null);
});

test('qualify extract accepts a named offer reject reason string', () => {
  const named = validateClientQualifyExtract('I do not like these places', {
    offer_reject: true,
    offer_reject_reason: 'area',
  });
  assert.equal(named.clientIntent.offerReject, true);
  assert.equal(named.clientIntent.offerRejectReason, true);
});

test('offer reject reason confirm keeps only a named refusal reason', async () => {
  setOfferRejectReasonConfirmTestHook(() => ({ offer_reject_reason: false }));
  const bare = await confirmClientOfferRejectReason({
    apiKey: 'test',
    model: 'test',
    text: 'No',
  });
  assert.equal(bare.offerRejectReason, false);
  setOfferRejectReasonConfirmTestHook(() => ({ offer_reject_reason: true }));
  const named = await confirmClientOfferRejectReason({
    apiKey: 'test',
    model: 'test',
    text: 'Too expensive, show cheaper rooms',
  });
  assert.equal(named.offerRejectReason, true);
  setOfferRejectReasonConfirmTestHook(null);
});

test('lead intent confirm keeps recruiting only when the message is a job request', async () => {
  setLeadIntentConfirmTestHook(() => ({ lead_intent: 'rental' }));
  const rental = await confirmClientLeadIntent({
    apiKey: 'test',
    model: 'test',
    text: 'Need a studio from January',
    claimed: 'recruiting',
  });
  assert.equal(rental.leadIntent, 'rental');
  setLeadIntentConfirmTestHook(() => ({ lead_intent: 'recruiting' }));
  const job = await confirmClientLeadIntent({
    apiKey: 'test',
    model: 'test',
    text: 'Can I apply for a job with you?',
    claimed: 'recruiting',
  });
  assert.equal(job.leadIntent, 'recruiting');
  setLeadIntentConfirmTestHook(null);
});

test('housing both confirm rejects an apartments-or-rooms availability question', async () => {
  setHousingBothConfirmTestHook(() => ({ housing_both: false }));
  const question = await confirmClientHousingBoth({
    apiKey: 'test',
    model: 'test',
    text: 'Are there full apartments available or just rooms?',
  });
  assert.equal(question.housingBoth, false);
  setHousingBothConfirmTestHook(() => ({ housing_both: false }));
  const priceAsk = await confirmClientHousingBoth({
    apiKey: 'test',
    model: 'test',
    text: 'How much for room? And how much for apartment?',
  });
  assert.equal(priceAsk.housingBoth, false);
  setHousingBothConfirmTestHook(() => ({ housing_both: true }));
  const want = await confirmClientHousingBoth({
    apiKey: 'test',
    model: 'test',
    text: 'Apartment and room too',
  });
  assert.equal(want.housingBoth, true);
  setHousingBothConfirmTestHook(null);
});

test('whole apartment confirm rejects a private-options budget question', async () => {
  setWholeApartmentConfirmTestHook(() => ({ whole_apartment: false }));
  const question = await confirmClientWholeApartment({
    apiKey: 'test',
    model: 'test',
    text: 'There won\'t be any private options within 10k?',
  });
  assert.equal(question.wholeApartment, false);
  setWholeApartmentConfirmTestHook(() => ({ whole_apartment: true }));
  const want = await confirmClientWholeApartment({
    apiKey: 'test',
    model: 'test',
    text: 'I only want an apartment, not a room',
  });
  assert.equal(want.wholeApartment, true);
  setWholeApartmentConfirmTestHook(null);
});

test('qualify refusal confirm keeps only a refusal to name a missing field', async () => {
  setQualifyRefusalConfirmTestHook(() => ({ qualify_refusal: false }));
  const vague = await confirmClientQualifyRefusal({
    apiKey: 'test',
    model: 'test',
    text: 'I do not know the exact date yet',
  });
  assert.equal(vague.qualifyRefusal, false);
  setQualifyRefusalConfirmTestHook(() => ({ qualify_refusal: true }));
  const refuse = await confirmClientQualifyRefusal({
    apiKey: 'test',
    model: 'test',
    text: 'I will not say my budget',
  });
  assert.equal(refuse.qualifyRefusal, true);
  setQualifyRefusalConfirmTestHook(null);
});

test('greeting only confirm keeps only a bare greeting', async () => {
  setGreetingOnlyConfirmTestHook(() => ({ greeting_only: false }));
  const rental = await confirmClientGreetingOnly({
    apiKey: 'test',
    model: 'test',
    text: 'Hi, I need a studio',
  });
  assert.equal(rental.greetingOnly, false);
  setGreetingOnlyConfirmTestHook(() => ({ greeting_only: true }));
  const hi = await confirmClientGreetingOnly({
    apiKey: 'test',
    model: 'test',
    text: 'Hello',
  });
  assert.equal(hi.greetingOnly, true);
  setGreetingOnlyConfirmTestHook(null);
});

test('image mention confirm keeps only a sent-photo claim', async () => {
  setImageMentionConfirmTestHook(() => ({ image_mention: false }));
  const ask = await confirmClientImageMention({
    apiKey: 'test',
    model: 'test',
    text: 'Can you send a picture of the room?',
  });
  assert.equal(ask.imageMention, false);
  setImageMentionConfirmTestHook(() => ({ image_mention: true }));
  const sent = await confirmClientImageMention({
    apiKey: 'test',
    model: 'test',
    text: 'I already sent a photo',
  });
  assert.equal(sent.imageMention, true);
  setImageMentionConfirmTestHook(null);
});

test('area flexible confirm keeps only any-area or change-area', async () => {
  setAreaFlexibleConfirmTestHook(() => ({ area_flexible: false }));
  const named = await confirmClientAreaFlexible({
    apiKey: 'test',
    model: 'test',
    text: 'Is this in Central?',
  });
  assert.equal(named.areaFlexible, false);
  setAreaFlexibleConfirmTestHook(() => ({ area_flexible: true }));
  const any = await confirmClientAreaFlexible({
    apiKey: 'test',
    model: 'test',
    text: 'Any area is fine',
  });
  assert.equal(any.areaFlexible, true);
  setAreaFlexibleConfirmTestHook(null);
});

test('guests confirm keeps only people of the requested stay', async () => {
  setGuestsConfirmTestHook(() => ({ guests: 1 }));
  const later = await confirmClientGuests({
    apiKey: 'test',
    model: 'test',
    text: 'I will stay first, my family arrives after I leave',
    claimed: 3,
  });
  assert.equal(later.guests, 1);
  setGuestsConfirmTestHook(() => ({ guests: 2 }));
  const couple = await confirmClientGuests({
    apiKey: 'test',
    model: 'test',
    text: 'My friend and I are looking for a room',
    claimed: 2,
  });
  assert.equal(couple.guests, 2);
  setGuestsConfirmTestHook(null);
});

test('housing room confirm rejects a shared-room question', async () => {
  setHousingRoomConfirmTestHook(() => ({ housing_room: false }));
  const question = await confirmClientHousingRoom({
    apiKey: 'test',
    model: 'test',
    text: 'Is it shared room?',
  });
  assert.equal(question.housingRoom, false);
  setHousingRoomConfirmTestHook(() => ({ housing_room: true }));
  const want = await confirmClientHousingRoom({
    apiKey: 'test',
    model: 'test',
    text: 'I need a single room',
  });
  assert.equal(want.housingRoom, true);
  setHousingRoomConfirmTestHook(null);
});
