# OL Bot: действия агента и техническая часть

Документ описывает **что бот делает** и **как это устроено в коде**. Краткая ops-карта модуля остаётся в [OL_BOT.md](OL_BOT.md). Тексты клиенту и инструкции модели живут в админке (`ol_bot_template_versions`, `is_active=1`).

Актуальная модель поведения — Sales HK (`colife-hong-kong`, `bot_id=2`, Bitrix bot `47785`, линия `1`). AE Sales (`bot_id=1`) — deprecated, под этот документ не выравнивать.

Секреты (API-ключи, webhook, токен sandbox, пароль БД) в документ не входят: они в `.env` Laravel и `vibecode-openlines-bot/.env`.

---

## 1. Кто что решает

| Слой | Где | Что делает |
|------|-----|------------|
| Админка Laravel | Main, scenarios, marketing, skills, notices, memory, tool schemas | Тон, шаги сценария, кампании, клиентские фразы, база знаний, схемы tools |
| Node runtime | `vibecode-openlines-bot` | Порядок хода, дата, гейты, поиск, CRM, leave |
| Модель Alaio/Vibe | `ol_bot_settings.ai_model` | Календарная дата заезда; затем ответ и вызовы tools |
| Bitrix / Vibe API | `https://vibecode.bitrix24.com/v1` | События OL, отправка сообщений, handoff оператору, lookup сделки |
| CRM webhook портала | `ol_bot_settings.crm_webhook` | Запись UF в сделку, которую Bitrix уже открыл для чата |

`skill:runtime_gates` — описание гейтов для сотрудников. В LLM не уходит. Исполнение гейтов всегда в коде.

Инструкции SoT = админка. Сидер `OlBotBotSettingsSeeder` может трогать settings и пустые scope-tools, тела шаблонов не пишет.

---

## 2. Процесс и запуск

- Supervisor: `colife-ol-bot`, команда `node --env-file=…/vibecode-openlines-bot/.env server.js`, пользователь `www-data`, лог `storage/logs/colife-ol-bot.log`.
- HTTP: `PORT` (на этом сервере `3010`), bind `127.0.0.1`. `GET /` и `GET /health` отвечают `{ok:true}` без списка ботов и без Q&A.
- Один Node-процесс, `Map` worker по `slug`. Раз в 30 с `syncWorkers()` читает `ol_bot_bots`: новый бот стартует, `enabled=0` останавливает poll, исчезнувший slug снимает worker.
- Poll только у `enabled=1`. Интервал `POLL_MS` (обычно 3000). События: `GET /bots/:botId/events`.
- При старте worker: handbook CRM/areas, кэш каталога портала, `scenario_keys`. Каталог обновляется сразу через 5 с и далее каждые `CATALOG_REFRESH_MS` (обычно 1 час).
- Настройки бота читаются из `ol_bot_settings` с кэшем 5 с.
- Календарный «сегодня» берётся из локальной даты процесса Node (на этом сервере часовой пояс процесса = системный). Порог postponed и дни до заезда считаются от этой даты.
- Если `ai_model` бота пуст, worker берёт `AI_MODEL`, затем last resort `bitrix/bitrixgpt-5.5-thinking`. Модель хода и extract даты читается заново через `getAiModel(bot_id)` на каждом ходе.
- Poll одного бота не пересекается: флаг `busy`. `BOT_EVENTS_BUSY` / HTTP 409 пропускает этот цикл. Пачка событий — 50, offset хранится в памяти worker (`nextOffset`). Событие, которое не проходит `shouldHandleMessageEvent`, offset всё равно сдвигает. Ошибка обработки события пишет лог и не двигает offset, пачка повторится.

Обязательные env Node: `VIBE_API_KEY`, `PORT`, доступ к MySQL (`DB_*`), `SANDBOX_TOKEN`. Laravel ходит в sandbox через `OL_BOT_SANDBOX_URL` / `OL_BOT_SANDBOX_TOKEN`. Timeout AI: `AI_HTTP_TIMEOUT_MS` (минимум 60 с, обычно 540 с). Completion: `POST /chat/completions`.

Первый poll после старта поднимает `event_inbox` обратно в debounce. Staff-check в poll идёт до текстовых фильтров: сотрудник не попадает в debounce, даже если сообщение пустое или похоже на эхо коннектора.

---

## 3. Данные и SoT

| Таблица | Назначение |
|---------|------------|
| `ol_bot_bots` | Реестр: `slug`, `portal_id`, `bitrix_bot_id`, `openline_id`, `enabled`, `crm_enabled` |
| `ol_bot_settings` | `ai_model`, `catalog_source`, `catalog_url`, `crm_webhook`, `field_mapping`, handbook, `scenario_keys` / `marketing_keys` / `skill_keys` / `tool_keys`, `event_inbox` |
| `ol_bot_template_versions` | Версии Main / scenarios / marketing / skills / tool schemas; активна одна на ключ |
| `ol_bot_scope_tools` | Какие tools видит модель в scope `main` / `scenario:*` / `skill:*` |
| `ol_bot_apartments` | Локальный каталог портала |
| `ol_bot_chats` | Карточка диалога, метрики, категория, escalated, credits, `is_sandbox` |
| `ol_bot_messages` | Реплики + `meta_json` (filters, tools, analysis, safety_tag) |

Админка: `https://db.colifeb24apps.com/ol-bot/…` (auth + verified). Права: `ol-bot.templates` (чтение UI шаблонов/sandbox/bots), `ol-bot.templates.edit` (сохранение, create, activate, scope-tools, model, sandbox turn), `ol-bot.analytics` / `ol-bot.catalog`. Правка шаблона создаёт новую версию и делает её активной. Страница версии показывает GitHub-like line diff к предыдущей версии того же ключа (hunks, номера строк, Unified/Split); `?compare=` выбирает другую версию того же ключа.

Живые шаблоны runtime читает только из БД, `is_active=1`. Пустой `skill:ignore_messages` — ошибка хода, не тихий пропуск.

---

## 4. Входящее событие

Приоритет входящего: сначала тип автора, потом любой разбор текста. Пустое сообщение, файл, заглушка или Wazzup-похожий текст сотрудника всё равно дают `staff_message`.

1. Обрабатывается только `ONIMBOTV2MESSAGEADD`. Сообщения самого бота пропускаются.
2. Сотрудник портала: бот молча переводит сессию на автора сообщения (`POST /bots/:botId/openlines/session/transfer`, `userId` = `message.authorId`, `leave=true`) и уходит (`staff_message`). В очередь свободных операторов такой диалог не отдаётся. Если `operatorId` уже этот сотрудник, повторный перевод не делается. Автор = `message.authorId`. Решение по API, не по тексту. Если сотрудник забрал диалог без сообщения, poll смотрит `sessions/search`: когда `operatorId` уже не id этого бота, бот уходит (`staff_pickup`) и сессию сотруднику не отбирает.

   - `data.user`, если флаги однозначны и id совпадает;
   - иначе участники `/chats/:dialogId/users`;
   - иначе `/users/{id}`: сотрудник портала находится, клиент коннектора — 404.
   - Staff: не bot, не connector, не imconnector; `intranetUser` / `userType=employee` / `type=employee` / `type=user` и не extranet.
   - `connectorMid` есть у клиента, сотрудника и бота — это не признак автора.
   - Проверка идёт до debounce, до ignore-заглушек, до Wazzup-текста и до пустого текста. Restore inbox и flush debounce тоже сначала смотрят автора каждой части.
