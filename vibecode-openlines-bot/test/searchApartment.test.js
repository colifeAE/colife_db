import test from 'node:test';
import assert from 'node:assert/strict';
import { setApartmentsCache } from '../lib/catalog.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  extractDaysToCheckin,
  extractPeriodFromDateRange,
  extractStayUntilPeriod,
  extractSearchArgs,
  convertStatedBudget,
  statedBudgetCurrency,
  budgetPriceForSearch,
  getPriceToCheck,
  moveInDateFromDays,
  normalizeMoveInDate,
  parseIsoDate,
  periodCandidates,
  periodCoveredByLadder,
  resolveMoveInDateInput,
  searchApartments,
  skipMissingCatalogApartmentTypes,
  searchQualifyFlexOffers,
  oobRejectLadderDue,
  nextOobRejectLadderSteps,
  catalogAvailableFromDate,
  catalogAvailableFromLabel,
  catalogSearchLimit,
  catalogMoveInMissKind,
  unitFitsMoveIn,
  unitFitsMoveInWindow,
  probeEmptySearchFlex,
  emptySearchProbeSafetyText,
} from '../lib/searchApartment.js';
import {
  countMissingCoreQualify,
  looksLikeImageMention,
  looksLikeNonCatalogLinkDump,
} from '../lib/answerGuard.js';
import { createDialogState } from '../lib/state.js';
import olBotConfig from '../config/ol-bot.js';
import { getMinPrice } from '../lib/tools.js';
import { expectedDaysUntil, warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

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
    availableFrom: 'now',
    priceVariants: [
      { period: '1 month', price: '6599' },
      { period: '6 months', price: '6199' },
      { period: '12 months', price: '5499' },
    ],
    text: 'Studio in JVC',
    unitNumber: '12.1',
  },
  {
    uid: '2',
    apartmentId: 2,
    title: 'Studio, Other, JVC',
    link: 'https://colife.ae/catalog/tproduct/2',
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6899,
    availableFrom: 'now',
    priceVariants: [
      { period: '1 month', price: '6899' },
      { period: '12 months', price: '5799' },
    ],
    text: 'Studio 2',
  },
  {
    uid: '3',
    apartmentId: 3,
    title: '1br Apartment, Hamilton Residency, Business Bay',
    link: 'https://colife.ae/longterm/ru/tproduct/3',
    area: 'Business Bay',
    type: '1br Apartment',
    rentType: 'EJARI',
    category: 'L',
    priceUnit: 'year',
    price: 80000,
    availableFrom: 'now',
    priceVariants: [{ period: '12 months', price: '80000' }],
    text: 'Hamilton',
  },
];

setApartmentsCache(sample, 1);

test('extracts area/type/price', () => {
  const args = extractSearchArgs('Looking for studio in JVC under 7000 AED');
  assert.deepEqual(args.area, ['JVC']);
  assert.deepEqual(args.types, [0]);
  assert.equal(args.price, 7000);
});

test('unknown stay filters by headline price, not cheapest long-stay band', () => {
  const room = {
    uid: '90',
    apartmentId: 90,
    title: 'Single Room Kennedy Town',
    link: 'https://colife.hk/tproduct/90',
    area: 'Kennedy Town',
    type: 'Single room',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 10350,
    priceVariants: [
      { period: '1-3 months', price: '10350' },
      { period: '7-12 months', price: '9450' },
    ],
    availableFrom: 'December',
  };
  assert.equal(budgetPriceForSearch(room, null), 10350);
  const over = searchApartments({ price: 9000, exclude_ids: [] }, [room]);
  assert.equal(over.apartments?.[0]?.apartment?.apartmentId, 90);
  assert.match(over.apartments?.[0]?.apartment?.comment || '', /higher|budget/i);
  const hit = searchApartments({ price: 10000, period: 12, exclude_ids: [] }, [room]);
  assert.equal(hit.apartments?.[0]?.apartment?.apartmentId, 90);
  const couple = searchApartments({ price: 12000, guests: 2, exclude_ids: [] }, [room]);
  assert.equal(couple.error, 'not_found');
  const coupleSingle = {
    ...room,
    apartmentId: 91,
    uid: '91',
    price: 14500,
    priceVariants: [{ period: '1-3 months', price: '14500' }],
  };
  const coupleFit = searchApartments({ price: 16000, guests: 2, exclude_ids: [] }, [coupleSingle]);
  assert.equal(coupleFit.apartments?.[0]?.apartment?.apartmentId, 91);
});

test('search returns at most 3 matches even when more units fit', () => {
  const rooms = [1, 2, 3, 4, 5, 6].map((id) => ({
    uid: String(id),
    apartmentId: id,
    title: `Single Room ${id}`,
    link: `https://colife.hk/tproduct/${id}`,
    area: 'Jordan',
    type: 'Single room',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 9000 + id,
    priceVariants: [{ period: '1-3 months', price: String(9000 + id) }],
    availableFrom: 'December',
  }));
  const capped = searchApartments({ price: 10000, exclude_ids: [] }, rooms);
  assert.equal((capped.apartments || []).length, 3);
  const allCap = searchApartments({ price: 10000, exclude_ids: [], maxResults: 5 }, rooms);
  assert.equal((allCap.apartments || []).length, 5);
});

test('catalogSearchLimit is 3 by default and 5 when client asks for all', () => {
  const state = createDialogState();
  assert.equal(catalogSearchLimit(state), 3);
  state.extras.clientAskedAllOptions = true;
  assert.equal(catalogSearchLimit(state), 5);
});

test('searchApartments returns up to 3 and supports exclude_ids', () => {
  const first = searchApartments(
    { area: ['JVC'], types: [0], price: 7000, exclude_ids: [] },
    sample,
  );
  assert.equal(first.error, undefined);
  assert.ok((first.apartments || []).length >= 1);
  assert.equal(first.apartments[0].apartment.link, 'https://colife.ae/catalog/tproduct/1');
  assert.equal(first.apartments[0].apartment.unitNumber, '12.1');
  assert.equal(first.apartments[0].apartment.text, 'Studio in JVC');

  const second = searchApartments(
    { area: ['JVC'], types: [0], price: 7000, exclude_ids: [1] },
    sample,
  );
  assert.equal(second.apartments[0].apartment.apartmentId, 2);
});

