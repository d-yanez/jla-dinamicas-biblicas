// Utilidades de la suite del lobby en vivo.
//
// Todo corre contra los emuladores locales de `demo-jla-live-lobby`. Las sesiones usan el
// SDK *real* (Auth + Database), no dobles: lo que se prueba es la regla del servidor, no
// el cliente. El sembrado de la lista blanca usa el bypass del dueño del emulador, igual
// que `scripts/seed-live-lobby-emulators.mjs`.

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { createDefaultSetup, generateLivePreviews, approveLivePreview, changeLiveDifficulty } from "../../src/core/sopa-live-setup.js";
import { buildCodeAttemptUpdate, buildJoinUpdate, buildRoomCreateUpdate } from "../../src/live/lobby/updates.js";
import { ROOM_TTL_MS, SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";

const require = createRequire(new URL("../../package.json", import.meta.url));

export const PROJECT_ID = "demo-jla-live-lobby";
export const DATABASE_NAMESPACE = `${PROJECT_ID}-default-rtdb`;
export const AUTH_PORT = 9299;
export const DATABASE_PORT = 9200;
export const RULES_PATH = fileURLToPath(new URL("../../firebase/live/database.rules.json", import.meta.url));

const ROOTS = ["rooms", "roomCodes", "codeAttempts", "codeClaims", "allowlist", "hostRooms", "hostBoards"];

function fail(message) {
	throw new Error(`${message} Corré la suite con \`npm run test:live-lobby\`, que levanta los emuladores aislados.`);
}

function parseHost(raw, name) {
	const [host, portText] = String(raw ?? "").split(":");
	const port = Number(portText);
	if (!host || !Number.isInteger(port)) fail(`${name} no tiene el formato host:puerto (${JSON.stringify(raw)}).`);
	if (!["127.0.0.1", "localhost"].includes(host)) fail(`${name} no es loopback (${host}).`);
	return { host, port };
}

export function emulatorHosts(env = process.env) {
	if (!env.FIREBASE_DATABASE_EMULATOR_HOST || !env.FIREBASE_AUTH_EMULATOR_HOST) {
		fail("Faltan FIREBASE_DATABASE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST.");
	}
	// Proyecto exacto, sin prefijos ni coincidencias parciales: se valida antes del SDK.
	let projectId = "";
	if (typeof env.FIREBASE_CONFIG === "string" && env.FIREBASE_CONFIG.trim().length > 0) {
		try {
			projectId = String(JSON.parse(env.FIREBASE_CONFIG).projectId ?? "");
		} catch {
			fail("FIREBASE_CONFIG no es JSON válido.");
		}
	} else {
		projectId = String(env.GCLOUD_PROJECT ?? env.FIREBASE_PROJECT ?? "");
	}
	if (projectId !== PROJECT_ID) {
		fail(`El entorno apunta a ${JSON.stringify(projectId || "(sin proyecto)")} y esta suite sólo corre en ${PROJECT_ID}.`);
	}
	const database = parseHost(env.FIREBASE_DATABASE_EMULATOR_HOST, "FIREBASE_DATABASE_EMULATOR_HOST");
	const auth = parseHost(env.FIREBASE_AUTH_EMULATOR_HOST, "FIREBASE_AUTH_EMULATOR_HOST");
	if (database.port !== DATABASE_PORT || auth.port !== AUTH_PORT) {
		fail(`Los emuladores deben estar en 127.0.0.1:${DATABASE_PORT} (database) y 127.0.0.1:${AUTH_PORT} (auth).`);
	}
	return { database, auth };
}

/** Límites finitos: ninguna espera de la suite puede quedar colgada. */
export const CALL_TIMEOUT_MS = 8_000;
export const AWAIT_TIMEOUT_MS = 2_000;

/**
 * Ejecuta una operación con vencimiento. Al vencer, rechaza: la prueba FALLA (nunca se
 * salta ni se reintenta en silencio). El temporizador se libera siempre.
 */
export async function withDeadline(run, { timeout = CALL_TIMEOUT_MS, label = "operación del emulador" } = {}) {
	let timer;
	const timeoutPromise = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new Error(`Timeout de ${timeout} ms esperando ${label}.`)), timeout);
	});
	try {
		return await Promise.race([Promise.resolve().then(run), timeoutPromise]);
	} finally {
		clearTimeout(timer);
	}
}

