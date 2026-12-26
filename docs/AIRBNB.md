# Модуль Airbnb HK (дополнительное решение)

> **Не основная цель репозитория.** Входящие письма Airbnb с ящика хоста создают сделки Sales на портале ГК. Это не Open Lines и не OL Bot: переписка из Битрикса в Airbnb в этот модуль не входит.

## Зачем

У обычного аккаунта Airbnb нет messaging API. Гость пишет в Airbnb, хосту приходит письмо. Модуль читает ящик `AIRBNB_IMAP_USERNAME`, разбирает inquiry / сообщение гостя / заявку на бронь и создаёт сделку в воронке Sales (`CATEGORY_ID=0`) с источником Airbnb (`SOURCE_ID=UC_YC2S0T`).

Повторные письма того же треда пишут комментарий в уже созданную сделку. Напоминания, снятия с публикации и служебные письма Airbnb пропускаются.

## Flow

```
Schedule airbnb:collect (каждые 5 минут)
  → AirbnbCollectCmd
  → CollectAirbnbInbox
  → AirbnbInbox (IMAP Gmail, UID остаётся непрочитанным)
  → AirbnbEmailParser (X-Template)
  → AirbnbDealSync
      → crm.item.add contact + deal
      → crm.timeline.comment.add
  → airbnb_threads / airbnb_messages
```

Дедуп: `Message-ID` письма и ключ треда (`thread:{id}` или `reservation:{code}`). Старые письма до `AIRBNB_SINCE` не импортируются.

После успешного live-сбора в `airbnb_collect_state` пишутся `last_collected_on`, `uidvalidity` и `last_uid`. Следующий запуск читает только UID больше `last_uid`. Диапазон `UID n:*` на IMAP может вернуть последнее письмо, даже если его UID меньше `n`, поэтому такие UID отбрасываются до скачивания тела. Дата нужна для первого прохода, `--since=` и случая смены `UIDVALIDITY`: IMAP `SINCE` берёт UTC-дату начала окна, затем фильтр по реальной дате письма. Тело читается через `BODY.PEEK[]`, флаг Seen не ставится. Битые письма без `Message-ID` или обязательных полей пишутся в `AIRBNB_SKIP_INVALID`, курсор после успешного прохода всё равно двигается. Ошибки Bitrix курсор не двигают. `--dry-run` курсор не двигает.

Заявка на бронь (`BOOKING_RTB_TO_HOST`) не содержит thread id. Если на том же `listing_id` и имени гостя уже есть ровно одна сделка inquiry/переписки, заявка пишется в неё и ключ `reservation:{code}` запоминается. Обратно: сообщение с thread id садится на единственную reservation-сделку того же объекта и гостя. Если кандидатов несколько, новая сделка не угадывается.

Телефона и email гостя в письмах нет.

## Env

- `AIRBNB_IMAP_HOST` / `AIRBNB_IMAP_PORT` — IMAP Gmail
- `AIRBNB_IMAP_USERNAME` / `AIRBNB_IMAP_PASSWORD` — ящик и пароль приложения
- `AIRBNB_SINCE` — дата начала обработки (`YYYY-MM-DD`, таймзона `AIRBNB_TIMEZONE`)
- `AIRBNB_SOURCE_ID=UC_YC2S0T`
- `AIRBNB_CATEGORY_ID=0`
- `B24_HK_*` — OAuth локального приложения ГК

## Команды

```
php artisan airbnb:collect
php artisan airbnb:collect --dry-run
php artisan airbnb:collect --since=2026-12-24
```

## Файлы

| Файл | Роль |
|------|------|
| `app/Services/AirbnbInbox.php` | IMAP |
| `app/Services/AirbnbEmailParser.php` | Разбор письма |
| `app/Services/AirbnbDealSync.php` | Контакт, сделка, комментарий |
| `app/Jobs/CollectAirbnbInbox.php` | Сбор |
| `app/Console/Commands/AirbnbCollectCmd.php` | `airbnb:collect` |
| `config/airbnb.php` | IMAP, источник, воронка |
| `airbnb_threads` / `airbnb_messages` | Дедуп |
| `airbnb_collect_state` | Дата и IMAP UID последнего успешного сбора |

## Логи

Канал `airbnb` → `storage/logs/airbnb.log`.

Маркеры: `AIRBNB_COLLECT_OK` (`since`, `last_uid`), `AIRBNB_DEAL_CREATED`, `AIRBNB_COMMENT_ADDED`, `AIRBNB_SKIP_TEMPLATE`, `AIRBNB_SKIP_DUP_MESSAGE`, `AIRBNB_SKIP_INVALID`.
