// S26: la selección del jugador es un conjunto de celdas y sólo se envía cuando forma una
// línea recta contigua. `lineFromCells` es pura: recibe celdas del tablero y devuelve los
// extremos de la línea o el error que la interfaz muestra tal cual. El orden de los toques no
// cambia el resultado, porque el jugador elige y deselecciona en cualquier orden.
import assert from "node:assert/strict";
import { test } from "node:test";

import { SELECTION_NOT_A_LINE, dragSelection, lineFromCells } from "../src/live/round/selection.js";

const SIZE = 12;
const cell = (row, col) => row * SIZE + col;

/** Celdas del tablero entre dos extremos, en orden, para armar las selecciones de la prueba. */
function line(start, end) {
	const dr = Math.sign(end.row - start.row);
	const dc = Math.sign(end.col - start.col);
	const length = Math.max(Math.abs(end.row - start.row), Math.abs(end.col - start.col));
	return Array.from({ length: length + 1 }, (_, step) => cell(start.row + dr * step, start.col + dc * step));
}

function accepted(cells, expectedStart, expectedEnd) {
	const result = lineFromCells(cells, SIZE);
	assert.equal(result.ok, true, `la selección ${cells.join(",")} es una línea`);
	assert.deepEqual(result.start, expectedStart);
	assert.deepEqual(result.end, expectedEnd);
}

function rejected(cells) {
	const result = lineFromCells(cells, SIZE);
	assert.equal(result.ok, false, `la selección ${JSON.stringify(cells)} no es una línea`);
	assert.equal(result.error, SELECTION_NOT_A_LINE);
	assert.equal(result.start, undefined, "una selección rechazada no tiene extremos");
}

test("acepta una línea recta en las ocho direcciones con los extremos ordenados", () => {
	const center = { row: 5, col: 5 };
	const far = { row: 8, col: 8 };
	// Las ocho direcciones desde el centro: los dos sentidos de cada eje.
	const endpoints = [
		{ row: 5, col: 9, axis: { dr: 0, dc: 1 } },
		{ row: 5, col: 1, axis: { dr: 0, dc: -1 } },
		{ row: 9, col: 5, axis: { dr: 1, dc: 0 } },
		{ row: 1, col: 5, axis: { dr: -1, dc: 0 } },
		{ row: 9, col: 9, axis: { dr: 1, dc: 1 } },
		{ row: 1, col: 1, axis: { dr: -1, dc: -1 } },
		{ row: 9, col: 1, axis: { dr: 1, dc: -1 } },
		{ row: 1, col: 9, axis: { dr: -1, dc: 1 } },
	];
	assert.equal(endpoints.length, 8);
	for (const { row, col } of endpoints) {
		const to = { row, col };
		const cells = line(center, to);
		// Los extremos que devuelve el helper son el de arriba (y, en una fila, el de la
		// izquierda) como comienzo, y el de abajo como final.
		const ordered = [center, to].sort((left, right) => left.row - right.row || left.col - right.col);
		accepted(cells, ordered[0], ordered[1]);
	}
	assert.deepEqual(line({ row: 5, col: 5 }, far), [65, 78, 91, 104], "la diagonal baja una fila y una columna por paso");
});

test("el orden de los toques no cambia la línea", () => {
	const start = { row: 2, col: 3 };
	const end = { row: 2, col: 7 };
	const cells = line(start, end);
	accepted(cells, start, end);
	accepted([...cells].reverse(), start, end);
	accepted([cells[2], cells[0], cells[4], cells[1], cells[3]], start, end);
	assert.deepEqual(lineFromCells([cell(0, 11), cell(0, 8), cell(0, 10), cell(0, 9)], SIZE).start, { row: 0, col: 8 }, "también de derecha a izquierda");
});

test("un hueco o una forma doblada no son una línea recta", () => {
	const straight = line({ row: 1, col: 1 }, { row: 1, col: 4 });
	assert.equal(straight.length, 4);
	rejected([straight[0], straight[1], straight[3]]); // hueco en el medio
	rejected([straight[0], straight[2], straight[3]]);
	rejected([cell(1, 1), cell(1, 2), cell(2, 1)]); // forma de L
	rejected([cell(1, 1), cell(2, 2), cell(3, 1)]); // dos diagonales distintas
	rejected([cell(0, 0), cell(1, 1), cell(2, 2), cell(3, 3), cell(4, 4), cell(6, 6)]); // salto en la diagonal
	rejected([cell(0, 0), cell(0, 1), cell(1, 1)]); // codo
	rejected([cell(5, 0), cell(5, 1), cell(5, 2), cell(4, 2)]); // se dobla al final
});