const PERMISSION_ERROR_CODES = new Set(["PERMISSION_DENIED", "permission-denied", "permission_denied"]);

/**
 * Normaliza la negativa del servidor al vocabulario documentado por el SDK
 * (`code: "PERMISSION_DENIED"`). El SDK modular de Database a veces entrega sólo
 * `Error: Permission denied`; otros errores (timeout, auth, red) pasan intactos para que
 * nunca se confundan con una denegación de reglas.
 */
export function normalizeDenial(error) {
	if (!error || typeof error !== "object") return error;
	if (PERMISSION_ERROR_CODES.has(error.code)) return error;
	const message = String(error.message ?? "");
	if (!/permission[_ ]?denied/iu.test(message)) return error;
	const denied = new Error(message);
	denied.name = "PermissionDeniedError";
	denied.code = "PERMISSION_DENIED";
	denied.cause = error;
	return denied;
}

async function guarded(run, label) {
	try {
		return await withDeadline(run, { label });
	} catch (error) {
		throw normalizeDenial(error);
	}
}

/** Sesiones abiertas por este archivo de prueba: se cierran siempre al terminar. */
const openSessions = new Set();

export function pendingSessionCount() {
	return openSessions.size;
}

/** Cierra todo lo que quedó abierto y falla si algo no se pudo cerrar. */
export async function closeAllSessions() {
	const sessions = [...openSessions];
	openSessions.clear();
	const errors = [];
	for (const session of sessions) {
		try {
			await withDeadline(() => session.close(), { label: "el cierre de una sesión del SDK" });
		} catch (error) {
			errors.push(error.message);
		}
	}
	if (errors.length > 0) throw new Error(`No se pudieron cerrar ${errors.length} sesiones: ${errors.join("; ")}`);
	if (openSessions.size > 0) throw new Error(`Quedaron ${openSessions.size} sesiones abiertas.`);
	// Diagnóstico observable (no altera el veredicto): si el proceso no termina, esta
	// línea del registro dice exactamente qué recurso quedó vivo (socket, temporizador…).
	// Se ejecuta al final del archivo, después de los `t.after` de cada prueba.
	const leftover = [...new Set(process.getActiveResourcesInfo())];
	if (leftover.length > 0) {
		console.error(`# recursos activos al cerrar el archivo: ${leftover.join(", ")}`);
	}
}

/**
 * Envuelve los módulos del SDK para las pruebas: cierra la sesión efímera de Auth con la
 * API pública `signOut` **antes** de borrar la app.
 *
 * Causa medida (diagnóstico `job25`): en Node, `initializeAuth` programa el temporizador
 * `ProactiveRefresh.schedule`, que sobrevive a `deleteApp` y mantiene vivo el proceso
 * después de las aserciones (timeout a 6 s con `deleteApp` solo; salida natural en 190 ms
 * si la sesión efímera se cierra antes). Por eso cada app de prueba —y sólo esas— se
 * registra acá y se cierra en el orden `signOut` → `deleteApp`.
 *
 * No toca el producto: ni `dispose()` del cliente, ni la persistencia de Auth, ni la
 * identidad del jugador. En el navegador el ciclo de vida real necesita su propia prueba.
 */
/**
 * Medidor de descarga para la corrida de carga (`scripts/load-live-lobby.mjs`).
 *
 * Cuenta los bytes que el SDK **entrega** por cada valor observado: eventos de listener
 * (`onValue`, el nodo entero que manda Realtime Database en cada cambio) y lecturas de una
 * sola vez (`get`). Se agrupa por etiqueta de sesión (`host`, `player`, `viewer`) y por ruta.
 *
 * Es una **estimación de contenido**: mide `JSON.stringify(valor)` en UTF-8, así que no
 * incluye tramas del protocolo WebSocket, encabezados, TLS ni el apretado de JSON. La
 * corrida de carga lo informa con un factor de sobrecarga declarado aparte.
 */
