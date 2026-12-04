// Configuración del lobby: exactamente dos modos, y nada más.
//
// - `emulator` (modo «emulador»): el comportamiento de esta fase. Sólo host loopback, sólo
//   `?modo=emulador`, sólo el proyecto demo y los emuladores locales.
// - `publico` (modo «público»): el sitio publicado de GitHub Pages, con el interruptor de
//   compilación encendido y la configuración pública real del proyecto JLA. Ese modo **no se
//   puede pedir por enlace**: lo deciden el origen y la ruta exactos de la página más el
//   interruptor de este archivo. Con el interruptor apagado (el estado comprometido), el
//   host público falla cerrado.
//
// Cualquier otra combinación falla cerrada antes de inicializar el SDK: no hay respaldo
// silencioso, ni lectura de credenciales, variables de entorno o configuración privada.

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

/**
 * Interruptor de compilación del modo público. **Encendido**: el sitio publicado ya se habilitó.
 * Es el único lugar donde se enciende o se apaga el modo público. Volver a `false` es la
 * reversión del lado del cliente (README: «Modo público»); no cambia las reglas desplegadas.
 */
export const LIVE_PUBLIC_ENABLED = true;

/**
 * Sitio publicado del proyecto. El modo público exige este origen **y** esta ruta exactos
 * (README: `https://d-yanez.github.io/jla-dinamicas-biblicas/`).
 */
export const LIVE_PAGES_ORIGIN = "https://d-yanez.github.io";
export const LIVE_PAGES_BASE_PATH = "/jla-dinamicas-biblicas/";

/** Proyecto real del cliente. Administrar reglas o desplegar queda fuera del cliente. */
export const LIVE_PUBLIC_PROJECT_ID = "jla-dinamicas-biblicas";
export const LIVE_PUBLIC_DATABASE_NAMESPACE = `${LIVE_PUBLIC_PROJECT_ID}-default-rtdb`;

/**
 * Configuración pública del cliente (incluida la API key pública del SDK): no es una
 * credencial administrativa. Repite los valores de `firebase/client-config.public.json`
 * porque un módulo del navegador no puede importar JSON sin atributos de importación;
 * `tests/firebase-client-config.public.test.mjs` falla si los dos archivos se desincronizan.
 */
export const LIVE_PUBLIC_CONFIG = Object.freeze({
	mode: "publico",
	projectId: LIVE_PUBLIC_PROJECT_ID,
	messagingSenderId: "782246546380",
	apiKey: "AIzaSyAw-8xReR_eNGT7UlzufCHHY5yHFEVKoQY",
	authDomain: "jla-dinamicas-biblicas.firebaseapp.com",
	appId: "1:782246546380:web:f3ea59bb8563683f63ab69",
	databaseURL: `https://${LIVE_PUBLIC_DATABASE_NAMESPACE}.firebaseio.com`,
});

/** Mensaje exacto del interruptor apagado: es el estado comprometido del sitio. */
export const LIVE_PUBLIC_DISABLED_MESSAGE = "El modo en vivo todavía no está habilitado";

const PUBLIC_ONLY_ON_PAGES_MESSAGE = `El modo en vivo sólo se habilita en el sitio publicado (${LIVE_PAGES_ORIGIN}${LIVE_PAGES_BASE_PATH}). Para probar en tu equipo usá ?modo=emulador con los emuladores locales.`;
const PUBLIC_NOT_REQUESTABLE_MESSAGE = "El modo público no se puede pedir con un enlace: sólo se habilita en el sitio publicado y con el interruptor de compilación encendido.";
const PUBLIC_NOT_LOCAL_MESSAGE = "La configuración pública del lobby no se usa desde un host local: en tu equipo el lobby sólo corre con ?modo=emulador.";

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

/**
 * `resolveLiveMode({ mode, hostname, origin, basePath, projectId, publicEnabled })`.
 *
 * Es el único punto de decisión entre los dos modos del lobby:
 * - `mode === "emulator"` (el `?modo=emulador` de la ruta) resuelve el emulador con
 *   `resolveLiveConfig`, sin mirar la página publicada.
 * - Cualquier otro modo de la ruta (`"disabled"`) intenta el modo público, que exige
 *   `publicEnabled === true` **y** el origen y la ruta publicados exactos. Un modo pedido
 *   explícitamente (`"publico"`, `"auto"`, `"production"`, un booleano) nunca habilita el
 *   sitio: no hay enlace que fuerce el modo público.
 */
export function resolveLiveMode({ mode, hostname, origin, basePath, projectId, publicEnabled = LIVE_PUBLIC_ENABLED } = {}) {
	if (mode === "emulator") {
		return resolveLiveConfig({ mode, hostname, projectId: projectId ?? LIVE_DEMO_PROJECT_ID });
	}
	if (mode !== "disabled" && mode !== undefined) {
		throw new LiveError(LIVE_ERROR.productionDisabled, PUBLIC_NOT_REQUESTABLE_MESSAGE);
	}
	return resolvePublicLiveConfig({ hostname, origin, basePath, projectId, publicEnabled });
}

/** ¿La página es exactamente el sitio publicado del proyecto? Origen y ruta, sin prefijos. */
export function isPagesSite({ origin, basePath } = {}) {
	return origin === LIVE_PAGES_ORIGIN && basePath === LIVE_PAGES_BASE_PATH;
}

/**
 * `resolvePublicLiveConfig({ hostname, origin, basePath, projectId, publicEnabled })`.
 *
 * Falla cerrada en este orden: proyecto que no es el real (el demo del emulador incluido),
 * host local con configuración pública, origen o ruta distinta de la publicada, e
 * interruptor apagado. Sólo entonces devuelve la configuración pública.
 */
export function resolvePublicLiveConfig({ hostname, origin, basePath, projectId, publicEnabled = LIVE_PUBLIC_ENABLED } = {}) {
	if (projectId !== undefined && projectId !== LIVE_PUBLIC_PROJECT_ID) {
		throw new LiveError(
			LIVE_ERROR.emulatorOnly,
			`El modo público sólo usa el proyecto ${LIVE_PUBLIC_PROJECT_ID}: ${JSON.stringify(projectId)} no puede correr en el sitio publicado.`,
		);
	}
	if (isLoopbackHostname(hostname)) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, PUBLIC_NOT_LOCAL_MESSAGE);
	}
	if (!isPagesSite({ origin, basePath })) {
		throw new LiveError(LIVE_ERROR.productionDisabled, PUBLIC_ONLY_ON_PAGES_MESSAGE);
	}
	if (publicEnabled !== true) {
		throw new LiveError(LIVE_ERROR.productionDisabled, LIVE_PUBLIC_DISABLED_MESSAGE);
	}
	return LIVE_PUBLIC_CONFIG;
}

/** Guardia de último momento antes de tocar el SDK, para los dos modos. */
export function assertLiveConfig(config) {
	if (!config || (config.mode !== "emulator" && config.mode !== "publico")) {
		throw new LiveError(LIVE_ERROR.productionDisabled, LIVE_PUBLIC_DISABLED_MESSAGE);
	}
	if (config.mode === "emulator") return assertEmulatorConfig(config);
	if (config.projectId !== LIVE_PUBLIC_PROJECT_ID || !String(config.databaseURL ?? "").includes(LIVE_PUBLIC_DATABASE_NAMESPACE)) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, "La configuración pública del lobby no es la del proyecto JLA.");
	}
	if (typeof config.apiKey !== "string" || config.apiKey.length === 0 || typeof config.authDomain !== "string" || config.authDomain.length === 0) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, "La configuración pública del lobby está incompleta.");
	}
	return config;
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
