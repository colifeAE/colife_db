import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { handoffSearchGate, executeTool, searchFiltersReady } from '../lib/tools.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { hydrateClientTurn, installAskedQualifyFieldsTestHook, warmTestHandbooks } from './helpers.js';
import { applyClientIntent } from '../lib/clientIntent.js';
import { clientIntentTestStandIn } from './clientIntentStandIn.js';

warmTestHandbooks();
installAskedQualifyFieldsTestHook();

const sample = [
  {
    uid: '1',
    apartmentId: 1,
    title: 'Studio, Test, JVC',
    link: 'https://colife.ae/catalog/tproduct/1',
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6599,
    priceVariants: [{ period: '1 month', price: '6599' }],
    availableFrom: 'now',
    text: 'Studio in JVC',
  },
];

test('gate blocks leave before any search', () => {
  const state = createDialogState();
  state.budget = 7000;
  state.period = 1;
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'search_required');
});

test('gate allows terminal scenarios without search', () => {
  const state = createDialogState();
  state.activeScenario = 'postponed';
  state.extras.routedByCode = true;
  assert.equal(handoffSearchGate(state)?.error, 'postponed_refusal_required');
  state.extras.postponedKeepFar = true;
  assert.equal(handoffSearchGate(state), null);
  const modelOnly = createDialogState();
  modelOnly.activeScenario = 'postponed';
  modelOnly.extras.postponedKeepFar = true;
  assert.equal(handoffSearchGate(modelOnly)?.error, 'terminal_not_code_routed');
});

test('late move-in auto-shows earlier catalog options without rewriting the saved date', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.routingMoveInDate = '28-02-2027';
  state.savedMoveInDate = '28-02-2027';
  state.apartmentType = 'studio';
  state.types = [0];
  state.budget = 7000;
  state.period = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };

  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'move_in');
  assert.equal(state.routingMoveInDate, '28-02-2027');
  assert.equal(state.savedMoveInDate, '28-02-2027');
  assert.equal(state.searchAttempts, 1);
  assert.equal(state.extras.lastSearchNotFound, false);
  assert.match(hit.agentInstruction || '', /different move-in date|closest options/i);
  assert.doesNotMatch(hit.agentInstruction || '', /Ask ONLY whether they can move in/i);

  hydrateClientTurn(state, 'yes');
  assert.equal(state.extras.flexApplied, true);
  assert.equal(state.routingMoveInDate, hit.emptySearchOffer.moveIn);
  assert.equal(state.extras.emptySearchOffered, null);
});

test('gate blocks leave after shown offers until booking, human, or end', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.transcript = ['User: ок, спасибо'];
  assert.equal(handoffSearchGate(state)?.error, 'booking_or_feedback_required');
  applyClientIntent(state, { wants_booking: true });
  assert.equal(handoffSearchGate(state), null);
});

test('gate asks offer feedback on bare reject before next search', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.transcript = ['User: нет'];
  applyClientIntent(state, clientIntentTestStandIn('нет'));
  applyClientIntent(state, clientIntentTestStandIn('нет'));
  assert.equal(handoffSearchGate(state)?.error, 'offer_feedback_required');
});

test('gate allows leave when answering model hands off a human request', async () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  applyClientIntent(state, { offer_reject: true, offer_reject_reason: false });
  state.extras.awaitingOfferFeedback = true;
  assert.equal(handoffSearchGate(state)?.error, 'offer_feedback_required');
  assert.equal(
    handoffSearchGate(state, 'Client requested a human/person and expressed dissatisfaction with the AI.'),
    null,
  );
  assert.equal(handoffSearchGate(state, 'Client requested booking/viewing')?.error, 'offer_feedback_required');

  const oob = createDialogState();
  oob.activeScenario = 'out_of_budget';
  oob.category = 'out_of_budget';
  oob.types = [1];
  oob.period = 6;
  oob.extras.oobMinQuoted = true;
  oob.extras.oobBudgetFlexSearched = true;
  oob.extras.oobAreaDropped = true;
  oob.extras.sandbox = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const bookingLeave = await executeTool(
    oob,
    'leave_chat',
    { reason: 'Client requested booking/viewing' },
    runtime,
  );
  assert.equal(bookingLeave.error, 'oob_stay_required');
  const humanLeave = await executeTool(
    oob,
    'leave_chat',
    { reason: 'Client requested a human/person and expressed dissatisfaction with the AI.' },
    runtime,
  );
  assert.equal(humanLeave.left, true);
});

