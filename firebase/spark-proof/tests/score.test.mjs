import assert from 'node:assert/strict';
import test from 'node:test';

import {
	BASE_POINTS,
	MAX_BONUS_POINTS,
	RECEIPT_SCHEMA,
	collectReceipts,
	deriveScores,
	remainingMs,
	scoreReceipt,
} from '../src/score.mjs';

const receipt = (overrides = {}) => ({
	uid: 'ana',
	roundId: 'round-open',
	answerKey: 'r0c0-r0c4',
	schema: RECEIPT_SCHEMA,
	receivedAt: 1_000,
	segmentEndsAt: 31_000,
	originalDurationMs: 30_000,
	...overrides,
});

test('the advertised formula gives 500 + round(500 * remaining / 30000)', () => {
	// 30s round accepted at the start, mid-way and at the deadline.
	assert.equal(scoreReceipt(receipt({ receivedAt: 1_000, segmentEndsAt: 31_000 })), 1_000);
	assert.equal(scoreReceipt(receipt({ receivedAt: 16_000, segmentEndsAt: 31_000 })), 750);
	assert.equal(scoreReceipt(receipt({ receivedAt: 31_000, segmentEndsAt: 31_000 })), 500);

	assert.equal(BASE_POINTS, 500);
	assert.equal(MAX_BONUS_POINTS, 500);
});

test('remaining time is clamped to the frozen original duration', () => {
	assert.equal(remainingMs(receipt({ receivedAt: 1_000, segmentEndsAt: 1_000 })), 0);
	assert.equal(remainingMs(receipt({ receivedAt: 2_000, segmentEndsAt: 1_000 })), 0);
	assert.equal(remainingMs(receipt({ receivedAt: 1_000, segmentEndsAt: 40_000 })), 30_000);
	assert.equal(scoreReceipt(receipt({ receivedAt: 2_000, segmentEndsAt: 1_000 })), 500);
	assert.equal(scoreReceipt(receipt({ receivedAt: 1_000, segmentEndsAt: 40_000 })), 1_000);
});

test('the speed bonus rounds to an integer and never leaves 500..1000', () => {
	const shortRemaining = receipt({ receivedAt: 30_900, segmentEndsAt: 31_000 });
	assert.equal(scoreReceipt(shortRemaining), 502);

	for (const remaining of [0, 1, 7, 499, 500, 1_499, 14_990, 29_999, 30_000, 45_000]) {
		const points = scoreReceipt(receipt({ receivedAt: 1_000, segmentEndsAt: 1_000 + remaining }));
		assert.equal(Number.isInteger(points), true);
		assert.ok(points >= 500 && points <= 1_000, `points ${points} out of range`);
	}
});

test('a score reads only the frozen receipt, never a mutable config', () => {
	const historical = receipt({ receivedAt: 16_000, segmentEndsAt: 31_000 });
	const before = scoreReceipt(historical);

	const futureConfig = { points: 9_999, closesAt: 999_999, originalDurationMs: 1_000, paused: true };
	assert.equal(futureConfig.originalDurationMs, 1_000);
	assert.equal(scoreReceipt(historical), 750);
	assert.equal(scoreReceipt(historical), before);

	// A later receipt accepted under a different frozen snapshot scores independently.
	const later = receipt({ receivedAt: 31_000, segmentEndsAt: 61_000, originalDurationMs: 60_000 });
	assert.equal(scoreReceipt(later), 750);
	assert.equal(scoreReceipt(historical), 750);
});

test('one counted answer per player and round, even if two receipts exist', () => {
	const early = receipt({ receivedAt: 1_000, segmentEndsAt: 31_000 });
	const later = receipt({ receivedAt: 16_000, segmentEndsAt: 31_000 });

	const scores = deriveScores([later, early]);

	assert.equal(scores.length, 1);
	assert.equal(scores[0].uid, 'ana');
	assert.equal(scores[0].points, 1_000);
	assert.equal(scores[0].receiptCount, 1);
	assert.equal(scores[0].firstReceivedAt, 1_000);
});

test('two rounds count separately for the same player', () => {
	const firstRound = receipt({ roundId: 'r1', receivedAt: 16_000, segmentEndsAt: 31_000 });
	const secondRound = receipt({ roundId: 'r2', receivedAt: 61_000, segmentEndsAt: 61_000 });

	const scores = deriveScores([firstRound, secondRound]);

	assert.equal(scores[0].uid, 'ana');
	assert.equal(scores[0].points, 750 + 500);
	assert.equal(scores[0].receiptCount, 2);
});

test('the result does not depend on input order and ties break deterministically', () => {
	const receipts = [
		receipt({ uid: 'zoe', roundId: 'r1', receivedAt: 1_000, segmentEndsAt: 31_000 }),
		receipt({ uid: 'ana', roundId: 'r1', receivedAt: 1_000, segmentEndsAt: 31_000 }),
		receipt({ uid: 'beto', roundId: 'r1', receivedAt: 16_000, segmentEndsAt: 31_000 }),
	];

	const forwards = deriveScores(receipts);
	const backwards = deriveScores([...receipts].reverse());
	assert.deepEqual(forwards, backwards);
	assert.deepEqual(
		forwards.map((entry) => entry.uid),
		['ana', 'zoe', 'beto'],
	);
});

test('collectReceipts flattens any receipt subtree, not only a full rounds tree', () => {
	const tree = {
		'round-open': {
			ana: receipt(),
			beto: receipt({ uid: 'beto', answerKey: 'r1c1-r5c5' }),
		},
	};
	assert.equal(deriveScores(collectReceipts(tree)).length, 2);

	const singlePlayer = { ana: receipt() };
	assert.equal(deriveScores(collectReceipts(singlePlayer))[0].points, 1_000);

	const singleReceipt = receipt();
	assert.equal(collectReceipts(singleReceipt).length, 1);
});

test('malformed receipts are rejected instead of silently scored', () => {
	assert.throws(() => deriveScores('nope'), TypeError);
	assert.throws(() => scoreReceipt({}), TypeError);
	assert.throws(() => scoreReceipt(receipt({ originalDurationMs: 0 })), TypeError);
	assert.throws(() => scoreReceipt(receipt({ originalDurationMs: 1_500.5 })), TypeError);
	assert.throws(() => scoreReceipt(receipt({ receivedAt: Number.NaN })), TypeError);
	assert.throws(() => scoreReceipt(receipt({ segmentEndsAt: undefined })), TypeError);
	assert.throws(() => scoreReceipt(receipt({ roundId: '' })), TypeError);
	assert.deepEqual(deriveScores([]), []);
});
