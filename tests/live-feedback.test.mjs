import test from "node:test";
import assert from "node:assert/strict";
import {
	CORRECT_VIBRATION_MS,
	FEEDBACK_MUTED_KEY,
	correctMotif,
	createAnswerFeedback,
	readStoredMuted,
	wrongTone,
	writeStoredMuted,
} from "../src/live/round/feedback.js";

/** AudioContext falso: registra osciladores, tipos de onda, arranques y paradas. */
function fakeAudio() {
	const oscillators = [];
	const calls = [];
	const context = {
		state: "suspended",
		currentTime: 0,
		destination: { label: "destination" },
		resume() { calls.push("resume"); context.state = "running"; return Promise.resolve(); },
		close() { calls.push("close"); context.state = "closed"; return Promise.resolve(); },
		createGain() {
			return {
				gain: {
					setValueAtTime() {},
					linearRampToValueAtTime() {},
					exponentialRampToValueAtTime() {},
				},
				connect() {},
			};
		},
		createOscillator() {
			const oscillator = {
				type: "sine",
				frequency: { setValueAtTime(value) { oscillator.value = value; } },
				connect() {},
				start(at) { oscillator.startAt = at; calls.push("start"); },
				stop(at) { oscillator.stopAt = at; },
			};
			oscillators.push(oscillator);
			return oscillator;
		},
	};
	return { context, oscillators, calls };
}

function fakeStorage(initial = {}) {
	const store = new Map(Object.entries(initial));
	return {
		getItem: (key) => (store.has(key) ? store.get(key) : null),
		setItem: (key, value) => { store.set(key, String(value)); },
		store,
	};
}

test("el motivo correcto son tres notas ascendentes y suaves de menos de un segundo", () => {
	const motif = correctMotif();
	assert.equal(motif.kind, "correct");
	assert.equal(motif.notes.length, 3);
	const frequencies = motif.notes.map((note) => note.frequency);
	assert.deepEqual([...frequencies].sort((left, right) => left - right), frequencies, "las notas suben");
	assert.equal(new Set(frequencies).size, 3, "tres alturas distintas");
	const end = Math.max(...motif.notes.map((note) => note.startAt + note.durationMs / 1_000));
	assert.ok(end < 1, `el motivo dura menos de un segundo (${end})`);
	assert.equal(motif.notes[0].startAt, 0);
	// Melodía original, no una copia de otro juego: sólo los tres grados del acorde.
	assert.deepEqual(frequencies, [523.25, 659.25, 783.99]);
	assert.ok(motif.notes.every((note) => note.peak > 0 && note.peak <= 0.25), "volumen suave");
});

test("el tono equivocado es una sola nota baja y corta, sin castigo", () => {
	const tone = wrongTone();
	assert.equal(tone.kind, "wrong");
	assert.equal(tone.notes.length, 1, "una sola nota");
	const [note] = tone.notes;
	assert.ok(note.frequency < correctMotif().notes[0].frequency, "más grave que el motivo correcto");
	assert.equal(note.frequency, 196);
	assert.ok(note.durationMs <= 300, "corta");
	assert.ok(note.peak <= 0.12, "más suave que el acierto");
});

test("sin gesto previo no se crea ningún AudioContext", () => {
	let created = 0;
	const audio = fakeAudio();
	const feedback = createAnswerFeedback({
		createAudioContext: () => { created += 1; return audio.context; },
		storage: fakeStorage(),
		vibrate: undefined,
	});
	assert.equal(created, 0, "construir la vista no abre audio (iOS lo bloquea)");
	assert.equal(feedback.muted, false);
	// Un toque real (el gesto de la selección) prepara el contexto una sola vez.
	assert.equal(feedback.prime(), true);
	assert.equal(feedback.prime(), true);
	assert.equal(created, 1, "el contexto se crea una sola vez");
	assert.equal(audio.context.state, "running", "el gesto lo deja andando");
	feedback.dispose();
	assert.equal(audio.context.state, "closed");
});