export function createDownloadMeter() {
	const paths = new Map();
	let bytes = 0;
	let events = 0;
	return {
		record({ label = "sdk", kind = "listener", path = "", value = null } = {}) {
			const size = Buffer.byteLength(JSON.stringify(value ?? null), "utf8");
			bytes += size;
			events += 1;
			const key = `${label}|${kind}|${path}`;
			const entry = paths.get(key) ?? { label, kind, path, bytes: 0, events: 0 };
			entry.bytes += size;
			entry.events += 1;
			paths.set(key, entry);
		},
		/** Totales acumulados; la corrida resta dos fotos para separar fases. */
		totals() {
			return {
				bytes,
				events,
				paths: [...paths.values()].map((entry) => ({ ...entry })).sort((left, right) => right.bytes - left.bytes),
			};
		},
	};
}

export function createTestFirebaseModules(base, { meter = null, label = "sdk" } = {}) {
	const authByApp = new WeakMap();
	const appModule = {
		...base.app,
		deleteApp: async (app) => {
			const auth = authByApp.get(app);
			let authFailure;
			if (auth) {
				authByApp.delete(app);
				try {
					await withDeadline(() => base.auth.signOut(auth), {
						timeout: 3_000,
						label: "el cierre de la sesión efímera de Auth",
					});
				} catch (error) {
					authFailure = error;
				}
			}
			let result;
			try {
				result = await base.app.deleteApp(app);
			} catch (error) {
				if (authFailure) throw new AggregateError([authFailure, error], "Fallaron el cierre de Auth y el borrado de la app de prueba.");
				throw error;
			}
			if (authFailure) throw authFailure;
			return result;
		},
	};
	const authModule = {
		...base.auth,
		initializeAuth: (app, dependencies) => {
			const auth = base.auth.initializeAuth(app, dependencies);
			// Sólo apps del proyecto demo creadas por esta suite; nunca sesiones ajenas.
			if (app?.options?.projectId === PROJECT_ID) authByApp.set(app, auth);
			return auth;
		},
	};
	// Medición opcional (sólo la corrida de carga): envuelve `ref`/`onValue`/`get` sin
	// cambiar su contrato, así el cliente real que se mide es exactamente el de producción.
	let databaseModule = base.database;
	if (meter) {
		const measuredPaths = new WeakMap();
		databaseModule = {
			...base.database,
			ref: (db, path) => {
				const reference = base.database.ref(db, path);
				if (typeof path === "string" && path.length > 0) measuredPaths.set(reference, path);
				return reference;
			},
			onValue: (reference, onValue, onError) =>
				base.database.onValue(
					reference,
					(snapshot) => {
						meter.record({ label, kind: "listener", path: measuredPaths.get(reference) ?? "", value: snapshot.val() });
						onValue(snapshot);
					},
					onError,
				),
			get: (reference) =>
				base.database.get(reference).then((snapshot) => {
					meter.record({ label, kind: "get", path: measuredPaths.get(reference) ?? "", value: snapshot.val() });
					return snapshot;
				}),
		};
	}
	return { app: appModule, auth: authModule, database: databaseModule };
}

export function loadFirebase(options) {
	return createTestFirebaseModules(
		{
			app: require("firebase/app"),
			auth: require("firebase/auth"),
			database: require("firebase/database"),
		},
		options,
	);
}

let fixtureClientSequence = 0;

/** Explicit fixture instances represent separate devices; browser defaults stay stable. */
export function liveOptions(extra = {}) {
	return { mode: "emulator", hostname: "127.0.0.1", projectId: PROJECT_ID, instanceKey: `fixture-${++fixtureClientSequence}`, ...extra };
}

export function firebaseConfig() {
	return {
		apiKey: `${PROJECT_ID}-api-key`,
		authDomain: `${PROJECT_ID}.firebaseapp.com`,
		projectId: PROJECT_ID,
		databaseURL: `https://${DATABASE_NAMESPACE}.firebaseio.com`,
	};
}