test('extractApartmentIdsFromUrl handles HK and AE tproduct links', async () => {
  const { extractApartmentIdsFromUrl, mergeSearchExcludeIds, rememberShownCatalogFromText } =
    await import('../lib/searchApartment.js');
  assert.deepEqual(
    extractApartmentIdsFromUrl('https://colife.hk/tproduct/328909883953-studio-sai-ying-pun'),
    [328909883953],
  );
  assert.deepEqual(
    extractApartmentIdsFromUrl(
      'https://colife.ae/catalog/tproduct/605208928-177383254123-studio-vitality-residence-jvc',
    ),
    [177383254123],
  );
  const state = { excludeIds: [1], shownLinks: ['https://colife.hk/tproduct/328909883953-studio-x'] };
  assert.deepEqual(mergeSearchExcludeIds(state, { exclude_ids: [1, 99] }), [328909883953]);
  rememberShownCatalogFromText(state, 'see https://colife.ae/catalog/tproduct/605208928-177383254123-studio-x');
  assert.ok(state.excludeIds.includes(177383254123));
  rememberShownCatalogFromText(
    state,
    '[url=https://colife.hk/tproduct/584019147253-single-room-mei-sun-lau-hku]https://colife.hk/tproduct/584019147253-single-room-mei-sun-lau-hku[/url]',
  );
  assert.ok(mergeSearchExcludeIds(state).includes(584019147253));
  setApartmentsCache([
    {
      uid: '328909883953',
      apartmentId: 328909883953,
      title: 'Studio Sai Ying Pun',
      link: 'https://colife.hk/tproduct/328909883953-studio-sai-ying-pun',
      type: 'Studio',
      price: 12000,
    },
  ], 2);
  const hk = { extras: { portalId: 2 }, excludeIds: [], shownLinks: [] };
  rememberShownCatalogFromText(hk, 'see https://colife.hk/tproduct/123456789-invented-unit');
  assert.deepEqual(hk.shownLinks, []);
  rememberShownCatalogFromText(hk, 'see https://colife.hk/tproduct/328909883953-studio-sai-ying-pun');
  assert.equal(hk.shownLinks.length, 1);
  assert.equal(
    state.shownLinks.some((link) => String(link).includes('[/url')),
    false,
  );
});

test('searchApartments skips test listings', () => {
  const catalog = [
    {
      uid: '518952402443',
      apartmentId: 518952402443,
      title: 'Single room Mong Kok test',
      link: 'https://colife.hk/tproduct/518952402443-single-room-argyle-street-mong-kok',
      area: 'Mong Kok',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
      availableFrom: 'December',
    },
    {
      uid: '622255080413',
      apartmentId: 622255080413,
      title: 'Single room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/622255080413-single-room-sai-ying-pun',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '7-12 months', price: '9120' }],
      availableFrom: 'December',
    },
  ];
  const hit = searchApartments({ types: [10], price: 10000, period: 12 }, catalog);
  assert.equal((hit.apartments || []).length, 1);
  assert.equal(hit.apartments[0].apartment.apartmentId, 622255080413);
});

test('searchApartments never returns a unit already in exclude_links', () => {
  const again = searchApartments(
    {
      area: ['JVC'],
      types: [0],
      price: 7000,
      exclude_ids: [],
      exclude_links: ['https://colife.ae/catalog/tproduct/1'],
    },
    sample,
  );
  assert.ok((again.apartments || []).every((row) => row.apartment.apartmentId !== 1));
});

test('search can find yearly longterm by area/type', () => {
  const result = searchApartments(
    { area: ['Business Bay'], types: [1], price: undefined, period: 12 },
    sample,
  );
  assert.match(result.apartments[0].apartment.title, /Hamilton/);
});

test('search returns closest over-budget options instead of asking to raise budget', () => {
  const result = searchApartments(
    { area: ['JVC'], types: [0], price: 1000, exclude_ids: [] },
    sample,
  );
  assert.ok((result.apartments || []).length >= 1);
  assert.equal(result.apartments[0].apartment.apartmentId, 1);
  assert.match(result.apartments[0].apartment.comment || '', /higher|budget/i);
  assert.match(result.agentInstruction || '', /alternative|over budget|differ/i);
});

test('not_found with min price instruction', () => {
  const result = searchApartments(
    { area: ['JVC'], types: [10], price: 1000, exclude_ids: [] },
    sample,
  );
  assert.equal(result.error, 'not_found');
  assert.match(result.agentInstruction || '', /Do NOT hand off|flex/i);
  assert.doesNotMatch(result.agentInstruction || '', /переведи на оператора|raise budget/i);
});

test('extracts days to checkin and unlimited budget', () => {
  assert.equal(extractDaysToCheckin('заезд через 10 дней'), 10);
  assert.equal(extractDaysToCheckin('check-in in 2 weeks'), 14);
  assert.equal(extractSearchArgs('бюджет не ограничен').price, 99999);
});

test('does not treat unit SKUs as calendar dates', () => {
  assert.equal(extractDaysToCheckin('unit 7.1'), undefined);
  assert.equal(extractDaysToCheckin('unit 853.1 Please confirm'), undefined);
  assert.equal(extractDaysToCheckin('107.1'), undefined);
  const future = new Date();
  future.setDate(future.getDate() + 20);
  const dd = String(future.getDate()).padStart(2, '0');
  const mm = String(future.getMonth() + 1).padStart(2, '0');
  const yyyy = future.getFullYear();
  assert.ok(extractDaysToCheckin(`${dd}.${mm}.${yyyy}`) != null);
  assert.ok(extractDaysToCheckin('15/12') != null);
  assert.ok(extractDaysToCheckin('06.01') != null);
  assert.ok(extractDaysToCheckin('from 06.01 to 28.02') != null);
  assert.equal(extractDaysToCheckin('7.1'), undefined);
});

test('parses bare RU and EN day+month move-in dates', () => {
  assert.ok(extractDaysToCheckin('15 декабря') != null);
  assert.ok(extractDaysToCheckin('15 января') != null);
  assert.ok(extractDaysToCheckin('29 dec') != null);
  assert.ok(extractDaysToCheckin('23 november') != null);
  assert.equal(extractDaysToCheckin('want to move in today'), 0);
  assert.equal(extractDaysToCheckin('сегодня'), 0);
  assert.equal(extractDaysToCheckin('завтра'), 1);
  assert.equal(extractDaysToCheckin('заезд завтра'), 1);
  assert.equal(extractDaysToCheckin('послезавтра'), 2);
  assert.equal(extractDaysToCheckin('day after tomorrow'), 2);
  assert.equal(extractDaysToCheckin('через пару дней'), 2);
  assert.equal(extractDaysToCheckin('in a few days'), 3);
  assert.equal(extractDaysToCheckin('сейчас'), 0);
  assert.equal(extractDaysToCheckin('немедленно'), 0);
  assert.equal(extractDaysToCheckin('следующую неделю'), 7);
  assert.equal(extractDaysToCheckin('next week'), 7);
  assert.ok(extractDaysToCheckin('конец месяца') != null);
  assert.ok(extractDaysToCheckin('начало следующего месяца') != null);
  assert.ok(extractDaysToCheckin('this weekend') != null);
  assert.equal(extractDaysToCheckin('2-3 month 18000'), undefined);
  assert.equal(extractDaysToCheckin('Need to move immediately'), 0);
  assert.equal(extractDaysToCheckin('Need to move asap'), 0);
  assert.equal(extractDaysToCheckin('urgent move-in please'), 0);
  assert.equal(extractDaysToCheckin('in about 1.5 months'), 45);
  assert.ok(extractDaysToCheckin('в январе') != null);
  assert.ok(extractDaysToCheckin('in January') != null);
  assert.equal(extractSearchArgs('in about 1.5 months').period, undefined);
  assert.ok(extractDaysToCheckin('January 1st for 3 months') != null);
  assert.ok(extractDaysToCheckin('From 22-Dec need for 1 month') != null);
  assert.ok(extractDaysToCheckin('Mid December') != null);
  assert.ok(extractDaysToCheckin('Yes\nJan1\n1 year') != null);
  assert.ok(extractDaysToCheckin('Dec22') != null);
  assert.ok(extractDaysToCheckin('1st of January for 3 months') != null);
  // Stay length must not override an explicit calendar move-in date.
  const nov = extractDaysToCheckin(
    'Is the flat available for 30 days rent starting from Friday 20 November?',
  );
  assert.equal(nov, expectedDaysUntil(20, 11));
});