3. Дальше клиентский фильтр `shouldHandleMessageEvent`: системные сообщения, пустой текст без файла, Wazzup-эхо (`=== Исходящее сообщение…`, `=== SYSTEM WZ ===`). Wazzup смотрится по тексту только потому, что `authorId` там клиентский.
4. Повтор того же `message.id` пропускается (`processedMessageIds`).
5. Live: debounce `MESSAGE_DEBOUNCE_MS` (обычно 30000). Каждое новое сообщение сбрасывает таймер. Тексты склеиваются через `\n`. Debounce-пакет смотрит файл/видео во всех частях.
6. Неотвеченный live-пакет пишется в `ol_bot_settings.event_inbox`. После рестарта poll поднимает пакет снова в debounce. Сообщение сотрудника сбрасывает пакет этого чата.
7. Sandbox: `dialogId` вида `sandbox:{slug}:{sessionId}`. Без Bitrix send и без CRM. Transcript пишется с `is_sandbox=1`.

Перед разбором клиентского хода runtime вычищает строки из `skill:ignore_messages` (пустые строки и `#`-заголовки не считаются фразами). Если текста не осталось и файла нет — ход молчит. Файл или видео в событии смотрится по `params.FILE_ID` / `params.fileId`. Подпись без юнита, ссылки каталога, просьбы оператора или брони идёт путём вложения.

Цитаты WhatsApp с длинными дефисами обрезаются: hydrate и extract смотрят хвост клиента, не вставленный прошлый ответ бота (`clientTextForHydrate`).

---

## 5. Dialog state

Состояние диалога живёт в памяти процесса (`DialogStore` по `dialogId`). После рестарта поднимается из БД.

Основные поля: `introduced`, `statusConnected`, `handedOff`, `category`, `activeScenario`, `dealId`, `contactId`, `routingMoveInDate`, `savedMoveInDate`, `budget`, `period`, `types`, `area`, `apartmentType`, `residents`, `unitNumber`, `unitLookupStatus`, `shownLinks`, `excludeIds`, `transcript` (до 40 строк), `language`, `searchAttempts`, `attachmentAskCount`, `terminalAPendingLeave`, `extras`.

Важные `extras`: `days_to_checkin`, `sandbox`, `crmEnabled`, `botDbId`, `portalId`, `currency`, `postponedFromDate`, `catalogUrl`, `unitQuote`, `shortTermNoticeSent` / `shortTermAccepted`, `postponedNoticeSent` / `postponedKeepFar` / `postponedEarlierOk`, `qualifyFlexOffered`, `lastSearchNotFound`, `emptySearchProbe`, `emptySearchOffered`, `emptySearchRefused`, `emptySearchMisses`, `flexApplied`, `searchedAfterFlex`, `awaitingOfferFeedback`, `offerFeedbackDone`, `oobMinQuoted`, `leaveCrmWritten`, `tenantIssue`, `housingBoth`, `qualifyStallCount`.

Модели на ходе отдаётся урезанный JSON state, не весь `extras`.

---

## 6. Restore после рестарта

`restoreDialogFromDb`:

1. Из `ol_bot_chats`: `deal_id`, `category`, `tags` → scenario, `escalated=1` → `handedOff`.
2. Из первых 60 строк `ol_bot_messages` этого чата (`ORDER BY id ASC LIMIT 60`): transcript, `filters` каждого хода (дата, бюджет, срок, тип, район). Прошедшая дата не восстанавливается. Если сообщений больше 60, хвост в restore не попадает; transcript затем обрезается до 40.
3. Показанные ссылки каталога собираются из текста бота.
4. Язык — из транскрипта, если ещё пуст.
5. Флаги notice: short_term / postponed по `filters` и `safety_tag` хода; `qualify_flex_offer` по `safety_tag`; счётчик attachment по tag.
6. `introduced=true`, `statusConnected=true`.

Затем `hydrateStateFromTranscript` заново прогоняет пользовательские реплики только для маршрутизации сценария по уже сохранённым слотам и флагам из `filters`. Согласие на 30 дней и postponed yes/no restore берёт из `filters`, не из списка фраз транскрипта. Дату, бюджет, срок, тип, район и жильцов из regex транскрипта больше не ставит.

---

## 7. Старт хода

1. Restore state, если ещё не поднимали.
2. Live: найти сделку OL. `POST /openlines/dialogs/lookup` даёт `lineId`, затем `POST /openlines/sessions/search` по 100 сессий, до 50 страниц, пока не найдётся тот же `chatId`. Сделка берётся только если `crmEntityType=deal`. Новую сделку бот не создаёт. Если сделки нет, запись CRM на этом ходе не проходит. `createDeal` / `crm.deal.add` в коде остались, рабочий ход их не вызывает.
3. Первый живой чат — отбивка в Bitrix-чат `chat812922` от пользователя `106926`: ссылка на историю OL и на сделку. Webhook должен принадлежать этому пользователю (`OL_BOT_NEW_CHAT_NOTIFY_WEBHOOK`), канал — `OL_BOT_NEW_CHAT_NOTIFY_DIALOG_ID`. Пустые env отбивку не шлют. Sandbox и `sandbox-*` не шлются. Повторно тот же чат не уведомляется, если он уже есть в `ol_bot_chats` / `ol_bot_messages`.
4. Если `handedOff` — ход стоп.

---

## 8. Ранние пути

Порядок жёсткий. Сначала параметры события, потом текст клиента. Шаги языка/hydrate готовят state. Остальные сработавшие пути закрывают ход, кроме intro greeting. Ранние ответы пишутся в `ol_bot_messages` вместе с `filters`.

