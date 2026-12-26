<?php

namespace Tests\Unit;

use App\Support\OlBotTemplateDiff;
use PHPUnit\Framework\TestCase;

class OlBotTemplateDiffTest extends TestCase
{
    /**
     * Removed and added lines are marked separately.
     */
    public function test_marks_removed_and_added_lines(): void
    {
        $rows = OlBotTemplateDiff::lines("keep\nold line\nkeep", "keep\nnew line\nkeep");

        $this->assertSame(
            [
                ['type' => 'equal', 'text' => 'keep'],
                ['type' => 'del', 'text' => 'old line'],
                ['type' => 'add', 'text' => 'new line'],
                ['type' => 'equal', 'text' => 'keep'],
            ],
            $rows,
        );
        $this->assertSame(['removed' => 1, 'added' => 1], OlBotTemplateDiff::stats($rows));
    }
}
