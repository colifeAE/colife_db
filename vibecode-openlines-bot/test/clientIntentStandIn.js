/**
 * Test stand-in for live client-intent extract. Production runtime does not call this.
 *
 * @param {string} text
 * @returns {object}
 */
export function clientIntentTestStandIn(text) {
  const body = String(text || '');
  const wantsOperator = wantsOperatorStandIn(body);
  const affirmative = looksLikeAffirmativeStandIn(body);
  const negative = looksLikeNegativeStandIn(body);
  return {
    wants_operator: wantsOperator,
    wants_booking: wantsBookingStandIn(body),
    offer_reject: looksLikeOfferRejectStandIn(body, wantsOperator),
    offer_reject_reason: hasOfferRejectReasonStandIn(body, wantsOperator),
    affirmative,
    negative,
    qualify_refusal: looksLikeQualifyRefusalStandIn(body),
    more_options: /\b(any other|more options?|other options?|more listings?|another option|next options?)\b/i.test(body)
      || /ещ[её]\s+вариант|друг(ие|ой)\s+вариант|больше\s+вариант/i.test(body),
    all_options: /(?:show|send|see|list).{0,24}(?:all|every)|(?:all|every)(?:\s+\w+){0,2}\s+(?:available\s+)?(?:options?|listings?|apartments?|rooms?)|все\s+(?:вариант|объявлен)|全部(?:選擇|房源|單位)/iu.test(body),
    area_flexible: /б[еэ]?з\s*разниц|без\s*разницы|любой\s*район|район\s*не\s*важен|смен\p{L}*\s+район|друг(ой|ие)\s+район|area\s*(doesn'?t|does\s*not)\s*matter|any\s*area|no\s*area\s*preference|change\s+(the\s+)?area|another\s+area|other\s+area|different\s+area/iu.test(body),
    image_mention: looksLikeImageMentionStandIn(body),
    greeting_only: /^(hi|hello|hey|привет|здравствуй(?:те)?|добр(?:ый|ое|ого)\s+(?:дн[яь]|вечер|утро)|good\s+(?:morning|afternoon|evening)|你好|哈囉|早晨)(?:\s+there)?[\s!.🙂😊👋]*$/iu.test(body.trim())
      && body.trim().length > 0
      && body.trim().length <= 48,
    language_switch: explicitLanguageSwitchStandIn(body),
    kb_question: /長租|长租|long[- ]?term|long stay|可以長租|can (?:i|we) (?:rent|stay).{0,20}(?:long|year)/i.test(body)
      ? 'long_stay'
      : (/whats?app/i.test(body)
        ? 'whatsapp'
        : (/discount|20\s*%|скидк|折扣|promo/i.test(body) ? 'discount' : null)),
    flex_accept: affirmative || /\b(yes|да|ok|okay|можно|согласен|fits|подходит)\b/i.test(body),
    flex_reject: negative
      || /can(?:no|')t stay|cannot stay|too long|too short|не\s+могу.{0,24}(?:месяц|срок)/i.test(body)
      || /can(?:no|')t move|cannot move|too early|too late|не\s+могу заехать/i.test(body)
      || /not that type|don'?t want|не\s+хочу.{0,20}(?:студи|комнат|тип)/i.test(body),
    sharing_accept: affirmative
      || /\b(yes|ok|okay|room|sharing|coliving)\b/i.test(body)
      || /(?:^|[^\p{L}])(?:да|можно|согласен|комнат\w*|коливинг|шеринг)(?:$|[^\p{L}])/iu.test(body),
  };
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function wantsOperatorStandIn(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/^\s*\/+operator\s*$/i.test(t)) return true;
  if (/скоро\s+направи|направите\s*\??\s*$|переведите\s+(на|к)|connect me|transfer me|send me to (a )?(human|manager|specialist|agent)|when will you (connect|transfer|send)/i.test(t)) {
    return true;
  }
  if (/^\s*(?:operator|manager|human|agent|специалист|оператор|менеджер)\s*\??\s*$/i.test(t)) return true;
  return /(^|[^\p{L}\p{N}_])(оператор|менеджер|человек|живой|сотрудник|operator|human|agent|manager|specialist)(?=[^\p{L}\p{N}_]|$)/iu.test(t)
    && /(позов|нужен|хочу|want|call|need|speak|talk|connect|свяж|перевед|please|пожалуйста|направи)/i.test(t);
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function wantsBookingStandIn(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  return (
    /(?:^|[^\p{L}\p{N}])(?:хочу\s+)?(?:забронировать|записаться\s+на\s+просмотр|просмотр)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\b((?:can|could|may)\s+i\s+book(?:\s+(this|it|the\s+(unit|room|apartment|one)))?|book\s+(this|it|the\s+(unit|room|apartment|one))|i('?d| would) like to (book|view)|schedule\s+(a\s+)?(?:viewing|visit)|(?:can|could|may)\s+we\s+visit|ready to (book|view)|proceed with (the )?book)\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:да[,!]?\s+)?(?:бронь|бронируем|берём|берем)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  );
}

/**
 * @param {string} text
 * @param {boolean} wantsOperator
 * @returns {boolean}
 */
function looksLikeOfferRejectStandIn(text, wantsOperator) {
  const t = String(text || '').trim();
  if (!t || wantsOperator) return false;
  if (/^(нет|не+т|no|nope|nah)([.!?,]|$)(\s|$)/i.test(t)) return true;
  if (
    /не\s+подход|не\s+нрав|не\s+интерес|другой\s+вариант|ещё\s+вариант|еще\s+вариант|следующие?\s+вариант|next\s+option|another\s+(one|option|apartment|unit)|other\s+option|not\s+(for\s+me|suitable|interested)|too\s+(expensive|small|far|big)/i.test(t)
  ) {
    return true;
  }
  return /^(не\s+хочу|не\s+буду|отказ)([.!?,]|$)/i.test(t);
}

/**
 * @param {string} text
 * @param {boolean} wantsOperator
 * @returns {boolean}
 */
function hasOfferRejectReasonStandIn(text, wantsOperator) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (
    /цена|бюджет|дорог|дешев|район|локац|располож|площад|метраж|этаж|вид|шум|тип|студи|спальн|комнат|single|ensuite|price|budget|expensive|cheap|area|district|location|far|near|size|small|big|floor|view|noise|type|studio|bedroom|layout|другой\s+район|another\s+area/i.test(t)
  ) {
    return true;
  }
  if (
    /покажи\s+друг|show\s+(me\s+)?(other|more|next)|любой\s+друг|всё\s+равно|все\s+равно|doesn'?t\s+matter|whatever\s+else/i.test(t)
  ) {
    return true;
  }
  return looksLikeOfferRejectStandIn(t, wantsOperator) && t.length >= 18;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeAffirmativeStandIn(text) {
  const raw = String(text || '').trim();
  const t = (raw.split(/\n/).map((line) => line.trim()).find(Boolean) || '');
  if (!t || t.length > 64) return false;
  return (
    /^(да|yes|ok|okay|ага|угу|конечно|согласен|согласна|готов|готова|можно|sure|yep|yeah|fine|可以|好)([.!,…]|$)/iu.test(t)
    || /^(да|yes)[,!]?\s+(?:готов|готова|можно|согласен|sure|ok|okay)\b/iu.test(t)
    || /^(yes|да)[,!]?\s+(?:i am|i'm|i’m)(?:\s+(?:open|ready|fine|ok|okay|sure))?[.!,…]*$/iu.test(t)
    || /^(yes|да)[,!]?\s+(?:sure|ok|okay|of course|open|ready|fine)[.!,…]*$/iu.test(t)
    || /^(yes|да)[,!]?\s+(?:i can|i could|we can|i will|могу)(?:\s+(?:do(?:\s+(?:it|that))?|stay|consider(?:\s+(?:it|that))?))?[.!,…]*$/iu.test(t)
    || /готов\p{L}*\s+(?:рассмотр|на\s+месяц|от\s+месяц|30)/iu.test(t)
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeNegativeStandIn(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 80) return false;
  if (looksLikeAffirmativeStandIn(t)) return false;
  return (
    /^(нет|no|nope|не\s+надо|не\s+нужно|не\s+хочу|не\s+могу|не\s+получится|не\s+выйдет|позже)([.!,…]|$)/iu.test(t)
    || /^(нет|no)[,!]?\s+(?:не\s+могу|позже|только|на\s+эту)/iu.test(t)
    || /не\s+могу\s+(?:раньше|ранее|раньше\s+заехать)/iu.test(t)
    || /\b(?:i\s+)?(?:can(?:no|')t|cannot|unable to)\s+(?:move in earlier|come earlier|do (?:30|a month)|stay (?:30|a month))/i.test(t)
    || /только\s+(?:в\s+)?(?:ма[йяе]|июн|июл|авг|сент|окт|нояб|дек|январ|феврал|март|апрел)/iu.test(t)
    || /^(不行|唔得|唔可以)([.!,…]|$)/u.test(t)
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeQualifyRefusalStandIn(text) {
  const t = String(text || '').trim().replace(/[.!?…,;:]+$/u, '').trim();
  if (!t) return false;
  return (
    /^(?:i\s+)?(?:don['’]?t|do not)\s+know$/iu.test(t)
    || /^(?:i\s+)?(?:won['’]?t|will not|prefer not to|rather not)\s+(?:say|tell|share)$/iu.test(t)
    || /^(?:not sure|no idea|skip(?:\s+this)?)$/iu.test(t)
    || /^(?:не\s+знаю|не\s+скажу|не\s+буду\s+(?:говорить|называть)|без\s+понятия)$/iu.test(t)
    || /^(?:不知道|唔知|唔想講)$/u.test(t)
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
function looksLikeImageMentionStandIn(text) {
  const t = String(text || '');
  if (/\b(?:send|show|share)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:photo|picture|image|pic)/i.test(t)) {
    return false;
  }
  return (
    /\b(?:i\s+)?(?:sent|send|attached|uploaded)\b.{0,24}\b(photo|photos|picture|pictures|image|images|screenshot|pic|pics)\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:отправил\p{L}*|прикрепил\p{L}*|скинул\p{L}*).{0,24}(?:фото|картинк\p{L}*|изображен\p{L}*|скрин\p{L}*)/iu.test(t)
    || /\[\s*image\s*\]|attached (?:a |an )?(?:photo|image|picture)/i.test(t)
    || /^(?:photo|picture|image|screenshot|фото)[\s!.]*$/i.test(t)
  );
}

/**
 * @param {string} text
 * @returns {'en'|'ru'|'yue'|null}
 */
function explicitLanguageSwitchStandIn(text) {
  const t = String(text || '');
  if (/(?:english\s+please|in\s+english|speak\s+english|switch to english|на английск)/i.test(t)) return 'en';
  if (/(?:на\s+русском|по[- ]?русски|russian\s+please|speak\s+russian|switch to russian)/i.test(t)) return 'ru';
  if (/(?:cantonese|in\s+cantonese|speak\s+cantonese|switch to cantonese|广东话|廣東話|粤语|粵語|用中文|繁體中文|中文\s*please)/i.test(t)) {
    return 'yue';
  }
  return null;
}