1. Файл или видео в событии (`params.FILE_ID` / `params.fileId`) без юнита, ссылки каталога, просьбы оператора или брони в подписи: первый раз `notices#attachment` (название или номер квартиры текстом или ссылкой); повтор без текста или снова только файл — `notices#handoff` + leave. Подпись с этими данными идёт дальше обычным путём. Подпись `where` при `fileId` идёт этим путём. Ход с файлом пишет `hasFile` и `fileIds` в meta пользовательского сообщения. Если после вопроса клиент прислал текст, диалог продолжается.
2. Пустой текст: первый раз `notices#attachment`; второй — `notices#handoff` + terminal A `attachment_unreadable`. Пакет, из которого `skill:ignore_messages` вычистил весь текст и файла нет, этим путём не идёт: ход молчит.
3. `terminalAPendingLeave` → досдать leave.
4. Робот-шаблон без свободного текста: тихий ход, lookup юнита, клиенту не отвечают. Этот путь раньше qualify stall и упоминания фото.
5. Язык `en|ru|yue`. Текущая реплика с буквами переключает язык. Явная просьба тоже. CJK → `yue`. Ответ на `yue` должен быть кантонским на традиционных иероглифах: `您`, упрощённый китайский и хангыль дают `language_mismatch`. Сообщение без букв и реплика только из даты, месяца или чисел язык не меняют.
6. Номер юнита / tproduct → lookup каталога до квалификации. Hit нормализует номер из каталога; miss → `not_found`, юнит всё равно in focus.
7. Qualify extract: один вызов модели `extractClientQualify` по текущей реплике, предыдущему сообщению бота и флагу 30-day notice. Дата, бюджет, срок, тип, район, жильцы, lead_intent, short_term_accept. Код проверяет каждое поле и пишет только подтверждённое. Вопрос клиента по базе знаний, удобствам или условиям аренды отвечает модель по Main и memory; код `kb_question` не ставит и ответ модели этим флагом не блокирует. Если extract вернул `all_options`, второй вызов подтверждает просьбу показать все объявления; «я всё посмотрю» флаг снимает. Если extract вернул `more_options`, второй вызов с предыдущей репликой бота подтверждает просьбу следующей пачки; вопрос, есть ли варианты в сохранённом бюджете или около уже показанной цены, флаг снимает. Если extract вернул `wants_booking`, второй вызов подтверждает бронь или просмотр; интерес к юниту, «I want unit 42.2» с датой заезда и цитата support-текста с просьбой просмотра флаг снимают. Если extract вернул `wants_operator`, второй вызов подтверждает просьбу человека; вопрос про юнит флаг снимает. Согласие на предложение бота подключить специалиста и отказ говорить с ботом/AI флаг оставляют. Код принимает `true`, `yes` и непустую строку; `offer_reject_reason` может быть `true` или именем причины. Если extract вернул `wants_end`, второй вызов подтверждает закрытие разговора; «I will have a look first thanks» и короткое `ys thx` после вопроса бота флаг снимают. Если extract вернул `lead_intent=tenant`, второй вызов подтверждает, что пишет текущий жилец; цитата чужого support-текста ставит rental. Если extract вернул `offer_reject`, второй вызов подтверждает отказ от показанных вариантов; вопрос про цену флаг снимает. Отказ из‑за слишком высокой цены флаг оставляет. Если extract вернул `sharing_accept`, второй вызов подтверждает согласие на комнату; вопрос про ванную флаг снимает. Если extract вернул `affirmative`, `negative`, `flex_accept`, `flex_reject`, `offer_reject_reason` или `short_term_accept`, второй вызов подтверждает этот флаг. Если `lead_intent` recruiting, corporate или non_target, второй вызов подтверждает этот intent; иначе ставит rental. Если extract вернул `housing_room` или types 10/11, второй вызов подтверждает, что клиент хочет комнату; вопрос «Is it shared room?» тип room не ставит. Если extract вернул `guests`, второй вызов считает только людей запрошенного заезда; поздний приезд число не увеличивает. Если confirm меняет число, `residents` пересчитывается от подтверждённых `guests`. Если extract вернул `whole_apartment`, второй вызов подтверждает, что клиент хочет целую квартиру; вопрос «private options within 10k?» слот не ставит. Истинные `qualify_refusal`, `greeting_only`, `image_mention` и `area_flexible` тоже проходят второй confirm. Hydrate эти слоты из regex не ставит. Сохраняется только день сегодня или позже. Календарный stay window короче 30 дней даёт срок меньше 1. Перед answer guard отдельный вызов модели классифицирует, какие qualify-поля спрашивает реплика бота.
8. Hydrate: сценарий по уже сохранённым слотам, `lead_intent` и флагам текущего extract. `area_flexible` сбрасывает район. Postponed yes/no, отказ от 30 дней, offer reject, flex и OOB sharing читают `affirmative` / `negative` / `offer_reject` / `flex_accept` / `flex_reject` / `sharing_accept`.
9. Qualify stall: если после hydrate по-прежнему не хватает трёх core-полей, этот ход ничего не добавил и нет полезной ссылки/юнита, а бот уже говорил или клиент прислал чужие ссылки — счётчик растёт. Три таких хода подряд и снова три недостающих поля → `qualify_stall` + handoff.
10. Упоминание фото без файла в событии → `notices#attachment`.
11. Просьба человека или бронь/просмотр → handoff + leave.
12. Жилец / поломка / продление / выселение / переселение → `notices#tenant` + leave. Tenant только когда этот клиент пишет про своё проживание; цитата чужого support-текста или просьба просмотра остаются rental. На HK текст направляет в приложение поддержки, специалиста в sales-чат не подключает. Вакансия на HK → `notices#recruiting` + goodbye + leave.
13. Срок < 30 дней, notice ещё не слали → `notices#short_term`.
14. Юнит не найден и заезд позже postponed → «юнит недоступен» + postponed notice.
15. Postponed, notice ещё не слали → сначала `qualify_lead(postponed)` и `set_move_in_date`, затем `notices#postponed`.
16. Postponed, клиент отказался заехать раньше → `notices#postponed_goodbye` + handoff. Согласие заехать раньше сбрасывает дальнюю дату и возвращает в Main. `leave_chat` до отказа runtime не пропускает.
17. Первый ход: голое `hi` без слотов → полный greeting и стоп. Иначе intro greeting дописывается в тот же первый ответ, отдельным пузырём intro не уходит. Повторное приветствие, благодарность за обращение, welcome и самопредставление в начале ответа модели срезаются.
18. Unanswered qualify flex: дата и срок уже есть, ход ≥ 2, клиент не заполнил спрошенные поля → до 3 вариантов и вопрос, подходят ли заезд/цена/срок. Без даты или без срока каталог этим путём не уходит. Если прошлое сообщение бота уже спросило ещё пустое qualify-поле, следующий ответ это поле повторно не спрашивает, кроме даты заезда: пока точный день пуст, дату можно спросить снова. Берётся другое ещё пустое поле, которое в прошлом ходе не спрашивали, только после сохранённой даты. Спрошенные поля классифицирует модель по тексту бота на любом языке; код сравнивает прошлый и текущий ответы и не опирается на список формулировок. `asked_fields: false` считается пустым массивом и ход не роняет. Не срабатывает для `non_target` / `short_term` / `postponed` / `corporate_accommodation` и при unit in focus. Если клиент только сменил район или уже сохранённый бюджет, а спрошенные qualify-поля всё ещё пустые, подборка всё равно уходит. Если спрошенные поля уже заполнены, смена бюджета или района снова показывает подборку только когда предыдущий ответ бота уже показал варианты. Заполненный срок, тип, дата или жильцы снимают уже показанную подборку и продолжают диалог. Если последний вопрос бота был про номер юнита или ссылку, подборка не запускается. Запрос more options после показанной подборки не закрывает чат и сразу показывает следующую пачку. Если в пачке часть цен выше бюджета, ответ открывается подписью про часть вариантов выше бюджета. Согласие или повторный пустой ответ → handoff. Отказ → обычный offer feedback. Явный отказ назвать поле (`не знаю` / `I don't know`) → handoff без гибкой подборки.
19. Corporate / recruiting / non_target intent из extract `lead_intent` → hydrate включает `corporate_accommodation` или `non_target`. Если extract этот intent не поставил, HK Main сам вызывает `activate_scenario non_target` для партнёрства, сотрудничества или коллаборации. Уже начатый rental-диалог код не переводит в `non_target` из‑за вопроса про WhatsApp или другой канал: замок смотрит слоты, сохранённые до текущего extract. Дата, срок, тип или бюджет из того же первого сообщения замок не включают. `urgent_move_in` только если ключ есть в `scenario_keys`. Категория, которая совпадает с ключом из `scenario_keys` и которой нет в `ROUTES`, включает одноимённый сценарий.