test("una sola celda no es una línea, ni siquiera repetida", () => {
	rejected([cell(4, 4)]);
	rejected([cell(4, 4), cell(4, 4)]);
	rejected([cell(4, 4), cell(4, 4), cell(4, 4)]);
	rejected([]);
	const withDuplicates = [cell(0, 0), cell(0, 1), cell(0, 1), cell(0, 2)];
	accepted(withDuplicates, { row: 0, col: 0 }, { row: 0, col: 2 });
});

test("una línea completa del tablero es válida y los límites del tablero también", () => {
	const wholeRow = Array.from({ length: SIZE }, (_, col) => cell(0, col));
	accepted(wholeRow, { row: 0, col: 0 }, { row: 0, col: 11 });
	const wholeColumn = Array.from({ length: SIZE }, (_, row) => cell(row, 11));
	accepted(wholeColumn, { row: 0, col: 11 }, { row: 11, col: 11 });
	accepted(line({ row: 0, col: 0 }, { row: 11, col: 11 }), { row: 0, col: 0 }, { row: 11, col: 11 });
	rejected([cell(0, 0), cell(11, 11)]); // dos esquinas: falta todo el medio
	accepted([cell(10, 0), cell(11, 0)], { row: 10, col: 0 }, { row: 11, col: 0 });
});

test("celdas fuera del tablero o valores que no son celdas se rechazan", () => {
	rejected([-1, 0]);
	rejected([0, 144]);
	rejected([0, 1.5]);
	rejected([0, "1"]);
	rejected([0, null]);
	rejected([0, undefined]);
	rejected("no es una lista");
	rejected(null);
	// Con un tablero más chico la misma celda queda fuera: el tamaño lo decide quien llama.
	assert.equal(lineFromCells([cell(0, 0), cell(0, 1)], 12).ok, true);
	assert.equal(lineFromCells([cell(0, 0), cell(0, 1)], 8).ok, true, "la fila 0 existe en 8x8");
	assert.equal(lineFromCells([cell(11, 0), cell(11, 1)], 8).ok, false, "la fila 11 no existe en 8x8");
});

// S30: arrastrar nunca bloquea ni borra lo que el jugador ya eligió. El arrastre suma su línea a
// la selección previa, cualquier letra (sea o no de la palabra) se puede elegir y un extremo que
// no está alineado devuelve `null` para que la interfaz conserve lo que ya mostraba.
test("el arrastre suma su línea a la selección previa sin borrarla", () => {
	const before = [cell(5, 5), cell(9, 0)];
	assert.deepEqual(new Set(dragSelection(before, cell(0, 0), cell(0, 3), SIZE)), new Set([...before, ...line({ row: 0, col: 0 }, { row: 0, col: 3 })]));
	assert.deepEqual(new Set(dragSelection([], cell(4, 4), cell(1, 1), SIZE)), new Set(line({ row: 4, col: 4 }, { row: 1, col: 1 })), "diagonal hacia arriba");
	assert.deepEqual(dragSelection([], cell(2, 2), cell(2, 2), SIZE), [cell(2, 2)], "volver a la letra inicial deja sólo esa letra elegida");
	assert.deepEqual(new Set(dragSelection([cell(0, 1)], cell(0, 0), cell(0, 2), SIZE)), new Set(line({ row: 0, col: 0 }, { row: 0, col: 2 })), "las celdas repetidas cuentan una vez");
	assert.equal(dragSelection(before, cell(0, 0), cell(1, 2), SIZE), null, "un extremo no alineado no cambia nada");
	assert.equal(dragSelection(before, cell(0, 0), SIZE * SIZE, SIZE), null, "fuera del tablero no cambia nada");
	assert.deepEqual(before, [cell(5, 5), cell(9, 0)], "la selección previa no se modifica");
});
