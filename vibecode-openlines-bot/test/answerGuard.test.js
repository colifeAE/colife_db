import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectKnownFieldReask,
  explicitLanguageSwitch,
  guardMakeAnswer,
  ensureCatalogOfferCaption,
  catalogOfferCaptionKind,
  isLanguageMismatch,
  nonTargetTurnShouldLeave,
  nextMissingQualifyNoticeKey,
  nextUnrepeatedQualifyNoticeKey,
  unansweredQualifyFlexDue,
  repeatedUnansweredQualifyFields,
  qualifyRefusalDue,
  looksLikeQualifyRefusal,
  nextOobTypeDown,
  oobApartmentLadderExhausted,
  oobCloseDue,
  oobLeaveGate,
  oobSharingAskDue,
  sharingLeaveGate,
  unitFitLeaveGate,
} from '../lib/answerGuard.js';
import { createDialogState } from '../lib/state.js';
import { applyClientQualifyExtract, validateClientQualifyExtract } from '../lib/qualifyExtract.js';
import { executeTool } from '../lib/tools.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { emptySearchSafetyReply } from '../lib/bot.js';
import { setAskedQualifyFieldsTestHook } from '../lib/askedQualifyFields.js';
import { askedQualifyFieldsTestStandIn, installAskedQualifyFieldsTestHook, warmTestHandbooks } from './helpers.js';

warmTestHandbooks();
installAskedQualifyFieldsTestHook();

test('nextOobTypeDown walks 3→2→1→studio', () => {
  assert.equal(nextOobTypeDown([3]), 2);
  assert.equal(nextOobTypeDown([2]), 1);
  assert.equal(nextOobTypeDown([1]), 0);
  assert.equal(nextOobTypeDown([0]), null);
  assert.equal(nextOobTypeDown([10]), null);
});

test('offer reject is read from classified client intent', async () => {
  const { applyClientIntent, clientIntentFlag } = await import('../lib/clientIntent.js');
  const state = createDialogState();
  applyClientIntent(state, { offer_reject: true });
  assert.equal(clientIntentFlag(state, 'offerReject'), true);
  applyClientIntent(state, { wants_operator: true, offer_reject: true });
  assert.equal(clientIntentFlag(state, 'offerReject'), false);
});

test('offer reject reason is read from classified client intent', async () => {
  const { applyClientIntent, clientIntentFlag } = await import('../lib/clientIntent.js');
  const state = createDialogState();
  applyClientIntent(state, { offer_reject: true, offer_reject_reason: false });
  assert.equal(clientIntentFlag(state, 'offerRejectReason'), false);
  applyClientIntent(state, { offer_reject: true, offer_reject_reason: true });
  assert.equal(clientIntentFlag(state, 'offerRejectReason'), true);
  applyClientIntent(state, { offer_reject: true, offer_reject_reason: 'type' });
  assert.equal(clientIntentFlag(state, 'offerRejectReason'), true);
});

test('budget flex increase is not treated as reask of known budget', async () => {
  const state = createDialogState();
  state.budget = 15000;
  state.period = 5;
  assert.equal(
    await detectKnownFieldReask(state, 'Would you like to increase your budget to see more options?'),
    null,
  );
  assert.equal(await detectKnownFieldReask(state, 'What is your monthly budget?'), 'budget');
});

