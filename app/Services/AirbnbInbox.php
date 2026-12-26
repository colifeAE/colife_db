<?php

namespace App\Services;

use Carbon\Carbon;
use RuntimeException;
use Webklex\PHPIMAP\Client;
use Webklex\PHPIMAP\ClientManager;
use Webklex\PHPIMAP\Connection\Protocols\ImapProtocol;
use Webklex\PHPIMAP\Message;

class AirbnbInbox
{
    public function __construct(
        private readonly AirbnbEmailParser $parser,
    ) {}

    /**
     * Fetch new Airbnb host emails after the stored IMAP UID cursor.
     *
     * @return array{
     *     uidvalidity: int,
     *     last_uid: int,
     *     emails: list<array{
     *         uid: int,
     *         message_id: string,
     *         subject: string,
     *         template: string,
     *         text: string,
     *         reply_to: string,
     *         from: string,
     *         date: Carbon
     *     }>
     * }
     */
    public function fetch(?Carbon $since, ?int $afterUid = null, ?int $uidValidity = null): array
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
            $status = $folder->select();
            $currentValidity = (int) ($status['uidvalidity'] ?? 0);
            if ($currentValidity <= 0) {
                throw new RuntimeException('Airbnb IMAP UIDVALIDITY is missing.');
            }

            $useUidCursor = $afterUid !== null
                && $afterUid > 0
                && $uidValidity !== null
                && $uidValidity === $currentValidity;

            $query = $folder->query();
            if ($useUidCursor) {
                $query->where('CUSTOM UID '.($afterUid + 1).':*');
            } else {
                if ($since === null) {
                    throw new RuntimeException('Airbnb IMAP date cursor is missing.');
                }
                $query->since($since->copy()->utc()->format('d.m.Y'));
            }

            $foundUids = $query->search()
                ->map(static fn ($uid): int => (int) $uid)
                ->filter(static fn (int $uid): bool => ! $useUidCursor || $uid > $afterUid)
                ->values();
            $lastUid = $afterUid ?? 0;
            if ($foundUids->isEmpty()) {
                return [
                    'uidvalidity' => $currentValidity,
                    'last_uid' => $lastUid,
                    'emails' => [],
                ];
            }

            $bodies = $this->fetchPeekBodies($client, $foundUids->all());
            $emails = [];
            foreach ($foundUids as $uid) {
                $message = Message::fromString($bodies[$uid], $client->getConfig());
                $row = $this->mapMessage($uid, $message);
                $lastUid = max($lastUid, $row['uid']);
                if (! $useUidCursor && $since !== null && $row['date']->lt($since)) {
                    continue;
                }
                if (! str_contains(mb_strtolower($row['from']), 'airbnb.com')) {
                    continue;
                }
                $emails[] = $row;
            }

            usort($emails, static fn (array $a, array $b): int => $a['date']->timestamp <=> $b['date']->timestamp);

            return [
                'uidvalidity' => $currentValidity,
                'last_uid' => $lastUid,
                'emails' => $emails,
            ];
        } finally {
            $client->disconnect();
        }
    }

    /**
     * Fetch full messages without setting the IMAP Seen flag.
     *
     * @param  list<int>  $uids
     * @return array<int, string>
     */
    private function fetchPeekBodies(Client $client, array $uids): array
    {
        $connection = $client->getConnection();
        if (! $connection instanceof ImapProtocol) {
            throw new RuntimeException('Airbnb IMAP connection is not using the IMAP protocol.');
        }

        $tag = null;
        $response = $connection->sendRequest('UID FETCH', [implode(',', $uids), '(BODY.PEEK[])'], $tag);
        $bodies = [];
        $tokens = [];
        while (! $connection->readLine($response, $tokens, (string) $tag)) {
            if (! is_array($tokens) || ($tokens[1] ?? '') !== 'FETCH' || ! isset($tokens[2]) || ! is_array($tokens[2])) {
                continue;
            }

            $uid = 0;
            $body = '';
            $fields = $tokens[2];
            for ($i = 0; $i < count($fields) - 1; $i += 2) {
                if ($fields[$i] === 'UID') {
                    $uid = (int) $fields[$i + 1];
                }
                if ($fields[$i] === 'BODY[]' || $fields[$i] === 'BODY.PEEK[]') {
                    $body = (string) $fields[$i + 1];
                }
            }
            if ($uid > 0 && $body !== '') {
                $bodies[$uid] = $body;
            }
        }

        foreach ($uids as $uid) {
            if (! isset($bodies[$uid])) {
                throw new RuntimeException('Airbnb IMAP PEEK fetch missed UID '.$uid.'.');
            }
        }

        return $bodies;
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
    private function mapMessage(int $uid, Message $message): array
    {
        $header = $message->getHeader();
        $date = Carbon::parse((string) $message->getDate(), 'UTC');
        $replyTo = trim((string) $header->get('reply_to'));
        $replyTo = trim($replyTo, '<>');

        return [
            'uid' => $uid,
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
