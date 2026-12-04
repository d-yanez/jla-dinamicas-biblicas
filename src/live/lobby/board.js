// Tablero aprobado que viaja a la sala: uno solo, verificado, nunca las tres propuestas.
//
// Reutiliza el verificador del motor (`verifyVariant` + `variantCoversWords`) y los
// identificadores estables del set de palabras. Si el artefacto no verifica, no se
// prepara nada y por lo tanto no se escribe nada: el lobby no es un editor de tableros.

import { normalizeWord } from "../../core/letters.js";
import { SOPA_WORD_COUNT, directionById, verifyVariant, variantCoversWords } from "../../core/sopa.js";
import { LIVE_BOARD_SIZE, directionsForDifficulty } from "../../core/sopa-live-setup.js";
import { LIVE_SCHEMA } from "./paths.js";

/**
 * Convierte la variante aprobada del configurador en el registro que se sube a
 * `rooms/<id>/board`. Sólo se acepta la variante aprobada del set actual: nada de
 * borradores, nada de variantes de una configuración anterior, nada de las otras dos
 * propuestas (S12: las coordenadas no viajan al cliente participante).
 */
export function prepareBoardArtifact(setup) {
	if (typeof setup !== "object" || setup === null) {
		return { ok: false, error: "No hay una configuración de tablero para publicar." };
	}
	const approvedId = typeof setup.approvedVariantId === "string" ? setup.approvedVariantId : "";
	if (approvedId.length === 0) {
		return { ok: false, error: "Aprobá una variante del tablero antes de crear la sala." };
	}
	const previews = Array.isArray(setup.previews) ? setup.previews : [];
	const variant = previews.find((preview) => preview?.id === approvedId);
	if (!variant) {
		return { ok: false, error: "La variante aprobada ya no está disponible: generá y aprobá de nuevo." };
	}
	const words = Array.isArray(setup.words) ? setup.words : [];
	if (words.length !== SOPA_WORD_COUNT) {
		return { ok: false, error: `El tablero necesita exactamente ${SOPA_WORD_COUNT} palabras.` };
	}
	const directions = directionsForDifficulty(setup.difficulty);
	if (!directions) return { ok: false, error: "El nivel de dificultad del tablero no es válido." };

	const verification = verifyVariant(variant);
	if (!verification.ok) return { ok: false, error: verification.errors[0] ?? "La variante aprobada no verifica." };
	if (variant.size !== LIVE_BOARD_SIZE) return { ok: false, error: `El tablero debe ser de ${LIVE_BOARD_SIZE} × ${LIVE_BOARD_SIZE}.` };
	if (!Array.isArray(variant.placements) || variant.placements.length !== SOPA_WORD_COUNT) {
		return { ok: false, error: `El tablero debe tener ${SOPA_WORD_COUNT} ubicaciones.` };
	}
	if (!variantCoversWords(variant, words)) {
		return { ok: false, error: "La variante aprobada no corresponde a las palabras actuales." };
	}

	// Los ids de palabra son los del set guardado: sin alias ni renumeraciones, para que
	// el tablero publicado se pueda volver a verificar palabra por palabra.
	const normalizedById = new Map();
	for (const word of words) {
		const normalized = normalizeWord(typeof word?.text === "string" ? word.text : "");
		if (!normalized) return { ok: false, error: "Hay una palabra inválida en el set del tablero." };
		normalizedById.set(String(word?.id ?? ""), normalized);
	}
	const allowedDirections = new Set(directions.map((direction) => direction.id));
	const placements = {};
	for (const [index, placement] of variant.placements.entries()) {
		const wordId = String(placement?.wordId ?? "");
		const expected = normalizedById.get(wordId);
		if (!expected || placement.normalized !== expected) {
			return { ok: false, error: "Una ubicación no pertenece a su palabra del set actual." };
		}
		const direction = directionById(placement.direction);
		if (!direction || !allowedDirections.has(direction.id)) {
			return { ok: false, error: "Una ubicación usa una dirección que el nivel no permite." };
		}
		const row = placement.start?.row;
		const col = placement.start?.col;
		if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= LIVE_BOARD_SIZE || col < 0 || col >= LIVE_BOARD_SIZE) {
			return { ok: false, error: "Una ubicación empieza fuera del tablero." };
		}
		placements[index] = {
			wordId,
			normalized: placement.normalized,
			direction: direction.id,
			start: { row, col },
		};
	}

	return {
		ok: true,
		board: {
			schema: LIVE_SCHEMA.board,
			size: LIVE_BOARD_SIZE,
			wordCount: SOPA_WORD_COUNT,
			difficulty: setup.difficulty,
			seed: variant.seed,
			grid: variant.grid,
			placements,
		},
	};
}

/** Nombres de las palabras del tablero, para mostrarlas en el panel del administrador. */
export function boardWordList(setup) {
	const words = Array.isArray(setup?.words) ? setup.words : [];
	return words.map((word) => ({ id: String(word?.id ?? ""), text: typeof word?.text === "string" ? word.text : "" }));
}