test('guardMakeAnswer blocks re-ask of known period/budget', async () => {
  const state = createDialogState();
  state.period = 5;
  state.budget = 12000;
  state.routingMoveInDate = '15-02-2027';
  assert.equal(await detectKnownFieldReask(state, 'How long are you planning to stay?'), 'period');
  assert.equal(await detectKnownFieldReask(state, 'What is your monthly budget?'), 'budget');
  assert.equal(await detectKnownFieldReask(state, 'When would you like to check in?'), 'move_in');
  assert.equal(
    await detectKnownFieldReask(state, 'Could you please specify the exact date in February you plan to move in?'),
    'move_in',
  );
  state.types = [1];
  state.apartmentType = '1_bedroom';
  assert.equal(await detectKnownFieldReask(state, 'Какой тип жилья вам нужен?'), 'type');
  const blocked = await guardMakeAnswer(state, 'How long are you planning to stay?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'reask_known_field');
  assert.match(blocked.agentInstruction, /Keep answering the client's question/);
});

test('guardMakeAnswer allows offer feedback question after a shown reject', async () => {
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  const state = createDialogState();
  state.period = 6;
  state.budget = 14000;
  state.routingMoveInDate = '03-01-2027';
  state.types = [0, 1, 2, 3];
  state.apartmentType = 'apartment';
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  applyClientIntent(state, { offer_reject: true, offer_reject_reason: false });
  state.extras.awaitingOfferFeedback = true;
  setAskedQualifyFieldsTestHook(() => ({ asked_fields: ['area', 'budget', 'type'] }));
  const allowed = await guardMakeAnswer(
    state,
    'What doesn’t work for you in this option — the area, the price, or something else?',
    {},
  );
  installAskedQualifyFieldsTestHook();
  assert.equal(allowed.ok, true);
});

test('guardMakeAnswer blocks catalog offer before budget', async () => {
  const state = createDialogState();
  state.period = 3;
  state.types = [0];
  state.routingMoveInDate = '15-02-2027';
  const blocked = await guardMakeAnswer(
    state,
    'Вот подходящий вариант: [url=https://colife.hk/tproduct/1]Studio[/url] за 22900. Подходит?',
    {},
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'budget_required_before_offer');
  state.budget = 25000;
  assert.equal(
    (await guardMakeAnswer(
      state,
      'Вот подходящий вариант: [url=https://colife.hk/tproduct/1]Studio[/url] за 22900. Подходит?',
      { searchedThisTurn: true, lastSearchCount: 1 },
    )).ok,
    true,
  );
});

test('missing stay blocks asking type or budget first', async () => {
  const state = createDialogState();
  state.routingMoveInDate = '31-12-2026';
  const blocked = await guardMakeAnswer(
    state,
    'What type of accommodation are you looking for, and what is your monthly budget?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'period_required');
  const asked = await guardMakeAnswer(
    state,
    'How long are you planning to stay, and what type of accommodation do you need?',
  );
  assert.equal(asked.ok, true);
  state.period = 3;
  const skipType = await guardMakeAnswer(state, 'What is your monthly budget?');
  assert.equal(skipType.ok, false);
  assert.equal(skipType.error, 'type_required');
});

test('booked claim is blocked when the client named only a listing price', async () => {
  const state = createDialogState();
  state.transcript = ['User: interested in the $8400 property'];
  const blocked = await guardMakeAnswer(
    state,
    'That specific unit is already booked. When are you planning to move in?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'invented_unit_status');
});

test('not-found claim is blocked when the client named no unit or catalog link', async () => {
  const state = createDialogState();
  state.transcript = ['User: More info please Is it shared room?'];
  const blocked = await guardMakeAnswer(
    state,
    'I couldn\'t find that specific property in our catalog. When are you planning to move in and for how long?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'invented_unit_status');
});

test('out of budget offer may say the requested type does not fit after search hits', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.routingMoveInDate = '31-01-2027';
  state.savedMoveInDate = '31-01-2027';
  state.period = 12;
  state.budget = 10000;
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  const link = 'https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central';
  const allowed = await guardMakeAnswer(
    state,
    `Nothing matched the requested type in this budget. Studio 22500 HKD ${link}. Does this option work?`,
    {
      searchedThisTurn: true,
      lastSearchCount: 1,
      lastSearchLinks: [link],
      lastSearchResult: { apartments: [{ apartment: { apartmentId: 950566345633, link } }] },
    },
  );
  assert.equal(allowed.ok, true);
});

test('shown catalog budget question must quote the shown prices', async () => {
  setApartmentsCache([
    {
      uid: '950566345633',
      apartmentId: 950566345633,
      title: 'Studio, Kam Hei Mansion, Central',
      link: 'https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central',
      type: 'Studio',
      price: 22500,
      priceVariants: [{ period: '12 months', price: '22500' }],
    },
  ], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.budget = 10000;
  state.period = 12;
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '31-01-2027';
  state.savedMoveInDate = '31-01-2027';
  state.shownLinks = ['https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central'];
  state.extras.shownCatalogPriceAskedThisTurn = true;
  const blocked = await guardMakeAnswer(
    state,
    'I can offer more expensive options for private apartments. Would you like to see more?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'shown_catalog_price_required');
  const quoted = await guardMakeAnswer(
    state,
    'The studio already shown is 22500 HKD. Your budget is 10000 HKD. Does this option work?',
  );
  assert.equal(quoted.ok, true);
});

test('missing move-in blocks asking stay or budget first', async () => {
  const state = createDialogState();
  const blocked = await guardMakeAnswer(
    state,
    'How long do you plan to stay and what is your monthly budget?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'move_in_required');
  const asked = await guardMakeAnswer(
    state,
    'When exactly in late February are you planning to move in, and for how long?',
  );
  assert.equal(asked.ok, true);
  const yueState = createDialogState();
  yueState.language = 'yue';
  const yue = await guardMakeAnswer(yueState, '請問你計劃幾時入住，租幾耐？');
  assert.equal(yue.ok, true);
  const skippedDay = await guardMakeAnswer(
    state,
    'To show you the best options, could you please specify your preferred housing type and your monthly budget?',
  );
  assert.equal(skippedDay.ok, false);
  assert.equal(skippedDay.error, 'move_in_required');
  state.budget = 14000;
  state.period = 6;
  const catalog = await guardMakeAnswer(
    state,
    'Here are the available options: https://colife.hk/catalog/tproduct/1',
  );
  assert.equal(catalog.ok, false);
  assert.equal(catalog.error, 'move_in_required');
});

test('nextMissingQualifyNoticeKey never re-asks known fields', () => {
  const state = createDialogState();
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_move_in');
  state.routingMoveInDate = '20-01-2027';
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_period');
  state.period = 3;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_type');
  state.types = [1];
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_budget');
  state.budget = 15000;
  assert.equal(nextMissingQualifyNoticeKey(state), 'continue_known');
});

test('reask blocks residents/unit/area when already known', async () => {
  const state = createDialogState();
  state.residents = 'couple';
  state.unitNumber = '72.1';
  state.area = ['Jordan'];
  assert.equal(await detectKnownFieldReask(state, 'Сколько человек будет проживать?'), 'residents');
  assert.equal(await detectKnownFieldReask(state, 'Какой номер юнита вас интересует?'), 'unit');
  assert.equal(await detectKnownFieldReask(state, 'Какой район вам нужен?'), 'area');
});

test('guardMakeAnswer requires links after search and fixes plural for N=1', async () => {
  const state = createDialogState();
  state.budget = 20000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const noLink = await guardMakeAnswer(state, 'Here are several options for you.', {
    searchedThisTurn: true,
    lastSearchCount: 1,
    lastSearchLinks: ['https://colife.hk/tproduct/1'],
  });
  assert.equal(noLink.ok, false);
  assert.equal(noLink.error, 'links_required');

  const withLink = await guardMakeAnswer(
    state,
    'Here are several options for you: https://colife.hk/tproduct/1',
    {
      searchedThisTurn: true,
      lastSearchCount: 1,
      lastSearchLinks: ['https://colife.hk/tproduct/1'],
    },
  );
  assert.equal(withLink.ok, false);
  assert.equal(withLink.error, 'plural_when_one');
});

test('guardMakeAnswer requires every search hit link, not just one', async () => {
  const state = createDialogState();
  state.budget = 10000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  const links = [
    'https://colife.hk/tproduct/653301849363-single-room-beech-street-olympic',
    'https://colife.hk/tproduct/791862827053-single-room-bowring-st-jordan',
    'https://colife.hk/tproduct/518952402443-single-room-argyle-street-mong-kok',
  ];
  const partial = await guardMakeAnswer(
    state,
    `Here are the available options:\n1. ${links[0]}`,
    { searchedThisTurn: true, lastSearchCount: 3, lastSearchLinks: links },
  );
  assert.equal(partial.ok, false);
  assert.equal(partial.error, 'links_required');

  const full = await guardMakeAnswer(
    state,
    `Here are the available options:\n1. ${links[0]}\n2. ${links[1]}\n3. ${links[2]}`,
    { searchedThisTurn: true, lastSearchCount: 3, lastSearchLinks: links },
  );
  assert.equal(full.ok, true);
});

test('over-budget batch reply opens with the slightly-above-budget caption', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.budget = 10000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  const link = 'https://colife.hk/tproduct/1';
  const runtime = {
    searchedThisTurn: true,
    lastSearchCount: 1,
    lastSearchLinks: [link],
    lastSearchApartments: [{ apartment: { link, price: 12000, priceForPeriod: 12000 } }],
  };
  const bare = await guardMakeAnswer(
    state,
    `Юнит 12: ${link} — 12000 HKD. Студия в Kennedy Town.`,
    runtime,
  );
  assert.equal(bare.ok, true);
  assert.match(bare.text, /Могу предложить варианты немного выше бюджета/);
  assert.match(bare.text, /Как вам такой вариант/);
  assert.match(bare.text, /12000 HKD/);

  const already = await guardMakeAnswer(
    state,
    `Могу предложить варианты немного выше бюджета. ${link} — 12000 HKD. Как вам такой вариант?`,
    runtime,
  );
  assert.equal(already.ok, true);
  assert.equal((already.text.match(/Могу предложить варианты немного выше бюджета/g) || []).length, 1);
});

test('stay date and type offer replies open with the matching caption', async () => {
  const link = 'https://colife.hk/tproduct/31';
  const runtime = {
    searchedThisTurn: true,
    lastSearchCount: 1,
    lastSearchLinks: [link],
    lastSearchApartments: [{ apartment: { link, price: 12000, priceForPeriod: 12000 } }],
  };

  const stay = createDialogState();
  stay.language = 'ru';
  stay.budget = 10000;
  stay.period = 5;
  stay.routingMoveInDate = '15-01-2027';
  stay.extras.emptySearchOffered = { kind: 'period', period: 12 };
  const stayReply = await guardMakeAnswer(
    stay,
    `Юнит 31: ${link} — 12000 HKD. Комната в Sai Ying Pun.`,
    runtime,
  );
  assert.equal(stayReply.ok, true);
  assert.match(stayReply.text, /Могу предложить вариант с другим сроком проживания — 12 мес/);
  assert.match(stayReply.text, /выше бюджета/);

  const date = createDialogState();
  date.language = 'ru';
  date.budget = 10000;
  date.period = 6;
  date.routingMoveInDate = '15-03-2027';
  date.extras.emptySearchOffered = { kind: 'move_in', moveIn: '15-04-2027' };
  const dateReply = await guardMakeAnswer(
    date,
    `Юнит 31: ${link} — 12000 HKD. Комната в Sai Ying Pun.`,
    runtime,
  );
  assert.equal(dateReply.ok, true);
  assert.match(dateReply.text, /Могу предложить вариант с другой датой заезда — 15-04-2027/);
  assert.match(dateReply.text, /выше бюджета/);

  const type = createDialogState();
  type.language = 'ru';
  type.budget = 25000;
  type.period = 3;
  type.routingMoveInDate = '15-01-2027';
  type.extras.emptySearchOffered = { kind: 'type', types: [0] };
  const typeReply = await guardMakeAnswer(
    type,
    `Юнит 31: ${link} — 22900 HKD. Студия в Kennedy Town.`,
    {
      searchedThisTurn: true,
      lastSearchCount: 1,
      lastSearchLinks: [link],
      lastSearchApartments: [{ apartment: { link, price: 22900, priceForPeriod: 22900 } }],
    },
  );
  assert.equal(typeReply.ok, true);
  assert.match(typeReply.text, /Могу предложить вариант другого типа/);

  const empty = createDialogState();
  empty.language = 'en';
  empty.budget = 8000;
  empty.period = 3;
  empty.routingMoveInDate = '15-01-2027';
  empty.extras.emptySearchOffered = { kind: 'move_in', moveIn: '30-01-2027' };
  empty.extras.lastSearchNotFound = true;
  empty.extras.emptySearchProbe = { kind: null };
  const emptyReply = await guardMakeAnswer(
    empty,
    'No apartments or studios fit these filters. Would you consider a room in a coliving apartment?',
    { searchedThisTurn: true, lastSearchCount: 0, lastSearchApartments: [] },
  );
  assert.equal(emptyReply.ok, true);
  assert.doesNotMatch(emptyReply.text, /different move-in date/i);
});

test('oobLeaveGate blocks leave before min quote and studio step', async () => {
  const state = createDialogState();
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.types = [1];
  state.transcript = ['User: too expensive'];
  assert.equal(oobLeaveGate(state)?.error, 'oob_min_required');
  state.extras.oobMinQuoted = true;
  assert.equal(oobLeaveGate(state)?.error, 'oob_budget_flex_required');
  state.extras.oobBudgetFlexSearched = true;
  assert.equal(oobLeaveGate(state)?.error, 'oob_area_required');
  state.extras.oobAreaDropped = true;
  state.period = 1;
  assert.equal(oobLeaveGate(state)?.error, 'oob_stay_required');
  state.extras.oobStayConsidered = true;
  assert.equal(oobLeaveGate(state)?.error, 'oob_ladder');
  assert.equal(oobApartmentLadderExhausted(state), false);
  state.types = [10];
  assert.equal(oobApartmentLadderExhausted(state), false);
  assert.equal(oobLeaveGate(state), null);
  state.types = [0];
  state.extras.oobStudioOffered = true;
  assert.equal(oobLeaveGate(state), null);

  const blockedOperator = createDialogState();
  blockedOperator.activeScenario = 'out_of_budget';
  blockedOperator.category = 'out_of_budget';
  blockedOperator.types = [1];
  blockedOperator.period = 6;
  blockedOperator.extras.oobMinQuoted = true;
  blockedOperator.extras.oobBudgetFlexSearched = true;
  blockedOperator.extras.oobAreaDropped = true;
  assert.equal(oobLeaveGate(blockedOperator)?.error, 'oob_stay_required');
  assert.equal(
    oobLeaveGate(blockedOperator, 'Client requested a human/person and expressed dissatisfaction with the AI.'),
    null,
  );
  assert.equal(
    oobLeaveGate(blockedOperator, 'Client requested booking/viewing')?.error,
    'oob_stay_required',
  );

  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(leave.left, true);
});

test('shown studio exhausts the apartment ladder even if saved type stays 3BR', () => {
  const state = createDialogState();
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.types = [3];
  state.budget = 10000;
  state.period = 3;
  state.extras.oobMinQuoted = true;
  state.extras.oobBudgetFlexSearched = true;
  state.extras.oobAreaDropped = true;
  state.extras.oobStayConsidered = true;
  state.extras.oobStudioOffered = true;
  state.extras.catalogMinPrice = 9920;
  state.extras.lastSearchNotFound = true;
  assert.equal(oobApartmentLadderExhausted(state), true);
  assert.equal(oobSharingAskDue(state), true);
  assert.equal(oobCloseDue(state), false);
  assert.equal(oobLeaveGate(state)?.error, 'oob_sharing_required');
});

test('sharing question is allowed after the apartment ladder when budget is below catalog min', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.apartmentType = '3_bedroom';
  state.types = [3];
  state.budget = 8000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  state.extras.oobMinQuoted = true;
  state.extras.oobBudgetFlexSearched = true;
  state.extras.oobAreaDropped = true;
  state.extras.oobStayConsidered = true;
  state.extras.oobStudioOffered = true;
  state.extras.catalogMinPrice = 9920;
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchProbe = { kind: null };
  assert.equal(oobSharingAskDue(state), true);
  const blocked = await guardMakeAnswer(
    state,
    'No apartments match. Would you like to raise the budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  const ok = await guardMakeAnswer(
    state,
    'No apartments or studios fit these filters. Would you consider a room in a coliving apartment?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);
  assert.equal(oobLeaveGate(state)?.error, 'oob_sharing_required');
});

test('studio price question after shown pack must say that price is unavailable', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.savedMoveInDate = '15-01-2027';
  state.routingMoveInDate = '15-01-2027';
  state.period = 12;
  state.budget = 12000;
  state.types = [0, 1, 2, 3];
  state.apartmentType = 'apartment';
  state.shownLinks = ['https://colife.hk/tproduct/38.1'];
  state.extras.lastClientText = 'These are over my budget\nAny studio at $10000?';
  const blocked = await guardMakeAnswer(
    state,
    'The studio in Sai Ying Pun is 21,900 HKD per month and is available from 11 January.',
    { searchedThisTurn: false, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'shown_type_price_miss_required');
  const ok = await guardMakeAnswer(
    state,
    'No, there is no studio at 10,000. The shown studio is 21,900.',
    { searchedThisTurn: false, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);
});

test('sharing question about shown apartments cannot re-list the catalog', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.savedMoveInDate = '15-01-2027';
  state.routingMoveInDate = '15-01-2027';
  state.period = 12;
  state.budget = 25000;
  state.types = [2];
  state.apartmentType = 'apartment';
  state.shownLinks = ['https://colife.hk/tproduct/78'];
  state.extras.lastClientText = 'were these shared?';
  const blocked = await guardMakeAnswer(
    state,
    'Here is another option https://colife.hk/tproduct/69-studio-central',
    { searchedThisTurn: true, lastSearchCount: 1 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'shown_sharing_answer_required');
  const ok = await guardMakeAnswer(
    state,
    'No, these are private apartments, not shared rooms. Which option would you like to consider?',
    { searchedThisTurn: false, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);
});

test('make_answer tool applies guard', async () => {
  const state = createDialogState();
  state.period = 3;
  const runtime = { pendingAnswers: [], pendingHandoff: null, searchedThisTurn: false };
  const blocked = await executeTool(
    state,
    'make_answer',
    { text: 'How long are you planning to stay?' },
    runtime,
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'reask_known_field');
  assert.deepEqual(runtime.pendingAnswers, []);
});

test('qualify_lead target needs move_in + budget + period', async () => {
  const state = createDialogState();
  state.extras.sandbox = true;
  state.routingMoveInDate = '18-12-2026';
  state.extras.days_to_checkin = 0;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const early = await executeTool(
    state,
    'qualify_lead',
    { category: 'target', reason: 'today only', move_in_date: '2026-12-18' },
    runtime,
  );
  assert.equal(early.ok, true);
  assert.equal(early.category, 'no_information');
  assert.equal(state.category, 'no_information');
  assert.match(String(early.categoryChange?.overrides?.join(' ') || ''), /target requires/);

  state.budget = 20000;
  state.period = 3;
  const full = await executeTool(
    state,
    'qualify_lead',
    {
      category: 'target',
      reason: 'all slots',
      move_in_date: '2026-12-18',
      budget: 20000,
      period: 3,
    },
    runtime,
  );
  assert.equal(full.ok, true);
  assert.ok(['target', 'supertarget'].includes(full.category));
});

test('qualify_lead ignores invented stay and model dealId', async () => {
  const state = createDialogState();
  state.extras.sandbox = true;
  state.dealId = '29595';
  state.transcript = ['User: Beginning of January, budget 10000'];
  state.budget = 10000;
  state.routingMoveInDate = '01-01-2027';
  state.extras.days_to_checkin = 10;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const invented = await executeTool(
    state,
    'qualify_lead',
    {
      category: 'supertarget',
      reason: 'early january',
      move_in_date: '2027-01-01',
      budget: 10000,
      period: 1,
      dealId: '29597',
    },
    runtime,
  );
  assert.equal(state.dealId, '29595');
  assert.equal(state.period, null);
  assert.notEqual(invented.category, 'supertarget');

  state.transcript.push('User: I can stay 3 months');
  applyClientQualifyExtract(
    state,
    validateClientQualifyExtract('I can stay 3 months', { period_months: 3 }),
  );
  const stated = await executeTool(
    state,
    'qualify_lead',
    {
      category: 'target',
      reason: 'client stated stay',
      move_in_date: '2027-01-01',
      budget: 10000,
      period: 1,
    },
    runtime,
  );
  assert.equal(state.period, 3);
  assert.equal(stated.category, 'target');
});

test('set_wikibot_in_chat_status connected is no-op when already connected', async () => {
  const state = createDialogState();
  state.statusConnected = true;
  state.extras.sandbox = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const again = await executeTool(
    state,
    'set_wikibot_in_chat_status',
    { status: 'connected', reason: 'again' },
    runtime,
  );
  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);
  assert.equal((state.extras.crmWrites || []).length, 0);
});

test('language mismatch blocks EN reply when state.language=ru', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.period = 3;
  state.routingMoveInDate = '15-02-2027';
  assert.equal(isLanguageMismatch(state, 'Sure, I can help you find an apartment today.'), true);
  const blocked = await guardMakeAnswer(state, 'Sure, I can help you find an apartment today.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'language_mismatch');
  const ok = await guardMakeAnswer(state, 'Конечно, помогу подобрать вариант.', {});
  assert.equal(ok.ok, true);
});

test('wait-only reply is blocked', async () => {
  const state = createDialogState();
  const blocked = await guardMakeAnswer(state, 'One moment', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'wait_without_action');
  const mid = await guardMakeAnswer(state, 'Конечно. One moment', {});
  assert.equal(mid.ok, false);
  assert.equal(mid.error, 'wait_without_action');
  const selfBook = await guardMakeAnswer(
    state,
    'Yes, you can! Would you like me to proceed with the booking for you?',
    {},
  );
  assert.equal(selfBook.ok, false);
  assert.equal(selfBook.error, 'bot_self_book');
  const viewing = await guardMakeAnswer(
    state,
    'Please let our manager know which day and time works best for you, and they will arrange the viewings.',
    {},
  );
  assert.equal(viewing.ok, false);
  assert.equal(viewing.error, 'bot_self_book');
  assert.match(String(viewing.agentInstruction || ''), /ask_move_in/);
  const ready = createDialogState();
  ready.routingMoveInDate = '15-02-2027';
  ready.period = 3;
  ready.budget = 20000;
  ready.apartmentType = 'studio';
  ready.types = [0];
  ready.shownLinks = ['https://colife.hk/tproduct/1'];
  const shownBook = await guardMakeAnswer(
    ready,
    'Would you like me to proceed with the booking for you?',
    {},
  );
  assert.equal(shownBook.error, 'bot_self_book');
  assert.match(String(shownBook.agentInstruction || ''), /which option/i);
  assert.doesNotMatch(String(shownBook.agentInstruction || ''), /leave_chat/);
});

test('short EN reply blocked when language=ru', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.routingMoveInDate = '15-02-2027';
  const blocked = await guardMakeAnswer(state, 'OK, got it!', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'language_mismatch');
});

test('RU plural options for N=1 uses unicode boundary', async () => {
  const state = createDialogState();
  state.budget = 20000;
  state.period = 3;
  state.routingMoveInDate = '15-01-2027';
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const fixed = await guardMakeAnswer(
    state,
    'Вот несколько вариантов: https://colife.hk/tproduct/1',
    { searchedThisTurn: true, lastSearchCount: 1 },
  );
  assert.equal(fixed.ok, false);
  assert.equal(fixed.error, 'plural_when_one');
});

test('fitsMoveIn false blocks fit claims and leave', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.extras.unitQuote = {
    fitsMoveIn: false,
    availableFrom: '2026-12-20',
    maxMoveIn: '03-01-2027',
    fitReason: 'before_available',
  };
  state.transcript = ['User: завтра'];
  const claim = await guardMakeAnswer(state, 'Да, вы можете заехать завтра.', {});
  assert.equal(claim.ok, false);
  assert.equal(claim.error, 'unit_fit_false_claim');
  assert.equal(unitFitLeaveGate(state)?.error, 'unit_fit_block');
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(state, 'leave_chat', { reason: 'show' }, runtime);
  assert.equal(leave.blocked, true);
  assert.equal(leave.error, 'unit_fit_block');
});

test('minimum stay question can be answered with 30 days', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.transcript = ['User: What is the minimum stay?'];
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  applyClientIntent(state, { kb_question: null });
  const answered = await guardMakeAnswer(
    state,
    'The minimum stay is 30 days. When would you like to check in?',
    {},
  );
  assert.equal(answered.ok, true);
});

test('bathroom question is not treated as a long-stay question', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.transcript = ['User: May I check if the bathroom is private or shared?'];
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  applyClientIntent(state, { kb_question: 'long_stay' });
  const answered = await guardMakeAnswer(
    state,
    'Ensuite rooms have a private bathroom. Single rooms share a bathroom. Whole apartments follow the listing. When would you like to check in?',
    {},
  );
  assert.equal(answered.ok, true);
});

test('knowledge-base answers stay with Main and are not blocked by a kb flag', async () => {
  const state = createDialogState();
  state.language = 'yue';
  state.transcript = ['User: hi, we might be moving in around April next year.\n可以長租嗎'];
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  applyClientIntent(state, { kb_question: 'long_stay' });
  const moveInOnly = await guardMakeAnswer(state, '你想幾時入住？', {});
  assert.equal(moveInOnly.ok, true);
  const answered = await guardMakeAnswer(state, '可以，租期一般係 1 至 12 個月。你想幾時入住？', {});
  assert.equal(answered.ok, true);
  const skippedDate = await guardMakeAnswer(state, '可以，租期一般係 1 至 12 個月。請問你打算租幾耐？', {});
  assert.equal(skippedDate.ok, false);
  assert.equal(skippedDate.error, 'move_in_required');
});

test('missing move-in can be asked again and still blocks later qualify fields', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.transcript = [
    'User: Hi',
    'Bot: When are you planning to move in, and for how long?',
    'User: just looking',
  ];
  const repeated = await guardMakeAnswer(
    state,
    'If you decide to look for something specific, please let me know your planned move-in date and stay duration.',
    {},
  );
  assert.equal(repeated.ok, true);
  const otherField = await guardMakeAnswer(state, 'What type of accommodation are you looking for?', {});
  assert.equal(otherField.ok, false);
  assert.equal(otherField.error, 'move_in_required');
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_move_in');
});

test('unrepeated qualify notice asks the still-missing field instead of continue_known', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.transcript = [
    'User: Hi',
    'Bot: When are you planning to move in, for how long, what type of accommodation, and what is your monthly budget?',
    'User: under 10k but not shared',
  ];
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_move_in');
  assert.equal(await nextUnrepeatedQualifyNoticeKey(state), 'ask_move_in');
  assert.notEqual(await nextUnrepeatedQualifyNoticeKey(state), 'continue_known');
});

test('missing move-in can be repeated in Russian and Cantonese; later fields stay blocked', async () => {
  const ru = createDialogState();
  ru.language = 'ru';
  ru.transcript = [
    'User: Привет',
    'Bot: Когда вы планируете заезд и на какой срок?',
    'User: просто смотрю',
  ];
  const ruPacked = await guardMakeAnswer(
    ru,
    'Чтобы подобрать варианты, просто напишите мне дату заезда и желаемый срок.',
    {},
  );
  assert.equal(ruPacked.ok, true);
  const ruPackedState = createDialogState();
  ruPackedState.language = 'ru';
  const ruFirstPacked = await guardMakeAnswer(
    ruPackedState,
    'Чтобы подобрать варианты, просто напишите мне дату заезда, желаемый срок и бюджет.',
    {},
  );
  assert.equal(ruFirstPacked.ok, false);
  assert.equal(ruFirstPacked.error, 'qualify_fields_packed');
  const ruRepeat = await guardMakeAnswer(ru, 'На какую дату планируете заселение?', {});
  assert.equal(ruRepeat.ok, true);
  const ruOther = await guardMakeAnswer(ru, 'Какой тип жилья вам нужен?', {});
  assert.equal(ruOther.ok, false);
  assert.equal(ruOther.error, 'move_in_required');

  const yue = createDialogState();
  yue.language = 'yue';
  yue.transcript = [
    'User: 你好',
    'Bot: 請問你計劃幾時入住，租幾耐？',
    'User: 只係睇下',
  ];
  const yueRepeat = await guardMakeAnswer(yue, '你想幾時到香港？', {});
  assert.equal(yueRepeat.ok, true);
  const yueOther = await guardMakeAnswer(yue, '你想租邊種單位？', {});
  assert.equal(yueOther.ok, false);
  assert.equal(yueOther.error, 'move_in_required');

  const en = createDialogState();
  en.language = 'en';
  en.transcript = [
    'User: Hi',
    'Bot: When are you planning to move in, and for how long?',
    'User: ok',
  ];
  const enRepeat = await guardMakeAnswer(en, 'When do you want to arrive?', {});
  assert.equal(enRepeat.ok, true);
  const enType = await guardMakeAnswer(en, 'Room or apartment?', {});
  assert.equal(enType.ok, false);
  assert.equal(enType.error, 'move_in_required');
});

test('remaining stay can be asked after the client filled only the move-in', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.routingMoveInDate = '01-01-2027';
  state.savedMoveInDate = '01-01-2027';
  state.transcript = [
    'User: Hi',
    'Bot: When are you planning to move in and for how long?',
    'User: In Jan',
  ];
  state.extras.slotsBeforeQualifyFlex = { move_in: false, period: false };
  state.extras.slotsAfterHydrate = { move_in: true, period: false, moveInValue: '01-01-2027' };
  const asked = await guardMakeAnswer(state, 'How long are you planning to stay?');
  assert.equal(asked.ok, true);
});

