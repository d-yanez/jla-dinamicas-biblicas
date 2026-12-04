// Cliente del lobby en vivo: adaptador fino sobre el SDK real de Firebase.
//
// El UID siempre sale de la sesión real del SDK (`auth.currentUser.uid`); ningún método
// acepta un UID como argumento. El servidor vuelve a comprobarlo todo: las reglas de
// `firebase/live/database.rules.json` son la autoridad y este cliente no las reemplaza.
//
// Dos modos, decididos por `resolveLiveMode` y verificados por `assertLiveConfig`:
// - `emulator`: emuladores locales y credencial Google *falsa* sólo para el emulador.
// - `publico`: la base real, sin ninguna llamada a emuladores, con Google real
//   (`signInWithPopup`, o `signInWithRedirect` si el popup está bloqueado). Ese modo sólo
//   existe cuando el sitio publicado está en el origen exacto y el interruptor de
//   compilación está encendido; hoy falla cerrado.

import { createId } from "../../core/ids.js";
import { validateAvatar, validateCode, validateJoinInput, validateTitle } from "./alias.js";
import { prepareBoardArtifact } from "./board.js";
import { prepareRound, scoreReceipt, selectionKey, nextRoundIndex, hintCells, answerCells } from "../round/model.js";
import { createCodeCandidates } from "./codes.js";
import { assertLiveConfig, resolveLiveMode } from "./config.js";
import { LIVE_ERROR, LiveError, isPermissionDenied, toLiveError } from "./errors.js";
import { loadLiveFirebase } from "./firebase.js";
import {
	CODE_COLLISION_RETRIES,
	CODE_ATTEMPT_VALID_MS,
	HOST_ROOM_SWEEP_LIMIT,
	MAX_ROUNDS_PER_ROOM,
	PRESENCE_CONNECTION_IDS,
	ROOM_STATUS,
	SEAT_CAPACITY,
	VIEWER_SLOTS,
	VIEWER_SLOT_IDS,
	banPath,
	codeAttemptPath,
	connectionPath,
	hostRoomPath,
	hostRoomsPath,
	hostBoardsPath,
	isCode,
	isRoomId,
	memberPath,
	presenceConnectionsPath,
	roomCodePath,
	roomMetaPath,
	roomPath,
	boardPath,
	roundPublicPath,
	roundReceiptsPath,
	roundRevealPath,
	roundHintPath,
	roundPrivatePath,
	roundsPath,
	usedWordsPath,
	SERVER_TIMESTAMP,
	seatsPath,
	viewerPath,
	viewerSlotPath,
	viewerSlotsPath,
	viewersPath,
} from "./paths.js";
import {
	countConnectedPlayers,
	deriveRoster,
	joinBlockReason,
	reconnectBlockReason,
	roomExpiresAt,
	seatCandidates,
	summarizeLobby,
} from "./room-state.js";
import {
	buildCloseUpdate,
	buildCodeAttemptUpdate,
	buildFinishUpdate,
	buildFoundUpdate,
	buildHintUpdate,
	buildHostBoardUpdate,
	buildJoinUpdate,
	buildKickUpdate,
	buildLockUpdate,
	buildPresenceUpdate,
	buildReleaseViewerUpdate,
	buildRoomCreateUpdate,
	buildRoomDeleteUpdate,
	buildRoundArchiveUpdate,
	buildRoundCloseUpdate,
	buildRoundOpenUpdate,
	buildRevealUpdate,
	buildStaleCodeAttemptDeleteUpdate,
	buildViewerUpdate,
} from "./updates.js";

const ROLE_PERSISTENCE = Object.freeze({
	admin: "browserSessionPersistence",
	player: "browserLocalPersistence",
	viewer: "inMemoryPersistence",
});

/**
 * Errores de Auth de Google en los que el popup no está disponible (móvil, bloqueo del
 * navegador): se reintenta con redireccionamiento. Cualquier otro error no redirige.
 */
const POPUP_REDIRECT_FALLBACK_CODES = Object.freeze([
	"auth/popup-blocked",
	"auth/operation-not-supported-in-this-environment",
]);

/**
 * Mensaje para el anfitrión cuya cuenta no está en `allowlist/<uid>`. El cliente **nunca**
 * escribe esa lista: la habilita la persona dueña del proyecto desde la consola.
 */
export function hostAllowlistMessage({ mode, uid } = {}) {
	const shown = typeof uid === "string" && uid.length > 0 ? uid : "(sin sesión)";
	if (mode === "publico") {
		return `Tu cuenta de Google no está en la lista de anfitriones autorizados. Tu UID es ${shown}. Para habilitarla, la persona dueña del proyecto entra a la consola de Firebase (Realtime Database → Datos), crea allowlist/${shown} con el valor true y volvés a intentar. La aplicación no escribe esta lista: el permiso lo da sólo el servidor.`;
	}
	return "La cuenta demo no está habilitada. Ejecutá node scripts/seed-live-lobby-emulators.mjs en tu entorno local y volvé a intentar.";
}

