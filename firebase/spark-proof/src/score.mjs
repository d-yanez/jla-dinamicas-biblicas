// Pure scoring over immutable, server-verified receipts.
//
// The original rule is: a correct answer is worth 500 base points plus up to 500 speed
// points, maximum 1000 per round, with only one correct answer counted per player and
// round. The receipt freezes the server-issued acceptance time together with the round
// segment end and the original duration that were current at acceptance, so a score is
// a pure function of trusted receipt fields:
//
//   points = 500 + round(500 * clamp(segmentEndsAt - receivedAt, 0, originalDurationMs) / originalDurationMs)
//
// Nothing here reads a mutable config or a client-estimated clock, so pause/resume,
// deadline changes or later config edits cannot rewrite a historical score.

export const RECEIPT_SCHEMA = 'jla.receipt.v2';
export const BASE_POINTS = 500;
export const MAX_BONUS_POINTS = 500;
export const MAX_DURATION_MS = 86_400_000;

function fail(message) {
	throw new TypeError(message);
}

export function assertReceipt(receipt) {
	if (!receipt || typeof receipt !== 'object') fail('Cada comprobante debe ser un objeto.');
	if (receipt.schema !== RECEIPT_SCHEMA) fail(`El comprobante debe tener schema ${RECEIPT_SCHEMA}.`);
	if (typeof receipt.uid !== 'string' || receipt.uid.length === 0) fail('Cada comprobante necesita un uid.');
	if (typeof receipt.roundId !== 'string' || receipt.roundId.length === 0) fail('Cada comprobante necesita un roundId.');
	if (typeof receipt.answerKey !== 'string' || receipt.answerKey.length === 0) {
		fail('Cada comprobante necesita una clave de respuesta.');
	}
	if (!Number.isFinite(receipt.receivedAt)) fail('Cada comprobante necesita un receivedAt numérico del servidor.');
	if (!Number.isFinite(receipt.segmentEndsAt)) fail('Cada comprobante necesita un segmentEndsAt numérico.');
	if (
		!Number.isInteger(receipt.originalDurationMs) ||
		receipt.originalDurationMs <= 0 ||
		receipt.originalDurationMs > MAX_DURATION_MS
	) {
		fail('La duración original congelada debe ser un entero positivo de milisegundos.');
	}
	return receipt;
}

/** Remaining active milliseconds at acceptance, clamped to the frozen round duration. */
export function remainingMs(receipt) {
	assertReceipt(receipt);
	const remaining = receipt.segmentEndsAt - receipt.receivedAt;
	return Math.min(Math.max(remaining, 0), receipt.originalDurationMs);
}

/** 500 base + up to 500 speed points, always an integer in 500..1000. */
export function scoreReceipt(receipt) {
	const duration = assertReceipt(receipt).originalDurationMs;
	return BASE_POINTS + Math.round((MAX_BONUS_POINTS * remainingMs(receipt)) / duration);
}

/**
 * Derive a deterministic ranking from receipts alone. Only the earliest receipt per
 * (round, uid) counts, which enforces "una sola respuesta correcta contabilizada por
 * jugador y ronda" even if stray duplicate data ever existed.
 */
export function deriveScores(receipts) {
	if (!Array.isArray(receipts)) fail('Los comprobantes deben ser una lista.');

	const counted = new Map();
	for (const receipt of receipts) {
		assertReceipt(receipt);
		const identity = `${receipt.roundId}\u0000${receipt.uid}`;
		const current = counted.get(identity);
		if (!current || receipt.receivedAt < current.receivedAt) counted.set(identity, receipt);
	}

	const byUid = new Map();
	for (const receipt of counted.values()) {
		const entry = byUid.get(receipt.uid) ?? {
			uid: receipt.uid,
			points: 0,
			receiptCount: 0,
			firstReceivedAt: receipt.receivedAt,
			lastReceivedAt: receipt.receivedAt,
		};
		entry.points += scoreReceipt(receipt);
		entry.receiptCount += 1;
		entry.firstReceivedAt = Math.min(entry.firstReceivedAt, receipt.receivedAt);
		entry.lastReceivedAt = Math.max(entry.lastReceivedAt, receipt.receivedAt);
		byUid.set(receipt.uid, entry);
	}

	return [...byUid.values()].sort(
		(a, b) =>
			b.points - a.points ||
			a.firstReceivedAt - b.firstReceivedAt ||
			(a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0),
	);
}

/**
 * Flatten a receipts tree for deriveScores. Any subtree works (all rounds, one round,
 * one player or one receipt); a receipt is recognized by its uid/roundId/answerKey
 * fields, so the caller never has to know the tree depth.
 */
export function collectReceipts(tree) {
	if (tree == null) return [];
	if (typeof tree !== 'object') fail('El árbol de comprobantes debe ser un objeto.');
	const receipts = [];
	const visit = (node) => {
		if (node == null || typeof node !== 'object') return;
		if (typeof node.uid === 'string' && typeof node.roundId === 'string' && typeof node.answerKey === 'string') {
			receipts.push(node);
			return;
		}
		for (const value of Object.values(node)) visit(value);
	};
	visit(tree);
	return receipts;
}