test('already shown catalog is not listed again without a new search', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.routingMoveInDate = '31-01-2027';
  state.period = 12;
  state.budget = 8000;
  state.apartmentType = 'apartment';
  state.types = [0];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const blocked = await guardMakeAnswer(
    state,
    'Here are the options: [url=https://colife.hk/tproduct/1]Studio[/url] for 21900. How do they look?',
    { searchedThisTurn: false, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'catalog_repeat');
});

test('shown catalog amenity answer is allowed without relisting links', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.routingMoveInDate = '31-01-2027';
  state.savedMoveInDate = '31-01-2027';
  state.period = 12;
  state.budget = 10000;
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  state.shownLinks = [
    'https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central',
    'https://colife.hk/tproduct/13-single-room',
  ];
  setAskedQualifyFieldsTestHook(() => ({
    asked_fields: [],
    showed_catalog: true,
    offers_catalog: true,
  }));
  const allowed = await guardMakeAnswer(
    state,
    'The single room has a shared bathroom. The studio has its own bathroom. Would you like to consider either of these?',
    { searchedThisTurn: false, lastSearchCount: 0 },
  );
  installAskedQualifyFieldsTestHook();
  assert.equal(allowed.ok, true);
});

test('missing stay blocks asking budget first', async () => {
  const state = createDialogState();
  state.routingMoveInDate = '31-01-2027';
  const blocked = await guardMakeAnswer(state, 'What is your monthly budget?');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'period_required');
  const asked = await guardMakeAnswer(state, 'How long are you planning to stay?');
  assert.equal(asked.ok, true);
});