/**
 * Sesión cruda con el SDK real: sirve para escribir payloads adversariales que el
 * cliente nunca generaría. Devuelve helpers que informan el veredicto del servidor.
 */
export async function openSession({ kind = "anonymous", subject = "jla-demo-host", persistence = "inMemoryPersistence" } = {}) {
	const { app: appModule, auth: authModule, database: databaseModule } = loadFirebase();
	const { database: databaseHost, auth: authHost } = emulatorHosts();
	const app = appModule.initializeApp(firebaseConfig(), `live-test-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
	const auth = authModule.initializeAuth(app, { persistence: authModule[persistence] });
	authModule.connectAuthEmulator(auth, `http://${authHost.host}:${authHost.port}`, { disableWarnings: true });
	const db = databaseModule.getDatabase(app);
	databaseModule.connectDatabaseEmulator(db, databaseHost.host, databaseHost.port);

	let uid = "";
	try {
		if (kind === "google") {
			const { buildDemoGoogleIdToken } = await import("../../src/live/lobby/client.js");
			const token = buildDemoGoogleIdToken({ subject, apiKey: `${PROJECT_ID}-api-key` });
			const result = await withDeadline(
				() => authModule.signInWithCredential(auth, authModule.GoogleAuthProvider.credential(token, "demo-access-token")),
				{ label: "el ingreso del administrador demo" },
			);
			uid = result.user.uid;
		} else {
			const result = await withDeadline(() => authModule.signInAnonymously(auth), { label: "el ingreso anónimo" });
			uid = result.user.uid;
		}
	} catch (error) {
		// Una sesión que no llegó a firmar no queda abierta: se cierra antes de propagar.
		try {
			databaseModule.goOffline(db);
		} catch {
			// Sin conexión abierta.
		}
		await appModule.deleteApp(app).catch(() => {});
		throw normalizeDenial(error);
	}

	// `ref(db, "")` construye una ruta inválida en el SDK (falla localmente, sin código de
	// permisos). La raíz real es `ref(db)`, así que la lectura de la raíz llega al servidor
	// y su negativa es la de las reglas.
	const ref = (path) => (path === undefined || path === null || path === "" ? databaseModule.ref(db) : databaseModule.ref(db, path));
	let closed = false;
	const session = {
		app,
		auth,
		db,
		uid,
		ref,
		get: (path) => guarded(async () => (await databaseModule.get(ref(path))).val(), `leer ${path || "la raíz"}`),
		watch: (path, handlers = {}) => {
			const unsubscribe = databaseModule.onValue(
				ref(path),
				(snapshot) => handlers.onValue?.(snapshot.val()),
				(error) => handlers.onError?.(normalizeDenial(error)),
			);
			return () => {
				unsubscribe();
			};
		},
		set: (path, value) => guarded(() => databaseModule.set(ref(path), value), `escribir ${path}`),
		update: (payload) => guarded(() => databaseModule.update(databaseModule.ref(db), payload), "una escritura múltiple"),
		remove: (path) => guarded(() => databaseModule.remove(ref(path)), `borrar ${path}`),
		close: async () => {
			if (closed) return;
			closed = true;
			openSessions.delete(session);
			// `deleteApp` no cierra el socket de Realtime Database: sin `goOffline` la
			// conexión mantiene vivo el proceso de pruebas después de las aserciones.
			try {
				databaseModule.goOffline(db);
			} catch {
				// La conexión ya estaba cerrada.
			}
			await appModule.deleteApp(app);
		},
	};
	openSessions.add(session);
	return session;
}

/** Host listo: sesión Google + alta en la lista blanca por bypass del dueño. */
export async function openHost({ subject = "jla-demo-host" } = {}) {
	const session = await openSession({ kind: "google", subject });
	await seedAllowlist(session.uid);
	return session;
}

export async function openPlayers(count) {
	const sessions = [];
	for (let index = 0; index < count; index += 1) sessions.push(await openSession());
	return sessions;
}

export async function closeSessions(sessions) {
	for (const session of sessions) await session.close();
}

function databaseUrl(path) {
	const { database } = emulatorHosts();
	const clean = path
		.split("/")
		.filter((segment) => segment.length > 0)
		.join("/");
	return `http://${database.host}:${database.port}/${clean}.json?ns=${DATABASE_NAMESPACE}`;
}

async function ownerFetch(path, init, label) {
	const response = await withDeadline(
		() => fetch(databaseUrl(path), { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }),
		{ label },
	);
	if (!response.ok) throw new Error(`owner ${label} ${path} falló (${response.status}): ${await response.text()}`);
	return response.json();
}

/** Lectura con bypass del dueño: sirve para comparar el estado persistido real. */
export async function ownerGet(path) {
	return ownerFetch(path, { headers: { authorization: "Bearer owner" } }, "GET");
}

/** Escritura con bypass del dueño: siembra y simula datos viejos o corruptos. */
export async function ownerSet(path, value) {
	return ownerFetch(
		path,
		{
			method: "PUT",
			headers: { "content-type": "application/json", authorization: "Bearer owner" },
			body: JSON.stringify(value ?? null),
		},
		"PUT",
	);
}

export async function seedAllowlist(uid) {
	return ownerSet(`allowlist/${uid}`, true);
}

export async function resetDatabase() {
	for (const root of ROOTS) await ownerSet(root, null);
}

/** Hash estable del estado persistido: dos snapshots con el mismo hash son iguales. */
export function snapshotHash(value) {
	const text = JSON.stringify(value ?? null);
	let hash = 2166136261;
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return `${(hash >>> 0).toString(16)}:${text.length}`;
}

/** Configuración con un tablero aprobado de verdad (12×12, diez palabras de S20). */
export function approvedSetup(difficulty = "facil") {
	const setup = changeLiveDifficulty(createDefaultSetup(), difficulty);
	const generated = generateLivePreviews(setup);
	if (!generated.ok) throw new Error(`No se pudo generar el tablero de prueba: ${generated.error}`);
	const approved = approveLivePreview(generated.state, generated.state.previews[0].id);
	if (!approved.ok) throw new Error(`No se pudo aprobar el tablero de prueba: ${approved.error}`);
	return approved.state;
}

/** Sala creada con la escritura real del cliente `createRoom` (o con el payload directo). */
export async function createRoomFor(host, { title = "Sala de prueba", setup = approvedSetup() } = {}) {
	const { prepareBoardArtifact } = await import("../../src/live/lobby/board.js");
	const prepared = prepareBoardArtifact(setup);
	if (!prepared.ok) throw new Error(prepared.error);
	const roomId = `test-room-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const code = String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
	await host.update(buildRoomCreateUpdate({ roomId, code, title, hostUid: host.uid, board: prepared.board }));
	return { roomId, code, board: prepared.board };
}

/** Intento aceptado real del jugador para un código exacto (sujeto al enfriamiento). */
export function attemptCode(session, code) {
	return session.update(buildCodeAttemptUpdate({ uid: session.uid, code }));
}

/**
 * Intento fresco ligado a la sala, sembrado por el dueño del emulador: evita el
 * enfriamiento de 2 s en fixtures que no prueban la puerta del código.
 */
export async function claimRoom(uid, roomId) {
	const code = await ownerGet(`rooms/${roomId}/meta/code`);
	if (typeof code !== "string") throw new Error(`La sala ${roomId} no tiene código.`);
	await ownerSet(`codeAttempts/${uid}`, Date.now() - 100);
	await ownerSet(`codeClaims/${uid}`, code);
	return code;
}

/** Ingreso con el intento ligado a la sala ya concedido a la sesión que escribe. */
export async function joinAs(session, payload) {
	await claimRoom(session.uid, payload.roomId);
	return session.update(joinPayload(payload));
}

/** Payload de ingreso tal cual lo arma el cliente (para variantes adversariales). */
export function joinPayload({ roomId, uid, seat, alias = "Jugador", avatar = "dove" }) {
	return buildJoinUpdate({ roomId, uid, seat, alias, avatar });
}

/**
 * Espera acotada: el total tiene vencimiento y cada intento del predicado también, así
 * una promesa del SDK que nunca resuelve no puede colgar la prueba. Al vencer, rechaza
 * (la prueba falla) e informa el último error visto.
 */
/**
 * Payload de ingreso escrito a mano, sin pasar por `buildJoinUpdate`: sirve para probar
 * que el *servidor* rechaza una butaca inexistente o fuera de rango. El constructor de
 * producción se niega a armarlo, y eso está bien: la validación previa no se relaja.
 */
export function rawJoinUpdate({ roomId, uid, seatKey, alias = "Jugador", avatar = "dove" }) {
	return {
		[`rooms/${roomId}/seats/${seatKey}/uid`]: uid,
		[`rooms/${roomId}/seats/${seatKey}/alias`]: alias,
		[`rooms/${roomId}/seats/${seatKey}/avatar`]: avatar,
		[`rooms/${roomId}/seats/${seatKey}/joinedAt`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/seats/${seatKey}/schema`]: "jla.live.seat.v1",
		[`rooms/${roomId}/members/${uid}/uid`]: uid,
		[`rooms/${roomId}/members/${uid}/alias`]: alias,
		[`rooms/${roomId}/members/${uid}/avatar`]: avatar,
		[`rooms/${roomId}/members/${uid}/seat`]: seatKey,
		[`rooms/${roomId}/members/${uid}/joinedAt`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/members/${uid}/role`]: "player",
		[`rooms/${roomId}/members/${uid}/schema`]: "jla.live.member.v1",
	};
}

/**
 * Payload de espectador escrito a mano: el registro (`viewers/<uid>`) y su cupo
 * (`viewerSlots/<slot>`) en una sola escritura, con el mismo slot en las dos mitades.
 * Ninguna mitad se acepta sola: lo decide el servidor.
 */
export function viewerPayload({ roomId, uid, slot }) {
	return {
		[`rooms/${roomId}/viewerSlots/${slot}/uid`]: uid,
		[`rooms/${roomId}/viewers/${uid}/uid`]: uid,
		[`rooms/${roomId}/viewers/${uid}/slot`]: String(slot),
		[`rooms/${roomId}/viewers/${uid}/since`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/viewers/${uid}/role`]: "viewer",
		[`rooms/${roomId}/viewers/${uid}/schema`]: "jla.live.viewer.v1",
	};
}