test('parses HKD and dollar budgets', () => {
  assert.equal(extractSearchArgs('15k HKD').price, 15000);
  assert.equal(extractSearchArgs('бюджет 10000 hkd').price, 10000);
  assert.equal(extractSearchArgs('$12000').price, 12000);
  assert.equal(extractSearchArgs('budget 12000 HKD').price, 12000);
  assert.equal(extractSearchArgs('01/10/2027').price, undefined);
  assert.equal(extractSearchArgs('I move in on 01/10/2027, budget 12000').price, 12000);
  assert.equal(extractSearchArgs('Change the area').areaFlexible, true);
  assert.equal(extractSearchArgs('Change area').areaFlexible, true);
});

test('parses USD budget and converts it to portal currency', () => {
  assert.equal(statedBudgetCurrency('1,000 usd it can be really small'), 'USD');
  assert.equal(extractSearchArgs('1,000 usd it can be really small').price, 1000);
  assert.equal(extractSearchArgs('1,000 usd it can be really small').priceCurrency, 'USD');
  assert.equal(extractSearchArgs('$12000').priceCurrency, undefined);
  assert.equal(convertStatedBudget(1000, 'USD', 'HKD'), 7800);
  assert.equal(convertStatedBudget(1000, 'USD', 'AED'), 3673);
  assert.equal(convertStatedBudget(12000, null, 'HKD'), 12000);
});

test('noisy speech aliases for move-in type period', () => {
  assert.equal(extractDaysToCheckin('завтр'), 1);
  assert.equal(extractDaysToCheckin('заезд завтр'), 1);
  assert.deepEqual(extractSearchArgs('студияю').types, [0]);
  assert.deepEqual(extractSearchArgs('сингл').types, [10]);
  assert.equal(extractSearchArgs('на 3 мес').period, 3);
});

test('priceFlex is +10% and fractional period uses nearest months', () => {
  assert.equal(olBotConfig.search.priceFlex, 1.1);
  assert.deepEqual(periodCandidates(3.5), [3, 4]);
  assert.deepEqual(periodCandidates(3), [3]);
  const ladder = convertPriceVariants({
    priceVariants: [
      { period: '1-2 months', price: '10000' },
      { period: '3-5 months', price: '9000' },
    ],
    priceUnit: 'month',
  });
  assert.equal(periodCoveredByLadder(ladder, 3.5), true);
  assert.equal(getPriceToCheck(ladder, 3.5), 9000);
});

test('qualify stall helpers detect image and foreign link dumps', async () => {
  const { applyClientIntent } = await import('../lib/clientIntent.js');
  const photo = createDialogState();
  applyClientIntent(photo, { image_mention: true });
  assert.equal(looksLikeImageMention(photo), true);
  const askPhoto = createDialogState();
  applyClientIntent(askPhoto, { image_mention: false });
  assert.equal(looksLikeImageMention(askPhoto), false);
  assert.equal(
    looksLikeNonCatalogLinkDump('https://www.instagram.com/p/abc123/'),
    true,
  );
  assert.equal(
    looksLikeNonCatalogLinkDump('https://colife.hk/tproduct/791862827053-single-room-x'),
    false,
  );
  const state = createDialogState();
  assert.equal(countMissingCoreQualify(state), 3);
  state.budget = 20000;
  state.period = 4;
  state.routingMoveInDate = '15-02-2027';
  assert.equal(countMissingCoreQualify(state), 0);
});

test('adults+child household sets guests and family', () => {
  const a = extractSearchArgs('2 adults+ 1 child');
  assert.equal(a.guests, 3);
  assert.equal(a.family, true);
  assert.equal(a.hasChild, true);
  const b = extractSearchArgs('2 adults and a child');
  assert.equal(b.guests, 3);
  assert.equal(b.family, true);
  assert.equal(extractSearchArgs('couple for two').guests, 2);
});

test('date range mid Feb–mid June sets period and move-in', () => {
  assert.equal(extractPeriodFromDateRange('Hi Kate. Would be around mid feb- mid June'), 4);
  assert.equal(extractPeriodFromDateRange('mid February to mid June'), 4);
  assert.equal(extractPeriodFromDateRange('from Feb to June'), 4);
  assert.equal(extractPeriodFromDateRange('15 Feb - 15 June'), 4);
  assert.equal(extractPeriodFromDateRange('с середины февраля до середины июня'), 4);
  const args = extractSearchArgs('Hi Kate. Would be around mid feb- mid June');
  assert.equal(args.period, 4);
  assert.ok(args.days_to_checkin != null);
  assert.equal(extractSearchArgs('for 3 months mid feb- mid June').period, 3);
  assert.equal(extractSearchArgs('in about 1.5 months').period, undefined);
  assert.equal(extractPeriodFromDateRange('2-3 month 18000'), undefined);
  const febJune = extractSearchArgs('from Feb to June');
  assert.equal(febJune.period, 4);
  assert.ok(febJune.days_to_checkin != null);
});

test('by end of named month is the last day of that month', () => {
  assert.equal(extractDaysToCheckin('By end of Dec'), expectedDaysUntil(31, 12));
  assert.equal(extractDaysToCheckin('by end of December'), expectedDaysUntil(31, 12));
  assert.equal(extractDaysToCheckin('к концу декабря'), expectedDaysUntil(31, 12));
});

test('stay range uses the start date as move-in', () => {
  const range = 'We are planning to be in HK from 28th of Dec to Jan 6th';
  assert.equal(extractDaysToCheckin(range), expectedDaysUntil(28, 12));
  assert.equal(extractDaysToCheckin('from 28th of Dec to Jan 6th'), expectedDaysUntil(28, 12));
  assert.equal(extractDaysToCheckin('from Dec 28th to Jan 6th'), expectedDaysUntil(28, 12));
  assert.ok(extractPeriodFromDateRange(range) > 0 && extractPeriodFromDateRange(range) < 1);
  assert.equal(extractSearchArgs(range).days_to_checkin, expectedDaysUntil(28, 12));
  assert.equal(extractSearchArgs(range).period, extractPeriodFromDateRange(range));
  assert.equal(extractPeriodFromDateRange('from 26th of December to 26th of January'), 1);
});

