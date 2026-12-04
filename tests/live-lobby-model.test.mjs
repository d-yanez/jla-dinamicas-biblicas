// Pruebas puras del lobby en vivo: sin emuladores, sin red, sin `window`.
//
// Cubren las decisiones que se pueden decidir sin servidor: validación previa, generación
// del código, forma exacta de los payloads, configuración a prueba de producción y estado
// derivado (lista, conectados, vencimiento).

import assert from "node:assert/strict";
import { test } from "node:test";

import {
	AVATAR_IDS,
	CODE_ATTEMPT_COOLDOWN_MS,
	CODE_ATTEMPT_VALID_MS,
	LIVE_EMULATOR_CONFIG,
	ROOM_TTL_MS,
	SEAT_CAPACITY,
	SERVER_TIMESTAMP,
	availableSeats,
	buildCloseUpdate,
	buildCodeAttemptUpdate,
	buildDemoGoogleIdToken,
	buildFinishUpdate,
	buildJoinUpdate,
	buildJoinUrl,
	buildKickUpdate,
	buildLockUpdate,
	buildPresenceUpdate,
	buildProjectorUrl,
	buildRoomCreateUpdate,
	buildViewerUpdate,
	codeAttemptPath,
	connectedMemberUids,
	countConnectedPlayers,
	createCodeCandidates,
	createLiveClient,
	deriveRoster,
	formatScore,
	generateRoomCode,
	isRoomExpired,
	isSeat,
	joinBlockReason,
	LIVE_ERROR,
	LIVE_PAGES_BASE_PATH,
	LIVE_PAGES_ORIGIN,
	LiveError,
	liveRoomLinks,
	lobbyCopy,
	normalizeAlias,
	podiumEntries,
	prepareBoardArtifact,
	reconnectBlockReason,
	resultLine,
	resolveLiveConfig,
	roomExpiresAt,
	seatCandidates,
	summarizeLobby,
	validateAlias,
	validateAvatar,
	validateCode,
	validateJoinInput,
	validateTitle,
} from "../src/live/lobby/index.js";
import { approvedSetup } from "./live-lobby/helpers.mjs";

// --- alias, avatar y título -------------------------------------------------

test("el alias acepta 2..20 caracteres con acentos, números, espacio, guion y guion bajo", () => {
	for (const alias of ["Fe", "José Pérez", "María-José_2", "ÁÉÍÓÚÑ", "Ana 3"]) {
		const result = validateAlias(alias);
		assert.equal(result.ok, true, `${alias}: ${result.error}`);
		assert.equal(result.alias, alias);
	}
});

test("el alias se normaliza a NFC antes de compararse", () => {
	const decomposed = "Jose\u0301 Pe\u0301rez";
	assert.equal(normalizeAlias(decomposed), "José Pérez");
	assert.equal(validateAlias(decomposed).alias, "José Pérez");
});

test("el alias rechaza vacío, corto, largo, signos, controles, emoji y etiquetas", () => {
	for (const [alias, label] of [
		["", "vacío"],
		["A", "un carácter"],
		["a".repeat(21), "21 caracteres"],
		["Ana<script>", "HTML"],
		["Ana <3", "signo menor"],
		["Ana\tPérez", "tabulador"],
		["Ana\u0000", "control"],
		["Ana😀", "emoji"],
		["Ana#1", "numeral"],
	]) {
		const result = validateAlias(alias);
		assert.equal(result.ok, false, `debió rechazar ${label}`);
		assert.equal(typeof result.error, "string");
	}
});

test("el alias cuenta caracteres, no unidades UTF-16, y recorta los extremos", () => {
	assert.equal(validateAlias("  Ana  ").alias, "Ana");
	assert.equal(validateAlias("a".repeat(20)).ok, true);
	assert.equal(validateAlias("á".repeat(20)).ok, true);
});

test("el avatar debe ser uno de los doce fijos y el título respeta el límite", () => {
	assert.equal(AVATAR_IDS.length, 12);
	for (const avatar of AVATAR_IDS) assert.equal(validateAvatar(avatar).ok, true);
	assert.equal(validateAvatar("dragon").ok, false);
	assert.equal(validateTitle("Sopa de la juventud").ok, true);
	assert.equal(validateTitle("").ok, false);
	assert.equal(validateTitle("x".repeat(61)).ok, false);
	assert.equal(validateTitle("Sala <b>").ok, false);
});

test("el código es exactamente seis dígitos y un número no sirve", () => {
	assert.equal(validateCode("000042").ok, true);
	assert.equal(validateCode("42").ok, false);
	assert.equal(validateCode(42).ok, false);
	assert.equal(validateCode("12345").ok, false);
	assert.equal(validateCode("1234567").ok, false);
});

test("alias inválido no prepara ningún ingreso (validación previa conjunta)", () => {
	assert.equal(validateJoinInput({ alias: "<b>", avatar: "dove" }).ok, false);
	assert.equal(validateJoinInput({ alias: "Ana", avatar: "dragon" }).ok, false);
	assert.equal(validateJoinInput({ alias: "Ana", avatar: "dove" }).ok, true);
});

// --- código de acceso -------------------------------------------------------

test("el código conserva ceros a la izquierda y usa sólo seis dígitos", () => {
	assert.equal(generateRoomCode(() => 42), "000042");
	assert.equal(generateRoomCode(() => 999999), "999999");
	for (let index = 0; index < 200; index += 1) {
		const code = generateRoomCode(() => Math.floor(Math.random() * 0x100000000));
		assert.match(code, /^[0-9]{6}$/u);
	}
});

test("el muestreo descarta los valores sesgados antes de quedarse con uno", () => {
	const draws = [4_294_500_000, 7];
	let index = 0;
	assert.equal(
		generateRoomCode(() => draws[index++]),
		"000007",
	);
});

test("una fuente aleatoria inválida o ausente nunca cae a Math.random", () => {
	assert.throws(() => generateRoomCode(() => -1), TypeError);
	assert.throws(() => generateRoomCode(() => 1.5), TypeError);
	assert.throws(() => generateRoomCode(() => 0x100000000), TypeError);
	const constant = () => 4_294_500_000;
	assert.throws(() => generateRoomCode(constant), /No se pudo generar/u);
});

test("los candidatos son distintos y acotados", () => {
	const codes = createCodeCandidates(5, () => 123);
	assert.ok(codes.length >= 1 && codes.length <= 5);
	assert.equal(new Set(codes).size, codes.length);
	assert.equal(createCodeCandidates(0).length, 1);
});

// --- tabla de butacas y estado derivado -------------------------------------

test("las butacas válidas son 0..29 y el intento está acotado", () => {
	assert.equal(isSeat(0), true);
	assert.equal(isSeat(29), true);
	assert.equal(isSeat(30), false);
	assert.equal(isSeat("29"), true);
	assert.deepEqual(seatCandidates(28, 4), [28, 29, 0, 1]);
	assert.equal(seatCandidates(0, 99).length, SEAT_CAPACITY);
});

test("el vencimiento sale del createdAt del servidor y el TTL constante", () => {
	const meta = { createdAt: 1_000, ttlMs: ROOM_TTL_MS };
	assert.equal(roomExpiresAt(meta), 1_000 + ROOM_TTL_MS);
	assert.equal(isRoomExpired(meta, 1_000 + ROOM_TTL_MS - 1), false);
	assert.equal(isRoomExpired(meta, 1_000 + ROOM_TTL_MS), true);
	assert.equal(isRoomExpired({}, 10), true);
});

test("el motivo de bloqueo distingue cerrada, finalizada, vencida y bloqueada", () => {
	const fresh = { status: "LOBBY", locked: false, createdAt: 1_000, ttlMs: ROOM_TTL_MS };
	assert.equal(joinBlockReason(fresh, 2_000), null);
	assert.equal(joinBlockReason({ ...fresh, locked: true }, 2_000), "locked");
	assert.equal(joinBlockReason({ ...fresh, status: "GAME_CANCELLED" }, 2_000), "cancelled");
	// S25: una sala finalizada tiene su propio motivo, no se confunde con «cerrada».
	assert.equal(joinBlockReason({ ...fresh, status: "FINISHED" }, 2_000), "finished");
	assert.equal(joinBlockReason(fresh, 1_000 + ROOM_TTL_MS), "expired");
	assert.equal(joinBlockReason(null, 2_000), "missing");
	// Reconectar no se bloquea por el candado, sí por el cierre, el final o el vencimiento.
	assert.equal(reconnectBlockReason({ ...fresh, locked: true }, 2_000), null);
	assert.equal(reconnectBlockReason({ ...fresh, status: "GAME_CANCELLED" }, 2_000), "cancelled");
	assert.equal(reconnectBlockReason({ ...fresh, status: "FINISHED" }, 2_000), "finished");
});

test("la lista se ordena por butaca y los conectados cuentan UIDs únicos de miembros", () => {
	const members = {
		u1: { uid: "u1", alias: "Ana", avatar: "dove", seat: "2" },
		u2: { uid: "u2", alias: "Beto", avatar: "lion", seat: "0" },
		incomplete: { alias: "sin butaca" },
	};
	const roster = deriveRoster(members);
	assert.deepEqual(
		roster.map((member) => [member.uid, member.seat]),
		[
			["u2", 0],
			["u1", 2],
		],
	);
	const presence = {
		u1: { connections: { a: { id: "a" }, b: { id: "b" } } },
		u2: { connections: {} },
		kicked: { connections: { c: { id: "c" } } },
	};
	assert.deepEqual(connectedMemberUids(members, presence), ["u1"]);
	assert.equal(countConnectedPlayers(members, presence), 1);
	assert.deepEqual(availableSeats(members), [1, ...Array.from({ length: 27 }, (_, index) => index + 3)]);
});

test("el resumen del lobby no expone el tablero privado", () => {
	const summary = summarizeLobby({
		meta: { roomId: "r1", code: "000042", title: "Sala", status: "LOBBY", locked: true, capacity: 30, createdAt: 1_000, ttlMs: ROOM_TTL_MS },
		members: { u1: { uid: "u1", alias: "Ana", avatar: "dove", seat: "3" } },
		presence: { u1: { connections: { c: { id: "c" } } } },
		nowMs: 2_000,
	});
	assert.equal(summary.seatsTaken, 1);
	assert.equal(summary.connectedCount, 1);
	assert.equal(summary.expiresAt, 1_000 + ROOM_TTL_MS);
	assert.equal("board" in summary, false);
	assert.equal("placements" in summary, false);
});

test("los enlaces de ingreso y de pantalla usan las rutas acordadas", () => {
	assert.equal(buildJoinUrl({ origin: "http://localhost:8000", code: "000042" }), "http://localhost:8000/#/juego/sopa/sala/000042");
	assert.equal(
		buildProjectorUrl({ origin: "http://localhost:8000", code: "000042" }),
		"http://localhost:8000/#/juego/sopa/pantalla/000042",
	);
	assert.equal(
		buildJoinUrl({ origin: "https://ejemplo.test", basePath: "/jla/", code: "123456" }),
		"https://ejemplo.test/jla/#/juego/sopa/sala/123456",
	);
});

// --- configuración: cerrada fuera del emulador ------------------------------

test("la configuración sólo se resuelve para el emulador demo en loopback", () => {
	const config = resolveLiveConfig({ mode: "emulator", hostname: "127.0.0.1", projectId: "demo-jla-live-lobby" });
	assert.equal(config, LIVE_EMULATOR_CONFIG);
	for (const hostname of ["localhost", "::1", "[::1]"]) {
		assert.equal(resolveLiveConfig({ mode: "emulator", hostname, projectId: "demo-jla-live-lobby" }).mode, "emulator");
	}
	assert.throws(() => resolveLiveConfig({ mode: "production", hostname: "127.0.0.1", projectId: "demo-jla-live-lobby" }), (error) => error.code === LIVE_ERROR.productionDisabled);
	assert.throws(() => resolveLiveConfig({ hostname: "127.0.0.1", projectId: "demo-jla-live-lobby" }), (error) => error.code === LIVE_ERROR.productionDisabled);
	assert.throws(() => resolveLiveConfig({ mode: "emulator", hostname: "sala.ejemplo.com", projectId: "demo-jla-live-lobby" }), (error) => error.code === LIVE_ERROR.emulatorOnly);
	assert.throws(() => resolveLiveConfig({ mode: "emulator", hostname: "127.0.0.1", projectId: "jla-dinamicas-biblicas" }), (error) => error.code === LIVE_ERROR.emulatorOnly);
});

test("la configuración demo apunta al namespace del emulador y no al proyecto real", () => {
	assert.match(LIVE_EMULATOR_CONFIG.databaseURL, /demo-jla-live-lobby-default-rtdb/u);
	assert.equal(LIVE_EMULATOR_CONFIG.databaseURL.includes("jla-dinamicas-biblicas"), false);
	assert.equal(LIVE_EMULATOR_CONFIG.mode, "emulator");
});

test("el cliente no acepta un UID como argumento: lo toma de la sesión del SDK", async () => {
	// No se inicializa nada: la falta de sesión se detecta antes de cualquier método.
	const client = await createLiveClient({
		...resolveLiveConfig({ mode: "emulator", hostname: "127.0.0.1", projectId: "demo-jla-live-lobby" }),
		firebase: { app: {}, auth: {}, database: {} },
		role: "player",
		config: LIVE_EMULATOR_CONFIG,
		// Los módulos falsos no alcanzan: initializeApp no existe.
	}).catch((error) => error);
	assert.ok(client instanceof Error);
	assert.match(String(client.message), /initializeApp|no es una función|undefined/u);
});

// --- modo público (T3): interruptor encendido, origen exacto y Google real ----

// Origen y ruta publicados del proyecto, tal como los documenta el README
// (`https://d-yanez.github.io/jla-dinamicas-biblicas/`).
const PAGES_ORIGIN = "https://d-yanez.github.io";
const PAGES_BASE_PATH = "/jla-dinamicas-biblicas/";

const loadConfig = () => import("../src/live/lobby/config.js");
const loadClient = () => import("../src/live/lobby/client.js");

/** Devuelve el error lanzado por una función síncrona, o `null` si no lanzó. */
function thrown(run) {
	try {
		run();
		return null;
	} catch (error) {
		return error;
	}
}

/**
 * SDK falso que registra cada llamada: ninguna prueba de este bloque toca la red ni el
 * SDK real. `values` simula las lecturas de la base y `writes` las escrituras.
 */