---

## 9. Дата заезда

Extract (`lib/qualifyExtract.js`) — один completion, temperature 0. Вход: текущая реплика, `TODAY`, ранее сохранённый день, короткий system prompt и few-shot. Полный транскрипт не отдаётся. Ответ: JSON с `move_in_date`, `budget`, `budget_currency`, `unlimited_budget`, `listing_price`, `period_months`, `types`, `housing_both`, `housing_room`, `whole_apartment`, `area`, `residents`, `guests`, `lead_intent`, `short_term_accept` и intent-флагами. Парсер берёт последний JSON-объект. Если `all_options` истинный, runtime делает `confirmClientAllOptions` и снимает флаг, если клиент не просил показать все объявления. Если `more_options` истинный, runtime делает `confirmClientMoreOptions` и снимает флаг, если клиент не просил следующую пачку. Если `wants_booking` истинный, runtime делает `confirmClientWantsBooking` и снимает флаг, если клиент только назвал юнит, попросил информацию или процитировал support-текст с просьбой просмотра. Если `wants_operator` истинный, runtime делает `confirmClientWantsOperator` и снимает флаг без просьбы человека. Согласие на предложение бота подключить специалиста и отказ от бота/AI флаг оставляют. Строка причины в `offer_reject_reason` считается истинным флагом до confirm. Если extract вернул `wants_end`, runtime делает `confirmClientWantsEnd` и снимает флаг на «look first» и на коротком `ys thx` после вопроса бота. Если `lead_intent=tenant`, runtime делает `confirmClientTenantIntent` и при отказе ставит rental. Если extract вернул `offer_reject`, runtime делает `confirmClientOfferReject` и снимает флаг на вопросе про цену. Отказ из‑за слишком высокой цены остаётся `offer_reject`. Если `sharing_accept` истинный, runtime делает `confirmClientSharingAccept` и снимает флаг на вопросе про ванную. Истинные `affirmative`, `negative`, `flex_accept`, `flex_reject`, `offer_reject_reason` и `short_term_accept` тоже проходят второй confirm. `lead_intent` recruiting / corporate / non_target проходит `confirmClientLeadIntent`. `housing_room` и types 10/11 проходят `confirmClientHousingRoom`. `whole_apartment` проходит `confirmClientWholeApartment`. `housing_both` проходит `confirmClientHousingBoth`: вопрос, есть ли квартиры или комнаты, и вопрос сколько стоят комнаты или квартиры, смешанный поиск не включают. Район код берёт из `area` модели и из буквального совпадения справочника: модель возвращает каноническое имя, код принимает его только если текст клиента называет этот район буквально или близким написанием вроде `Happy Vale` → `Happy Valley`. `guests` проходит `confirmClientGuests`: считаются только люди запрошенного заезда. Если confirm меняет число, `residents` пересчитывается от подтверждённых `guests`. Истинные `qualify_refusal`, `greeting_only`, `image_mention` и `area_flexible` тоже проходят второй confirm. Правила даты ниже по-прежнему живут в `lib/moveInExtract.js`. Слэш-даты и окна early/mid/late код ставит сам; иначе остаётся календарный день модели.

После ответа модели:

- `calendarMoveInDate` принимает только календарный день;
- если клиент не писал год, прошедший день/месяц переносится на ближайшую дату сегодня или позже — только если назван месяц, числовая дата, Christmas/New Year или китайский `月`;
- день недели без месяца год не крутит;
- двузначный год (`20th Dec 26`) считается явным годом;
- явный прошедший год → `null`;
- `applyClientMoveInDate` пишет только upcoming-день.

Сохраняется: названный день; 1-е число для beginning/early/in/from/голого месяца и для диапазона месяцев без дня (`July or August 2027` → 1 июля); окно early/mid/late и недели месяца (`Jan 2nd week` → 8–14 января; квалификация по первому дню, поиск подходит если юнит свободен в любой день окна); последний день для end of month / EOY, код не даёт голому месяцу перетереть этот день первым числом; первый день диапазона; today для ASAP, в том числе `christmas as soon as possible`; если маркетинг-сценарий совпал по ключевым словам начала диалога, окно Move-in из этого сценария, квалификация по первому дню, поиск подходит если юнит свободен в любой день окна; пока кампания активна и клиент не назвал свою дату, после полуночи первый день окна становится новым сегодня; 25 Dec / 1 Jan для праздников, если кампания не задала своё окно; DD/MM для слэша и точек.

Не сохраняется: during без дня; квартал без дня; next week / soon / weekend; `on my way` без другой даты; checkout, `I leave on`, stay-until, выезд, конец аренды, скидка, promo, виза, availableFrom; любая дата, которую extract не вернул. Stay-until не заменяет уже сохранённый заезд, даже если в том же сообщении другой человек «arrive». Подпись Christmas рядом с другим названным месяцем этот месяц не стирает. Подпись объявления Christmas + immediate availability заездом не становится, пока маркетинг-сценарий не задал Move-in. Regex запасную дату не подставляет. Если extract упал, дата и остальные qualify-слоты остаются как были, ход продолжается, ошибка пишется в лог.

Год из даты бюджетом не становится: немаркированные числа 2000–2100 extract не принимает как цену.

`set_move_in_date` читает только сохранённую upcoming-дату, аргумент модели игнорирует. Если даты нет — `invalid_move_in_date`. В CRM уходит `YYYY-MM-DD`. Search / qualify / classify читают только upcoming saved date.

Порог postponed: сегодня + 4 месяца + 1 день (`computePostponedFromDate`). Строго позже порога → `postponed`.

---

## 10. Hydrate и категории

Порядок вопросов: дата → срок → тип → бюджет. Район не спрашивают.

Hydrate по текущей реплике больше не вызывает `extractSearchArgs` для бюджета, срока, типа, района и жильцов. Эти слоты уже записаны после `extractClientQualify` и проверок кода. `listing_price` в Dialog budget не пишется; lookup каталога идёт по этой сумме из того же extract. Stay window (`mid Feb–mid June`, `15 Feb–15 Jun`) код принимает как `period` модели; если в тексте есть явное число срока, значение должно с ним совпасть. Search / classify / `get_min_price` / `qualify_lead` читают сохранённые слоты и не берут budget/period/types/area из tool. `null` не стирает ранее сохранённое поле. Если extract упал, слоты остаются как были, ошибка пишется в лог. `extractSearchArgs` остаётся только тестовым stand-in.

Hydrate сам ставит сценарий:

- `lead_intent` tenant / recruiting / non_target → `non_target`; tenant больше не собирается из списка фраз;
- дата позже порога → `postponed`;
- срок < 30 дней → `short_term`;
- комната / Single / Ensuite → `sharing`;
- заезд сегодня/завтра → urgent;
- бюджет ниже минимума или на дату нет вариантов в бюджете → `out_of_budget`, только если срок уже сохранён.

