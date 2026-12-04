// Música de fondo de la pantalla pública y del anfitrión (S14).
//
// Este módulo es puro: no toca `window`, ni `document`, ni el SDK. Sólo describe las pistas
// incluidas, el estado del reproductor (pausa, pista, volumen) y cómo se recuerda el volumen.
// La reproducción real la hace la vista del lobby, que es la única que conoce el navegador.
//
// Las pistas están dedicadas al dominio público con CC0 1.0 y sus créditos, fuentes y tamaños
// están en `assets/audio/CREDITS.md`. Se sirven desde el mismo sitio: en tiempo de ejecución
// no hay ninguna otra red que el propio sitio.

/** Clave del volumen recordado en `localStorage` (por navegador, nunca por jugador). */
export const MUSIC_VOLUME_KEY = "jla.v2.live.music.volume";

/** Volumen inicial: audible sin sorprender a la sala. */
export const MUSIC_DEFAULT_VOLUME = 0.6;

/** Pistas incluidas en `assets/audio/`. Instrumentales, CC0, hasta 3 MB cada una. */
export const MUSIC_TRACKS = Object.freeze([
	// S28: la pista de suspenso es la primera y por eso la que suena por defecto.
	Object.freeze({
		id: "horror-suspense",
		title: "Horror Suspense",
		artist: "Rafael Krux",
		license: "CC0 1.0 (dominio público)",
		file: "horror-suspense.mp3",
		source: "https://commons.wikimedia.org/wiki/File:Rafael_Krux_-_Horror_Suspense.ogg",
	}),
	Object.freeze({
		id: "soft-calm",
		title: "Soft Calm",
		artist: "Jorge Mario Zuleta",
		license: "CC0 1.0 (dominio público)",
		file: "soft-calm.mp3",
		source: "https://commons.wikimedia.org/wiki/File:01._Jorge_Mario_Zuleta_-_01-_Soft_Calm.ogg",
	}),
	Object.freeze({
		id: "sweet-sun",
		title: "Sweet Sun",
		artist: "Loyalty Freak Music",
		license: "CC0 1.0 (dominio público)",
		file: "sweet-sun.mp3",
		source: "https://commons.wikimedia.org/wiki/File:Loyalty_Freak_Music_-_04_-_Sweet_Sun.ogg",
	}),
	Object.freeze({
		id: "merfolk-music-box",
		title: "Merfolk Music Box",
		artist: "Komiku",
		license: "CC0 1.0 (dominio público)",
		file: "merfolk-music-box.mp3",
		source: "https://commons.wikimedia.org/wiki/File:Komiku_-_46_-_Merfolk_Music_Box.ogg",
	}),
]);

/** Volumen utilizable 0..1; un valor inválido cae al volumen por defecto, nunca a `NaN`. */
export function clampMusicVolume(value) {
	const numeric = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(numeric)) return MUSIC_DEFAULT_VOLUME;
	return Math.min(1, Math.max(0, numeric));
}

/** Estado inicial: pausado y mudo, porque el navegador bloquea el autoplay hasta un toque. */
export function initialMusicState({ count = MUSIC_TRACKS.length, volume = MUSIC_DEFAULT_VOLUME } = {}) {
	const total = Number.isInteger(count) && count > 0 ? count : MUSIC_TRACKS.length;
	return { playing: false, muted: true, index: 0, count: total, volume: clampMusicVolume(volume) };
}

function wrapIndex(index, count) {
	const total = Number.isInteger(count) && count > 0 ? count : 1;
	return ((index % total) + total) % total;
}

/**
 * Reductor del reproductor: `play`, `pause`, `toggle`, `next`, `previous` y `volume`.
 * Cambiar de pista nunca arranca la reproducción por sí solo.
 */
export function reduceMusicState(state, action = {}) {
	const current = state ?? initialMusicState();
	switch (action?.type) {
		case "play":
			return { ...current, playing: true, muted: false };
		case "pause":
			return { ...current, playing: false };
		case "toggle":
			return current.playing
				? { ...current, playing: false }
				: { ...current, playing: true, muted: false };
		case "next":
			return { ...current, index: wrapIndex(current.index + 1, current.count) };
		case "previous":
			return { ...current, index: wrapIndex(current.index - 1, current.count) };
		case "volume":
			return { ...current, volume: clampMusicVolume(action.value) };
		default:
			return current;
	}
}

/** Pista visible para el índice actual; un índice fuera de rango vuelve a la primera. */
export function musicTrack(index, tracks = MUSIC_TRACKS) {
	const list = Array.isArray(tracks) && tracks.length > 0 ? tracks : MUSIC_TRACKS;
	return list[wrapIndex(Number(index), list.length)] ?? list[0];
}

/** Ruta del archivo relativa al sitio: `assets/audio/<archivo>`, sin red externa. */
export function musicSource(track, base = "") {
	const file = typeof track?.file === "string" ? track.file : MUSIC_TRACKS[0].file;
	const prefix = typeof base === "string" && base.length > 0
		? `${base.endsWith("/") ? base : `${base}/`}`
		: "";
	return `${prefix}assets/audio/${file}`;
}

/** Volumen recordado en este navegador; sin valor válido usa el de por defecto. */
export function readStoredVolume(storage, key = MUSIC_VOLUME_KEY) {
	try {
		const raw = storage?.getItem?.(key);
		if (raw === null || raw === undefined || raw === "") return MUSIC_DEFAULT_VOLUME;
		return clampMusicVolume(Number(raw));
	} catch {
		return MUSIC_DEFAULT_VOLUME;
	}
}

/** Guarda el volumen; devuelve `false` si el navegador no permite escribir. */
export function writeStoredVolume(storage, value, key = MUSIC_VOLUME_KEY) {
	try {
		storage?.setItem?.(key, String(clampMusicVolume(value)));
		return true;
	} catch {
		return false;
	}
}
