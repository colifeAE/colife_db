<?php

use App\Support\OlBotCatalogDefaults;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    /**
     * Put activate_scenario / make_answer / redirect_to_operator into admin tool catalog and scopes.
     */
    public function up(): void
    {
        $schemas = [
            'activate_scenario' => [
                'name' => 'activate_scenario',
                'description' => 'Switch active scenario body (or main when scenario=main/null)',
                'parameters' => [
                    'type' => 'object',
                    'properties' => [
                        'scenario' => [
                            'type' => 'string',
                            'description' => 'Scenario key from scenario_keys, or main',
                        ],
                    ],
                ],
            ],
            'make_answer' => [
                'name' => 'make_answer',
                'description' => 'Send a compact client-facing message. Only client-visible text. No reasoning, no echo of what the client just said, no urgency/empathy commentary, no filler openers.',
                'parameters' => [
                    'type' => 'object',
                    'required' => ['text'],
                    'properties' => [
                        'text' => [
                            'type' => 'string',
                            'description' => 'Short client text. During qualification ask remaining missing fields, maximum two questions. After an offer, one closing question. Do not restate date/budget/type the client just gave; do not add comments like urgency judgments.',
                        ],
                    ],
                ],
            ],
            'redirect_to_operator' => [
                'name' => 'redirect_to_operator',
                'description' => 'Silent handoff to operator (terminal B)',
                'parameters' => [
                    'type' => 'object',
                    'properties' => [
                        'reason' => [
                            'type' => 'string',
                        ],
                    ],
                ],
            ],
        ];

        $bots = DB::table('ol_bot_bots')->orderBy('id')->get(['id', 'portal_id']);
        $now = now();

        foreach ($bots as $bot) {
            $botId = (int) $bot->id;
            $portalId = (int) $bot->portal_id;
            $rawKeys = (string) DB::table('ol_bot_settings')
                ->where('bot_id', $botId)
                ->where('key', 'tool_keys')
                ->value('value');
            $toolKeys = json_decode($rawKeys, true);
            if (! is_array($toolKeys) || $toolKeys === []) {
                $toolKeys = OlBotCatalogDefaults::TOOLS;
            }
            foreach (OlBotCatalogDefaults::RUNTIME_SCOPE_TOOLS as $tool) {
                if (! in_array($tool, $toolKeys, true)) {
                    $toolKeys[] = $tool;
                }
            }
            $settingsQuery = DB::table('ol_bot_settings')
                ->where('bot_id', $botId)
                ->where('key', 'tool_keys');
            $encodedKeys = json_encode(array_values($toolKeys), JSON_UNESCAPED_UNICODE);
            if ($settingsQuery->exists()) {
                $settingsQuery->update([
                    'value' => $encodedKeys,
                    'updated_at' => $now,
                ]);
            } else {
                DB::table('ol_bot_settings')->insert([
                    'portal_id' => $portalId,
                    'bot_id' => $botId,
                    'key' => 'tool_keys',
                    'value' => $encodedKeys,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            foreach ($schemas as $name => $schema) {
                $exists = DB::table('ol_bot_template_versions')
                    ->where('bot_id', $botId)
                    ->where('template_key', $name)
                    ->where('kind', 'tool')
                    ->where('is_active', 1)
                    ->exists();
                if ($exists) {
                    continue;
                }
                DB::table('ol_bot_template_versions')->insert([
                    'portal_id' => $portalId,
                    'bot_id' => $botId,
                    'template_key' => $name,
                    'kind' => 'tool',
                    'body' => json_encode($schema, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT)."\n",
                    'note' => 'runtime tool catalog',
                    'is_active' => 1,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            $scopes = DB::table('ol_bot_scope_tools')
                ->where('bot_id', $botId)
                ->distinct()
                ->pluck('scope_key');
            foreach ($scopes as $scopeKey) {
                $existing = DB::table('ol_bot_scope_tools')
                    ->where('bot_id', $botId)
                    ->where('scope_key', $scopeKey)
                    ->orderBy('sort_order')
                    ->pluck('tool_key')
                    ->all();
                $sort = count($existing);
                foreach (OlBotCatalogDefaults::RUNTIME_SCOPE_TOOLS as $tool) {
                    if (in_array($tool, $existing, true)) {
                        continue;
                    }
                    DB::table('ol_bot_scope_tools')->insert([
                        'portal_id' => $portalId,
                        'bot_id' => $botId,
                        'scope_key' => $scopeKey,
                        'tool_key' => $tool,
                        'sort_order' => $sort,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);
                    $sort++;
                }
            }
        }
    }

    /**
     * Reverse the migration.
     */
    public function down(): void
    {
        $tools = OlBotCatalogDefaults::RUNTIME_SCOPE_TOOLS;
        DB::table('ol_bot_scope_tools')->whereIn('tool_key', $tools)->delete();
        DB::table('ol_bot_template_versions')
            ->whereIn('template_key', $tools)
            ->where('kind', 'tool')
            ->where('note', 'runtime tool catalog')
            ->delete();
    }
};
