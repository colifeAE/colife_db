<?php

return [
    'portal_domain' => env('B24_HK_PORTAL_DOMAIN', 'colifepacific.bitrix24.com'),
    'imap_host' => env('AIRBNB_IMAP_HOST', 'imap.gmail.com'),
    'imap_port' => (int) env('AIRBNB_IMAP_PORT', 993),
    'imap_username' => env('AIRBNB_IMAP_USERNAME'),
    'imap_password' => env('AIRBNB_IMAP_PASSWORD'),
    'since' => env('AIRBNB_SINCE', '2026-12-24'),
    'timezone' => env('AIRBNB_TIMEZONE', 'Asia/Hong_Kong'),
    'source_id' => env('AIRBNB_SOURCE_ID', 'UC_YC2S0T'),
    'category_id' => (int) env('AIRBNB_CATEGORY_ID', 0),
    'stage_id' => env('AIRBNB_STAGE_ID', 'NEW'),
    'currency_id' => env('AIRBNB_CURRENCY_ID', 'HKD'),
    'originator_id' => 'airbnb',
];
