<?php

namespace App\Console\Commands;

use App\Jobs\CollectAirbnbInbox;
use Illuminate\Console\Command;

class AirbnbCollectCmd extends Command
{
    protected $signature = 'airbnb:collect {--dry-run : Parse mailbox without writing Bitrix deals} {--since= : Process emails on or after this date (YYYY-MM-DD)}';

    protected $description = 'Create HK Sales deals from Airbnb host emails';

    /**
     * Collect Airbnb inbox emails into Bitrix deals.
     */
    public function handle(): int
    {
        $stats = CollectAirbnbInbox::dispatchSync(
            (bool) $this->option('dry-run'),
            $this->option('since') !== null ? (string) $this->option('since') : null,
        );

        $this->info(sprintf(
            'Airbnb collect: processed=%d created=%d commented=%d skipped=%d ignored=%d',
            $stats['processed'],
            $stats['created'],
            $stats['commented'],
            $stats['skipped'],
            $stats['ignored'],
        ));

        return self::SUCCESS;
    }
}
