import test from "node:test";
import assert from "node:assert/strict";
import { answerCells, hintCells, prepareRound, selectionKey, scoreReceipt } from "../src/live/round/model.js";
import { FLAME_FAST_FLICKER_MS, FLAME_MIN_SCALE, FLAME_SLOW_FLICKER_MS, flameState } from "../src/live/round/flame.js";

const letters = Array(144).fill("A");
letters[1] = "F";
letters[0] = "E";
for (const [offset, letter] of [..."CRUZ"].entries()) letters[2 * 12 + 3 + offset * 12] = letter;
const board = {
  size: 12,
  grid: letters.join(""),
  placements: {
    0: { wordId: "target", normalized: "FE", start: { row: 0, col: 1 }, direction: "left" },
    1: { wordId: "other", normalized: "CRUZ", start: { row: 2, col: 3 }, direction: "down" },
  },
};

test("announced target keeps solutions private and freezes the approved grid", () => {
  const prepared = prepareRound({ board, wordId: "target", durationMs: 60_000 });
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.public, { schema: "jla.live.round.v1", grid: board.grid, size: 12, target: "FE", durationMs: 60_000 });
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

test("selection accepts straight and reversed endpoints only within 12×12", () => {
  assert.equal(selectionKey({ row: 0, col: 1 }, { row: 0, col: 0 }), "r0c1-r0c0");
  assert.equal(selectionKey({ row: 0, col: 0 }, { row: 0, col: 1 }), "r0c0-r0c1");
  assert.equal(selectionKey({ row: 1, col: 1 }, { row: 3, col: 3 }), "r1c1-r3c3");
  assert.equal(selectionKey({ row: 1, col: 1 }, { row: 3, col: 2 }), null);
  assert.equal(selectionKey({ row: -1, col: 1 }, { row: 0, col: 0 }), null);
  assert.equal(selectionKey({ row: 0, col: 0 }, { row: 0, col: 12 }), null, "la columna 12 ya está fuera del tablero");
  assert.equal(selectionKey({ row: 0, col: 0 }, { row: 11, col: 11 }), "r0c0-r11c11", "la esquina opuesta sí existe");
});

test("receipt derives bounded score from server time and immutable duration", () => {
  const round = { openedAt: 10_000, durationMs: 60_000 };
  // S18: 100 puntos por entrar en la ventana y hasta 900 más según el tiempo restante.
  assert.deepEqual(scoreReceipt(round, 10_000), { ok: true, remainingMs: 60_000, score: 1000 });
  assert.deepEqual(scoreReceipt(round, 40_000), { ok: true, remainingMs: 30_000, score: 550 });
  assert.deepEqual(scoreReceipt(round, 69_999), { ok: true, remainingMs: 1, score: 100 });
  assert.equal(scoreReceipt(round, 70_000).ok, false);
  assert.equal(scoreReceipt(round, 9_999).ok, false);
  assert.equal(scoreReceipt({ ...round, durationMs: 0 }, 10_000).ok, false);
});

test("la pista de mitad de ronda elige una o dos celdas de la palabra con el azar inyectado", () => {
  const cells = [62, 82, 102, 122];
  // Determinista: el primer azar elige la celda y el segundo la compañera no adyacente.
  assert.deepEqual(hintCells({ cells, random: () => 0 }), [62, 102]);
  assert.deepEqual(hintCells({ cells, random: () => 0.999 }), [82, 122]);
  assert.deepEqual(hintCells({ cells: [10, 30, 50, 70, 90], random: () => 0.5 }), [50, 90], "la segunda celda sale de las que no tocan a la primera");
  assert.deepEqual(hintCells({ cells, random: () => 0 }), hintCells({ cells, random: () => 0 }), "la misma semilla da la misma pista");
});

test("la pista nunca marca celdas adyacentes ni la palabra entera", () => {
  const cells = [62, 82, 102, 122, 142];
  for (let step = 0; step < 40; step += 1) {
    const random = () => ((step * 37) % 100) / 100;
    const hint = hintCells({ cells, random });
    assert.ok(Array.isArray(hint) && hint.length >= 1 && hint.length <= 2, `una o dos celdas: ${JSON.stringify(hint)}`);
    for (const cell of hint) assert.equal(cells.includes(cell), true, "cada celda es de la palabra");
    assert.equal(new Set(hint).size, hint.length, "no repite celdas");
    if (hint.length === 2) {
      const [first, second] = hint.map((cell) => cells.indexOf(cell));
      assert.ok(Math.abs(first - second) >= 2, "las dos celdas están separadas por al menos una letra");
    }
    assert.ok(hint.length < cells.length, "nunca publica la palabra completa");
  }
  // Palabras cortas: una sola celda, nunca la primera y la última juntas.
  for (const short of [[1, 0], [5, 25, 45]]) {
    const hint = hintCells({ cells: short, random: () => 0.999 });
    assert.equal(hint.length, 1, `una sola celda para ${short.length} letras`);
    assert.equal(short.includes(hint[0]), true);
  }
  assert.equal(hintCells({ cells: [7] }), null, "una sola letra no da pista");
  assert.equal(hintCells({ cells: [] }), null);
  assert.equal(hintCells({ cells: null }), null);
  assert.equal(hintCells(), null);
});

test("la solución revelada son sólo las celdas de la palabra anunciada", async () => {
	const { answerCells } = await import("../src/live/round/model.js");
	// Tablero sintético: la palabra ocupa la primera fila y el resto es relleno.
	const grid = "CRUZ" + "X".repeat(140);
	const board = {
		size: 12,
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
	assert.deepEqual(answerCells("r0c0-r3c3"), [0, 13, 26, 39], "las diagonales también valen");
	assert.equal(answerCells("r0c0-r2c3"), null, "una línea torcida no es una solución");
	assert.equal(answerCells("r0c0-r0c0"), null, "un punto no es una palabra");
	assert.equal(answerCells("r0c0-r0c11").length, 12, "una palabra de doce letras ocupa la fila completa");
	assert.equal(answerCells("r0c0-r0c12"), null, "la columna 12 no existe en el tablero de 12 × 12");
	assert.equal(answerCells("no-es-clave"), null);
	assert.equal(answerCells(undefined), null);
	assert.deepEqual(answerCells("r11c11-r11c10"), [143, 142], "también se lee hacia atrás en el borde");
	assert.deepEqual(answerCells("r11c10-r11c11"), [142, 143], "el borde inferior también se lee");
	assert.equal(answerCells("r12c12-r12c13"), null, "la fila 12 está fuera del tablero");
});

test("el fuego encoge y pasa de amarillo a naranja y rojo con el tiempo restante", () => {
  // S22: la llama se calcula sólo con el tiempo que queda de la ronda, sin escribir nada.
  const start = flameState(60_000, 60_000);
  assert.deepEqual(start, {
    remainingMs: 60_000, fraction: 1, stage: "yellow", scale: 1,
    lastFive: false, ended: false, flickerMs: FLAME_SLOW_FLICKER_MS,
  });
  assert.equal(flameState(39_000, 60_000).stage, "orange");
  assert.equal(flameState(24_000, 60_000).stage, "orange");
  assert.equal(flameState(18_000, 60_000).stage, "red");
  const ember = flameState(0, 60_000);
  assert.equal(ember.stage, "ember");
  assert.equal(ember.ended, true);
  assert.equal(ember.lastFive, false, "una brasa apagada ya no parpadea");
  assert.equal(ember.flickerMs, 0);
  assert.equal(ember.scale, FLAME_MIN_SCALE);
  // El tamaño baja con el tiempo restante y nunca sale de su rango.
  const scales = [60_000, 45_000, 30_000, 15_000, 1].map((milliseconds) => flameState(milliseconds, 60_000).scale);
  for (let index = 1; index < scales.length; index += 1) assert.ok(scales[index] < scales[index - 1], `el fuego encoge: ${scales.join(", ")}`);
  assert.ok(scales.every((scale) => scale >= FLAME_MIN_SCALE && scale <= 1), `tamaño acotado: ${scales.join(", ")}`);
  assert.equal(flameState(999_999, 60_000).remainingMs, 60_000, "nunca se pasa de la duración de la ronda");
});

test("el fuego parpadea más rápido en los últimos cinco segundos", () => {
  assert.equal(flameState(30_000, 30_000).lastFive, false);
  assert.equal(flameState(5_001, 30_000).lastFive, false, "el límite son exactamente 5 s");
  assert.equal(flameState(5_000, 30_000).lastFive, true);
  assert.equal(flameState(4_000, 30_000).lastFive, true);
  assert.equal(flameState(4_000, 30_000).flickerMs, FLAME_FAST_FLICKER_MS);
  assert.ok(FLAME_FAST_FLICKER_MS < FLAME_SLOW_FLICKER_MS, "el parpadeo final es más rápido");
  assert.equal(flameState(4_000, 30_000).ended, false);
  assert.equal(flameState(0, 30_000).lastFive, false, "terminado no es «últimos 5 s»");
});

test("sin una duración válida no se dibuja ningún fuego", () => {
  for (const input of [[3_000, 0], [3_000, -1], [Number.NaN, 1_000], ["3", 1_000], [3_000, "1_000"], [3_000, undefined], [undefined, 1_000]]) {
    assert.equal(flameState(...input), null, `entrada inválida: ${JSON.stringify(input)}`);
  }
  assert.equal(flameState(-500, 1_000).remainingMs, 0, "un tiempo negativo se lee como terminado");
});

test("un tablero de 20 × 20 ya no se anuncia como ronda del tablero en vivo", () => {
  const old = { size: 20, grid: "A".repeat(400), placements: { 0: { wordId: "w1", normalized: "CRUZ", direction: "right", start: { row: 0, col: 0 } } } };
  const prepared = prepareRound({ board: old, wordId: "w1", durationMs: 30_000 });
  assert.equal(prepared.ok, false, "S19: la ronda exige 12 × 12");
  assert.equal(prepared.public, undefined);
  assert.equal(prepared.private, undefined);
  const wrongGrid = prepareRound({ board: { ...board, grid: "A".repeat(400) }, wordId: "target", durationMs: 30_000 });
  assert.equal(wrongGrid.ok, false, "144 letras son el único largo aceptado");
});