test("el acierto suena con tres notas ascendentes y vibra corto cuando está disponible", () => {
	const audio = fakeAudio();
	const patterns = [];
	const feedback = createAnswerFeedback({
		createAudioContext: () => audio.context,
		storage: fakeStorage(),
		vibrate: (pattern) => { patterns.push(pattern); return true; },
	});
	feedback.prime();
	const result = feedback.correct();
	assert.equal(result.kind, "correct");
	assert.equal(result.played, true);
	assert.equal(result.vibrated, true);
	assert.deepEqual(patterns, [CORRECT_VIBRATION_MS]);
	assert.ok(CORRECT_VIBRATION_MS > 0 && CORRECT_VIBRATION_MS <= 60, "vibración breve");
	assert.equal(audio.oscillators.length, 3);
	const frequencies = audio.oscillators.map((oscillator) => oscillator.value);
	assert.deepEqual([...frequencies].sort((left, right) => left - right), frequencies);
	assert.ok(audio.oscillators.every((oscillator) => oscillator.type === "sine"));
	assert.ok(audio.oscillators.every((oscillator) => oscillator.stopAt < 1), "todo el motivo dura menos de un segundo");
});

test("el error suena grave y no vibra", () => {
	const audio = fakeAudio();
	const patterns = [];
	const feedback = createAnswerFeedback({
		createAudioContext: () => audio.context,
		storage: fakeStorage(),
		vibrate: (pattern) => { patterns.push(pattern); return true; },
	});
	feedback.prime();
	const result = feedback.wrong();
	assert.equal(result.kind, "wrong");
	assert.equal(result.played, true);
	assert.deepEqual(patterns, [], "el error no hace vibrar el teléfono");
	assert.equal(audio.oscillators.length, 1);
	assert.equal(audio.oscillators[0].value, 196);
});

test("iOS sin vibración: el sonido sigue y no se rompe nada", () => {
	const audio = fakeAudio();
	const feedback = createAnswerFeedback({ createAudioContext: () => audio.context, storage: fakeStorage() });
	feedback.prime();
	const result = feedback.correct();
	assert.equal(result.played, true);
	assert.equal(result.vibrated, false, "sin navigator.vibrate no hay vibración");
	assert.equal(audio.oscillators.length, 3);
	feedback.dispose();
});

test("el silencio se guarda, apaga el sonido y no crea audio ni vibra", () => {
	const audio = fakeAudio();
	const patterns = [];
	let created = 0;
	const storage = fakeStorage();
	const feedback = createAnswerFeedback({
		createAudioContext: () => { created += 1; return audio.context; },
		storage,
		vibrate: (pattern) => { patterns.push(pattern); return true; },
	});
	assert.equal(feedback.toggleMute(), true);
	assert.equal(storage.getItem(FEEDBACK_MUTED_KEY), "true", "el silencio se recuerda en este navegador");
	assert.equal(feedback.muted, true);
	const silent = feedback.correct();
	assert.equal(silent.played, false);
	assert.equal(silent.vibrated, false);
	assert.equal(created, 0, "en silencio ni siquiera se abre el audio");
	assert.equal(feedback.wrong().played, false);
	assert.deepEqual(patterns, []);
	assert.equal(feedback.toggleMute(), false);
	assert.equal(storage.getItem(FEEDBACK_MUTED_KEY), "false");
	assert.equal(feedback.correct().played, true, "al reactivar vuelve el sonido");
	assert.equal(created, 1);
	feedback.dispose();
});

test("el silencio recordado se lee al abrir la vista", () => {
	const audio = fakeAudio();
	const storage = fakeStorage({ [FEEDBACK_MUTED_KEY]: "true" });
	const feedback = createAnswerFeedback({ createAudioContext: () => audio.context, storage });
	assert.equal(feedback.muted, true);
	assert.equal(feedback.correct().played, false);
	assert.equal(audio.oscillators.length, 0);
});

test("un almacenamiento roto no rompe el silencio", () => {
	const broken = { getItem() { throw new Error("bloqueado"); }, setItem() { throw new Error("bloqueado"); } };
	assert.equal(readStoredMuted(broken), false);
	assert.equal(writeStoredMuted(broken, true), false);
	assert.equal(readStoredMuted(undefined), false);
	const feedback = createAnswerFeedback({ createAudioContext: () => fakeAudio().context, storage: broken });
	assert.equal(feedback.toggleMute(), true);
	assert.equal(feedback.muted, true);
	feedback.dispose();
});
