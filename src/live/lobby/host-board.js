// Tablero del anfitrión guardado en su cuenta (S23-S24) y elección de la fuente al entrar.
//
// Módulo puro: sin red, sin DOM y sin almacenamiento. No reimplementa la validación del
// tablero: rearma la variante aprobada y la pasa otra vez por `prepareBoardArtifact`, que es
// la misma puerta que usa `createRoom`. Un registro incompleto, de otro tamaño o con palabras
// que no cubren la cuadrícula no se repara: se descarta y se cae a la opción siguiente.

import { normalizeWord } from "../../core/letters.js";
import { SOPA_WORD_COUNT, directionById } from "../../core/sopa.js";
import {
	DEFAULT_DIFFICULTY,
	LIVE_BOARD_SIZE,
	LIVE_DIFFICULTIES,
	LIVE_SETUP_VERSION,
	approveLivePreview,
	createDefaultSetup,
	directionsForDifficulty,
	generateLivePreviews,
} from "../../core/sopa-live-setup.js";
import { prepareBoardArtifact } from "./board.js";
import { LIVE_SCHEMA } from "./paths.js";

const SAVED_VARIANT_ID = "tablero-guardado";
const GRID_PATTERN = new RegExp(`^[A-Z]{${LIVE_BOARD_SIZE * LIVE_BOARD_SIZE}}$`, "u");
const WORD_PATTERN = new RegExp(`^[A-Z]{1,${LIVE_BOARD_SIZE}}$`, "u");
const WORD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;

function unreadable(reason) {
	return { ok: false, error: `El tablero guardado no se pudo leer: ${reason}` };
}

/** Valores de un mapa `0..n-1` en orden numérico, o `undefined` si no son exactamente esos. */
function orderedValues(map, count) {
	// Realtime Database devuelve como arreglo un mapa denso con claves 0..n-1: se aceptan las
	// dos formas, siempre con los índices completos y exactos.
	if (Array.isArray(map)) {
		if (map.length !== count) return undefined;
		const list = [];
		for (let index = 0; index < count; index += 1) {
			const value = map[index];
			if (value === undefined || value === null) return undefined;
			list.push(value);
		}
		return list;
	}
	if (typeof map !== "object" || map === null) return undefined;
	const entries = Object.entries(map);
	if (entries.length !== count) return undefined;
	const indexed = [];
	for (const [key, value] of entries) {
		if (!/^[0-9]$/u.test(key)) return undefined;
		indexed.push({ index: Number(key), value });
	}
	indexed.sort((left, right) => left.index - right.index);
	if (indexed.some((entry, position) => entry.index !== position)) return undefined;
	return indexed.map((entry) => entry.value);
}

/**
 * Configuración del configurador reconstruida desde el registro guardado: la cuadrícula y las
 * ubicaciones son las que se aprobaron, nunca se regeneran. El `end` se recalcula porque la
 * sala no lo guarda (el verificador lo exige para comprobar la dirección).
 */
