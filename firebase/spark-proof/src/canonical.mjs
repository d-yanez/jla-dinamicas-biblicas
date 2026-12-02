// Canonical answer-receipt keys.
//
// A placement is the pair of cells a player selected. Because a player may swipe either
// direction over the same letters, the receipt key is normalized to the lexicographically
// smaller cell first. That gives one immutable path per placement, which is what makes a
// duplicate submission collide with the existing receipt instead of creating a second one.

export const GRID_SIZE = 20;
const CELL_PATTERN = /^r([0-9]|1[0-9])c([0-9]|1[0-9])$/;

export function isCell(cell) {
	return (
		!!cell &&
		typeof cell === 'object' &&
		Number.isInteger(cell.row) &&
		Number.isInteger(cell.col) &&
		cell.row >= 0 &&
		cell.row < GRID_SIZE &&
		cell.col >= 0 &&
		cell.col < GRID_SIZE
	);
}

export function compareCells(a, b) {
	return a.row - b.row || a.col - b.col;
}

export function formatCell(cell) {
	return `r${cell.row}c${cell.col}`;
}

/** Horizontal, vertical or either diagonal slope, with at least two distinct cells. */
export function isAligned(start, end) {
	if (!isCell(start) || !isCell(end)) return false;
	const dr = end.row - start.row;
	const dc = end.col - start.col;
	if (dr === 0 && dc === 0) return false;
	return dr === 0 || dc === 0 || dr * dr === dc * dc;
}

/**
 * Normalize a selected pair of cells into the canonical answer key used by the private
 * solution set and the receipt path. Either swipe orientation yields the same key.
 */
export function canonicalPlacement(start, end) {
	if (!isAligned(start, end)) {
		return { ok: false, error: 'La selección debe ser un par de celdas distintas, dentro de la cuadrícula y alineadas.' };
	}
	const [first, second] = compareCells(start, end) <= 0 ? [start, end] : [end, start];
	return {
		ok: true,
		answerKey: `${formatCell(first)}-${formatCell(second)}`,
		start: { row: first.row, col: first.col },
		end: { row: second.row, col: second.col },
	};
}

export function parseAnswerKey(key) {
	if (typeof key !== 'string') return { ok: false, error: 'La clave de respuesta debe ser texto.' };
	const parts = key.split('-');
	if (parts.length !== 2) return { ok: false, error: 'La clave de respuesta debe tener exactamente dos celdas.' };
	const [first, second] = parts.map((part) => CELL_PATTERN.exec(part));
	if (!first || !second) return { ok: false, error: 'La clave de respuesta no tiene el formato rFilaCColumna-rFilaCColumna.' };
	const start = { row: Number(first[1]), col: Number(first[2]) };
	const end = { row: Number(second[1]), col: Number(second[2]) };
	if (!isAligned(start, end)) return { ok: false, error: 'Las celdas de la clave no están alineadas.' };
	if (compareCells(start, end) > 0) return { ok: false, error: 'La clave de respuesta no está normalizada.' };
	return { ok: true, start, end };
}