Unit in focus блокирует sharing / private / postponed. «Apartment and room too» тип в room не сворачивает: первая пачка сначала квартиры, потом комнаты. Если запрошенной квартиры нет, другие квартиры в бюджете идут в пачку. Если запрошенного квартирного типа в каталоге нет вовсе, поиск его пропускает и сразу берёт остальные квартиры. Комнаты квартирный поиск не добавляет: пустой результат уходит в flex по дате, сроку или бюджету. Два и более жильца: поиск и catalog min от 14000 HKD, Single room не отбрасывается по типу. `around April` без дня модель должна вернуть null. `一年以上` и `long-term` без более короткого срока модель возвращает как 12 месяцев. Поиск и `get_min_price` без сохранённого срока не запускаются и модели до срока не выдаются. Цену объявления extract возвращает как `listing_price`; runtime проверяет каталог по этой сумме и не пишет её в бюджет. Голая сумма после вопроса про площадь, ванную или объявление тоже `listing_price`. Если сумма совпадает с уже сохранённым бюджетом, listing lookup не запускается. После уже показанного каталога listing lookup тоже не запускается, и вопрос про показанную цену сохранённый бюджет не переписывает. Вопрос после показа каталога не переписывает бюджет и тип. Вопрос про комнату с новым бюджетом вроде `up to 7.5-8k if that's possible?` сохранённый бюджет и тип тоже не стирает, если это не вопрос про уже показанную цену. Вопрос `any studio at $10000?` после показанной пачки обязан прямо сказать, что студии за 10000 нет. Стартовая сумма каталога вроде `apartments from 8400` не `listing_price`. Вопрос `were these shared?` отвечает, что показанные квартиры private, без новой пачки. Повтор месячной суммы клиента — бюджет, не `listing_price`. `wants_end` закрывает чат `notices#goodbye` без handoff оператору. Подпись объявления (`Christmas` + immediate availability или голое `Christmas`) дату клиента не ставит. `until` / `till` месяца сохранённый заезд не переписывает; если заезд уже сохранён, код пишет срок от этого заезда до выезда. Путь attachment возвращает ранее сохранённый заезд и дату из подписи файла не оставляет. Вопрос про shared living room после квартирного оффера тип в room не переводит.

Согласие на 30 дней extract возвращает `short_term_accept`; код снимает `short_term` и ставит `period=1` только если срок ещё пуст. Комната после согласия → `sharing`.

Категории CRM: `no_information`, `target`, `supertarget`, `sharing`, `short_term`, `postponed`, `out_of_budget`, `non_target`, `private_apartment`, `corporate_accommodation`. `non_target` липкий. `target` без даты + бюджета + срока ≥ 1 месяца код не ставит. `supertarget` — заезд сегодня/завтра при известных бюджете и сроке. Qualify `short_term` после согласия код отвергает.

HK scenarios в админке: `postponed`, `sharing`, `short_term`, `private_apartment`, `corporate_accommodation`, `out_of_budget`, `non_target`.

---

## 11. Ход модели

System prompt: `shared_preamble` (если есть) + `TODAY` + `POSTPONED_FROM_DATE` + Main + тело активного сценария + skill `robot_message` на робот-ходе + кусок memory (до ~6000 символов, релевантные строки) + Dialog state + последние 16 строк истории + факты юнита + HARD RULE.

Модель: `getAiModel(bot_id)`, иначе `AI_MODEL`. Temperature 0.2. До 14 tool-шагов, до 2 попыток при ошибке API. Клиенту один пузырь: последний успешный `make_answer`.

Scope tools:

- Main → `ol_bot_scope_tools.scope_key=main`
- сценарий → `scenario:{name}`
- робот-ход → `skill:robot_message`
- каталог функций читается из `ol_bot_settings.tool_keys`; schema и галочки — из админки
- `activate_scenario`, `make_answer`, `redirect_to_operator` тоже из `ol_bot_scope_tools`, код их больше не подмешивает
- tool без handler в `tools.js` не отдаётся модели: `tool_handler_missing`
- после `activate_scenario` tools в том же ходе перечитываются из scope нового сценария
- `skill_keys` задаёт skills хода: встроенные ключи обязательны для своих путей, новый skill уходит в instruction, `runtime_gates` нет

Если чат уже connected, schema `set_wikibot_in_chat_status` оставляет только `disconnected`.

Типы search: `0` Studio, `1` 1br, `2` 2br, `3` 3br, `10` Single, `11` Ensuite. Дробный срок вроде `3.5` ищет ступени 3 и 4. Forced search срабатывает, когда есть дата + бюджет + срок + тип.

| Tool | Код |
|------|-----|
| `search_apartments` | Локальный поиск. Нужны дата + бюджет + срок + тип. Дату, бюджет, срок, тип и район берёт только из Dialog state и не пишет tool-args модели. Карточка отдаёт `unitNumber`, ссылку, цену, `availableFrom`, каталожный тип и `text`. Модель читает в Main, сценариях и схеме tool, что юнит называется каталожным типом. `private room` в тексте объявления — отдельная спальня в общей квартире. Если смешанная пачка выше бюджета состоит только из комнат, сценарий велит назвать квартирный порог; runtime дописывает его, если модель пропустила. После показанных ссылок повторный поиск только при more/all, отказе или уже принятом flex. Показанный empty-search pack сам поиск не открывает |
| `get_min_price` | Минимум по сохранённым типу / сроку / дате. Без сохранённой даты или срока не вызывается. Бюджет для этого вызова не нужен. Если тип ещё открыт или включён `housingBoth`, рядом с общим минимумом tool отдаёт `room_min_price` и `apartment_min_price`. Main, сценарии и схема tool велят назвать оба порога, если клиент спросил, сколько стоят комнаты или квартиры. Tool `types` / `period` минимум не подменяют |
| `get_apartment_by_unit_number` | Карточка, лестница, availableFrom. Lookup только exact uid / unit / sku. Берёт юнит или ссылку из реплик клиента, не tool-arg модели. Пока юнит или ссылка каталога не названы, tool модели не выдаётся. Цена объявления и чужая ссылка вроде Instagram не юнит. Без названного юнита нельзя говорить, что объект не найден; после поиска с вариантами фраза, что запрошенный тип не входит в бюджет, допустима |
| `classify_budget_target` | Считает target / out_of_budget по сохранённым бюджету / типу / району / сроку / дате и каталогу без exclude показанных. Tool budget/price/types не подменяют слоты. Окно — дни до postponed−1, не фиксированные 60. `unlimitedBudget=99999`. Supertarget возможен при заезде сегодня/завтра. Floor смотрит availability на дату клиента |
| `qualify_lead` | Категория + запись UF. Бюджет, срок, дату, тип и район берёт из Dialog state, не из tool. Код может перебить модель: нет даты/бюджета/срока → target не ставится; вакансия → non_target |
| `set_move_in_date` | Запись сохранённой даты |
| `set_wikibot_in_chat_status` | connected / disconnected |
| `leave_chat` | Leave snapshot + выход |
| `activate_scenario` | Смена сценария: в этот же ход подмешивается текст сценария и tools из `ol_bot_scope_tools` нового scope |
| `make_answer` | Клиентский текст через guard |
| `redirect_to_operator` | Terminal B |

