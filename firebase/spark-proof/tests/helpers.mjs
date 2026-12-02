import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { initializeTestEnvironment } from '@firebase/rules-unit-testing';

import { RECEIPT_SCHEMA, collectReceipts, deriveScores } from '../src/score.mjs';
import { SERVER_TIMESTAMP, readReceipt, receiptPath, submitReceipt } from '../src/receipts.mjs';

export { SERVER_TIMESTAMP, readReceipt, receiptPath, submitReceipt };

export const PROJECT_ID = 'demo-jla-spark-proof';
export const ADMIN_UID = 'admin-allowlisted';
export const PROJECTOR_UID = 'projector-allowlisted';
export const ORIGINAL_DURATION_MS = 30_000;

export const OPEN_ROUND = 'round-open';
export const MID_ROUND = 'round-mid';
export const NEAR_ROUND = 'round-near';
export const FUTURE_ROUND = 'round-future';
export const CLOSED_ROUND = 'round-closed';
export const DEADLINE_ROUND = 'round-deadline';
export const PAUSED_ROUND = 'round-paused';
export const RESUME_ROUND = 'round-resume';

export const ROUND_IDS = Object.freeze([
	OPEN_ROUND,
	MID_ROUND,
	NEAR_ROUND,
	FUTURE_ROUND,
	CLOSED_ROUND,
	DEADLINE_ROUND,
	PAUSED_ROUND,
	RESUME_ROUND,
]);

export const PACKAGE_DIR_PATH = fileURLToPath(new URL('..', import.meta.url));
export const RULES_PATH = fileURLToPath(new URL('../database.rules.json', import.meta.url));
export const FIREBASE_JSON_PATH = fileURLToPath(new URL('../firebase.json', import.meta.url));
export const PACKAGE_JSON_PATH = fileURLToPath(new URL('../package.json', import.meta.url));

// Five canonical placements on the 20x20 grid. Their texts never leave the private tree;
// participants and the projector only ever see keys derived from the coordinates.
export const SOLUTIONS = Object.freeze({
	'r0c0-r0c4': Object.freeze({ startCell: 'r0c0', endCell: 'r0c4', word: 'ABRAHAM' }),
	'r1c1-r5c5': Object.freeze({ startCell: 'r1c1', endCell: 'r5c5', word: 'DANIEL' }),
	'r3c10-r3c12': Object.freeze({ startCell: 'r3c10', endCell: 'r3c12', word: 'EVA' }),
	'r6c2-r8c2': Object.freeze({ startCell: 'r6c2', endCell: 'r8c2', word: 'JOB' }),
	'r9c0-r9c9': Object.freeze({ startCell: 'r9c0', endCell: 'r9c9', word: 'MARIA' }),
});

export const SOLUTION_KEYS = Object.freeze(Object.keys(SOLUTIONS));

export function emulatorEndpoint() {
	const raw = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
	if (!raw) {
		throw new Error(
			'FIREBASE_DATABASE_EMULATOR_HOST is not set. Run the suite with `npm test`, which starts the isolated auth and database emulators.',
		);
	}
	const [host, portText] = raw.split(':');
	const port = Number(portText);
	if (!host || !Number.isInteger(port)) {
		throw new Error(`Unexpected FIREBASE_DATABASE_EMULATOR_HOST: ${raw}`);
	}
	return { host, port };
}

export function setupEnvironment() {
	return initializeTestEnvironment({
		projectId: PROJECT_ID,
		database: {
			rules: readFileSync(RULES_PATH, 'utf8'),
			...emulatorEndpoint(),
		},
	});
}

export function roundConfig(roundId, { opensAt, closesAt, paused = false }) {
	return {
		roundId,
		schema: 'jla.round.v2',
		originalDurationMs: ORIGINAL_DURATION_MS,
		opensAt,
		closesAt,
		paused,
	};
}

