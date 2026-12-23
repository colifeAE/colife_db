# OL Bot (Vibecode / Wikibot stuffing)

Свой open-lines бот на VPS (`vibecode-openlines-bot`) с начинкой Wikibot (main + scenarios + tools). Не путать с Open Lines Source и Wikibot billing.

Подробное описание действий агента и технической части: [OL_BOT_AGENT.md](OL_BOT_AGENT.md).

## Multi-bot

- Реестр: `ol_bot_bots` (`portal_id`, `slug`, `bitrix_bot_id`, `openline_id`, `enabled`, `crm_enabled`)
- Tenant: `portal_id` на bots / apartments / chats / settings / templates / scope_tools; порталы `ae`/`hk`/`tr` в `portals` (+ `site_url`: colife.ae / colife.hk)
- Templates / scope_tools / settings / chats scoped по `bot_id` (+ `portal_id`)
- Sales AE (`colife-rentals`, portal `ae`, 43591 / линия 35)
- Sales HK (`colife-hong-kong`, portal `hk`, 47785 / линия **1** `Sales Whatsapp Wazzup - 85256449621`): свой Main/scenarios/tools/skills в админке, HKD, handbook+`field_mapping`+`crm_webhook` в `ol_bot_settings`; сценарии включают `short_term` (минимум 30 дней → Main / отказ → non_target); welcome-bot на линии, после leave → очередь живых операторов (`welcomeBotLeft=queue`)
- Settings per bot: `catalog_source` (`colife_ae` / `colife_hk`), `crm_webhook`, `field_mapping` (в т.ч. `currency`), `handbook_crm`, `handbook_areas`, `scenario_keys` / `skill_keys` / `tool_keys`
- Postponed threshold: формула `сегодня + 4 месяца + 1 день` (не setting в админке)
- Новый бот через UI стартует с пустыми шаблонами в БД и явным `portal_code`
- Admin: `/ol-bot/bots` — регистрация Bitrix BOT_ID + бейдж портала/site_url; switcher на Templates / Analytics / Sandbox
- Node: один процесс, worker Map по slug; poll только `enabled=1`

## Sandbox

- `/ol-bot/sandbox` — тестовый чат выбранного бота; Analysis drawer (thinking/tools); история только sandbox-сессий
- Node `POST /sandbox/turn|reset` + `SANDBOX_TOKEN`; Laravel proxy (`OL_BOT_SANDBOX_URL`, `OL_BOT_SANDBOX_TOKEN`)
- Без Bitrix sendMessage / CRM write; transcript пишется в `ol_bot_chats|messages` с `is_sandbox=1` (в Analytics не попадает)
- `GET /ol-bot/sandbox/sessions` / `.../sessions/{sessionId}` — список и открытие тестовых чатов

## Runtime

- Supervisor: `colife-ol-bot` → `node --env-file=…/vibecode-openlines-bot/.env server.js`; HTTP только `127.0.0.1`, лог `0640`
- Новый живой OL-чат → отбивка в Bitrix-чат `chat812922` от пользователя `106926`: ссылка на историю OL (`/online/?IM_DIALOG=…`) и на сделку, если она уже есть. Sandbox и тестовые `sandbox-*` чаты не шлются. Вебхук: `OL_BOT_NEW_CHAT_NOTIFY_WEBHOOK` пользователя 106926 с правом чата; канал: `OL_BOT_NEW_CHAT_NOTIFY_DIALOG_ID`
- Портал: `colifepacific` · source of truth ботов = `ol_bot_bots`
- Модель: runtime из `ol_bot_settings.ai_model` per bot (UI Main → picker Alaio `/ai/models`); last resort `AI_MODEL`
- Каталог: `ol_bot_apartments` по `portal_id` (общий для ботов портала; `bot_id` — кто последний sync); Tilda refresh по `catalog_source` бота:
  - `colife_ae` → colife.ae storeparts (catalog/featured/longterm)
  - `colife_hk` → colife.hk storeparts `902357546562` + promo `998038101362` (uid-dedupe)
  - пишет только в свой `bot_id`; in-memory cache per bot; поиск локальный
  - тестовые HK-листинги (`is_test`, uid `518952402443` / `791862827053` / `840803611863` / `653301849363`) остаются в каталоге админки с пометкой «тест», бот их не ищет и не предлагает
- CRM writes: per-bot `crm_webhook` + `field_mapping.crm_uf` + `handbook_crm` (enum labels); `crm_enabled` на боте; sandbox не пишет
  - `qualify_lead` / chat status / move-in / leave snapshot → UF из `field_mapping`
  - пишет в сделку, которую Bitrix уже создал для этого OL-чата; новую сделку не создаёт