test('parses budgets with k suffix and after dates', () => {
  assert.equal(extractSearchArgs('3 month and 4k').price, 4000);
  assert.equal(extractSearchArgs('year 15k 1br').price, 15000);
  assert.equal(extractSearchArgs('I need housing this year').period, undefined);
  assert.deepEqual(extractSearchArgs('3 bedroom').types, [3]);
  assert.equal(extractSearchArgs('3.5 months').period, 3.5);
  assert.equal(extractSearchArgs('13k AED Maximum').price, 13000);
  assert.equal(
    extractSearchArgs(
      'Want to start contract by 22 nov and 5000 max budget for 4 months',
    ).price,
    5000,
  );
  assert.equal(extractSearchArgs('2-3 month 18000').days_to_checkin, undefined);
  assert.equal(extractSearchArgs('2-3 month 18000').period, 3);
  assert.equal(extractSearchArgs('2-3 month 18000').price, 18000);
});

test('parses informal RU lead with budget range and Dec dates', () => {
  const msg =
    'Добрый день! Я иду квартиру 7-9 000 дерхам на двоих на месяц, с 8-15 декабря по 8-15 января, может и дольше 2 человека';
  const args = extractSearchArgs(msg);
  assert.equal(args.price, 9000);
  assert.equal(args.period, 1);
  assert.equal(args.guests, 2);
  assert.deepEqual(args.types || [], []);
  assert.ok(args.days_to_checkin != null && args.days_to_checkin > 0);
  assert.ok(extractDaysToCheckin(msg) != null);
  const follow = extractSearchArgs('район бз разницы, студия');
  assert.equal(follow.areaFlexible, true);
  assert.deepEqual(follow.types, [0]);
});

test('get_min_price and ladder use period, not scalar month only', () => {
  const ladder = convertPriceVariants(sample[0]);
  assert.equal(getPriceToCheck(ladder, 1), 6599);
  assert.equal(getPriceToCheck(ladder, 6), 6199);
  assert.equal(getPriceToCheck(ladder, 12), 5499);
  assert.equal(getPriceToCheck(ladder, null), 5499);

  assert.equal(getMinPrice([0], 1, 1).min_price, 6599);
  assert.equal(getMinPrice([0], 1, 12).min_price, 5499);
  assert.equal(getMinPrice([0], 1, null).min_price, 6599);
});

test('HK up-to period label -3 months covers stays of 1 to 3 months', () => {
  const ladder = convertPriceVariants({
    priceUnit: 'month',
    price: 9920,
    priceVariants: [
      { period: '-3 months', price: '9920' },
      { period: '4-6 months', price: '10720' },
      { period: '7-12 months', price: '9120' },
    ],
  });
  assert.equal(getPriceToCheck(ladder, 1), 9920);
  assert.equal(getPriceToCheck(ladder, 3), 9920);
  assert.equal(getPriceToCheck(ladder, 5), 10720);
  assert.equal(getPriceToCheck(ladder, 12), 9120);
});

test('HK period ranges match stay length, not first edition only', () => {
  const ladder = convertPriceVariants({
    priceUnit: 'month',
    price: 14400,
    priceVariants: [
      { period: '6-12 months', price: '14400' },
      { period: '1-2 months', price: '15400' },
      { period: '3-5 months', price: '16400' },
    ],
  });
  assert.equal(getPriceToCheck(ladder, 1), 15400);
  assert.equal(getPriceToCheck(ladder, 2), 15400);
  assert.equal(getPriceToCheck(ladder, 4), 16400);
  assert.equal(getPriceToCheck(ladder, 8), 14400);
  assert.equal(getPriceToCheck(ladder, null), 14400);
});

test('HK 72.1 five months is 3-5 band, not 6-12 promo', () => {
  const item = {
    priceUnit: 'month',
    price: 9520,
    priceVariants: [
      { period: '1-2 months', price: '9520' },
      { period: '3-5 months', price: '10320' },
      { period: '6-12 months', price: '8720' },
    ],
  };
  const ladder = convertPriceVariants(item);
  assert.equal(getPriceToCheck(ladder, 5), 10320);
  assert.equal(getPriceToCheck(ladder, 6), 8720);
  assert.notEqual(getPriceToCheck(ladder, 5), 8720);
});

test('catalog availableFrom label drops a leading From for client quotes', () => {
  assert.equal(catalogAvailableFromLabel('From 7 January'), '7 January');
  assert.equal(catalogAvailableFromLabel('November'), 'November');
  assert.equal(catalogAvailableFromLabel('Immediately'), 'Immediately');
});

test('badge availableFrom dates parse for move-in fit', () => {
  assert.ok(parseIsoDate('From 7 January'));
  assert.ok(parseIsoDate('Now'));
  assert.ok(parseIsoDate('Immediately'));
  assert.ok(parseIsoDate('November'));
  assert.ok(parseIsoDate('Till 21 December'));
  const fit = unitFitsMoveIn('From 7 January', '15-01-2027');
  assert.equal(fit.known, true);
  assert.equal(fit.fits, true);
  const today = new Date();
  const todayDd = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  assert.equal(unitFitsMoveIn('November', todayDd).known, true);
  assert.equal(unitFitsMoveIn('November', todayDd).fits, true);
  const soon = new Date();
  soon.setDate(soon.getDate() + 5);
  const soonDd = `${String(soon.getDate()).padStart(2, '0')}-${String(soon.getMonth() + 1).padStart(2, '0')}-${soon.getFullYear()}`;
  assert.equal(unitFitsMoveIn('Immediately', soonDd).fits, true);
  assert.equal(unitFitsMoveIn('Immediately', '15-01-2027').fits, false);
  assert.equal(unitFitsMoveIn('Immediately', '15-01-2027').reason, 'after_max_window');
  const inWindow = new Date();
  inWindow.setDate(inWindow.getDate() + 5);
  const inWindowDd = `${String(inWindow.getDate()).padStart(2, '0')}-${String(inWindow.getMonth() + 1).padStart(2, '0')}-${inWindow.getFullYear()}`;
  const pastFrom = unitFitsMoveIn('From 28 December', inWindowDd);
  assert.equal(pastFrom.known, true);
  assert.equal(pastFrom.fits, true);
  const till = parseIsoDate('Till 21 December');
  const fromDay = parseIsoDate('From 21 December');
  assert.ok(till && fromDay && till.getTime() > fromDay.getTime());
  const fromLabel = catalogAvailableFromDate('From 21 December');
  const fromParsed = parseIsoDate('From 21 December');
  assert.equal(
    fromLabel,
    `${String(fromParsed.getDate()).padStart(2, '0')}-${String(fromParsed.getMonth() + 1).padStart(2, '0')}-${fromParsed.getFullYear()}`,
  );
});

