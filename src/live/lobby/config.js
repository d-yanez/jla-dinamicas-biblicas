// Configuración del lobby: emulador local, proyecto demo, y nada más.
//
// En esta fase la versión en vivo está deshabilitada contra Firebase real. La
// configuración sólo se resuelve cuando el llamador pide explícitamente el modo
// `emulator`, desde un host loopback y para el proyecto demo. Cualquier otra cosa falla
// cerrada antes de inicializar el SDK: no hay respaldo silencioso ni lectura de
// credenciales, configuración real ni variables de entorno.

import { LIVE_ERROR, LiveError } from "./errors.js";

/** Proyecto demo del emulador. Nunca es el proyecto real de JLA. */
export const LIVE_DEMO_PROJECT_ID = "demo-jla-live-lobby";

/** El emulador de base de datos activa este namespace para el proyecto demo. */
export const LIVE_DEMO_DATABASE_NAMESPACE = `${LIVE_DEMO_PROJECT_ID}-default-rtdb`;

export const LIVE_LOOPBACK_HOSTS = Object.freeze(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Puertos locales documentados; también son los del `firebase.json` de `firebase/live`. */
export const LIVE_EMULATOR_PORTS = Object.freeze({ auth: 9299, database: 9200, hub: 9400 });

export const LIVE_EMULATOR_CONFIG = Object.freeze({
	mode: "emulator",
	projectId: LIVE_DEMO_PROJECT_ID,
	apiKey: "demo-jla-live-lobby-api-key",
	authDomain: `${LIVE_DEMO_PROJECT_ID}.firebaseapp.com`,
	databaseURL: `https://${LIVE_DEMO_DATABASE_NAMESPACE}.firebaseio.com`,
	authEmulatorUrl: `http://127.0.0.1:${LIVE_EMULATOR_PORTS.auth}`,
	databaseEmulator: Object.freeze({ host: "127.0.0.1", port: LIVE_EMULATOR_PORTS.database }),
});

export function isLoopbackHostname(hostname) {
	return typeof hostname === "string" && LIVE_LOOPBACK_HOSTS.includes(hostname.toLowerCase());
}

/**
 * `resolveLiveConfig({ mode, hostname, projectId })`.
 *
 * `mode` debe ser exactamente `"emulator"` (un booleano suelto o `"auto"` no alcanzan:
 * el respaldo silencioso es lo que hay que evitar). `hostname` debe ser loopback y el
 * proyecto, el demo. En cualquier otro caso lanza `LIVE_PRODUCTION_DISABLED` o
 * `LIVE_EMULATOR_ONLY` y no se inicializa nada.
 */
export function resolveLiveConfig({ mode, hostname, projectId } = {}) {
	if (mode !== "emulator") {
		throw new LiveError(
			LIVE_ERROR.productionDisabled,
			"El modo en vivo todavía no está habilitado contra Firebase real: en esta fase sólo funciona el emulador local.",
		);
	}
	if (!isLoopbackHostname(hostname)) {
		throw new LiveError(
			LIVE_ERROR.emulatorOnly,
			"El lobby en vivo sólo se conecta al emulador local (localhost, 127.0.0.1 o ::1).",
		);
	}
	if (projectId !== LIVE_DEMO_PROJECT_ID) {
		throw new LiveError(
			LIVE_ERROR.emulatorOnly,
			`El lobby en vivo sólo usa el proyecto demo ${LIVE_DEMO_PROJECT_ID}.`,
		);
	}
	return LIVE_EMULATOR_CONFIG;
}

/** Guardia de último momento antes de tocar el SDK. */
export function assertEmulatorConfig(config) {
	if (!config || config.mode !== "emulator" || config.projectId !== LIVE_DEMO_PROJECT_ID) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, "La configuración del lobby no es la del emulador demo.");
	}
	if (!String(config.databaseURL ?? "").includes(LIVE_DEMO_DATABASE_NAMESPACE)) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, "La base del lobby no apunta al namespace demo del emulador.");
	}
	return config;
}
