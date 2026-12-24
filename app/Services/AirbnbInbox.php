<?php

namespace App\Services;

use Carbon\Carbon;
use RuntimeException;
use Webklex\PHPIMAP\ClientManager;
use Webklex\PHPIMAP\Message;

class AirbnbInbox
{
    public function __construct(
        private readonly AirbnbEmailParser $parser,
    ) {}

    /**
     * Fetch Airbnb host emails from the configured mailbox since the given date.
     *
     * @return list<array{
     *     uid: int,
     *     message_id: string,
     *     subject: string,
     *     template: string,
     *     text: string,
     *     reply_to: string,
     *     from: string,
     *     date: Carbon
     * }>
     */
    public function fetchSince(Carbon $since): array
    {
        $username = trim((string) config('airbnb.imap_username'));
        $password = (string) config('airbnb.imap_password');
        if ($username === '' || $password === '') {
            throw new RuntimeException('Airbnb IMAP credentials are not configured.');
        }

        $client = (new ClientManager)->make([
            'host' => (string) config('airbnb.imap_host'),
            'port' => (int) config('airbnb.imap_port'),
            'encryption' => 'ssl',
            'validate_cert' => true,
            'username' => $username,
            'password' => $password,
            'protocol' => 'imap',
        ]);
        $client->connect();

        try {
            $folder = $client->getFolder('INBOX');
            $messages = $folder->query()
                ->since($since->copy()->subDay()->format('d.m.Y'))
                ->leaveUnread()
                ->get();

            $rows = [];
            foreach ($messages as $message) {
                $row = $this->mapMessage($message);
                if ($row['date']->lt($since)) {
                    continue;
                }
                if (! str_contains(mb_strtolower($row['from']), 'airbnb.com')) {
                    continue;
                }
                $rows[] = $row;
            }

            usort($rows, static fn (array $a, array $b): int => $a['date']->timestamp <=> $b['date']->timestamp);

            return $rows;
        } finally {
            $client->disconnect();
        }
    }

    /**
     * @return array{
     *     uid: int,
     *     message_id: string,
     *     subject: string,
     *     template: string,
     *     text: string,
     *     reply_to: string,
     *     from: string,
     *     date: Carbon
     * }
     */
    private function mapMessage(Message $message): array
    {
        $header = $message->getHeader();
        $date = Carbon::parse((string) $message->getDate(), 'UTC');
        $replyTo = trim((string) $header->get('reply_to'));
        $replyTo = trim($replyTo, '<>');

        return [
            'uid' => (int) $message->getUid(),
            'message_id' => trim((string) $message->getMessageId(), '<>'),
            'subject' => $this->parser->decodeSubject((string) $message->getSubject()),
            'template' => trim((string) $header->get('x_template')),
            'text' => (string) $message->getTextBody(),
            'reply_to' => $replyTo,
            'from' => (string) $message->getFrom(),
            'date' => $date,
        ];
    }
}