- e2e (`scripts/e2e-replay.mjs`): кроме ответов проверяет classify + UF на сделке (`crmExpect`); worker берёт `bot_id` из `ol_bot_bots`, новую сделку не создаёт — при CRM нужен существующий `E2E_DEAL_ID`

## Admin (Laravel auth)

- `/ol-bot/templates` → redirect на Main
  - `/ol-bot/templates/main` — Main instruction + AI model picker + checkbox Functions
  - `/ol-bot/templates/memory` — company knowledge base (`template_key=memory`)
  - `/ol-bot/templates/gates` — единый admin-источник **описания** гейтов (`skill:runtime_gates`); не уходит в LLM; исполнение гейтов остаётся в Node runtime
  - `/ol-bot/templates/scenarios` / `{name}` — список и страница сценария; `POST /ol-bot/templates/create` (`type=scenario`) создаёт новый ключ
  - `/ol-bot/templates/skills` / `{name}` — навыки; create `type=skill`
  - `/ol-bot/templates/tools` / `{name}` — каталог схем функций; create `type=tool` (схема в БД; handler всё ещё в `tools.js`)
  - каталог ключей per bot: `ol_bot_settings.scenario_keys` / `skill_keys` / `tool_keys` (+ merge активных `ol_bot_template_versions`); без setting — дефолты AE
  - привязки tools: `ol_bot_scope_tools` (`POST /ol-bot/templates/scope-tools`)
  - **SoT инструкций (любой бот) = админка / `ol_bot_template_versions`**. Сидеры и миграции не перезаписывают Main/сценарии/skills/notices; правки прозы — только через UI или UPDATE активной версии в БД.
- `/ol-bot/analytics` — чаты + weekly + каталог (`ol_bot_apartments`, tab=`catalog`) + квота Alaio (`tab=quota&period=day|week|month`); в карточке чата ссылки на OL (`dialog_id`) и сделку (`deal_id`)
- Credits в UI: кредиты (`tokens/1000`) отдельно от денег; факт `$0` при free-модели; `≈$` — оценка по тарифу `bitrixgpt-5.5-agent` (1Ꝟ=$1). Чат — расход диалога, weekly — сумма недели и оценка на диалог
- Dialog state в памяти; после рестарта поднимается из `ol_bot_messages` / `ol_bot_chats` (`restoreDialogFromDb`)
- Квота: `OlBotAlaioQuota` → `/v1/ai/usage` + `/v1/ai/quota` + `/v1/ai/models`; tab Quota показывает active model, spend/credits и `%` лимита по каждой модели
- Активные шаблоны: только `ol_bot_template_versions` (`is_active=1`)

## Runtime tools scope

- Main → tools из `scope_key=main`
- Active scenario → `scope_key=scenario:{name}`
- Robot template turn → `scope_key=skill:robot_message`
- Всегда дополнительно: `activate_scenario`, `make_answer`, `redirect_to_operator`
- Привязки только из `ol_bot_scope_tools`

## KB / data sources

- Instructions / scenarios / skills / tool schemas / memory → `ol_bot_template_versions`
- Scope tool bindings → `ol_bot_scope_tools`
- Handbook CRM/areas → `ol_bot_settings.handbook_crm` / `handbook_areas`
- `config/ol-bot.js` — search/classify knobs
- Routing: `hydrateStateFromText` + `ROUTES` / `categories.js`; allowed scenarios from `scenario_keys`
- Apartments via search tools / `ol_bot_apartments` (без JSON dump на диск)
- `field_mapping.currency` → `extras.currency` в ответах search/get_apartment

## Admin vs code (два слоя) — любой бот

**Правится в админке (без деплоя кода):**
- `main` / `scenario:*` / `memory` / `shared_preamble` — шаги и тон для LLM
- **`skill:client_notices`** — все клиентские canned-фразы: `greeting`, `handoff`, `tenant`, `short_term`, `postponed`, `goodbye`, `fallback`, `attachment`, `ask_*`, `unit_*`, `ask_residents`, `qualify_flex_offer`, `btn_operator`
- **`skill:ignore_messages`** — справочник входящих заглушек коннектора, одна фраза на строку; runtime не считает эти строки текстом клиента. Общий для любой линии, не только одной
- **`skill:runtime_gates`** — описание code-gates для сотрудников (раздел «Гейты»); не подмешивается в LLM
- Settings: `catalog_url`, `catalog_source`, `ai_model`, `scenario_keys`, handbook, CRM mapping
- Postponed: код `computePostponedFromDate()` = сегодня+4мес+1день; в notices `{postponedFromDate}`
- Scope tools галочки (какие tools видит модель); schema description

