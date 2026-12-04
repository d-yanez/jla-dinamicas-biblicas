import assert from "node:assert/strict";
import { test } from "node:test";

import {
	DEFAULT_LIVE_WORDS,
	LIVE_BOARD_SIZE,
	LIVE_DIFFICULTIES,
	LIVE_MAX_WORD_LENGTH,
	PREVIEW_COUNT,
	approveLivePreview,
	changeLiveDifficulty,
	createDefaultSetup,
	directionsForDifficulty,
	editLiveWord,
	generateLivePreviews,
	generatorWords,
	restoreLiveSetup,
	selectLivePreview,
	serializeLiveSetup,
	validateLiveWords,
} from "../src/core/sopa-live-setup.js";
import { DIRECTIONS, generateVariant } from "../src/core/sopa.js";
import { normalizeWord } from "../src/core/letters.js";

function generated(level = "facil") {
	const setup = changeLiveDifficulty(createDefaultSetup(), level);
	const result = generateLivePreviews(setup);
	assert.equal(result.ok, true, result.ok ? "" : result.error);
	return result.state;
}

test("la configuración inicial trae las diez palabras de S20, en su orden, y todas son editables", () => {
	const setup = createDefaultSetup();
	assert.deepEqual(setup.words.map((word) => word.text), [
		"LUCAS",
		"ISAIAS",
		"GRACIA",
		"JUICIO",
		"URGENCIA",
		"COMA",
		"PREDICAR",
		"MENSAJE",
		"TIEMPO",
		"PAUSA",
	]);
	assert.equal(LIVE_BOARD_SIZE, 12, "S19: el tablero en vivo es de 12 × 12");
	assert.equal(LIVE_MAX_WORD_LENGTH, 12, "S19: las palabras entran en 12 letras");
	assert.ok(DEFAULT_LIVE_WORDS.every((text) => normalizeWord(text).length <= LIVE_MAX_WORD_LENGTH), "las diez de S20 entran en 12 letras");
	assert.deepEqual(DEFAULT_LIVE_WORDS.length, 10);
	assert.equal(validateLiveWords(setup.words).ok, true, "las diez palabras por defecto son válidas");

	const ids = setup.words.map((word) => word.id);
	assert.equal(new Set(ids).size, 10, "cada palabra tiene un identificador propio");
	assert.equal(setup.difficulty, "facil");
	assert.deepEqual(setup.previews, []);
	assert.equal(setup.selectedVariantId, "");
	assert.equal(setup.approvedVariantId, "");

	let state = setup;
	setup.words.forEach((_, index) => {
		state = editLiveWord(state, index, `NUEVA${"ABCDEFGHIJ"[index]}`);
	});
	assert.deepEqual(
		state.words.map((word) => word.text),
		Array.from({ length: 10 }, (_, index) => `NUEVA${"ABCDEFGHIJ"[index]}`),
		"las diez se pueden reemplazar",
	);
	assert.deepEqual(state.words.map((word) => word.id), ids, "editar no cambia los identificadores");
});

test("editar no reutiliza una forma normalizada vieja", () => {
	// The UI used to keep a cached `normalized`; a stale cache made the generator place
	// the previous word. Only the current text travels to the engine.
	const setup = createDefaultSetup();
	const staleWord = { id: setup.words[0].id, text: "Oración", normalized: "AYUNO" };
	const words = [staleWord, ...setup.words.slice(1)];
	assert.deepEqual(generatorWords(words)[0], { id: staleWord.id, text: "Oración" });

	const result = generateLivePreviews({ ...setup, words });
	assert.equal(result.ok, true, result.ok ? "" : result.error);
	for (const variant of result.state.previews) {
		assert.ok(variant.placements.some((placement) => placement.normalized === "ORACION"), "debe ubicar ORACION");
		assert.ok(!variant.placements.some((placement) => placement.normalized === "AYUNO"), "no debe ubicar AYUNO");
	}
});