test('14-day max move-in window from availability', () => {
  assert.equal(unitFitsMoveIn('26 December 2026', '15-01-2027').fits, false);
  assert.equal(unitFitsMoveIn('26 December 2026', '15-01-2027').reason, 'after_max_window');
  assert.equal(unitFitsMoveIn('26 December 2026', '05-01-2027').fits, true);
  assert.equal(unitFitsMoveIn('From 11 January 2027', '16-01-2027').fits, true);
  assert.equal(unitFitsMoveIn('From 11 January 2027', '01-01-2027').reason, 'before_available');
  assert.equal(unitFitsMoveIn('From 7 January 2027', '15-01-2027').fits, true);
});

test('move-in window keeps a unit that fits any day of the window', () => {
  assert.equal(unitFitsMoveIn('Immediately', '20-01-2027').fits, false);
  assert.equal(unitFitsMoveInWindow('Immediately', '10-01-2027', '20-01-2027').fits, true);
  const found = searchApartments({
    types: [2],
    price: 25000,
    period: 12,
    area: ['Causeway Bay'],
    move_in_date: '20-01-2027',
    move_in_window_start: '10-01-2027',
  }, [{
    uid: '78',
    apartmentId: 78,
    title: '2BR Causeway Bay',
    link: 'https://colife.hk/tproduct/78',
    area: 'Causeway Bay',
    type: '2br Apartment',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 20400,
    availableFrom: 'Immediately',
    priceVariants: [{ period: '12 months', price: '20400' }],
  }]);
  assert.equal((found.apartments || []).length, 1);
  const missed = searchApartments({
    types: [2],
    price: 25000,
    period: 12,
    area: ['Causeway Bay'],
    move_in_date: '20-01-2027',
  }, [{
    uid: '78',
    apartmentId: 78,
    title: '2BR Causeway Bay',
    link: 'https://colife.hk/tproduct/78',
    area: 'Causeway Bay',
    type: '2br Apartment',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 20400,
    availableFrom: 'Immediately',
    priceVariants: [{ period: '12 months', price: '20400' }],
  }]);
  assert.equal((missed.apartments || []).length, 0);
});

test('catalogMoveInMissKind detects late move-in against current rooms', () => {
  const catalog = [
    {
      apartmentId: 152,
      uid: 152,
      type: 'Single room',
      area: 'Mong Kok',
      link: 'https://colife.hk/tproduct/152',
      availableFrom: 'December',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
    },
  ];
  const late = new Date();
  late.setDate(late.getDate() + 60);
  const lateDd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  assert.equal(
    catalogMoveInMissKind(
      { types: [10], price: 10000, period: 12 },
      catalog,
      lateDd,
    ),
    'after_max_window',
  );
});

test('period outside ladder is not covered and has no price', () => {
  const onlyOne = convertPriceVariants({
    priceUnit: 'month',
    price: 10000,
    priceVariants: [{ period: '1 month', price: '10000' }],
  });
  assert.equal(periodCoveredByLadder(onlyOne, 1), true);
  assert.equal(periodCoveredByLadder(onlyOne, 3), false);
  assert.equal(getPriceToCheck(onlyOne, 3), null);
  assert.equal(getPriceToCheck(onlyOne, 1), 10000);
});

test('same-day month date is today not next year', () => {
  const now = new Date();
  const dd = now.getDate();
  const months = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ];
  const mon = months[now.getMonth()];
  assert.equal(extractDaysToCheckin(`${mon} ${dd}`), 0);
  assert.equal(extractDaysToCheckin(`${dd} ${mon}`), 0);
});

test('normalizeMoveInDate bumps past years forward', () => {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const pastYear = now.getFullYear() - 1;
  const bumped = normalizeMoveInDate(`${dd}-${mm}-${pastYear}`);
  assert.match(String(bumped), new RegExp(`^${dd}-${mm}-${now.getFullYear()}$`));
  assert.match(String(normalizeMoveInDate('2025-01-10')), /^\d{2}-\d{2}-202[67]$/);
  const future = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const futureDd = `${String(future.getDate()).padStart(2, '0')}-${String(future.getMonth() + 1).padStart(2, '0')}-${future.getFullYear()}`;
  assert.equal(normalizeMoveInDate(futureDd), futureDd);
});

test('normalizeMoveInDate resolves tomorrow/сегодня relative words', () => {
  const tomorrow = normalizeMoveInDate('завтра');
  const today = normalizeMoveInDate('сегодня');
  const enTomorrow = normalizeMoveInDate('tomorrow');
  assert.match(String(tomorrow), /^\d{2}-\d{2}-\d{4}$/);
  assert.match(String(today), /^\d{2}-\d{2}-\d{4}$/);
  assert.match(String(enTomorrow), /^\d{2}-\d{2}-\d{4}$/);
  assert.notEqual(tomorrow, 'завтра');
  const now = new Date();
  const expectedToday = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
  assert.equal(today, expectedToday);
  assert.equal(normalizeMoveInDate('asap please'), expectedToday);
  assert.equal(normalizeMoveInDate('in 3 days'), moveInDateFromDays(3));
  assert.equal(normalizeMoveInDate('через 2-3 недели'), moveInDateFromDays(21));
  assert.match(String(normalizeMoveInDate('next week')), /^\d{2}-\d{2}-\d{4}$/);
});

test('resolveMoveInDateInput keeps hydrate days when model past absolute date', () => {
  const expected = moveInDateFromDays(21);
  assert.equal(
    resolveMoveInDateInput('2026-05-26', { daysToCheckin: 21 }),
    expected,
  );
  assert.equal(
    resolveMoveInDateInput('2026-06-11', { daysToCheckin: 14 }),
    moveInDateFromDays(14),
  );
  assert.equal(resolveMoveInDateInput('через 2-3 недели'), expected);
  const future = new Date();
  future.setMonth(future.getMonth() + 6);
  const futureIso = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
  assert.equal(
    resolveMoveInDateInput(futureIso, { daysToCheckin: 21 }),
    normalizeMoveInDate(futureIso),
  );
});

test('searchApartments quotes band price when period known', () => {
  const hk = [
    {
      uid: '72',
      apartmentId: 72,
      title: 'Single Room 72.1',
      link: 'https://colife.hk/x',
      area: 'HKU',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      priceUnit: 'month',
      price: 9520,
      priceVariants: [
        { period: '1-2 months', price: '9520' },
        { period: '3-5 months', price: '10320' },
        { period: '6-12 months', price: '8720' },
      ],
      availableFrom: 'November',
      text: 'room',
    },
  ];
  const withPeriod = searchApartments(
    { area: ['HKU'], price: 20000, period: 5, exclude_ids: [] },
    hk,
  );
  assert.equal(withPeriod.apartments[0].apartment.price, 10320);
  assert.equal(withPeriod.apartments[0].apartment.priceForPeriod, 10320);
  const noPeriod = searchApartments(
    { area: ['HKU'], price: 20000, exclude_ids: [] },
    hk,
  );
  assert.equal(noPeriod.apartments[0].apartment.price, 9520);
  assert.equal(noPeriod.apartments[0].apartment.priceForPeriod, undefined);
});