test('gate allows leave when the client ends the conversation', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  applyClientIntent(state, { wants_end: true, offer_reject: true });
  assert.equal(handoffSearchGate(state), null);
});

test('gate requires next search after reject feedback', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.extras.offerFeedbackDone = true;
  state.transcript = ['User: дорого'];
  assert.equal(handoffSearchGate(state)?.error, 'next_options_required');
});

test('gate requires flex after reject exhausts catalog', () => {
  const state = createDialogState();
  state.searchAttempts = 2;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.extras.emptySearchProbe = { kind: 'budget', budget: 7000, count: 1, minPrice: 6599 };
  state.transcript = ['User: нет'];
  applyClientIntent(state, clientIntentTestStandIn('нет'));
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
});

test('gate allows leave after flex retry still empty', () => {
  const state = createDialogState();
  state.searchAttempts = 3;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.extras.flexApplied = true;
  state.extras.searchedAfterFlex = true;
  state.transcript = ['User: нет'];
  applyClientIntent(state, clientIntentTestStandIn('нет'));
  assert.equal(handoffSearchGate(state), null);
});

test('search_apartments after shown options waits for feedback unless the client asks for more', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.apartmentType = 'studio';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal(blocked.error, 'offer_answer_required');
  state.transcript = ['User: Can you send me more options'];
  applyClientIntent(state, clientIntentTestStandIn('Can you send me more options'));
  const more = await executeTool(
    state,
    'search_apartments',
    { types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.notEqual(more.error, 'offer_answer_required');
  state.extras.lastClientText = '$8000 per month?';
  state.extras.clientAskedMoreOptions = false;
  state.extras.lastSearchNotFound = false;
  applyClientIntent(state, { more_options: false, offer_reject: false });
  const asked = await executeTool(
    state,
    'search_apartments',
    { types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal(asked.error, 'offer_answer_required');
  state.extras.shownCatalogPriceAskedThisTurn = true;
  const minPrice = await executeTool(state, 'get_min_price', { types: [0], period: 1 }, runtime);
  assert.equal(minPrice.error, 'offer_answer_required');
});

test('search_apartments requires stay length before first offer', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.types = [0];
  state.apartmentType = 'studio';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [0], price: 7000, period: 3 },
    runtime,
  );
  assert.equal(blocked.error, 'period_required');
  assert.equal(state.searchAttempts || 0, 0);
});

test('search_apartments requires budget before first offer', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [0], period: 3 },
    runtime,
  );
  assert.equal(blocked.error, 'budget_required');
  assert.equal(state.searchAttempts || 0, 0);
});