test("las palabras se validan: vacía, con signos, larga y repetida normalizada", () => {
	const setup = createDefaultSetup();
	const withText = (index, text) => setup.words.map((word, position) => (position === index ? { ...word, text } : word));

	const blank = validateLiveWords(withText(2, "   "));
	assert.equal(blank.ok, false);
	assert.deepEqual(blank.errors.map((error) => error.index), [2]);
	assert.match(blank.errors[0].message, /vacía/u);

	const punctuation = validateLiveWords(withText(0, "Fe!"));
	assert.equal(punctuation.ok, false);
	assert.equal(punctuation.errors[0].index, 0);
	assert.match(punctuation.errors[0].message, /letras/u);

	const tooLong = validateLiveWords(withText(0, "A".repeat(13)));
	assert.equal(tooLong.ok, false);
	assert.equal(tooLong.errors[0].message, "La palabra 1 supera las 12 letras.", "S19: el mensaje nombra el tope de 12 letras");
	const boundary = validateLiveWords(withText(0, "A".repeat(12)));
	assert.equal(boundary.ok, true, "doce letras entran en el tablero de 12 × 12");

	const duplicated = validateLiveWords(withText(1, "lucas"));
	assert.equal(duplicated.ok, false);
	assert.equal(duplicated.errors[0].index, 1);
	assert.match(duplicated.errors[0].message, /LUCAS/u);

	const wrongCount = validateLiveWords(setup.words.slice(0, 9));
	assert.equal(wrongCount.ok, false);
	assert.match(wrongCount.errors[0].message, /exactamente 10/u);
});

test("vaciar un campo descarta la cuadrícula anterior y no genera con datos viejos", () => {
	const withPreviews = generated();
	const approved = approveLivePreview(withPreviews, withPreviews.previews[0].id);
	assert.equal(approved.ok, true);

	const cleared = editLiveWord(approved.state, 0, "");
	assert.deepEqual(cleared.previews, [], "la cuadrícula vieja no queda disponible");
	assert.equal(cleared.approvedVariantId, "", "la aprobación se retira");
	assert.equal(cleared.selectedVariantId, "");

	const validation = validateLiveWords(cleared.words);
	assert.equal(validation.ok, false);
	assert.equal(validation.errors[0].index, 0);

	const attempt = generateLivePreviews(cleared);
	assert.equal(attempt.ok, false, "no se puede generar con un campo vacío");
	assert.equal(attempt.state, undefined, "un intento inválido no adopta nada");
	assert.match(attempt.error, /vacía/u);
});

test("cambiar una palabra o la dificultad descarta variantes y aprobación", () => {
	const withPreviews = generated();
	const approved = approveLivePreview(withPreviews, withPreviews.previews[1].id);
	assert.equal(approved.ok, true);

	const edited = editLiveWord(approved.state, 3, "AMOR");
	assert.deepEqual(edited.previews, []);
	assert.equal(edited.selectedVariantId, "");
	assert.equal(edited.approvedVariantId, "");
	assert.equal(edited.words[3].text, "AMOR");

	const releveled = changeLiveDifficulty(approved.state, "dificil");
	assert.deepEqual(releveled.previews, []);
	assert.equal(releveled.approvedVariantId, "");
	assert.equal(releveled.difficulty, "dificil");

	assert.equal(changeLiveDifficulty(approved.state, "imposible"), approved.state, "un nivel desconocido no cambia nada");
	assert.equal(editLiveWord(approved.state, 0, approved.state.words[0].text), approved.state, "sin cambio de texto no se descarta nada");
});