**Только код (исполнение гейтов / предикаты):**
- Когда слать какую секцию notices (`hydrate`, early paths, empty-reply)
- `answerGuard` / leave gates / date normalize / catalog facts / staff-message terminal leave
- Tool handlers в `tools.js`
- При смене логики гейта обновить и `skill:runtime_gates` (один текст в админке)

Ранние пути без LLM (текст из notices): opening greeting (`needsOpeningGreeting`), tenant, short_term, postponed, wantsOperator handoff, файл/видео в событии (`file_or_video` → `notices#handoff` + выход), attachment ask. Каждый такой ход пишется в `ol_bot_messages`.

**Debounce входящих:** `MESSAGE_DEBOUNCE_MS` (дефолт 30000). Каждое новое сообщение сбрасывает таймер; после тишины тексты склеиваются в один пакет. Live Bitrix — всегда. Sandbox UI шлёт `debounce:true` + `/sandbox/pull` (можно слать 2+ сообщений подряд). Smoke/e2e — без debounce. Неотвеченный live-пакет пишется в `ol_bot_settings.event_inbox` и после рестарта снова ставится в debounce, чтобы клиентский ход не пропал в 30-секундном окне.

**Языки HK:** `en|ru|yue` (кантонский, письменный Traditional Chinese). Текущая реплика с буквами задаёт язык; CJK → `yue`; notices `### yue` (fallback `en`). Сообщение без букв язык не меняет. AE по-прежнему `en|ru`.

**Sandbox UI:** BBCode `[url=…]…[/url]` и голые `https://` рендерятся кликабельными ссылками (`formatSandboxBodyHtml`); в Bitrix по-прежнему BBCode.
Новый skill кроме `robot_message` / `operator_summary` / `client_notices` / `ignore_messages` сам не подключится (`runtime_gates` — только описание в админке).
`OlBotBotSettingsSeeder`: `skill_keys` для всех ботов + HK `scenario_keys` / `catalog_url` / пустые scope-tools; тела шаблонов не трогает.

## Reliability gates (код, не LLM)