Если фильтры собраны, а модель не искала, runtime сам вызывает `search_apartments` (`forceCatalogSearchIfNeeded`), только когда этот tool есть в текущем `ol_bot_scope_tools`. Повторный поиск форсируется после flex, смены района, `more`/`all`. Если поиск пуст, runtime сам продолжает `search_apartments` в том же ходе с следующим изменённым фильтром.

Ошибка API после двух попыток → `notices#fallback` + handoff.

После `set_move_in_date` leftover-гейт `dateGateAfterMoveIn` может сразу отдать postponed / unit-miss-far notice. Сама дата из tool больше не приходит: гейт срабатывает только если сохранённая дата уже postponed.

Если модель к концу хода не вызвала connected, runtime ставит connected сам (`connect_fallback`).

Отказ от показанной опции: runtime ставит `awaitingOfferFeedback` и не даёт новый search, пока клиент не скажет, что не подошло. После ответа — следующий поиск.

После ответа клиенту в `non_target` runtime сам ставит terminal A, даже если модель не вызвала `leave_chat`. На HK tenant-issue закрывает чат без передачи оператору, в том числе если модель сама ушла в `non_target`.

Stay window `mid Feb–mid June` / `15 Feb–15 Jun` extract пишет `period` в месяцах. Дата заезда берётся со старта диапазона, дата выезда заездом не становится. Явный `N months` побеждает, если число есть в тексте. Household и жильцов ставит extract. Sharing / short_term / corporate hydrate читает уже сохранённые слоты и `lead_intent`.

---

## 12. Каталог

Поиск идёт по in-memory кэшу `ol_bot_apartments` портала, не по живому Tilda в момент ответа.

HK refresh: Tilda storeparts `902357546562` + promo `998038101362`, uid-dedupe. AE: catalog / featured / longterm. Пишет в свой `bot_id`, каталог общий по `portal_id`.

Поля объекта: uid, title, unit_number, link, area, type, availableFrom, rentType, category, price, priceVariants, text.

Тестовые HK uid `518952402443` / `791862827053` / `840803611863` / `653301849363` и `is_test` в админке видны, клиенту не предлагаются.

`availableFrom`: `now` / Immediately → сегодня; `From 21 December` — тот же `parseIsoDate`, что и fit; недавний прошлый From (≤14 дней) → сегодня; голый месяц, который уже начался → сегодня.

Fit: `availableFrom <= moveIn <= maxMoveIn`. Если объект свободен сегодня или раньше — max = today+14, иначе availableFrom+14. Для окна early/mid/late или недели месяца юнит подходит, если хотя бы один день окна попадает в этот 14-дневный fit. `before_available` / `after_max_window` — отдельные причины miss.

---

## 13. Поиск

Кнопки `config/ol-bot.js`: пачка 3, `all`/`все`/`全部` = 5, `priceFlex=1.1`, `slightOverBudget=1.2`, prefer R2R + category A. Подпись «немного выше бюджета» только если каждая цена выше бюджета не больше `slightOverBudget`.

Фильтры: дата (fit+окно), район если назван, тип, цена ступени срока. Поиск без сохранённого срока не запускается. Сортировка по цене. Сначала предпочтительные rentType/category, затем остальные.

Если точных мало — добивка до размера пачки вариантами до +10% бюджета с comment. Если точных нет и +10% пусто — первая пачка сразу отдаёт ближайшие варианты выше бюджета, без вопроса «поднять бюджет?». Если в бюджете есть другой тип, та же пачка сразу добавляет эти варианты в диапазоне клиента. Если все показанные цены выше сохранённого бюджета, ответ клиенту открывается подписью, что можно предложить варианты выше бюджета, дальше цена и описание, затем вопрос, как вариант; «немного» только если каждая цена выше бюджета не больше чем на 20%. Если в пачке есть и варианты выше бюджета, и другой тип в диапазоне клиента, ответ говорит, что исходного типа в бюджете нет. Если показаны ближайшие варианты с другим сроком, датой или типом, подпись говорит про этот срок / дату / тип. Если эти варианты ещё и выше бюджета, runtime дополнительно пишет подпись про бюджет. Если модель подпись пропустила, runtime дописывает её. Если точных нет — может предложить тип на ступень ниже; такой показ считается предложенным типом: слот клиента не переписывается до согласия, ответ открывается подписью про другой тип. Следующая пачка после показанных ссылок (`nextBatch`) продолжает каталог по дате/типу даже выше +10%. Отказ в `out_of_budget` эту пачку не открывает: runtime идёт по лестнице — другие районы, другой срок, тип ниже, затем другая дата заезда. Если поиск пуст, в том же ходе `search_apartments` вызывается снова: runtime меняет район, срок или тип и ищет дальше, пока не найдёт варианты или не исчерпает гибкий поиск. Повтор уже найденной выдачи в том же ходе не делается.

`exclude` / `shownLinks` — только реально отправленные клиенту ссылки. Model `exclude_ids` не прячет непоказанное.

Тип до явного ответа клиента моделью не фиксируется. Sharing ищет только `[10,11]`. Целые — `[0–3]`. Both — оба пула.

Пустой именной район → варианты из других районов каталога. «Change area» / «any area» сбрасывает район.

Пустой поиск:

1. Если без даты варианты есть, а заезд позже окна (`after_max_window`) — не прыгать на +1 месяц; если probe нашёл более раннюю дату, сразу показать эти варианты и сказать, чем дата отличается.
2. Если miss `before_available` / `mixed` и на исходную дату в выдаче пусто — автопоиск +1 месяц, клиенту говорят, что можно предложить варианты с другой датой заезда, цена и описание, «как вам такой вариант?».
3. Иначе probe по каталогу: срок → дата → бюджет → тип (район только если клиент его назвал и он уже пуст). Если изменение уже дало ≥1 вариант, search сразу возвращает эти объекты. Клиенту обязательно пишется подпись про другой срок / дату / тип, цена и описание, «как вам такой вариант?». Слоты клиента не переписываются, пока он не согласится. Следующие пачки держат предложенный фильтр. Отказ от предложенного срока/даты/типа снимает этот flex, не спрашивает «что не подходит?» и показывает следующую доказанную альтернативу.
4. Второй пустой поиск подряд, если ни одно изменение не открыло выдачу → один close + менеджер.

Unanswered qualify flex ищет с сохранёнными датой и сроком, без обязательных бюджета и типа, до 3 вариантов. Если пачка пустая, runtime сначала пробует empty-search probe, затем спрашивает следующее недостающее qualify-поле. Handoff `qualify_flex_empty` только когда квалификация закрыта и probe пустой.

---

## 14. Unit in focus

Номер / tproduct / found блокируют auto-route в postponed/sharing/private. Leave только при просьбе человека или подтверждении просмотра/брони.

Found: бот продаёт этот юнит, цены и availableFrom только из каталога / quote. Несколько ступеней — перечислить все; при известном сроке — только эту ступень. Пока клиент не принял предложенный срок empty-search, quote и `notices#unit_quote` берут этот предложенный срок и его цену. В quote и в карточке поиска для модели ведущий `From` снимается, каталожный разбор даты по-прежнему читает сырое `From 7 January`.

Дата раньше availableFrom или позже maxMoveIn → `notices#unit_fit`, один вопрос сменить дату или подобрать другое.