test('not_found for move-in auto-searches +1 month and offers close dates', async () => {
  const ddMmYyyy = (d) => `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const today = new Date();
  const moveIn = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
  const studioOpen = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 20);
  const plusMonth = new Date(moveIn.getFullYear(), moveIn.getMonth() + 1, moveIn.getDate());
  const moveInDd = ddMmYyyy(moveIn);
  const plusMonthDd = ddMmYyyy(plusMonth);
  const catalog = [
    {
      apartmentId: 1,
      uid: 1,
      title: '3BR later',
      type: '3BR Apartment',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/1',
      availableFrom: `From ${studioOpen.getDate()} ${studioOpen.toLocaleString('en-US', { month: 'long' })}`,
      rentType: 'R2R',
      category: 'A',
      price: 27840,
      priceVariants: [{ period: '1-2 months', price: '27840' }],
    },
    {
      apartmentId: 2,
      uid: 2,
      title: 'Studio January',
      type: 'Studio',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/2',
      availableFrom: `From ${studioOpen.getDate()} ${studioOpen.toLocaleString('en-US', { month: 'long' })}`,
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '1-2 months', price: '22900' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 25000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  state.routingMoveInDate = moveInDd;
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    {
      price: 25000,
      period: 1,
      types: [0, 1, 2, 3],
      move_in_date: moveInDd,
      exclude_ids: [1],
    },
    runtime,
  );
  assert.equal(hit.dateFlexPlusMonth, true);
  assert.equal(hit.flexMoveIn, plusMonthDd);
  assert.ok((hit.apartments || []).some((row) => /studio/i.test(String(row.apartment?.type || ''))));
  assert.match(hit.agentInstruction || '', /close to their move-in|\+1 month/i);
  assert.equal(state.extras.flexApplied, true);
});

test('apartment intent searches studio–3BR pool; specific 3br stays [3]', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [];
  state.routingMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'search_apartments',
    { price: 20000, period: 1, types: [0], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(state.types, [0, 1, 2, 3]);

  const three = createDialogState();
  three.extras.portalId = 1;
  three.budget = 40000;
  three.period = 1;
  three.apartmentType = '3_bedroom';
  three.types = [3];
  three.routingMoveInDate = '28-12-2026';
  await executeTool(
    three,
    'search_apartments',
    { price: 40000, period: 1, types: [0, 1, 2, 3], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(three.types, [3]);

  const oob = createDialogState();
  oob.extras.portalId = 1;
  oob.budget = 20000;
  oob.period = 1;
  oob.apartmentType = 'apartment';
  oob.category = 'out_of_budget';
  oob.activeScenario = 'out_of_budget';
  oob.types = [2];
  oob.routingMoveInDate = '28-12-2026';
  await executeTool(
    oob,
    'search_apartments',
    { price: 20000, period: 1, types: [2], move_in_date: '28-12-2026' },
    runtime,
  );
  assert.deepEqual(oob.types, [2]);

  const offer = await import('../lib/answerGuard.js').then((m) => m.guardMakeAnswer(
    state,
    'Here are some options:\n- Single Room, Jordan - 9520\nDo any work?',
    { searchedThisTurn: true, lastSearchCount: 3 },
  ));
  assert.equal(offer.ok, false);
  assert.equal(offer.error, 'apartment_only_no_room');
});

test('search_apartments offers closest over-budget apartment instead of a raise-budget ask', async () => {
  setApartmentsCache([{ ...sample[0], availableFrom: 'December' }], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 1000;
  state.period = 1;
  state.types = [0];
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 1000, period: 1 },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.apartments[0].apartment.apartmentId, 1);
  assert.match(hit.apartments[0].apartment.comment || '', /higher|budget/i);
  assert.match(hit.agentInstruction || '', /above your budget/i);
  assert.doesNotMatch(hit.agentInstruction || '', /slightly above your budget/i);
  assert.doesNotMatch(hit.agentInstruction || '', /raise the budget/i);
});

test('search_apartments does not repeat a hit in the same client turn', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.apartmentType = 'studio';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null, searchedThisTurn: false };
  const first = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.ok(first.apartments?.length);
  assert.equal(state.searchAttempts, 1);
  runtime.searchedThisTurn = true;
  const second = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal(state.searchAttempts, 1);
  assert.equal(second.apartments?.[0]?.apartment?.apartmentId, first.apartments[0].apartment.apartmentId);
  assert.match(second.agentInstruction || '', /already returned options this turn/i);
});

test('search_apartments keeps shown units excluded even if model clears exclude_ids', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.offerFeedbackDone = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1, exclude_ids: [] },
    runtime,
  );
  assert.notEqual(hit.error, 'offer_answer_required');
  assert.ok((hit.apartments || []).every((row) => Number(row.apartment?.apartmentId) !== 1));
  assert.ok((state.shownLinks || []).includes('https://colife.ae/catalog/tproduct/1'));
});

test('unit in focus blocks leave even when unit link was shown', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: 5 month'];
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'unit_in_focus');
  state.transcript = ['User: please connect me to an operator'];
  applyClientIntent(state, clientIntentTestStandIn('please connect me to an operator'));
  assert.equal(handoffSearchGate(state), null);
});

test('unit in focus allows leave on booking confirmation', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: хочу забронировать'];
  applyClientIntent(state, clientIntentTestStandIn('хочу забронировать'));
  assert.equal(handoffSearchGate(state), null);
});

test('corporate does not force catalog search filters', () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.budget = 20000;
  state.period = 6;
  state.types = [0];
  assert.equal(searchFiltersReady(state), false);
});

test('searchFiltersReady requires type even after unit miss', () => {
  const state = createDialogState();
  state.budget = 15000;
  state.period = 3;
  state.routingMoveInDate = '28-12-2026';
  assert.equal(searchFiltersReady(state), false);
  state.types = [0];
  assert.equal(searchFiltersReady(state), true);
  state.routingMoveInDate = null;
  assert.equal(searchFiltersReady(state), false);
  const withUnit = createDialogState();
  withUnit.budget = 15000;
  withUnit.period = 3;
  withUnit.unitNumber = '66.3';
  withUnit.unitLookupStatus = 'not_found';
  withUnit.routingMoveInDate = '28-12-2026';
  assert.equal(searchFiltersReady(withUnit), false);
  withUnit.types = [10];
  assert.equal(searchFiltersReady(withUnit), true);
});

test('two empty searches hand off even without client flex', async () => {
  setApartmentsCache([{ ...sample[0], price: 9000, priceVariants: [{ period: '1 month', price: '9000' }] }], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  state.apartmentType = 'room';
  state.types = [10];
  state.budget = 7000;
  state.period = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [10], price: 7000, period: 1 }, runtime);
  assert.equal(state.extras.lastSearchNotFound, true);
  assert.equal(state.extras.emptySearchMisses, 1);
  assert.equal(state.extras.emptySearchProbe?.kind, null);
  assert.equal(handoffSearchGate(state), null);
  runtime.lastSearchResult = null;
  runtime.searchCallsThisTurn = 0;
  runtime.emptySearchLadderSteps = null;
  runtime.emptySearchLadderIndex = 0;
  runtime.emptySearchLadderDone = false;
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [10], price: 7000, period: 1 }, runtime);
  assert.equal(state.searchAttempts, 2);
  assert.equal(state.extras.emptySearchMisses, 2);
  assert.equal(state.extras.emptySearchProbe?.kind, null);
  assert.equal(handoffSearchGate(state), null);
});

test('corporate leave does not require catalog search', async () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.transcript = ['User: company housing for 10 people'];
  assert.equal(handoffSearchGate(state)?.error, 'corporate_handoff_reason_required');
  assert.equal(
    handoffSearchGate(state, 'corporate_accommodation'),
    null,
  );
  const runtime = { pendingAnswers: ['Подключаю специалиста Colife.'], pendingHandoff: null };
  const leave = await executeTool(
    state,
    'leave_chat',
    { reason: 'corporate_accommodation' },
    runtime,
  );
  assert.equal(leave.left, true);
});

test('sharing empty search uses the same flex leave gate as apartments', async () => {
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  state.routingMoveInDate = '28-02-2027';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  setApartmentsCache([
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ], 1);
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: '28-02-2027' },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'move_in');
  assert.equal(state.routingMoveInDate, '28-02-2027');
  assert.equal(state.extras.lastSearchNotFound, false);
  assert.equal(handoffSearchGate(state), null);
});

test('late move-in after 14-day window shows earlier options and skips +1 month', async () => {
  const catalog = [
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  const late = new Date();
  late.setDate(late.getDate() + 60);
  const lateDd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  state.routingMoveInDate = lateDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: lateDd },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'move_in');
  assert.equal(state.routingMoveInDate, lateDd);
  assert.equal(state.extras.lastSearchNotFound, false);
  assert.match(hit.agentInstruction || '', /different move-in date|closest options/i);
  assert.doesNotMatch(hit.agentInstruction || '', /Ask ONLY whether they can move in/i);
  assert.doesNotMatch(hit.agentInstruction || '', /Auto-searched move-in \+1 month/i);
});

test('agreeing to the shown earlier move-in writes the offered date', async () => {
  const catalog = [
    {
      apartmentId: 152,
      uid: 152,
      title: 'Single room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 12;
  state.types = [10, 11];
  const late = new Date();
  late.setDate(late.getDate() + 60);
  const lateDd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  state.routingMoveInDate = lateDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10, 11], price: 10000, period: 12, move_in_date: lateDd },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'move_in');
  assert.equal(state.routingMoveInDate, lateDd);
  hydrateClientTurn(state, 'yes');
  assert.equal(state.extras.flexApplied, true);
  assert.equal(state.routingMoveInDate, hit.emptySearchOffer.moveIn);
  assert.equal(state.extras.emptySearchOffered, null);
});

test('search stays capped at 3 and does not exclude unsent hits', async () => {
  const rooms = [1, 2, 3, 4, 5, 6].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.transcript = ['User: I want listings in JVC under 7000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal((hit.apartments || []).length, 3);
  assert.equal((runtime.lastSearchLinks || []).length, 3);
  assert.deepEqual(state.excludeIds, []);
  assert.deepEqual(state.shownLinks, []);
});

test('search returns up to 5 when client asks for all listings', async () => {
  const rooms = [1, 2, 3, 4, 5, 6].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.transcript = ['User: I want all the listings in JVC under 7000'];
  applyClientIntent(state, clientIntentTestStandIn('I want all the listings in JVC under 7000'));
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.equal((hit.apartments || []).length, 5);
  assert.equal((runtime.lastSearchLinks || []).length, 5);
});

test('model exclude_ids of unshown hits do not hide the next batch', async () => {
  const rooms = [1, 2, 3, 4].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Studio ${id}`,
    link: `https://colife.ae/catalog/tproduct/${id}`,
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6000 + id,
    priceVariants: [{ period: '1 month', price: String(6000 + id) }],
    availableFrom: 'now',
  }));
  setApartmentsCache(rooms, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.routingMoveInDate = '28-12-2026';
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.offerFeedbackDone = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1, exclude_ids: [1, 2, 3, 4] },
    runtime,
  );
  const ids = (hit.apartments || []).map((row) => Number(row.apartment?.apartmentId));
  assert.ok(ids.includes(2));
  assert.ok(!ids.includes(1));
});

