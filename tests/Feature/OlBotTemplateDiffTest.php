<?php

namespace Tests\Feature;

use App\Models\OlBotBot;
use App\Models\OlBotTemplateVersion;
use App\Models\User;
use Database\Seeders\RolePermissionSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia;
use Spatie\Permission\Models\Role;
use Tests\TestCase;

class OlBotTemplateDiffTest extends TestCase
{
    use RefreshDatabase;

    /**
     * @return void
     */
    protected function setUp(): void
    {
        parent::setUp();

        $this->seed(RolePermissionSeeder::class);
    }

    /**
     * Version page compares with the previous body of the same key.
     */
    public function test_version_page_shows_diff_against_previous_version(): void
    {
        $role = Role::query()->create(['name' => 'ol-templates-view', 'guard_name' => 'web']);
        $role->syncPermissions(['ol-bot.templates']);
        $user = User::factory()->create();
        $user->assignRole('ol-templates-view');

        $bot = OlBotBot::query()->where('slug', 'colife-rentals')->firstOrFail();
        $previous = OlBotTemplateVersion::query()->create([
            'portal_id' => (int) $bot->portal_id,
            'bot_id' => $bot->id,
            'template_key' => 'main',
            'kind' => 'instruction',
            'body' => "keep\nold line",
            'note' => 'old',
            'is_active' => false,
        ]);
        $current = OlBotTemplateVersion::query()->create([
            'portal_id' => (int) $bot->portal_id,
            'bot_id' => $bot->id,
            'template_key' => 'main',
            'kind' => 'instruction',
            'body' => "keep\nnew line",
            'note' => 'new',
            'is_active' => true,
        ]);

        $this->actingAs($user)
            ->get('/ol-bot/templates/versions/'.$current->id.'?bot=colife-rentals')
            ->assertOk()
            ->assertInertia(fn (AssertableInertia $page) => $page
                ->component('OlBot/TemplateShow', false)
                ->where('compare.id', $previous->id)
                ->where('diffStats.removed', 1)
                ->where('diffStats.added', 1)
                ->where('diff.1.type', 'del')
                ->where('diff.1.text', 'old line')
                ->where('diff.2.type', 'add')
                ->where('diff.2.text', 'new line'));
    }

    /**
     * Compare against a version of another key is rejected.
     */
    public function test_compare_rejects_another_template_key(): void
    {
        $role = Role::query()->create(['name' => 'ol-templates-view-2', 'guard_name' => 'web']);
        $role->syncPermissions(['ol-bot.templates']);
        $user = User::factory()->create();
        $user->assignRole('ol-templates-view-2');

        $bot = OlBotBot::query()->where('slug', 'colife-rentals')->firstOrFail();
        $main = OlBotTemplateVersion::query()->create([
            'portal_id' => (int) $bot->portal_id,
            'bot_id' => $bot->id,
            'template_key' => 'main',
            'kind' => 'instruction',
            'body' => 'main',
            'note' => 'main',
            'is_active' => true,
        ]);
        $memory = OlBotTemplateVersion::query()->create([
            'portal_id' => (int) $bot->portal_id,
            'bot_id' => $bot->id,
            'template_key' => 'memory',
            'kind' => 'instruction',
            'body' => 'memory',
            'note' => 'memory',
            'is_active' => true,
        ]);

        $this->actingAs($user)
            ->get('/ol-bot/templates/versions/'.$main->id.'?bot=colife-rentals&compare='.$memory->id)
            ->assertNotFound();
    }
}