test('occupancy offer blocks leave until viewing or human request', async () => {
  const state = createDialogState();
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.extras.sharingMultiResidentHandoff = true;
  state.transcript = ['User: 15 January 2027, 3 months, room, budget 16000 HKD'];
  const blocked = sharingLeaveGate(state);
  assert.equal(blocked?.error, 'occupancy_choice_required');
  state.transcript = ['User: can we visit this one?'];
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  applyClientIntent(state, { wants_booking: true });
  assert.equal(sharingLeaveGate(state), null);
});

test('non_target make_answer with goodbye is not blocked before pending write', async () => {
  const state = createDialogState();
  state.activeScenario = 'non_target';
  state.category = 'non_target';
  state.language = 'en';
  state.extras.sandbox = true;
  state.extras.routedByCode = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const result = await executeTool(
    state,
    'make_answer',
    { text: 'I will pass your request to our manager. Thank you for reaching out — have a great day!' },
    runtime,
  );
  assert.equal(result.ok, true);
  assert.equal(runtime.pendingAnswers[0].includes('have a great day'), true);
});

test('sharingLeaveGate allows private_apartment-style leave gates only', () => {
  const state = createDialogState();
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.transcript = ['User: master room'];
  assert.equal(sharingLeaveGate(state), null);
  assert.equal(sharingLeaveGate(state, 'передаю специалисту по sharing'), null);
});

