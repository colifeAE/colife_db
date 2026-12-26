/**
 * @param {string} text
 * @returns {string[]}
 */
const tokenize = (text) => String(text || '').split(/(\s+)/).filter((part) => part.length > 0);

/**
 * Word-level LCS between two lines.
 *
 * @param {string} before
 * @param {string} after
 * @returns {Array<{ type: 'equal'|'del'|'add', text: string }>}
 */
export const wordDiff = (before, after) => {
    const left = tokenize(before);
    const right = tokenize(after);
    const leftCount = left.length;
    const rightCount = right.length;
    if (leftCount * rightCount > 250000) {
        return [
            { type: 'del', text: before },
            { type: 'add', text: after },
        ];
    }
    const lengths = Array.from({ length: leftCount + 1 }, () => Array(rightCount + 1).fill(0));

    for (let i = leftCount - 1; i >= 0; i -= 1) {
        for (let j = rightCount - 1; j >= 0; j -= 1) {
            lengths[i][j] = left[i] === right[j]
                ? lengths[i + 1][j + 1] + 1
                : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
        }
    }

    const parts = [];
    let i = 0;
    let j = 0;
    while (i < leftCount && j < rightCount) {
        if (left[i] === right[j]) {
            parts.push({ type: 'equal', text: left[i] });
            i += 1;
            j += 1;
            continue;
        }
        if (lengths[i + 1][j] >= lengths[i][j + 1]) {
            parts.push({ type: 'del', text: left[i] });
            i += 1;
            continue;
        }
        parts.push({ type: 'add', text: right[j] });
        j += 1;
    }
    while (i < leftCount) {
        parts.push({ type: 'del', text: left[i] });
        i += 1;
    }
    while (j < rightCount) {
        parts.push({ type: 'add', text: right[j] });
        j += 1;
    }

    return parts;
};

/**
 * Attach old/new line numbers to backend diff rows.
 *
 * @param {Array<{ type: string, text: string }>} rows
 * @returns {Array<{ type: string, text: string, oldNo: number|null, newNo: number|null, parts: Array<{ type: string, text: string }>|null }>}
 */
export const annotateDiffRows = (rows) => {
    let oldNo = 0;
    let newNo = 0;

    return (rows || []).map((row) => {
        const item = {
            type: row.type,
            text: row.text,
            oldNo: null,
            newNo: null,
            parts: null,
        };
        if (row.type === 'equal') {
            oldNo += 1;
            newNo += 1;
            item.oldNo = oldNo;
            item.newNo = newNo;
        } else if (row.type === 'del') {
            oldNo += 1;
            item.oldNo = oldNo;
        } else if (row.type === 'add') {
            newNo += 1;
            item.newNo = newNo;
        }

        return item;
    });
};

/**
 * Pair replacement lines and attach intra-line highlights.
 *
 * @param {ReturnType<typeof annotateDiffRows>} lines
 * @returns {ReturnType<typeof annotateDiffRows>}
 */
export const attachInlineParts = (lines) => {
    const next = lines.map((line) => ({ ...line }));
    let index = 0;

    while (index < next.length) {
        if (next[index].type !== 'del') {
            index += 1;
            continue;
        }

        const delStart = index;
        while (index < next.length && next[index].type === 'del') {
            index += 1;
        }
        const addStart = index;
        while (index < next.length && next[index].type === 'add') {
            index += 1;
        }

        const pairCount = Math.min(addStart - delStart, index - addStart);
        for (let offset = 0; offset < pairCount; offset += 1) {
            const parts = wordDiff(next[delStart + offset].text, next[addStart + offset].text);
            next[delStart + offset].parts = parts.filter((part) => part.type !== 'add');
            next[addStart + offset].parts = parts.filter((part) => part.type !== 'del');
        }
    }

    return next;
};

/**
 * Split annotated rows into GitHub-like hunks with context.
 *
 * @param {ReturnType<typeof annotateDiffRows>} lines
 * @param {number} [context]
 * @returns {Array<{ key: string, start: number, end: number, header: string, lines: ReturnType<typeof annotateDiffRows> }>}
 */
export const buildDiffHunks = (lines, context = 3) => {
    const changed = [];
    lines.forEach((line, index) => {
        if (line.type !== 'equal') {
            changed.push(index);
        }
    });
    if (changed.length === 0) {
        return [];
    }

    const ranges = [];
    for (const idx of changed) {
        const start = Math.max(0, idx - context);
        const end = Math.min(lines.length - 1, idx + context);
        const last = ranges[ranges.length - 1];
        if (last && start <= last.end + 1) {
            last.end = Math.max(last.end, end);
            continue;
        }
        ranges.push({ start, end });
    }

    return ranges.map((range) => {
        const slice = lines.slice(range.start, range.end + 1);
        const oldNos = slice.map((line) => line.oldNo).filter((value) => value !== null);
        const newNos = slice.map((line) => line.newNo).filter((value) => value !== null);
        const oldStart = oldNos[0] ?? 0;
        const newStart = newNos[0] ?? 0;

        return {
            key: `${range.start}-${range.end}`,
            start: range.start,
            end: range.end,
            header: `@@ -${oldStart},${oldNos.length} +${newStart},${newNos.length} @@`,
            lines: slice,
        };
    });
};

/**
 * Hidden equal-line gaps around hunks.
 *
 * @param {ReturnType<typeof annotateDiffRows>} lines
 * @param {ReturnType<typeof buildDiffHunks>} hunks
 * @returns {Array<{ key: string, start: number, end: number, count: number, lines: ReturnType<typeof annotateDiffRows> }>}
 */
export const buildDiffGaps = (lines, hunks) => {
    const gaps = [];
    let cursor = 0;

    const pushGap = (start, end) => {
        if (end < start) {
            return;
        }
        gaps.push({
            key: `gap-${start}-${end}`,
            start,
            end,
            count: end - start + 1,
            lines: lines.slice(start, end + 1),
        });
    };

    for (const hunk of hunks) {
        pushGap(cursor, hunk.start - 1);
        cursor = hunk.end + 1;
    }
    pushGap(cursor, lines.length - 1);

    return gaps;
};

/**
 * Align annotated rows into split-view pairs.
 *
 * @param {ReturnType<typeof annotateDiffRows>} lines
 * @returns {Array<{ key: string, left: object|null, right: object|null, type: 'equal'|'change'|'del'|'add' }>}
 */
export const toSplitRows = (lines) => {
    const rows = [];
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        if (line.type === 'equal') {
            rows.push({
                key: `eq-${index}`,
                left: line,
                right: line,
                type: 'equal',
            });
            index += 1;
            continue;
        }

        const delStart = index;
        while (index < lines.length && lines[index].type === 'del') {
            index += 1;
        }
        const addStart = index;
        while (index < lines.length && lines[index].type === 'add') {
            index += 1;
        }

        const delCount = addStart - delStart;
        const addCount = index - addStart;
        const pairCount = Math.max(delCount, addCount);
        for (let offset = 0; offset < pairCount; offset += 1) {
            const left = offset < delCount ? lines[delStart + offset] : null;
            const right = offset < addCount ? lines[addStart + offset] : null;
            let type = 'change';
            if (left && !right) {
                type = 'del';
            } else if (!left && right) {
                type = 'add';
            }
            rows.push({
                key: `ch-${delStart}-${offset}`,
                left,
                right,
                type,
            });
        }
    }

    return rows;
};
