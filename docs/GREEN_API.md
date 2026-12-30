# GREEN-API × Bitrix24 (дополнительное решение)

> **Не основная цель репозитория.** Адаптер WhatsApp и Telegram → Контакт-центр / Открытые линии. Не смешивать с DB-sync SPA 144/167/183, Wazzup/ChatApp monitoring, Open Lines Source, OL Bot.

Официальный NestJS-адаптер [green-api/greenapi-integration-bitrix24](https://github.com/green-api/greenapi-integration-bitrix24) лежит в `greenapi-bitrix24/` (без вложенного `.git`, контролируется этим репо). WhatsApp и Telegram используют один HTTP API GREEN-API; канал инстанса берётся из `getSettings.typeInstance`.

## URL

| Что | Значение |
|-----|----------|
| Публичный адаптер | `https://green.colifeb24apps.com` |
| URL приложения (локальное B24) | `https://green.colifeb24apps.com` |
| URL установки | `https://green.colifeb24apps.com/oauth/install` |
| Handler CRM SMS/WhatsApp | `https://green.colifeb24apps.com/webhooks/messageservice` |

## Flow

```
WhatsApp / Telegram ↔ GREEN-API instance
  ↔ greenapi-bitrix24 (Nest, :3000) ↔ nginx green.colifeb24apps.com
  ↔ Bitrix24 Контакт-центр / Открытые линии (входящие + ответы)
  ↔ Bitrix24 CRM: кнопка/вкладка GREEN-API → окно выбора линии → чат OL
```

## Runtime

- Код: `/var/www/colife_db/greenapi-bitrix24`
- БД: MariaDB `greenapi_bitrix24` (user `greenapi`, только localhost)
- Supervisor: `colife-greenapi` → `node dist/main`
- Лог: `storage/logs/colife-greenapi.log`
- Nginx: `deploy/nginx-green.colifeb24apps.com.conf.example` → sites-enabled после DNS + certbot

## Env (`greenapi-bitrix24/.env`)

- `DATABASE_URL` — MySQL connection string
- `APP_URL` — `https://green.colifeb24apps.com`
- `BITRIX24_CLIENT_ID` / `BITRIX24_CLIENT_SECRET` — из **локального** приложения на портале (не партнёрка)

Instance ID / API Token Green вводятся в UI Контакт-центра после установки приложения, не в Laravel `.env`.

Коннекторы:

- `greenapi_whatsapp` — GREEN-API WhatsApp
- `greenapi_telegram` — GREEN-API Telegram

Одна открытая линия = один инстанс. WhatsApp-инстанс сохраняется только в WhatsApp-коннектор, Telegram — только в Telegram-коннектор.

## Локальное приложение Bitrix24

На тестовом портале (Dubai или ГК): **Разработчикам → Локальное приложение** (серверное):

- Права: Открытые линии, Контакт-центр, Чат и уведомления, CRM, **Служба сообщений (`messageservice`)**, **Встраивание приложений (`placement`)**
- URL приложения / установки — см. таблицу выше
- После сохранения: скопировать client_id/secret в `.env` адаптера → `supervisorctl restart colife-greenapi`
- Открыть приложение / переустановить → Контакт-центр → **GREEN-API WhatsApp** или **GREEN-API Telegram** → Instance ID + Token
- После добавления `messageservice` / `placement` / Telegram-коннектора снова открыть приложение (bootstrap)

## Писать первым из CRM

1. В карточке сделки/контакта/лида/компании:
   - кнопка **GREEN-API** над таймлайном;
   - вкладка **GREEN-API** в ряду вкладок.
2. В окне выбрать линию GREEN-API. Номера берутся из текущей карточки, вручную не вводятся.
3. У каждого номера иконка канала выбранной линии. Перед показом номер проверяется: WhatsApp — `checkWhatsapp`, Telegram — `checkAccount`. Недоступный номер — серая неактивная иконка. Если линия не авторизована или проверка не удалась, окно показывает ошибку.
4. Клик по активной иконке создаёт или находит чат открытой линии, сразу привязывает его к текущей сущности CRM и открывает штатный мессенджер Bitrix. Текст клиенту из этого окна не отправляется. Существующий чат ищется по открытым линиям текущей карточки, контактов и компаний с тем же номером и сделок этих контактов. При открытии из лида дополнительно смотрятся лиды с тем же номером. `USER_CODE` Bitrix имеет вид `connector|line|externalChatId|bitrixUserId`, поэтому поиск по телефону в четвёртой части не используется. Если чат уже есть, в том числе после закрытой сессии, открывается он же. Служебное входящее, которым создаётся новый чат, сразу удаляется из открытой линии. Контекст, проверка номера и открытие чата требуют access token текущего сотрудника Bitrix. Виджет берёт токен через `BX24.getAuth` и обновляет его через `BX24.refreshAuth`, если токена нет или срок истёк.
5. Оператор пишет уже в открытой линии. Исходящие маршрутизируются строго по линии.
6. Также доступен провайдер `greenapi_wa` в таймлайне через **Сообщение / SMS/WhatsApp** (без OL).

Handler виджета: `/crm/whatsapp` (`CRM_*_DETAIL_ACTIVITY` + `CRM_*_DETAIL_TAB`). Handler SMS: `/webhooks/messageservice`.

## Команды

```bash
cd /var/www/colife_db/greenapi-bitrix24
npm ci
npx prisma migrate deploy
npm run build
sudo supervisorctl restart colife-greenapi
sudo tail -f /var/www/colife_db/storage/logs/colife-greenapi.log
```

DNS `green.colifeb24apps.com` → этот VPS, затем:

```bash
sudo cp /var/www/colife_db/deploy/nginx-green.colifeb24apps.com.conf.example /etc/nginx/sites-available/green.colifeb24apps.com
# временно listen 80 only для certbot, либо:
sudo certbot --nginx -d green.colifeb24apps.com
sudo ln -sf /etc/nginx/sites-available/green.colifeb24apps.com /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```
