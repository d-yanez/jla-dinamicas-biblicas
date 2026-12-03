// Código de acceso de seis dígitos: criptográfico, con ceros a la izquierda.
//
// `Math.random()` no se usa ni como respaldo: un código adivinable es una puerta abierta.
// El muestreo es por rechazo para que los 1.000.000 de códigos sean equiprobables
// (módulo directo de 2^32 favorecería los primeros).

export const CODE_DIGITS = 6;
const CODE_SPACE = 10 ** CODE_DIGITS;
const UINT32_SPACE = 0x100000000;
// Mayor múltiplo de 1.000.000 que entra en 2^32: por encima de este valor se descarta.
const UNBIASED_LIMIT = Math.floor(UINT32_SPACE / CODE_SPACE) * CODE_SPACE;
const MAX_DRAWS = 32;

function defaultRandomUint32() {
	const crypto = globalThis.crypto;
	if (!crypto || typeof crypto.getRandomValues !== "function") {
		throw new Error("No hay generador criptográfico disponible: no se puede crear un código seguro.");
	}
	return crypto.getRandomValues(new Uint32Array(1))[0];
}

/**
 * Un código de seis dígitos como texto (`"000042"` conserva los ceros).
 * `randomUint32` se inyecta en las pruebas; en el navegador siempre es criptográfico.
 */
export function generateRoomCode(randomUint32 = defaultRandomUint32) {
	for (let attempt = 0; attempt < MAX_DRAWS; attempt += 1) {
		const value = randomUint32();
		if (!Number.isInteger(value) || value < 0 || value >= UINT32_SPACE) {
			throw new TypeError("La fuente aleatoria devolvió un entero de 32 bits inválido.");
		}
		if (value >= UNBIASED_LIMIT) continue;
		return String(value % CODE_SPACE).padStart(CODE_DIGITS, "0");
	}
	throw new Error("No se pudo generar un código seguro después de varios intentos.");
}

/**
 * Colección acotada de códigos distintos para reintentar cuando el código ya está usado.
 * El servidor rechaza la escritura completa ante una colisión, así que estos candidatos
 * son la única respuesta del cliente: nunca se "arregla" una sala a medias.
 */
export function createCodeCandidates(count, randomUint32 = defaultRandomUint32) {
	const total = Number.isInteger(count) && count > 0 ? count : 1;
	const codes = [];
	const seen = new Set();
	let draws = 0;
	while (codes.length < total && draws < total * 8) {
		draws += 1;
		const code = generateRoomCode(randomUint32);
		if (seen.has(code)) continue;
		seen.add(code);
		codes.push(code);
	}
	return codes;
}

export function formatCode(value) {
	const text = typeof value === "string" ? value : "";
	return text.length === CODE_DIGITS ? text : text;
}