test('occupancy offer may mention manager confirmation', async () => {
  const state = createDialogState();
  state.language = 'en';
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.budget = 16000;
  state.period = 6;
  state.routingMoveInDate = '20-01-2027';
  state.apartmentType = 'room';
  state.residents = 'couple';
  state.extras.sharingMultiResidentHandoff = true;
  state.extras.sandbox = true;
  state.transcript = ['User: 2 people, room, budget 16000 HKD'];
  const runtime = {
    pendingAnswers: [],
    pendingHandoff: null,
    searchedThisTurn: true,
    lastSearchCount: 1,
    lastSearchLinks: ['https://colife.hk/tproduct/70-1'],
    lastSearchApartments: [
      { apartment: { title: 'Single Room 70.1', link: 'https://colife.hk/tproduct/70-1', price: 14500, unitNumber: '70.1' } },
    ],
  };
  const offer = await executeTool(
    state,
    'make_answer',
    { text: 'Unit 70.1 https://colife.hk/tproduct/70-1 — 14500 HKD. A manager will confirm whether this option is available for two people. Which one do you want?' },
    runtime,
  );
  assert.equal(offer.ok, true);
  const blocked = await executeTool(
    state,
    'make_answer',
    { text: 'Connecting a Colife specialist.' },
    runtime,
  );
  assert.equal(blocked.error, 'occupancy_choice_required');
});

