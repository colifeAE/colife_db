import olBotConfig from '../config/ol-bot.js';

/**
 * Single apartment-type vocabulary: search rooms int ↔ catalog label ↔ CRM key.
 */

/** @type {Array<{ rooms: number, catalog: string, crm: string }>} */
export const ROOM_TYPES = [
  { rooms: 0, catalog: 'Studio', crm: 'studio' },
  { rooms: 1, catalog: '1br Apartment', crm: '1_bedroom' },
  { rooms: 2, catalog: '2br Apartment', crm: '2_bedroom' },
  { rooms: 3, catalog: '3br Apartment', crm: '3_bedroom' },
  { rooms: 10, catalog: 'Single room', crm: 'single_room' },
  { rooms: 11, catalog: 'Ensuite room', crm: 'ensuite_room' },
];

/**
 * @param {number|null|undefined} rooms
 * @returns {string}
 */
export function typeToLabel(rooms) {
  const row = ROOM_TYPES.find((r) => r.rooms === Number(rooms));
  return row ? row.catalog : '';
}

/**
 * @param {number|null|undefined} rooms
 * @returns {string|null}
 */
export function apartmentTypeFromRooms(rooms) {
  const row = ROOM_TYPES.find((r) => r.rooms === Number(rooms));
  return row ? row.crm : null;
}

const CRM_APARTMENT_TYPE_KEYS = new Set([
  'bedspace',
  'partition',
  'room',
  ...ROOM_TYPES
    .map((row) => row.crm)
    .filter((crm) => crm !== 'single_room' && crm !== 'ensuite_room'),
]);

/**
 * Bitrix OL Bot Apartment Type has Room, not Single/Ensuite.
 * Generic apartment is not a CRM enum and is omitted from the leave snapshot.
 *
 * @param {string|null|undefined} apartmentType
 * @returns {string|null}
 */
export function crmApartmentTypeKey(apartmentType) {
  const key = String(apartmentType || '').trim();
  if (!key) return null;
  if (key === 'single_room' || key === 'ensuite_room' || key === 'room') return 'room';
  return CRM_APARTMENT_TYPE_KEYS.has(key) ? key : null;
}

/**
 * Catalog / tool type label → rooms filter code.
 *
 * @param {string|null|undefined} type
 * @returns {number|null}
 */
export function roomsFromCatalogType(type) {
  const t = String(type || '').toLowerCase();
  if (/\bensuite\b/.test(t)) return 11;
  if (/\bsingle\s*room\b/.test(t)) return 10;
  if (/\bstudio\b|студи/.test(t)) return 0;
  if (/\b3\s*br\b|\b3\b.*bed|\b3\s*bedroom/.test(t)) return 3;
  if (/\b2\s*br\b|\b2\b.*bed|\b2\s*bedroom/.test(t)) return 2;
  if (/\b1\s*br\b|\b1\b.*bed|\b1\s*bedroom/.test(t)) return 1;
  return null;
}

/** Whole-apartment catalog codes (studio–3BR), excluding Single/Ensuite rooms. */
export const APARTMENT_TYPE_CODES = [0, 1, 2, 3];

/** Sharing catalog codes (Single / Ensuite rooms). */
export const SHARING_TYPE_CODES = [10, 11];

/**
 * Guest count from saved residents / extras.guests.
 *
 * @param {object|null|undefined} state
 * @returns {number|null}
 */
export function occupancyGuestCount(state) {
  const guests = Number(state?.extras?.guests);
  if (Number.isFinite(guests) && guests > 0) return guests;
  const residents = String(state?.residents || '');
  if (residents === 'alone') return 1;
  if (residents === 'couple') return 2;
  if (residents === 'family' || residents === 'friends') return 3;
  return null;
}

/**
 * HK catalog floor for two or more guests. AED catalog keeps its own prices.
 *
 * @param {number|null|undefined} guests
 * @param {string|null|undefined} [currency]
 * @returns {number}
 */
export function occupancySearchMinPrice(guests, currency = null) {
  if (!(Number(guests) >= 2)) return 0;
  if (String(currency || '').toUpperCase() === 'AED') return 0;
  return Number(olBotConfig.search.coupleMinPriceHkd) || 0;
}

/**
 * Client asked for a whole apartment (not Single/Ensuite/sharing).
 *
 * @param {object|null|undefined} state
 * @returns {boolean}
 */
export function isWholeApartmentIntent(state) {
  return String(state?.apartmentType || '') === 'apartment' && !state?.extras?.housingBoth;
}

/**
 * Sharing / room search intent (catalog Single/Ensuite pool).
 *
 * @param {object|null|undefined} state
 * @returns {boolean}
 */
export function isSharingSearchIntent(state) {
  const aptKey = String(state?.apartmentType || '');
  return (
    state?.activeScenario === 'sharing'
    || state?.category === 'sharing'
    || aptKey === 'room'
    || aptKey === 'single_room'
    || aptKey === 'ensuite_room'
  );
}

/**
 * Search types from dialog intent:
 * - housingBoth → studio–3BR plus Single/Ensuite
 * - apartment (generic) → studio–3BR pool, never Single/Ensuite
 * - sharing / room → Single+Ensuite pool (10/11), never studio–3BR
 * - out_of_budget step-down with one apartment code → keep that code (3→2→1→0)
 * - studio / 1_bedroom / … → only that rooms code
 *
 * @param {object|null|undefined} state
 * @param {unknown} types
 * @returns {number[]}
 */
export function coerceTypesForApartmentIntent(state, types) {
  const incoming = Array.isArray(types)
    ? types.map(Number).filter((n) => Number.isFinite(n))
    : [];
  const aptKey = String(state?.apartmentType || '');
  const oob = state?.activeScenario === 'out_of_budget' || state?.category === 'out_of_budget';
  const onlyApt = incoming.filter((t) => APARTMENT_TYPE_CODES.includes(t));

  if (state?.extras?.housingBoth) {
    return [...APARTMENT_TYPE_CODES, ...SHARING_TYPE_CODES];
  }

  if (isSharingSearchIntent(state) && aptKey !== 'apartment') {
    if (aptKey === 'single_room') return [10];
    if (aptKey === 'ensuite_room') return [11];
    const onlyShare = incoming.filter((t) => SHARING_TYPE_CODES.includes(t));
    return onlyShare.length ? onlyShare : [...SHARING_TYPE_CODES];
  }

  if (aptKey === 'apartment') {
    // OOB scenario step 5: single type is an intentional ladder step — do not re-expand.
    if (oob && onlyApt.length === 1) return onlyApt;
    return [...APARTMENT_TYPE_CODES];
  }
  const specific = ROOM_TYPES.find((r) => r.crm === aptKey && APARTMENT_TYPE_CODES.includes(r.rooms));
  if (specific) {
    return [specific.rooms];
  }
  if (onlyApt.length && onlyApt.length !== incoming.length) return onlyApt;
  return incoming;
}
