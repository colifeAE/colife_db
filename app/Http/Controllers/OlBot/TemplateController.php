<?php

namespace App\Http\Controllers\OlBot;

use App\Http\Controllers\Controller;
use App\Models\OlBotBot;
use App\Models\OlBotScopeTool;
use App\Models\OlBotSetting;
use App\Models\OlBotTemplateVersion;
use App\Services\OlBotAlaioQuota;
use App\Support\OlBotCatalogDefaults;
use App\Support\OlBotContext;
use App\Support\OlBotTemplateDiff;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Inertia\Inertia;
use Inertia\Response;

class TemplateController extends Controller
{
    /**
     * @var list<string>
     */
    private const RESERVED_KEYS = [
        'main',
        'memory',
        'shared_preamble',
    ];

    /**
     * Redirect templates root to Main page.
     */
    public function index(Request $request): RedirectResponse
    {
        $bot = OlBotContext::current($request);

        return redirect()->route('ol-bot.templates.main', ['bot' => $bot->slug]);
    }

    /**
     * Main instruction + functions bindings.
     */
    public function main(Request $request, OlBotAlaioQuota $alaioQuota): Response
    {
        $bot = OlBotContext::current($request);
        [$active, $history, $bindings] = $this->catalog($bot);
        $models = $alaioQuota->listModels((int) $bot->id, true);
        $tools = $this->toolsFor($bot);

        return Inertia::render('OlBot/Templates/Main', [
            'scope' => $this->scopePayload('main', $active->get('main'), $bindings),
            'toolCatalog' => $tools,
            'history' => $history,
            'aiModels' => $models['models'],
            'aiModel' => $models['active'],
            'aiModelsOk' => (bool) ($models['ok'] ?? false),
            'aiModelsError' => $models['error'] ?? null,
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Company memory (knowledge base) editor.
     */
    public function memory(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active, $history, $bindings] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/Memory', [
            'scope' => $this->scopePayload('memory', $active->get('memory'), $bindings),
            'history' => $history,
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Staff-facing runtime gates description (skill:runtime_gates) — single admin source for the catalog text.
     */
    public function gates(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active, $history, $bindings] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/Gates', [
            'scope' => $this->scopePayload(
                'skill:runtime_gates',
                $active->get('skill:runtime_gates'),
                $bindings,
                'runtime_gates',
            ),
            'history' => $history,
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Switch runtime AI model (Alaio catalog).
     */
    public function updateModel(Request $request, OlBotAlaioQuota $alaioQuota): RedirectResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'model' => ['required', 'string', 'max:128'],
        ]);

        $result = $alaioQuota->setActiveModel((int) $bot->id, $data['model']);
        if (! ($result['ok'] ?? false)) {
            return redirect()
                ->route('ol-bot.templates.main', ['bot' => $bot->slug])
                ->with('status', 'Model not updated: '.($result['error'] ?? 'error'));
        }

        return redirect()
            ->route('ol-bot.templates.main', ['bot' => $bot->slug])
            ->with('status', 'Model: '.$result['model']);
    }

    /**
     * Scenarios list.
     */
    public function scenarios(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active, , $bindings] = $this->catalog($bot);

        $scenarioNames = $this->scenariosFor($bot);

