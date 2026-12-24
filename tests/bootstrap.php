<?php

$forced = [
    'APP_ENV' => 'testing',
    'DB_CONNECTION' => 'mysql',
    'DB_DATABASE' => 'colife_db_testing',
    'DB_URL' => '',
];

foreach ($forced as $key => $value) {
    putenv($key.'='.$value);
    $_ENV[$key] = $value;
    $_SERVER[$key] = $value;
}

$database = (string) (getenv('DB_DATABASE') ?: '');
if ($database !== 'colife_db_testing') {
    fwrite(STDERR, 'Tests must use colife_db_testing, got '.$database.PHP_EOL);
    exit(1);
}

require dirname(__DIR__).'/vendor/autoload.php';