`not_found` + обычная дата → кратко «недоступен» и поиск альтернатив. `not_found` + дата после postponed → early notice, без сценария postponed.

---

## 15. Исходящий текст

`make_answer` → `guardMakeAnswer` → `clientSafeAnswer` → `prepareClientAnswer` → `deliver`.

`deliver` ещё раз гоняет `clientSafeAnswer`. Ключ `skill:client_notices#…` подменяется текстом notices. Технический текст и reasoning leak клиенту не уходят: такое исходящее блокируется и пишется в лог. Live send: `POST /bots/:botId/messages` с `dialogId` и `fields`. Показанные ссылки запоминаются из реально отправленного текста.

`prepareClientAnswer`: санитизация, для RU локализация типов каталога, не больше двух вопросов в сообщении.

К сообщениям клиенту обычно крепится keyboard оператора из `notices#btn_operator`: две кнопки EN и RU, обе шлют `/operator`. WhatsApp-кнопки видит клиент; сотрудник забирает чат в Bitrix: Мессенджер → Контакт-центр → Ответить.

Guard режет, среди прочего:

- повтор известного поля, включая сохранённый день; вопрос «что не подходит» после отказа от показанных вариантов этим блоком не режется;
- любой ответ без вопроса про день, пока даты нет (кроме handoff / goodbye / postponed / short_term / tenant / non_target);
- оффер без бюджета;
- поиск-ответ без всех ссылок пачки (недостающие runtime дописывает и проверяет снова);
- «несколько» при N=1;
- вопрос про район;
- wait-only;
- самобронь;
- неверный язык, включая путунхуа / упрощённый китайский / хангыль при `language=yue`;
- пачка из трёх и более qualify-полей в одном ответе;
- повтор short_term / postponed notice;
- oob без цифр минимума и разрыва, кроме sharing/`single_room`/`ensuite_room` и уже показанных вариантов;
- пустой поиск без причины / без proven flex / повтор той же отбивки.

Пустой ответ модели: runtime шлёт страховочный notice (tenant, short_term, postponed, unit quote/fit, proven flex, следующий qualify-вопрос, greeting). Ключ `continue_known` клиенту не уходит. Если квалификация ещё не закрыта, safety спрашивает первое недостающее поле даже если прошлый ход его уже спрашивал. Если квалификация закрыта, safety сама вызывает `get_min_price` при out of budget, ищет каталог и отдаёт варианты либо empty-search close. Если каталог уже показан и клиент назвал цену, повторил сохранённый бюджет или прислал `??`, пустой ход коротко повторяет цену уже показанных юнитов и бюджет. Этот recap идёт раньше вопроса, что не подходит. Вопрос про ванную или удобства без цены не подменяется этим recap: если пачка из одних комнат, уходят факты sharing, иначе уточнение по уже показанным вариантам. Факты sharing уходят только если в показанной пачке одни комнаты и клиент спросил про sharing или ванную, без новой выдачи ссылок. Если жильцов двое и больше, пустой ход после показа каталога снова спрашивает выбор и говорит, что менеджер подтвердит доступность для этого числа людей. Если клиент просил квартиру, а в показанной пачке её нет, пустой ход снова ищет запрошенный тип. После показа каталога такой вопрос не запускает `get_min_price` и `search_apartments`. Пачка из трёх qualify-полей блокируется и когда реплика ещё называет минимальный срок 30 дней. Отказ без причины по-прежнему спрашивает, что не подходит. Guard `catalog_repeat` режет повтор той же выдачи ссылок без нового поиска в этом ходе. Ответ про ванную или удобства уже показанных вариантов без ссылок этим guard не режется. Фраза out of budget, что запрошенный тип не входит в бюджет, после поиска с вариантами не считается выдуманным `not found`. Если клиент закрыл только часть ранее спрошенных qualify-полей, оставшееся поле можно спросить снова. `get_min_price` в одном ходе повторно не считается. Если plain-ответ модели отброшен guard, runtime один раз повторяет ход с причиной блока. После трёх подряд заблокированных `make_answer` цикл tools останавливается. Handoff из пустоты — только если leave-гейт уже открыт. Служебный текст `Catalog minimum is …` клиенту не уходит.

---

## 16. Leave-гейты

Перед leave/handoff код проверяет по порядку:

1. Unit fit / quote, если юнит подтверждён каталогом.
2. Out of budget ladder: сразу показать ближайшие варианты каталога даже выше бюджета и спросить, подходит ли цена. Не спрашивать повышение бюджета, пока клиент не увидел вариант. Дальше: другие районы без вопроса про район → другой срок → типы вниз до studio. Отказ после первой пачки продолжает эту лестницу, включая другую дату заезда, а не следующую более дорогую пачку того же типа. Показ студии закрывает лестницу, даже если сохранённый тип клиента ещё 3BR. Если комнаты в бюджете уже показаны в первой пачке, повторный вопрос про коливинг не задаётся. Если комнаты ещё не показаны и бюджет строго ниже общего минимума каталога — один вопрос про комнату в коливинге. Если бюджет не ниже минимума — один close и handoff. Leave до конца лестницы запрещён, кроме просьбы человека. Если отвечающая модель вызывает `leave_chat` с причиной просьбы человека или отказа от AI, лестница и `offer_feedback_required` этот leave не держат. Бронь без флага `wants_booking` так не проходит.
3. Sharing: те же правила поиска/leave, что у квартир. Если жильцов двое и больше — пол 14000 HKD, Single room остаётся при подходящей цене; после показа опций бот говорит, что менеджер уточнит доступность для этого числа людей, и спрашивает выбор; leave только на просмотр, бронь или просьбу человека. Фраза про менеджера в оффере не проходит как handoff-notice. Пока клиент не попросил просмотр, бронь или человека, такой occupancy-ответ не идёт через OOB leave ladder.
4. `non_target` без goodbye — сначала goodbye.
5. Поиск: нельзя сдаться до первого search; после показанных опций при отказе сначала спросить, что не так; после ответа искать дальше; если клиент уже получил этот вопрос и снова отвечает без причины, feedback закрывается и сценарий ищет следующую пачку; если пустой поиск уже нашёл ближайшие варианты по сроку/дате/типу — сразу показать их; два пустых поиска или пустой probe — можно leave. После показанных вариантов leave без `wants_operator` / `wants_booking` / `wants_end` и без причины просьбы человека блокируется. Пустой каталог — можно сразу. Corporate — leave по просьбе человека или reason про корпоративное размещение, поиск не обязателен. Terminal category, которую код не ставил, leave не открывает. `wants_end` и `wants_operator` открывают leave без лестницы OOB и без unit in focus. Причина `leave_chat` про человека или отказ от AI тоже открывает leave, даже если extract не поднял `wants_operator`. `make_answer` не отправляет выдуманную tproduct-ссылку, если каталог портала загружен.

`assertHandoffAllowed` закрывает `leave_chat`, `redirect_to_operator` и handoff-текст в `make_answer`.

---

## 17. CRM

Пишет только в сделку, которую Bitrix уже привязал к OL-чату. `crm.deal.add` в рабочем ходе не вызывается: нет `dealId` → ошибка записи, не создание сделки.

