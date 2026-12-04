import assert from "node:assert/strict";
import { test } from "node:test";

import {
	LIVE_SETUP_STORAGE_KEY,
	readStoredLiveSetup,
	writeStoredLiveSetup,
} from "../src/core/sopa-live-storage.js";
import { createDefaultSetup, generateLivePreviews } from "../src/core/sopa-live-setup.js";

function memoryStorage(initial = {}) {
	const data = new Map(Object.entries(initial));
	return {
		data,
		getItem(key) {
			return data.has(key) ? data.get(key) : null;
		},
		setItem(key, value) {
			data.set(key, String(value));
		},
	};
}

function approvedSetup() {
	const generated = generateLivePreviews(createDefaultSetup());
	assert.equal(generated.ok, true, generated.ok ? "" : generated.error);
	return generated.state;
}

test("la configuración local usa su propia clave versionada", () => {
	assert.equal(LIVE_SETUP_STORAGE_KEY, "jla.v2.sopa.liveSetup");
	const storage = memoryStorage();
	const result = readStoredLiveSetup(storage);
	assert.equal(result.ok, true);
	assert.equal(result.stored, false);
	assert.deepEqual(result.state.words.map((word) => word.text), createDefaultSetup().words.map((word) => word.text));
	assert.equal(result.state.words.length, 10);
});

test("guardar y leer conserva palabras, nivel, variantes y la aprobada", () => {
	const storage = memoryStorage();
	const setup = approvedSetup();
	const chosen = setup.previews[2];
	const state = { ...setup, selectedVariantId: chosen.id, approvedVariantId: chosen.id };

	const written = writeStoredLiveSetup(state, storage);
	assert.deepEqual(written, { ok: true });
	assert.ok(storage.data.has("jla.v2.sopa.liveSetup"), "se escribe en la clave propia");
	const raw = JSON.parse(storage.data.get("jla.v2.sopa.liveSetup"));
	assert.equal(raw.version, 1);
	assert.equal(raw.size, 12, "S19: el tablero guardado es de 12 × 12");
	assert.equal(raw.wordCount, 10);
	assert.equal(raw.approvedVariantId, chosen.id);

	const read = readStoredLiveSetup(storage);
	assert.equal(read.ok, true, read.warnings.join(" "));
	assert.equal(read.stored, true);
	assert.equal(read.state.approvedVariantId, chosen.id);
	assert.equal(read.state.difficulty, setup.difficulty);
	assert.deepEqual(read.state.previews.map((variant) => variant.grid), setup.previews.map((variant) => variant.grid));
});

test("un tablero guardado de 20 × 20 no rompe la pantalla: pide volver a aprobar", () => {
	const setup = approvedSetup();
	const chosen = setup.previews[0];
	const stale = {
		version: 1,
		size: 20,
		wordCount: 10,
		difficulty: "facil",
		words: ["FE", "CRUZ", "PODER", "CRISTO", "GRACIA", "PECADO", "JUSTICIA", "EVANGELIO", "SALVACIÓN", "RECONCILIACIÓN"].map((text, index) => ({ id: `sopa-live-${index + 1}`, text })),
		previews: [],
		selectedVariantId: chosen.id,
		approvedVariantId: chosen.id,
		savedAt: new Date().toISOString(),
	};
	const storage = memoryStorage({ "jla.v2.sopa.liveSetup": JSON.stringify(stale) });
	const result = readStoredLiveSetup(storage);
	assert.equal(result.stored, true, "el registro viejo existe y se leyó");
	assert.equal(result.ok, false, "no se acepta como tablero actual");
	assert.deepEqual(result.state.previews, [], "ninguna variante de 20 × 20 se muestra");
	assert.equal(result.state.approvedVariantId, "", "la aprobación vieja se retira: hay que volver a aprobar");
	assert.equal(result.state.words.length, 10, "la pantalla sigue usable con diez palabras");
	assert.ok(result.warnings.length > 0, "el motivo se comunica en la pantalla");
});

test("no toca las claves clásicas ni las preferencias", () => {
	const storage = memoryStorage({ "jla.prefs": '{"displaySize":"normal"}', "otra.clave": "valor" });
	const before = new Map(storage.data);
	const written = writeStoredLiveSetup(approvedSetup(), storage);
	assert.deepEqual(written, { ok: true });
	assert.equal(storage.data.get("jla.prefs"), before.get("jla.prefs"), "las preferencias quedan intactas");
	assert.equal(storage.data.get("otra.clave"), before.get("otra.clave"));
	assert.deepEqual([...storage.data.keys()].sort(), ["jla.prefs", "jla.v2.sopa.liveSetup", "otra.clave"]);
});

test("una configuración dañada vuelve a los valores por defecto con un aviso", () => {
	const storage = memoryStorage({ "jla.v2.sopa.liveSetup": "{ esto no es JSON" });
	const result = readStoredLiveSetup(storage);
	assert.equal(result.ok, false);
	assert.equal(result.stored, true);
	assert.equal(typeof result.error, "string");
	assert.match(result.error, /dañada/u);
	assert.equal(result.state.words.length, 10);
	assert.equal(result.state.approvedVariantId, "");
});

test("si el navegador no deja leer, se informa y se usan los valores por defecto", () => {
	const storage = {
		getItem() {
			throw new Error("SecurityError");
		},
		setItem() {},
	};
	const result = readStoredLiveSetup(storage);
	assert.equal(result.ok, false);
	assert.equal(result.stored, false);
	assert.match(result.error, /no permitió leer/u);
	assert.equal(result.state.words.length, 10);
});

test("si el navegador no deja guardar, se informa y la configuración en memoria no se altera", () => {
	const storage = {
		getItem() {
			return null;
		},
		setItem() {
			throw new Error("QuotaExceededError");
		},
	};
	const state = approvedSetup();
	const before = JSON.stringify(state);
	const result = writeStoredLiveSetup(state, storage);
	assert.equal(result.ok, false);
	assert.match(result.error, /rechazó el guardado/u);
	assert.equal(JSON.stringify(state), before, "los datos escritos por el usuario se conservan");
	assert.equal(state.words.length, 10);
	assert.equal(state.approvedVariantId, "");
});

test("sin almacenamiento disponible no se rompe", () => {
	const read = readStoredLiveSetup(null);
	assert.equal(read.ok, false);
	assert.equal(read.state.words.length, 10);
	const written = writeStoredLiveSetup(approvedSetup(), null);
	assert.equal(written.ok, false);
	assert.match(written.error, /almacenamiento local/u);
});
