/**
 * Product / routing knobs (not secrets — secrets stay in .env).
 */
export default {
  search: {
    maxResults: 3,
    maxResultsAll: 5,
    priceFlex: 1.1,
    preferRentType: 'R2R',
    preferCategory: 'A',
  },
  classify: {
    maxDays: 60,
    unlimitedBudget: 99999,
  },
  testListingUids: [
    '518952402443',
    '791862827053',
    '840803611863',
    '653301849363',
  ],
};
