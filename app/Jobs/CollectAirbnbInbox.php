<?php

namespace App\Jobs;

use App\Services\AirbnbDealSync;
use App\Services\AirbnbEmailParser;
use App\Services\AirbnbInbox;
use App\Services\CollectFailureAlert;
use Carbon\Carbon;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Throwable;

class CollectAirbnbInbox
{
    use Dispatchable;

    public function __construct(
        public readonly bool $dryRun = false,
        public readonly ?string $since = null,
    ) {}

    /**
     * Read Airbnb mailbox and create or update HK Sales deals.
     *
     * @return array{processed: int, created: int, commented: int, skipped: int, ignored: int}
     */
    public function handle(
        AirbnbInbox $inbox,
        AirbnbEmailParser $parser,
        AirbnbDealSync $dealSync,
        CollectFailureAlert $collectFailureAlert,
    ): array {
        $logger = Log::channel('airbnb');
        $username = trim((string) config('airbnb.imap_username'));
        $password = (string) config('airbnb.imap_password');
        if ($username === '' || $password === '') {
            $logger->warning('Airbnb collect skipped: IMAP credentials are not configured.');

            return [
                'processed' => 0,
                'created' => 0,
                'commented' => 0,
                'skipped' => 0,
                'ignored' => 0,
            ];
        }

        $timezone = (string) config('airbnb.timezone', 'Asia/Hong_Kong');
        $sinceDate = $this->since ?: (string) config('airbnb.since');
        $since = Carbon::parse($sinceDate, $timezone)->startOfDay()->utc();

        $stats = [
            'processed' => 0,
            'created' => 0,
            'commented' => 0,
            'skipped' => 0,
            'ignored' => 0,
        ];

        try {
            foreach ($inbox->fetchSince($since) as $email) {
                $parsed = $parser->parse(
                    $email['template'],
                    $email['subject'],
                    $email['text'],
                    $email['reply_to'],
                );
                if ($parsed === null) {
                    $stats['ignored']++;
                    $logger->info('AIRBNB_SKIP_TEMPLATE', [
                        'uid' => $email['uid'],
                        'template' => $email['template'],
                        'subject' => $email['subject'],
                    ]);

                    continue;
                }

                $result = $dealSync->sync($parsed, $email['message_id'], $this->dryRun);
                $stats['processed']++;
                if ($result['status'] === 'created' || $result['status'] === 'dry_create') {
                    $stats['created']++;
                } elseif ($result['status'] === 'commented' || $result['status'] === 'dry_comment') {
                    $stats['commented']++;
                } else {
                    $stats['skipped']++;
                }

                $logger->info('AIRBNB_EMAIL_HANDLED', [
                    'uid' => $email['uid'],
                    'message_id' => $email['message_id'],
                    'status' => $result['status'],
                    'deal_id' => $result['deal_id'],
                    'guest_name' => $parsed['guest_name'],
                    'kind' => $parsed['kind'],
                    'dry_run' => $this->dryRun,
                ]);
            }

            $logger->info('AIRBNB_COLLECT_OK', $stats + ['dry_run' => $this->dryRun]);

            return $stats;
        } catch (Throwable $e) {
            $logger->error('Airbnb collect failed', [
                'error' => $e->getMessage(),
            ]);
            $collectFailureAlert->notify(
                'airbnb_collect_failed',
                '🏠',
                'Airbnb collect упал',
                'HK',
                'проверь AIRBNB_IMAP_* и OAuth ГК',
                $e,
            );

            throw $e instanceof RuntimeException ? $e : new RuntimeException($e->getMessage(), 0, $e);
        }
    }
}