export function hostBoardSetup(record) {
	if (typeof record !== "object" || record === null || Array.isArray(record)) return unreadable("no hay un registro.");
	if (record.schema !== LIVE_SCHEMA.hostBoard) return unreadable("el formato no es el esperado.");
	if (record.size !== LIVE_BOARD_SIZE || record.wordCount !== SOPA_WORD_COUNT) {
		return unreadable(`no es un tablero de ${LIVE_BOARD_SIZE} × ${LIVE_BOARD_SIZE} con ${SOPA_WORD_COUNT} palabras.`);
	}
	if (!directionsForDifficulty(record.difficulty)) return unreadable("la dificultad no es válida.");
	if (typeof record.grid !== "string" || !GRID_PATTERN.test(record.grid)) {
		return unreadable(`la cuadrícula no tiene ${LIVE_BOARD_SIZE * LIVE_BOARD_SIZE} letras.`);
	}
	if (typeof record.seed !== "string" || record.seed.length === 0) return unreadable("falta la semilla.");

	const rawWords = orderedValues(record.words, SOPA_WORD_COUNT);
	if (!rawWords) return unreadable("no están las diez palabras.");
	const words = [];
	for (const entry of rawWords) {
		const id = typeof entry?.id === "string" ? entry.id : "";
		const text = typeof entry?.text === "string" ? entry.text : "";
		// El registro guarda las palabras normalizadas: lo que se juega es lo que dice el resumen.
		if (!WORD_ID_PATTERN.test(id) || !WORD_PATTERN.test(text) || normalizeWord(text) !== text) {
			return unreadable("una palabra no es válida.");
		}
		words.push({ id, text });
	}

	const rawPlacements = orderedValues(record.placements, SOPA_WORD_COUNT);
	if (!rawPlacements) return unreadable("no están las diez ubicaciones.");
	const placements = [];
	for (const entry of rawPlacements) {
		const wordId = typeof entry?.wordId === "string" ? entry.wordId : "";
		const normalized = typeof entry?.normalized === "string" ? entry.normalized : "";
		const direction = directionById(entry?.direction);
		const row = entry?.start?.row;
		const col = entry?.start?.col;
		if (!WORD_ID_PATTERN.test(wordId) || !WORD_PATTERN.test(normalized) || !direction) {
			return unreadable("una ubicación no es válida.");
		}
		if (!Number.isInteger(row) || !Number.isInteger(col)) return unreadable("una ubicación no tiene inicio.");
		const length = normalized.length - 1;
		placements.push({
			wordId,
			normalized,
			direction: direction.id,
			start: { row, col },
			end: { row: row + direction.dr * length, col: col + direction.dc * length },
		});
	}

	const setup = {
		version: LIVE_SETUP_VERSION,
		words,
		difficulty: record.difficulty,
		previews: [{ id: SAVED_VARIANT_ID, seed: record.seed, size: LIVE_BOARD_SIZE, grid: record.grid, placements }],
		selectedVariantId: SAVED_VARIANT_ID,
		approvedVariantId: SAVED_VARIANT_ID,
	};
	const prepared = prepareBoardArtifact(setup);
	if (!prepared.ok) return unreadable(prepared.error);
	return { ok: true, setup };
}

/** Resumen compacto del tablero: dificultad legible y las diez palabras que se juegan. */
export function hostBoardSummary(setup) {
	const difficulty = directionsForDifficulty(setup?.difficulty) ? setup.difficulty : DEFAULT_DIFFICULTY;
	const level = LIVE_DIFFICULTIES.find((entry) => entry.id === difficulty);
	const words = (Array.isArray(setup?.words) ? setup.words : [])
		.map((word) => normalizeWord(typeof word?.text === "string" ? word.text : "") ?? "")
		.filter((text) => text.length > 0);
	return { difficulty, difficultyLabel: level?.label ?? "", words };
}

/**
 * Tablero por defecto de S20: las diez palabras en Fácil, generadas y aprobadas sin preguntar.
 * Si el generador no logra un tablero que verifique, no se inventa nada y se informa.
 */
export function createDefaultHostSetup({ generate = generateLivePreviews } = {}) {
	const generated = generate(createDefaultSetup());
	if (!generated?.ok || !generated.state) return { ok: false, error: generated?.error ?? "No se pudo generar el tablero por defecto." };
	const approved = approveLivePreview(generated.state, generated.state.previews?.[0]?.id);
	if (!approved.ok) return { ok: false, error: approved.error };
	const prepared = prepareBoardArtifact(approved.state);
	if (!prepared.ok) return { ok: false, error: prepared.error };
	return { ok: true, setup: approved.state };
}

/**
 * Fuente del tablero al entrar: el tablero aprobado en este navegador, si no el guardado en la
 * cuenta, si no las palabras de S20 en Fácil generadas y aprobadas solas. `source` dice de
 * dónde salió para que la pantalla pueda avisar y para no reescribir la cuenta sin motivo.
 */
export function chooseHostBoard({ localSetup, saved, generate } = {}) {
	if (prepareBoardArtifact(localSetup).ok) {
		return { ok: true, source: "local", setup: localSetup, summary: hostBoardSummary(localSetup) };
	}
	const stored = hostBoardSetup(saved);
	if (stored.ok) {
		return { ok: true, source: "saved", setup: stored.setup, summary: hostBoardSummary(stored.setup) };
	}
	const fallback = createDefaultHostSetup(generate ? { generate } : {});
	if (!fallback.ok) return { ok: false, source: "default", error: fallback.error };
	return { ok: true, source: "default", setup: fallback.setup, summary: hostBoardSummary(fallback.setup) };
}
