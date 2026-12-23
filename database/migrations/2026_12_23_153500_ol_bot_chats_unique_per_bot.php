<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Scope chat_id uniqueness to the bot and fit sandbox ids with slug.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ol_bot_chats')) {
            return;
        }

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->string('chat_id', 191)->change();
            $table->string('dialog_id', 191)->nullable()->change();
        });

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->dropUnique(['chat_id']);
            $table->unique(['bot_id', 'chat_id']);
        });

        if (Schema::hasTable('ol_bot_messages')) {
            Schema::table('ol_bot_messages', function (Blueprint $table) {
                $table->string('chat_id', 191)->change();
                $table->string('dialog_id', 191)->nullable()->change();
            });
        }
    }

    /**
     * Restore global chat_id uniqueness.
     */
    public function down(): void
    {
        if (! Schema::hasTable('ol_bot_chats')) {
            return;
        }

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->dropUnique(['bot_id', 'chat_id']);
            $table->unique('chat_id');
        });

        Schema::table('ol_bot_chats', function (Blueprint $table) {
            $table->string('chat_id', 64)->change();
            $table->string('dialog_id', 128)->nullable()->change();
        });

        if (Schema::hasTable('ol_bot_messages')) {
            Schema::table('ol_bot_messages', function (Blueprint $table) {
                $table->string('chat_id', 64)->change();
                $table->string('dialog_id', 128)->nullable()->change();
            });
        }
    }
};
