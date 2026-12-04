// S26: selección del jugador. El jugador elige y deselecciona celdas en el orden que quiera y
// nada se envía hasta «Confirmar»; este módulo puro decide si el conjunto elegido es exactamente
// una línea recta contigua (horizontal, vertical o diagonal) y devuelve sus extremos. No toca el
// DOM ni la red: el servidor sigue validando la respuesta por su cuenta.
import { LIVE_BOARD_SIZE } from "../../core/sopa-live-setup.js";

/** Mensaje exacto que la interfaz muestra cuando la selección no es una línea (S26). */
export const SELECTION_NOT_A_LINE = "Las letras elegidas no forman una línea recta.";

function pointOf(index, size) {
	if (!Number.isInteger(index) || index < 0 || index >= size * size) return null;
	return { row: Math.floor(index / size), col: index % size };
}

/**
 * Celdas contiguas entre dos extremos de una misma línea recta, en orden, o `null` si los
 * puntos no están alineados. Lo usa la interfaz para pintar el arrastre.
 */
export function lineCells(start, end, size = LIVE_BOARD_SIZE) {
	const from = pointOf(Number(start), size) ?? (Number.isInteger(start?.row) ? start : null);
	const to = pointOf(Number(end), size) ?? (Number.isInteger(end?.row) ? end : null);
	if (!from || !to) return null;
	const dr = to.row - from.row;
	const dc = to.col - from.col;
	if (dr === 0 && dc === 0) return [from.row * size + from.col];
	if (dr !== 0 && dc !== 0 && Math.abs(dr) !== Math.abs(dc)) return null;
	const rowStep = Math.sign(dr);
	const colStep = Math.sign(dc);
	const length = Math.max(Math.abs(dr), Math.abs(dc));
	return Array.from({ length: length + 1 }, (_, step) => (from.row + rowStep * step) * size + from.col + colStep * step);
}

/**
 * S30: lo que el arrastre muestra. Suma la línea entre los dos extremos a lo que el jugador ya
 * tenía elegido, sin borrar nada ni tocar el arreglo original; devuelve `null` cuando el extremo
 * no forma una línea recta con el inicial (o queda fuera del tablero), así la interfaz conserva
 * la vista previa anterior en lugar de vaciar la selección.
 */
export function dragSelection(base, from, to, size = LIVE_BOARD_SIZE) {
	const line = lineCells(from, to, size);
	if (!line) return null;
	const next = new Set(Array.isArray(base) ? base : []);
	for (const index of line) next.add(index);
	return [...next];
}

/**
 * S26: `{ ok: true, start, end }` si las celdas elegidas son exactamente una línea recta
 * contigua; si no, el error que se muestra y nada que enviar. Una sola celda nunca es una
 * línea, y las celdas repetidas cuentan una vez (deseleccionar no puede duplicar nada).
 */
export function lineFromCells(cells, size = LIVE_BOARD_SIZE) {
	if (!Array.isArray(cells)) return { ok: false, error: SELECTION_NOT_A_LINE };
	if (!Number.isInteger(size) || size < 2) return { ok: false, error: SELECTION_NOT_A_LINE };
	const points = [];
	const seen = new Set();
	for (const index of cells) {
		const point = pointOf(index, size);
		if (!point) return { ok: false, error: SELECTION_NOT_A_LINE };
		const inside = point.row * size + point.col;
		if (seen.has(inside)) continue;
		seen.add(inside);
		points.push(point);
	}
	if (points.length < 2) return { ok: false, error: SELECTION_NOT_A_LINE };
	// El extremo de arriba es el comienzo y el de abajo el final: con una fila, el de la
	// izquierda; así el resultado no depende del orden en que se tocaron las letras.
	const ordered = [...points].sort((left, right) => left.row - right.row || left.col - right.col);
	const start = ordered[0];
	const end = ordered.at(-1);
	const expected = lineCells(start.row * size + start.col, end.row * size + end.col, size);
	if (!expected || expected.length !== points.length) return { ok: false, error: SELECTION_NOT_A_LINE };
	if (!expected.every((index) => seen.has(index))) return { ok: false, error: SELECTION_NOT_A_LINE };
	return { ok: true, start: { row: start.row, col: start.col }, end: { row: end.row, col: end.col } };
}
