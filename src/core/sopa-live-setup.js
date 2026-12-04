// Local board setup for the sopa de letras: ten editable words, one difficulty level
// and up to three preview variants of which one is approved.
//
// This is the model behind the local configurator screen. It is pure data plus
// functions: no DOM, no storage, no network. The stored artefact is the approved
// variant itself (grid, placements and seed), so reading it back never regenerates a
// board. Nothing here creates a room, an account or a network connection.

import { createId } from "./ids.js";
import { normalizeWord } from "./letters.js";
import {
	DIRECTIONS,
	SOPA_WORD_COUNT,
	generateVariant,
	variantCoversWords,
	verifyVariant,
} from "./sopa.js";

export const LIVE_SETUP_VERSION = 1;
export const PREVIEW_COUNT = 3;

/**
 * S19: tamaño del tablero **en vivo**. La sopa clásica sigue con su 20 × 20 propio
 * (`SOPA_SIZE` en `core/sopa.js`); acá se usa una constante propia para que la versión
 * clásica no cambie. El servidor repite estos números en `firebase/live/database.rules.json`
 * (tamaño 12, cuadrícula de 144 letras, celdas 0..143).
 */
export const LIVE_BOARD_SIZE = 12;
/** S19: una palabra tiene que entrar en una fila o columna del tablero en vivo. */
export const LIVE_MAX_WORD_LENGTH = LIVE_BOARD_SIZE;

