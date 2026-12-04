// Sonido y vibración del acierto y del error, sólo en el teléfono del jugador (S21).
//
// Este módulo es puro respecto del navegador: el `AudioContext`, la vibración y el
// `localStorage` se inyectan, así la prueba usa dobles. No pide archivos de audio ni usa la
// red: el motivo y el tono se sintetizan con la Web Audio API en el mismo toque, y el
// `AudioContext` se crea recién en el gesto (iOS no deja usarlo si nace antes).

/** Silencio recordado en este navegador, bajo el prefijo `jla.v2.live.*` del lobby. */
export const FEEDBACK_MUTED_KEY = "jla.v2.live.feedback.muted";

/** Vibración breve del acierto, en milisegundos (los equipos sin soporte no vibran). */
export const CORRECT_VIBRATION_MS = 35;

/**
 * Motivo original y alegre: tres notas ascendentes del acorde de Do (Do-Mi-Sol), con ataque y
 * caída suaves, que terminan antes del segundo. No es una melodía de otro juego.
 */
export const CORRECT_FREQUENCIES = Object.freeze([523.25, 659.25, 783.99]);

/** Nota grave, corta y suave del error: acompaña, no castiga. */
export const WRONG_FREQUENCY = 196;

/** Plan del acierto: cada nota con su inicio, duración y volumen de pico. */
export function correctMotif() {
	return {
		kind: "correct",
		wave: "sine",
		notes: CORRECT_FREQUENCIES.map((frequency, index) => ({
			frequency,
			startAt: index * 0.12,
			durationMs: 180,
			peak: 0.16,
		})),
	};
}

/** Plan del error: una sola nota grave y corta, más suave que el acierto. */
export function wrongTone() {
	return { kind: "wrong", wave: "triangle", notes: [{ frequency: WRONG_FREQUENCY, startAt: 0, durationMs: 260, peak: 0.1 }] };
}

/** Silencio recordado; cualquier problema del almacenamiento deja el sonido encendido. */
export function readStoredMuted(storage, key = FEEDBACK_MUTED_KEY) {
	try {
		return storage?.getItem?.(key) === "true";
	} catch {
		return false;
	}
}

/** Guarda el silencio; devuelve `false` si el navegador no deja escribir. */
export function writeStoredMuted(storage, muted, key = FEEDBACK_MUTED_KEY) {
	try {
		storage?.setItem?.(key, muted ? "true" : "false");
		return true;
	} catch {
		return false;
	}
}

/** Navegador real: el constructor disponible, o `null` si el equipo no trae Web Audio. */
function defaultAudioContext() {
	const Constructor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
	return typeof Constructor === "function" ? new Constructor() : null;
}

/** Una nota con envolvente suave: sin chasquidos ni volumen que sorprenda. */
function scheduleNote(context, wave, note, base) {
	const startAt = base + note.startAt;
	const level = note.peak;
	const oscillator = context.createOscillator();
	const gain = context.createGain();
	oscillator.type = wave;
	oscillator.frequency.setValueAtTime(note.frequency, startAt);
	gain.gain.setValueAtTime(0.0001, startAt);
	gain.gain.linearRampToValueAtTime(level, startAt + 0.02);
	gain.gain.exponentialRampToValueAtTime(0.0001, startAt + note.durationMs / 1_000);
	oscillator.connect(gain);
	gain.connect(context.destination);
	oscillator.start(startAt);
	oscillator.stop(startAt + note.durationMs / 1_000);
}

/**
 * Control de la retroalimentación del jugador. Se crea una vez por vista y no abre audio
 * hasta que la persona toca el tablero (`prime()`), nunca al construir la pantalla.
 */
export function createAnswerFeedback({ storage, createAudioContext, vibrate, now } = {}) {
	let muted = readStoredMuted(storage);
	let context;
	let disposed = false;
	const factory = typeof createAudioContext === "function" ? createAudioContext : defaultAudioContext;
	const clock = typeof now === "function" ? now : () => Date.now();

	function ensureContext() {
		if (context || disposed) return context ?? null;
		try {
			context = factory() ?? null;
		} catch {
			context = null;
		}
		return context;
	}

	function wake(target) {
		if (!target) return null;
		if (target.state === "suspended") Promise.resolve(target.resume?.()).catch(() => {});
		return target;
	}

	/**
	 * Gesto real del jugador (el toque de la selección): crea y desbloquea el `AudioContext`
	 * dentro del evento, que es lo que iOS exige. En silencio no abre audio.
	 */
	function prime() {
		if (muted || disposed) return false;
		return wake(ensureContext()) !== null;
	}

	function play(plan) {
		if (muted || disposed) return { kind: plan.kind, played: false, muted, vibrated: false, notes: [] };
		const target = wake(ensureContext());
		if (!target) return { kind: plan.kind, played: false, muted: false, vibrated: false, notes: [] };
		const base = typeof target.currentTime === "number" && Number.isFinite(target.currentTime) ? target.currentTime : clock() / 1_000;
		for (const note of plan.notes) scheduleNote(target, plan.wave, note, base);
		return { kind: plan.kind, played: true, muted: false, vibrated: false, notes: plan.notes.map((note) => note.frequency) };
	}

	function buzz(pattern) {
		if (typeof vibrate !== "function") return false;
		try {
			return vibrate(pattern) === true;
		} catch {
			return false;
		}
	}

	/** Acierto: motivo alegre y vibración breve donde el equipo la tenga (Android). */
	function correct() {
		const result = play(correctMotif());
		return { ...result, vibrated: result.played ? buzz(CORRECT_VIBRATION_MS) : false };
	}

	/** Error: sólo el tono grave; nunca vibra ni marca el teléfono. */
	function wrong() {
		return play(wrongTone());
	}

	function setMuted(value) {
		muted = Boolean(value);
		writeStoredMuted(storage, muted);
		return muted;
	}

	return {
		prime,
		correct,
		wrong,
		setMuted,
		toggleMute() {
			return setMuted(!muted);
		},
		get muted() {
			return muted;
		},
		dispose() {
			disposed = true;
			try {
				context?.close?.();
			} catch {
				// El navegador ya pudo cerrar el audio; no hay nada más que liberar.
			}
			context = undefined;
		},
	};
}