function recordingSdk({ uid = "goog-uid-1", popupError, values = {} } = {}) {
	const calls = [];
	const configs = [];
	const writes = [];
	const state = { currentUser: null, popupRedirectResolver: undefined };
	const databaseRef = {};
	// Igual que el SDK real: `initializeAuth` sin `popupRedirectResolver` deja el popup y el
	// redireccionamiento inutilizables (`auth/argument-error`).
	const browserPopupRedirectResolver = { type: "browserPopupRedirectResolver" };
	const missingResolver = () => Object.assign(new Error("Falta popupRedirectResolver"), { code: "auth/argument-error" });
	const appRef = { options: {} };
	class GoogleAuthProvider {
		constructor() { calls.push("newGoogleAuthProvider"); }
		static credential(token, accessToken) { calls.push("googleCredential"); return { token, accessToken }; }
	}
	const auth = {
		browserSessionPersistence: { type: "browserSession" },
		browserLocalPersistence: { type: "browserLocal" },
		inMemoryPersistence: { type: "memory" },
		GoogleAuthProvider,
		browserPopupRedirectResolver,
		initializeAuth(_app, deps = {}) { calls.push("initializeAuth"); state.popupRedirectResolver = deps.popupRedirectResolver; return auth; },
		connectAuthEmulator(_auth, url) { calls.push(`connectAuthEmulator:${url}`); },
		signInWithCredential() {
			calls.push("signInWithCredential");
			state.currentUser = { uid, providerData: [{ providerId: "google.com" }] };
			return Promise.resolve({ user: state.currentUser });
		},
		signInWithPopup() {
			calls.push("signInWithPopup");
			if (state.popupRedirectResolver !== browserPopupRedirectResolver) return Promise.reject(missingResolver());
			if (popupError) return Promise.reject(popupError);
			state.currentUser = { uid, providerData: [{ providerId: "google.com" }] };
			return Promise.resolve({ user: state.currentUser });
		},
		signInWithRedirect() {
			calls.push("signInWithRedirect");
			if (state.popupRedirectResolver !== browserPopupRedirectResolver) return Promise.reject(missingResolver());
			return Promise.resolve();
		},
		signInAnonymously() {
			calls.push("signInAnonymously");
			state.currentUser = { uid: "anon-uid", providerData: [] };
			return Promise.resolve({ user: state.currentUser });
		},
	};
	Object.defineProperty(auth, "currentUser", { get: () => state.currentUser });
	const database = {
		getDatabase() { calls.push("getDatabase"); return databaseRef; },
		connectDatabaseEmulator(_db, host, port) { calls.push(`connectDatabaseEmulator:${host}:${port}`); },
		ref(_db, path) { return { path: path ?? "" }; },
		get(reference) { return Promise.resolve({ val: () => values[reference.path] ?? null }); },
		update(reference, payload) { writes.push({ path: reference.path ?? "", payload }); return Promise.resolve(); },
		goOffline() { calls.push("goOffline"); },
	};
	return {
		calls,
		configs,
		writes,
		state,
		sdk: {
			app: {
				initializeApp(options, name) { configs.push({ options, name }); calls.push("initializeApp"); appRef.options = options; return appRef; },
				deleteApp() { calls.push("deleteApp"); return Promise.resolve(); },
			},
			auth,
			database,
		},
	};
}

async function publicLiveConfig(overrides = {}) {
	const { resolveLiveMode } = await loadConfig();
	return resolveLiveMode({
		mode: "disabled",
		hostname: "d-yanez.github.io",
		origin: PAGES_ORIGIN,
		basePath: PAGES_BASE_PATH,
		publicEnabled: true,
		...overrides,
	});
}

test("el interruptor público queda encendido y con publicEnabled false el sitio publicado falla cerrado", async () => {
	const { LIVE_PUBLIC_ENABLED, LIVE_PAGES_BASE_PATH, LIVE_PAGES_ORIGIN, resolveLiveMode } = await loadConfig();
	assert.equal(typeof resolveLiveMode, "function", "falta resolveLiveMode en config.js");
	assert.equal(LIVE_PUBLIC_ENABLED, true, "el interruptor público debe quedar encendido: el modo público ya se publicó");
	assert.equal(LIVE_PAGES_ORIGIN, PAGES_ORIGIN);
	assert.equal(LIVE_PAGES_BASE_PATH, PAGES_BASE_PATH);
	const error = thrown(() => resolveLiveMode({ mode: "disabled", hostname: "d-yanez.github.io", origin: PAGES_ORIGIN, basePath: PAGES_BASE_PATH, publicEnabled: false }));
	assert.equal(error?.code, LIVE_ERROR.productionDisabled);
	assert.equal(error?.message, "El modo en vivo todavía no está habilitado");
});

test("con publicEnabled false las dos resoluciones públicas fallan cerradas con el mensaje del interruptor", async () => {
	const { resolveLiveMode, resolvePublicLiveConfig } = await loadConfig();
	const pages = { hostname: "d-yanez.github.io", origin: PAGES_ORIGIN, basePath: PAGES_BASE_PATH, projectId: "jla-dinamicas-biblicas" };
	for (const [label, run] of [
		["resolveLiveMode", () => resolveLiveMode({ mode: "disabled", ...pages, publicEnabled: false })],
		["resolvePublicLiveConfig", () => resolvePublicLiveConfig({ ...pages, publicEnabled: false })],
	]) {
		const error = thrown(run);
		assert.ok(error instanceof LiveError, `${label}: debió fallar cerrado`);
		assert.equal(error.code, LIVE_ERROR.productionDisabled, `${label}: código estable`);
		assert.equal(error.message, "El modo en vivo todavía no está habilitado", `${label}: mensaje exacto del interruptor apagado`);
	}
});

test("el modo público sólo se resuelve con el interruptor encendido y el origen publicado exacto", async () => {
	const { LIVE_PUBLIC_CONFIG, LIVE_PUBLIC_PROJECT_ID } = await loadConfig();
	const config = await publicLiveConfig();
	assert.equal(config, LIVE_PUBLIC_CONFIG, "el modo público usa la configuración pública congelada");
	assert.equal(config.mode, "publico");
	assert.equal(config.projectId, LIVE_PUBLIC_PROJECT_ID);
	assert.equal(config.projectId, "jla-dinamicas-biblicas");
	assert.equal(config.databaseURL, "https://jla-dinamicas-biblicas-default-rtdb.firebaseio.com");
	assert.equal(config.appId, "1:782246546380:web:f3ea59bb8563683f63ab69");
	assert.match(config.apiKey, /^AIza/u, "la clave pública viene de la configuración real del SDK");
	assert.equal("authEmulatorUrl" in config, false, "el modo público nunca lleva emulador de Auth");
	assert.equal("databaseEmulator" in config, false, "el modo público nunca lleva emulador de base");
});

test("cualquier otro origen, ruta o proyecto falla cerrado aunque el interruptor esté encendido", async () => {
	const { resolveLiveMode } = await loadConfig();
	for (const [label, override, code] of [
		["otro origen", { origin: "https://sitio.ejemplo.test", hostname: "sitio.ejemplo.test" }, LIVE_ERROR.productionDisabled],
		["http en vez de https", { origin: "http://d-yanez.github.io" }, LIVE_ERROR.productionDisabled],
		["raíz del dominio", { basePath: "/" }, LIVE_ERROR.productionDisabled],
		["ruta sin barra final", { basePath: "/jla-dinamicas-biblicas" }, LIVE_ERROR.productionDisabled],
		["otra subruta", { basePath: "/otro-repositorio/" }, LIVE_ERROR.productionDisabled],
		["loopback con configuración pública", { hostname: "127.0.0.1" }, LIVE_ERROR.emulatorOnly],
		["localhost con configuración pública", { hostname: "localhost" }, LIVE_ERROR.emulatorOnly],
		["proyecto demo en el sitio publicado", { projectId: "demo-jla-live-lobby" }, LIVE_ERROR.emulatorOnly],
		["proyecto ajeno en el sitio publicado", { projectId: "otro-proyecto" }, LIVE_ERROR.emulatorOnly],
	]) {
		const error = thrown(() => resolveLiveMode({
			mode: "disabled",
			hostname: "d-yanez.github.io",
			origin: PAGES_ORIGIN,
			basePath: PAGES_BASE_PATH,
			publicEnabled: true,
			...override,
		}));
		assert.ok(error instanceof LiveError, `${label}: debió fallar cerrado`);
		assert.equal(error.code, code, `${label}: código estable`);
		assert.match(error.message, /\S/u, `${label}: mensaje en castellano`);
	}
});

test("ningún enlace puede forzar el modo público", async () => {
	const { resolveLiveMode } = await loadConfig();
	for (const mode of ["publico", "production", "auto", "public", true, false]) {
		const error = thrown(() => resolveLiveMode({
			mode,
			hostname: "d-yanez.github.io",
			origin: PAGES_ORIGIN,
			basePath: PAGES_BASE_PATH,
			publicEnabled: true,
		}));
		assert.equal(error?.code, LIVE_ERROR.productionDisabled, `el modo ${JSON.stringify(mode)} no habilita el sitio`);
	}
	// Tampoco sirve pedir el emulador desde el sitio publicado: el host no es loopback.
	const emulatorOnPages = thrown(() => resolveLiveMode({
		mode: "emulator",
		hostname: "d-yanez.github.io",
		origin: PAGES_ORIGIN,
		basePath: PAGES_BASE_PATH,
		publicEnabled: true,
	}));
	assert.equal(emulatorOnPages?.code, LIVE_ERROR.emulatorOnly);
});

test("el modo emulador del lobby sigue igual: host local y proyecto demo", async () => {
	const { resolveLiveMode } = await loadConfig();
	assert.equal(resolveLiveMode({ mode: "emulator", hostname: "127.0.0.1", projectId: "demo-jla-live-lobby" }), LIVE_EMULATOR_CONFIG);
	assert.equal(resolveLiveMode({ mode: "emulator", hostname: "localhost" }), LIVE_EMULATOR_CONFIG);
	assert.equal(resolveLiveMode({ mode: "emulator", hostname: "::1" }), LIVE_EMULATOR_CONFIG);
	assert.equal(thrown(() => resolveLiveMode({ mode: "emulator", hostname: "127.0.0.1", projectId: "jla-dinamicas-biblicas" }))?.code, LIVE_ERROR.emulatorOnly);
});

test("una configuración pública con proyecto demo o namespace del emulador no se acepta", async () => {
	const { LIVE_PUBLIC_CONFIG, assertLiveConfig } = await loadConfig();
	assert.equal(assertLiveConfig(LIVE_PUBLIC_CONFIG), LIVE_PUBLIC_CONFIG);
	assert.equal(assertLiveConfig(LIVE_EMULATOR_CONFIG), LIVE_EMULATOR_CONFIG, "el emulador sigue aceptándose igual que antes");
	assert.equal(thrown(() => assertLiveConfig({ ...LIVE_PUBLIC_CONFIG, projectId: "demo-jla-live-lobby" }))?.code, LIVE_ERROR.emulatorOnly);
	assert.equal(thrown(() => assertLiveConfig({ ...LIVE_PUBLIC_CONFIG, databaseURL: "https://demo-jla-live-lobby-default-rtdb.firebaseio.com" }))?.code, LIVE_ERROR.emulatorOnly);
	assert.equal(thrown(() => assertLiveConfig({ ...LIVE_PUBLIC_CONFIG, apiKey: "" }))?.code, LIVE_ERROR.emulatorOnly);
	assert.equal(thrown(() => assertLiveConfig({ ...LIVE_PUBLIC_CONFIG, mode: "otro" }))?.code, LIVE_ERROR.productionDisabled);
	assert.equal(thrown(() => assertLiveConfig(null))?.code, LIVE_ERROR.productionDisabled);
});

test("en modo público el anfitrión entra con Google real y no se conecta ningún emulador", async () => {
	const { createLiveClient } = await loadClient();
	const config = await publicLiveConfig();
	const fake = recordingSdk({ uid: "host-real-uid" });
	const client = await createLiveClient({ config, role: "admin", instanceKey: "public-host", firebase: fake.sdk });
	try {
		const result = await client.signInHost();
		assert.equal(result.uid, "host-real-uid");
		assert.equal(result.provider, "google.com");
		assert.equal(fake.state.currentUser.uid, "host-real-uid");
		assert.deepEqual(fake.configs.at(-1).options, {
			apiKey: config.apiKey,
			authDomain: config.authDomain,
			projectId: config.projectId,
			databaseURL: config.databaseURL,
			appId: config.appId,
		});
		assert.equal(fake.calls.filter((call) => call.startsWith("connectAuthEmulator")).length, 0, "modo público: sin emulador de Auth");
		assert.equal(fake.calls.filter((call) => call.startsWith("connectDatabaseEmulator")).length, 0, "modo público: sin emulador de base");
		assert.ok(fake.calls.includes("signInWithPopup"), "el anfitrión usa el popup de Google");
		assert.ok(fake.calls.includes("newGoogleAuthProvider"));
		assert.equal(fake.calls.includes("googleCredential"), false, "la credencial demo es sólo del emulador");
		assert.equal(fake.calls.includes("signInWithCredential"), false, "el modo público no usa credenciales fabricadas");
		assert.equal(client.config.mode, "publico");
	} finally {
		await client.dispose();
	}
});

test("si el navegador bloquea el popup, el anfitrión cae al redireccionamiento de Google", async () => {
	const { createLiveClient } = await loadClient();
	const config = await publicLiveConfig();
	const blocked = recordingSdk({ popupError: Object.assign(new Error("popup bloqueado"), { code: "auth/popup-blocked" }) });
	const client = await createLiveClient({ config, role: "admin", instanceKey: "public-popup-blocked", firebase: blocked.sdk });
	try {
		const result = await client.signInHost();
		assert.equal(result.redirected, true);
		assert.ok(blocked.calls.includes("signInWithRedirect"));
		assert.equal(blocked.calls.includes("signInWithCredential"), false);
		assert.equal(blocked.calls.includes("googleCredential"), false);
	} finally {
		await client.dispose();
	}
	// Un error distinto del popup bloqueado no se convierte en un ingreso silencioso.
	const failed = recordingSdk({ popupError: Object.assign(new Error("sin red"), { code: "auth/network-request-failed" }) });
	const failing = await createLiveClient({ config, role: "admin", instanceKey: "public-popup-failed", firebase: failed.sdk });
	try {
		const error = await failing.signInHost().then(() => null, (caught) => caught);
		assert.equal(error?.code, LIVE_ERROR.unavailable);
		assert.match(error?.message ?? "", /\(auth\/network-request-failed\)/u, "el aviso muestra el código real de Google");
		assert.equal(failed.calls.includes("signInWithRedirect"), false, "no se redirige ante un error que no es de popup");
	} finally {
		await failing.dispose();
	}
});

test("en modo emulador el anfitrión conserva la credencial demo y los emuladores locales", async () => {
	const { createLiveClient } = await loadClient();
	const fake = recordingSdk({ uid: "demo-host-uid" });
	const client = await createLiveClient({ config: LIVE_EMULATOR_CONFIG, role: "admin", instanceKey: "emulator-preserve", firebase: fake.sdk });
	try {
		const result = await client.signInHost({ subject: "jla-demo-host" });
		assert.equal(result.uid, "demo-host-uid");
		assert.ok(fake.calls.includes("googleCredential"), "el emulador sigue firmando con la credencial demo");
		assert.ok(fake.calls.includes("signInWithCredential"));
		assert.equal(fake.calls.includes("signInWithPopup"), false);
		assert.ok(fake.calls.includes("connectAuthEmulator:http://127.0.0.1:9299"), "el emulador de Auth se sigue conectando");
		assert.ok(fake.calls.includes("connectDatabaseEmulator:127.0.0.1:9200"), "el emulador de base se sigue conectando");
		assert.deepEqual(fake.configs.at(-1).options, {
			apiKey: LIVE_EMULATOR_CONFIG.apiKey,
			authDomain: LIVE_EMULATOR_CONFIG.authDomain,
			projectId: LIVE_EMULATOR_CONFIG.projectId,
			databaseURL: LIVE_EMULATOR_CONFIG.databaseURL,
		});
	} finally {
		await client.dispose();
	}
});

