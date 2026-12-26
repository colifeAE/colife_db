/**
 * Product / routing knobs (not secrets — secrets stay in .env).
 */
export default {
  search: {
    maxResults: 3,
    maxResultsAll: 5,
    priceFlex: 1.1,
    slightOverBudget: 1.2,
    preferRentType: 'R2R',
    preferCategory: 'A',
    coupleMinPriceHkd: 14000,
  },
  classify: {
    maxDays: 60,
    unlimitedBudget: 99999,
  },
  fxUsd: {
    HKD: 7.8,
    AED: 3.6725,
  },
  testListingUids: [
    '518952402443',
    '791862827053',
    '840803611863',
    '653301849363',
  ],
};