test('tenantIssue blocks qualify questions', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.extras.tenantIssue = true;
  state.activeScenario = 'non_target';
  const blocked = await guardMakeAnswer(state, 'Когда планируете заезд?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'tenant_no_qualify');
});

test('handoff notice covers передаю менеджеру', async () => {
  const state = createDialogState();
  state.budget = 7000;
  state.period = 3;
  state.transcript = ['User: hi'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'make_answer',
    { text: 'Передаю вас менеджеру Colife.' },
    runtime,
  );
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.error, 'search_required');
});

test('RU wait минутку and move-in hyphen false fit', async () => {
  const state = createDialogState();
  assert.equal((await guardMakeAnswer(state, 'Минутку', {})).error, 'wait_without_action');
  state.extras.unitQuote = { fitsMoveIn: false, availableFrom: '2026-12-20', maxMoveIn: '03-01-2027' };
  assert.equal(
    (await guardMakeAnswer(state, 'Yes, you can move-in tomorrow.', {})).error,
    'unit_fit_false_claim',
  );
});

test('periodSupported false blocks fit claims', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.period = 3;
  state.extras.unitQuote = {
    fitsMoveIn: true,
    periodSupported: false,
    periodMonths: 3,
    priceVariants: [{ period: '1 month', price: '10000' }],
  };
  const blocked = await guardMakeAnswer(state, 'This stay fits — you can rent for 3 months.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'unit_period_false_claim');
});

test('area ask is forbidden', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.routingMoveInDate = '15-02-2027';
  const blocked = await guardMakeAnswer(state, 'Какой район вас интересует?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'area_ask_forbidden');
  state.language = 'en';
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchProbe = { kind: 'move_in', moveIn: '31-01-2027', count: 1, minPrice: 9900 };
  const mixed = await guardMakeAnswer(
    state,
    'I could not find rooms for your dates. Would you be open to adjusting your budget, preferred area, or move-in date?',
    { searchedThisTurn: true },
  );
  assert.equal(mixed.ok, false);
  assert.equal(mixed.error, 'area_ask_forbidden');
});

test('oob make_answer must include budget gap numbers', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.budget = 5000;
  state.period = 3;
  state.routingMoveInDate = '15-02-2027';
  state.extras.oobMinQuoted = true;
  state.extras.lastMinPrice = 8000;
  const blocked = await guardMakeAnswer(state, 'Бюджета мало, давайте рассмотрим другие типы.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'oob_gap_required');
  const ok = await guardMakeAnswer(state, 'Минимум в каталоге 8000, нужно +3000 к бюджету.', {});
  assert.equal(ok.ok, true);
  assert.equal(state.extras.oobGapTold, true);

  const stateEn = createDialogState();
  stateEn.language = 'en';
  stateEn.activeScenario = 'out_of_budget';
  stateEn.category = 'out_of_budget';
  stateEn.budget = 20000;
  stateEn.period = 3;
  stateEn.routingMoveInDate = '15-02-2027';
  stateEn.extras.oobMinQuoted = true;
  stateEn.extras.lastMinPrice = 22900;
  const withCommas = await guardMakeAnswer(
    stateEn,
    'The minimum price for an apartment is 22,900 HKD, which is 2,900 HKD above your budget. Are you open to increasing your budget?',
    {},
  );
  assert.equal(withCommas.ok, true);
  assert.equal(stateEn.extras.oobGapTold, true);

  const sharing = createDialogState();
  sharing.activeScenario = 'sharing';
  sharing.category = 'out_of_budget';
  sharing.apartmentType = 'room';
  sharing.budget = 20000;
  sharing.period = 3;
  sharing.routingMoveInDate = '15-02-2027';
  sharing.extras.oobMinQuoted = true;
  sharing.extras.lastMinPrice = 22900;
  const roomAsk = await guardMakeAnswer(
    sharing,
    'How many people will be living in the room?',
    {},
  );
  assert.equal(roomAsk.ok, true);

  const single = createDialogState();
  single.language = 'en';
  single.activeScenario = 'out_of_budget';
  single.category = 'out_of_budget';
  single.apartmentType = 'single_room';
  single.types = [10, 11];
  single.budget = 7800;
  single.period = 6;
  single.routingMoveInDate = '15-01-2027';
  single.extras.oobMinQuoted = true;
  single.extras.lastMinPrice = 12500;
  single.shownLinks = ['https://colife.hk/tproduct/174551195692-single-room-college-view-mansion-sai-yin'];
  const afterOffer = await guardMakeAnswer(
    single,
    'Which of these options would you like to view or book?',
    {},
  );
  assert.equal(afterOffer.ok, true);

  const singleBare = createDialogState();
  singleBare.language = 'en';
  singleBare.activeScenario = 'out_of_budget';
  singleBare.category = 'out_of_budget';
  singleBare.apartmentType = 'single_room';
  singleBare.budget = 7800;
  singleBare.period = 6;
  singleBare.routingMoveInDate = '15-01-2027';
  singleBare.extras.oobMinQuoted = true;
  singleBare.extras.lastMinPrice = 12500;
  const singleAsk = await guardMakeAnswer(
    singleBare,
    'Which of these options would you like to view or book?',
    {},
  );
  assert.equal(singleAsk.ok, true);
});

test('language switches only on explicit request', async () => {
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  const state = createDialogState();
  applyClientIntent(state, { language_switch: 'en' });
  assert.equal(explicitLanguageSwitch(state), 'en');
  applyClientIntent(state, { language_switch: 'ru' });
  assert.equal(explicitLanguageSwitch(state), 'ru');
  applyClientIntent(state, { language_switch: 'yue' });
  assert.equal(explicitLanguageSwitch(state), 'yue');
  applyClientIntent(state, { language_switch: null });
  assert.equal(explicitLanguageSwitch(state), null);
});

test('empty-search flex may mention budget/move-in without reask block', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0];
  state.routingMoveInDate = '18-12-2026';
  state.extras.lastSearchNotFound = true;
  const ok = await guardMakeAnswer(
    state,
    "I couldn't find any apartments matching your budget and move-in date. Would you like to increase your budget or perhaps consider a different move-in date?",
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);
  const adjust = await guardMakeAnswer(
    state,
    "I couldn't find any more options under $11,000 for your current dates. Would you like to change the type of accommodation or adjust your move-in date to see more?",
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(adjust.ok, true);
});

