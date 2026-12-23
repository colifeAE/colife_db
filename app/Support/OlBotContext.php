<?php

namespace App\Support;

use App\Models\OlBotBot;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;

class OlBotContext
{
    public const SESSION_KEY = 'ol_bot.current_slug';

    /**
     * Resolve current bot from query/session. Unknown slug is 404; empty session uses the first bot.
     */
    public static function current(Request $request): OlBotBot
    {
        $requested = trim((string) $request->input('bot', ''));
        if ($requested === '') {
            $requested = trim((string) $request->session()->get(self::SESSION_KEY, ''));
        }

        if ($requested !== '') {
            $bot = OlBotBot::findBySlug($requested);
            if ($bot) {
                $request->session()->put(self::SESSION_KEY, $bot->slug);

                return $bot;
            }
            abort(404, 'Bot not found');
        }

        $bot = OlBotBot::query()->orderBy('id')->first();
        if (! $bot) {
            throw new \RuntimeException('No OL bots registered');
        }
        $request->session()->put(self::SESSION_KEY, $bot->slug);

        return $bot;
    }

    /**
     * Persist selected bot slug in session.
     */
    public static function select(Request $request, OlBotBot $bot): void
    {
        $request->session()->put(self::SESSION_KEY, $bot->slug);
    }

    /**
     * All bots for switcher UI.
     *
     * @return Collection<int, array<string, mixed>>
     */
    public static function switcherList(): Collection
    {
        return OlBotBot::query()
            ->with('portal')
            ->orderBy('id')
            ->get()
            ->map(fn (OlBotBot $bot) => $bot->toSwitcherArray())
            ->values();
    }
}
