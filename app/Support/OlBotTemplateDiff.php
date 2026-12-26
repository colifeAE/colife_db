<?php

namespace App\Support;

class OlBotTemplateDiff
{
    /**
     * Line diff between two template bodies.
     *
     * @return list<array{type: 'equal'|'del'|'add', text: string}>
     */
    public static function lines(string $before, string $after): array
    {
        $left = self::split($before);
        $right = self::split($after);
        $leftCount = count($left);
        $rightCount = count($right);
        $lengths = array_fill(0, $leftCount + 1, array_fill(0, $rightCount + 1, 0));

        for ($i = $leftCount - 1; $i >= 0; $i--) {
            for ($j = $rightCount - 1; $j >= 0; $j--) {
                $lengths[$i][$j] = $left[$i] === $right[$j]
                    ? $lengths[$i + 1][$j + 1] + 1
                    : max($lengths[$i + 1][$j], $lengths[$i][$j + 1]);
            }
        }

        $rows = [];
        $i = 0;
        $j = 0;
        while ($i < $leftCount && $j < $rightCount) {
            if ($left[$i] === $right[$j]) {
                $rows[] = ['type' => 'equal', 'text' => $left[$i]];
                $i++;
                $j++;

                continue;
            }
            if ($lengths[$i + 1][$j] >= $lengths[$i][$j + 1]) {
                $rows[] = ['type' => 'del', 'text' => $left[$i]];
                $i++;

                continue;
            }
            $rows[] = ['type' => 'add', 'text' => $right[$j]];
            $j++;
        }
        while ($i < $leftCount) {
            $rows[] = ['type' => 'del', 'text' => $left[$i]];
            $i++;
        }
        while ($j < $rightCount) {
            $rows[] = ['type' => 'add', 'text' => $right[$j]];
            $j++;
        }

        return $rows;
    }

    /**
     * Count removed and added lines.
     *
     * @param  list<array{type: 'equal'|'del'|'add', text: string}>  $rows
     * @return array{removed: int, added: int}
     */
    public static function stats(array $rows): array
    {
        $removed = 0;
        $added = 0;
        foreach ($rows as $row) {
            if ($row['type'] === 'del') {
                $removed++;
            }
            if ($row['type'] === 'add') {
                $added++;
            }
        }

        return [
            'removed' => $removed,
            'added' => $added,
        ];
    }

    /**
     * @return list<string>
     */
    private static function split(string $body): array
    {
        if ($body === '') {
            return [];
        }

        return explode("\n", str_replace("\r\n", "\n", $body));
    }
}
