import assert from 'node:assert/strict';
import test from 'node:test';

import {
	GRID_SIZE,
	canonicalPlacement,
	isAligned,
	isCell,
	parseAnswerKey,
} from '../src/canonical.mjs';

test('a placement is canonicalized the same way in either swipe orientation', () => {
	const forward = canonicalPlacement({ row: 0, col: 0 }, { row: 0, col: 4 });
	const backward = canonicalPlacement({ row: 0, col: 4 }, { row: 0, col: 0 });

	assert.equal(forward.ok, true);
	assert.deepEqual(backward, forward);
	assert.equal(forward.answerKey, 'r0c0-r0c4');
	assert.deepEqual(forward.start, { row: 0, col: 0 });
	assert.deepEqual(forward.end, { row: 0, col: 4 });
});

test('canonical order follows row then column, not the swipe direction', () => {
	const downRight = canonicalPlacement({ row: 1, col: 1 }, { row: 5, col: 5 });
	const upLeft = canonicalPlacement({ row: 5, col: 5 }, { row: 1, col: 1 });
	const verticalUp = canonicalPlacement({ row: 8, col: 2 }, { row: 6, col: 2 });

	assert.equal(downRight.answerKey, 'r1c1-r5c5');
	assert.equal(upLeft.answerKey, 'r1c1-r5c5');
	assert.equal(verticalUp.answerKey, 'r6c2-r8c2');
});

test('horizontal, vertical and both diagonal slopes are aligned', () => {
	assert.equal(isAligned({ row: 3, col: 1 }, { row: 3, col: 9 }), true);
	assert.equal(isAligned({ row: 1, col: 3 }, { row: 9, col: 3 }), true);
	assert.equal(isAligned({ row: 0, col: 0 }, { row: 7, col: 7 }), true);
	assert.equal(isAligned({ row: 0, col: 9 }, { row: 9, col: 0 }), true);
});

test('out-of-bounds, off-grid, fractional, textual and non-aligned cells are rejected', () => {
	const rejected = [
		[{ row: 0, col: 0 }, { row: 0, col: GRID_SIZE }],
		[{ row: -1, col: 0 }, { row: 0, col: 0 }],
		[{ row: 0, col: 0 }, { row: 1.5, col: 0 }],
		[{ row: 0, col: 0 }, { row: '1', col: 0 }],
		[{ row: 0, col: 0 }, { row: 1, col: 2 }],
		[{ row: 2, col: 2 }, { row: 2, col: 2 }],
	];
	for (const [start, end] of rejected) {
		const result = canonicalPlacement(start, end);
		assert.equal(result.ok, false, `${JSON.stringify(start)}-${JSON.stringify(end)} should be rejected`);
		assert.equal(typeof result.error, 'string');
	}
});

test('isCell accepts only integers inside the 20x20 grid', () => {
	assert.equal(isCell({ row: 0, col: 0 }), true);
	assert.equal(isCell({ row: GRID_SIZE - 1, col: GRID_SIZE - 1 }), true);
	assert.equal(isCell({ row: GRID_SIZE, col: 0 }), false);
	assert.equal(isCell({ col: 0 }), false);
	assert.equal(isCell(null), false);
});

test('parseAnswerKey round-trips canonical keys and rejects non-canonical ones', () => {
	const parsed = parseAnswerKey('r1c1-r5c5');
	assert.equal(parsed.ok, true);
	assert.deepEqual(parsed.start, { row: 1, col: 1 });
	assert.deepEqual(parsed.end, { row: 5, col: 5 });

	const rejected = [
		'r5c5-r1c1',
		'r0c0',
		'r0c0-r0c20',
		'r0c0-r2c2-r3c3',
		'x0c0-r0c4',
		'r0c0-r1c2',
		'',
		null,
	];
	for (const key of rejected) {
		assert.equal(parseAnswerKey(key).ok, false, `${String(key)} should be rejected`);
	}
});

test('a canonical key always parses back to the placement it was built from', () => {
	const placement = canonicalPlacement({ row: 9, col: 0 }, { row: 9, col: 9 });
	const reparsed = parseAnswerKey(placement.answerKey);
	assert.equal(reparsed.ok, true);
	assert.deepEqual(reparsed.start, placement.start);
	assert.deepEqual(reparsed.end, placement.end);
});