test('classify_budget_target target vs out_of_budget', () => {
  assert.equal(
    classifyBudgetTarget({ price: 7000, days_to_checkin: 90 }, sample).category,
    undefined,
  );

  const ok = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 20, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(ok.category, 'target');
  assert.match(ok.agentInstruction, /qualify_lead|target|supertarget/i);

  const target = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 45, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(target.category, 'target');

  const needPeriod = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 45, exclude_ids: [] },
    sample,
  );
  assert.equal(needPeriod.category, undefined);
  assert.match(needPeriod.agentInstruction, /Stay length|period/i);

  const oobWithoutPeriod = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 1000, days_to_checkin: 10, exclude_ids: [] },
    sample,
  );
  assert.equal(oobWithoutPeriod.category, undefined);
  assert.match(oobWithoutPeriod.agentInstruction, /Stay length|period/i);

  const oob = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 1000, days_to_checkin: 10, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(oob.category, 'out_of_budget');

  const urgentOobWithoutPeriod = classifyBudgetTarget(
    { price: 4000, days_to_checkin: 0, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentOobWithoutPeriod.category, undefined);

  // Today/tomorrow: OOB when budget is below absolute catalog min (no flex).
  const urgentOob = classifyBudgetTarget(
    { price: 4000, days_to_checkin: 0, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentOob.category, 'out_of_budget');
  assert.equal(urgentOob.min_price, 6599);

  // Today/tomorrow + budget OK → always supertarget even without exact match.
  const urgentSt = classifyBudgetTarget(
    { area: ['Mars'], types: [0], price: 20000, days_to_checkin: 1, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentSt.category, 'supertarget');
  assert.equal(urgentSt.hasMatch, false);

  const oobForMonth = classifyBudgetTarget(
    { price: 6000, days_to_checkin: 10, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(oobForMonth.category, 'out_of_budget');
  assert.equal(oobForMonth.min_price, 6599);

  const okForYear = classifyBudgetTarget(
    { price: 6000, days_to_checkin: 10, period: 12, exclude_ids: [] },
    sample,
  );
  assert.notEqual(okForYear.category, 'out_of_budget');

  const areaMiss = classifyBudgetTarget(
    { area: ['Mars'], types: [0], price: 20000, days_to_checkin: 10, period: 1, exclude_ids: [] },
    sample,
  );
  assert.notEqual(areaMiss.category, 'out_of_budget');
  assert.equal(areaMiss.hasMatch, false);
});

test('beginning of January resolves to the 1st', () => {
  assert.equal(extractDaysToCheckin('Beginning of January'), expectedDaysUntil(1, 1));
  assert.equal(extractDaysToCheckin('early January'), expectedDaysUntil(1, 1));
  assert.equal(extractDaysToCheckin('mid January'), expectedDaysUntil(10, 1));
  assert.equal(extractDaysToCheckin('late January'), expectedDaysUntil(20, 1));
  assert.equal(extractDaysToCheckin('начало января'), expectedDaysUntil(1, 1));
});

test('search sorts by price and fills the batch with slight over-budget alternatives', () => {
  const rooms = [
    { id: 1, price: 9920 },
    { id: 2, price: 10350 },
    { id: 3, price: 10400 },
    { id: 4, price: 9800 },
  ].map((row) => ({
    uid: String(row.id),
    apartmentId: row.id,
    title: `Single Room ${row.id}`,
    link: `https://colife.hk/tproduct/${row.id}`,
    area: 'Sai Ying Pun',
    type: 'Single room',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: row.price,
    priceVariants: [{ period: '1-3 months', price: String(row.price) }],
    availableFrom: 'December',
  }));
  const hit = searchApartments({ price: 10000, types: [10], exclude_ids: [] }, rooms);
  const ids = (hit.apartments || []).map((row) => row.apartment.apartmentId);
  assert.deepEqual(ids.slice(0, 2), [4, 1]);
  assert.ok(ids.includes(2));
  assert.ok((hit.apartments || []).some((row) => row.apartment.comment));
});

test('classify out_of_budget when no in-budget rooms fit the move-in date', () => {
  const rooms = [
    {
      uid: '11',
      apartmentId: 11,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/11',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1-3 months', price: '9920' }],
      availableFrom: 'December',
    },
  ];
  const late = new Date();
  late.setDate(late.getDate() + 40);
  const dd = `${String(late.getDate()).padStart(2, '0')}-${String(late.getMonth() + 1).padStart(2, '0')}-${late.getFullYear()}`;
  const classified = classifyBudgetTarget(
    {
      price: 10000,
      types: [10],
      period: 1,
      days_to_checkin: 40,
      move_in_date: dd,
    },
    rooms,
  );
  assert.equal(classified.category, 'out_of_budget');
});

test('classify ignores already shown rooms when an in-budget unit still exists', () => {
  const rooms = [
    {
      uid: '11',
      apartmentId: 11,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/11',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1-3 months', price: '9920' }],
      availableFrom: 'December',
    },
  ];
  const classified = classifyBudgetTarget(
    {
      price: 10000,
      types: [10],
      period: 1,
      days_to_checkin: 10,
      move_in_date: moveInDateFromDays(10),
      exclude_ids: [11],
    },
    rooms,
  );
  assert.notEqual(classified.category, 'out_of_budget');
});

test('next batch continues past the +10% flex cap', () => {
  const rooms = [
    { id: 1, price: 9920 },
    { id: 2, price: 11400 },
  ].map((row) => ({
    uid: String(row.id),
    apartmentId: row.id,
    title: `Single Room ${row.id}`,
    link: `https://colife.hk/tproduct/${row.id}`,
    area: 'Sai Ying Pun',
    type: 'Single room',
    rentType: 'R2R',
    category: 'A',
    price: row.price,
    priceVariants: [{ period: '1-3 months', price: String(row.price) }],
    availableFrom: 'December',
  }));
  const first = searchApartments({ price: 10000, types: [10], exclude_ids: [] }, rooms);
  assert.equal(first.apartments?.[0]?.apartment?.apartmentId, 1);
  const next = searchApartments(
    { price: 10000, types: [10], exclude_ids: [1], nextBatch: true },
    rooms,
  );
  assert.equal(next.apartments?.[0]?.apartment?.apartmentId, 2);
  assert.equal(next.apartments?.[0]?.apartment?.price, 11400);
});

test('get_min_price on a move-in date uses the same fit window as search', () => {
  setApartmentsCache([
    {
      uid: '21',
      apartmentId: 21,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/21',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1-3 months', price: '9920' }],
      availableFrom: 'December',
    },
    {
      uid: '22',
      apartmentId: 22,
      title: 'Single Room unknown date',
      link: 'https://colife.hk/tproduct/22',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 12900,
      priceVariants: [{ period: '1-3 months', price: '12900' }],
      availableFrom: '',
    },
  ], 2);
  assert.equal(getMinPrice([10], 2, null, moveInDateFromDays(10)).min_price, 9920);
  assert.equal(getMinPrice([10], 2, null, moveInDateFromDays(10), 2).error, 'not_found');
});