test("jugadores y pantallas públicas siguen siendo anónimos también en modo público", async () => {
	const { createLiveClient } = await loadClient();
	const config = await publicLiveConfig();
	const fake = recordingSdk();
	const player = await createLiveClient({ config, role: "player", instanceKey: "public-player", firebase: fake.sdk });
	const viewer = await createLiveClient({ config, role: "viewer", instanceKey: "public-viewer", firebase: fake.sdk });
	try {
		assert.equal((await player.signInPlayer()).provider, "anonymous");
		assert.equal((await viewer.signInViewer()).provider, "anonymous");
		assert.equal(fake.calls.includes("signInWithPopup"), false, "un jugador nunca abre el popup de Google");
		assert.equal(fake.calls.includes("googleCredential"), false);
		assert.equal(fake.calls.filter((call) => call === "signInAnonymously").length, 2);
	} finally {
		await player.dispose();
		await viewer.dispose();
	}
});

test("sin allowlist el anfitrión recibe su UID y las instrucciones, y el cliente no escribe la lista", async () => {
	const { createLiveClient, hostAllowlistMessage } = await loadClient();
	assert.equal(typeof hostAllowlistMessage, "function", "falta hostAllowlistMessage en client.js");
	const message = hostAllowlistMessage({ mode: "publico", uid: "uid-host-123" });
	assert.match(message, /uid-host-123/u, "el mensaje muestra el UID del anfitrión");
	assert.match(message, /allowlist\/uid-host-123/u, "el mensaje indica la ruta exacta a habilitar");
	assert.match(message, /true/u);
	assert.match(message, /consola de Firebase/u);
	assert.match(message, /no (la )?escribe/u, "el mensaje aclara que la app no se auto-habilita");
	assert.match(hostAllowlistMessage({ mode: "emulator", uid: "uid-demo" }), /seed-live-lobby-emulators\.mjs/u);

	// Lectura de `allowlist/<uid>` falsa: el cliente informa y no escribe nada.
	const fake = recordingSdk({ uid: "host-sin-permiso" });
	const client = await createLiveClient({ config: await publicLiveConfig(), role: "admin", instanceKey: "public-allowlist", firebase: fake.sdk });
	try {
		await client.signInHost();
		assert.equal(await client.isAllowlisted(), false);
		const error = await client.createRoom({ title: "Sala", setup: approvedSetup() }).then(() => null, (caught) => caught);
		assert.equal(error?.code, LIVE_ERROR.notHost);
		assert.match(error.message, /host-sin-permiso/u, "el error incluye el UID del anfitrión");
		assert.match(error.message, /allowlist\/host-sin-permiso/u);
		assert.deepEqual(fake.writes, [], "el cliente nunca escribe allowlist/<uid>");
	} finally {
		await client.dispose();
	}

	// Con `true` en la lista, el anfitrión sí puede crear la sala (misma lectura).
	const allowed = recordingSdk({ uid: "host-autorizado", values: { "allowlist/host-autorizado": true } });
	const enabled = await createLiveClient({ config: await publicLiveConfig(), role: "admin", instanceKey: "public-allowed", firebase: allowed.sdk });
	try {
		await enabled.signInHost();
		assert.equal(await enabled.isAllowlisted(), true);
	} finally {
		await enabled.dispose();
	}
});

test("el cliente falla cerrado antes de tocar el SDK cuando el modo público está apagado", async () => {
	const { createLiveClient } = await loadClient();
	const fake = recordingSdk();
	const error = await createLiveClient({
		mode: "disabled",
		hostname: "d-yanez.github.io",
		origin: PAGES_ORIGIN,
		basePath: PAGES_BASE_PATH,
		publicEnabled: false,
		role: "admin",
		firebase: fake.sdk,
	}).then(() => null, (caught) => caught);
	assert.equal(error?.code, LIVE_ERROR.productionDisabled);
	assert.equal(error?.message, "El modo en vivo todavía no está habilitado");
	assert.deepEqual(fake.calls, [], "la resolución falla cerrada antes de inicializar el SDK");
});

// --- payloads: hojas exactas y reciprocidad --------------------------------

test("crear sala escribe sala, tablero y código con hojas exactas y reciprocidad", () => {
	const prepared = prepareBoardArtifact(approvedSetup());
	assert.equal(prepared.ok, true, prepared.ok ? "" : prepared.error);
	const update = buildRoomCreateUpdate({
		roomId: "room-0001",
		code: "000042",
		title: "Sala de prueba",
		hostUid: "host-uid",
		board: prepared.board,
	});
	const paths = Object.keys(update);
	assert.ok(paths.includes("rooms/room-0001/meta/createdAt"));
	assert.ok(paths.includes("rooms/room-0001/meta/ttlMs"));
	assert.ok(paths.includes("rooms/room-0001/board/grid"));
	assert.ok(paths.includes("roomCodes/000042/roomId"));
	assert.equal(update["rooms/room-0001/meta/code"], "000042");
	assert.equal(update["roomCodes/000042/roomId"], "room-0001");
	assert.equal(update["rooms/room-0001/meta/createdAt"], SERVER_TIMESTAMP);
	assert.equal(update["roomCodes/000042/createdAt"], SERVER_TIMESTAMP);
	assert.equal(update["rooms/room-0001/meta/ttlMs"], ROOM_TTL_MS);
	assert.equal(update["rooms/room-0001/meta/capacity"], SEAT_CAPACITY);
	assert.equal(update["rooms/room-0001/meta/status"], "LOBBY");
	assert.equal(update["rooms/room-0001/meta/locked"], false);
	// Nunca se escribe un contenedor: ninguna ruta contiene a otra y no hay nodos padre.
	assert.equal(
		paths.some((path) => paths.some((other) => other !== path && other.startsWith(`${path}/`))),
		false,
		"ninguna ruta puede ser contenedora de otra",
	);
	assert.equal("rooms/room-0001" in update, false);
	assert.equal("rooms/room-0001/meta" in update, false);
	assert.equal("rooms/room-0001/board" in update, false);
});

test("el tablero publicado es el aprobado: 12×12, diez ubicaciones y sin propuestas", () => {
	const setup = approvedSetup();
	const prepared = prepareBoardArtifact(setup);
	assert.equal(prepared.ok, true);
	assert.equal(prepared.board.size, 12, "S19: el tablero en vivo es de 12 × 12");
	assert.equal(prepared.board.wordCount, 10);
	assert.match(prepared.board.grid, /^[A-Z]{144}$/u);
	assert.equal(Object.keys(prepared.board.placements).length, 10);
	assert.deepEqual(
		Object.values(prepared.board.placements).map((placement) => placement.wordId).sort(),
		setup.words.map((word) => word.id).sort(),
	);
	assert.equal("previews" in prepared.board, false);
});