test('OOB catalog-min answer is not blocked by empty_search guard', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.routingMoveInDate = '15-02-2027';
  state.apartmentType = 'apartment';
  state.types = [0];
  state.category = 'out_of_budget';
  state.activeScenario = 'out_of_budget';
  state.extras.lastSearchNotFound = true;
  state.extras.oobMinQuoted = true;
  state.extras.lastMinPrice = 22900;
  const text =
    "Unfortunately, we don't have any apartments available for 20,000 HKD. The minimum price in our catalog starts from 22,900 HKD. Would you be able to increase your budget to at least 22,900 HKD?";
  const ok = await guardMakeAnswer(state, text, { searchedThisTurn: true, lastSearchCount: 0 });
  assert.equal(ok.ok, true);
  assert.equal(state.extras.oobGapTold, true);

  const state2 = createDialogState();
  state2.budget = 20000;
  state2.period = 1;
  state2.routingMoveInDate = '15-02-2027';
  state2.apartmentType = 'apartment';
  state2.category = 'out_of_budget';
  state2.activeScenario = 'out_of_budget';
  state2.extras.lastSearchNotFound = true;
  state2.extras.oobMinQuoted = true;
  state2.extras.lastMinPrice = 22900;
  const blocked = await guardMakeAnswer(
    state2,
    'Would you like to change the move-in date, apartment type, or raise the budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'oob_gap_required');
  assert.equal(state2.extras.oobGapTold, undefined);

  const offered = createDialogState();
  offered.language = 'en';
  offered.budget = 10000;
  offered.period = 1;
  offered.routingMoveInDate = '15-02-2027';
  offered.apartmentType = 'apartment';
  offered.types = [0];
  offered.category = 'out_of_budget';
  offered.activeScenario = 'out_of_budget';
  offered.extras.oobMinQuoted = true;
  offered.extras.lastMinPrice = 12000;
  const listed = await guardMakeAnswer(
    offered,
    'There is an option at 12,000 HKD: https://colife.hk/tproduct/1 Would this suit you?',
    {
      searchedThisTurn: true,
      lastSearchCount: 1,
      lastSearchLinks: ['https://colife.hk/tproduct/1'],
    },
  );
  assert.equal(listed.ok, true);
});