- Unit в тексте **или** `/tproduct/…` uid → `extractUnitNumber` + `ensureUnitCatalogLookup` **до** `hydrate`/postponed; hit нормализует `unitNumber` из каталога; miss → `not_found` (юнит всё равно in focus). Факты цены/даты в system (`unitQuote` / `priceForPeriod`)
- Single/Ensuite / room (types 10/11) → сценарий `sharing`, catalog search только по комнатам; целые apartment/studio/1–3br → `private_apartment` / main pool `[0–3]`
- AE Sales (`bot_id=1`, весь SoT + имя бота) — **DEPRECATED**, не выравнивать под HK; актуальная модель — HK Sales (`bot_id=2`)
- Booking/viewing confirm (`can I book`, `can we visit`, `schedule a visit`, `забронировать`, `берём`) → ранний terminal A + `notices#handoff` (как просьба оператора); answerGuard режет «I'll book for you» / wait-only отбивки
- Qualify stall: 3 хода подряд без move-in/period/budget и без полезного catalog/tproduct → terminal A
- Дата заезда для гейтов берётся из календарной даты, которую runtime запрашивает у модели по текущей реплике клиента (`lib/moveInExtract.js`) до hydrate/postponed/unanswered flex. Hydrate больше не ставит move-in из regex. Скидка, promo, checkout, `I leave on`, окончание аренды, виза и availableFrom не считаются заездом; если дата неясна, поле остаётся пустым и regex не подставляет запасную дату. Search / qualify / classify / `set_move_in_date` читают только сохранённую дату сегодня или позже и не берут `move_in_date` из tool. Если клиент не назвал год, прошедший день/месяц переносится на ближайшую ещё не наступившую такую дату. Явный прошедший год даты не сохраняет. `beginning` / `early` / `in` / `from` / голое имя месяца без дня = 1-е число. `late February` / `during December` / квартал без дня даты не дают. Диапазон сохраняет первый день и ищет по нему же. Слэш-даты читаются как день/месяц; год из даты не становится бюджетом. Подбор запасной даты после пустого поиска разбирает `availableFrom` тем же путём, что поиск. Early-пути пишут `filters.routingMoveInDate` в meta хода. После рестарта restore читает `filters.routingMoveInDate` и остальные qualify-фильтры из meta хода, затем добирает транскрипт без повторного regex-разбора дат
- Если бот уже спросил недостающие qualify-поля, а клиент их не заполнил, runtime не повторяет тот же вопрос только когда точная дата заезда уже сохранена: показывает до 3 вариантов с гибкими фильтрами по недостающим полям и спрашивает, подходят ли заезд/цена/срок из подборки. Без точного дня каталог этим путём не уходит. Если срок клиент не назвал, в подтверждении стоит срок из показанных вариантов. Согласие или повторный неответ → handoff; отказ уходит в обычный offer feedback. Если даже гибкий поиск пуст — handoff, без повторного того же вопроса. `By end of Dec` / `к концу декабря` модель переводит в последний день месяца. `late February` / середина или «в течение» месяца без дня остаются пустыми, бот уточняет день.
- Empty search flex: бюджет `priceFlex=1.1` (+10%); move-in +1 месяц; дробный срок (3.5) → nearest 3 и 4. После пустого поиска runtime сам прогоняет локальный каталог: срок → дата → бюджет → тип (район только если клиент его назвал и он уже пуст). Клиенту задаётся только изменение, которое уже дало варианты; после согласия поиск должен вернуть ≥1 опцию. Если ответ модели после пустого поиска пустой или отброшен проверкой (в том числе из‑за вопроса про район), runtime сам отправляет текст уже найденного изменения. Если ни одно изменение не открывает выдачу — один раз сказать, что вариантов нет, и передать оператору, без повторной той же отбивки. После двух пустых поисков бот больше не повторяет отказ и не спрашивает новый flex: один close и менеджер. Если без даты варианты есть, а заезд позже 14-дневного окна (`after_max_window`) — не искать +1 месяц; спрашивать более ранний заезд только если probe нашёл дату с вариантами. Sharing после пустого поиска идёт через тот же `handoffSearchGate`, что и квартиры
- Short_term: после notices#short_term согласие клиента (`yes` / `yes I am` / `yes I can` / `I can do 30 days` / `да` / первая строка debounce-пакета) ставит period=1 и снимает сценарий; повтор того же 30-day notice запрещён. Early-пути greeting / postponed / attachment / файл-видео / tenant / просьба оператора / short_term пишут ход в `ol_bot_messages` вместе с qualify-фильтрами, включая `routingMoveInDate`; после рестарта restore поднимает notice/accept и postponed-флаги из транскрипта, даже если category чата уже сменилась
- «Apartment and room too» / both options не переводит тип в room: поиск идёт по квартирам и комнатам
- Заглушки коннектора из `skill:ignore_messages` вычищаются из пакета; если текста клиента не осталось и в событии нет файла — путь attachment, не обычная реплика. Новую заглушку любой линии добавляют строкой в этот skill
- Sharing + residents ≠ alone: оффер без фильтра по жильцам → «условия подтвердит специалист» → terminal A
- Файл или видео в событии (`params.FILE_ID` / `params.fileId`) → `notices#handoff` и выход из чата; подпись к файлу бот не разбирает, оператор видит её в истории. Правило смотрит параметр события, не фразу. Фраза без самого файла («я отправил фото») этим правилом не считается; debounce-пакет смотрит все части, не только последнее событие. Сотрудник с файлом сначала даёт `staff_message`
- Вложения/фото без файла в событии: пустой текст или упоминание фото → `notices#attachment` — бот не анализирует изображения
- Wazzup-эхо оператора с устройства (`=== Исходящее сообщение, автор: WAZZUP|Телефон ===`) и `=== SYSTEM WZ ===` бот пропускает: это не реплика клиента
- Сообщение сотрудника Bitrix в OL-чате — терминал: бот не отвечает сотруднику, сбрасывает debounce и уходит из чата (`staff_message`). Сначала тип автора, потом любой текст, файл, заглушка или пустое сообщение. Автор берётся из `message.authorId`. Решение по параметрам API: `user.connector` / `intranetUser` / `externalAuthId` / `type` (`employee` у Vibe, `user` у сотрудника Bitrix), участники чата с теми же флагами, иначе `/users/{id}` (`userType=employee` находится, клиент коннектора — 404). `connectorMid` есть и у клиента, и у сотрудника, и у бота — это не признак автора. Клиент коннектора (`connector=true` / `imconnector`) обрабатывается как обычно. Wazzup-эхо отсекается по тексту только после этой проверки, потому что `authorId` там клиентский
- Непонятный контекст / CoT клиенту запрещены (`runtime_gates` + HARD RULE)
- Stay window `mid Feb–mid June` / `Feb to June` / `15 Feb–15 Jun` / `26th of Dec to Jan 4th` → hydrate `period` (месяцы); move-in со старта range ставит LLM extract, дата выезда не пишется как заезд; явный `N months` побеждает
- Household `2 adults+ 1 child` / `adults and a child` → `guests` + `residents=family`
- Unit in focus (номер, tproduct uid или found) → блок sharing/private/postponed; leave только при confirmed found **или** operator/booking intent; not_found + обычная дата → search альтернатив; not_found + дата после postponed threshold → early notice (юнит недоступен + окно брони), без сценария postponed
- Forced search: дата заезда + budget+period+type; иначе один `ask_move_in` / `ask_type`. После miss юнита альтернативы тоже требуют полный qualify, без поиска смешанного каталога
- Fit: `available <= moveIn <= maxMoveIn` (today+14 / available+14); period только покрытый `priceVariants` band; HK-метка `-3 months` = срок 1–3 месяца. Без даты поиск и `get_min_price` фильтруют availability по сегодня
- Фильтры ready = дата заезда + budget+period+type (район не обязателен); forced `search_apartments` после tool-loop (не только plain final)
- Lookup юнита только exact uid / unit / sku / token из title; `3.5` и `15.01` не номера юнитов. Робот-шаблон без номера не ставит `not_found`
- `lib/answerGuard.js`: re-ask известных полей, включая повторный вопрос про уже сохранённый день; если даты заезда ещё нет, ответ обязан спросить точный день и не может спрашивать срок/тип/бюджет или показывать каталог вместо этого; после search в ответе все ссылки текущей выдачи (недостающие runtime дописывает); N=1 без «several»; oob ladder: min+gap → +budget search → другие районы без вопроса про район → другой срок → 3→2→1→studio до leave; `wait_without_action`; `bot_self_book`
- Search: до 3 вариантов за раз; если клиент просит все (`all` / `все` / `全部`) — до 5; `all` / `more` открывают следующую пачку, пока фильтр не исчерпан; внутри пачки сортировка по цене; если точных совпадений мало — пачка добивается вариантами чуть выше бюджета с пояснением отличия; следующая пачка после показанных ссылок продолжает каталог по дате/типу даже выше +10%; без period бюджет и `get_min_price` считаются по headline-цене и тому же 14-дневному окну, что поиск; exclude только по реально отправленным ссылкам (model `exclude_ids` не прячет непоказанное); классификация out_of_budget смотрит каталог без exclude показанных; дата клиента не перезаписывается model `move_in_date` (+1 месяц только при before_available); пустой named area → сразу варианты из других районов каталога; «change area» сбрасывает район и ищет заново; `beginning of January` модель переводит в 1 января; out_of_budget если бюджет ниже минимума или на дату клиента в бюджете нет комнат (в том числе для sharing/room)
- Клиенту запрещён любой технический текст: ключи `skill:client_notices#…`, имена tools, chain-of-thought. Ключ notice подменяется текстом из админки; иначе исходящее не отправляется
- CRM apartment type: Single/Ensuite пишутся как Room; срок аренды только если клиент его назвал; Supertarget только заезд сегодня/завтра
- CRM move-in пишет сохранённую календарную дату (`calendarMoveInDate` / leave/set_move_in); относительные фразы tool больше не нормализует regex
- Шумная речь: Main + runtime HARD RULE → tool normalize; hydrate aliases (HKD/`завтр`/сингл); meta `slots_after_hydrate` / `tools_called` / `reask_key`
- Вакансии/сотрудничество → early `non_target` в hydrate; текущая реплика с буквами переключает язык, цифры без букв язык не меняют; RU type labels в tool summarize
- После ответа клиенту в `non_target` runtime сам уходит из чата (goodbye при необходимости + leave), даже если модель не вызвала `leave_chat`
- `handoffSearchGate` + empty_reply safety ask (не handoff в пустоту; sharing как private_apartment; после `not_found` только proven flex, не слепой бюджет/тип/дата; если probe пустой или поиск пустой уже дважды — один close + оператор, без повтора той же отбивки; не спрашивать area; unit fit/quote safety)
- Каталог AE/HK: `Period` vs `Contract period`; mark только date-like (в т.ч. месяц); promo `NEW` → characteristics
- Контракт: `test/catalogContract.test.js` + fixtures `test/fixtures/tilda-hk-72-1|42-2|ae-studio.json`
- Smoke: `npm run smoke` / `smoke:hk` / `smoke:ae` → `scripts/sandbox-smoke.mjs` (после рестарта `colife-ol-bot`)
