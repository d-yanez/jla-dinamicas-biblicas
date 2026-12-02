// Register adversarial cases in this process: separate *.test.mjs workers would
// otherwise reset the same emulator namespace concurrently.
import './adversarial.mjs';
import assert from 'node:assert/strict';
import test, { after, before, beforeEach, describe } from 'node:test';

import { parseAnswerKey } from '../src/canonical.mjs';
import { RECEIPT_SCHEMA, deriveScores, remainingMs, scoreReceipt } from '../src/score.mjs';
import {
	ADMIN_UID,
	CLOSED_ROUND,
	DEADLINE_ROUND,
	FUTURE_ROUND,
	MID_ROUND,
	NEAR_ROUND,
	OPEN_ROUND,
	ORIGINAL_DURATION_MS,
	PAUSED_ROUND,
	PROJECTOR_UID,
	RESUME_ROUND,
	SOLUTION_KEYS,
	delay,
	isPermissionDenied,
	read,
	readAsOwner,
	readRoundConfig,
	receiptPath,
	receiptPayload,
	receiptsFromRound,
	remove,
	scoresFromRound,
	seedEnvironment,
	setRoundConfig,
	setupEnvironment,
	statusOf,
	submitReceipt,
	write,
	writeReceipt,
} from './helpers.mjs';

const KEY = SOLUTION_KEYS[0];
const KEY_B = SOLUTION_KEYS[1];
const KEY_C = SOLUTION_KEYS[2];

function placementFor(answerKey) {
	const parsed = parseAnswerKey(answerKey);
	assert.equal(parsed.ok, true, `test fixture ${answerKey} must be a canonical placement`);
	return { start: parsed.start, end: parsed.end };
}

function payloadFor(uid, roundId, answerKey, config, overrides = {}) {
	return receiptPayload({
		uid,
		roundId,
		answerKey,
		segmentEndsAt: config.closesAt,
		originalDurationMs: config.originalDurationMs,
		...overrides,
	});
}

function submit(context, uid, roundId, answerKey, config) {
	return submitReceipt(context.database(), {
		uid,
		roundId,
		...placementFor(answerKey),
		config,
	});
}

async function expectDenied(promise) {
	await assert.rejects(promise, isPermissionDenied);
}