test('make_answer appends missing search links', async () => {
  const state = createDialogState();
  state.budget = 10000;
  state.period = 1;
  state.routingMoveInDate = '28-12-2026';
  const runtime = {
    pendingAnswers: [],
    pendingHandoff: null,
    searchedThisTurn: true,
    lastSearchCount: 2,
    lastSearchLinks: [
      'https://colife.hk/tproduct/11',
      'https://colife.hk/tproduct/12',
    ],
    lastSearchApartments: [
      { apartment: { title: 'Room 11', link: 'https://colife.hk/tproduct/11', price: 9000 } },
      { apartment: { title: 'Room 12', link: 'https://colife.hk/tproduct/12', price: 9100 } },
    ],
  };
  const ok = await executeTool(
    state,
    'make_answer',
    { text: 'Here is one option: https://colife.hk/tproduct/11' },
    runtime,
  );
  assert.equal(ok.ok, true);
  assert.match(runtime.pendingAnswers[0], /tproduct\/12/);
});

test('named Central miss offers remaining rooms from other districts', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 1,
      uid: 1,
      title: 'Studio Central',
      type: 'Studio',
      area: 'Central',
      link: 'https://colife.hk/tproduct/1',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 23500,
      priceVariants: [{ period: '1 month', price: '23500' }],
    },
    {
      apartmentId: 2,
      uid: 2,
      title: 'Single Room Sai Ying Pun',
      type: 'Single room',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/2',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1 month', price: '9920' }],
    },
    {
      apartmentId: 3,
      uid: 3,
      title: 'Single Room Kennedy Town',
      type: 'Single room',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/3',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 11400,
      priceVariants: [{ period: '1 month', price: '11400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 10000;
  state.period = 1;
  state.apartmentType = 'room';
  state.types = [10, 11];
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  state.area = ['Central'];
  state.extras.lastQualifyAreaNamed = true;
  state.shownLinks = ['https://colife.hk/tproduct/2'];
  state.extras.offerFeedbackDone = true;
  state.transcript = ['User: Any options near central ?'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['Central'], price: 10000, period: 1, move_in_date: moveDd },
    runtime,
  );
  const ids = (hit.apartments || []).map((row) => Number(row.apartment?.apartmentId));
  assert.ok(ids.includes(3));
  assert.equal(hit.areaRelaxed, true);
  assert.match(hit.agentInstruction || '', /Central|other districts/i);
});

