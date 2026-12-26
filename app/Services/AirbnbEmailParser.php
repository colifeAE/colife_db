<?php

namespace App\Services;

use App\Exceptions\AirbnbInvalidEmailException;
use Carbon\Carbon;

class AirbnbEmailParser
{
    /**
     * @var list<string>
     */
    private const PROCESS_TEMPLATES = [
        'BOOKING_INITIAL_INQUIRY',
        'MESSAGING_NEW_MESSAGE_EMAIL_DIGEST',
        'BOOKING_RTB_TO_HOST',
    ];

    /**
     * Decode a MIME subject that may still contain encoded-words.
     */
    public function decodeSubject(string $subject): string
    {
        $decoded = iconv_mime_decode($subject, ICONV_MIME_DECODE_CONTINUE_ON_ERROR, 'UTF-8');

        return is_string($decoded) && $decoded !== '' ? $decoded : $subject;
    }

    /**
     * Parse an Airbnb host email into a deal payload, or null when the template is ignored.
     *
     * @return array{
     *     kind: string,
     *     thread_key: string,
     *     guest_name: string,
     *     listing_title: string,
     *     listing_id: string,
     *     listing_url: string,
     *     thread_url: string,
     *     check_in: ?string,
     *     check_out: ?string,
     *     guests: string,
     *     message_text: string,
     *     reply_to: string,
     *     earnings_total: string
     * }|null
     */
    public function parse(
        string $template,
        string $subject,
        string $textBody,
        string $replyTo = '',
    ): ?array {
        $template = trim($template);
        if (! in_array($template, self::PROCESS_TEMPLATES, true)) {
            return null;
        }

        $subject = $this->decodeSubject($subject);
        $text = $this->normalizeText($textBody);

        return match ($template) {
            'BOOKING_INITIAL_INQUIRY' => $this->parseInquiry($subject, $text, $replyTo),
            'MESSAGING_NEW_MESSAGE_EMAIL_DIGEST' => $this->parseGuestMessage($subject, $text, $replyTo),
            'BOOKING_RTB_TO_HOST' => $this->parseReservationRequest($subject, $text, $replyTo),
        };
    }