test("las reglas del servidor exigen un tablero de 12 × 12 con 144 celdas", async () => {
	const { readFileSync } = await import("node:fs");
	const source = readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8");
	const rules = JSON.parse(source).rules;
	const board = rules.rooms["$roomId"].board;
	assert.match(board.size[".write"], /newData\.val\(\) === 12/u, "S19: el tamaño publicado es 12");
	assert.equal(/=== 20/u.test(source), false, "ninguna regla sigue pidiendo 20");
	assert.match(board.grid[".write"], /\^\[A-Z\]\{144\}\$/u, "la cuadrícula tiene 144 letras");
	assert.equal(/\{400\}/u.test(source), false, "ninguna regla sigue pidiendo 400 letras");
	const placement = board.placements["$index"][".validate"];
	assert.match(placement, /child\('row'\)\.val\(\) <= 11/u, "la fila del inicio entra en 12");
	assert.match(placement, /child\('col'\)\.val\(\) <= 11/u, "la columna del inicio entra en 12");
	assert.match(placement, /child\('normalized'\)\.val\(\)\.matches\(\/\^\[A-Z\]\{1,12\}\$\//u, "S19: una palabra mide hasta 12 letras");
	const round = rules.rooms["$roomId"].round;
	assert.match(round.public[".validate"], /newData\.child\('size'\)\.val\(\) === 12/u, "la ronda anuncia 12");
	assert.match(round.public[".validate"], /child\('target'\)\.val\(\)\.matches\(\/\^\[A-Z\]\{2,12\}\$\//u, "la palabra anunciada mide hasta 12");
	assert.match(round.public.size[".write"], /newData\.val\(\) === 12/u);
	assert.match(round.public.target[".write"], /\^\[A-Z\]\{2,12\}\$/u);
	assert.match(round.private["$cell"][".write"], /newData\.val\(\) <= 143/u, "las celdas privadas van de 0 a 143");
	const answerPattern = /\^r\(\[0-9\]\|1\[01\]\)c\(\[0-9\]\|1\[01\]\)-r\(\[0-9\]\|1\[01\]\)c\(\[0-9\]\|1\[01\]\)\$/u;
	assert.match(round.private[".validate"], answerPattern, "las claves de solución quedan dentro de 12");
	assert.match(round.attempts["$uid"][".validate"], answerPattern, "un intento no puede nombrar filas o columnas de 20");
	assert.match(round.attempts["$uid"].answerKey[".write"], answerPattern, "la hoja del intento también queda dentro de 12");
	assert.match(round.receipts["$uid"].answerKey[".write"], answerPattern, "un comprobante tampoco");
	assert.equal(/r\(\[0-9\]\|1\[0-9\]\)c/u.test(source), false, "ninguna clave de coordenadas admite filas o columnas 12..19");
});

test("sin aprobación o con la aprobación vencida no hay tablero que publicar", () => {
	const setup = approvedSetup();
	const unapproved = { ...setup, approvedVariantId: "" };
	assert.equal(prepareBoardArtifact(unapproved).ok, false);
	const stale = { ...setup, words: setup.words.map((word, index) => (index === 0 ? { ...word, text: "OTRA" } : word)) };
	assert.equal(prepareBoardArtifact(stale).ok, false);
	assert.equal(prepareBoardArtifact({ ...setup, previews: [] }).ok, false);
});

test("el ingreso escribe butaca y membresía con los mismos datos y el UID de la sesión", () => {
	const update = buildJoinUpdate({ roomId: "room-0001", uid: "uid-player", seat: 7, alias: "José", avatar: "lion" });
	const paths = Object.keys(update);
	assert.equal(paths.length, 12);
	assert.ok(paths.includes("rooms/room-0001/seats/7/uid"));
	assert.ok(paths.includes("rooms/room-0001/members/uid-player/seat"));
	assert.equal(update["rooms/room-0001/seats/7/uid"], "uid-player");
	assert.equal(update["rooms/room-0001/members/uid-player/seat"], "7");
	assert.equal(update["rooms/room-0001/seats/7/alias"], "José");
	assert.equal(update["rooms/room-0001/members/uid-player/alias"], "José");
	assert.equal(update["rooms/room-0001/seats/7/avatar"], "lion");
	assert.equal(update["rooms/room-0001/members/uid-player/avatar"], "lion");
	assert.equal(update["rooms/room-0001/seats/7/joinedAt"], SERVER_TIMESTAMP);
	assert.equal(update["rooms/room-0001/members/uid-player/joinedAt"], SERVER_TIMESTAMP);
	assert.equal(update["rooms/room-0001/members/uid-player/role"], "player");
	assert.equal("rooms/room-0001/seats/7" in update, false);
	assert.equal("rooms/room-0001/members/uid-player" in update, false);
});

test("el ingreso rechaza butacas fuera de rango y datos inválidos antes de escribir", () => {
	assert.throws(() => buildJoinUpdate({ roomId: "room-0001", uid: "u1", seat: 30, alias: "Ana", avatar: "dove" }), TypeError);
	assert.throws(() => buildJoinUpdate({ roomId: "room-0001", uid: "u1", seat: 1, alias: "<b>", avatar: "dove" }), TypeError);
	assert.throws(() => buildJoinUpdate({ roomId: "room-0001", uid: "u1", seat: 1, alias: "Ana", avatar: "nope" }), TypeError);
	assert.throws(() => buildRoomCreateUpdate({ roomId: "a/b", code: "000042", title: "Sala", hostUid: "h", board: {} }), TypeError);
});

test("la expulsión banea, libera la butaca y borra la membresía en una sola escritura", () => {
	const update = buildKickUpdate({ roomId: "room-0001", uid: "uid-player", seat: "7", hostUid: "host-uid" });
	assert.equal(update["rooms/room-0001/bans/uid-player/uid"], "uid-player");
	assert.equal(update["rooms/room-0001/bans/uid-player/by"], "host-uid");
	assert.equal(update["rooms/room-0001/bans/uid-player/at"], SERVER_TIMESTAMP);
	assert.equal(update["rooms/room-0001/seats/7"], null);
	assert.equal(update["rooms/room-0001/members/uid-player"], null);
});

test("cerrar, finalizar y bloquear escriben sólo metadatos del anfitrión", () => {
	assert.deepEqual(buildCloseUpdate({ roomId: "room-0001" }), {
		"rooms/room-0001/meta/status": "GAME_CANCELLED",
		"rooms/room-0001/meta/locked": true,
	});
	// S25: finalizar es la misma escritura acotada, con el estado propio y el candado.
	assert.deepEqual(buildFinishUpdate({ roomId: "room-0001" }), {
		"rooms/room-0001/meta/status": "FINISHED",
		"rooms/room-0001/meta/locked": true,
	});
	assert.equal(Object.keys(buildFinishUpdate({ roomId: "room-0001" })).length, 2, "no toca nada más que los dos metadatos");
	assert.throws(() => buildFinishUpdate({ roomId: "a/b" }), TypeError);
	assert.throws(() => buildFinishUpdate({}), TypeError);
	assert.deepEqual(buildLockUpdate({ roomId: "room-0001", locked: true }), { "rooms/room-0001/meta/locked": true });
	assert.throws(() => buildLockUpdate({ roomId: "room-0001", locked: "sí" }), TypeError);
});

test("el podio y la línea del jugador usan puestos compartidos y puntos de es-CL", () => {
	const ranking = [
		{ position: 1, uid: "ana", alias: "Ana", score: 3250 },
		{ position: 2, uid: "beto", alias: "Beto", score: 1000 },
		{ position: 3, uid: "caro", alias: "Caro", score: 550 },
		{ position: 3, uid: "dani", alias: "Dani", score: 550 },
		{ position: 5, uid: "eva", alias: "Eva", score: 0 },
	];
	// S25: el podio conserva los empates (dos terceros) y deja fuera la cuarta posición.
	assert.deepEqual(podiumEntries(ranking).map((row) => row.uid), ["ana", "beto", "caro", "dani"]);
	assert.deepEqual(podiumEntries([]), [], "sin jugadores no hay podio inventado");
	assert.deepEqual(podiumEntries(null), []);
	assert.deepEqual(podiumEntries(ranking.slice(0, 2)).map((row) => row.position), [1, 2], "con dos jugadores el podio tiene dos filas");
	assert.equal(ranking.slice(0, 1).length, 1);
	assert.deepEqual(podiumEntries([{ uid: "ana", alias: "Ana", score: 0 }]), [], "una fila sin posición no entra al podio");

	// Línea exacta del jugador: puesto, total de participantes y puntaje con separador de miles.
	assert.equal(resultLine({ ranking, uid: "ana" }), "Quedaste 1º de 5 · 3.250 puntos");
	assert.equal(resultLine({ ranking, uid: "eva" }), "Quedaste 5º de 5 · 0 puntos");
	assert.equal(
		resultLine({ ranking: [{ position: 1, uid: "ana", alias: "Ana", score: 1 }], uid: "ana" }),
		"Quedaste 1º de 1 · 1 punto",
		"un solo punto va en singular",
	);
	assert.equal(resultLine({ ranking, uid: "nadie" }), null, "quien no está clasificado no recibe una línea inventada");
	assert.equal(resultLine({ ranking: [], uid: "ana" }), null);
	assert.equal(resultLine({ ranking: null, uid: "ana" }), null);
	assert.equal(resultLine({ ranking, uid: "" }), null);
	assert.equal(resultLine(), null);
	assert.equal(resultLine({ ranking: [{ uid: "ana", score: 10 }], uid: "ana" }), null, "sin posición no hay línea");
	assert.equal(formatScore(3250), "3.250");
	assert.equal(formatScore(1_000_000), "1.000.000");
	assert.equal(formatScore(-5), "0", "el puntaje negativo nunca se muestra");
	assert.equal(formatScore(Number.NaN), "0");
});

test("presencia, espectador e intento usan el reloj del servidor", () => {
	const presence = buildPresenceUpdate({ roomId: "room-0001", uid: "uid-player", connectionId: "c0" });
	assert.equal(presence["rooms/room-0001/presence/uid-player/connections/c0/at"], SERVER_TIMESTAMP);
	assert.equal(presence["rooms/room-0001/presence/uid-player/connections/c0/id"], "c0");
	// Cuatro cupos fijos: ningún identificador de conexión libre llega al servidor.
	assert.throws(() => buildPresenceUpdate({ roomId: "room-0001", uid: "uid-player", connectionId: "c4" }), TypeError);
	assert.throws(() => buildPresenceUpdate({ roomId: "room-0001", uid: "uid-player", connectionId: "conn-0001" }), TypeError);
	const viewer = buildViewerUpdate({ roomId: "room-0001", uid: "uid-viewer", slot: 2 });
	assert.equal(viewer["rooms/room-0001/viewers/uid-viewer/role"], "viewer");
	assert.equal(viewer["rooms/room-0001/viewers/uid-viewer/since"], SERVER_TIMESTAMP);
	assert.equal(viewer["rooms/room-0001/viewers/uid-viewer/slot"], "2");
	assert.equal(viewer["rooms/room-0001/viewerSlots/2/uid"], "uid-viewer");
	assert.throws(() => buildViewerUpdate({ roomId: "room-0001", uid: "uid-viewer", slot: 3 }), TypeError);
	assert.deepEqual(buildCodeAttemptUpdate({ uid: "u1" }), { [codeAttemptPath("u1")]: SERVER_TIMESTAMP });
	assert.deepEqual(buildCodeAttemptUpdate({ uid: "u1", code: "042731" }), { [codeAttemptPath("u1")]: SERVER_TIMESTAMP, "codeClaims/u1": "042731" });
	assert.throws(() => buildCodeAttemptUpdate({ uid: "u1", code: "42731" }), TypeError);
	assert.equal(CODE_ATTEMPT_COOLDOWN_MS, 2_000);
	assert.equal(CODE_ATTEMPT_VALID_MS, 20_000);
});

test("las rutas no admiten inyección de segmentos", () => {
	assert.throws(() => codeAttemptPath("../admin"));
	assert.throws(() => buildJoinUpdate({ roomId: "room/1", uid: "u1", seat: 1, alias: "Ana", avatar: "dove" }));
});

test("la credencial demo de Google es un JWT sin firma con el proveedor correcto", () => {
	const token = buildDemoGoogleIdToken({ subject: "jla-demo-host", apiKey: "demo-key" });
	const [header, payload] = token.split(".");
	const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
	assert.equal(decode(header).alg, "none");
	const claims = decode(payload);
	assert.equal(claims.sub, "jla-demo-host");
	assert.equal(claims.iss, "https://accounts.google.com");
	assert.equal(claims.aud, "demo-key");
});

test("el módulo público expone el contrato acordado para la T2", async () => {
	const api = await import("../src/live/lobby/index.js");
	for (const name of [
		"createLiveClient",
		"resolveLiveConfig",
		"prepareBoardArtifact",
		"validateAlias",
		"generateRoomCode",
		"buildRoomCreateUpdate",
		"buildJoinUpdate",
		"buildKickUpdate",
		"deriveRoster",
		"countConnectedPlayers",
		"buildJoinUrl",
		"createJoinQrDataUrl",
		"readQrFromImageData",
		"LIVE_EMULATOR_CONFIG",
	]) {
		assert.equal(name in api, true, `falta ${name}`);
	}
	// El contrato de operaciones vive en el cliente (lo ejercita la suite del emulador).
	const clientSource = await import("node:fs").then(({ readFileSync }) =>
		readFileSync(new URL("../src/live/lobby/client.js", import.meta.url), "utf8"),
	);
	for (const method of ["createRoom", "lookupCode", "recordCodeAttempt", "joinRoom", "joinViewer", "setLocked", "kick", "close", "subscribeLobby", "subscribeOwnMember", "subscribePresence", "dispose"]) {
		assert.match(clientSource, new RegExp(`\\b${method}\\b`, "u"), `falta ${method} en el cliente`);
	}
	assert.equal(typeof globalThis.window, "undefined");
});

test("LiveError lleva un código estable para la interfaz", () => {
	const error = new LiveError(LIVE_ERROR.roomLocked, "La sala está bloqueada.");
	assert.equal(error.code, "LIVE_ROOM_LOCKED");
	assert.equal(error.name, "LiveError");
	assert.ok(error instanceof Error);
});

// --- arnés de pruebas: proyecto exacto, comandos acotados y esperas finitas ------

test("el comando de la suite corre de a un archivo, con vencimiento y salida TAP", async () => {
	const { composeTestCommand, DEFAULT_TEST_TIMEOUT_MS } = await import("../scripts/test-live-lobby.mjs");
	const command = composeTestCommand("/repo/tests/live-lobby/*.test.mjs");
	assert.match(command, /--test-concurrency=1/u);
	assert.match(command, new RegExp(`--test-timeout=${DEFAULT_TEST_TIMEOUT_MS}`, "u"));
	assert.match(command, /--test-reporter=tap/u);
	assert.match(command, /--test /u);
	assert.ok(command.includes("/repo/tests/live-lobby/*.test.mjs"));
	assert.ok(DEFAULT_TEST_TIMEOUT_MS > 0 && DEFAULT_TEST_TIMEOUT_MS <= 300_000);
	assert.match(composeTestCommand("glob", { timeoutMs: 5_000 }), /--test-timeout=5000/u);
	assert.throws(() => composeTestCommand("glob", { timeoutMs: 0 }), TypeError);
	assert.throws(() => composeTestCommand("glob", { timeoutMs: Number.NaN }), TypeError);
});

test("el proyecto se exige exacto: ni prefijos demo ni coincidencias parciales", async () => {
	const { assertExactDemoProject, readProjectId } = await import("../scripts/test-live-lobby.mjs");
	assert.equal(readProjectId({ FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-jla-live-lobby" }) }), "demo-jla-live-lobby");
	assert.equal(readProjectId({ GCLOUD_PROJECT: "demo-jla-live-lobby" }), "demo-jla-live-lobby");
	assert.equal(readProjectId({ FIREBASE_PROJECT: "demo-jla-live-lobby" }), "demo-jla-live-lobby");
	assert.equal(readProjectId({}), "");
	assert.equal(assertExactDemoProject({ GCLOUD_PROJECT: "demo-jla-live-lobby" }), "demo-jla-live-lobby");
	for (const env of [
		{ GCLOUD_PROJECT: "demo-otro-proyecto" },
		{ GCLOUD_PROJECT: "jla-dinamicas-biblicas" },
		{ FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-jla-live-lobby-b" }) },
		{},
	]) {
		assert.throws(() => assertExactDemoProject(env), /sólo corre en demo-jla-live-lobby|sin proyecto/u);
	}
	assert.throws(() => readProjectId({ FIREBASE_CONFIG: "no-es-json" }), /no es JSON válido/u);
});

test("el entorno del CLI no arrastra credenciales ni proyecto heredado", async () => {
	const { buildChildEnv } = await import("../scripts/test-live-lobby.mjs");
	const env = buildChildEnv({
		PATH: "/bin",
		HOME: "/home/x",
		GOOGLE_APPLICATION_CREDENTIALS: "/secreto.json",
		FIREBASE_TOKEN: "token",
		GCLOUD_PROJECT: "jla-dinamicas-biblicas",
		FIREBASE_CONFIG: "{}",
		FIREBASE_DATABASE_EMULATOR_HOST: "127.0.0.1:9200",
	});
	assert.equal(env.PATH, "/bin");
	assert.equal(env.HOME, "/home/x");
	for (const name of [
		"GOOGLE_APPLICATION_CREDENTIALS",
		"FIREBASE_TOKEN",
		"GCLOUD_PROJECT",
		"FIREBASE_CONFIG",
		"FIREBASE_DATABASE_EMULATOR_HOST",
	]) {
		assert.equal(name in env, false, `${name} no debe viajar al CLI`);
	}
});

test("los helpers rechazan cualquier proyecto que no sea el demo exacto", async () => {
	const { emulatorHosts, withDeadline, waitFor, pendingSessionCount, closeAllSessions } = await import("./live-lobby/helpers.mjs");
	const hosts = { FIREBASE_DATABASE_EMULATOR_HOST: "127.0.0.1:9200", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9299" };
	assert.deepEqual(emulatorHosts({ ...hosts, FIREBASE_CONFIG: JSON.stringify({ projectId: "demo-jla-live-lobby" }) }), {
		database: { host: "127.0.0.1", port: 9200 },
		auth: { host: "127.0.0.1", port: 9299 },
	});
	assert.throws(() => emulatorHosts({ ...hosts, GCLOUD_PROJECT: "demo-otro" }), /demo-jla-live-lobby/u);
	assert.throws(() => emulatorHosts({ ...hosts }), /demo-jla-live-lobby|sin proyecto/u);
	assert.throws(() => emulatorHosts({ ...hosts, GCLOUD_PROJECT: "demo-jla-live-lobby", FIREBASE_DATABASE_EMULATOR_HOST: "10.0.0.1:9200" }), /loopback/u);

	// Una promesa colgada no puede pasar el vencimiento.
	await assert.rejects(() => withDeadline(() => new Promise(() => {}), { timeout: 30, label: "una promesa colgada" }), /Timeout de 30 ms/u);
	assert.equal(await withDeadline(async () => 7, { timeout: 500 }), 7);
	await assert.rejects(() => waitFor(() => false, { timeout: 150, interval: 20, label: "algo que no pasa" }), /Timeout de 150 ms/u);
	assert.equal(await waitFor(() => true, { timeout: 500 }), true);
	assert.equal(pendingSessionCount(), 0);
	await closeAllSessions();
});

// --- negativas del servidor y estructura de las reglas ---------------------------

test("la negativa del servidor se normaliza sin confundir timeouts ni fallas de auth", async () => {
	const { normalizeDenial } = await import("./live-lobby/helpers.mjs");
	const legacy = normalizeDenial(new Error("Permission denied"));
	assert.equal(legacy.code, "PERMISSION_DENIED");
	assert.equal(legacy.name, "PermissionDeniedError");
	assert.match(legacy.message, /Permission denied/u);
	const structured = Object.assign(new Error("denied"), { code: "PERMISSION_DENIED" });
	assert.equal(normalizeDenial(structured), structured, "un código ya normalizado no se envuelve");

	const timeout = new Error("Timeout de 8000 ms esperando leer rooms/x");
	assert.equal(normalizeDenial(timeout), timeout);
	const auth = Object.assign(new Error("auth/invalid-credential"), { code: "auth/invalid-credential" });
	assert.equal(normalizeDenial(auth), auth);
	const network = new Error("ECONNREFUSED");
	assert.equal(normalizeDenial(network), network);
	assert.equal(normalizeDenial(undefined), undefined);
});

test("las reglas siguen siendo de hoja exacta y el código exige sala viva", async () => {
	const { readFileSync } = await import("node:fs");
	const rules = JSON.parse(readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;

	assert.equal(rules[".read"], false);
	assert.equal(rules[".write"], false);

	const codeRead = rules.roomCodes["$code"][".read"];
	assert.match(codeRead, /codeAttempts/u, "la lectura del código exige el intento aceptado");
	assert.match(codeRead, /codeClaims'\)\.child\(auth\.uid\)\.val\(\) === \$code/u, "la lectura exige el código reclamado exacto");
	assert.match(codeRead, /root\.child\('rooms'\)/u, "la lectura del código exige la sala");
	assert.match(codeRead, /ttlMs/u, "la lectura del código vence con el TTL del servidor");

	const room = rules.rooms["$roomId"];
	// La sala sólo se puede borrar entera y sólo por su anfitrión dueño (T2b/S12).
	const roomDelete = room[".write"];
	assert.match(roomDelete, /!newData\.exists\(\)/u, "la sala no se escribe: sólo se borra entera");
	assert.match(roomDelete, /meta'\)\.child\('hostUid'\)\.val\(\) === auth\.uid/u, "sólo el anfitrión dueño borra");
	assert.match(roomDelete, /allowlist/u, "el borrado exige la lista de anfitriones");
	assert.match(roomDelete, /sign_in_provider/u, "el borrado exige la sesión Google");
	assert.equal(/newData\.(isString|isNumber)|newData\.val\(\)/u.test(roomDelete), false, "la regla no admite escribir datos nuevos");
	for (const container of ["meta", "board", "seats", "members", "viewers", "viewerSlots", "presence", "bans"]) {
		assert.equal(room[container][".write"], false, `${container} no se escribe como contenedor completo`);
	}
	assert.equal(room.board[".read"].includes("allowlist"), true);
	assert.match(room.board[".read"], /sign_in_provider/u);

	// Expulsión: liberar la butaca y borrar la membresía exigen la otra mitad.
	assert.match(room.seats["$seat"][".write"], /!newData\.exists\(\)/u);
	assert.match(room.seats["$seat"][".write"], /bans/u);
	assert.match(room.members["$uid"][".write"], /!newData\.exists\(\)/u);
	assert.match(room.members["$uid"][".write"], /seats/u);

	// El ingreso es recíproco: la butaca exige la membresía y viceversa.
	assert.match(room.seats["$seat"].uid[".write"], /members/u);
	assert.match(room.members["$uid"].seat[".write"], /seats|seat/u);
	assert.equal(room.members["$uid"].seat[".write"].includes("matches"), true, "la butaca está acotada por patrón");

	// Un espectador registrado no reserva butaca: ambas hojas de admisión lo excluyen.
	for (const field of ["uid", "alias", "avatar", "joinedAt", "schema"]) {
		const rule = room.seats["$seat"][field][".write"];
		assert.match(rule, /viewers'\)\.child\(auth\.uid\)/u, `seat/${field} excluye espectadores`);
		assert.match(rule, /newData\.parent\(\)/u, `seat/${field} también mira la escritura fusionada`);
	}
	for (const field of ["uid", "alias", "avatar", "seat", "joinedAt", "schema", "role"]) {
		const rule = room.members["$uid"][field][".write"];
		assert.match(rule, /viewers'\)\.child\(auth\.uid\)/u, `member/${field} excluye espectadores`);
		assert.match(rule, /newData\.parent\(\)/u, `member/${field} también mira la escritura fusionada`);
	}

	// Presencia: cuatro cupos fijos. Borrar la conexión propia vale incluso si el nodo no
	// existe todavía (el onDisconnect se registra antes de publicar), y sólo para el UID propio.
	assert.equal("$connId" in room.presence["$uid"].connections, false, "no hay identificadores de conexión libres");
	for (const connectionId of ["c0", "c1", "c2", "c3"]) {
		const connection = room.presence["$uid"].connections[connectionId];
		const connectionDelete = connection[".write"];
		assert.match(connectionDelete, /auth\.uid === \$uid/u);
		assert.match(connectionDelete, /!newData\.exists\(\)/u);
		assert.equal(connectionDelete.includes("data.exists()"), false, "el registro previo no puede ser obligatorio para el onDisconnect");
		assert.match(connection.id[".write"], new RegExp(`\\b${connectionId}\\b`, "u"), `${connectionId}: el id es el cupo`);
		for (const field of ["id", "at", "schema"]) {
			assert.match(connection[field][".write"], /createdAt'\)\.val\(\) \+ 86400000/u, `${connectionId}/${field}: la presencia vence con la sala`);
		}
	}
	assert.equal(room.presence["$uid"].connections.c4, undefined, "no existe un quinto cupo de conexión");

	// Pantallas públicas: tres cupos exactos y recíprocos con el registro del espectador.
	assert.match(room.viewers["$uid"].slot[".write"], /viewerSlots/u, "el registro exige el cupo reservado");
	for (const slot of ["0", "1", "2"]) {
		const cupo = room.viewerSlots[slot];
		assert.match(cupo[".write"], /!newData\.exists\(\)/u, `el cupo ${slot} sólo se libera, no se escribe`);
		assert.match(cupo[".write"], /hostUid'\)\.val\(\) === auth\.uid/u, `el cupo ${slot} sólo lo libera el anfitrión`);
		assert.match(cupo[".write"], /viewers/u, `el cupo ${slot} exige el registro recíproco al liberarse`);
		assert.match(cupo.uid[".write"], /viewers/u, `el cupo ${slot} exige el registro recíproco`);
		assert.match(cupo.uid[".write"], /!data\.parent\(\)\.exists\(\)/u, `el cupo ${slot} no se pisa`);
	}
	assert.match(room.viewers["$uid"][".write"], /!newData\.exists\(\)/u, "el registro del espectador sólo se libera");
	assert.match(room.viewers["$uid"][".write"], /viewerSlots/u, "el registro exige liberar su cupo en la misma escritura");
	assert.match(room.viewers["$uid"][".write"], /hostUid'\)\.val\(\) === auth\.uid/u, "sólo el anfitrión libera el registro");
	assert.equal(room.viewerSlots["3"], undefined, "no existe un cuarto cupo de pantalla");
	assert.equal("$slot" in room.viewerSlots, false, "los cupos de pantalla son exactos, no un comodín");

	// Lecturas compartidas: vencen con la sala; la rama del anfitrión no cambia.
	for (const [label, read] of [
		["meta", room.meta[".read"]],
		["seats", room.seats[".read"]],
		["members", room.members[".read"]],
		["viewers", room.viewers[".read"]],
		["viewerSlots", room.viewerSlots[".read"]],
		["presence", room.presence[".read"]],
		["round/public", room.round.public[".read"]],
		["rounds", room.rounds[".read"]],
	]) {
		assert.match(read, /hostUid/u, `${label}: el anfitrión sigue leyendo`);
		assert.match(read, /createdAt'\)\.val\(\) \+ 86400000/u, `${label}: la lectura de miembro/espectador vence`);
	}
});

test("las fixtures efímeras cierran Auth antes de borrar la app y sólo del proyecto demo", async () => {
	const { createTestFirebaseModules } = await import("./live-lobby/helpers.mjs");
	const calls = [];
	const demoApp = { options: { projectId: "demo-jla-live-lobby" } };
	const foreignApp = { options: { projectId: "jla-dinamicas-biblicas" } };
	const base = {
		app: {
			initializeApp: (config) => (config === "ajena" ? foreignApp : demoApp),
			deleteApp: async (app) => {
				calls.push(`deleteApp:${app.options.projectId}`);
			},
		},
		auth: {
			memoryPersistence: { type: "memory" },
			initializeAuth: (app) => {
				calls.push(`initializeAuth:${app.options.projectId}`);
				return { app };
			},
			signOut: async (auth) => {
				calls.push(`signOut:${auth.app.options.projectId}`);
			},
		},
		database: { goOffline: () => calls.push("goOffline") },
	};

	const modules = createTestFirebaseModules(base);
	// El cliente y la sesión cruda piden `signOut`/`deleteApp` a estos módulos.
	const app = modules.app.initializeApp("demo");
	modules.auth.initializeAuth(app, { persistence: modules.auth.memoryPersistence });
	await modules.app.deleteApp(app);
	assert.deepEqual(calls, [
		"initializeAuth:demo-jla-live-lobby",
		"signOut:demo-jla-live-lobby",
		"deleteApp:demo-jla-live-lobby",
	]);

	// Una app que la suite no creó (otro proyecto) nunca recibe `signOut`.
	calls.length = 0;
	const foreign = modules.app.initializeApp("ajena");
	modules.auth.initializeAuth(foreign, { persistence: modules.auth.memoryPersistence });
	await modules.app.deleteApp(foreign);
	assert.deepEqual(calls, ["initializeAuth:jla-dinamicas-biblicas", "deleteApp:jla-dinamicas-biblicas"]);

	// `signOut` que falla no impide borrar la app (el cierre no se cuelga ni se saltea).
	calls.length = 0;
	const flaky = createTestFirebaseModules({
		...base,
		app: { initializeApp: () => demoApp, deleteApp: async () => calls.push("deleteApp") },
		auth: { ...base.auth, signOut: async () => { throw new Error("emulador caído"); } },
	});
	const app2 = flaky.app.initializeApp("demo");
	flaky.auth.initializeAuth(app2, { persistence: flaky.auth.memoryPersistence });
	await assert.rejects(flaky.app.deleteApp(app2), { message: "emulador caído" });
	assert.deepEqual(calls, ["initializeAuth:demo-jla-live-lobby", "deleteApp"]);
});

test("el lector QR usa el export real del bundle local y devuelve null sin código", async () => {
	const { readQrFromImageData } = await import("../src/live/lobby/qr.js");
	const data = new Uint8ClampedArray(40 * 40 * 4).fill(255);
	assert.equal(await readQrFromImageData({ width: 40, height: 40, data }), null);
});

// --- T2b: fin de partida, ranking descargable y borrado (S12) ----------------------

test("el ranking descargable es un CSV con BOM, acentos intactos, orden y empates", async () => {
	const { buildRankingCsv, RANKING_CSV_COLUMNS } = await import("../src/live/lobby/ranking.js");
	assert.deepEqual([...RANKING_CSV_COLUMNS], ["posicion", "alias", "puntaje"]);

	const csv = buildRankingCsv([
		{ alias: "José Pérez", score: 20 },
		{ alias: "Ana", score: 30 },
		{ alias: "Caro", score: 20 },
		{ alias: "Beto", score: 0 },
	]);

	assert.equal(csv.startsWith("\uFEFF"), true, "empieza con BOM para que Excel lea UTF-8");
	assert.equal(
		csv,
		[
			"posicion,alias,puntaje",
			"1,Ana,30",
			"2,Caro,20",
			"2,José Pérez,20",
			"4,Beto,0",
		].join("\r\n").replace(/^/u, "\uFEFF"),
	);
	assert.equal(csv.includes("José Pérez"), true, "los acentos viajan tal cual, sin escapes");
	assert.equal(csv.includes("=" ), false, "un ranking normal no agrega caracteres raros");
});

test("el ranking neutraliza fórmulas, tabulaciones y comillas en los alias", async () => {
	const { buildRankingCsv } = await import("../src/live/lobby/ranking.js");
	const csv = buildRankingCsv([
		{ alias: "=1+1", score: 5 },
		{ alias: "+SUMA(A1)", score: 4 },
		{ alias: "-2+3", score: 3 },
		{ alias: "@hola", score: 2 },
		{ alias: "\tAna", score: 1 },
		{ alias: "Ana, \"la jefa\"", score: 0 },
	]);

	const rows = csv.slice(1).split("\r\n");
	assert.deepEqual(rows, [
		"posicion,alias,puntaje",
		"1,'=1+1,5",
		"2,'+SUMA(A1),4",
		"3,'-2+3,3",
		"4,'@hola,2",
		"5,'\tAna,1",
		"6,\"Ana, \"\"la jefa\"\"\",0",
	]);
});

test("el ranking vacío y los puntajes inválidos no rompen el CSV", async () => {
	const { buildRankingCsv } = await import("../src/live/lobby/ranking.js");
	assert.equal(buildRankingCsv([]), "\uFEFFposicion,alias,puntaje");
	assert.equal(buildRankingCsv(), "\uFEFFposicion,alias,puntaje");
	const csv = buildRankingCsv([
		{ alias: "Ana", score: Number.NaN },
		{ alias: "Beto", score: -5 },
		{ alias: "Caro", score: 12.7 },
	]);
	assert.deepEqual(csv.slice(1).split("\r\n"), [
		"posicion,alias,puntaje",
		"1,Caro,12",
		"2,Ana,0",
		"2,Beto,0",
	]);
});

test("terminar la partida es una escritura de rutas exactas: sala, código e índice", async () => {
	const { buildRoomDeleteUpdate } = await import("../src/live/lobby/updates.js");
	assert.deepEqual(buildRoomDeleteUpdate({ hostUid: "host-uid", roomId: "room-0001", code: "000042" }), {
		"rooms/room-0001": null,
		"roomCodes/000042": null,
		"hostRooms/host-uid/room-0001": null,
	});
	assert.throws(() => buildRoomDeleteUpdate({ hostUid: "host-uid", roomId: "a/b", code: "000042" }), TypeError);
	assert.throws(() => buildRoomDeleteUpdate({ hostUid: "host-uid", roomId: "room-0001", code: "42" }), TypeError);
});

test("liberar un cupo público y descartar un intento vencido son escrituras exactas", async () => {
	const { buildReleaseViewerUpdate, buildStaleCodeAttemptDeleteUpdate, buildHostRoomIndexUpdate } = await import(
		"../src/live/lobby/updates.js"
	);
	assert.deepEqual(buildReleaseViewerUpdate({ roomId: "room-0001", uid: "uid-viewer", slot: 1 }), {
		"rooms/room-0001/viewers/uid-viewer": null,
		"rooms/room-0001/viewerSlots/1": null,
	});
	assert.throws(() => buildReleaseViewerUpdate({ roomId: "room-0001", uid: "uid-viewer", slot: 3 }), TypeError);
	assert.deepEqual(buildStaleCodeAttemptDeleteUpdate({ uid: "uid-player" }), {
		"codeAttempts/uid-player": null,
		"codeClaims/uid-player": null,
	});
	assert.deepEqual(buildHostRoomIndexUpdate({ hostUid: "host-uid", roomId: "room-0001", present: true }), {
		"hostRooms/host-uid/room-0001": true,
	});
	assert.deepEqual(buildHostRoomIndexUpdate({ hostUid: "host-uid", roomId: "room-0001", present: false }), {
		"hostRooms/host-uid/room-0001": null,
	});
});

test("crear la sala escribe su índice de anfitrión, no un contenedor", async () => {
	const { buildRoomCreateUpdate } = await import("../src/live/lobby/updates.js");
	const prepared = prepareBoardArtifact(approvedSetup());
	assert.equal(prepared.ok, true);
	const update = buildRoomCreateUpdate({
		roomId: "room-0001",
		code: "000042",
		title: "Sala de prueba",
		hostUid: "host-uid",
		board: prepared.board,
	});
	assert.equal(update["hostRooms/host-uid/room-0001"], true, "la sala y su índice viajan juntos");
	const paths = Object.keys(update);
	assert.equal(
		paths.some((path) => paths.some((other) => other !== path && other.startsWith(`${path}/`))),
		false,
		"ninguna ruta del alta es contenedora de otra",
	);
});

test("los borrados del fin de partida son exclusivos del anfitrión y recíprocos", async () => {
	const { readFileSync } = await import("node:fs");
	const rules = JSON.parse(readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;

	// Índice del anfitrión: lectura y escritura sólo del dueño; alta sólo con una sala nueva.
	const hostRooms = rules.hostRooms["$hostUid"];
	assert.equal(hostRooms[".read"].includes("auth.uid === $hostUid"), true, "el índice propio es la única lectura");
	const indexWrite = hostRooms["$roomId"][".write"];
	assert.match(indexWrite, /!newData\.exists\(\)/u, "el índice propio se puede borrar");
	assert.match(indexWrite, /newData\.val\(\) === true/u, "el alta sólo vale `true`");
	assert.match(indexWrite, /!data\.exists\(\)/u, "el índice no se pisa");
	assert.match(indexWrite, /!root\.child\('rooms'\)\.child\(\$roomId\)\.exists\(\)/u, "el alta exige una sala nueva");
	assert.match(indexWrite, /newData\.parent\(\)\.parent\(\)\.parent\(\)\.child\('rooms'\)/u, "el alta mira la escritura fusionada");
	assert.match(indexWrite, /\$hostUid === auth\.uid/u, "nadie indexa salas ajenas");

	// Código: sólo su anfitrión lo borra, y nunca se reescribe.
	const codeDelete = rules.roomCodes["$code"][".write"];
	assert.match(codeDelete, /!newData\.exists\(\)/u, "el código sólo se borra");
	assert.match(codeDelete, /hostUid'\)\.val\(\) === auth\.uid/u, "el código lo borra su anfitrión");
	assert.ok(rules.roomCodes["$code"].schema[".write"].includes("newData.exists()"), "el alta del código sigue intacta");

	// Intento y código reclamado: se borran vencidos y juntos, nunca frescos.
	const attemptWrite = rules.codeAttempts["$uid"][".write"];
	assert.match(attemptWrite, /!newData\.exists\(\)/u, "el intento vencido se puede borrar");
	assert.match(attemptWrite, /now - data\.val\(\) > 20000/u, "sólo pasado el vencimiento de 20 s");
	assert.match(attemptWrite, /codeClaims/u, "el borrado exige el código reclamado en la misma escritura");
	assert.match(attemptWrite, /newData\.val\(\) === now/u, "el alta del intento sigue exigiendo el reloj del servidor");
	assert.match(attemptWrite, />= 2000/u, "el enfriamiento de 2 s sigue en la regla");
	const claimWrite = rules.codeClaims["$uid"][".write"];
	assert.match(claimWrite, /!newData\.exists\(\)/u, "el código reclamado vencido se puede borrar");
	assert.match(claimWrite, /now - root\.child\('codeAttempts'\)\.child\(\$uid\)\.val\(\) > 20000/u, "sólo con el intento vencido");
	assert.match(claimWrite, /codeAttempts/u, "exige el intento en la misma escritura");
	assert.equal(rules.codeClaims["$uid"][".read"].includes("auth.uid === $uid"), true, "la lectura del código reclamado no cambia");
});

// --- enlaces y textos según el modo resuelto (T4) ---------------------------

test("los enlaces del modo público abren desde un teléfono y nunca llevan ?modo=emulador", () => {
	const links = liveRoomLinks({
		mode: "publico",
		origin: LIVE_PAGES_ORIGIN,
		basePath: LIVE_PAGES_BASE_PATH,
		code: "000042",
	});
	assert.equal(links.joinUrl, "https://d-yanez.github.io/jla-dinamicas-biblicas/#/juego/sopa/sala/000042");
	assert.equal(links.projectorUrl, "https://d-yanez.github.io/jla-dinamicas-biblicas/#/juego/sopa/pantalla/000042");
	for (const url of [links.joinUrl, links.projectorUrl]) {
		assert.equal(/127\.0\.0\.1|localhost|\[?::1\]?|modo=emulador/u.test(url), false, `enlace no alcanzable: ${url}`);
	}
});

test("el modo público usa el origen y la ruta publicados aunque la página se abra desde loopback", () => {
	const links = liveRoomLinks({ mode: "publico", origin: "http://127.0.0.1:8000", basePath: "/", code: "123456" });
	assert.equal(links.joinUrl, `${LIVE_PAGES_ORIGIN}${LIVE_PAGES_BASE_PATH}#/juego/sopa/sala/123456`);
	assert.equal(links.projectorUrl, `${LIVE_PAGES_ORIGIN}${LIVE_PAGES_BASE_PATH}#/juego/sopa/pantalla/123456`);
});

test("el modo emulador conserva el enlace de siempre con ?modo=emulador", () => {
	const links = liveRoomLinks({ mode: "emulator", origin: "http://127.0.0.1:8123", basePath: "/", code: "000042" });
	assert.equal(links.joinUrl, "http://127.0.0.1:8123/#/juego/sopa/sala/000042?modo=emulador");
	assert.equal(links.projectorUrl, "http://127.0.0.1:8123/#/juego/sopa/pantalla/000042?modo=emulador");
	const subpath = liveRoomLinks({ mode: "emulator", origin: "http://localhost:8000", basePath: "/jla/", code: "123456" });
	assert.equal(subpath.joinUrl, "http://localhost:8000/jla/#/juego/sopa/sala/123456?modo=emulador");
});

test("un modo sin resolver o un código inválido no producen enlaces", () => {
	for (const mode of [undefined, null, "disabled", "auto", "publico "]) {
		assert.throws(
			() => liveRoomLinks({ mode, origin: LIVE_PAGES_ORIGIN, basePath: LIVE_PAGES_BASE_PATH, code: "000042" }),
			(error) => error.code === LIVE_ERROR.productionDisabled,
			`el modo ${String(mode)} no puede armar enlaces`,
		);
	}
	assert.throws(() => liveRoomLinks({ mode: "publico", code: "12345" }), (error) => error.code === LIVE_ERROR.invalidCode);
});

test("los textos del modo emulador siguen avisando que Firebase está emulado", () => {
	const copy = lobbyCopy("emulator");
	assert.equal(copy.badge, "Piloto local · Firebase emulado");
	assert.equal(copy.login, "Entrar como administrador de prueba");
	assert.match(copy.hint, /localhost/u);
	assert.match(copy.connected, /emulador/u);
	assert.match(copy.status, /piloto local/u);
});

test("los textos del sitio publicado son neutros y el anfitrión entra con Google", () => {
	for (const mode of ["publico", null, undefined]) {
		const copy = lobbyCopy(mode);
		const all = [copy.badge, copy.hint, copy.status, copy.login, copy.connected, copy.reconnecting].join(" | ");
		assert.equal(/emulad|localhost|127\.0\.0\.1/iu.test(all), false, `texto de ${String(mode)}: ${all}`);
		assert.equal(copy.login, "Entrar con Google");
		assert.equal(copy.copyUid, "Copiar UID");
		assert.match(copy.allowlistUidLabel, /UID/u);
		assert.match(copy.allowlistHint, /allowlist/u);
	}
});


// --- T5b: rondas seguidas, tope de diez y ranking acumulado (S13) -------------------

test("las reglas acotan las rondas seguidas: archivo único por índice, tope y palabra única", async () => {
	const { readFile } = await import("node:fs/promises");
	const { MAX_ROUNDS_PER_ROOM, isRoundIndex, isRoundWord } = await import("../src/live/lobby/paths.js");
	const { nextRoundIndex } = await import("../src/live/round/model.js");
	const rules = JSON.parse(await readFile(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;
	assert.equal(MAX_ROUNDS_PER_ROOM, 10);
	assert.equal(isRoundIndex(0), true);
	assert.equal(isRoundIndex("9"), true);
	assert.equal(isRoundIndex(10), false);
	assert.equal(isRoundIndex("10"), false);
	assert.equal(isRoundWord("CRUZ"), true);
	assert.equal(isRoundWord("cruz"), false);
	assert.equal(nextRoundIndex({}), 0);
	assert.equal(nextRoundIndex({ 0: {}, 1: {}, 3: {} }), 2, "reusa el primer índice libre");
	assert.equal(nextRoundIndex(Object.fromEntries(Array.from({ length: 10 }, (_, index) => [String(index), {}]))), null, "diez rondas agotan la sala");

	const room = rules.rooms["$roomId"];
	// La ronda viva sólo se borra entera, por el anfitrión, y sólo cuando ya terminó.
	const roundDelete = room.round[".write"];
	assert.match(roundDelete, /!newData\.exists\(\)/u, "la ronda no se escribe: sólo se borra entera");
	assert.match(roundDelete, /hostUid'\)\.val\(\) === auth\.uid/u, "sólo el anfitrión dueño la cierra");
	assert.match(roundDelete, /data\.child\('public'\)\.child\('openedAt'\)\.isNumber\(\)/u, "exige una ronda abierta");
	assert.match(roundDelete, /data\.child\('public'\)\.child\('closedAt'\)\.isNumber\(\)/u, "vale el cierre del anfitrión");
	assert.match(roundDelete, /now >= data\.child\('public'\)\.child\('openedAt'\)\.val\(\) \+ data\.child\('public'\)\.child\('durationMs'\)\.val\(\)/u, "o el fin del reloj del servidor");

	// Cierre adelantado: una sola marca del servidor sobre la ronda viva.
	const closedAt = room.round.public.closedAt[".write"];
	assert.match(closedAt, /newData\.val\(\) === now/u);
	assert.match(closedAt, /!data\.exists\(\)/u);
	assert.match(closedAt, /hostUid'\)\.val\(\) === auth\.uid/u);

	// Tope de diez: la apertura exige al menos un índice libre de 0..9.
	const openedAt = room.round.public.openedAt[".write"];
	for (let index = 0; index < MAX_ROUNDS_PER_ROOM; index += 1) {
		const free = `!root.child('rooms').child($roomId).child('rounds').child('${index}').exists()`;
		assert.equal(openedAt.includes(free), true, `la ronda once no entra por el índice ${index}`);
	}
	assert.equal(openedAt.includes("numChildren"), false, "el emulador no ofrece numChildren: el tope se enumera");
	assert.match(openedAt, /!root\.child\('rooms'\)\.child\(\$roomId\)\.child\('round'\)\.exists\(\)/u, "una ronda viva por vez");

	// Ninguna palabra se anuncia dos veces en la misma sala.
	assert.match(room.round.public.target[".write"], /usedWords/u);
	assert.match(room.round.public.target[".write"], /!root\.child\('rooms'\)\.child\(\$roomId\)\.child\('usedWords'\)\.child\(newData\.val\(\)\)\.exists\(\)/u);
	const mark = room.usedWords["$word"][".write"];
	assert.match(mark, /!data\.exists\(\)/u, "la marca se escribe una sola vez");
	assert.match(mark, /newData\.val\(\) === true/u);
	assert.match(mark, /newData\.parent\(\)\.parent\(\)\.child\('round'\)\.child\('public'\)\.child\('target'\)\.val\(\) === \$word/u, "la marca es la palabra anunciada en la misma escritura");
	assert.equal(room.usedWords[".write"], false);

	// Archivo por ronda: copia exacta y una sola vez por índice.
	const archive = room.rounds["$round"];
	for (const field of ["schema", "target", "openedAt", "durationMs"]) {
		const rule = archive[field][".write"];
		assert.match(rule, /\$round\.matches\(\/\^\[0-9\]\$\/\)/u, `${field}: el índice es 0..9`);
		assert.match(rule, /!data\.parent\(\)\.exists\(\)/u, `${field}: el índice no se pisa`);
		assert.match(rule, /!newData\.parent\(\)\.parent\(\)\.parent\(\)\.child\('round'\)\.exists\(\)/u, `${field}: archivar exige que la ronda viva desaparezca`);
	}
	for (const field of ["target", "openedAt", "durationMs"]) {
		assert.match(archive[field][".write"], new RegExp(`newData\\.val\\(\\) === root\\.child\\('rooms'\\).*child\\('round'\\)\\.child\\('public'\\)\\.child\\('${field}'\\)\\.val\\(\\)`, "u"), `${field}: copia el valor del servidor`);
	}
	assert.match(archive.schema[".write"], /jla\.live\.round-archive\.v1/u);
	assert.equal(archive[".write"], false, "el archivo no se escribe como contenedor");
	assert.equal(archive.receipts[".write"], false);
	const receipt = archive.receipts["$uid"][".write"];
	assert.match(receipt, /!data\.parent\(\)\.parent\(\)\.exists\(\)/u, "el comprobante archivado no se pisa");
	assert.match(receipt, /newData\.parent\(\)\.parent\(\)\.parent\(\)\.parent\(\)\.child\('round'\)\.exists\(\)/u);
	assert.match(receipt, /root\.child\('rooms'\)\.child\(\$roomId\)\.child\('round'\)\.child\('receipts'\)\.child\(\$uid\)\.child\('receivedAt'\)\.isNumber\(\)/u, "sólo se archiva un comprobante real");
	assert.match(receipt, /newData\.val\(\) === root\.child\('rooms'\)\.child\(\$roomId\)\.child\('round'\)\.child\('receipts'\)\.child\(\$uid\)\.child\('receivedAt'\)\.val\(\)/u, "la marca copiada es exactamente la del servidor");
	assert.match(receipt, /\$round\.matches\(\/\^\[0-9\]\$\/\)/u);

	// El cierre adelantado corta los envíos de la ronda viva.
	for (const [label, rule] of [
		["attempt/answerKey", room.round.attempts["$uid"].answerKey[".write"]],
		["receipt/receivedAt", room.round.receipts["$uid"].receivedAt[".write"]],
	]) {
		assert.match(rule, /child\('public'\)\.child\('closedAt'\)\.exists\(\)/u, `${label}: una ronda cerrada no recibe envíos`);
	}
});

test("el ranking acumulado suma rondas, comparte empates y deja en cero a quien no respondió", async () => {
	const { buildCumulativeRanking, buildRankingCsv } = await import("../src/live/lobby/ranking.js");
	const archives = {
		0: { target: "FE", openedAt: 10_000, durationMs: 30_000, receipts: { ana: 10_000, beto: 25_000 } },
		1: { target: "CRUZ", openedAt: 100_000, durationMs: 30_000, receipts: { ana: 100_000, caro: 115_000 } },
	};
	const ranking = buildCumulativeRanking({
		archives,
		roster: [
			{ uid: "ana", alias: "Ana" },
			{ uid: "beto", alias: "Beto" },
			{ uid: "caro", alias: "Caro" },
			{ uid: "dani", alias: "Dani" },
		],
	});
	assert.deepEqual(ranking.map((row) => [row.position, row.alias, row.score, row.rounds]), [
		[1, "Ana", 2000, 2],
		[2, "Beto", 550, 1],
		[2, "Caro", 550, 1],
		[4, "Dani", 0, 0],
	]);
	const csv = buildRankingCsv(ranking);
	assert.equal(csv, "\uFEFFposicion,alias,puntaje\r\n1,Ana,2000\r\n2,Beto,550\r\n2,Caro,550\r\n4,Dani,0");
});

test("un comprobante fuera de la ventana del servidor no suma y un reintento no descuenta", async () => {
	const { buildCumulativeRanking } = await import("../src/live/lobby/ranking.js");
	const ranking = buildCumulativeRanking({
		archives: {
			0: { openedAt: 10_000, durationMs: 30_000, receipts: { ana: 10_000, beto: 40_000, caro: 9_999 } },
		},
		roster: [{ uid: "ana", alias: "Ana" }, { uid: "beto", alias: "Beto" }, { uid: "caro", alias: "Caro" }],
	});
	// ana responde al abrir: 1000. beto llega justo al cierre y caro antes de abrir: fuera de la
	// ventana del servidor, así que suman 0 y no pierden nada de otras rondas.
	assert.deepEqual(ranking.map((row) => [row.position, row.alias, row.score, row.rounds]), [
		[1, "Ana", 1000, 1],
		[2, "Beto", 0, 0],
		[2, "Caro", 0, 0],
	]);
	const empty = buildCumulativeRanking({});
	assert.deepEqual(empty, []);
	assert.deepEqual(buildCumulativeRanking({ archives: { 0: { openedAt: 1, durationMs: 30_000, receipts: { ana: 1 } } }, roster: [{ uid: "ana", alias: "Ana" }] }).map((row) => row.score), [1000]);
	assert.deepEqual(buildCumulativeRanking({ archives: null, roster: [{ uid: "ana", alias: "Ana" }] }).map((row) => [row.position, row.score]), [[1, 0]], "sin rondas todos quedan en cero, sin desaparecer");
});

test("el ingreso del anfitrión con Google espera a la persona y el resto de las operaciones sigue acotado", async () => {
	const { readFileSync } = await import("node:fs");
	const { OPERATION_TIMEOUT_MS, HOST_SIGN_IN_TIMEOUT_MS } = await import("../src/live/lobby/timeouts.js");
	assert.equal(OPERATION_TIMEOUT_MS, 10_000, "las operaciones de red siguen con 10 s");
	assert.ok(HOST_SIGN_IN_TIMEOUT_MS >= 120_000, "elegir la cuenta de Google puede tardar más de 10 s");
	const source = readFileSync(new URL("../src/live/lobby-screen.js", import.meta.url), "utf8");
	assert.match(source, /authenticate: \(\) => run\(authenticate, \{ timeoutMs: HOST_SIGN_IN_TIMEOUT_MS \}\)/u, "sólo el ingreso usa el límite largo");
	assert.equal((source.match(/timeoutMs: HOST_SIGN_IN_TIMEOUT_MS/gu) ?? []).length, 1, "ninguna otra operación usa el límite largo");
	assert.match(source, /setTimeout\([^]*?timeoutMs\)/u, "el temporizador usa el límite recibido");
});

// --- pista de los últimos segundos (T6c/S17, momento de S29) ------------------

test("la pista es un payload de dos hojas con el reloj del servidor y celdas privadas", async () => {
	const { buildHintUpdate, buildRoundOpenUpdate } = await import("../src/live/lobby/updates.js");
	const { roundHintPath, roundPrivateCellPath, roundPrivatePath } = await import("../src/live/lobby/paths.js");
	const { hintCells, prepareRound } = await import("../src/live/round/model.js");
	const roomId = "sala-de-prueba";
	const update = buildHintUpdate({ roomId, cells: [62, 102] });
	assert.deepEqual(update, {
		[roundHintPath(roomId, "at")]: SERVER_TIMESTAMP,
		[roundHintPath(roomId, "cell0")]: 62,
		[roundHintPath(roomId, "cell1")]: 102,
	});
	assert.equal(roundHintPath(roomId, "cell0"), `rooms/${roomId}/round/hint/cell0`, "la hoja con dígito es válida");
	const single = buildHintUpdate({ roomId, cells: [62] });
	assert.equal(Object.keys(single).length, 2, "una sola celda escribe la marca y una hoja");
	assert.equal(Object.keys(single).some((path) => path.endsWith("/cell1")), false, "nunca una segunda celda inventada");
	assert.throws(() => buildHintUpdate({ roomId, cells: [1, 2, 3] }), TypeError, "tres celdas no se arman");
	assert.throws(() => buildHintUpdate({ roomId, cells: [] }), TypeError);
	assert.throws(() => buildHintUpdate({ roomId, cells: [-1] }), TypeError);
	assert.throws(() => buildHintUpdate({ roomId, cells: ["r0c0-r0c1"] }), TypeError, "una celda es un número del tablero");
	assert.throws(() => buildHintUpdate({ roomId: "sala/mala", cells: [1] }), TypeError);

	// La apertura escribe las celdas privadas de la palabra en la misma escritura que la solución.
	const letters = Array(144).fill("X");
	for (const [offset, letter] of [..."CRUZ"].entries()) letters[3 + offset * 12] = letter;
	const round = prepareRound({
		board: { size: 12, grid: letters.join(""), placements: { 0: { wordId: "w1", normalized: "CRUZ", direction: "down", start: { row: 0, col: 3 } } } },
		wordId: "w1",
		durationMs: 30_000,
	});
	assert.equal(round.ok, true);
	const opening = buildRoundOpenUpdate({ roomId, round });
	assert.deepEqual(round.private.cells, [3, 15, 27, 39], "las celdas privadas van en orden de la palabra");
	for (const [index, cell] of round.private.cells.entries()) {
		assert.equal(opening[roundPrivateCellPath(roomId, index)], cell, `la celda privada ${index} viaja en la apertura`);
	}
	assert.equal(opening[roundPrivatePath(roomId, "answer0")], round.private.answerKeys[0]);
	const hint = hintCells({ cells: round.private.cells, random: () => 0 });
	assert.deepEqual(hint, [3, 27], "la pista sale de esas celdas privadas");
	for (const cell of hint) assert.equal(round.private.cells.includes(cell), true);
});

test("las reglas publican la pista en los últimos cinco segundos, sólo con celdas privadas y una sola vez", async () => {
	const { readFileSync } = await import("node:fs");
	const rules = JSON.parse(readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;
	const round = rules.rooms["$roomId"].round;
	const hint = round.hint;
	assert.equal(hint[".write"], false, "la pista no se escribe como contenedor");
	assert.match(hint[".validate"], /hasChildren\(\['at','cell0'\]\)/u, "la marca y una celda llegan juntas");
	assert.equal(hint.cell2, undefined, "no existe una tercera celda");
	assert.match(hint[".read"], /members/u, "la lee el jugador");
	assert.match(hint[".read"], /viewers/u, "la lee la pantalla pública");
	assert.match(hint[".read"], /hostUid'\)\.val\(\) === auth\.uid/u, "la lee el anfitrión");
	for (const field of ["at", "cell0", "cell1"]) {
		const rule = hint[field][".write"];
		assert.match(rule, /allowlist/u, `${field}: exige la lista de anfitriones`);
		assert.match(rule, /sign_in_provider/u);
		assert.match(rule, /meta'\)\.child\('hostUid'\)\.val\(\) === auth\.uid/u, `${field}: sólo el anfitrión dueño`);
		assert.match(rule, /!data\.exists\(\)/u, `${field}: se escribe una sola vez`);
		assert.match(rule, /child\('public'\)\.child\('openedAt'\)\.val\(\) \+ [^]*?child\('durationMs'\)\.val\(\) - 5000/u, `${field}: exige los últimos cinco segundos (S29)`);
		assert.equal(rule.includes("now <"), false, `${field}: ninguna condición permite escribir antes`);
	}
	assert.match(hint.at[".write"], /newData\.val\(\) === now/u, "la marca la pone el servidor");
	assert.match(hint.cell0[".write"], /newData\.isNumber\(\)/u);
	assert.match(hint.cell0[".write"], /private'\)\.child\('cell0'\)\.val\(\)/u, "cada celda se compara con la lista privada");
	assert.match(hint.cell0[".write"], /private'\)\.child\('cell19'\)\.val\(\)/u);
	assert.match(hint.cell1[".write"], /newData\.val\(\) !== newData\.parent\(\)\.child\('cell0'\)\.val\(\)/u, "las dos celdas son distintas");
	assert.equal((hint.cell0[".write"].match(/private'\)\.child\('cell/gu) ?? []).length, 20, "veinte celdas privadas posibles");
	assert.match(round.private["$cell"][".write"], /\$cell\.matches\(\/\^cell\(\[0-9\]\|1\[0-9\]\)\$\//u, "sólo hojas cellN en lo privado");
	assert.match(round.private["$cell"][".write"], /newData\.val\(\) <= 143/u, "una celda del tablero 12x12");
	assert.match(round.private["$cell"][".write"], /meta'\)\.child\('locked'\)\.val\(\) === true/u, "sólo al abrir la ronda");
	assert.match(round.private["$cell"][".write"], /!root\.child\('rooms'\)\.child\(\$roomId\)\.child\('round'\)\.exists\(\)/u, "antes de abrir no hay celdas");
});

test("las reglas publican cuántos la encontraron sin exponer a nadie (S27)", async () => {
	const { readFileSync } = await import("node:fs");
	const rules = JSON.parse(readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;
	const found = rules.rooms["$roomId"].round.public.found;
	assert.ok(found, "el contador vive en la ronda pública");
	assert.match(found[".write"], /sign_in_provider/u, "sólo una cuenta de Google");
	assert.match(found[".write"], /allowlist/u, "sólo de la lista de anfitriones");
	assert.match(found[".write"], /meta'\)\.child\('hostUid'\)\.val\(\) === auth\.uid/u, "sólo el anfitrión dueño");
	assert.match(found[".write"], /child\('public'\)\.child\('openedAt'\)\.isNumber\(\)/u, "sólo con una ronda abierta");
	assert.match(found[".write"], /!root[^]*?child\('public'\)\.child\('closedAt'\)\.exists\(\)/u, "no se escribe con la ronda cerrada");
	assert.match(found[".write"], /now < root[^]*?child\('openedAt'\)\.val\(\) \+ [^]*?child\('durationMs'\)\.val\(\)/u, "no se escribe después del tiempo");
	assert.match(found[".write"], /!data\.exists\(\) \|\| newData\.val\(\) >= data\.val\(\)/u, "nunca puede bajar");
	assert.match(found[".validate"], /newData\.isNumber\(\)/u, "es un número");
	assert.match(found[".validate"], /newData\.val\(\) % 1 === 0/u, "es un entero");
	assert.match(found[".validate"], /newData\.val\(\) >= 0/u);
	assert.match(found[".validate"], /newData\.val\(\) <= 30/u, "como máximo el cupo de la sala");
	assert.equal(found[".read"], undefined, "el contador no necesita una lectura propia: viaja con la ronda pública");
	assert.equal(found.$other?.[".validate"], false, "no admite hijos: nunca nombres, UIDs ni respuestas");
});

// --- solución revelada (T6b/S15) -------------------------------------------

test("la revelación es un payload de dos hojas con el reloj del servidor", async () => {
	const { buildRevealUpdate } = await import("../src/live/lobby/updates.js");
	const { roundRevealPath } = await import("../src/live/lobby/paths.js");
	const roomId = "sala-de-prueba";
	const update = buildRevealUpdate({ roomId, answerKey: "r0c0-r0c3" });
	assert.deepEqual(update, {
		[roundRevealPath(roomId, "answer")]: "r0c0-r0c3",
		[roundRevealPath(roomId, "at")]: SERVER_TIMESTAMP,
	});
	assert.equal(Object.keys(update).length, 2, "no escribe nada más que la solución y su marca");
	assert.throws(() => buildRevealUpdate({ roomId }), TypeError, "sin solución no hay payload");
	assert.throws(() => buildRevealUpdate({ roomId, answerKey: "no-es-una-clave" }), TypeError);
	assert.throws(() => buildRevealUpdate({ roomId, answerKey: "r0c0-r2c3" }), TypeError, "la línea debe ser recta");
	assert.throws(() => buildRevealUpdate({ roomId: "sala/mala", answerKey: "r0c0-r0c3" }), TypeError, "la ruta no admite segmentos");
	assert.equal(roundRevealPath(roomId), `rooms/${roomId}/round/reveal`);
});

test("la revelación archivada copia exactamente la publicada y nunca la inventa", async () => {
	const { buildRoundArchiveUpdate } = await import("../src/live/lobby/updates.js");
	const roomId = "sala-de-prueba";
	const round = { target: "CRUZ", openedAt: 1_000, durationMs: 30_000 };
	const without = buildRoundArchiveUpdate({ roomId, index: 0, round, receipts: {} });
	assert.equal(Object.keys(without).some((path) => path.includes("/reveal/")), false, "sin revelación no se archiva ninguna");
	assert.equal(without[`rooms/${roomId}/round`], null, "la ronda viva se borra en la misma escritura");

	const reveal = { answer: "r0c0-r0c3", at: 1_500 };
	const withReveal = buildRoundArchiveUpdate({ roomId, index: 0, round, receipts: { ana: { receivedAt: 1_200 } }, reveal });
	assert.equal(withReveal[`rooms/${roomId}/rounds/0/reveal/answer`], "r0c0-r0c3");
	assert.equal(withReveal[`rooms/${roomId}/rounds/0/reveal/at`], 1_500);
	assert.equal(withReveal[`rooms/${roomId}/rounds/0/receipts/ana`], 1_200, "los comprobantes siguen igual");
	assert.equal(withReveal[`rooms/${roomId}/round`], null);
	assert.throws(() => buildRoundArchiveUpdate({ roomId, index: 0, round, receipts: {}, reveal: { answer: "r0c0-r0c3" } }), TypeError, "sin la marca del servidor no hay archivo");
	assert.throws(() => buildRoundArchiveUpdate({ roomId, index: 0, round, receipts: {}, reveal: { answer: "inventada", at: 1 } }), TypeError);
});

test("las reglas publican la solución sólo al anfitrión, sólo al terminar y sólo la verdadera", async () => {
	const { readFileSync } = await import("node:fs");
	const { roundRevealPath } = await import("../src/live/lobby/paths.js");
	const rules = JSON.parse(readFileSync(new URL("../firebase/live/database.rules.json", import.meta.url), "utf8")).rules;
	const room = rules.rooms["$roomId"];
	const reveal = room.round.reveal;
	assert.equal(room.round.reveal[".write"], false, "la revelación no se escribe como contenedor");
	assert.match(reveal[".validate"], /hasChildren\(\['answer','at'\]\)/u, "las dos hojas llegan juntas");
	const answer = reveal.answer[".write"];
	assert.match(answer, /allowlist/u, "exige la lista de anfitriones");
	assert.match(answer, /sign_in_provider/u);
	assert.match(answer, /meta'\)\.child\('hostUid'\)\.val\(\) === auth\.uid/u, "sólo el anfitrión dueño");
	assert.match(answer, /round'\)\.child\('public'\)\.child\('closedAt'\)\.isNumber\(\)/u, "vale el cierre del anfitrión");
	assert.match(answer, /now >= root\.child\('rooms'\).*child\('public'\)\.child\('openedAt'\)\.val\(\) \+ /u, "o el reloj del servidor");
	assert.match(answer, /durationMs'\)\.val\(\)/u);
	assert.match(answer, /!data\.exists\(\)/u, "se publica una sola vez");
	assert.match(answer, /private'\)\.child\('answer0'\)\.val\(\)/u, "el valor es la solución privada");
	assert.match(answer, /private'\)\.child\('answer1'\)\.val\(\)/u);
	assert.equal(answer.includes("now <"), false, "no se puede revelar antes del cierre");
	assert.match(reveal.at[".write"], /newData\.val\(\) === now/u, "la marca la pone el servidor");
	assert.match(reveal.at[".write"], /!data\.exists\(\)/u);
	assert.match(reveal[".read"], /hostUid'\)\.val\(\) === auth\.uid/u, "el anfitrión la lee");
	assert.match(reveal[".read"], /members/u);
	assert.match(reveal[".read"], /viewers/u);

	const archived = room.rounds["$round"].reveal;
	assert.equal(archived[".write"], false);
	const archivedAnswer = archived.answer[".write"];
	assert.match(archivedAnswer, /\$round\.matches\(\/\^\[0-9\]\$\/\)/u, "índice 0..9");
	assert.match(archivedAnswer, /!data\.exists\(\)/u, "no se pisa");
	assert.match(archivedAnswer, /!newData\.parent\(\)\.parent\(\)\.parent\(\)\.parent\(\)\.child\('round'\)\.exists\(\)/u, "archivar borra la ronda viva");
	assert.match(archivedAnswer, /round'\)\.child\('reveal'\)\.child\('answer'\)\.val\(\)/u, "copia la revelación publicada");
	assert.match(archivedAnswer, /private'\)\.child\('answer0'\)\.val\(\)/u, "y sigue siendo la solución privada");
	assert.match(archived.at[".write"], /round'\)\.child\('reveal'\)\.child\('at'\)\.val\(\)/u);
	assert.equal(room.usedWords[".write"], false, "la marca de palabra usada no se escribe como contenedor");
	assert.equal(roundRevealPath("sala-de-prueba"), "rooms/sala-de-prueba/round/reveal");
});

// --- textos del anfitrión listo (T6b) --------------------------------------

test("el mensaje del anfitrión listo cambia según el modo y no menciona la cuenta demo en público", async () => {
	const { hostReadyMessage } = await import("../src/live/lobby/copy.js");
	assert.equal(hostReadyMessage("emulator"), "Cuenta demo autorizada. Ya podés crear la sala con el tablero aprobado.");
	assert.equal(hostReadyMessage("publico"), "Anfitrión autorizado. Ya podés crear la sala con el tablero aprobado.");
	assert.equal(/cuenta demo/iu.test(hostReadyMessage("publico")), false, "el sitio publicado no habla de una cuenta demo");
	assert.equal(/demo|emulad|localhost/iu.test(hostReadyMessage("publico")), false);
	assert.match(lobbyCopy("publico").badge, /JLA Live/u);
});

// --- música de fondo (T6b/S14) --------------------------------------------

test("la música arranca en pausa y muda, cambia de pista en ciclo y recuerda el volumen", async () => {
	const music = await import("../src/live/audio/music.js");
	const start = music.initialMusicState({ count: 3, volume: 0.8 });
	assert.equal(start.playing, false, "arranca en pausa hasta que alguien toque");
	assert.equal(start.muted, true, "arranca muda: los navegadores bloquean el autoplay");
	assert.equal(start.index, 0);
	assert.equal(start.volume, 0.8);

	const playing = music.reduceMusicState(start, { type: "play" });
	assert.equal(playing.playing, true);
	assert.equal(playing.muted, false, "al tocar se reproduce con el volumen recordado");
	assert.equal(music.reduceMusicState(playing, { type: "pause" }).playing, false);
	assert.equal(music.reduceMusicState(start, { type: "toggle" }).playing, true);
	assert.equal(music.reduceMusicState(music.reduceMusicState(start, { type: "toggle" }), { type: "toggle" }).playing, false);

	assert.equal(music.reduceMusicState(start, { type: "next" }).index, 1);
	assert.equal(music.reduceMusicState({ ...start, index: 2 }, { type: "next" }).index, 0, "la última pista vuelve a la primera");
	assert.equal(music.reduceMusicState({ ...start, index: 2 }, { type: "previous" }).index, 1);
	assert.equal(music.reduceMusicState(start, { type: "next" }).playing, false, "cambiar de pista no arranca la reproducción");
	assert.equal(music.reduceMusicState({ ...start, playing: true }, { type: "next" }).playing, true);

	assert.equal(music.clampMusicVolume(2), 1);
	assert.equal(music.clampMusicVolume(-1), 0);
	assert.equal(music.clampMusicVolume("ruidoso"), music.MUSIC_DEFAULT_VOLUME);
	assert.equal(music.clampMusicVolume(undefined), music.MUSIC_DEFAULT_VOLUME);
	assert.equal(music.reduceMusicState({ ...start, volume: 0.5 }, { type: "volume", value: 3 }).volume, 1);

	const storage = new Map();
	const fake = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)); } };
	assert.equal(music.readStoredVolume(fake), music.MUSIC_DEFAULT_VOLUME, "sin valor guardado usa el volumen por defecto");
	assert.equal(music.writeStoredVolume(fake, 0.35), true);
	assert.equal(storage.get(music.MUSIC_VOLUME_KEY), "0.35");
	assert.equal(music.readStoredVolume(fake), 0.35, "el volumen se recuerda en este navegador");
	assert.equal(music.readStoredVolume({ getItem: () => "no-es-un-numero" }), music.MUSIC_DEFAULT_VOLUME);
	assert.equal(music.readStoredVolume({ getItem: () => "7" }), 1, "fuera de rango se recorta");
	assert.equal(music.writeStoredVolume({ setItem: () => { throw new Error("bloqueado"); } }, 0.5), false);
	assert.equal(music.readStoredVolume(undefined), music.MUSIC_DEFAULT_VOLUME, "sin almacenamiento cae al valor por defecto");
});

test("las pistas incluidas son instrumentales, cortas, livianas y con crédito verificado", async () => {
	const { readFile, stat } = await import("node:fs/promises");
	const music = await import("../src/live/audio/music.js");
	// S28: hasta cuatro pistas; la de suspenso suena por defecto.
	assert.ok(music.MUSIC_TRACKS.length >= 2 && music.MUSIC_TRACKS.length <= 4, "se incluyen de dos a cuatro pistas");
	assert.equal(music.MUSIC_TRACKS[0].id, "horror-suspense", "la pista por defecto es la de suspenso");
	assert.equal(music.musicTrack(music.initialMusicState().index).id, "horror-suspense");
	const credits = await readFile(new URL("../assets/audio/CREDITS.md", import.meta.url), "utf8");
	const ids = new Set();
	for (const track of music.MUSIC_TRACKS) {
		assert.equal(ids.has(track.id), false, `la pista ${track.id} es única`);
		ids.add(track.id);
		assert.match(track.file, /^[a-z0-9-]+\.mp3$/u, "el archivo final es MP3, compatible con todos los navegadores");
		assert.match(track.license, /CC0|dominio público|public domain/iu, "la licencia es de dominio público");
		assert.match(track.source, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/u, "la fuente es verificable");
		assert.ok(track.title.length > 0 && track.artist.length > 0);
		const info = await stat(new URL(`../assets/audio/${track.file}`, import.meta.url));
		assert.ok(info.size > 0 && info.size <= 3 * 1024 * 1024, `${track.file} pesa ${info.size} B`);
		assert.ok(credits.includes(track.title), `${track.title} está en CREDITS.md`);
		assert.ok(credits.includes(track.artist), `${track.artist} está en CREDITS.md`);
		assert.ok(credits.includes(track.source), "la fuente está en CREDITS.md");
		assert.ok(credits.includes(track.file), "el archivo está en CREDITS.md");
	}
	assert.equal(music.musicSource({ file: "x.mp3" }), "assets/audio/x.mp3", "la ruta es relativa al sitio: sin red externa");
	assert.equal(music.musicSource({ file: "x.mp3" }, "/jla-dinamicas-biblicas/"), "/jla-dinamicas-biblicas/assets/audio/x.mp3");
	assert.equal(music.musicSource({ file: "x.mp3" }, "/jla/"), "/jla/assets/audio/x.mp3");
	assert.equal(music.musicTrack(0).id, music.MUSIC_TRACKS[0].id);
	assert.equal(music.musicTrack(music.MUSIC_TRACKS.length), music.MUSIC_TRACKS[0], "un índice fuera de rango vuelve a la primera");
});

// --- tablero guardado en la cuenta del anfitrión (T6f/S23-S24) --------------

test("el tablero guardado se arma como registro acotado con la marca del servidor", async () => {
	const { buildHostBoardUpdate } = await import("../src/live/lobby/updates.js");
	const { hostBoardsPath } = await import("../src/live/lobby/paths.js");
	const setup = approvedSetup();
	const artifact = prepareBoardArtifact(setup).board;
	const update = buildHostBoardUpdate({ uid: "anfitrion-1", setup });
	assert.deepEqual(Object.keys(update), [hostBoardsPath("anfitrion-1")], "una sola ruta, la cuenta del anfitrión");
	assert.equal(hostBoardsPath("anfitrion-1"), "hostBoards/anfitrion-1");
	const record = update[hostBoardsPath("anfitrion-1")];
	assert.deepEqual(Object.keys(record).sort(), [
		"difficulty",
		"grid",
		"placements",
		"schema",
		"seed",
		"size",
		"updatedAt",
		"wordCount",
		"words",
	]);
	assert.equal(record.schema, "jla.live.host-board.v1");
	assert.equal(record.size, 12);
	assert.equal(record.wordCount, 10);
	assert.equal(record.grid, artifact.grid, "se guarda exactamente el tablero aprobado");
	assert.equal(record.difficulty, setup.difficulty);
	assert.deepEqual(record.placements, artifact.placements);
	assert.deepEqual(record.words.map((word) => word.text), setup.words.map((word) => word.text));
	assert.deepEqual(record.updatedAt, SERVER_TIMESTAMP, "la marca de tiempo la pone el servidor");
	assert.ok(JSON.stringify(record).length < 8_000, "el registro entero ocupa unos pocos KB");
	// Un tablero sin aprobar se rechaza antes de escribir: el lobby no es un editor de tableros.
	assert.throws(() => buildHostBoardUpdate({ uid: "anfitrion-1", setup: { ...setup, approvedVariantId: "" } }), TypeError);
	assert.throws(() => buildHostBoardUpdate({ uid: "", setup }));
	assert.throws(() => buildHostBoardUpdate({ uid: "anfitrion-1", setup: null }));
});

test("el tablero de la cuenta se elige local > guardado > palabras por defecto (S20)", async () => {
	const { chooseHostBoard } = await import("../src/live/lobby/host-board.js");
	const { buildHostBoardUpdate } = await import("../src/live/lobby/updates.js");
	const { hostBoardsPath } = await import("../src/live/lobby/paths.js");
	const { DEFAULT_LIVE_WORDS, createDefaultSetup } = await import("../src/core/sopa-live-setup.js");
	const local = approvedSetup("medio");
	const saved = approvedSetup("dificil");
	const savedRecord = buildHostBoardUpdate({ uid: "anfitrion-1", setup: saved })[hostBoardsPath("anfitrion-1")];

	const fromLocal = chooseHostBoard({ localSetup: local, saved: savedRecord });
	assert.equal(fromLocal.ok, true);
	assert.equal(fromLocal.source, "local", "el tablero aprobado en este navegador gana");
	assert.equal(fromLocal.setup.difficulty, "medio");
	assert.equal(prepareBoardArtifact(fromLocal.setup).board.grid, prepareBoardArtifact(local).board.grid);

	const fromSaved = chooseHostBoard({ localSetup: createDefaultSetup(), saved: savedRecord });
	assert.equal(fromSaved.source, "saved", "sin tablero local manda el guardado en la cuenta");
	assert.equal(fromSaved.setup.difficulty, "dificil");
	assert.equal(prepareBoardArtifact(fromSaved.setup).ok, true);
	assert.equal(prepareBoardArtifact(fromSaved.setup).board.grid, prepareBoardArtifact(saved).board.grid, "el tablero guardado se rearma sin regenerarlo");
	assert.deepEqual(fromSaved.summary.words, saved.words.map((word) => word.text), "el resumen trae las palabras guardadas");
	assert.equal(fromSaved.summary.difficultyLabel, "Difícil");

	const fromDefault = chooseHostBoard({ localSetup: null, saved: null });
	assert.equal(fromDefault.source, "default");
	assert.equal(fromDefault.setup.difficulty, "facil");
	assert.deepEqual(fromDefault.setup.words.map((word) => word.text), [...DEFAULT_LIVE_WORDS], "las diez palabras de S20 en Fácil");
	assert.equal(prepareBoardArtifact(fromDefault.setup).ok, true, "el tablero por defecto se genera y se aprueba solo");
	assert.equal(fromDefault.summary.difficultyLabel, "Fácil");

	// Un registro dañado no se usa: nunca se juega con un tablero a medio leer.
	for (const broken of [
		{ ...savedRecord, size: 20, grid: "A".repeat(400) },
		{ ...savedRecord, grid: "A".repeat(143) },
		{ ...savedRecord, difficulty: "imposible" },
		{ ...savedRecord, placements: {} },
		{ ...savedRecord, words: {} },
		"solo-un-texto",
		null,
	]) {
		assert.equal(chooseHostBoard({ localSetup: null, saved: broken }).source, "default", `registro dañado: ${JSON.stringify(broken).slice(0, 40)}`);
	}
	// Un tablero local sin aprobar tampoco gana al guardado.
	assert.equal(chooseHostBoard({ localSetup: createDefaultSetup(), saved: savedRecord }).source, "saved");
	// Sin ninguna fuente tampoco se inventa un tablero: se informa y se abre el configurador.
	const failed = chooseHostBoard({ localSetup: null, saved: null, generate: () => ({ ok: false, error: "No se pudo generar." }) });
	assert.equal(failed.ok, false);
	assert.equal(failed.source, "default");
	assert.match(failed.error, /No se pudo generar\./u);
});

test("el acumulado incluye el puntaje acreditado de la ronda viva (L26)", async () => {
	const { buildCumulativeRanking, mergeLiveRound, ownReceiptEntry, receiptsByUid } = await import("../src/live/lobby/ranking.js");
	// La ronda viva de 30 s: Ana responde a los 1,233 s y el servidor acredita 100 + round(900 × 28,767/30) = 963.
	const round = { target: "GRACIA", openedAt: 100_000, durationMs: 30_000 };
	const archives = { 0: { openedAt: 10_000, durationMs: 30_000, receipts: { ana: 10_000 } } };
	const roster = [
		{ uid: "ana", alias: "Ana" },
		{ uid: "beto", alias: "Beto" },
	];
	const own = ownReceiptEntry({ uid: "ana", receipt: { receivedAt: 101_233 } });
	assert.deepEqual(own, { ana: 101_233 }, "el jugador sólo aporta su propio comprobante");

	const merged = mergeLiveRound({ archives, round, receipts: own });
	const ranking = buildCumulativeRanking({ archives: merged, roster });
	assert.deepEqual(
		ranking.map((row) => [row.position, row.alias, row.score, row.rounds]),
		[
			[1, "Ana", 1_963, 2],
			[2, "Beto", 0, 0],
		],
		"el acumulado suma la ronda viva: 1000 archivados + 963 en curso",
	);
	// Sin la ronda viva el acumulado sigue siendo el de las rondas archivadas (el defecto L26).
	const withoutLive = buildCumulativeRanking({ archives, roster });
	assert.equal(withoutLive[0].score, 1_000);
	assert.deepEqual(mergeLiveRound({ archives, round: null, receipts: own }), archives, "sin ronda viva no se agrega nada al archivo");
	assert.deepEqual(mergeLiveRound({ archives: null, round: null }), {}, "sin archivo ni ronda queda un archivo vacío");
	assert.deepEqual(mergeLiveRound({ archives: null, round }), { live: { target: "GRACIA", openedAt: 100_000, durationMs: 30_000, receipts: {} } });

	// El anfitrión suma todos los comprobantes que puede leer; la pantalla pública no ve ninguno.
	assert.deepEqual(
		receiptsByUid({ ana: { receivedAt: 100_000 }, beto: { receivedAt: 115_000 } }),
		{ ana: 100_000, beto: 115_000 },
	);
	assert.deepEqual(receiptsByUid(null), {});
	const hostView = buildCumulativeRanking({
		archives: mergeLiveRound({ archives: {}, round, receipts: receiptsByUid({ ana: { receivedAt: 100_000 }, beto: { receivedAt: 115_000 } }) }),
		roster,
	});
	assert.deepEqual(hostView.map((row) => row.score), [1_000, 550], "el anfitrión ve la ronda viva completa");
	assert.deepEqual(
		buildCumulativeRanking({ archives: mergeLiveRound({ archives: {}, round, receipts: null }), roster }).map((row) => row.score),
		[0, 0],
		"sin comprobantes legibles nadie suma",
	);
	assert.deepEqual(ownReceiptEntry({ uid: "ana", receipt: null }), {}, "sin comprobante propio no hay puntaje");
	assert.deepEqual(ownReceiptEntry({ uid: "", receipt: { receivedAt: 1 } }), {}, "sin identidad no hay puntaje");
});