test('model room types are ignored until the client names a type', async () => {
  setApartmentsCache([
    {
      apartmentId: 8,
      uid: 8,
      title: 'Single Room Wan Chai',
      type: 'Single room',
      area: 'Wan Chai',
      link: 'https://colife.hk/tproduct/8',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '1 month', price: '10400' }],
    },
    {
      apartmentId: 9,
      uid: 9,
      title: '2BR HKU',
      type: '2BR Apartment',
      area: 'HKU',
      link: 'https://colife.hk/tproduct/9',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '1 month', price: '22400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 10000;
  state.period = 1;
  state.savedMoveInDate = '01-01-2027';
  state.routingMoveInDate = '01-01-2027';
  state.shownLinks = ['https://colife.hk/tproduct/8'];
  state.transcript = ['User: Can you send me more options for under $10000'];
  applyClientIntent(state, clientIntentTestStandIn('Can you send me more options for under $10000'));
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { price: 10000, period: 1, types: [10, 11], move_in_date: '2027-01-01' },
    runtime,
  );
  assert.equal(hit.error, 'type_required');
  assert.deepEqual(state.types, []);
});

test('model February search does not overwrite the client January move-in', async () => {
  setApartmentsCache([
    {
      apartmentId: 4,
      uid: 4,
      title: 'Single Room Wan Chai',
      type: 'Single room',
      area: 'Wan Chai',
      link: 'https://colife.hk/tproduct/4',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '1 month', price: '10400' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 11000;
  state.period = 1;
  state.savedMoveInDate = '01-01-2027';
  state.routingMoveInDate = '01-01-2027';
  state.transcript = ['User: Maybe under $11000'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'search_apartments',
    { price: 11000, period: 1, move_in_date: '2027-02-01' },
    runtime,
  );
  assert.equal(state.savedMoveInDate, '01-01-2027');
  assert.equal(state.routingMoveInDate, '01-01-2027');
});

test('empty stay search auto-shows closest longer-stay options', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 31,
      uid: 31,
      title: 'Single Room Sai Ying Pun',
      type: 'Single room',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/31',
      availableFrom: 'now',
      rentType: 'R2R',
      category: 'A',
      price: 9120,
      priceVariants: [{ period: '7-12 months', price: '9120' }],
    },
    {
      apartmentId: 32,
      uid: 32,
      title: 'Single Room Mong Kok',
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/32',
      availableFrom: 'now',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '9200' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 5;
  state.types = [10];
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 10000, period: 5, move_in_date: moveDd },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'period');
  assert.equal(hit.emptySearchOffer?.period, 12);
  assert.equal(state.period, 5);
  assert.equal(state.extras.emptySearchOffered?.period, 12);
  assert.match(hit.apartments[0].apartment.comment || '', /12 months/i);
  assert.match(hit.agentInstruction || '', /different stay length/i);

  state.shownLinks = [hit.apartments[0].apartment.link];
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 10000, period: 5, move_in_date: moveDd },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.equal(blocked.error, 'offer_answer_required');
  assert.equal(state.period, 5);

  hydrateClientTurn(state, 'no');
  assert.equal(state.period, 5);
  assert.equal(state.extras.emptySearchOffered, null);
  assert.ok((state.extras.emptySearchRefused || []).includes('period'));
  assert.equal(state.extras.awaitingOfferFeedback, false);
});

test('refused stay offer shows the next proven alternative', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 31,
      uid: 31,
      title: 'Single Room Sai Ying Pun',
      type: 'Single room',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/31',
      availableFrom: 'now',
      rentType: 'R2R',
      category: 'A',
      price: 9120,
      priceVariants: [{ period: '7-12 months', price: '9120' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'room';
  state.budget = 10000;
  state.period = 5;
  state.types = [10];
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 10000, period: 5, move_in_date: moveDd },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.equal(hit.emptySearchOffer?.kind, 'period');
  state.shownLinks = hit.apartments.map((row) => row.apartment.link);
  hydrateClientTurn(state, 'no');
  assert.equal(state.period, 5);
  assert.deepEqual(state.types, [10]);
  assert.equal(state.extras.awaitingOfferFeedback, false);
  assert.ok((state.extras.emptySearchRefused || []).includes('period'));
  const next = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 10000, period: 5, move_in_date: moveDd },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.equal((next.apartments || []).length, 0);
  assert.equal(state.period, 5);
  assert.deepEqual(state.types, [10]);
});