test("cada dificultad declara direcciones explícitas y las variantes las respetan", () => {
	assert.deepEqual(directionsForDifficulty("facil").map((direction) => direction.id), ["right", "down"]);
	assert.deepEqual(directionsForDifficulty("medio").map((direction) => direction.id), ["right", "down", "down-right", "down-left"]);
	assert.deepEqual(directionsForDifficulty("dificil").map((direction) => direction.id), DIRECTIONS.map((direction) => direction.id));
	assert.deepEqual(directionsForDifficulty("dificil").length, 8);
	assert.equal(directionsForDifficulty("otro"), undefined);
	for (const level of LIVE_DIFFICULTIES) {
		assert.match(level.label, /\S/u);
		assert.match(level.arrows, /[→←↓↑↘↙↗↖]/u, `${level.id} debe mostrar flechas`);
		assert.match(level.description, /\S/u);
	}

	for (const level of LIVE_DIFFICULTIES) {
		const setup = changeLiveDifficulty(createDefaultSetup(), level.id);
		const result = generateLivePreviews(setup);
		assert.equal(result.ok, true, result.ok ? "" : result.error);
		assert.equal(result.state.previews.length, PREVIEW_COUNT);
		const allowed = new Set(directionsForDifficulty(level.id).map((direction) => direction.id));
		for (const variant of result.state.previews) {
			for (const placement of variant.placements) {
				assert.ok(allowed.has(placement.direction), `${level.id}: dirección no permitida ${placement.direction}`);
			}
		}
	}
});

test("se generan tres variantes distintas y solo se adoptan si las tres salen bien", () => {
	const setup = createDefaultSetup();
	const calls = [];
	const generatedThree = generateLivePreviews(setup, {
		generate: (args) => {
			calls.push(args);
			return generateVariant(args);
		},
	});
	assert.equal(generatedThree.ok, true, generatedThree.ok ? "" : generatedThree.error);
	assert.equal(calls.length, PREVIEW_COUNT);
	assert.equal(new Set(generatedThree.state.previews.map((variant) => variant.grid)).size, 3, "las tres son distintas");
	assert.equal(generatedThree.state.selectedVariantId, generatedThree.state.previews[0].id);
	assert.equal(generatedThree.state.approvedVariantId, "");
	assert.equal(setup.previews.length, 0, "la configuración anterior no se muta");

	let call = 0;
	const failing = generateLivePreviews(setup, {
		generate: (args) => {
			call += 1;
			return call === 2 ? { ok: false, error: "No entran las palabras." } : generateVariant(args);
		},
	});
	assert.equal(failing.ok, false, "si una falla no se adopta ninguna");
	assert.equal(failing.state, undefined);
	assert.match(failing.error, /No entran/u);

	const repeated = generateVariant({ words: generatorWords(setup.words), seed: "repetida" }).variant;
	const duplicated = generateLivePreviews(setup, { generate: () => ({ ok: true, variant: { ...repeated } }) });
	assert.equal(duplicated.ok, false, "tres cuadrículas iguales no son tres variantes");
	assert.equal(duplicated.state, undefined);
	assert.match(duplicated.error, /distintas/u);
});

test("elegir y aprobar una variante sobrevive al guardado y la cuadrícula no se regenera", () => {
	const withPreviews = generated();
	const chosen = withPreviews.previews[1];
	const selected = selectLivePreview(withPreviews, chosen.id);
	assert.equal(selected.selectedVariantId, chosen.id);
	assert.equal(selected.approvedVariantId, "", "elegir no es aprobar");

	const approved = approveLivePreview(selected, chosen.id);
	assert.equal(approved.ok, true);
	assert.equal(approved.state.approvedVariantId, chosen.id);
	assert.equal(approved.state.selectedVariantId, chosen.id);

	const restored = restoreLiveSetup(JSON.parse(JSON.stringify(serializeLiveSetup(approved.state))));
	assert.equal(restored.ok, true, restored.warnings.join(" "));
	assert.equal(restored.state.approvedVariantId, chosen.id);
	assert.deepEqual(
		restored.state.previews.map((variant) => variant.grid),
		approved.state.previews.map((variant) => variant.grid),
		"la cuadrícula guardada se lee tal cual",
	);
	assert.deepEqual(restored.state.previews[1].placements, chosen.placements);
	assert.deepEqual(restored.state.words, approved.state.words);
	assert.equal(restored.state.difficulty, "facil");

	const missing = approveLivePreview(approved.state, "no-existe");
	assert.equal(missing.ok, false, "no se aprueba una variante que ya no está");
});