export async function seedEnvironment(testEnv, now = Date.now()) {
	await testEnv.clearDatabase();
	await testEnv.withSecurityRulesDisabled(async (context) => {
		const db = context.database();
		const solutions = Object.fromEntries(ROUND_IDS.map((roundId) => [roundId, SOLUTIONS]));
		await db.ref('private/admin/uids').set({ [ADMIN_UID]: true });
		await db.ref('private/roles/projectors').set({ [PROJECTOR_UID]: true });
		await db.ref('private/solutions').set(solutions);
		await db.ref('public/config').set({
			// A little over the original duration so an immediate answer reaches the
			// 1000-point cap deterministically despite emulator round-trip jitter.
			[OPEN_ROUND]: roundConfig(OPEN_ROUND, { opensAt: now - 500, closesAt: now + 31_000 }),
			[MID_ROUND]: roundConfig(MID_ROUND, { opensAt: now - 15_000, closesAt: now + 15_000 }),
			[NEAR_ROUND]: roundConfig(NEAR_ROUND, { opensAt: now - 29_000, closesAt: now + 1_000 }),
			[FUTURE_ROUND]: roundConfig(FUTURE_ROUND, { opensAt: now + 3_600_000, closesAt: now + 3_630_000 }),
			[CLOSED_ROUND]: roundConfig(CLOSED_ROUND, { opensAt: now - 120_000, closesAt: now - 60_000 }),
			[DEADLINE_ROUND]: roundConfig(DEADLINE_ROUND, { opensAt: now - 30_000, closesAt: now - 1 }),
			[PAUSED_ROUND]: roundConfig(PAUSED_ROUND, {
				opensAt: now - 10_000,
				closesAt: now + 20_000,
				paused: true,
			}),
			[RESUME_ROUND]: roundConfig(RESUME_ROUND, { opensAt: now - 10_000, closesAt: now + 20_000 }),
		});
	});
}

export function receiptPayload({
	uid,
	roundId = OPEN_ROUND,
	answerKey = 'r0c0-r0c4',
	receivedAt = SERVER_TIMESTAMP,
	segmentEndsAt,
	originalDurationMs = ORIGINAL_DURATION_MS,
	schema = RECEIPT_SCHEMA,
} = {}) {
	return { uid, roundId, answerKey, schema, receivedAt, segmentEndsAt, originalDurationMs };
}

/** Raw receipt write used only by rules tests (forged payloads, duplicate attempts). */
export function writeReceipt(context, uid, roundId, payload) {
	const base = receiptPath(uid, roundId);
	const flat = {};
	for (const [field, value] of Object.entries(payload)) {
		flat[`${base}/${field}`] = value;
	}
	return context.database().ref('/').update(flat);
}

export function write(context, path, value) {
	return context.database().ref(path).set(value);
}

export async function read(context, path) {
	const snapshot = await context.database().ref(path).once('value');
	return snapshot.val();
}

/** Read a path with rules bypassed, only to verify that forbidden writes stored nothing. */
export async function readAsOwner(testEnv, path) {
	let value;
	await testEnv.withSecurityRulesDisabled(async (context) => {
		value = await read(context, path);
	});
	return value ?? null;
}

export function receiptsFromRound(roundTree) {
	return collectReceipts({ round: roundTree ?? {} });
}

export function scoresFromRound(roundTree) {
	return deriveScores(receiptsFromRound(roundTree));
}

export async function remove(context, path) {
	return context.database().ref(path).remove();
}

export async function setRoundConfig(admin, roundId, changes) {
	const current = await read(admin, `public/config/${roundId}`);
	await write(admin, `public/config/${roundId}`, { ...current, ...changes });
}

/** Read the current public config through the given client context. */
export async function readRoundConfig(context, roundId) {
	return read(context, `public/config/${roundId}`);
}

export function isPermissionDenied(error) {
	return (
		error?.code === 'PERMISSION_DENIED' ||
		error?.code === 'permission-denied' ||
		/permission[_ ]denied/i.test(String(error?.message ?? ''))
	);
}

export function statusOf(result) {
	if (result.status === 'fulfilled') return 'fulfilled';
	return isPermissionDenied(result.reason) ? 'denied' : 'other';
}

export function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
