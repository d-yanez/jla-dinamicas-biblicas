// Fuego del temporizador de la ronda (S22).
//
// Este módulo es puro: no toca `window`, ni `document`, ni el SDK, ni la red. Sólo traduce el
// tiempo que queda de la ronda (que el cliente ya conoce por el `openedAt`/`durationMs` del
// servidor) a los tres datos que la vista escribe como propiedades CSS: tamaño, color y
// velocidad del parpadeo. No escribe nada en Firebase ni pide nada por segundo (S7).

/** Etapas de color, de más a menos tiempo: amarillo, naranja, rojo y brasa apagada. */
export const FLAME_STAGES = Object.freeze(["yellow", "orange", "red", "ember"]);

/** Últimos cinco segundos: el parpadeo se acelera. */
export const FLAME_LAST_MS = 5_000;

/** Parpadeo normal y parpadeo de los últimos segundos, en milisegundos. */
export const FLAME_SLOW_FLICKER_MS = 260;
export const FLAME_FAST_FLICKER_MS = 120;

/** Tamaño mínimo de la brasa: nunca desaparece del todo antes del cierre. */
export const FLAME_MIN_SCALE = 0.5;

function finite(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Estado del fuego para un tiempo restante. Devuelve `null` si la duración no es utilizable,
 * así la vista simplemente no dibuja fuego. El tamaño baja de 1 a `FLAME_MIN_SCALE` y el color
 * avanza amarillo -> naranja -> rojo -> brasa; en los últimos cinco segundos `lastFive` y el
 * parpadeo se acortan, y con la ronda terminada queda una brasa quieta (`ended`).
 */
export function flameState(remainingMs, durationMs) {
	const duration = finite(durationMs);
	const remaining = finite(remainingMs);
	if (duration === null || duration <= 0 || remaining === null) return null;
	const left = Math.min(duration, Math.max(0, remaining));
	const fraction = left / duration;
	const ended = left <= 0;
	const lastFive = !ended && left <= FLAME_LAST_MS;
	const stage = ended ? "ember" : fraction > 0.66 ? "yellow" : fraction > 0.33 ? "orange" : "red";
	const scale = Math.round((FLAME_MIN_SCALE + (1 - FLAME_MIN_SCALE) * fraction) * 100) / 100;
	return {
		remainingMs: left,
		fraction,
		stage,
		scale,
		lastFive,
		ended,
		flickerMs: ended ? 0 : lastFive ? FLAME_FAST_FLICKER_MS : FLAME_SLOW_FLICKER_MS,
	};
}