test('empty-search probe asks stay only when a longer stay opens options', () => {
  const rooms = [
    {
      uid: '31',
      apartmentId: 31,
      title: 'Single Room ladder',
      link: 'https://colife.hk/tproduct/31',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10720,
      priceVariants: [
        { period: '4-6 months', price: '10720' },
        { period: '7-12 months', price: '9120' },
      ],
      availableFrom: 'December',
    },
  ];
  const moveIn = moveInDateFromDays(10);
  const closest = searchApartments({
    types: [10],
    price: 9000,
    period: 5,
    move_in_date: moveIn,
  }, rooms);
  assert.equal(closest.apartments?.[0]?.apartment?.apartmentId, 31);
  assert.match(closest.apartments?.[0]?.apartment?.comment || '', /higher|budget/i);
  const probe = probeEmptySearchFlex({
    types: [10],
    price: 9000,
    period: 5,
    move_in_date: moveIn,
  }, rooms, { sharing: true });
  assert.equal(probe.kind, 'period');
  assert.equal(probe.period, 12);
  const after = searchApartments({
    types: [10],
    price: 9000,
    period: 12,
    move_in_date: moveIn,
  }, rooms);
  assert.ok((after.apartments || []).length >= 1);
});

test('empty-search probe asks earlier move-in when budget cannot help', () => {
  const rooms = [
    {
      uid: '32',
      apartmentId: 32,
      title: 'Single Room Mong Kok',
      link: 'https://colife.hk/tproduct/32',
      area: 'Mong Kok',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9200,
      priceVariants: [{ period: '7-12 months', price: '8400' }],
      availableFrom: 'December',
    },
  ];
  const late = moveInDateFromDays(60);
  const miss = searchApartments({
    types: [10, 11],
    price: 10000,
    period: 12,
    move_in_date: late,
  }, rooms);
  assert.equal(miss.error, 'not_found');
  const probe = probeEmptySearchFlex({
    types: [10, 11],
    price: 10000,
    period: 12,
    move_in_date: late,
  }, rooms, { sharing: true, dateMissKind: 'after_max_window' });
  assert.equal(probe.kind, 'move_in');
  assert.ok(probe.moveIn);
  const after = searchApartments({
    types: [10, 11],
    price: 10000,
    period: 12,
    move_in_date: probe.moveIn,
  }, rooms);
  assert.ok((after.apartments || []).length >= 1);
  const budgetProbe = probeEmptySearchFlex({
    types: [10, 11],
    price: 20000,
    period: 12,
    move_in_date: late,
  }, rooms, { sharing: true, dateMissKind: 'after_max_window' });
  assert.equal(budgetProbe.kind, 'move_in');
  assert.match(
    emptySearchProbeSafetyText(probe, 'en', 'HKD'),
    new RegExp(`move-in ${probe.moveIn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
  assert.match(
    emptySearchProbeSafetyText(probe, 'yue', 'HKD'),
    new RegExp(`入住。呢個日期得唔得|${probe.moveIn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
});

test('first search offers the closest option above budget', () => {
  const rooms = [
    {
      uid: '41',
      apartmentId: 41,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/41',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 12000,
      priceVariants: [{ period: '1-3 months', price: '12000' }],
      availableFrom: 'December',
    },
  ];
  const hit = searchApartments({ price: 10000, types: [10], exclude_ids: [] }, rooms);
  assert.equal(hit.apartments?.[0]?.apartment?.apartmentId, 41);
  assert.equal(hit.apartments?.[0]?.apartment?.price, 12000);
  assert.match(hit.apartments?.[0]?.apartment?.comment || '', /higher|budget/i);
});

test('apartment search with no in-budget apartment offers dearer apartments without rooms', () => {
  const catalog = [
    {
      uid: '51',
      apartmentId: 51,
      title: '2BR Apartment, Mei Sun Lau, HKU',
      link: 'https://colife.hk/tproduct/51',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '12 months', price: '20400' }],
      availableFrom: 'December',
    },
    {
      uid: '52',
      apartmentId: 52,
      title: 'Single Room, Bowrington building, Wan Chai',
      link: 'https://colife.hk/tproduct/52',
      area: 'Wan Chai',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '12 months', price: '10400' }],
      availableFrom: 'December',
    },
    {
      uid: '53',
      apartmentId: 53,
      title: '3BR Apartment, Grand Fortune Mansion, Kennedy Town',
      link: 'https://colife.hk/tproduct/53',
      area: 'Kennedy Town',
      type: '3BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 34800,
      priceVariants: [{ period: '12 months', price: '31800' }],
      availableFrom: 'December',
    },
  ];
  const namedEmpty = searchApartments({
    area: ['Central'],
    types: [0, 1, 2, 3],
    price: 13000,
    period: 12,
    exclude_ids: [],
  }, catalog);
  assert.equal(namedEmpty.error, 'not_found');
  const hit = searchApartments({
    types: [0, 1, 2, 3],
    price: 13000,
    period: 12,
    exclude_ids: [],
  }, catalog);
  const types = (hit.apartments || []).map((row) => row.apartment.type);
  const prices = (hit.apartments || []).map((row) => Number(row.apartment.priceForPeriod ?? row.apartment.price));
  assert.ok(types.some((type) => /apartment/i.test(type)));
  assert.equal(types.some((type) => /single room/i.test(type)), false);
  assert.ok(prices.some((price) => price > 13000));
  assert.ok((hit.apartments || []).every((row) => String(row.apartment.link || '').includes('/tproduct/')));
});

test('couple occupancy floor keeps cheap rooms out of the mixed apartment offer', () => {
  const catalog = [
    {
      uid: '61',
      apartmentId: 61,
      title: '2BR Apartment, Mei Sun Lau, HKU',
      link: 'https://colife.hk/tproduct/61',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '12 months', price: '20400' }],
      availableFrom: 'December',
    },
    {
      uid: '62',
      apartmentId: 62,
      title: 'Single Room, Bowrington building, Wan Chai',
      link: 'https://colife.hk/tproduct/62',
      area: 'Wan Chai',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 10400,
      priceVariants: [{ period: '12 months', price: '10400' }],
      availableFrom: 'December',
    },
  ];
  const hit = searchApartments({
    types: [0, 1, 2, 3],
    price: 13000,
    period: 12,
    guests: 2,
    occupancyCurrency: 'HKD',
    exclude_ids: [],
  }, catalog);
  assert.equal((hit.apartments || []).some((row) => /single room/i.test(row.apartment.type)), false);
  assert.ok((hit.apartments || []).some((row) => Number(row.apartment.priceForPeriod ?? row.apartment.price) > 13000));
});

