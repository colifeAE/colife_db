<?php

namespace Tests\Feature;

use App\Models\User;
use Database\Seeders\RolePermissionSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Spatie\Permission\Models\Role;
use Tests\TestCase;

class OlBotAdminAccessTest extends TestCase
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
     * Catalog permission opens the catalog tab and blocks chat analytics.
     */
    public function test_catalog_permission_cannot_open_chat_analytics(): void
    {
        $role = Role::query()->create(['name' => 'ol-catalog', 'guard_name' => 'web']);
        $role->syncPermissions(['ol-bot.catalog']);

        $user = User::factory()->create();
        $user->assignRole('ol-catalog');

        $this->actingAs($user)->get('/ol-bot/analytics?tab=catalog')->assertOk();
        $this->actingAs($user)->get('/ol-bot/analytics?tab=chats')->assertForbidden();
        $this->actingAs($user)->get('/ol-bot/analytics/chats/any-chat')->assertForbidden();
    }

    /**
     * Unknown bot slug is 404, not a silent fallback to another bot.
     */
    public function test_unknown_bot_slug_is_not_found(): void
    {
        $role = Role::query()->create(['name' => 'ol-analytics', 'guard_name' => 'web']);
        $role->syncPermissions(['ol-bot.analytics']);

        $user = User::factory()->create();
        $user->assignRole('ol-analytics');

        $this->actingAs($user)->get('/ol-bot/analytics?bot=missing-bot')->assertNotFound();
    }

    /**
     * Bot switcher rejects redirects outside /ol-bot.
     */
    public function test_bot_select_rejects_open_redirect(): void
    {
        $role = Role::query()->create(['name' => 'ol-templates', 'guard_name' => 'web']);
        $role->syncPermissions(['ol-bot.templates']);

        $user = User::factory()->create();
        $user->assignRole('ol-templates');

        $this->actingAs($user)
            ->post('/ol-bot/bots/select', [
                'slug' => 'colife-rentals',
                'redirect' => 'https://evil.example',
            ])
            ->assertRedirect('/ol-bot/bots');
    }
}