test('empty Single search auto-shows closest Ensuite options', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 19,
      uid: 19,
      title: 'Ensuite Wan Chai',
      type: 'Ensuite room',
      area: 'Wan Chai',
      link: 'https://colife.hk/tproduct/19',
      availableFrom: 'now',
      rentType: 'R2R',
      category: 'A',
      price: 11000,
      priceVariants: [{ period: '1 month', price: '11000' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.apartmentType = 'single_room';
  state.types = [10];
  state.budget = 12000;
  state.period = 1;
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 12000, period: 1, move_in_date: moveDd },
    runtime,
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'type');
  assert.deepEqual(hit.emptySearchOffer?.types, [11]);
  assert.deepEqual(state.types, [10]);
  assert.equal(state.apartmentType, 'single_room');
  assert.match(hit.agentInstruction || '', /another type/i);
});

test('1BR miss type-downs to studio and stores a type offer', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.apartmentType = '1_bedroom';
  state.types = [1];
  state.budget = 7000;
  state.period = 1;
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  const hit = await executeTool(
    state,
    'search_apartments',
    { types: [1], price: 7000, period: 1, move_in_date: moveDd },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.ok(hit.apartments?.length);
  assert.equal(hit.emptySearchOffer?.kind, 'type');
  assert.deepEqual(hit.emptySearchOffer?.types, [0]);
  assert.deepEqual(state.types, [1]);
  assert.equal(state.apartmentType, '1_bedroom');
  assert.equal(state.extras.emptySearchOffered?.kind, 'type');
  assert.equal(state.extras.oobStudioOffered, true);
  assert.match(hit.agentInstruction || '', /another type/i);
});

