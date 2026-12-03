// alias/nombre visible del lobby: validación previa a cualquier escritura.
//
// La política se aplica en el cliente *antes* de tocar la red, y las reglas del servidor
// repiten la parte estructural (2..20 caracteres, sin `<` ni `>`). Ninguna de las dos
// capas confía en la otra: un alias inválido no produce ninguna escritura.

import { AVATAR_IDS, isCode } from "./paths.js";

export const ALIAS_MIN_LENGTH = 2;
export const ALIAS_MAX_LENGTH = 20;
export const TITLE_MAX_LENGTH = 60;

// Letras (incluidas las acentuadas: NFD ya está normalizado a NFC), marcas combinantes,
// dígitos, espacio, guión bajo y guión medio. Nada de signos, emoji ni etiquetas HTML.
const ALIAS_PATTERN = /^[\p{L}\p{M}\p{N} _-]+$/u;
const CONTROL_PATTERN = /\p{Cc}|\p{Cf}/u;
const MARKUP_PATTERN = /[<>]/;

/** Unicode NFC y extremos recortados; el interior no se toca para no ocultar controles. */
export function normalizeAlias(value) {
	if (typeof value !== "string") return "";
	return value.normalize("NFC").trim();
}

export function aliasLength(value) {
	return [...normalizeAlias(value)].length;
}

/**
 * `{ ok: true, alias }` o `{ ok: false, error }`. `alias` es el texto ya normalizado que
 * debe escribirse: el mismo valor que después se compara contra la butaca.
 */
export function validateAlias(value) {
	const alias = normalizeAlias(value);
	const length = [...alias].length;
	if (length === 0) return { ok: false, error: "Escribí un alias para entrar." };
	if (length < ALIAS_MIN_LENGTH) {
		return { ok: false, error: `El alias necesita al menos ${ALIAS_MIN_LENGTH} caracteres.` };
	}
	if (length > ALIAS_MAX_LENGTH) {
		return { ok: false, error: `El alias no puede superar los ${ALIAS_MAX_LENGTH} caracteres.` };
	}
	if (CONTROL_PATTERN.test(alias)) return { ok: false, error: "El alias no puede tener caracteres de control." };
	if (MARKUP_PATTERN.test(alias)) return { ok: false, error: "El alias no puede tener los signos < ni >." };
	if (!ALIAS_PATTERN.test(alias)) {
		return {
			ok: false,
			error: "Usá solo letras (con acentos), números, espacios, guión y guión bajo.",
		};
	}
	return { ok: true, alias };
}

export function validateAvatar(value) {
	if (typeof value === "string" && AVATAR_IDS.includes(value)) return { ok: true, avatar: value };
	return { ok: false, error: "Elegí uno de los doce avatares disponibles." };
}

export function validateTitle(value) {
	const title = typeof value === "string" ? value.normalize("NFC").trim() : "";
	if (title.length === 0) return { ok: false, error: "La sala necesita un título." };
	const length = [...title].length;
	if (length > TITLE_MAX_LENGTH) return { ok: false, error: `El título no puede superar los ${TITLE_MAX_LENGTH} caracteres.` };
	if (CONTROL_PATTERN.test(title)) return { ok: false, error: "El título no puede tener caracteres de control." };
	if (MARKUP_PATTERN.test(title)) return { ok: false, error: "El título no puede tener los signos < ni >." };
	return { ok: true, title };
}

/** El código es exactamente seis dígitos; un número perdería los ceros a la izquierda. */
export function validateCode(value) {
	if (!isCode(value)) return { ok: false, error: "El código es de seis dígitos." };
	return { ok: true, code: value };
}

/** Alias duplicados están permitidos: la identidad es el UID, no el nombre. */
export function validateJoinInput({ alias, avatar }) {
	const aliasResult = validateAlias(alias);
	if (!aliasResult.ok) return aliasResult;
	const avatarResult = validateAvatar(avatar);
	if (!avatarResult.ok) return avatarResult;
	return { ok: true, alias: aliasResult.alias, avatar: avatarResult.avatar };
}
