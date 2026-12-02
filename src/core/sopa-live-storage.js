// Versioned storage for the local sopa board setup.
//
// This is deliberately a separate `localStorage` key: the classic activities live in
// IndexedDB, the interface preferences in `jla.prefs`, and this preparatory setup must
// never write to either of them. Access itself is guarded because a browser can refuse
// even looking at `localStorage`; a failed read or write is reported to the caller so
// the screen can say the change was not saved instead of pretending it was.

import { createDefaultSetup, restoreLiveSetup, serializeLiveSetup } from "./sopa-live-setup.js";

export const LIVE_SETUP_STORAGE_KEY = "jla.v2.sopa.liveSetup";

function resolveStorage(storage) {
	if (storage === null) return null;
	if (storage !== undefined) return storage;
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

const NO_STORAGE = "Este navegador no tiene almacenamiento local disponible.";

/**
 * Reads the stored setup. Returns a usable state in every case plus what happened:
 * `stored` tells whether a record existed, `ok` is false when it could not be read or
 * had to be repaired, and `error`/`warnings` explain it. Restoration itself is the
 * model's job; this module only guards the browser call.
 */
export function readStoredLiveSetup(storage) {
	const target = resolveStorage(storage);
	if (!target) {
		return { ok: false, stored: false, error: NO_STORAGE, state: createDefaultSetup(), warnings: [] };
	}
	let raw = null;
	try {
		raw = target.getItem(LIVE_SETUP_STORAGE_KEY) ?? null;
	} catch {
		return {
			ok: false,
			stored: false,
			error: "El navegador no permitió leer la configuración guardada.",
			state: createDefaultSetup(),
			warnings: [],
		};
	}
	if (typeof raw !== "string" || raw.length === 0) {
		return { ok: true, stored: false, state: createDefaultSetup(), warnings: [] };
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {
			ok: false,
			stored: true,
			error: "La configuración guardada está dañada y no se pudo leer.",
			state: createDefaultSetup(),
			warnings: [],
		};
	}
	const restored = restoreLiveSetup(parsed);
	return { ...restored, stored: true };
}

/** Writes the setup. Returns { ok } or { ok: false, error }; it never mutates `state`. */
export function writeStoredLiveSetup(state, storage) {
	const target = resolveStorage(storage);
	if (!target) {
		return { ok: false, error: NO_STORAGE };
	}
	try {
		target.setItem(LIVE_SETUP_STORAGE_KEY, JSON.stringify(serializeLiveSetup(state)));
		return { ok: true };
	} catch {
		return { ok: false, error: "El navegador rechazó el guardado. Los cambios quedan solo en esta pantalla." };
	}
}