function base64UrlEncode(text) {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return globalThis.btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

/**
 * Credencial Google *falsa* para el emulador de Auth: un JWT sin firma que el emulador
 * acepta y traduce a `sign_in_provider: "google.com"`. No sirve contra Firebase real y no
 * se usa fuera de loopback.
 */
export function buildDemoGoogleIdToken({ subject, apiKey }) {
	const nowSeconds = Math.floor(Date.now() / 1000);
	const payload = {
		iss: "https://accounts.google.com",
		aud: apiKey,
		sub: subject,
		email: `${subject}@example.com`,
		email_verified: true,
		iat: nowSeconds,
		exp: nowSeconds + 3600,
	};
	return `${base64UrlEncode(JSON.stringify({ alg: "none", typ: "JWT" }))}.${base64UrlEncode(JSON.stringify(payload))}.`;
}

function blockError(reason) {
	if (reason === "locked") return new LiveError(LIVE_ERROR.roomLocked, "La sala está bloqueada: el administrador no acepta jugadores nuevos.");
	if (reason === "finished") return new LiveError(LIVE_ERROR.roomClosed, "El juego terminó. Gracias por participar.");
	if (reason === "cancelled") return new LiveError(LIVE_ERROR.roomClosed, "La sala está cerrada.");
	if (reason === "expired") return new LiveError(LIVE_ERROR.roomExpired, "La sala venció (dura 24 horas).");
	return new LiveError(LIVE_ERROR.codeNotFound, "No encontramos esa sala.");
}

// SDK namespaces stay isolated in tests; browser clients share a role-specific lease.
const contextsBySdk = new WeakMap();

/**
 * Crea el cliente del lobby.
 *
 * `options`: `{ mode, hostname, origin, basePath, projectId, role, instanceKey, firebase, randomUint32, config }`.
 * - `mode`/`hostname`/`origin`/`basePath`: se resuelven con `resolveLiveMode`. En el navegador
 *   `origin`/`basePath` salen de `location`; el emulador sólo mira `hostname` y `projectId`.
 * - `config`: configuración ya resuelta (pruebas del SDK y del emulador); igual se verifica.
 * - `instanceKey`: optional explicit device/context key; default is stable per project/role.
 * - `role`: `admin` (persistencia de sesión del navegador), `player` (persistencia local)
 *   o `viewer` (sólo memoria).
 * - `firebase`: módulos `{ app, auth, database }`. En el navegador se omite y se carga el
 *   bundle local; en las pruebas se inyecta el SDK real.
 */
export async function createLiveClient(options = {}) {
	const config = assertLiveConfig(options.config ?? resolveLiveMode(options));
	const publicMode = config.mode === "publico";
	const firebase = options.firebase ?? (await loadLiveFirebase());
	const role = options.role ?? "player";
	const persistenceName = ROLE_PERSISTENCE[role];
	if (!persistenceName) throw new LiveError(LIVE_ERROR.emulatorOnly, "Rol de lobby desconocido.");
	if (!firebase?.app || !firebase?.auth || !firebase?.database) {
		throw new LiveError(LIVE_ERROR.unavailable, "Faltan los módulos del SDK de Firebase.");
	}

	const instanceKey = options.instanceKey ?? "default";
	if (typeof instanceKey !== "string" || !/^[A-Za-z0-9_-]{1,80}$/u.test(instanceKey)) {
		throw new LiveError(LIVE_ERROR.emulatorOnly, "Identificador de instancia del lobby inválido.");
	}
	const appName = `jla-live-${config.projectId}-${role}-${instanceKey}`;
	let contexts = contextsBySdk.get(firebase.app);
	if (!contexts) {
		contexts = new Map();
		contextsBySdk.set(firebase.app, contexts);
	}
	let context = contexts.get(appName);
	if (context?.closing) {
		const closingContext = context;
		await closingContext.closing;
		context = contexts.get(appName);
		if (context === closingContext) context = undefined;
	}
	if (!context) {
		const app = firebase.app.initializeApp(
			{
				apiKey: config.apiKey,
				authDomain: config.authDomain,
				projectId: config.projectId,
				databaseURL: config.databaseURL,
				...(config.appId ? { appId: config.appId } : {}),
			},
			appName,
		);
		try {
			// `initializeAuth`, a diferencia de `getAuth`, no agrega el resolvedor de popup y
			// redireccionamiento: sin él, el ingreso con Google falla siempre (`auth/argument-error`).
			const auth = firebase.auth.initializeAuth(app, {
				persistence: firebase.auth[persistenceName],
				...(publicMode ? { popupRedirectResolver: firebase.auth.browserPopupRedirectResolver } : {}),
			});
			// Los emuladores se conectan sólo en modo emulador: en modo público no hay ninguna
			// llamada a `connectAuthEmulator`/`connectDatabaseEmulator`.
			if (!publicMode) firebase.auth.connectAuthEmulator(auth, config.authEmulatorUrl, { disableWarnings: true });
			const database = firebase.database.getDatabase(app);
			if (!publicMode) firebase.database.connectDatabaseEmulator(database, config.databaseEmulator.host, config.databaseEmulator.port);
			context = { app, auth, database, references: 0, closing: null };
			contexts.set(appName, context);
		} catch (error) {
			try { await firebase.app.deleteApp(app); } catch (cleanupError) {
				throw new AggregateError([error, cleanupError], "No se pudo iniciar ni liberar la instancia del lobby.");
			}
			throw error;
		}
	}
	context.references += 1;
	const { app, auth, database } = context;

	const listeners = new Set();
	const randomUint32 = options.randomUint32;
	let disposed = false;

	const requireSession = () => {
		if (disposed) throw new LiveError(LIVE_ERROR.notSignedIn, "Este cliente del lobby ya está cerrado.");
		const uid = auth.currentUser?.uid;
		if (typeof uid !== "string" || uid.length === 0) {
			throw new LiveError(LIVE_ERROR.notSignedIn, "Primero hay que iniciar la sesión del lobby.");
		}
		return uid;
	};

	const readPath = async (path) => {
		const snapshot = await firebase.database.get(firebase.database.ref(database, path));
		return snapshot.val();
	};

	const writeUpdate = async (payload) => {
		await firebase.database.update(firebase.database.ref(database), payload);
	};

	/** Errores del adaptador con códigos estables del contrato (`LIVE_*`). */
	const guarded = (run, fallbackCode, message) =>
		Promise.resolve()
			.then(run)
			.catch((error) => {
				throw toLiveError(error, fallbackCode, message);
			});

	const subscribePath = (path, onValue, onError) => {
		const reference = firebase.database.ref(database, path);
		const unsubscribe = firebase.database.onValue(
			reference,
			(snapshot) => {
				if (!disposed) onValue(snapshot.val());
			},
			(error) => {
				if (!disposed && onError) onError(toLiveError(error));
			},
		);
		listeners.add(unsubscribe);
		return () => {
			listeners.delete(unsubscribe);
			unsubscribe();
		};
	};

	async function signInHost({ subject = "jla-demo-host" } = {}) {
		if (publicMode) {
			// Google real: popup y, si el navegador lo bloquea (móvil), redireccionamiento.
			const provider = new firebase.auth.GoogleAuthProvider();
			try {
				const result = await firebase.auth.signInWithPopup(auth, provider);
				return { uid: result.user.uid, provider: "google.com", redirected: false };
			} catch (error) {
				if (!POPUP_REDIRECT_FALLBACK_CODES.includes(error?.code)) {
					const reason = typeof error?.code === "string" ? ` (${error.code})` : "";
					throw toLiveError(error, LIVE_ERROR.unavailable, `No se pudo iniciar sesión con Google${reason}. Probá de nuevo o abrí la página en otro navegador.`);
				}
			}
			await firebase.auth.signInWithRedirect(auth, provider);
			// Después del redireccionamiento la sesión se completa al volver: el UID puede
			// llegar vacío y se lee de `auth.currentUser` cuando la página se recarga.
			return { uid: auth.currentUser?.uid ?? "", provider: "google.com", redirected: true };
		}
		const token = buildDemoGoogleIdToken({ subject, apiKey: config.apiKey });
		const credential = firebase.auth.GoogleAuthProvider.credential(token, "demo-access-token");
		const result = await firebase.auth.signInWithCredential(auth, credential);
		return { uid: result.user.uid, provider: "google.com" };
	}

	async function signInPlayer() {
		const result = await firebase.auth.signInAnonymously(auth);
		return { uid: result.user.uid, provider: "anonymous" };
	}

	/** Espectador: identidad anónima aparte, sólo en memoria, sin sesión de administrador. */
	async function signInViewer() {
		const result = await firebase.auth.signInAnonymously(auth);
		return { uid: result.user.uid, provider: "anonymous" };
	}

	async function isAllowlisted() {
		const uid = requireSession();
		try {
			return (await readPath(`allowlist/${uid}`)) === true;
		} catch {
			return false;
		}
	}

	async function recordCodeAttempt(code) {
		const uid = requireSession();
		try {
			await writeUpdate(buildCodeAttemptUpdate({ uid, code }));
		} catch (error) {
			if (isPermissionDenied(error)) {
				throw new LiveError(LIVE_ERROR.codeCooldown, "Esperá un momento antes de probar otro código.", { cause: error });
			}
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo registrar el intento de código.");
		}
		return true;
	}

	/**
	 * Busca un código exacto. Registra (por defecto) el intento aceptado que la regla del
	 * servidor exige y aplica el enfriamiento de 2 segundos por UID. No enumera códigos:
	 * sólo se lee el nodo del código exacto.
	 */
	async function lookupCode(code, { recordAttempt = true } = {}) {
		const valid = validateCode(code);
		if (!valid.ok) throw new LiveError(LIVE_ERROR.invalidCode, valid.error);
		requireSession();
		if (recordAttempt) await recordCodeAttempt(code);
		let record;
		try {
			record = await readPath(roomCodePath(code));
		} catch (error) {
			if (isPermissionDenied(error)) {
				throw new LiveError(LIVE_ERROR.codeNotFound, "Código incorrecto, vencido o sala cerrada.", { cause: error });
			}
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo leer el código.");
		}
		if (!record || typeof record.roomId !== "string") {
			throw new LiveError(LIVE_ERROR.codeNotFound, "Código incorrecto, vencido o sala cerrada.");
		}
		const meta = await readPath(roomMetaPath(record.roomId));
		const now = Date.now();
		return {
			code,
			roomId: record.roomId,
			meta,
			status: meta?.status,
			locked: meta?.locked === true,
			expiresAt: roomExpiresAt(meta) ?? null,
			expired: joinBlockReason(meta, now) === "expired",
			blockedReason: joinBlockReason(meta, now),
		};
	}

	/**
	 * Barrido propio antes de crear una sala: Spark no tiene limpieza programada del servidor
	 * (Cloud Functions exige Blaze), así que el anfitrión borra sus salas vencidas —sala, código
	 * e índice— y poda entradas de índice sin sala. Acotado y de mejor esfuerzo: nunca impide
	 * crear la sala ni toca salas de otro anfitrión.
	 */
	async function sweepHostRooms(uid) {
		let index;
		try {
			index = await readPath(hostRoomsPath(uid));
		} catch {
			return { swept: 0, pruned: 0 };
		}
		const roomIds = Object.keys(index ?? {}).filter(isRoomId).slice(0, HOST_ROOM_SWEEP_LIMIT);
		if (roomIds.length === 0) return { swept: 0, pruned: 0 };
		const payload = {};
		let swept = 0;
		let pruned = 0;
		for (const roomId of roomIds) {
			let meta;
			try {
				meta = await readPath(roomMetaPath(roomId));
			} catch {
				// Sin lectura de metadatos la sala no existe (o no es de esta sesión): sólo se poda
				// la entrada de índice propia, que su anfitrión sí puede borrar.
				payload[hostRoomPath(uid, roomId)] = null;
				pruned += 1;
				continue;
			}
			if (meta?.hostUid !== uid) {
				payload[hostRoomPath(uid, roomId)] = null;
				pruned += 1;
				continue;
			}
			const expiresAt = roomExpiresAt(meta);
			if (typeof expiresAt !== "number" || Date.now() < expiresAt) continue;
			Object.assign(payload, buildRoomDeleteUpdate({
				hostUid: uid,
				roomId,
				code: isCode(meta.code) ? meta.code : undefined,
			}));
			swept += 1;
		}
		if (Object.keys(payload).length === 0) return { swept: 0, pruned: 0 };
		try {
			await writeUpdate(payload);
		} catch {
			// El barrido es una red de seguridad: si el servidor lo rechaza, la sala se crea igual.
			return { swept: 0, pruned: 0 };
		}
		return { swept, pruned };
	}

	/**
	 * Sala activa de este anfitrión (S24): al entrar se reutiliza la que ya existe en vez de
	 * crear una segunda. Sólo mira su propio índice y metadatos que ya puede leer; nunca datos
	 * de otro anfitrión ni de una sala vencida.
	 */
	async function findActiveHostRoom() {
		const uid = requireSession();
		let index;
		try {
			index = await readPath(hostRoomsPath(uid));
		} catch {
			return null;
		}
		const roomIds = Object.keys(index ?? {}).filter(isRoomId).slice(0, HOST_ROOM_SWEEP_LIMIT);
		let found = null;
		for (const roomId of roomIds) {
			let meta;
			try {
				meta = await readPath(roomMetaPath(roomId));
			} catch {
				continue;
			}
			if (meta?.hostUid !== uid || !isCode(meta.code) || meta.status !== ROOM_STATUS.lobby) continue;
			const expiresAt = roomExpiresAt(meta);
			if (typeof expiresAt !== "number" || Date.now() >= expiresAt) continue;
			const createdAt = Number(meta.createdAt);
			const stamp = Number.isFinite(createdAt) ? createdAt : 0;
			if (!found || stamp > found.stamp) found = { roomId, code: meta.code, stamp };
		}
		return found ? { roomId: found.roomId, code: found.code } : null;
	}

	/**
	 * Crea la sala con el tablero aprobado: sala, tablero, código e índice del anfitrión en una
	 * sola escritura. Antes barre sus propias salas vencidas. Si el código ya está tomado, el
	 * servidor rechaza todo y se reintenta con otro código (acotado).
	 */
	async function createRoom({ setup, title } = {}) {
		const uid = requireSession();
		const prepared = prepareBoardArtifact(setup);
		if (!prepared.ok) throw new LiveError(LIVE_ERROR.noApprovedBoard, prepared.error);
		const validTitle = validateTitle(title);
		if (!validTitle.ok) throw new LiveError(LIVE_ERROR.invalidTitle, validTitle.error);
		if (!(await isAllowlisted())) {
			// Nunca se auto-habilita: el mensaje trae el UID y la ruta que habilita el dueño.
			throw new LiveError(LIVE_ERROR.notHost, hostAllowlistMessage({ mode: config.mode, uid }));
		}
		await sweepHostRooms(uid);
		const codes = createCodeCandidates(CODE_COLLISION_RETRIES, randomUint32);
		let lastError;
		for (const code of codes) {
			const roomId = createId();
			try {
				await writeUpdate(
					buildRoomCreateUpdate({ roomId, code, title: validTitle.title, hostUid: uid, board: prepared.board }),
				);
			} catch (error) {
				lastError = error;
				if (!isPermissionDenied(error)) {
					throw toLiveError(error, LIVE_ERROR.createFailed, "No se pudo crear la sala.");
				}
				continue;
			}
			// Verificación posterior: sólo hojas que el anfitrión puede leer. El código
			// no se relee porque su lectura está detrás de la puerta del intento; la
			// reciprocidad sala↔código la garantiza el servidor en la misma escritura.
			const meta = await readPath(roomMetaPath(roomId));
			if (meta?.code !== code || meta?.roomId !== roomId) {
				throw new LiveError(LIVE_ERROR.createFailed, "La sala se creó sin un código válido.");
			}
			return { roomId, code, meta };
		}
		throw new LiveError(LIVE_ERROR.createFailed, "No se pudo reservar un código libre. Probá de nuevo.", { cause: lastError });
	}

	/**
	 * Último tablero aprobado en la cuenta (S23): se escribe entero en `hostBoards/<uid>`, así
	 * cada aprobación reemplaza el anterior y nunca queda un tablero a medio guardar. El
	 * servidor exige la cuenta Google de la lista blanca dueña de ese UID.
	 */
	async function saveHostBoard({ setup } = {}) {
		const uid = requireSession();
		let payload;
		try {
			payload = buildHostBoardUpdate({ uid, setup });
		} catch (error) {
			throw new LiveError(LIVE_ERROR.noApprovedBoard, error.message);
		}
		try {
			await writeUpdate(payload);
		} catch (error) {
			if (isPermissionDenied(error)) {
				throw new LiveError(LIVE_ERROR.permissionDenied, "El servidor no guardó el tablero en tu cuenta.", { cause: error });
			}
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo guardar el tablero en tu cuenta.");
		}
		return { saved: true };
	}

	/**
	 * Registro crudo del tablero guardado en la cuenta (o `null`): la verificación de forma la
	 * hace `chooseHostBoard` con el mismo artefacto de la sala, en un solo camino.
	 */
	async function readHostBoard() {
		const uid = requireSession();
		try {
			return (await readPath(hostBoardsPath(uid))) ?? null;
		} catch (error) {
			if (isPermissionDenied(error)) return null;
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo leer el tablero guardado en tu cuenta.");
		}
	}

	async function readOwnMember(roomId) {
		const uid = requireSession();
		try {
			return await readPath(memberPath(roomId, uid));
		} catch {
			return null;
		}
	}

	/**
	 * Ingreso como jugador. Valida alias/avatar antes de escribir, busca el código (con su
	 * intento aceptado), y reclama butaca + membresía en una escritura atómica. Si otra
	 * persona tomó la butaca, reintenta con la siguiente (acotado) y, al final, relee su
	 * propia membresía para no duplicar un ingreso que sí ocurrió.
	 */
	async function joinRoom({ code, alias, avatar } = {}) {
		const uid = requireSession();
		const input = validateJoinInput({ alias, avatar });
		if (!input.ok) {
			const isAvatar = validateAvatar(avatar).ok === false;
			throw new LiveError(isAvatar ? LIVE_ERROR.invalidAvatar : LIVE_ERROR.invalidAlias, input.error);
		}
		const found = await lookupCode(code);
		const existing = await readOwnMember(found.roomId);
		if (await readOwnBan(found.roomId)) throw new LiveError(LIVE_ERROR.banned, "El administrador te sacó de esta sala.");
		if (existing) {
			const reason = reconnectBlockReason(found.meta, Date.now());
			if (reason) throw blockError(reason);
			return { roomId: found.roomId, uid, seat: Number(existing.seat), member: existing, reconciled: true };
		}
		if (found.blockedReason) throw blockError(found.blockedReason);

		// Se recorren las 30 butacas (en orden circular desde una al azar): con una sola
		// butaca libre, un intento acotado a menos butacas podría declarar "sala llena" sin
		// serlo. El servidor sigue decidiendo cada intento.
		const candidateSeats = seatCandidates(undefined, SEAT_CAPACITY);
		for (const seat of candidateSeats) {
			try {
				await writeUpdate(buildJoinUpdate({ roomId: found.roomId, uid, seat, alias: input.alias, avatar: input.avatar }));
			} catch (error) {
				if (isPermissionDenied(error)) continue;
				throw toLiveError(error, LIVE_ERROR.joinFailed, "No se pudo entrar a la sala.");
			}
			const member = await readOwnMember(found.roomId);
			return { roomId: found.roomId, uid, seat: Number(member?.seat ?? seat), member };
		}

		// Ninguna butaca: puede ser sala llena, bloqueada, expulsión o un ingreso que ya
		// ocurrió. La relectura de la membresía propia evita duplicar un ingreso exitoso.
		const member = await readOwnMember(found.roomId);
		const ban = await readOwnBan(found.roomId);
		if (ban) throw new LiveError(LIVE_ERROR.banned, "El administrador te sacó de esta sala.");
		const meta = await readPath(roomMetaPath(found.roomId)).catch(() => null);
		const reason = member ? reconnectBlockReason(meta, Date.now()) : joinBlockReason(meta, Date.now());
		if (reason) throw blockError(reason);
		if (member) return { roomId: found.roomId, uid, seat: Number(member.seat), member, reconciled: true };
		throw new LiveError(LIVE_ERROR.roomFull, `La sala está completa (${SEAT_CAPACITY} jugadores).`);
	}

	async function joinViewer({ code } = {}) {
		const uid = requireSession();
		const found = await lookupCode(code);
		const now = Date.now();
		if (found.meta?.status === ROOM_STATUS.finished) throw blockError("finished");
		if (found.meta?.status !== ROOM_STATUS.lobby) throw blockError("cancelled");
		if (joinBlockReason(found.meta, now) === "expired") throw blockError("expired");
		// Reingreso de la misma pantalla: no vuelve a reservar cupo.
		const existing = await readOwnViewer(found.roomId);
		if (existing) return { roomId: found.roomId, uid, role: "viewer", slot: String(existing.slot ?? ""), reconciled: true };
		// Cupos fijos (0..2): el servidor decide cada intento y rechaza el registro sin cupo.
		for (const slot of VIEWER_SLOT_IDS) {
			try {
				await writeUpdate(buildViewerUpdate({ roomId: found.roomId, uid, slot }));
			} catch (error) {
				if (isPermissionDenied(error)) continue;
				throw toLiveError(error, LIVE_ERROR.permissionDenied, "No se pudo registrar al espectador en la sala.");
			}
			return { roomId: found.roomId, uid, role: "viewer", slot: String(slot) };
		}
		const reconciled = await readOwnViewer(found.roomId);
		if (reconciled) return { roomId: found.roomId, uid, role: "viewer", slot: String(reconciled.slot ?? ""), reconciled: true };
		throw new LiveError(LIVE_ERROR.viewerFull, `La sala ya tiene sus ${VIEWER_SLOTS} pantallas públicas ocupadas.`);
	}

	async function readOwnViewer(roomId) {
		const uid = requireSession();
		try {
			return await readPath(viewerPath(roomId, uid));
		} catch {
			return null;
		}
	}

	/**
	 * Cupo de conexión propio: el primero libre de la tabla fija o, si están los cuatro
	 * ocupados, el más viejo (la escritura propia se permite). Así la presencia de un
	 * participante nunca crece más allá de cuatro nodos.
	 */
	async function chooseConnectionId(roomId, uid) {
		const connections =
			(await guarded(
				() => readPath(presenceConnectionsPath(roomId, uid)),
				LIVE_ERROR.permissionDenied,
				"No se pudo leer tu presencia en la sala.",
			)) ?? {};
		let oldest;
		for (const [index, connectionId] of PRESENCE_CONNECTION_IDS.entries()) {
			if (!(connectionId in connections)) return connectionId;
			const at = Number(connections[connectionId]?.at);
			const candidate = { connectionId, at: Number.isFinite(at) ? at : 0, index };
			if (!oldest || candidate.at < oldest.at || (candidate.at === oldest.at && candidate.index < oldest.index)) oldest = candidate;
		}
		return oldest.connectionId;
	}

	/**
	 * Presencia: elige un cupo propio, registra el `onDisconnect` de esa conexión y recién
	 * después la marca online. Sólo se escribe la conexión propia.
	 */
	async function registerPresence(roomId, { connectionId } = {}) {
		const uid = requireSession();
		const connId = connectionId ?? (await chooseConnectionId(roomId, uid));
		const reference = firebase.database.ref(database, connectionPath(roomId, uid, connId));
		const onDisconnect = firebase.database.onDisconnect(reference);
		await guarded(() => onDisconnect.remove(), LIVE_ERROR.permissionDenied, "No se pudo preparar la desconexión.");
		await guarded(
			() => writeUpdate(buildPresenceUpdate({ roomId, uid, connectionId: connId })),
			LIVE_ERROR.permissionDenied,
			"No se pudo marcar la presencia en la sala.",
		);
		return {
			connectionId: connId,
			async clear() {
				try {
					await onDisconnect.cancel();
				} catch {
					// El `onDisconnect` ya no existe: no hay nada que cancelar.
				}
				await firebase.database.remove(reference);
			},
		};
	}

	/**
	 * Rondas seguidas (S13): una palabra del tablero aprobado por ronda, hasta
	 * `MAX_ROUNDS_PER_ROOM`, sin repetir palabra, y siempre después de cerrar la anterior.
	 * El servidor repite el tope, la palabra única y el cierre en sus reglas.
	 */
	async function startRound(roomId, { wordId, durationMs } = {}) {
		const uid = requireSession();
		if (role !== "admin" || !(await isAllowlisted())) {
			throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador autorizado puede iniciar la ronda.");
		}
		const meta = await guarded(() => readPath(roomMetaPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo comprobar la sala.");
		if (meta?.hostUid !== uid || meta.status !== ROOM_STATUS.lobby) {
			throw new LiveError(LIVE_ERROR.notHost, "Esta sala no pertenece a esta sesión administrativa.");
		}
		const board = await guarded(() => readPath(boardPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer el tablero privado.");
		const prepared = prepareRound({ board, wordId, durationMs });
		if (!prepared.ok) throw new LiveError(LIVE_ERROR.noApprovedBoard, prepared.error);
		const [current, archives, usedWords] = await Promise.all([
			readPath(roundPublicPath(roomId)).catch(() => null),
			readPath(roundsPath(roomId)).catch(() => null),
			readPath(usedWordsPath(roomId)).catch(() => null),
		]);
		if (current) {
			throw new LiveError(LIVE_ERROR.roundStillOpen, "La ronda anterior sigue abierta: esperá a que termine o usá «Terminar la ronda ahora» antes de anunciar otra palabra.");
		}
		if (nextRoundIndex(archives) === null) {
			throw new LiveError(LIVE_ERROR.roundsExhausted, `Esta sala ya jugó sus ${MAX_ROUNDS_PER_ROOM} palabras. Terminá la partida y descargá el ranking.`);
		}
		if (usedWords?.[prepared.public.target] === true) {
			throw new LiveError(LIVE_ERROR.wordAlreadyUsed, `La palabra ${prepared.public.target} ya se anunció en esta sala. Elegí otra del tablero aprobado.`);
		}
		if (!meta.locked) await setLocked(roomId, true);
		await guarded(() => writeUpdate(buildRoundOpenUpdate({ roomId, round: prepared })), LIVE_ERROR.permissionDenied, "No se pudo iniciar la ronda. La sala permanece bloqueada; comprobá su estado antes de intentar otra vez.");
		return readPath(roundPublicPath(roomId));
	}

	async function listRoundWords(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede elegir la palabra.");
		const [board, usedWords] = await Promise.all([
			guarded(() => readPath(boardPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer el tablero."),
			readPath(usedWordsPath(roomId)).catch(() => null),
		]);
		return Object.values(board?.placements ?? {}).map(({ wordId, normalized }) => ({
			wordId,
			text: normalized,
			used: usedWords?.[normalized] === true,
		}));
	}

	/** Cierre adelantado del anfitrión: la ronda termina ya y no admite más comprobantes. */
	async function closeRound(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede cerrar la ronda.");
		const round = await guarded(() => readPath(roundPublicPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer la ronda.");
		if (!round || typeof round.openedAt !== "number") throw new LiveError(LIVE_ERROR.noRound, "No hay una ronda abierta para cerrar.");
		if (typeof round.closedAt === "number") return { roomId, closedAt: round.closedAt };
		await guarded(() => writeUpdate(buildRoundCloseUpdate({ roomId })), LIVE_ERROR.permissionDenied, "No se pudo cerrar la ronda.");
		const closed = await readPath(roundPublicPath(roomId));
		return { roomId, closedAt: closed?.closedAt ?? Date.now() };
	}

	/**
	 * Solución revelada (S15): el anfitrión publica la ubicación de la palabra que ya
	 * terminó. El servidor exige que la ronda haya terminado y que el valor sea exactamente
	 * la solución privada de esa ronda; este método sólo la lee para enviarla.
	 */
	async function revealSolution(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede mostrar la solución.");
		const [round, answer0] = await Promise.all([
			guarded(() => readPath(roundPublicPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer la ronda."),
			guarded(() => readPath(roundPrivatePath(roomId, "answer0")), LIVE_ERROR.permissionDenied, "No se pudo leer la solución privada."),
		]);
		if (!round || typeof round.openedAt !== "number") throw new LiveError(LIVE_ERROR.noRound, "No hay una ronda para mostrar.");
		const ended = typeof round.closedAt === "number" || Date.now() >= round.openedAt + round.durationMs;
		if (!ended) throw new LiveError(LIVE_ERROR.roundStillOpen, "La ronda sigue en curso: mostrá la solución cuando termine.");
		await guarded(() => writeUpdate(buildRevealUpdate({ roomId, answerKey: answer0 })), LIVE_ERROR.permissionDenied, "No se pudo mostrar la solución. Comprobá el estado de la ronda.");
		return readPath(roundRevealPath(roomId));
	}

	/**
	 * Pista de los últimos segundos (S17, momento de S29): el anfitrión dueño publica una o dos
	 * celdas de la palabra cuando faltan cinco segundos. Sólo lee la solución privada para elegir
	 * celdas que son de la palabra; el servidor compara cada celda con la lista privada, exige el
	 * momento y acepta una sola escritura por ronda, así que adelantarse o inventar celdas se
	 * rechaza igual.
	 */
	async function publishHint(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede publicar la pista.");
		const [round, answer0] = await Promise.all([
			guarded(() => readPath(roundPublicPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer la ronda."),
			guarded(() => readPath(roundPrivatePath(roomId, "answer0")), LIVE_ERROR.permissionDenied, "No se pudo leer la solución privada."),
		]);
		if (!round || typeof round.openedAt !== "number") throw new LiveError(LIVE_ERROR.noRound, "No hay una ronda abierta para la pista.");
		if (typeof round.closedAt === "number") return null;
		const cells = hintCells({ cells: answerCells(answer0) });
		if (!cells) throw new LiveError(LIVE_ERROR.noRound, "Esta palabra no tiene celdas para mostrar una pista.");
		await guarded(() => writeUpdate(buildHintUpdate({ roomId, cells })), LIVE_ERROR.permissionDenied, "No se pudo publicar la pista. Comprobá el estado de la ronda.");
		return readPath(roundHintPath(roomId));
	}

	/**
	 * Cuántos la encontraron (S27): el anfitrión publica sólo el número, nunca quién ni con qué
	 * respuesta. El servidor exige que la ronda siga abierta y que el contador no baje, así que
	 * la pantalla pública puede mostrarlo sin leer comprobantes.
	 */
	async function publishFoundCount(roomId, count) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede publicar el contador.");
		if (!Number.isInteger(count) || count < 0) throw new LiveError(LIVE_ERROR.notAMember, "El contador de encontrados no es válido.");
		await guarded(() => writeUpdate(buildFoundUpdate({ roomId, count })), LIVE_ERROR.permissionDenied, "No se pudo publicar cuántos la encontraron.");
		return count;
	}

	/**
	 * Archiva la ronda que ya terminó: copia al ranking acumulado lo que el servidor validó y
	 * borra la ronda viva en una sola escritura. El servidor exige que la ronda haya terminado
	 * (reloj del servidor) o que el anfitrión la haya cerrado, así que adelantarse se rechaza.
	 */
	async function archiveRound(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede archivar la ronda.");
		const round = await guarded(() => readPath(roundPublicPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer la ronda.");
		if (!round || typeof round.openedAt !== "number") throw new LiveError(LIVE_ERROR.noRound, "No hay una ronda terminada para archivar.");
		const [archives, receipts, reveal] = await Promise.all([
			readPath(roundsPath(roomId)).catch(() => null),
			readPath(roundReceiptsPath(roomId)).catch(() => null),
			// La revelación viaja al archivo en la misma escritura; si no hubo, no se inventa.
			readPath(roundRevealPath(roomId)).catch(() => null),
		]);
		const index = nextRoundIndex(archives);
		if (index === null) {
			throw new LiveError(LIVE_ERROR.roundsExhausted, `Esta sala ya archivó sus ${MAX_ROUNDS_PER_ROOM} rondas. Terminá la partida y descargá el ranking.`);
		}
		try {
			await writeUpdate(buildRoundArchiveUpdate({ roomId, index, round, receipts, reveal: reveal ?? undefined }));
		} catch (error) {
			if (!isPermissionDenied(error)) throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo archivar la ronda.");
			throw new LiveError(LIVE_ERROR.roundStillOpen, "La ronda sigue en curso o ya fue archivada. Comprobá el estado antes de reintentar.", { cause: error });
		}
		return { roomId, index, receipts: Object.keys(receipts ?? {}).length };
	}

	/** Siguiente palabra: archiva la ronda terminada y abre la próxima en dos escrituras. */
	async function advanceRound(roomId, { wordId, durationMs } = {}) {
		const archived = await archiveRound(roomId);
		const round = await startRound(roomId, { wordId, durationMs });
		return { ...archived, round };
	}

	/** A rejected guess never writes data. The rule compares the private key and server now. */
	async function submitAnswer(roomId, start, end) {
		const uid = requireSession();
		if (role !== "player") throw new LiveError(LIVE_ERROR.notAMember, "Sólo un participante puede responder.");
		const answerKey = selectionKey(start, end);
		if (!answerKey) throw new LiveError(LIVE_ERROR.permissionDenied, "Elegí una línea recta dentro del tablero.");
		const base = `${roomPath(roomId)}/round`;
		const receiptPath = `${base}/receipts/${uid}`;		const already = await guarded(() => readPath(receiptPath), LIVE_ERROR.permissionDenied, "No se pudo comprobar tu respuesta anterior.");
		if (already) return { accepted: true, receipt: already, alreadyCredited: true };
		try {
			await writeUpdate({
				[`${base}/attempts/${uid}/answerKey`]: answerKey,
				[`${base}/attempts/${uid}/at`]: SERVER_TIMESTAMP,
				[`${base}/attempts/${uid}/schema`]: "jla.live.attempt.v1",
			});
		} catch (error) {
			if (!isPermissionDenied(error)) throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo registrar el intento.");
			const previous = await guarded(() => readPath(receiptPath), LIVE_ERROR.permissionDenied, "No se pudo comprobar la respuesta.");
			if (previous) return { accepted: true, receipt: previous, alreadyCredited: true };
			return { accepted: false, reason: "Esperá un segundo entre intentos o comprobá si terminó la ronda." };
		}
		try {
			await writeUpdate({
				[`${receiptPath}/uid`]: uid,
				[`${receiptPath}/answerKey`]: answerKey,
				[`${receiptPath}/receivedAt`]: SERVER_TIMESTAMP,
				[`${receiptPath}/schema`]: "jla.live.receipt.v1",
			});
		} catch (error) {
			if (!isPermissionDenied(error)) throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo enviar la respuesta.");
			const reconciled = await guarded(() => readPath(receiptPath), LIVE_ERROR.permissionDenied, "No se pudo comprobar si tu respuesta llegó.");
			if (reconciled) return { accepted: true, receipt: reconciled, alreadyCredited: true };
			const round = await guarded(() => readPath(roundPublicPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo comprobar la ronda.");
			if (!round || typeof round.closedAt === "number" || Date.now() >= round.openedAt + round.durationMs) return { accepted: false, reason: "La ronda terminó." };
			// `wrong` distingue una selección equivocada de un aviso (enfriamiento o ronda cerrada):
			// sólo la equivocada recibe el tono grave y suave del teléfono del jugador (S21).
			return { accepted: false, wrong: true, reason: "No coincide con la palabra anunciada. Probá de nuevo." };
		}
		const receipt = await guarded(() => readPath(receiptPath), LIVE_ERROR.permissionDenied, "La respuesta llegó, pero no se pudo leer su comprobante.");
		return { accepted: true, receipt, alreadyCredited: false };
	}

	function subscribeRound(roomId, onValue, onError) {
		requireSession();
		return subscribePath(roundPublicPath(roomId), onValue, onError);
	}

	/** Solución revelada de la ronda viva: la leen el anfitrión, los jugadores y la pantalla. */
	function subscribeRoundReveal(roomId, onValue, onError) {
		requireSession();
		return subscribePath(roundRevealPath(roomId), onValue, onError);
	}

	/** Pista de la ronda viva: la ven el anfitrión, los jugadores y la pantalla pública. */
	function subscribeRoundHint(roomId, onValue, onError) {
		requireSession();
		return subscribePath(roundHintPath(roomId), onValue, onError);
	}

	/**
	 * Ranking acumulado visible para anfitrión, jugadores y pantalla pública: rondas ya jugadas
	 * con la marca de recepción del servidor de cada jugador (nunca soluciones).
	 */
	function subscribeRoundArchives(roomId, onValue, onError) {
		requireSession();
		return subscribePath(roundsPath(roomId), onValue, onError);
	}

	function subscribeServerOffset(onValue, onError) {
		requireSession();
		return subscribePath(".info/serverTimeOffset", (value) => onValue(Number.isFinite(value) ? value : 0), onError);
	}

	function subscribeOwnReceipt(roomId, onValue, onError) {
		const uid = requireSession();
		return subscribePath(`${roundReceiptsPath(roomId)}/${uid}`, onValue, onError);
	}

	function subscribeRoundReceipts(roomId, onValue, onError) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador puede ver el puntaje de la sala.");
		return subscribePath(roundReceiptsPath(roomId), onValue, onError);
	}

	function roundScore(round, receipt) { return scoreReceipt(round, receipt?.receivedAt); }

	async function setLocked(roomId, locked) {
		requireSession();
		await guarded(() => writeUpdate(buildLockUpdate({ roomId, locked })), LIVE_ERROR.permissionDenied, "No se pudo cambiar el candado.");
		return { roomId, locked };
	}

	async function close(roomId) {
		requireSession();
		await guarded(() => writeUpdate(buildCloseUpdate({ roomId })), LIVE_ERROR.permissionDenied, "No se pudo cerrar la sala.");
		return { roomId, status: ROOM_STATUS.cancelled };
	}

	/**
	 * Fin del juego (S25): el anfitrión dueño pasa la sala a `FINISHED` con una sola escritura.
	 * El servidor repite la autorización (Google + lista blanca + dueño) y además exige que no
	 * haya ronda viva: la ronda en curso se cierra y se archiva antes.
	 */
	async function finishGame(roomId) {
		requireSession();
		if (role !== "admin") throw new LiveError(LIVE_ERROR.notHost, "Sólo el administrador autorizado puede finalizar el juego.");
		await guarded(() => writeUpdate(buildFinishUpdate({ roomId })), LIVE_ERROR.permissionDenied, "No se pudo finalizar el juego.");
		return { roomId, status: ROOM_STATUS.finished };
	}

	/**
	 * Fin de partida (S12): una sola escritura borra sala, código e índice del anfitrión. El
	 * servidor sólo acepta el borrado entero por el anfitrión dueño. Si la sala ya no existe
	 * (segundo intento, u otra pestaña la borró) no falla: sólo limpia lo que quede.
	 */
	async function deleteRoom({ roomId, code } = {}) {
		const uid = requireSession();
		if (!isRoomId(roomId)) throw new LiveError(LIVE_ERROR.permissionDenied, "El identificador de la sala no es válido.");
		const validCode = code === undefined ? null : validateCode(code);
		if (validCode && !validCode.ok) throw new LiveError(LIVE_ERROR.invalidCode, validCode.error);
		let meta;
		let unreadable = false;
		try {
			meta = await readPath(roomMetaPath(roomId));
		} catch (error) {
			if (!isPermissionDenied(error)) {
				throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo comprobar la sala antes de borrarla.");
			}
			// Sin metadatos legibles la sala ya no existe (o nunca fue de esta sesión).
			unreadable = true;
		}
		if (!unreadable && meta === null) unreadable = true;
		if (!unreadable && meta?.hostUid !== uid) {
			throw new LiveError(LIVE_ERROR.notHost, "Esta sala no pertenece a esta sesión administrativa.");
		}
		const recordCode = !unreadable && isCode(meta?.code) ? meta.code : validCode?.code;
		const update = buildRoomDeleteUpdate({ hostUid: uid, roomId, code: recordCode, includeRoom: !unreadable });
		try {
			await writeUpdate(update);
		} catch (error) {
			if (isPermissionDenied(error)) {
				throw new LiveError(LIVE_ERROR.permissionDenied, "El servidor no permitió borrar esta sala.", { cause: error });
			}
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo borrar la sala.");
		}
		return { roomId, deleted: !unreadable };
	}

	/**
	 * Libera los cupos de pantalla pública del anfitrión, cada uno con su registro en la misma
	 * escritura. Así una pantalla recargada (con un UID anónimo nuevo) no queda sin cupo.
	 */
	async function releaseViewers(roomId) {
		requireSession();
		if (!isRoomId(roomId)) throw new LiveError(LIVE_ERROR.permissionDenied, "El identificador de la sala no es válido.");
		const slots = await guarded(
			() => readPath(viewerSlotsPath(roomId)),
			LIVE_ERROR.permissionDenied,
			"No se pudieron leer los cupos de pantalla pública.",
		);
		const viewers = await guarded(
			() => readPath(viewersPath(roomId)),
			LIVE_ERROR.permissionDenied,
			"No se pudieron leer las pantallas públicas.",
		);
		const update = {};
		let released = 0;
		for (const slot of VIEWER_SLOT_IDS) {
			const uid = slots?.[slot]?.uid;
			if (typeof uid !== "string") continue;
			// Registro y cupo van juntos cuando se corresponden. Si el cupo quedó ocupado por un
			// registro que ya no existe, el cupo se libera igual: el cupo es lo que se agota.
			if (viewers?.[uid]?.slot === slot) Object.assign(update, buildReleaseViewerUpdate({ roomId, uid, slot }));
			else update[viewerSlotPath(roomId, slot)] = null;
			released += 1;
		}
		if (released === 0) return { roomId, released: 0 };
		await guarded(
			() => writeUpdate(update),
			LIVE_ERROR.permissionDenied,
			"No se pudieron liberar las pantallas públicas.",
		);
		return { roomId, released };
	}

	/**
	 * Descarte propio de un intento de código vencido, con su código reclamado en la misma
	 * escritura. Un intento fresco no se toca: borrarlo saltearía el enfriamiento de 2 s.
	 */
	async function clearStaleCodeAttempt() {
		const uid = requireSession();
		let attempt;
		try {
			attempt = await readPath(codeAttemptPath(uid));
		} catch {
			return { deleted: false };
		}
		if (typeof attempt !== "number" || Date.now() - attempt <= CODE_ATTEMPT_VALID_MS) return { deleted: false };
		try {
			await writeUpdate(buildStaleCodeAttemptDeleteUpdate({ uid }));
		} catch {
			// Mejor esfuerzo: el intento vencido no bloquea nada, sólo ocupa lugar.
			return { deleted: false };
		}
		return { deleted: true };
	}

	/** Metadatos de la sala para diagnóstico de acceso; nunca el tablero privado. */
	async function readRoomMeta(roomId) {
		requireSession();
		return readPath(roomMetaPath(roomId));
	}

	/**
	 * Expulsión: busca la butaca de esa membresía y escribe expulsión + butaca liberada +
	 * membresía borrada en una sola operación. La expulsión vale para este UID en esta
	 * sala; un UID anónimo nuevo no queda cubierto (limitación documentada).
	 */
	async function kick(roomId, targetUid) {
		const uid = requireSession();
		const seats =
			(await guarded(() => readPath(seatsPath(roomId)), LIVE_ERROR.permissionDenied, "No se pudo leer la lista de butacas.")) ?? {};
		const entry = Object.entries(seats).find(([, value]) => value?.uid === targetUid);
		if (!entry) throw new LiveError(LIVE_ERROR.notAMember, "Ese jugador ya no está en la sala.");
		await guarded(
			() => writeUpdate(buildKickUpdate({ roomId, uid: targetUid, seat: entry[0], hostUid: uid })),
			LIVE_ERROR.permissionDenied,
			"No se pudo expulsar al jugador.",
		);
		return { roomId, uid: targetUid, seat: Number(entry[0]) };
	}

	/**
	 * Estado público de la sala: metadatos, lista y presencia. Tres listeners acotados,
	 * ninguno sobre la raíz ni sobre el tablero privado.
	 */
	function subscribeLobby(roomId, onValue, onError) {
		const state = { meta: null, members: null, presence: null };
		const emit = () => {
			onValue({
				...summarizeLobby({ ...state, nowMs: Date.now() }),
				roster: deriveRoster(state.members),
				connectedCount: countConnectedPlayers(state.members, state.presence),
			});
		};
		const stops = [
			subscribePath(roomMetaPath(roomId), (value) => {
				state.meta = value;
				emit();
			}, onError),
			subscribePath(`rooms/${roomId}/members`, (value) => {
				state.members = value;
				emit();
			}, onError),
			subscribePath(`rooms/${roomId}/presence`, (value) => {
				state.presence = value;
				emit();
			}, onError),
		];
		return () => {
			for (const stop of stops) stop();
		};
	}

	/** Transport metadata only: no room, board or database-root listener. */
	function subscribeConnectionState(onValue, onError) {
		return subscribePath(".info/connected", (connected) => onValue(connected === true), onError);
	}

	function subscribeOwnMember(roomId, onValue, onError) {
		requireSession();
		return subscribePath(memberPath(roomId, requireSession()), onValue, onError);
	}

	function subscribePresence(roomId, onValue, onError) {
		return subscribePath(`rooms/${roomId}/presence`, onValue, onError);
	}

	/** Detecta si esta sesión fue expulsada (su propia expulsión es legible). */
	async function readOwnBan(roomId) {
		const uid = requireSession();
		try {
			return (await readPath(banPath(roomId, uid))) ?? null;
		} catch {
			return null;
		}
	}

	async function restoreMembership(roomId) {
		requireSession();
		// La lectura compartida de `meta` vence con la sala: una negativa acá significa que
		// la sala ya no admite lecturas de miembro (vencida), no que falte el permiso base.
		let meta;
		try {
			meta = await readPath(roomMetaPath(roomId));
		} catch (error) {
			if (isPermissionDenied(error)) {
				// Expulsado y vencida comparten la negativa de `meta`: la propia expulsión sí es
				// legible, así que se distingue antes de hablar de una sala vencida.
				if (await readOwnBan(roomId)) throw new LiveError(LIVE_ERROR.banned, "El administrador te sacó de esta sala.", { cause: error });
				throw new LiveError(LIVE_ERROR.roomExpired, "La sala venció (dura 24 horas).", { cause: error });
			}
			throw toLiveError(error, LIVE_ERROR.unavailable, "No se pudo comprobar la sala.");
		}
		if (await readOwnBan(roomId)) throw new LiveError(LIVE_ERROR.banned, "El administrador te sacó de esta sala.");
		const reason = reconnectBlockReason(meta, Date.now());
		if (reason) throw blockError(reason);
		const member = await readOwnMember(roomId);
		if (!member) throw new LiveError(LIVE_ERROR.notAMember, "Esta sesión no tiene una butaca en la sala.");
		await registerPresence(roomId);
		return member;
	}

	async function dispose() {
		if (disposed) return;
		disposed = true;
		for (const stop of [...listeners]) stop();
		listeners.clear();
		context.references -= 1;
		if (context.references > 0) return;
		context.closing = (async () => {
			try { firebase.database.goOffline(database); } catch {
				// The transport may already be offline; app deletion still runs.
			}
			await firebase.app.deleteApp(app);
		})();
		await context.closing;
		if (contexts.get(appName) === context) contexts.delete(appName);
	}

	return {
		config,
		role,
		// Tras `dispose()` el cliente está inactivo, sin importar qué conserve el almacenamiento
		// de Auth: no se cierra la sesión persistida (la identidad del jugador se conserva).
		uid: () => (disposed ? null : (auth.currentUser?.uid ?? "")),
		isSignedIn: () => (disposed ? false : Boolean(auth.currentUser?.uid)),
		isAllowlisted,
		signInHost,
		signInPlayer,
		signInViewer,
		recordCodeAttempt,
		lookupCode,
		createRoom,
		findActiveHostRoom,
		saveHostBoard,
		readHostBoard,
		joinRoom,
		joinViewer,
		registerPresence,
		startRound,
		listRoundWords,
		closeRound,
		archiveRound,
		advanceRound,
		submitAnswer,
		revealSolution,
		publishHint,
		publishFoundCount,
		subscribeRound,
		subscribeRoundReveal,
		subscribeRoundHint,
		subscribeRoundArchives,
		subscribeServerOffset,
		subscribeOwnReceipt,
		subscribeRoundReceipts,
		roundScore,
		setLocked,
		close,
		finishGame,
		deleteRoom,
		releaseViewers,
		clearStaleCodeAttempt,
		readRoomMeta,
		kick,
		readOwnMember,
		readOwnBan,
		resumeMembership: restoreMembership,
		subscribeLobby,
		subscribeConnectionState,
		subscribeOwnMember,
		subscribePresence,
		dispose,
	};
}

/**
 * Reingreso de un miembro existente: relee su membresía y se vuelve a marcar presente.
 * El bloqueo de la sala no lo expulsa; una sala cerrada o vencida sí.
 */
export async function resumeMembership(client, roomId) {
	return client.resumeMembership(roomId);
}

export { reconnectBlockReason };