test("no se aprueba una variante con direcciones fuera del nivel elegido", () => {
	const withPreviews = generated("facil");
	const foreign = {
		...withPreviews,
		previews: withPreviews.previews.map((variant) => ({
			...variant,
			placements: variant.placements.map((placement) => ({
				...placement,
				direction: "left",
				end: { row: placement.start.row, col: placement.start.col - (placement.normalized.length - 1) },
			})),
		})),
	};
	const rejected = approveLivePreview(foreign, foreign.previews[0].id);
	assert.equal(rejected.ok, false);
	assert.match(rejected.error, /nivel|dificultad/u);
	assert.equal(restoreLiveSetup(serializeLiveSetup(foreign)).state.approvedVariantId, "");
});

test("una configuración guardada corrupta o falsificada no se acepta", () => {
	const withPreviews = generated();
	const approved = approveLivePreview(withPreviews, withPreviews.previews[0].id).state;
	const record = JSON.parse(JSON.stringify(serializeLiveSetup(approved)));
	assert.equal(record.version, 1);
	assert.equal(record.size, 12, "S19: la configuración guardada declara 12 × 12");
	assert.equal(record.wordCount, 10);
	assert.equal(restoreLiveSetup(record).ok, true);

	assert.equal(restoreLiveSetup(null).ok, false);
	assert.equal(restoreLiveSetup([]).ok, false);
	assert.equal(restoreLiveSetup({ ...record, version: 99 }).ok, false);
	assert.equal(restoreLiveSetup({ ...record, size: 20 }).ok, false, "un tablero guardado de 20 × 20 ya no sirve");
	assert.equal(restoreLiveSetup({ ...record, size: 10 }).ok, false, "el tamaño guardado debe ser 12");
	assert.equal(restoreLiveSetup({ ...record, wordCount: 9 }).ok, false, "el conteo guardado debe ser 10");

	const target = record.previews[0].placements[0];
	const index = target.start.row * 12 + target.start.col;
	const forgedGrid = `${record.previews[0].grid.slice(0, index)}Z${record.previews[0].grid.slice(index + 1)}`;
	const forged = restoreLiveSetup({
		...record,
		previews: record.previews.map((variant, position) => (position === 0 ? { ...variant, grid: forgedGrid } : variant)),
	});
	assert.equal(forged.ok, false, "una cuadrícula falsificada no se acepta");
	assert.deepEqual(forged.state.previews, [], "se descartan las tres variantes");
	assert.deepEqual(forged.state.words, record.words, "las palabras escritas se conservan");
	assert.ok(forged.warnings.length > 0, "el descarte se comunica");

	const foreignIds = restoreLiveSetup({
		...record,
		previews: record.previews.map((variant) => ({
			...variant,
			placements: variant.placements.map((placement, position) => (position === 0 ? { ...placement, wordId: "palabra-ajena" } : placement)),
		})),
	});
	assert.equal(foreignIds.ok, false, "las ubicaciones deben usar los identificadores actuales");
	assert.deepEqual(foreignIds.state.previews, []);

	const duplicateIds = restoreLiveSetup({
		...record,
		previews: record.previews.map((variant, position) => (position === 2 ? { ...variant, id: record.previews[0].id } : variant)),
	});
	assert.equal(duplicateIds.ok, false, "dos variantes no pueden compartir identificador");
	assert.deepEqual(duplicateIds.state.previews, []);

	const strayApproval = restoreLiveSetup({ ...record, approvedVariantId: "no-existe" });
	assert.equal(strayApproval.ok, false);
	assert.equal(strayApproval.state.approvedVariantId, "");
	assert.equal(strayApproval.state.previews.length, 3, "las variantes válidas se conservan");

	const editedWords = restoreLiveSetup({
		...record,
		words: record.words.map((word, position) => (position === 0 ? { ...word, text: "AMOR" } : word)),
	});
	assert.equal(editedWords.ok, false);
	assert.deepEqual(editedWords.state.previews, [], "al cambiar las palabras la cuadrícula guardada ya no cubre el set");
	assert.equal(editedWords.state.words[0].text, "AMOR", "el texto editado se conserva");

	const badLevel = restoreLiveSetup({ ...record, difficulty: "imposible" });
	assert.equal(badLevel.ok, false);
	assert.equal(badLevel.state.difficulty, "facil", "un nivel desconocido cae en el valor por defecto");
	assert.equal(badLevel.state.previews.length, 3, "el nivel por defecto conserva las variantes que sí cumplen");

	const noWords = restoreLiveSetup({ ...record, words: [{ id: "x", text: "FE" }] });
	assert.equal(noWords.ok, false);
	assert.equal(noWords.state.words.length, 10, "sin palabras legibles se vuelve a las diez por defecto");
});