test('empty search must state reason before flex; apartment-only blocks room push', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.routingMoveInDate = '15-02-2027';
  state.apartmentType = 'apartment';
  state.types = [0];
  state.extras.lastSearchNotFound = true;
  const noReason = await guardMakeAnswer(
    state,
    'Would you like to try a different area or perhaps look for a room in a shared apartment?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(noReason.ok, false);
  assert.ok(['empty_search_reason_required', 'apartment_only_no_room'].includes(noReason.error));

  const withReasonRoom = await guardMakeAnswer(
    state,
    'I could not find an apartment for your filters at this budget. Would you like a room in a shared apartment?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(withReasonRoom.ok, false);
  assert.equal(withReasonRoom.error, 'apartment_only_no_room');

  const both = createDialogState();
  both.language = 'en';
  both.routingMoveInDate = '15-02-2027';
  both.apartmentType = 'apartment';
  both.extras.housingBoth = true;
  const bothOk = await guardMakeAnswer(
    both,
    'Here are some options: Single Room in Wan Chai and a studio nearby.',
    { searchedThisTurn: true, lastSearchCount: 2 },
  );
  assert.notEqual(bothOk.error, 'apartment_only_no_room');

  const shownRoom = createDialogState();
  shownRoom.language = 'en';
  shownRoom.apartmentType = 'apartment';
  shownRoom.types = [0];
  shownRoom.budget = 10000;
  shownRoom.period = 12;
  shownRoom.routingMoveInDate = '31-01-2027';
  shownRoom.shownLinks = ['https://colife.hk/tproduct/623388948492'];
  shownRoom.extras.oobRoomsOffered = true;
  const sharingAnswer = await guardMakeAnswer(
    shownRoom,
    'The studio is a private unit. The single room has a private bedroom; the bathroom and living area are shared.',
  );
  assert.notEqual(sharingAnswer.error, 'apartment_only_no_room');

  const ok = await guardMakeAnswer(
    state,
    'I could not find an apartment matching your filters today at 20000. Would you like to try a later move-in date or a different apartment type?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);

  const budgetFlex = await guardMakeAnswer(
    state,
    'No matching apartments for these filters. Would you like to increase your budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(budgetFlex.ok, true);
});

test('empty-search answer must follow the proven probe', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 10000;
  state.period = 12;
  state.routingMoveInDate = '15-02-2027';
  state.apartmentType = 'room';
  state.types = [10, 11];
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchProbe = {
    kind: 'move_in',
    moveIn: '05-01-2027',
    count: 1,
    minPrice: 8400,
  };
  const wrong = await guardMakeAnswer(
    state,
    'Nothing matched your filters. Would you like to raise the budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error, 'empty_search_probe_required');
  const ok = await guardMakeAnswer(
    state,
    'Nothing matched your filters for that move-in date. Closest options appear for move-in 05-01-2027. Would that date work?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);

  const stay = createDialogState();
  stay.language = 'en';
  stay.budget = 9000;
  stay.period = 5;
  stay.routingMoveInDate = '15-02-2027';
  stay.apartmentType = 'room';
  stay.types = [10];
  stay.extras.lastSearchNotFound = true;
  stay.extras.emptySearchProbe = { kind: 'period', period: 12, count: 3, minPrice: 9120 };
  const stayBudget = await guardMakeAnswer(
    stay,
    'No matching options for your current criteria. The minimum price for a single room for 5 months is 10,720 HKD. Would you be able to increase your budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(stayBudget.ok, false);
  assert.equal(stayBudget.error, 'empty_search_probe_required');
  const stayOk = await guardMakeAnswer(
    stay,
    'Nothing matched your filters. Closest catalog options need a 12-month stay from 9120 HKD. Would that stay work?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(stayOk.ok, true);

  const oobStay = createDialogState();
  oobStay.language = 'en';
  oobStay.budget = 9000;
  oobStay.period = 5;
  oobStay.routingMoveInDate = '15-02-2027';
  oobStay.apartmentType = 'single_room';
  oobStay.types = [10];
  oobStay.category = 'out_of_budget';
  oobStay.activeScenario = 'out_of_budget';
  oobStay.extras.lastSearchNotFound = true;
  oobStay.extras.oobMinQuoted = true;
  oobStay.extras.lastMinPrice = 10720;
  oobStay.extras.emptySearchProbe = { kind: 'period', period: 12, count: 3, minPrice: 9120 };
  const oobStayOk = await guardMakeAnswer(
    oobStay,
    'Nothing matched your filters. Closest catalog options need a 12-month stay from 9120 HKD. Would that stay work?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(oobStayOk.ok, true);

  const none = createDialogState();
  none.routingMoveInDate = '15-02-2027';
  none.extras.lastSearchNotFound = true;
  none.extras.emptySearchProbe = { kind: null };
  const blocked = await guardMakeAnswer(
    none,
    'No apartments match. Would you like to change the move-in date or raise the budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'empty_search_probe_required');
});

test('empty-search reply cannot repeat and second miss must hand off', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 10000;
  state.period = 3;
  state.routingMoveInDate = '15-02-2027';
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchMisses = 1;
  state.extras.emptySearchProbe = { kind: 'budget', budget: 11000, count: 1, minPrice: 10400 };
  const first = 'Nothing matched your filters. Can you raise the budget to 11000 HKD?';
  state.transcript = [`Bot: ${first}`];
  const repeat = await guardMakeAnswer(state, first, { searchedThisTurn: false, lastSearchCount: 0 });
  assert.equal(repeat.ok, false);
  assert.equal(repeat.error, 'empty_search_repeat');

  state.extras.emptySearchMisses = 2;
  state.extras.emptySearchProbe = { kind: null };
  const flexAgain = await guardMakeAnswer(
    state,
    'I could not find any more options. Would you like to increase your budget or change the area?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(flexAgain.ok, false);
  assert.equal(flexAgain.error, 'empty_search_handoff_required');
  const close = await guardMakeAnswer(
    state,
    'No options match the current filters. Connecting a Colife specialist.',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(close.ok, true);
});

test('short_term notice cannot repeat after first send or accept', async () => {
  const notice = 'The minimum stay at Colife Hong Kong is 30 days. Are you open to staying 30 days or longer?';
  const pending = createDialogState();
  pending.activeScenario = 'short_term';
  pending.category = 'short_term';
  pending.period = 0.5;
  pending.language = 'en';
  pending.extras.shortTermNoticeSent = true;
  const blockedPending = await guardMakeAnswer(pending, notice, {});
  assert.equal(blockedPending.ok, false);
  assert.equal(blockedPending.error, 'short_term_notice_repeat');
  const accepted = createDialogState();
  accepted.period = 1;
  accepted.language = 'en';
  accepted.extras.shortTermAccepted = true;
  accepted.extras.shortTermNoticeSent = true;
  const blockedAccepted = await guardMakeAnswer(accepted, notice, {});
  assert.equal(blockedAccepted.ok, false);
  assert.equal(blockedAccepted.error, 'short_term_notice_repeat');
  const refused = createDialogState();
  refused.activeScenario = 'non_target';
  refused.category = 'non_target';
  refused.period = 0.3;
  refused.language = 'en';
  refused.extras.shortTermNoticeSent = true;
  const goodbye = await guardMakeAnswer(
    refused,
    'I understand. Since our minimum stay is 30 days, we cannot assist with those dates. Goodbye!',
    {},
  );
  assert.equal(goodbye.ok, true);
});

test('postponed notice cannot repeat after first send', async () => {
  const state = createDialogState();
  state.activeScenario = 'postponed';
  state.category = 'postponed';
  state.language = 'ru';
  state.extras.postponedNoticeSent = true;
  const blocked = await guardMakeAnswer(
    state,
    'Бронирование становится доступно максимум за 3-4 месяца до даты заезда. Можете ли заехать раньше 19 апреля 2027?',
    {},
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'postponed_notice_repeat');
});

test('detectLang ignores digit-only and restores from transcript', async () => {
  const { detectLang, detectLangFromTranscript } = await import('../lib/reply.js');
  assert.equal(detectLang('17000'), null);
  assert.equal(detectLang('да'), 'ru');
  assert.equal(detectLang('yes please'), 'en');
  assert.equal(
    detectLangFromTranscript([
      'User: ищу комнату на 2 недели, заезжаю послезавтра',
      'Bot: Минимальный срок?',
      'User: 17000',
    ]),
    'ru',
  );
  assert.equal(
    detectLangFromTranscript([
      'User: ищу комнату',
      'Bot: Когда заезд?',
      'User: 15 May 2027',
    ]),
    'ru',
  );
});

test('period 0.5 still asks stay length after short_term', () => {
  const state = createDialogState();
  state.routingMoveInDate = '19-12-2026';
  state.period = 0.5;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_period');
  state.period = 1;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_type');
});

test('cantonese language mismatch and sticky switch', () => {
  const state = createDialogState();
  state.language = 'yue';
  assert.equal(isLanguageMismatch(state, 'Sure, I can help you find an apartment today.'), true);
  assert.equal(isLanguageMismatch(state, '你好，想搵單位租。'), false);
  assert.equal(isLanguageMismatch(state, '你好！多謝聯絡 Colife Hong Kong！請問你計劃幾時入住，租幾耐？'), false);
  assert.equal(
    isLanguageMismatch(state, '我為您找到一個符合要求的選項。由於您是兩個人入住。位於铜锣湾로'),
    true,
  );
});

test('qualify reply cannot pack more than two missing fields', async () => {
  const state = createDialogState();
  assert.deepEqual(
    askedQualifyFieldsTestStandIn(
      'David! To find the best options for you, could you please let me know your expected move-in date, stay duration, preferred housing type, and monthly budget?',
    ),
    ['move_in', 'period', 'type', 'budget'],
  );
  const packed = await guardMakeAnswer(
    state,
    'David! To find the best options for you, could you please let me know your expected move-in date, stay duration, preferred housing type, and monthly budget?',
  );
  assert.equal(packed.ok, false);
  assert.equal(packed.error, 'qualify_fields_packed');
  const two = await guardMakeAnswer(
    state,
    'When exactly are you planning to move in, and for how long?',
  );
  assert.equal(two.ok, true);
  const packedAfterMinStay = await guardMakeAnswer(
    createDialogState(),
    'The minimum stay is 30 days. To find the best deals for you, could you please let me know your planned move-in date, stay duration, and monthly budget?',
  );
  assert.equal(packedAfterMinStay.ok, false);
  assert.equal(packedAfterMinStay.error, 'qualify_fields_packed');
});

test('unknown catalog uid is blocked when the portal catalog is loaded', async () => {
  setApartmentsCache([
    {
      uid: '950566345633',
      apartmentId: 950566345633,
      title: 'Studio, Kam Hei Mansion, Central',
      link: 'https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central',
      type: 'Studio',
      price: 22500,
      priceVariants: [{ period: '12 months', price: '22500' }],
    },
  ], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.language = 'en';
  state.budget = 10000;
  state.period = 12;
  state.types = [0];
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '31-01-2027';
  const blocked = await guardMakeAnswer(
    state,
    'Here is a studio: https://colife.hk/tproduct/123456789-invented-unit Would this work?',
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'unknown_catalog_link');
});

test('mixed budget batch gets a some-above caption', () => {
  const state = createDialogState();
  state.budget = 10000;
  state.language = 'en';
  const runtime = {
    lastSearchCount: 3,
    lastSearchApartments: [
      { apartment: { price: 9920 } },
      { apartment: { price: 10400 } },
      { apartment: { price: 10900 } },
    ],
  };
  const captioned = ensureCatalogOfferCaption('Here are options based on what you already shared.', state, runtime);
  assert.match(captioned, /Some of these options are slightly above your budget/);
});

test('dropped named area captions other-district catalog', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 11000;
  state.extras.oobAreaDropped = true;
  state.extras.oobRequestedArea = ['Sheung Wan', 'Wan Chai', 'Central'];
  const runtime = {
    lastSearchCount: 2,
    lastSearchApartments: [
      { apartment: { price: 9920 } },
      { apartment: { price: 11250 } },
    ],
  };
  const captioned = ensureCatalogOfferCaption(
    '1. https://colife.hk/tproduct/1 — 9920 HKD\n2. https://colife.hk/tproduct/2 — 11250 HKD',
    state,
    runtime,
  );
  assert.match(captioned, /There are no free options in Sheung Wan, Wan Chai, Central/);
  assert.equal((captioned.match(/I can offer/g) || []).length <= 1, true);
});

test('mixed rooms-only pack names the apartment floor', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 8000;
  state.extras.housingBoth = true;
  state.extras.lastApartmentMinPrice = 20400;
  const runtime = {
    lastSearchCount: 2,
    lastSearchApartments: [
      { apartment: { type: 'Single room', price: 9120 } },
      { apartment: { type: 'Single room', price: 10350 } },
    ],
  };
  const captioned = ensureCatalogOfferCaption(
    'I can offer options above your budget.\n1. https://colife.hk/tproduct/1 — 9120 HKD\n2. https://colife.hk/tproduct/2 — 10350 HKD\nHow do these look?',
    state,
    runtime,
  );
  assert.match(captioned, /Apartments start from 20400/);
});

test('stacked model captions collapse to one catalog lead', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 10000;
  const runtime = {
    lastSearchCount: 2,
    lastSearchApartments: [
      { apartment: { price: 12000 } },
      { apartment: { price: 12500 } },
    ],
  };
  const captioned = ensureCatalogOfferCaption(
    'I can offer options with a different move-in date.\nI can offer options above your budget.\n1. https://colife.hk/tproduct/1 — 12000 HKD\n2. https://colife.hk/tproduct/2 — 12500 HKD\nHow do these look?',
    state,
    runtime,
  );
  assert.equal((captioned.match(/^I can offer/gm) || []).length, 1);
});

test('unanswered qualify reply asks for flex catalog options', async () => {
  const state = createDialogState();
  const before = { budget: false, period: false, move_in: true, type: false };
  const after = { budget: false, period: false, move_in: true, type: false };
  assert.equal(await unansweredQualifyFlexDue(state, 2, before, after), false);
  state.routingMoveInDate = '15-02-2027';
  state.transcript = ['User: 15 February', 'Bot: How long will you stay?'];
  assert.equal(await unansweredQualifyFlexDue(state, 2, before, after), false);
  state.period = 12;
  state.transcript = ['User: 15 February, one year', 'Bot: What type of accommodation and what is your monthly budget?'];
  assert.equal(await unansweredQualifyFlexDue(state, 2, before, after), true);
  assert.equal(await unansweredQualifyFlexDue(state, 1, before, after), false);
  assert.equal(
    await unansweredQualifyFlexDue(state, 2, before, { ...after, type: true }),
    false,
  );
  assert.equal(
    await unansweredQualifyFlexDue(
      state,
      2,
      { ...before, area: ['Central'] },
      { ...after, area: ['Sheung Wan'] },
    ),
    true,
  );
  assert.equal(
    await unansweredQualifyFlexDue(
      state,
      2,
      { ...before, area: ['Central'] },
      { ...after, area: ['Sheung Wan'] },
      'Here are options based on what you already shared:\n1. Unit 50.3 https://colife.hk/tproduct/1',
    ),
    true,
  );
  assert.equal(
    await unansweredQualifyFlexDue(
      state,
      2,
      { ...before, budget: true, budgetValue: 10000 },
      { ...after, budget: true, budgetValue: 11000 },
    ),
    true,
  );
  assert.equal(
    await unansweredQualifyFlexDue(
      state,
      2,
      { ...before, budget: true, budgetValue: 10000 },
      { ...after, budget: true, budgetValue: 11000 },
      'Here are options based on what you already shared:\n1. Unit 50.3 https://colife.hk/tproduct/1',
    ),
    true,
  );
  assert.equal(
    await unansweredQualifyFlexDue(
      state,
      2,
      before,
      after,
      'Could you please provide the unit number or a link to the post?',
    ),
    false,
  );
});

test('area change still blocks repeating unanswered qualify ask', async () => {
  const { classifyBotReplyForText } = await import('../lib/askedQualifyFields.js');
  const state = createDialogState();
  state.routingMoveInDate = '07-01-2027';
  state.types = [10];
  state.apartmentType = 'single_room';
  const last = 'How long would you like to stay and what is your monthly budget?';
  state.transcript = ['User: Jan 7', `Bot: ${last}`];
  state.extras.slotsBeforeQualifyFlex = {
    move_in: true,
    period: false,
    budget: false,
    type: true,
    area: ['Wan Chai'],
    moveInValue: '07-01-2027',
  };
  state.extras.slotsAfterHydrate = {
    ...state.extras.slotsBeforeQualifyFlex,
    area: ['Sheung Wan', 'Central', 'Wan Chai'],
  };
  await classifyBotReplyForText(state, last);
  await classifyBotReplyForText(state, last);
  assert.deepEqual(repeatedUnansweredQualifyFields(state, last), ['period', 'budget']);
});

test('explicit qualify refusal stops unanswered flex', async () => {
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  const state = createDialogState();
  state.routingMoveInDate = '15-02-2027';
  state.transcript = ['User: 15 February', 'Bot: What is your monthly budget?'];
  applyClientIntent(state, { qualify_refusal: true });
  assert.equal(looksLikeQualifyRefusal(state), true);
  assert.equal(qualifyRefusalDue(state, "I don't know"), true);
  const afterUnitAsk = createDialogState();
  afterUnitAsk.routingMoveInDate = '15-02-2027';
  afterUnitAsk.transcript = [
    'User: photo',
    'Bot: Could you please provide the unit number or a link to the post?',
  ];
  afterUnitAsk.extras.askedQualifyFieldsCache = {
    'Could you please provide the unit number or a link to the post?': {
      fields: ['unit'],
      acts: {},
    },
  };
  applyClientIntent(afterUnitAsk, { qualify_refusal: true });
  assert.equal(qualifyRefusalDue(afterUnitAsk, "I don't know it"), false);
  state.extras.qualifyRefused = true;
  const before = { budget: false, period: false, move_in: true, type: false };
  const after = { budget: false, period: false, move_in: true, type: false };
  assert.equal(await unansweredQualifyFlexDue(state, 2, before, after), false);
});

test('non_target turn with a client reply must leave', () => {
  const state = createDialogState();
  state.activeScenario = 'non_target';
  state.category = 'non_target';
  assert.equal(nonTargetTurnShouldLeave(state, []), false);
  assert.equal(
    nonTargetTurnShouldLeave(state, ['Thank you for reaching out!']),
    true,
  );
  state.category = 'short_term';
  state.activeScenario = 'short_term';
  assert.equal(
    nonTargetTurnShouldLeave(state, ['Our minimum stay is 30 days.']),
    false,
  );
});

test('non_target leave requires goodbye', async () => {
  const state = createDialogState();
  state.activeScenario = 'non_target';
  state.category = 'non_target';
  state.extras.routedByCode = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.error, 'non_target_goodbye_required');
  runtime.pendingAnswers = ['Спасибо за обращение, хорошего дня!'];
  const leave = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(leave.left, true);
});

test('leave_chat always sets wikibot status disconnected', async () => {
  const state = createDialogState();
  state.statusConnected = true;
  state.extras.botChatStatus = 'connected';
  state.extras.sandbox = true;
  state.extras.routedByCode = true;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.residents = 'alone';
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.hk/tproduct/152'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(
    state,
    'leave_chat',
    { reason: 'передаю специалисту по sharing' },
    runtime,
  );
  assert.equal(leave.left, true);
  assert.equal(leave.status, 'disconnected');
  assert.equal(state.statusConnected, false);
  assert.equal(state.extras.botChatStatus, 'disconnected');
  assert.equal(state.extras.leftChat, true);
});

test('blocked empty-search reply asks the proven move-in flex', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  state.apartmentType = 'room';
  state.routingMoveInDate = '28-02-2027';
  state.savedMoveInDate = '28-02-2027';
  state.searchAttempts = 1;
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchMisses = 1;
  state.extras.emptySearchProbe = {
    kind: 'move_in',
    moveIn: '31-01-2027',
    count: 1,
    minPrice: 9900,
  };
  const safety = await emptySearchSafetyReply(state, 'en', async () => 'Connecting a specialist.');
  assert.equal(safety.handoffReason, null);
  assert.equal(safety.safetyTag, 'empty_search_flex_safety');
  assert.match(safety.notice, /move-in 31-01-2027/);
  assert.equal(safety.notice.includes('preferred area'), false);
});

test('far above-budget batch is not captioned as slightly above', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 13000;
  state.period = 12;
  state.routingMoveInDate = '01-01-2027';
  const link = 'https://colife.hk/tproduct/1';
  const runtime = {
    searchedThisTurn: true,
    lastSearchCount: 2,
    lastSearchLinks: [link, 'https://colife.hk/tproduct/2'],
    lastSearchApartments: [
      { apartment: { link, price: 22400, priceForPeriod: 22400 } },
      { apartment: { link: 'https://colife.hk/tproduct/2', price: 34800, priceForPeriod: 34800 } },
    ],
  };
  const bare = await guardMakeAnswer(
    state,
    `1. ${link} — 22400 HKD\n2. https://colife.hk/tproduct/2 — 34800 HKD`,
    runtime,
  );
  assert.equal(bare.ok, true);
  assert.match(bare.text, /I can offer options above your budget/);
  assert.doesNotMatch(bare.text, /slightly above your budget/);
});

test('mixed dearer apartment and in-budget room batch gets the range caption', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 13000;
  state.period = 12;
  state.types = [0, 1, 2, 3];
  state.apartmentType = 'apartment';
  const runtime = {
    searchedThisTurn: true,
    lastSearchCount: 2,
    lastSearchLinks: ['https://colife.hk/tproduct/51', 'https://colife.hk/tproduct/52'],
    lastSearchApartments: [
      { apartment: { link: 'https://colife.hk/tproduct/51', type: '2BR Apartment', price: 20400, priceForPeriod: 20400 } },
      { apartment: { link: 'https://colife.hk/tproduct/52', type: 'Single room', price: 10400, priceForPeriod: 10400 } },
    ],
  };
  assert.equal(catalogOfferCaptionKind(state, runtime), 'budget_or_type');
  const captioned = ensureCatalogOfferCaption(
    '1. https://colife.hk/tproduct/51 — 20400 HKD\n2. https://colife.hk/tproduct/52 — 10400 HKD',
    state,
    runtime,
  );
  assert.match(captioned, /Nothing of the requested type fits your budget/);
  assert.match(captioned, /another type within your range/);
});

test('missing stay blocks catalog glue onto a stay question', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 13000;
  state.types = [0, 1, 2, 3];
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '01-01-2027';
  const link = 'https://colife.hk/tproduct/1';
  const runtime = {
    searchedThisTurn: true,
    lastSearchCount: 1,
    lastSearchLinks: [link],
    lastSearchApartments: [{ apartment: { link, price: 22400, priceForPeriod: 22400 } }],
  };
  const glued = await guardMakeAnswer(
    state,
    `How do these options look?\n${link} — 22400 HKD`,
    runtime,
  );
  assert.equal(glued.ok, false);
  assert.equal(glued.error, 'period_required');
  const stayOnly = await guardMakeAnswer(
    state,
    'For how many months are you planning to stay?',
    runtime,
  );
  assert.equal(stayOnly.ok, true);
  assert.equal(stayOnly.text, 'For how many months are you planning to stay?');
  assert.doesNotMatch(stayOnly.text, /tproduct|above your budget/i);
});