test('empty search continues in the same turn with changed catalog filters', async () => {
  const move = new Date();
  move.setDate(move.getDate() + 5);
  const moveDd = `${String(move.getDate()).padStart(2, '0')}-${String(move.getMonth() + 1).padStart(2, '0')}-${move.getFullYear()}`;
  setApartmentsCache([
    {
      apartmentId: 41,
      uid: 41,
      title: 'Studio Kennedy Town',
      type: 'Studio',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/41',
      availableFrom: 'now',
      rentType: 'R2R',
      category: 'A',
      price: 18000,
      priceVariants: [{ period: '12 months', price: '18000' }],
    },
  ], 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.apartmentType = '3_bedroom';
  state.types = [3];
  state.area = ['Central'];
  state.budget = 25000;
  state.period = 1;
  state.routingMoveInDate = moveDd;
  state.savedMoveInDate = moveDd;
  const runtime = { pendingAnswers: [], pendingHandoff: null, searchCallsThisTurn: 0 };
  const first = await executeTool(
    state,
    'search_apartments',
    { types: [3], price: 25000, period: 1, move_in_date: moveDd },
    runtime,
  );
  assert.ok(first.apartments?.length);
  assert.equal(first.apartments[0].apartment.apartmentId, 41);
  assert.equal(first.emptySearchOffer?.kind, 'period');
  assert.equal(first.emptySearchOffer?.period, 12);
  assert.deepEqual(state.types, [3]);
  assert.equal(state.period, 1);
  const hit = first;
  const again = await executeTool(
    state,
    'search_apartments',
    { types: [3], price: 25000, period: 1, move_in_date: moveDd },
    runtime,
  );
  assert.equal(again.apartments?.[0]?.apartment?.apartmentId, 41);
  assert.match(again.agentInstruction || '', /already returned options this turn/i);
});

test('OOB room reject searches another stay instead of a dearer same-stay pack', async () => {
  const catalog = [
    {
      uid: '71',
      apartmentId: 71,
      title: 'Single Room 71',
      link: 'https://colife.hk/tproduct/71',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 12500,
      priceVariants: [
        { period: '6 months', price: '12500' },
        { period: '12 months', price: '12000' },
      ],
      availableFrom: 'now',
    },
    {
      uid: '72',
      apartmentId: 72,
      title: 'Single Room 72',
      link: 'https://colife.hk/tproduct/72',
      area: 'Wan Chai',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 14000,
      priceVariants: [
        { period: '6 months', price: '14000' },
        { period: '12 months', price: '13500' },
      ],
      availableFrom: 'now',
    },
    {
      uid: '73',
      apartmentId: 73,
      title: 'Single Room 73',
      link: 'https://colife.hk/tproduct/73',
      area: 'Kennedy Town',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 11000,
      priceVariants: [{ period: '12 months', price: '11000' }],
      availableFrom: 'now',
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 8000;
  state.period = 6;
  state.types = [10];
  state.apartmentType = 'single_room';
  state.category = 'out_of_budget';
  state.activeScenario = 'out_of_budget';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  const firstRuntime = { pendingAnswers: [], pendingHandoff: null };
  const first = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 8000, period: 6 },
    firstRuntime,
  );
  assert.ok(first.apartments?.length);
  assert.equal(
    first.apartments.some((row) => row.apartment.apartmentId === 73),
    false,
  );
  state.shownLinks = first.apartments.map((row) => row.apartment.link);
  state.extras.offerFeedbackDone = true;
  state.extras.lastOfferRejected = true;
  const second = await executeTool(
    state,
    'search_apartments',
    { types: [10], price: 8000, period: 6 },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.ok(second.apartments?.some((row) => row.apartment.apartmentId === 73));
  assert.equal(second.emptySearchOffer?.kind, 'period');
  assert.equal(
    second.apartments.every((row) => [71, 72].includes(row.apartment.apartmentId)),
    false,
  );
});

test('OOB apartment reject does not page rooms after an apartment first pack', async () => {
  const catalog = [
    {
      uid: '81',
      apartmentId: 81,
      title: '2BR Apartment, Mei Sun Lau, HKU',
      link: 'https://colife.hk/tproduct/81',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '12 months', price: '20400' }],
      availableFrom: 'December',
    },
    {
      uid: '82',
      apartmentId: 82,
      title: 'Single Room, Bowrington building, Wan Chai',
      link: 'https://colife.hk/tproduct/82',
      area: 'Wan Chai',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '12 months', price: '10400' }],
      availableFrom: 'December',
    },
    {
      uid: '83',
      apartmentId: 83,
      title: 'Studio, Test, Central',
      link: 'https://colife.hk/tproduct/83',
      area: 'Central',
      type: 'Studio',
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '12 months', price: '20900' }],
      availableFrom: 'December',
    },
    {
      uid: '84',
      apartmentId: 84,
      title: 'Single Room 84',
      link: 'https://colife.hk/tproduct/84',
      area: 'Jordan',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '12 months', price: '9920' }],
      availableFrom: 'December',
    },
    {
      uid: '85',
      apartmentId: 85,
      title: '2BR Apartment 85',
      link: 'https://colife.hk/tproduct/85',
      area: 'Kennedy Town',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 30000,
      priceVariants: [{ period: '12 months', price: '28000' }],
      availableFrom: 'December',
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 13000;
  state.period = 12;
  state.types = [0, 1, 2, 3];
  state.apartmentType = 'apartment';
  state.category = 'out_of_budget';
  state.activeScenario = 'out_of_budget';
  state.routingMoveInDate = '28-12-2026';
  state.savedMoveInDate = '28-12-2026';
  const first = await executeTool(
    state,
    'search_apartments',
    { types: [0, 1, 2, 3], price: 13000, period: 12 },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.ok(first.apartments?.some((row) => /apartment|studio/i.test(row.apartment.type)));
  assert.equal(first.apartments?.some((row) => /single room/i.test(row.apartment.type)), false);
  assert.equal(Boolean(state.extras.oobRoomsOffered), false);
  state.shownLinks = first.apartments.map((row) => row.apartment.link);
  state.extras.offerFeedbackDone = true;
  state.extras.lastOfferRejected = true;
  const second = await executeTool(
    state,
    'search_apartments',
    { types: [0, 1, 2, 3], price: 13000, period: 12 },
    { pendingAnswers: [], pendingHandoff: null },
  );
  assert.equal(
    (second.apartments || []).some((row) => /single room|ensuite/i.test(row.apartment.type)),
    false,
  );
  assert.ok(
    !(second.apartments || []).length
    || (second.apartments || []).every((row) => /apartment|studio/i.test(row.apartment.type)),
  );
});