describe('Spark-only RTDB rules feasibility proof', () => {
	let testEnv;
	let admin;

	before(async () => {
		testEnv = await setupEnvironment();
	});

	beforeEach(async () => {
		await seedEnvironment(testEnv);
		admin = testEnv.authenticatedContext(ADMIN_UID);
	});

	after(async () => {
		await testEnv?.cleanup();
	});

	test('S4/S6: a player creates one own receipt with server time and the frozen round snapshot', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const beforeWrite = Date.now();
		const result = await submit(ana, 'ana', OPEN_ROUND, KEY, config);
		assert.equal(result.created, true);

		const stored = await read(admin, receiptPath('ana', OPEN_ROUND));
		assert.equal(stored.uid, 'ana');
		assert.equal(stored.roundId, OPEN_ROUND);
		assert.equal(stored.answerKey, KEY);
		assert.equal(stored.schema, RECEIPT_SCHEMA);
		assert.equal(stored.segmentEndsAt, config.closesAt);
		assert.equal(stored.originalDurationMs, ORIGINAL_DURATION_MS);
		assert.equal(typeof stored.receivedAt, 'number');
		assert.ok(stored.receivedAt >= beforeWrite - 5_000, 'receivedAt should be server time');
		assert.ok(stored.receivedAt <= Date.now() + 5_000, 'receivedAt should not come from the future');
		// The open round segment is a little longer than the scoring duration, so an
		// immediate answer reaches the advertised 1000-point cap.
		assert.equal(scoreReceipt(stored), 1_000);
	});

	test('S5: a second accepted placement for the same player and round is never counted', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const first = await submit(ana, 'ana', OPEN_ROUND, KEY, config);
		assert.equal(first.created, true);
		const storedBefore = await read(admin, receiptPath('ana', OPEN_ROUND));

		const second = await submit(ana, 'ana', OPEN_ROUND, KEY_B, config);
		assert.equal(second.created, false);
		assert.equal(second.alreadyAnswered, true);
		assert.equal(second.duplicate, false);
		assert.equal(second.receipt.answerKey, KEY);
		assert.deepEqual(await read(admin, receiptPath('ana', OPEN_ROUND)), storedBefore);

		await expectDenied(writeReceipt(ana, 'ana', OPEN_ROUND, payloadFor('ana', OPEN_ROUND, KEY_B, config)));
		await expectDenied(writeReceipt(ana, 'ana', OPEN_ROUND, payloadFor('ana', OPEN_ROUND, KEY, config)));

		const roundTree = await read(admin, `receipts/${OPEN_ROUND}`);
		assert.deepEqual(Object.keys(roundTree), ['ana']);
		const scores = deriveScores(receiptsFromRound(roundTree));
		assert.equal(scores.length, 1);
		assert.equal(scores[0].receiptCount, 1);
		assert.equal(scores[0].points, scoreReceipt(storedBefore));
	});

	test('S6: the 30s round scores at the start, mid-way and near the deadline', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		const beto = testEnv.authenticatedContext('beto');
		const caro = testEnv.authenticatedContext('caro');
		t.after(() => {
			ana.cleanup?.();
			beto.cleanup?.();
			caro.cleanup?.();
		});

		const openConfig = await readRoundConfig(ana, OPEN_ROUND);
		await submit(ana, 'ana', OPEN_ROUND, KEY, openConfig);
		const startReceipt = await read(admin, receiptPath('ana', OPEN_ROUND));
		assert.equal(scoreReceipt(startReceipt), 1_000);

		const midConfig = await readRoundConfig(beto, MID_ROUND);
		await submit(beto, 'beto', MID_ROUND, KEY, midConfig);
		const midReceipt = await read(admin, receiptPath('beto', MID_ROUND));
		const midScore = scoreReceipt(midReceipt);
		assert.ok(midScore >= 740 && midScore <= 760, `mid score ${midScore} should be about 750`);
		assert.equal(midReceipt.segmentEndsAt, midConfig.closesAt);
		assert.ok(remainingMs(midReceipt) <= ORIGINAL_DURATION_MS);

		const nearConfig = await readRoundConfig(caro, NEAR_ROUND);
		await submit(caro, 'caro', NEAR_ROUND, KEY, nearConfig);
		const nearReceipt = await read(admin, receiptPath('caro', NEAR_ROUND));
		const nearScore = scoreReceipt(nearReceipt);
		assert.ok(nearScore >= 500 && nearScore <= 540, `near-deadline score ${nearScore} should be about 500`);
		assert.ok(
			scoreReceipt(nearReceipt) ===
				500 + Math.round((500 * remainingMs(nearReceipt)) / nearReceipt.originalDurationMs),
			'derived score must follow the advertised formula',
		);
	});

	test('S4/S6: forged or missing frozen snapshot times and duration are rejected unchanged', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const base = payloadFor('ana', OPEN_ROUND, KEY, config);
		const invalid = [
			['forged segmentEndsAt', { ...base, segmentEndsAt: config.closesAt - 5_000 }],
			['forged originalDurationMs', { ...base, originalDurationMs: 60_000 }],
			['missing segmentEndsAt', Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'segmentEndsAt'))],
			['missing originalDurationMs', Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'originalDurationMs'))],
			['forged receivedAt', { ...base, receivedAt: Date.now() - 60_000 }],
			['missing receivedAt', Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'receivedAt'))],
			['textual receivedAt', { ...base, receivedAt: String(Date.now()) }],
			['textual duration', { ...base, originalDurationMs: String(ORIGINAL_DURATION_MS) }],
			['wrong schema', { ...base, schema: 'jla.receipt.v1' }],
		];

		for (const [label, payload] of invalid) {
			try {
				await writeReceipt(ana, 'ana', OPEN_ROUND, payload);
			} catch (error) {
				assert.equal(isPermissionDenied(error), true, `${label} should be denied: ${error?.message}`);
				continue;
			}
			assert.fail(`${label} should have been rejected`);
		}
		assert.equal(await read(admin, `receipts/${OPEN_ROUND}`), null);
	});

	test('S4: a player cannot submit an answer on behalf of another uid', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		await expectDenied(writeReceipt(ana, 'beto', OPEN_ROUND, payloadFor('beto', OPEN_ROUND, KEY, config)));
		await expectDenied(writeReceipt(ana, 'ana', OPEN_ROUND, payloadFor('beto', OPEN_ROUND, KEY, config)));
		await expectDenied(write(ana, `receipts/${OPEN_ROUND}`, { ana: payloadFor('ana', OPEN_ROUND, KEY, config) }));

		assert.equal(await read(admin, `receipts/${OPEN_ROUND}`), null);
	});

	test('S4/S11: a player cannot write scores, players, rooms, round config or role tables', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const attempts = [
			['scores/round-open/ana', { points: 9_999 }],
			['scoreboard/round-open', { ana: 9_999 }],
			['players/ana', { alias: 'ana', score: 9_999 }],
			['rooms/round-open/state', 'finished'],
			[`public/config/${OPEN_ROUND}`, { ...config, closesAt: config.closesAt + 60_000 }],
			['private/admin/uids/ana', true],
			['private/roles/projectors/ana', true],
			[`private/solutions/${OPEN_ROUND}/${KEY}`, { word: 'ABRAHAM' }],
		];
		for (const [path, value] of attempts) {
			await expectDenied(write(ana, path, value));
		}

		assert.equal(await readAsOwner(testEnv, 'scores/round-open'), null);
		assert.equal(await readAsOwner(testEnv, 'players/ana'), null);
		assert.equal(await readAsOwner(testEnv, 'rooms/round-open/state'), null);
		assert.equal((await read(admin, `public/config/${OPEN_ROUND}`)).closesAt, config.closesAt);
		assert.equal(await read(admin, 'private/admin/uids/ana'), null);
		assert.equal(await read(admin, 'private/roles/projectors/ana'), null);
	});

	test('S4: roles come from the seeded allowlist, not from client-supplied claims', async (t) => {
		const claimedAdmin = testEnv.authenticatedContext('player-claim', { admin: true });
		t.after(() => claimedAdmin.cleanup?.());

		const config = await readRoundConfig(admin, OPEN_ROUND);
		await expectDenied(write(claimedAdmin, `public/config/${OPEN_ROUND}`, { ...config, paused: true }));
		await expectDenied(read(claimedAdmin, 'private'));
		await expectDenied(write(claimedAdmin, 'private/admin/uids/player-claim', true));
		await expectDenied(write(claimedAdmin, 'private/roles/projectors/player-claim', true));
		await expectDenied(write(claimedAdmin, `private/admin/uids/${ADMIN_UID}`, false));

		assert.equal((await read(admin, `private/solutions/${OPEN_ROUND}`))[KEY].word, 'ABRAHAM');
		await setRoundConfig(admin, OPEN_ROUND, { paused: true });
		assert.equal((await read(admin, `public/config/${OPEN_ROUND}`)).paused, true);
	});

	test('S4: private solutions are unreadable to participants while public config stays readable', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		for (const path of [
			'/',
			'private',
			'private/admin',
			'private/admin/uids',
			'private/roles',
			`private/solutions/${OPEN_ROUND}`,
			`private/solutions/${OPEN_ROUND}/${KEY}`,
		]) {
			await expectDenied(read(ana, path));
		}

		const config = await read(ana, `public/config/${OPEN_ROUND}`);
		assert.equal(config.originalDurationMs, ORIGINAL_DURATION_MS);
		assert.equal(config.paused, false);
		assert.equal(JSON.stringify(config).includes('ABRAHAM'), false);
	});

	test('S4: the projector derives scores from receipts but cannot read private solutions', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		const beto = testEnv.authenticatedContext('beto');
		const projector = testEnv.authenticatedContext(PROJECTOR_UID);
		t.after(() => {
			ana.cleanup?.();
			beto.cleanup?.();
			projector.cleanup?.();
		});

		const config = await readRoundConfig(ana, OPEN_ROUND);
		await submit(ana, 'ana', OPEN_ROUND, KEY, config);
		await submit(beto, 'beto', OPEN_ROUND, KEY_B, config);

		await expectDenied(read(projector, 'private'));
		await expectDenied(read(projector, `private/solutions/${OPEN_ROUND}/${KEY}`));
		await expectDenied(write(projector, `public/config/${OPEN_ROUND}`, { ...config, paused: true }));
		await expectDenied(write(projector, 'private/roles/projectors/ana', true));

		const scores = scoresFromRound(await read(projector, `receipts/${OPEN_ROUND}`));
		assert.deepEqual(
			scores.map((entry) => [entry.uid, entry.points]),
			[
				['ana', 1_000],
				['beto', 1_000],
			],
		);
	});

	test('S4: participants cannot read another player receipt or the round receipt list', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		const beto = testEnv.authenticatedContext('beto');
		t.after(() => {
			ana.cleanup?.();
			beto.cleanup?.();
		});

		const config = await readRoundConfig(ana, OPEN_ROUND);
		await submit(beto, 'beto', OPEN_ROUND, KEY, config);
		await submit(ana, 'ana', OPEN_ROUND, KEY, config);

		await expectDenied(read(ana, `receipts/${OPEN_ROUND}`));
		await expectDenied(read(ana, receiptPath('beto', OPEN_ROUND)));

		const own = await read(ana, receiptPath('ana', OPEN_ROUND));
		assert.equal(own.uid, 'ana');
	});

	test('S4/S5: a stored receipt cannot be updated or deleted', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		await submit(ana, 'ana', OPEN_ROUND, KEY, config);
		const before = await read(admin, `receipts/${OPEN_ROUND}`);

		await expectDenied(write(ana, `${receiptPath('ana', OPEN_ROUND)}/answerKey`, KEY_B));
		await expectDenied(write(ana, `${receiptPath('ana', OPEN_ROUND)}/segmentEndsAt`, 999_999));
		await expectDenied(remove(ana, receiptPath('ana', OPEN_ROUND)));
		await expectDenied(writeReceipt(ana, 'ana', OPEN_ROUND, payloadFor('ana', OPEN_ROUND, KEY, config)));

		assert.deepEqual(await read(admin, `receipts/${OPEN_ROUND}`), before);
		assert.equal(scoresFromRound(before)[0].points, 1_000);
	});

	test('S5/S13: concurrent duplicates converge to exactly one receipt at round identity', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const payloads = [KEY, KEY_B, KEY, KEY_B, KEY_C];
		const attempts = await Promise.allSettled(
			payloads.map((answerKey) => writeReceipt(ana, 'ana', OPEN_ROUND, payloadFor('ana', OPEN_ROUND, answerKey, config))),
		);
		assert.deepEqual(attempts.map(statusOf), ['fulfilled', 'denied', 'denied', 'denied', 'denied']);

		const roundTree = await read(admin, `receipts/${OPEN_ROUND}`);
		assert.equal(receiptsFromRound(roundTree).length, 1);
		const scores = scoresFromRound(roundTree);
		assert.equal(scores.length, 1);
		assert.equal(scores[0].receiptCount, 1);
	});

	test('S5: concurrent idempotent helper retries converge to one receipt without mutation', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const attempts = await Promise.allSettled([KEY, KEY_B, KEY_C].map((answerKey) => submit(ana, 'ana', OPEN_ROUND, answerKey, config)));
		assert.deepEqual(attempts.map(statusOf), ['fulfilled', 'fulfilled', 'fulfilled']);
		const outcomes = attempts.map((result) => result.value);
		assert.equal(outcomes.filter((outcome) => outcome.created).length, 1);
		const answerKeys = new Set(outcomes.map((outcome) => outcome.receipt.answerKey));
		assert.equal(answerKeys.size, 1);
		assert.equal(outcomes.filter((outcome) => outcome.alreadyAnswered).length, 2);

		const roundTree = await read(admin, `receipts/${OPEN_ROUND}`);
		assert.equal(receiptsFromRound(roundTree).length, 1);
		assert.equal(scoresFromRound(roundTree)[0].receiptCount, 1);
	});

	test('S4/S13: round window, exact deadline and paused state gate new receipts', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		const beto = testEnv.authenticatedContext('beto');
		t.after(() => {
			ana.cleanup?.();
			beto.cleanup?.();
		});

		for (const roundId of [FUTURE_ROUND, CLOSED_ROUND, DEADLINE_ROUND, PAUSED_ROUND]) {
			const config = await readRoundConfig(ana, roundId);
			await expectDenied(submit(ana, 'ana', roundId, KEY, config));
		}

		const config = await readRoundConfig(ana, RESUME_ROUND);
		await submit(ana, 'ana', RESUME_ROUND, KEY, config);
		await setRoundConfig(admin, RESUME_ROUND, { paused: true });
		await expectDenied(submit(beto, 'beto', RESUME_ROUND, KEY, config));
	});

	test('S13/S6: pause/resume counts active time only and never rewrites past receipts', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		const beto = testEnv.authenticatedContext('beto');
		t.after(() => {
			ana.cleanup?.();
			beto.cleanup?.();
		});

		const initial = await readRoundConfig(ana, RESUME_ROUND);
		await submit(ana, 'ana', RESUME_ROUND, KEY, initial);
		const anaReceipt = await read(admin, receiptPath('ana', RESUME_ROUND));
		const anaScore = scoreReceipt(anaReceipt);
		assert.ok(anaScore >= 800 && anaScore <= 850, `pre-pause score ${anaScore} should be about 833`);

		const beforePause = await read(admin, `public/config/${RESUME_ROUND}`);
		const pauseAt = Date.now();
		const remainingOnPause = beforePause.closesAt - pauseAt;
		await setRoundConfig(admin, RESUME_ROUND, { paused: true });
		await delay(700);
		await expectDenied(submit(beto, 'beto', RESUME_ROUND, KEY, initial));

		const resumeAt = Date.now();
		await setRoundConfig(admin, RESUME_ROUND, {
			opensAt: resumeAt,
			closesAt: resumeAt + remainingOnPause,
			paused: false,
		});
		const resumedConfig = await readRoundConfig(beto, RESUME_ROUND);
		assert.equal(resumedConfig.closesAt, resumeAt + remainingOnPause);

		await submit(beto, 'beto', RESUME_ROUND, KEY, resumedConfig);
		const betoReceipt = await read(admin, receiptPath('beto', RESUME_ROUND));
		assert.equal(betoReceipt.segmentEndsAt, resumeAt + remainingOnPause);
		const remainingAfterResume = betoReceipt.segmentEndsAt - betoReceipt.receivedAt;
		assert.ok(
			Math.abs(remainingAfterResume - remainingOnPause) <= 250,
			`paused time must not consume the active budget (paused ${700}ms, drift ${remainingOnPause - remainingAfterResume}ms)`,
		);

		const anaAfterResume = await read(admin, receiptPath('ana', RESUME_ROUND));
		assert.deepEqual(anaAfterResume, anaReceipt);
		assert.equal(scoreReceipt(anaAfterResume), anaScore);
	});

	test('S12: a reconnect keeps identity and score, and retries return the existing receipt', async (t) => {
		const firstSession = testEnv.authenticatedContext('ana');
		const secondSession = testEnv.authenticatedContext('ana');
		t.after(() => {
			firstSession.cleanup?.();
			secondSession.cleanup?.();
		});

		const config = await readRoundConfig(firstSession, OPEN_ROUND);
		await submit(firstSession, 'ana', OPEN_ROUND, KEY, config);
		const stored = await read(secondSession, receiptPath('ana', OPEN_ROUND));

		const retried = await submit(secondSession, 'ana', OPEN_ROUND, KEY, config);
		assert.equal(retried.created, false);
		assert.equal(retried.duplicate, true);
		assert.deepEqual(retried.receipt, stored);

		const otherAnswer = await submit(secondSession, 'ana', OPEN_ROUND, KEY_B, config);
		assert.equal(otherAnswer.created, false);
		assert.equal(otherAnswer.alreadyAnswered, true);
		assert.deepEqual(otherAnswer.receipt, stored);

		const scores = scoresFromRound({ ana: await read(secondSession, receiptPath('ana', OPEN_ROUND)) });
		assert.equal(scores[0].uid, 'ana');
		assert.equal(scores[0].points, scoreReceipt(stored));
		assert.equal(scores[0].receiptCount, 1);
	});

	test('S4: canonical receipt payload limits are rejected and leave state unchanged', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const config = await readRoundConfig(ana, OPEN_ROUND);
		const base = payloadFor('ana', OPEN_ROUND, KEY_C, config);
		const invalid = [
			['unknown field', { ...base, word: 'EVA' }],
			['missing answerKey', Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'answerKey'))],
			['unknown canonical placement', { ...base, answerKey: 'r2c2-r2c6' }],
			['non-canonical key order', { ...base, answerKey: 'r0c4-r0c0' }],
			['unaligned formatted key', { ...base, answerKey: 'r0c0-r1c2' }],
			['same-cell key', { ...base, answerKey: 'r2c2-r2c2' }],
			['out-of-bounds key', { ...base, answerKey: 'r20c0-r20c4' }],
			['numeric answerKey', { ...base, answerKey: 42 }],
			['object answerKey', { ...base, answerKey: { start: 'r3c10' } }],
			['wrong uid', { ...base, uid: 'beto' }],
			['wrong roundId', { ...base, roundId: FUTURE_ROUND }],
		];

		for (const [label, payload] of invalid) {
			try {
				await writeReceipt(ana, 'ana', OPEN_ROUND, payload);
			} catch (error) {
				assert.equal(isPermissionDenied(error), true, `${label} should be denied: ${error?.message}`);
				continue;
			}
			assert.fail(`${label} should have been rejected`);
		}
		assert.equal(await read(admin, `receipts/${OPEN_ROUND}`), null);
	});

	test('S2/S5: thirty concurrent unique players each keep one receipt and score', async (t) => {
		const players = Array.from({ length: 30 }, (_, index) => `player-${String(index).padStart(2, '0')}`);
		const contexts = players.map((uid) => testEnv.authenticatedContext(uid));
		t.after(() => contexts.forEach((context) => context.cleanup?.()));

		const results = await Promise.allSettled(
			contexts.map(async (context, index) => {
				const config = await readRoundConfig(context, OPEN_ROUND);
				const answerKey = SOLUTION_KEYS[index % SOLUTION_KEYS.length];
				return submit(context, players[index], OPEN_ROUND, answerKey, config);
			}),
		);
		assert.deepEqual(results.map(statusOf), Array(30).fill('fulfilled'));

		const tree = await read(admin, `receipts/${OPEN_ROUND}`);
		const flat = receiptsFromRound(tree);
		assert.equal(flat.length, 30);
		for (const receipt of flat) {
			assert.equal(receipt.originalDurationMs, ORIGINAL_DURATION_MS);
			assert.equal(typeof receipt.receivedAt, 'number');
			const points = scoreReceipt(receipt);
			assert.ok(points >= 500 && points <= 1_000);
		}

		const scores = deriveScores(flat);
		assert.equal(scores.length, 30);
		assert.equal(new Set(scores.map((entry) => entry.uid)).size, 30);
		assert.ok(scores.every((entry) => entry.receiptCount === 1));
		assert.equal(
			scores.reduce((total, entry) => total + entry.points, 0),
			flat.reduce((total, receipt) => total + scoreReceipt(receipt), 0),
		);
	});

	test('S16: a subscribed device receives the admin pause change without polling', async (t) => {
		const ana = testEnv.authenticatedContext('ana');
		t.after(() => ana.cleanup?.());

		const configRef = ana.database().ref(`public/config/${OPEN_ROUND}`);
		const pauseUpdate = new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				configRef.off();
				reject(new Error('no pushed state change arrived within 5s'));
			}, 5_000);
			configRef.on('value', (snapshot) => {
				const value = snapshot.val();
				if (value?.paused === true) {
					clearTimeout(timer);
					configRef.off();
					resolve(value);
				}
			});
		});

		await setRoundConfig(admin, OPEN_ROUND, { paused: true });
		const pushed = await pauseUpdate;
		assert.equal(pushed.paused, true);
		assert.equal(pushed.originalDurationMs, ORIGINAL_DURATION_MS);
	});
});