        return Inertia::render('OlBot/Templates/ScenariosIndex', [
            'scenarios' => collect($scenarioNames)->map(
                fn (string $name) => $this->scopePayload(
                    'scenario:'.$name,
                    $active->get('scenario:'.$name),
                    $bindings,
                    $name,
                )
            )->values(),
            'catalogKind' => 'scenario',
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Marketing scenarios list.
     */
    public function marketingScenarios(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active, , $bindings] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/ScenariosIndex', [
            'scenarios' => collect($this->marketingFor($bot))->map(
                fn (string $name) => $this->scopePayload(
                    'marketing:'.$name,
                    $active->get('marketing:'.$name),
                    $bindings,
                    $name,
                )
            )->values(),
            'catalogKind' => 'marketing',
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Single scenario editor.
     */
    public function scenario(Request $request, string $name): Response|RedirectResponse
    {
        $bot = OlBotContext::current($request);
        if (! $this->isValidKey($name) || ! in_array($name, $this->scenariosFor($bot), true)) {
            return redirect()->route('ol-bot.templates.scenarios', ['bot' => $bot->slug]);
        }

        [$active, $history, $bindings] = $this->catalog($bot);
        $scopeKey = 'scenario:'.$name;
        $tools = $this->toolsFor($bot);

        return Inertia::render('OlBot/Templates/Scenario', [
            'scope' => $this->scopePayload($scopeKey, $active->get($scopeKey), $bindings, $name),
            'toolCatalog' => $tools,
            'history' => $history,
            'catalogKind' => 'scenario',
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Single marketing scenario editor.
     */
    public function marketingScenario(Request $request, string $name): Response|RedirectResponse
    {
        $bot = OlBotContext::current($request);
        if (! $this->isValidKey($name) || ! in_array($name, $this->marketingFor($bot), true)) {
            return redirect()->route('ol-bot.templates.marketing', ['bot' => $bot->slug]);
        }

        [$active, $history, $bindings] = $this->catalog($bot);
        $scopeKey = 'marketing:'.$name;

        return Inertia::render('OlBot/Templates/Scenario', [
            'scope' => $this->scopePayload($scopeKey, $active->get($scopeKey), $bindings, $name),
            'toolCatalog' => [],
            'history' => $history,
            'catalogKind' => 'marketing',
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Skills list.
     */
    public function skills(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active, , $bindings] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/SkillsIndex', [
            'skills' => collect($this->skillsFor($bot))->map(
                fn (string $name) => $this->scopePayload(
                    'skill:'.$name,
                    $active->get('skill:'.$name),
                    $bindings,
                    $name,
                )
            )->values(),
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Single skill editor.
     */
    public function skill(Request $request, string $name): Response|RedirectResponse
    {
        $bot = OlBotContext::current($request);
        if (! $this->isValidKey($name) || ! in_array($name, $this->skillsFor($bot), true)) {
            return redirect()->route('ol-bot.templates.skills', ['bot' => $bot->slug]);
        }

        [$active, $history, $bindings] = $this->catalog($bot);
        $scopeKey = 'skill:'.$name;
        $tools = $this->toolsFor($bot);

        return Inertia::render('OlBot/Templates/Skill', [
            'scope' => $this->scopePayload($scopeKey, $active->get($scopeKey), $bindings, $name),
            'toolCatalog' => $tools,
            'history' => $history,
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Tools catalog list.
     */
    public function tools(Request $request): Response
    {
        $bot = OlBotContext::current($request);
        [$active] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/ToolsIndex', [
            'tools' => collect($this->toolsFor($bot))->map(fn (string $name) => [
                'key' => $name,
                'template_key' => $name,
                'version' => $active->get($name),
            ])->values(),
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Single tool schema editor.
     */
    public function tool(Request $request, string $name): Response|RedirectResponse
    {
        $bot = OlBotContext::current($request);
        if (! $this->isValidKey($name) || ! in_array($name, $this->toolsFor($bot), true)) {
            return redirect()->route('ol-bot.templates.tools', ['bot' => $bot->slug]);
        }

        [$active, $history] = $this->catalog($bot);

        return Inertia::render('OlBot/Templates/Tool', [
            'tool' => [
                'key' => $name,
                'template_key' => $name,
                'version' => $active->get($name),
            ],
            'history' => $history,
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Create a new scenario / marketing scenario / skill / tool in the bot catalog.
     */
    public function create(Request $request): RedirectResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'type' => ['required', 'string', 'in:scenario,marketing,skill,tool'],
            'name' => ['required', 'string', 'max:64', 'regex:/^[a-z][a-z0-9_]*$/'],
            'body' => ['nullable', 'string'],
        ]);

        $name = $data['name'];
        $type = $data['type'];

        if (in_array($name, self::RESERVED_KEYS, true)) {
            return redirect()
                ->to($this->indexUrlForType($bot, $type))
                ->with('status', 'Reserved key: '.$name);
        }

        $existing = match ($type) {
            'scenario' => $this->scenariosFor($bot),
            'marketing' => $this->marketingFor($bot),
            'skill' => $this->skillsFor($bot),
            default => $this->toolsFor($bot),
        };
        if (in_array($name, $existing, true)) {
            return redirect()
                ->to($this->editUrlForType($bot, $type, $name))
                ->with('status', 'Already exists: '.$name);
        }

        $templateKey = match ($type) {
            'scenario' => 'scenario:'.$name,
            'marketing' => 'marketing:'.$name,
            'skill' => 'skill:'.$name,
            default => $name,
        };
        $kind = $type === 'tool' ? 'tool' : 'instruction';
        $body = is_string($data['body'] ?? null) && trim((string) $data['body']) !== ''
            ? (string) $data['body']
            : $this->defaultBody($type, $name);

        DB::transaction(function () use ($bot, $request, $type, $name, $templateKey, $kind, $body, $existing): void {
            OlBotTemplateVersion::query()->create([
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => $bot->id,
                'template_key' => $templateKey,
                'kind' => $kind,
                'body' => $body,
                'note' => 'created',
                'is_active' => true,
                'created_by' => $request->user()?->id,
            ]);

            $keys = array_values(array_unique([...$existing, $name]));
            sort($keys);
            OlBotSetting::setValue(
                (int) $bot->id,
                $this->settingKeyForType($type),
                json_encode($keys, JSON_UNESCAPED_UNICODE),
            );

            if ($type === 'scenario' || $type === 'skill') {
                $this->seedRuntimeScopeTools($bot, $templateKey);
            }
        });

        $status = $type === 'tool'
            ? 'Created tool schema: '.$name.' (runtime loads it after a tools.js handler exists)'
            : 'Created: '.$name;

        return redirect()
            ->to($this->editUrlForType($bot, $type, $name))
            ->with('status', $status);
    }

    /**
     * Create a new template version and activate it.
     */
    public function store(Request $request): RedirectResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'template_key' => ['required', 'string', 'max:128'],
            'kind' => ['required', 'string', 'in:instruction,tool'],
            'body' => ['required', 'string'],
            'note' => ['nullable', 'string', 'max:255'],
            'scope' => ['nullable', 'string', 'max:128'],
        ]);

        if (! $this->isAllowedTemplateKey($bot, $data['template_key'], $data['kind'])) {
            return redirect()
                ->to($this->editUrlForScope($bot, $data['scope'] ?? 'main'))
                ->with('status', 'Unknown template key: '.$data['template_key']);
        }
        $bodyError = $this->templateBodyError($data['template_key'], $data['kind'], $data['body']);
        if ($bodyError !== null) {
            return redirect()
                ->to($this->editUrlForScope($bot, $data['scope'] ?? $data['template_key']))
                ->with('status', $bodyError);
        }

        DB::transaction(function () use ($data, $request, $bot): void {
            OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->where('template_key', $data['template_key'])
                ->where('kind', $data['kind'])
                ->where('is_active', true)
                ->lockForUpdate()
                ->get();

            OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->where('template_key', $data['template_key'])
                ->where('kind', $data['kind'])
                ->where('is_active', true)
                ->update(['is_active' => false]);

            OlBotTemplateVersion::query()->create([
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => $bot->id,
                'template_key' => $data['template_key'],
                'kind' => $data['kind'],
                'body' => $data['body'],
                'note' => $data['note'] ?? null,
                'is_active' => true,
                'created_by' => $request->user()?->id,
            ]);
        });

        return redirect()
            ->to($this->editUrlForScope($bot, $data['scope'] ?? $data['template_key']))
            ->with('status', 'Template saved');
    }

    /**
     * Replace tool bindings for a scope (main / scenario:* / skill:*).
     */
    public function syncTools(Request $request): RedirectResponse
    {
        $bot = OlBotContext::current($request);
        $data = $request->validate([
            'scope_key' => ['required', 'string', 'max:128'],
            'tool_keys' => ['array'],
            'tool_keys.*' => ['string', 'max:128'],
        ]);

        if (! $this->isValidScope($bot, $data['scope_key'])) {
            return redirect()
                ->route('ol-bot.templates.main', ['bot' => $bot->slug])
                ->with('status', 'Invalid scope');
        }

        $allowed = collect($this->toolsFor($bot));
        $tools = collect($data['tool_keys'] ?? [])
            ->filter(fn ($key) => $allowed->contains($key))
            ->unique()
            ->values();

        DB::transaction(function () use ($data, $tools, $bot): void {
            OlBotScopeTool::query()
                ->where('bot_id', $bot->id)
                ->where('scope_key', $data['scope_key'])
                ->delete();
            $now = now();
            $rows = $tools->values()->map(fn (string $tool, int $i) => [
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => $bot->id,
                'scope_key' => $data['scope_key'],
                'tool_key' => $tool,
                'sort_order' => $i,
                'created_at' => $now,
                'updated_at' => $now,
            ])->all();
            if ($rows !== []) {
                OlBotScopeTool::query()->insert($rows);
            }
        });

        return redirect()
            ->to($this->editUrlForScope($bot, $data['scope_key']))
            ->with('status', 'Functions updated');
    }

    /**
     * Activate an older version (rollback).
     */
    public function activate(Request $request, OlBotTemplateVersion $version): RedirectResponse
    {
        $bot = OlBotContext::current($request);
        abort_unless((int) $version->bot_id === (int) $bot->id, 404);

        DB::transaction(function () use ($version, $request, $bot): void {
            OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->where('template_key', $version->template_key)
                ->where('kind', $version->kind)
                ->where('is_active', true)
                ->lockForUpdate()
                ->get();

            OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->where('template_key', $version->template_key)
                ->where('kind', $version->kind)
                ->where('is_active', true)
                ->update(['is_active' => false]);

            OlBotTemplateVersion::query()->create([
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => $bot->id,
                'template_key' => $version->template_key,
                'kind' => $version->kind,
                'body' => $version->body,
                'note' => 'rollback to #'.$version->id.($request->input('note') ? ': '.$request->input('note') : ''),
                'is_active' => true,
                'created_by' => $request->user()?->id,
            ]);
        });

        $scope = (string) ($request->input('scope') ?: $this->scopeFromTemplateKey($bot, $version->template_key));

        return redirect()
            ->to($this->editUrlForScope($bot, $scope))
            ->with('status', 'Version activated');
    }

    /**
     * Show one version body and a line diff against another version of the same key.
     */
    public function show(Request $request, OlBotTemplateVersion $version): Response
    {
        $bot = OlBotContext::current($request);
        abort_unless((int) $version->bot_id === (int) $bot->id, 404);

        $siblings = OlBotTemplateVersion::query()
            ->where('bot_id', $bot->id)
            ->where('template_key', $version->template_key)
            ->where('kind', $version->kind)
            ->orderByDesc('id')
            ->limit(40)
            ->get(['id', 'note', 'is_active', 'created_at']);

        $compare = $this->compareVersion($request, $bot, $version);
        $diff = $compare
            ? OlBotTemplateDiff::lines((string) $compare->body, (string) $version->body)
            : [];

        return Inertia::render('OlBot/TemplateShow', [
            'version' => $version,
            'compare' => $compare?->only(['id', 'note', 'is_active', 'created_at']),
            'siblings' => $siblings,
            'diff' => $diff,
            'diffStats' => OlBotTemplateDiff::stats($diff),
            'backUrl' => $this->editUrlForScope($bot, $this->scopeFromTemplateKey($bot, $version->template_key)),
            ...$this->botProps($bot),
        ]);
    }

    /**
     * Resolve the version to compare against.
     */
    private function compareVersion(
        Request $request,
        OlBotBot $bot,
        OlBotTemplateVersion $version,
    ): ?OlBotTemplateVersion {
        $compareId = (int) $request->query('compare', 0);
        if ($compareId > 0) {
            $compare = OlBotTemplateVersion::query()
                ->where('bot_id', $bot->id)
                ->whereKey($compareId)
                ->first();
            abort_unless(
                $compare
                && $compare->template_key === $version->template_key
                && $compare->kind === $version->kind
                && (int) $compare->id !== (int) $version->id,
                404,
            );

            return $compare;
        }

        return OlBotTemplateVersion::query()
            ->where('bot_id', $bot->id)
            ->where('template_key', $version->template_key)
            ->where('kind', $version->kind)
            ->where('id', '<', $version->id)
            ->orderByDesc('id')
            ->first();
    }

    /**
     * @return array{0: \Illuminate\Support\Collection<string, OlBotTemplateVersion>, 1: \Illuminate\Support\Collection<int, OlBotTemplateVersion>, 2: array<string, \Illuminate\Support\Collection<int, string>>}
     */
    private function catalog(OlBotBot $bot): array
    {
        $active = OlBotTemplateVersion::query()
            ->where('bot_id', $bot->id)
            ->where('is_active', true)
            ->orderBy('template_key')
            ->get()
            ->keyBy('template_key');

        $history = collect();
        $historyKeys = OlBotTemplateVersion::query()
            ->where('bot_id', $bot->id)
            ->distinct()
            ->pluck('template_key');
        foreach ($historyKeys as $historyKey) {
            $history = $history->merge(
                OlBotTemplateVersion::query()
                    ->where('bot_id', $bot->id)
                    ->where('template_key', $historyKey)
                    ->orderByDesc('id')
                    ->limit(40)
                    ->get(['id', 'bot_id', 'template_key', 'kind', 'note', 'is_active', 'created_by', 'created_at']),
            );
        }
        $history = $history->sortByDesc('id')->values();

        $bindings = OlBotScopeTool::query()
            ->where('bot_id', $bot->id)
            ->orderBy('scope_key')
            ->orderBy('sort_order')
            ->get()
            ->groupBy('scope_key')
            ->map(fn ($rows) => $rows->pluck('tool_key')->values())
            ->all();

        return [$active, $history, $bindings];
    }

    /**
     * @param  array<string, \Illuminate\Support\Collection<int, string>>  $bindings
     * @return array<string, mixed>
     */
    private function scopePayload(
        string $scopeKey,
        ?OlBotTemplateVersion $version,
        array $bindings,
        ?string $label = null,
    ): array {
        $tools = array_values(($bindings[$scopeKey] ?? null)?->all() ?? []);
        $name = $label ?? ($scopeKey === 'main' ? 'main' : $scopeKey);
        $isInstruction = $scopeKey === 'main'
            || $scopeKey === 'memory'
            || $scopeKey === 'shared_preamble'
            || str_starts_with($scopeKey, 'scenario:')
            || str_starts_with($scopeKey, 'marketing:')
            || str_starts_with($scopeKey, 'skill:');

        return [
            'scope_key' => $scopeKey,
            'name' => $name,
            'label' => $name,
            'template_key' => $scopeKey === 'main' ? 'main' : $scopeKey,
            'kind' => $isInstruction ? 'instruction' : 'tool',
            'version' => $version,
            'tool_keys' => $tools,
            'functions_count' => count($tools),
        ];
    }

    /**
     * @return array{currentBot: array<string, mixed>, bots: \Illuminate\Support\Collection<int, array<string, mixed>>}
     */
    private function botProps(OlBotBot $bot): array
    {
        return [
            'currentBot' => $bot->toSwitcherArray(),
            'bots' => OlBotContext::switcherList(),
        ];
    }

    /**
     * @return list<string>
     */
    private function scenariosFor(OlBotBot $bot): array
    {
        return $this->catalogKeys(
            $bot,
            'scenario_keys',
            OlBotCatalogDefaults::SCENARIOS,
            static fn (string $key): ?string => str_starts_with($key, 'scenario:')
                ? substr($key, 9)
                : null,
        );
    }

    /**
     * @return list<string>
     */
    private function marketingFor(OlBotBot $bot): array
    {
        return $this->catalogKeys(
            $bot,
            'marketing_keys',
            OlBotCatalogDefaults::MARKETING,
            static fn (string $key): ?string => str_starts_with($key, 'marketing:')
                ? substr($key, 10)
                : null,
        );
    }

    /**
     * @return list<string>
     */
    private function skillsFor(OlBotBot $bot): array
    {
        return $this->catalogKeys(
            $bot,
            'skill_keys',
            OlBotCatalogDefaults::SKILLS,
            static fn (string $key): ?string => str_starts_with($key, 'skill:')
                ? substr($key, 6)
                : null,
        );
    }

    /**
     * @return list<string>
     */
    private function toolsFor(OlBotBot $bot): array
    {
        return $this->catalogKeys(
            $bot,
            'tool_keys',
            OlBotCatalogDefaults::TOOLS,
            null,
            'tool',
        );
    }

    /**
     * Keys from setting + active templates (and defaults when setting empty).
     *
     * @param  list<string>  $defaults
     * @param  (callable(string): (?string))|null  $fromTemplateKey
     * @return list<string>
     */
    private function catalogKeys(
        OlBotBot $bot,
        string $settingKey,
        array $defaults,
        ?callable $fromTemplateKey = null,
        ?string $kind = null,
    ): array {
        $fromSetting = $this->decodeKeysSetting($bot, $settingKey);
        $base = $fromSetting ?? $defaults;

        $query = OlBotTemplateVersion::query()
            ->where('bot_id', $bot->id)
            ->where('is_active', true);
        if ($kind !== null) {
            $query->where('kind', $kind);
        }
        $fromDb = [];
        foreach ($query->pluck('template_key') as $templateKey) {
            $key = (string) $templateKey;
            if ($fromTemplateKey) {
                $parsed = $fromTemplateKey($key);
                if (is_string($parsed) && $parsed !== '') {
                    $fromDb[] = $parsed;
                }

                continue;
            }
            if ($kind === 'tool' && $this->isValidKey($key) && ! in_array($key, self::RESERVED_KEYS, true)) {
                $fromDb[] = $key;
            }
        }

        $merged = [];
        foreach ([...$base, ...$fromDb] as $name) {
            if (! is_string($name)) {
                continue;
            }
            $name = trim($name);
            if ($name === '' || ! $this->isValidKey($name) || in_array($name, self::RESERVED_KEYS, true)) {
                continue;
            }
            $merged[$name] = true;
        }

        $keys = array_keys($merged);
        sort($keys);

        return $keys;
    }

    /**
     * @return list<string>|null
     */
    private function decodeKeysSetting(OlBotBot $bot, string $settingKey): ?array
    {
        $raw = OlBotSetting::getValue((int) $bot->id, $settingKey);
        if (! is_string($raw) || $raw === '') {
            return null;
        }
        $decoded = json_decode($raw, true);
        if (! is_array($decoded) || $decoded === []) {
            return null;
        }

        $keys = [];
        foreach ($decoded as $name) {
            if (! is_string($name)) {
                continue;
            }
            $name = trim($name);
            if ($name !== '' && $this->isValidKey($name)) {
                $keys[] = $name;
            }
        }

        return $keys === [] ? null : array_values(array_unique($keys));
    }

    /**
     * @param  string  $name
     */
    private function isValidKey(string $name): bool
    {
        return (bool) preg_match('/^[a-z][a-z0-9_]*$/', $name);
    }

    /**
     * @param  string  $type
     */
    private function settingKeyForType(string $type): string
    {
        return match ($type) {
            'scenario' => 'scenario_keys',
            'marketing' => 'marketing_keys',
            'skill' => 'skill_keys',
            default => 'tool_keys',
        };
    }

    /**
     * @param  string  $type
     * @param  string  $name
     */
    private function defaultBody(string $type, string $name): string
    {
        if ($type === 'tool') {
            return json_encode([
                'name' => $name,
                'description' => $name,
                'parameters' => [
                    'type' => 'object',
                    'properties' => (object) [],
                ],
            ], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)."\n";
        }

        if ($type === 'marketing') {
            return implode("\n", [
                'Keywords: ',
                'Active from: ',
                'Active to: ',
                'Move-in: today',
                '',
                '# '.$name,
                '',
                'Предложи клиенту условия этой кампании и спроси оставшиеся поля квалификации в обычном порядке.',
                '',
            ]);
        }

        return '# '.$name."\n\n";
    }

    /**
     * @param  string  $templateKey
     * @param  string  $kind
     */
    private function isAllowedTemplateKey(OlBotBot $bot, string $templateKey, string $kind): bool
    {
        if (in_array($templateKey, ['main', 'memory', 'shared_preamble'], true)) {
            return $kind === 'instruction';
        }

        return $this->isValidScope($bot, $templateKey)
            && (($kind === 'tool') === in_array($templateKey, $this->toolsFor($bot), true));
    }

    /**
     * @param  string  $templateKey
     * @param  string  $kind
     * @param  string  $body
     */
    private function templateBodyError(string $templateKey, string $kind, string $body): ?string
    {
        if (trim($body) === '') {
            return 'Template body is empty';
        }
        if ($kind === 'tool') {
            $decoded = json_decode($body, true);
            if (! is_array($decoded) || ! is_string($decoded['name'] ?? null) || $decoded['name'] === '') {
                return 'Tool schema must be JSON with a name';
            }
            if ($decoded['name'] !== $templateKey) {
                return 'Tool schema name must match template key';
            }
        }
        if ($templateKey === 'skill:client_notices' && ! preg_match('/^##\s+[a-z0-9_]+/mi', $body)) {
            return 'client_notices must contain ## sections';
        }
        if (str_starts_with($templateKey, 'marketing:')) {
            if (! preg_match('/^Keywords:\s*\S+/mi', $body)) {
                return 'Marketing scenario must start with Keywords:';
            }
            if (! preg_match('/^Active from:\s*\d{4}-\d{2}-\d{2}\s*$/mi', $body)) {
                return 'Marketing scenario must contain Active from: YYYY-MM-DD';
            }
            if (! preg_match('/^Active to:\s*\d{4}-\d{2}-\d{2}\s*$/mi', $body)) {
                return 'Marketing scenario must contain Active to: YYYY-MM-DD';
            }
        }

        return null;
    }

    /**
     * @param  string  $scope
     */
    private function isValidScope(OlBotBot $bot, string $scope): bool
    {
        if ($scope === 'main' || $scope === 'memory') {
            return true;
        }
        if (str_starts_with($scope, 'scenario:')) {
            $name = substr($scope, 9);

            return $this->isValidKey($name) && in_array($name, $this->scenariosFor($bot), true);
        }
        if (str_starts_with($scope, 'marketing:')) {
            $name = substr($scope, 10);

            return $this->isValidKey($name) && in_array($name, $this->marketingFor($bot), true);
        }
        if (str_starts_with($scope, 'skill:')) {
            $name = substr($scope, 6);

            return $this->isValidKey($name) && in_array($name, $this->skillsFor($bot), true);
        }

        return in_array($scope, $this->toolsFor($bot), true);
    }

    /**
     * @param  string  $templateKey
     */
    private function scopeFromTemplateKey(OlBotBot $bot, string $templateKey): string
    {
        if (
            $templateKey === 'main'
            || $templateKey === 'memory'
            || str_starts_with($templateKey, 'scenario:')
            || str_starts_with($templateKey, 'marketing:')
            || str_starts_with($templateKey, 'skill:')
        ) {
            return $templateKey;
        }
        if (in_array($templateKey, $this->toolsFor($bot), true)) {
            return $templateKey;
        }

        return 'main';
    }

    /**
     * @param  string  $scope
     */
    private function editUrlForScope(OlBotBot $bot, string $scope): string
    {
        $params = ['bot' => $bot->slug];
        if ($scope === 'main') {
            return route('ol-bot.templates.main', $params);
        }
        if ($scope === 'memory') {
            return route('ol-bot.templates.memory', $params);
        }
        if (str_starts_with($scope, 'scenario:')) {
            return route('ol-bot.templates.scenario', ['name' => substr($scope, 9)] + $params);
        }
        if (str_starts_with($scope, 'marketing:')) {
            return route('ol-bot.templates.marketing-item', ['name' => substr($scope, 10)] + $params);
        }
        if ($scope === 'skill:runtime_gates') {
            return route('ol-bot.templates.gates', $params);
        }
        if (str_starts_with($scope, 'skill:')) {
            return route('ol-bot.templates.skill', ['name' => substr($scope, 6)] + $params);
        }
        if (in_array($scope, $this->toolsFor($bot), true)) {
            return route('ol-bot.templates.tool', ['name' => $scope] + $params);
        }

        return route('ol-bot.templates.main', $params);
    }

    /**
     * @param  string  $type
     * @param  string  $name
     */
    private function editUrlForType(OlBotBot $bot, string $type, string $name): string
    {
        if ($type === 'skill' && $name === 'runtime_gates') {
            return route('ol-bot.templates.gates', ['bot' => $bot->slug]);
        }

        return match ($type) {
            'scenario' => route('ol-bot.templates.scenario', ['bot' => $bot->slug, 'name' => $name]),
            'marketing' => route('ol-bot.templates.marketing-item', ['bot' => $bot->slug, 'name' => $name]),
            'skill' => route('ol-bot.templates.skill', ['bot' => $bot->slug, 'name' => $name]),
            default => route('ol-bot.templates.tool', ['bot' => $bot->slug, 'name' => $name]),
        };
    }

    /**
     * @param  string  $type
     */
    private function indexUrlForType(OlBotBot $bot, string $type): string
    {
        return match ($type) {
            'scenario' => route('ol-bot.templates.scenarios', ['bot' => $bot->slug]),
            'marketing' => route('ol-bot.templates.marketing', ['bot' => $bot->slug]),
            'skill' => route('ol-bot.templates.skills', ['bot' => $bot->slug]),
            default => route('ol-bot.templates.tools', ['bot' => $bot->slug]),
        };
    }

    /**
     * Bind runtime reply and handoff tools to a newly created scenario or skill scope.
     */
    private function seedRuntimeScopeTools(OlBotBot $bot, string $scopeKey): void
    {
        $existing = OlBotScopeTool::query()
            ->where('bot_id', $bot->id)
            ->where('scope_key', $scopeKey)
            ->pluck('tool_key')
            ->all();
        $sort = count($existing);
        foreach (OlBotCatalogDefaults::RUNTIME_SCOPE_TOOLS as $tool) {
            if (in_array($tool, $existing, true)) {
                continue;
            }
            OlBotScopeTool::query()->create([
                'portal_id' => (int) $bot->portal_id,
                'bot_id' => $bot->id,
                'scope_key' => $scopeKey,
                'tool_key' => $tool,
                'sort_order' => $sort,
            ]);
            $sort++;
        }
    }
}