/** Registro de espectador con el intento de código ya concedido a esa sesión. */
export async function joinAsViewer(session, { roomId, slot }) {
	await claimRoom(session.uid, roomId);
	return session.update(viewerPayload({ roomId, uid: session.uid, slot }));
}

/** Payload de presencia escrito a mano: una conexión concreta del propio UID. */
export function presencePayload({ roomId, uid, connectionId }) {
	return {
		[`rooms/${roomId}/presence/${uid}/connections/${connectionId}/id`]: connectionId,
		[`rooms/${roomId}/presence/${uid}/connections/${connectionId}/at`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/presence/${uid}/connections/${connectionId}/schema`]: "jla.live.presence.v1",
	};
}

export function waitFor(predicate, { timeout = 10_000, interval = 50, label = "condición", awaitTimeout = AWAIT_TIMEOUT_MS } = {}) {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		let lastError;
		const timer = setTimeout(
			() => reject(new Error(`Timeout de ${timeout} ms esperando ${label}${lastError ? `: ${lastError}` : ""}.`)),
			timeout,
		);
		const finish = (fn, value) => {
			clearTimeout(timer);
			fn(value);
		};
		const tick = async () => {
			try {
				const value = await withDeadline(predicate, { timeout: awaitTimeout, label });
				if (value) return finish(resolve, value);
			} catch (error) {
				// Se reintenta: la condición puede depender de una escritura en vuelo.
				lastError = error.message;
			}
			if (Date.now() - started > timeout) {
				return finish(reject, new Error(`Timeout de ${timeout} ms esperando ${label}${lastError ? `: ${lastError}` : ""}.`));
			}
			setTimeout(tick, interval);
		};
		tick();
	});
}

export { ROOM_TTL_MS, SERVER_TIMESTAMP };