test('OOB reject ladder walks stay and type instead of the next same-type pack', () => {
  const state = createDialogState();
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.budget = 8000;
  state.period = 6;
  state.types = [10];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  state.extras.offerFeedbackDone = true;
  state.extras.lastOfferRejected = true;
  assert.equal(oobRejectLadderDue(state), true);
  state.extras.clientIntent = { moreOptions: true };
  assert.equal(oobRejectLadderDue(state), false);
  state.extras.clientIntent = {};
  const catalog = [
    {
      uid: '1',
      apartmentId: 1,
      title: 'Single Room 1',
      link: 'https://colife.hk/tproduct/1',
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
  ];
  const steps = nextOobRejectLadderSteps(state, catalog, {
    types: [10],
    period: 6,
    price: 8000,
    area: [],
    move_in_date: '28-12-2026',
  });
  assert.ok(steps.some((step) => Number(step.period) === 12 && !step.types));
  assert.ok(steps.some((step) => Array.isArray(step.types) && step.types.includes(11)));
  assert.ok(steps.some((step) => Boolean(step.moveIn) && step.moveIn !== '28-12-2026'));
});

test('apartment search offers other apartments before rooms', () => {
  const catalog = [
    {
      uid: '201',
      apartmentId: 201,
      title: '2BR Apartment HKU',
      link: 'https://colife.hk/tproduct/201',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '1-3 months', price: '22400' }],
      availableFrom: 'now',
    },
    {
      uid: '202',
      apartmentId: 202,
      title: 'Studio Sai Ying Pun',
      link: 'https://colife.hk/tproduct/202',
      area: 'Sai Ying Pun',
      type: 'Studio',
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '1-3 months', price: '22900' }],
      availableFrom: 'now',
    },
    {
      uid: '203',
      apartmentId: 203,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/203',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1-3 months', price: '9920' }],
      availableFrom: 'now',
    },
  ];
  const hit = searchApartments({ types: [1], price: 25000, period: 3 }, catalog);
  const types = (hit.apartments || []).map((row) => row.apartment.type);
  assert.ok(types.includes('2BR Apartment') || types.includes('Studio'));
  assert.ok((hit.apartments || []).some((row) => /apartment|studio/i.test(row.apartment.type)));
  assert.notEqual(types[0], 'Single room');
  const firstRoom = types.findIndex((type) => type === 'Single room');
  assert.ok(firstRoom === -1 || firstRoom >= 2);
});

test('missing catalog 1BR is skipped and other apartments are searched', () => {
  const catalog = [
    {
      uid: '201',
      apartmentId: 201,
      title: '2BR Apartment HKU',
      link: 'https://colife.hk/tproduct/201',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '1-3 months', price: '22400' }],
      availableFrom: 'now',
    },
    {
      uid: '202',
      apartmentId: 202,
      title: 'Studio Sai Ying Pun',
      link: 'https://colife.hk/tproduct/202',
      area: 'Sai Ying Pun',
      type: 'Studio',
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '1-3 months', price: '22900' }],
      availableFrom: 'now',
    },
    {
      uid: '203',
      apartmentId: 203,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/203',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1-3 months', price: '9920' }],
      availableFrom: 'now',
    },
  ];
  assert.deepEqual(skipMissingCatalogApartmentTypes([1], catalog), [0, 2]);
  assert.deepEqual(
    skipMissingCatalogApartmentTypes([1], [...catalog, { ...catalog[0], type: '1br Apartment', uid: '204', apartmentId: 204 }]),
    [1],
  );
  const hit = searchApartments({ types: [1], price: 15000, period: 3 }, catalog);
  const types = (hit.apartments || []).map((row) => row.apartment.type);
  assert.ok(types.length);
  assert.ok(types.every((type) => /apartment|studio/i.test(type)));
  assert.equal(types.some((type) => /single room/i.test(type)), false);
  setApartmentsCache(catalog, 2);
  assert.equal(getMinPrice([1], 2, 3).min_price, 22400);
  const oobState = createDialogState();
  oobState.activeScenario = 'out_of_budget';
  oobState.category = 'out_of_budget';
  oobState.types = [2];
  oobState.shownLinks = ['https://colife.hk/tproduct/201'];
  oobState.extras.offerFeedbackDone = true;
  oobState.extras.lastOfferRejected = true;
  const steps = nextOobRejectLadderSteps(oobState, catalog, {
    types: [2],
    period: 3,
    price: 15000,
    area: [],
    move_in_date: '10-01-2027',
  });
  assert.equal(steps.some((step) => Array.isArray(step.types) && step.types.includes(1)), false);
  assert.equal(steps.some((step) => Array.isArray(step.types) && step.types.includes(0)), true);
});

test('housingBoth search keeps apartments in the first pack', () => {
  const catalog = [
    {
      uid: '301',
      apartmentId: 301,
      title: '2BR Apartment HKU',
      link: 'https://colife.hk/tproduct/301',
      area: 'HKU',
      type: '2BR Apartment',
      rentType: 'R2R',
      category: 'A',
      price: 22400,
      priceVariants: [{ period: '1 month', price: '22400' }],
      availableFrom: 'now',
    },
    {
      uid: '302',
      apartmentId: 302,
      title: 'Studio Central',
      link: 'https://colife.hk/tproduct/302',
      area: 'Central',
      type: 'Studio',
      rentType: 'R2R',
      category: 'A',
      price: 23500,
      priceVariants: [{ period: '1 month', price: '23500' }],
      availableFrom: 'now',
    },
    {
      uid: '303',
      apartmentId: 303,
      title: 'Single Room Sai Ying Pun',
      link: 'https://colife.hk/tproduct/303',
      area: 'Sai Ying Pun',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 9920,
      priceVariants: [{ period: '1 month', price: '9920' }],
      availableFrom: 'now',
    },
    {
      uid: '304',
      apartmentId: 304,
      title: 'Single Room Kennedy Town',
      link: 'https://colife.hk/tproduct/304',
      area: 'Kennedy Town',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      price: 11250,
      priceVariants: [{ period: '1 month', price: '11250' }],
      availableFrom: 'now',
    },
  ];
  const hit = searchApartments({ types: [0, 1, 2, 3, 10, 11], price: 30000, period: 1 }, catalog);
  const rows = hit.apartments || [];
  assert.ok(rows.some((row) => /apartment|studio/i.test(row.apartment.type)));
  assert.ok(rows.some((row) => /single room/i.test(row.apartment.type)));
});

test('stay-until after a saved move-in writes the stay length', () => {
  assert.equal(extractStayUntilPeriod('I will stay until around mid May', '21-02-2027'), 3);
  assert.equal(extractStayUntilPeriod('until around mid May', null), undefined);
});

test('unanswered qualify flex omits missing budget and stay filters', () => {
  const state = createDialogState();
  state.area = ['JVC'];
  assert.equal((searchQualifyFlexOffers(state, sample, []).apartments || []).length, 0);
  const today = new Date();
  state.routingMoveInDate = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  const catalog = sample.map((item) => ({ ...item, availableFrom: 'now' }));
  const found = searchQualifyFlexOffers(state, catalog, []);
  assert.ok((found.apartments || []).length >= 1);
  assert.ok((found.apartments || []).length <= 3);
});