    /**
     * @return array<string, mixed>
     */
    private function parseInquiry(string $subject, string $text, string $replyTo): array
    {
        $guestName = $this->inquiryGuestName($subject, $text);
        $threadId = $this->threadId($text);
        if ($threadId === '') {
            throw new AirbnbInvalidEmailException('Airbnb inquiry email has no thread id.');
        }

        return $this->payload(
            kind: 'inquiry',
            threadKey: 'thread:'.$threadId,
            guestName: $guestName,
            text: $text,
            replyTo: $replyTo,
            messageText: $this->quotedInquiryMessage($text),
            threadUrl: 'https://www.airbnb.com/hosting/thread/'.$threadId,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function parseGuestMessage(string $subject, string $text, string $replyTo): array
    {
        $threadId = $this->threadId($text);
        if ($threadId === '') {
            throw new AirbnbInvalidEmailException('Airbnb guest message email has no thread id.');
        }

        $guestName = $this->guestMessageName($text);
        if ($guestName === '') {
            throw new AirbnbInvalidEmailException('Airbnb guest message email has no guest name.');
        }

        return $this->payload(
            kind: 'message',
            threadKey: 'thread:'.$threadId,
            guestName: $guestName,
            text: $text,
            replyTo: $replyTo,
            messageText: $this->guestMessageText($text),
            threadUrl: 'https://www.airbnb.com/hosting/thread/'.$threadId,
            listingTitle: $this->listingTitleFromSubject($subject),
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function parseReservationRequest(string $subject, string $text, string $replyTo): array
    {
        $code = $this->reservationCode($text);
        if ($code === '') {
            throw new AirbnbInvalidEmailException('Airbnb reservation request email has no reservation code.');
        }

        $guestName = $this->reservationGuestName($text);
        if ($guestName === '') {
            throw new AirbnbInvalidEmailException('Airbnb reservation request email has no guest name.');
        }

        return $this->payload(
            kind: 'reservation',
            threadKey: 'reservation:'.$code,
            guestName: $guestName,
            text: $text,
            replyTo: $replyTo,
            messageText: 'Reservation request '.$code,
            threadUrl: 'https://www.airbnb.com/hosting/reservations/details/'.$code,
            listingTitle: $this->listingTitleFromReservationSubject($subject),
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function payload(
        string $kind,
        string $threadKey,
        string $guestName,
        string $text,
        string $replyTo,
        string $messageText,
        string $threadUrl,
        string $listingTitle = '',
    ): array {
        if ($guestName === '') {
            throw new AirbnbInvalidEmailException('Airbnb email has no guest name.');
        }

        $listingId = $this->listingId($text);
        $dates = $this->stayDates($text);
        if ($listingTitle === '') {
            $listingTitle = $this->listingTitleFromBody($text);
        }

        return [
            'kind' => $kind,
            'thread_key' => $threadKey,
            'guest_name' => $guestName,
            'listing_title' => $listingTitle,
            'listing_id' => $listingId,
            'listing_url' => $listingId !== '' ? 'https://www.airbnb.com/rooms/'.$listingId : '',
            'thread_url' => $threadUrl,
            'check_in' => $dates['check_in'],
            'check_out' => $dates['check_out'],
            'guests' => $this->guests($text),
            'message_text' => $messageText,
            'reply_to' => $replyTo,
            'earnings_total' => $this->earningsTotal($text),
        ];
    }

    /**
     * Collapse wrapping spaces in the plain-text body.
     */
    private function normalizeText(string $text): string
    {
        $text = str_replace("\r\n", "\n", $text);
        $text = preg_replace("/[ \t]+\n/", "\n", $text) ?? $text;

        return trim($text);
    }

    private function inquiryGuestName(string $subject, string $text): string
    {
        if (preg_match('/^(.+?) sent an inquiry for /u', $subject, $m) === 1) {
            return trim($m[1]);
        }

        if (preg_match('/RESPOND TO (.+?)[’\']S INQUIRY/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function reservationGuestName(string $text): string
    {
        if (preg_match('/RESPOND TO (.+?)[’\']S REQUEST/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function guestMessageName(string $text): string
    {
        if (preg_match('/\n\s*([^\n]+)\n\s*Booker\n/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function quotedInquiryMessage(string $text): string
    {
        if (preg_match('/[“"](.+?)[”"]/su', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function guestMessageText(string $text): string
    {
        if (preg_match('/\n\s*Booker\n+(.*?)(?:\n\s*(?:Review inquiry|Reply)\n)/su', $text, $m) !== 1) {
            throw new AirbnbInvalidEmailException('Airbnb guest message email has no message text.');
        }

        $lines = preg_split('/\n/', trim($m[1])) ?: [];
        $lines = array_map(static fn (string $line): string => trim($line), $lines);

        return trim(implode("\n", $lines));
    }

    private function threadId(string $text): string
    {
        if (preg_match('#airbnb\.com/hosting/thread/(\d+)#', $text, $m) === 1) {
            return $m[1];
        }

        return '';
    }

    private function reservationCode(string $text): string
    {
        if (preg_match('#airbnb\.com/hosting/reservations/details/([A-Z0-9]+)#', $text, $m) === 1) {
            return $m[1];
        }

        return '';
    }

    private function listingId(string $text): string
    {
        if (preg_match('#airbnb\.com/rooms/(\d+)#', $text, $m) === 1) {
            return $m[1];
        }

        return '';
    }

    private function listingTitleFromBody(string $text): string
    {
        if (preg_match('/\n([^\n]+)\n+(?:Room hosted by Colife|Rental unit[^\n]*|Room)\s*(?:\n|$)/u', $text, $m) !== 1) {
            return '';
        }

        $title = trim((string) preg_replace('/\s+https?:\/\/\S+/', '', $m[1]));

        return $title;
    }

    private function listingTitleFromSubject(string $subject): string
    {
        if (preg_match('/^RE: (?:Inquiry|Reservation) for (.+),\s+/u', $subject, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function listingTitleFromReservationSubject(string $subject): string
    {
        if (preg_match('/Reservation Request at (.+) for /u', $subject, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    /**
     * @return array{check_in: ?string, check_out: ?string}
     */
    private function stayDates(string $text): array
    {
        if (preg_match('/Check-in\s+Checkout\s+(.{0,400}?)(?:After |[0-9]{1,2}:[0-9]{2}|GUESTS)/su', $text, $m) !== 1) {
            return ['check_in' => null, 'check_out' => null];
        }

        if (preg_match_all('/(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+)?(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4}/u', $m[1], $dates) < 2) {
            return ['check_in' => null, 'check_out' => null];
        }

        return [
            'check_in' => $this->parseStayDate($dates[0][0]),
            'check_out' => $this->parseStayDate($dates[0][1]),
        ];
    }

    private function parseStayDate(string $value): ?string
    {
        $value = trim(preg_replace('/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+/i', '', $value) ?? $value);
        if ($value === '' || preg_match('/^(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)$/i', $value) === 1) {
            return null;
        }

        try {
            return Carbon::parse($value)->toDateString();
        } catch (\Throwable) {
            return null;
        }
    }

    private function guests(string $text): string
    {
        if (preg_match('/\nGUESTS\n+([^\n]+)/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }

    private function earningsTotal(string $text): string
    {
        if (preg_match('/TOTAL \(HKD\)\s+(\$[0-9,]+\.\d{2}\s*HKD)/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        if (preg_match('/potential payout for this\s+reservation is (\$[0-9,]+\s*HKD)/u', $text, $m) === 1) {
            return trim($m[1]);
        }

        return '';
    }
}