Условия записи: не sandbox, `crm_enabled` бота, `CRM_ENABLED` ≠ 0, есть webhook и `field_mapping.crm_uf`.

Ключи `field_mapping.crm_uf`: `category`, `chatStatus`, `apartmentType`, `residents`, `stayDuration`, `planningToMove`, `budget`, `moveInDate`. Подписи на карточке сделки: `OL Bot Lead Category`, `OL Bot Chat Status`, `OL Bot Apartment Type`, `OL Bot Residents`, `OL Bot Stay Duration`, `OL Bot Planning To Move`, `OL Bot Budget`, `OL Bot Move-in Date`. Enum id берётся через `crm.deal.userfield.list` по handbook label. Перед leave `enrichStateForLeave` собирает тип, срок из `period`, planning из дней до заезда и категорию.

| Когда | Что |
|-------|-----|
| `qualify_lead` | категория |
| connected / leave | статус чата бота |
| `set_move_in_date` / leave | дата заезда `YYYY-MM-DD` |
| leave snapshot | тип, жильцы, срок, planning, бюджет-диапазон, категория, дата |

Single/Ensuite в CRM → Room. Общий `apartment` в OL Bot Apartment Type нет: leave snapshot это поле пропускает и пишет остальные известные UF. Срок пишется, только если клиент его назвал. Enum UF резолвятся по handbook labels (`handbook_crm`). Бюджет мапится в диапазон handbook.

Sandbox CRM не пишет. Карточка сделки в Analysis — preview, не обязательно уже записанные UF.

---

## 18. Terminal A / B и статусы

**A.** Короткий notice клиенту при необходимости → CRM disconnected + leave snapshot → `POST /bots/:botId/openlines/session/operator` → `handedOff=true` → `ol_bot_chats.escalated=1`.

**B.** Без текста клиенту → disconnected → leave → operator.

Staff takeover: без ответа сотруднику, CRM leave. `staff_message` переводит сессию на автора сообщения. `staff_pickup` сессию сотруднику не отбирает и в очередь не возвращает.

Operator summary собирается моделью по skill `operator_summary` и остаётся во внутреннем state, клиенту не уходит.

После leave бот в этот чат не отвечает.

---

## 19. Что пишется в аналитику

Live-ход: user + assistant в `ol_bot_messages` (тело до 5000 символов), upsert `ol_bot_chats` (метрики ответа, credits = tokens/1000, category, tags=scenario). Meta хода: model, tools, analysis, slots, filters, safety_tag, reask_key, asked_fields, preview карточки сделки. Early-path пишет тот же полный meta, что и LLM-ход. `shownLinks` в filters нормализуются без `[/url]`. Weekly escalate buckets: `unknown`, `user_requested`, `staff`, `rule`. Ошибка записи хода не глотается. Ошибка restore inbox / CRM / notify / handoff пишется в лог worker.

Sandbox пишет те же таблицы с `is_sandbox=1` и в weekly analytics не попадает. Ошибка `persistSandboxTurn` пишется в `console.error`, ход клиенту всё равно отдаётся.

`/ol-bot/analytics` — чаты, карточка, каталог, квота Alaio. В Analysis ссылка на Bitrix-сделку стоит у блока Bitrix deal card и у `dealId` в слотах.

В памяти worker хранит последние 200 строк внутреннего лога; основной лог процесса — supervisor file.

---

## 20. Sandbox

UI `/ol-bot/sandbox`. Laravel проксирует на Node:

- `POST /sandbox/turn` `{ bot, sessionId, text, fileId?, debounce? }`
- `POST /sandbox/pull|flush|reset`
- заголовок `X-Sandbox-Token`
- Laravel: `GET /ol-bot/sandbox`, `GET .../sessions`, `GET .../sessions/{sessionId}`, `POST .../turn|pull|flush|reset`

UI может слать debounce как live. Smoke/e2e — без debounce. BBCode и голые URL в UI кликабельны; в Bitrix уходит BBCode.

Sandbox использует тот же pipeline, включая extract даты и гейты. Нет Bitrix send, CRM write, new-chat notify, live `ol_bot_chats` metrics как у боевого хода (sandbox persist отдельный).

---

## 21. Карта файлов runtime

| Файл | Роль |
|------|------|
| `server.js` | HTTP, workers, sandbox routes |
| `lib/bot.js` | Ход, debounce, early paths, LLM loop, deliver, terminal |
| `lib/moveInExtract.js` | LLM-дата |
| `lib/scenarios.js` | Hydrate, routing, greeting helpers, prepareClientAnswer |
| `lib/searchApartment.js` | Поиск, fit, empty-search probe, parse availableFrom |
| `lib/tools.js` | Handlers tools, search/leave gates |
| `lib/answerGuard.js` | Проверка исходящего текста |
| `lib/reply.js` | Язык, ignore, Wazzup skip, файлы, handoff parse |
| `lib/crm.js` | UF сделки |
| `lib/catalog.js` | Tilda → `ol_bot_apartments` |
| `lib/analytics.js` | persist / restore |
| `lib/templates.js` | Загрузка шаблонов и scope tools |
| `lib/vibe.js` | Vibe REST |
| `lib/newChatNotify.js` | Отбивка нового чата |
| `lib/state.js` | Dialog state |
| `lib/messageDebounce.js` | Debounce входящих |
| `lib/settings.js` | Settings + кэш 5 с |
| `lib/bots.js` | Чтение `ol_bot_bots` |
| `lib/handbook.js` | CRM/areas handbook |
| `lib/categories.js` | Липкость категорий |
| `lib/types.js` | Словарь типов 0–3 / 10 / 11 |
| `lib/db.js` | MySQL pool |
| `lib/kb.js` | Выбор куска memory |
| `config/ol-bot.js` | Лимиты поиска, classify, тестовые uid |
| Laravel `app/Http/Controllers/OlBot/*` + `app/Services/OlBot*` + `app/Models/OlBot*` | Админка, sandbox proxy, analytics, quota, Eloquent-модели |

Тесты: `moveInExtract`, `answerGuard`, `searchApartment`, `reply`, `handoffGate`, `catalogContract`, `scenarios`, `feedback-regression`, `categories`, `sanitize`, `messageDebounce`, `newChatNotify`, `bitrixDealCard`, `clientNotices`. Полный `npm test` без `--test-force-exit` может зависнуть на открытых handles. Smoke: `npm run smoke:hk`.

Vibe REST, который runtime реально вызывает: `GET /bots/:botId/events`, `POST /bots/:botId/messages`, `POST /bots/:botId/openlines/session/operator`, `POST /bots/:botId/openlines/session/transfer`, `POST /openlines/dialogs/lookup`, `POST /openlines/sessions/search`, `GET /chats/:dialogId/users`, `GET /users/:id`, `POST /chat/completions`. Авторизация — заголовок `X-Api-Key`.

---

## 22. Что править где

- Фраза клиенту → `skill:client_notices`.
- Заглушка линии → строка в `skill:ignore_messages`.
- Шаг продажи → Main или `scenario:*` в админке.
- Какие tools видит модель → `ol_bot_scope_tools`.
- Порядок хода, дата, поиск, staff, CRM, leave → код, затем `skill:runtime_gates` и этот документ.
- Порог postponed в админку не выносить: формула в коде.
