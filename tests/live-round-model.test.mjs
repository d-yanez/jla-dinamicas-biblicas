import test from "node:test";
import assert from "node:assert/strict";
import { prepareRound, selectionKey, scoreReceipt } from "../src/live/round/model.js";

const letters = Array(400).fill("A");
letters[1] = "F";
letters[0] = "E";
for (const [offset, letter] of [..."CRUZ"].entries()) letters[2 * 20 + 3 + offset * 20] = letter;
const board = {
  size: 20,
  grid: letters.join(""),
  placements: {
    0: { wordId: "target", normalized: "FE", start: { row: 0, col: 1 }, direction: "left" },
    1: { wordId: "other", normalized: "CRUZ", start: { row: 2, col: 3 }, direction: "down" },
  },
};

test("announced target keeps solutions private and freezes the approved grid", () => {
  const prepared = prepareRound({ board, wordId: "target", durationMs: 60_000 });
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.public, { schema: "jla.live.round.v1", grid: board.grid, size: 20, target: "FE", durationMs: 60_000 });
  assert.deepEqual(prepared.private.answerKeys, ["r0c1-r0c0", "r0c0-r0c1"]);
  assert.equal(JSON.stringify(prepared.public).includes("placements"), false);
  assert.equal(JSON.stringify(prepared.public).includes("wordId"), false);
  assert.equal(JSON.stringify(prepared.public).includes("seed"), false);
});

test("invalid target or duration is rejected without a publishable payload", () => {
  for (const input of [{ wordId: "other", durationMs: 0 }, { wordId: "missing", durationMs: 60_000 }, { wordId: "target", durationMs: 60.5 }]) {
    const result = prepareRound({ board, ...input });
    assert.equal(result.ok, false);
    assert.equal(result.public, undefined);
    assert.equal(result.private, undefined);
  }
  const oneLetter = prepareRound({ board: { ...board, placements: { single: { wordId: "single", normalized: "A", start: { row: 0, col: 5 }, direction: "right" } } }, wordId: "single" });
  assert.equal(oneLetter.ok, false);
  assert.equal(oneLetter.public, undefined);
});

test("selection accepts straight and reversed endpoints only within 20×20", () => {
  assert.equal(selectionKey({ row: 0, col: 1 }, { row: 0, col: 0 }), "r0c1-r0c0");
  assert.equal(selectionKey({ row: 0, col: 0 }, { row: 0, col: 1 }), "r0c0-r0c1");
  assert.equal(selectionKey({ row: 1, col: 1 }, { row: 3, col: 3 }), "r1c1-r3c3");
  assert.equal(selectionKey({ row: 1, col: 1 }, { row: 3, col: 2 }), null);
  assert.equal(selectionKey({ row: -1, col: 1 }, { row: 0, col: 0 }), null);
});

test("receipt derives bounded score from server time and immutable duration", () => {
  const round = { openedAt: 10_000, durationMs: 60_000 };
  assert.deepEqual(scoreReceipt(round, 10_000), { ok: true, remainingMs: 60_000, score: 1000 });
  assert.deepEqual(scoreReceipt(round, 40_000), { ok: true, remainingMs: 30_000, score: 750 });
  assert.deepEqual(scoreReceipt(round, 69_999), { ok: true, remainingMs: 1, score: 500 });
  assert.equal(scoreReceipt(round, 70_000).ok, false);
  assert.equal(scoreReceipt(round, 9_999).ok, false);
  assert.equal(scoreReceipt({ ...round, durationMs: 0 }, 10_000).ok, false);
});

test("la solución revelada son sólo las celdas de la palabra anunciada", async () => {
	const { answerCells } = await import("../src/live/round/model.js");
	// Tablero sintético: la palabra ocupa la primera fila y el resto es relleno.
	const grid = "CRUZ" + "X".repeat(396);
	const board = {
		size: 20,
		grid,
		placements: { 0: { wordId: "w1", normalized: "CRUZ", direction: "right", start: { row: 0, col: 0 } } },
	};
	const prepared = prepareRound({ board, wordId: "w1", durationMs: 30_000 });
	assert.equal(prepared.ok, true);
	const orientations = new Map();
	for (const key of prepared.private.answerKeys) {
		const cells = answerCells(key);
		orientations.set(key, cells);
		assert.deepEqual([...cells].sort((left, right) => left - right), [0, 1, 2, 3], `la clave ${key} marca la palabra completa`);
		assert.equal(cells.map((index) => grid[index]).sort().join(""), [...prepared.public.target].sort().join(""), "las celdas dicen la palabra");
	}
	assert.notDeepEqual(orientations.get(prepared.private.answerKeys[0]), orientations.get(prepared.private.answerKeys[1]), "cada orientación conserva su orden");
	assert.equal(answerCells(prepared.private.answerKeys[0]).includes(4), false, "no marca celdas de otras palabras");
	assert.deepEqual(answerCells("r0c3-r0c0"), [3, 2, 1, 0], "la orientación inversa se conserva");
	assert.deepEqual(answerCells("r0c0-r3c3"), [0, 21, 42, 63], "las diagonales también valen");
	assert.equal(answerCells("r0c0-r2c3"), null, "una línea torcida no es una solución");
	assert.equal(answerCells("r0c0-r0c0"), null, "un punto no es una palabra");
	assert.equal(answerCells("r0c0-r0c19").length, 20, "una palabra de veinte letras ocupa la fila completa");
	assert.equal(answerCells("no-es-clave"), null);
	assert.equal(answerCells(undefined), null);
	assert.deepEqual(answerCells("r19c19-r19c18"), [399, 398], "también se lee hacia atrás en el borde");
	assert.deepEqual(answerCells("r19c18-r19c19"), [398, 399], "el borde inferior también se lee");
});