test("S19/S20: las diez palabras nuevas caben en 12 × 12 en las tres dificultades", () => {
	for (const level of LIVE_DIFFICULTIES) {
		const setup = changeLiveDifficulty(createDefaultSetup(), level.id);
		let placed = 0;
		for (let seed = 0; seed < 12; seed += 1) {
			const result = generateLivePreviews(setup, { seedFactory: (index) => `s20-${level.id}-${seed}-${index}` });
			assert.equal(result.ok, true, `${level.id} intento ${seed}: ${result.error ?? ""}`);
			for (const variant of result.state.previews) {
				assert.equal(variant.size, 12, `${level.id}: el tablero es de 12 × 12`);
				assert.equal(variant.grid.length, 144, `${level.id}: la cuadrícula guarda 144 letras`);
				assert.equal(variant.placements.length, 10, `${level.id}: se ubican las diez palabras`);
				assert.deepEqual(
					variant.placements.map((placement) => placement.normalized).sort(),
					["COMA", "GRACIA", "ISAIAS", "JUICIO", "LUCAS", "MENSAJE", "PAUSA", "PREDICAR", "TIEMPO", "URGENCIA"],
					`${level.id}: cada ubicación es una de las diez palabras de S20`,
				);
				for (const placement of variant.placements) {
					assert.ok(placement.start.row >= 0 && placement.start.row < 12, `${level.id}: la fila entra en el tablero`);
					assert.ok(placement.start.col >= 0 && placement.start.col < 12, `${level.id}: la columna entra en el tablero`);
				}
				placed += 1;
			}
		}
		assert.equal(placed, 36, `${level.id}: doce generaciones dan tres tableros cada una`);
	}
});

test("S19: un tablero guardado de 20 × 20 pide volver a aprobar y conserva las palabras escritas", () => {
	const withPreviews = generated();
	const approved = approveLivePreview(withPreviews, withPreviews.previews[0].id).state;
	// Un registro escrito por la versión anterior del configurador: declaraba 20 × 20.
	const stale = { ...JSON.parse(JSON.stringify(serializeLiveSetup(approved))), size: 20 };
	const restored = restoreLiveSetup(stale);
	assert.equal(restored.ok, false, "el tablero viejo no se acepta como si fuera el actual");
	assert.deepEqual(restored.state.previews, [], "ninguna variante de 20 × 20 sobrevive");
	assert.equal(restored.state.approvedVariantId, "", "la aprobación vieja se retira");
	assert.equal(restored.state.selectedVariantId, "");
	assert.deepEqual(restored.state.words, stale.words, "las palabras escritas se conservan para corregirlas");
	assert.ok(
		restored.warnings.some((warning) => /20 × 20/u.test(warning) && /12 × 12/u.test(warning)),
		`el aviso nombra los dos tamaños: ${restored.warnings.join(" | ")}`,
	);
});
