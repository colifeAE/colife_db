<?php

namespace Tests;

use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use RuntimeException;

abstract class TestCase extends BaseTestCase
{
    /**
     * @return void
     */
    protected function setUp(): void
    {
        parent::setUp();

        $this->assertTestingDatabase();
    }

    /**
     * @return array
     */
    protected function setUpTraits()
    {
        $this->assertTestingDatabase();

        return parent::setUpTraits();
    }

    /**
     * @return void
     */
    private function assertTestingDatabase(): void
    {
        $database = (string) config('database.connections.'.config('database.default').'.database');

        if ($database !== 'colife_db_testing') {
            throw new RuntimeException('Tests must use colife_db_testing, got '.$database);
        }
    }
}