/** Las diez palabras del tablero en vivo (S20, en este orden). Se pueden reemplazar. */
export const DEFAULT_LIVE_WORDS = Object.freeze([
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

export const DEFAULT_DIFFICULTY = "facil";

const ARROW_PATTERN = /[→←↓↑↘↙↗↖]/u;

function resolvedDirections(ids) {
	return Object.freeze(ids.map((id) => DIRECTIONS.find((direction) => direction.id === id)));
}

function arrowsOf(directions) {
	return directions.map((direction) => direction.label.match(ARROW_PATTERN)?.[0] ?? "").join(" ");
}

/**
 * The three levels, each with the exact directions it allows. Generation order is the
 * order listed here, so a level is deterministic for a given seed.
 */
export const LIVE_DIFFICULTIES = Object.freeze(
	[
		{
			id: "facil",
			label: "Fácil",
			directionIds: ["right", "down"],
			description: "Solo hacia la derecha (→) y hacia abajo (↓): ninguna palabra queda al revés.",
		},
		{
			id: "medio",
			label: "Medio",
			directionIds: ["right", "down", "down-right", "down-left"],
			description: "Como el fácil, y además las dos diagonales hacia abajo (↘ y ↙).",
		},
		{
			id: "dificil",
			label: "Difícil",
			directionIds: DIRECTIONS.map((direction) => direction.id),
			description: "Las ocho direcciones, incluidas las inversas (← ↑ ↘ ↙ ↗ ↖).",
		},
	].map((level) => {
		const directions = resolvedDirections(level.directionIds);
		return Object.freeze({
			id: level.id,
			label: level.label,
			description: level.description,
			arrows: arrowsOf(directions),
			directions,
		});
	}),
);

/** Direction objects of a level, or undefined when the id is not one of the three. */
export function directionsForDifficulty(difficultyId) {
	return LIVE_DIFFICULTIES.find((level) => level.id === difficultyId)?.directions;
}

/** A fresh setup: the ten mockup words, the easy level and no variants yet. */
export function createDefaultSetup() {
	return {
		version: LIVE_SETUP_VERSION,
		words: DEFAULT_LIVE_WORDS.map((text, index) => ({ id: `sopa-live-${index + 1}`, text })),
		difficulty: DEFAULT_DIFFICULTY,
		previews: [],
		selectedVariantId: "",
		approvedVariantId: "",
	};
}

/**
 * Validates the ten editable words. Every error carries the field index so the screen
 * can point at the exact input; `index: -1` means the list itself is wrong.
 */
export function validateLiveWords(words) {
	const errors = [];
	const list = Array.isArray(words) ? words : [];
	if (list.length !== SOPA_WORD_COUNT) {
		errors.push({
			index: -1,
			message: `Necesitás exactamente ${SOPA_WORD_COUNT} palabras (hay ${list.length}).`,
		});
	}
	const seen = new Map();
	const ids = new Set();
	list.forEach((word, index) => {
		const id = typeof word?.id === "string" ? word.id : "";
		if (id.length === 0) {
			errors.push({ index, message: `La palabra ${index + 1} no tiene identificador.` });
		} else if (ids.has(id)) {
			errors.push({ index, message: `La palabra ${index + 1} repite el identificador de otra.` });
		}
		ids.add(id);

		const text = typeof word?.text === "string" ? word.text : "";
		const trimmed = text.trim();
		if (trimmed.length === 0) {
			errors.push({ index, message: `La palabra ${index + 1} está vacía.` });
			return;
		}
		if (trimmed.length > LIVE_MAX_WORD_LENGTH) {
			errors.push({ index, message: `La palabra ${index + 1} supera las ${LIVE_MAX_WORD_LENGTH} letras.` });
			return;
		}
		const normalized = normalizeWord(text);
		if (!normalized) {
			errors.push({
				index,
				message: `La palabra ${index + 1} no es válida: usá solo letras, sin números, espacios ni signos.`,
			});
			return;
		}
		if (seen.has(normalized)) {
			errors.push({
				index,
				message: `La palabra ${index + 1} repite «${normalized}» (ya está en la ${seen.get(normalized) + 1}).`,
			});
			return;
		}
		seen.set(normalized, index);
	});
	return { ok: errors.length === 0, errors };
}

/**
 * The words as the generator must see them: current text only. A cached
 * `normalized` is never forwarded, so clearing or renaming a field can't fall back to
 * the previous word.
 */
export function generatorWords(words) {
	return (Array.isArray(words) ? words : []).map((word) => ({ id: word?.id, text: typeof word?.text === "string" ? word.text : "" }));
}

/** A word or difficulty edit makes every preview stale: nothing is kept half-true. */
function invalidatePreviews(state) {
	return { ...state, previews: [], selectedVariantId: "", approvedVariantId: "" };
}

export function editLiveWord(state, index, text) {
	if (!Number.isInteger(index) || index < 0 || index >= state.words.length) return state;
	const next = typeof text === "string" ? text : "";
	const current = state.words[index];
	if (current.text === next) return state;
	const words = state.words.map((word, position) => (position === index ? { id: word.id, text: next } : word));
	return invalidatePreviews({ ...state, words });
}

export function changeLiveDifficulty(state, difficultyId) {
	if (!directionsForDifficulty(difficultyId)) return state;
	if (state.difficulty === difficultyId) return state;
	return invalidatePreviews({ ...state, difficulty: difficultyId });
}

export function selectLivePreview(state, variantId) {
	if (!state.previews.some((variant) => variant.id === variantId)) return state;
	if (state.selectedVariantId === variantId) return state;
	return { ...state, selectedVariantId: variantId };
}

function defaultSeedFactory() {
	return `sopa-local-${createId()}`;
}

/**
 * Generates the three previews into a temporary list and adopts them in one step, only
 * when all three succeeded and are actually different grids. A failure leaves the
 * previous state untouched (`state` is undefined in the result).
 */
export function generateLivePreviews(state, options = {}) {
	const generate = options.generate ?? generateVariant;
	const seedFactory = options.seedFactory ?? defaultSeedFactory;
	const validation = validateLiveWords(state.words);
	if (!validation.ok) return { ok: false, error: validation.errors[0].message, errors: validation.errors };
	const directions = directionsForDifficulty(state.difficulty);
	if (!directions) return { ok: false, error: "El nivel de dificultad elegido no es válido." };
	const words = generatorWords(state.words);
	const previews = [];
	const grids = new Set();
	for (let index = 0; index < PREVIEW_COUNT; index += 1) {
		const result = generate({ words, seed: seedFactory(index), size: LIVE_BOARD_SIZE, directions: directions.map((direction) => direction.id) });
		if (!result?.ok || !result.variant) {
			return { ok: false, error: result?.error ?? "No se pudo generar la variante." };
		}
		if (grids.has(result.variant.grid)) {
			return { ok: false, error: "No se pudieron generar tres variantes distintas. Probá de nuevo." };
		}
		grids.add(result.variant.grid);
		previews.push(result.variant);
	}
	return {
		ok: true,
		state: { ...state, previews, selectedVariantId: previews[0].id, approvedVariantId: "" },
	};
}

/**
 * A preview is trustworthy only as a complete artefact for the current words and the
 * chosen level: 12×12, ten placements, current word ids, exact coverage, verified grid
 * and only the allowed directions. Anything else is dropped, never partially repaired.
 */
function isPreviewArtifact(variant, words, difficultyId) {
	if (typeof variant !== "object" || variant === null) return false;
	if (typeof variant.id !== "string" || variant.id.length === 0) return false;
	if (typeof variant.seed !== "string" || variant.seed.length === 0) return false;
	if (variant.size !== LIVE_BOARD_SIZE) return false;
	if (!Array.isArray(variant.placements) || variant.placements.length !== SOPA_WORD_COUNT) return false;
	if (!verifyVariant(variant).ok) return false;
	const directions = directionsForDifficulty(difficultyId);
	if (!directions) return false;
	const allowed = new Set(directions.map((direction) => direction.id));
	if (variant.placements.some((placement) => !allowed.has(placement.direction))) return false;
	// Every placement must belong to the current word that carries its id, not merely to
	// any current id: swapping two wordIds would otherwise pass the membership check
	// while the grid no longer places the words the moderator can read.
	const normalizedById = new Map();
	for (const word of words ?? []) {
		const normalized = normalizeWord(word?.text);
		if (!normalized) return false;
		normalizedById.set(word.id, normalized);
	}
	if (normalizedById.size !== (words ?? []).length || normalizedById.size !== SOPA_WORD_COUNT) return false;
	if (variant.placements.some((placement) => normalizedById.get(placement.wordId) !== placement.normalized)) return false;
	return variantCoversWords(variant, words);
}

export function approveLivePreview(state, variantId) {
	const target = state.previews.find((preview) => preview.id === variantId);
	if (!target) return { ok: false, error: "Esa variante ya no está disponible. Generá las variantes de nuevo." };
	const validation = validateLiveWords(state.words);
	if (!validation.ok) return { ok: false, error: validation.errors[0].message };
	if (!isPreviewArtifact(target, state.words, state.difficulty)) {
		return {
			ok: false,
			error: "La variante no corresponde a las palabras y al nivel de dificultad actuales. Generá las variantes de nuevo.",
		};
	}
	return { ok: true, state: { ...state, selectedVariantId: variantId, approvedVariantId: variantId } };
}

/** Plain record for storage: current text only, the artefacts as data plus their ids. */
export function serializeLiveSetup(state) {
	return {
		version: LIVE_SETUP_VERSION,
		size: LIVE_BOARD_SIZE,
		wordCount: SOPA_WORD_COUNT,
		difficulty: state.difficulty,
		words: state.words.map((word) => ({ id: word.id, text: typeof word.text === "string" ? word.text : "" })),
		previews: state.previews.map((variant) => ({ ...variant })),
		selectedVariantId: state.selectedVariantId,
		approvedVariantId: state.approvedVariantId,
		savedAt: new Date().toISOString(),
	};
}

const UNREADABLE = "La configuración guardada no tiene el formato esperado. Se muestran los valores por defecto.";

/**
 * Reads a stored setup back. Words and level are kept whenever they are readable;
 * variants are kept only when all three verify against the *current* stored words and
 * level. Every discard is reported in `warnings`, and `ok` is true only when nothing
 * had to be repaired.
 */
export function restoreLiveSetup(value) {
	const warnings = [];
	const fail = (warning) => ({ ok: false, state: createDefaultSetup(), warnings: [...warnings, warning] });

	if (typeof value !== "object" || value === null || Array.isArray(value)) return fail(UNREADABLE);
	if (value.version !== LIVE_SETUP_VERSION) {
		return fail(`La configuración guardada usa una versión desconocida (${JSON.stringify(value.version)}).`);
	}
	// S19: un tablero guardado con el tamaño anterior no se rompe ni se publica: se lee, se
	// avisa y queda pendiente de volver a aprobar. Las palabras escritas no se pierden.
	const storedSize = value.size;
	const staleBoardSize = typeof storedSize === "number" && storedSize !== LIVE_BOARD_SIZE;
	if (staleBoardSize && !Number.isInteger(storedSize)) {
		return fail(`La configuración guardada no es de ${LIVE_BOARD_SIZE} × ${LIVE_BOARD_SIZE}.`);
	}
	if (staleBoardSize) {
		warnings.push(
			`La configuración guardada era de ${storedSize} × ${storedSize} y el tablero en vivo ahora es de ${LIVE_BOARD_SIZE} × ${LIVE_BOARD_SIZE}: se descartaron las variantes y la aprobación. Generá y aprobá el tablero de nuevo.`,
		);
	}
	if (value.wordCount !== undefined && value.wordCount !== SOPA_WORD_COUNT) {
		return fail(`La configuración guardada no tiene ${SOPA_WORD_COUNT} palabras.`);
	}

	const rawWords = Array.isArray(value.words) ? value.words : [];
	const words = [];
	const ids = new Set();
	let wordsUsable = rawWords.length === SOPA_WORD_COUNT;
	for (const entry of rawWords) {
		const id = typeof entry?.id === "string" ? entry.id.trim() : "";
		const text = typeof entry?.text === "string" ? entry.text : "";
		if (id.length === 0 || ids.has(id)) {
			wordsUsable = false;
			break;
		}
		ids.add(id);
		words.push({ id, text });
	}
	if (!wordsUsable) {
		return fail("Las palabras guardadas no se pudieron leer. Se muestran las palabras por defecto.");
	}

	const difficulty = directionsForDifficulty(value.difficulty) ? value.difficulty : DEFAULT_DIFFICULTY;
	if (difficulty !== value.difficulty) warnings.push("El nivel guardado no era válido: se usó Fácil.");

	// The words are validated as a set (empty, signs, length, normalized duplicates) before
	// any artefact is checked: coverage alone cannot tell that «FE» and «fé» are the same
	// word, so an invalid set can never keep a grid or an approval alive.
	const wordValidation = validateLiveWords(words);
	const rawPreviews = Array.isArray(value.previews) ? value.previews : [];
	let previews = [];
	if (!staleBoardSize && rawPreviews.length > 0) {
		if (!wordValidation.ok) {
			warnings.push(
				`Las palabras guardadas no son válidas (vacías, con signos, de más de ${LIVE_MAX_WORD_LENGTH} letras o repetidas): se descartaron las variantes y la aprobación. Los textos escritos se conservan para corregirlos.`,
			);
		} else {
			const complete = rawPreviews.length === PREVIEW_COUNT;
			const valid = complete && rawPreviews.every((variant) => isPreviewArtifact(variant, words, difficulty));
			const distinct =
				valid &&
				new Set(rawPreviews.map((variant) => variant.grid)).size === PREVIEW_COUNT &&
				new Set(rawPreviews.map((variant) => variant.id)).size === PREVIEW_COUNT;
			if (complete && valid && distinct) {
				previews = rawPreviews.map((variant) => ({ ...variant }));
			} else {
				warnings.push("Las variantes guardadas no coinciden con las palabras y el nivel actuales: se descartaron.");
			}
		}
	}

	const previewIds = new Set(previews.map((variant) => variant.id));
	let selectedVariantId = typeof value.selectedVariantId === "string" ? value.selectedVariantId : "";
	if (selectedVariantId.length > 0 && !previewIds.has(selectedVariantId)) {
		if (!staleBoardSize) warnings.push("La variante seleccionada guardada ya no estaba disponible.");
		selectedVariantId = "";
	}
	let approvedVariantId = typeof value.approvedVariantId === "string" ? value.approvedVariantId : "";
	if (approvedVariantId.length > 0 && !previewIds.has(approvedVariantId)) {
		if (!staleBoardSize) warnings.push("La variante aprobada guardada ya no corresponde a las palabras y el nivel actuales.");
		approvedVariantId = "";
	}
	if (approvedVariantId.length > 0) selectedVariantId = approvedVariantId;
	else if (selectedVariantId.length === 0 && previews.length > 0) selectedVariantId = previews[0].id;

	return {
		ok: warnings.length === 0,
		state: {
			version: LIVE_SETUP_VERSION,
			words,
			difficulty,
			previews,
			selectedVariantId,
			approvedVariantId,
		},
		warnings,
	};
}
