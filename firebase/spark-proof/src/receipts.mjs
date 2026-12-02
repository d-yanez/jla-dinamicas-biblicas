// Client-side idempotent receipt submission.
//
// Security is enforced by the database rules; this helper only gives the app a safe
// retry contract. A duplicate submission returns the already stored receipt instead of
// rewriting it, so a reconnect or a double tap can never mutate progress or score.

import { canonicalPlacement } from './canonical.mjs';
import { RECEIPT_SCHEMA } from './score.mjs';

export const SERVER_TIMESTAMP = Object.freeze({ '.sv': 'timestamp' });

export function receiptPath(uid, roundId) {
	return `receipts/${roundId}/${uid}`;
}

export function receiptPayload({ uid, roundId, answerKey, config }) {
	return {
		uid,
		roundId,
		answerKey,
		schema: RECEIPT_SCHEMA,
		receivedAt: SERVER_TIMESTAMP,
		segmentEndsAt: config.closesAt,
		originalDurationMs: config.originalDurationMs,
	};
}

function flattenReceipt(uid, roundId, payload) {
	const base = receiptPath(uid, roundId);
	const flat = {};
	for (const [field, value] of Object.entries(payload)) {
		flat[`${base}/${field}`] = value;
	}
	return flat;
}

export async function readReceipt(db, uid, roundId) {
	const snapshot = await db.ref(receiptPath(uid, roundId)).once('value');
	return snapshot.val();
}

function isPermissionDenied(error) {
	return (
		error?.code === 'PERMISSION_DENIED' ||
		error?.code === 'permission-denied' ||
		/permission[_ ]denied/i.test(String(error?.message ?? ''))
	);
}

function describeExisting(receipt, answerKey) {
	return {
		created: false,
		duplicate: receipt.answerKey === answerKey,
		alreadyAnswered: true,
		receipt,
	};
}

/**
 * Submit one canonical placement for a round. Returns:
 *   { created: true,  duplicate: false, alreadyAnswered: false, receipt }
 *   { created: false, duplicate: true,  alreadyAnswered: true,  receipt }  // identical retry
 *   { created: false, duplicate: false, alreadyAnswered: true,  receipt }  // another answer already counted
 *
 * Denials that are not explained by an existing receipt (paused, closed, unknown
 * placement, invalid payload) are rethrown untouched.
 */
export async function submitReceipt(db, { uid, roundId, start, end, config }) {
	if (!config || !Number.isFinite(config.closesAt) || !Number.isInteger(config.originalDurationMs)) {
		throw new TypeError('submitReceipt necesita la configuración pública vigente de la ronda.');
	}
	const placement = canonicalPlacement(start, end);
	if (!placement.ok) throw new TypeError(placement.error);
	const answerKey = placement.answerKey;

	const existing = await readReceipt(db, uid, roundId);
	if (existing) return describeExisting(existing, answerKey);

	try {
		await db.ref('/').update(flattenReceipt(uid, roundId, receiptPayload({ uid, roundId, answerKey, config })));
	} catch (error) {
		if (!isPermissionDenied(error)) throw error;
		// A concurrent duplicate or a reconnect may have created the receipt first.
		const stored = await readReceipt(db, uid, roundId);
		if (!stored) throw error;
		return describeExisting(stored, answerKey);
	}

	const stored = await readReceipt(db, uid, roundId);
	return { created: true, duplicate: false, alreadyAnswered: false, receipt: stored };
}
