#!/usr/bin/env node
// Carga representativa y evidencia de cuotas del lobby en vivo (T5, S3-S10).
//
// Qué hace: un escenario completo con el cliente **real** (`src/live/lobby/client.js`) y el
// SDK **real** (Auth + Database), contra los emuladores locales del proyecto demo
// `demo-jla-live-lobby`:
//   1. el anfitrión crea la sala con el tablero aprobado;
//   2. 30 jugadores entran en paralelo con `joinRoom`, cada uno con su sesión anónima;
//   3. se registra una pantalla pública y la presencia de los 31 participantes;
//   4. se juega una ronda completa de sopa de letras: los 30 responden, con una mezcla de
//      aciertos al primer intento y de un reintento tras una selección incorrecta;
//   5. el anfitrión arma el ranking (descarga) y borra la partida con `deleteRoom`.
//
// Qué afirma (si algo falla, el script sale con código distinto de cero):
//   - 30 butacas distintas (0..29), 30 membresías y cero duplicados;
//   - el jugador 31 recibe `LIVE_ROOM_FULL` (cupo atómico del servidor);
//   - cada comprobante se puntúa una vez y un segundo envío no vuelve a puntuar;
//   - una segunda ronda en la misma sala es rechazada (`LIVE_PERMISSION_DENIED`);
//   - tras terminar y borrar: sala, código e índice del anfitrión desaparecen, no queda
//     nada bajo `rooms`, `roomCodes` ni `hostRooms`, y el guardado de esa partida es 0 B.
//
// Qué mide (evidencia de cuotas Spark):
//   (a) conexiones simultáneas del SDK: cuántas instancias de app hay vivas a la vez;
//   (b) bytes guardados en el punto máximo (sala + código + índice) y 0 B tras el borrado;
//   (c) descarga estimada por partida: bytes de contenido de cada valor entregado a cada
//       listener/lectura que el cliente realmente abre, con un factor de sobrecarga
//       declarado; más el pronóstico de un juego de 10 rondas de 30 s con 30 conectados.
//
// Límites deliberados:
//   - Corre ÚNICAMENTE con los emuladores locales: proyecto exacto `demo-jla-live-lobby`,
//     puertos 127.0.0.1:9299 (auth) y 127.0.0.1:9200 (database). Cualquier otro entorno
//     sale con código 2 **antes** de importar el SDK. Nunca toca Firebase real, no
//     despliega, no publica y no cambia reglas ni cliente.
//   - Es una **estimación**, no una medición de red: la latencia del emulador no es la
//     latencia de una red real, y los bytes son de contenido (JSON), sin protocolo, TLS,
//     reintentos ni apretado. Los teléfonos y el Wi-Fi real son T6.
//   - Cada `await` del escenario va con vencimiento (`withDeadline`): ningún paso puede
//     quedar colgado; además hay un perro guardián total para el proceso.
//
// Uso:
//   node scripts/load-live-lobby.mjs --help
//   node scripts/load-live-lobby.mjs --dry-run
//   (cd firebase/live && ../spark-proof/node_modules/.bin/firebase emulators:exec \
//      --only auth,database --project demo-jla-live-lobby \
//      "node ../../scripts/load-live-lobby.mjs")
//
// Sale con 0 si todo el escenario y sus afirmaciones pasan, 1 si algo falla y 2 si el
// entorno o los argumentos no son los permitidos.

import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { prepareBoardArtifact } from "../src/live/lobby/board.js";
import { createLiveClient } from "../src/live/lobby/client.js";
import { LIVE_DEMO_PROJECT_ID, LIVE_EMULATOR_PORTS } from "../src/live/lobby/config.js";
import { LIVE_ERROR } from "../src/live/lobby/errors.js";
import { AVATAR_IDS, SEAT_CAPACITY } from "../src/live/lobby/paths.js";
import { buildRankingCsv } from "../src/live/lobby/ranking.js";
import { prepareRound, ROUND_MIN_DURATION_MS } from "../src/live/round/model.js";
import {
	approvedSetup,
	createDownloadMeter,
	emulatorHosts,
	liveOptions,
	loadFirebase,
	ownerGet,
	resetDatabase,
	seedAllowlist,
	waitFor,
	withDeadline,
} from "../tests/live-lobby/helpers.mjs";
import { assertExactDemoProject, PORTS, PROJECT_ID } from "./test-live-lobby.mjs";

/** Participantes del escenario: las 30 butacas del servidor. */
const PLAYERS = SEAT_CAPACITY;
/** Jugadores con un reintento tras una selección incorrecta (el resto acierta de una). */
const RETRY_PLAYERS = 15;
/** Duración de la ronda pedida por el usuario: 30 s (el mínimo editable es 10 s). */
const ROUND_DURATION_MS = 30_000;
/** Rondas del pronóstico: 10 preguntas con 30 conectados. */
const FORECAST_ROUNDS = 10;
/** Enfriamiento de reglas entre dos intentos de la misma identidad (1 s) + margen. */
const RETRY_COOLDOWN_MS = 1_200;
/** Sobrecarga conservadora del protocolo: ×2 sobre el contenido medido. */
const OVERHEAD_FACTOR = 2;
/** Límites Spark citados por documentación pública (L5). */
const SPARK = Object.freeze({
	connections: 100,
	storedBytes: 1_000_000_000,
	downloadedBytesPerMonth: 10_000_000_000,
});
/** Vencimientos: ninguna llamada del escenario puede quedar colgada. */
const CALL_TIMEOUT_MS = 30_000;
const JOIN_TIMEOUT_MS = 120_000;
const READ_TIMEOUT_MS = 10_000;
/** Perro guardián total (no mantiene vivo el proceso por sí solo). */
const RUN_DEADLINE_MS = 300_000;

const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_GUARD = 2;

/** Error de entorno o de uso: se informa y se sale con 2, sin tocar el SDK. */
class GuardError extends Error {
	constructor(message) {
		super(message);
		this.name = "GuardError";
	}
}

/** Vencimiento propio de este escenario: reusa el de la suite. */
function deadline(run, label, timeout = CALL_TIMEOUT_MS) {
	return withDeadline(run, { timeout, label });
}

function fail(message) {
	console.error(`\n✖ ${message}\n`);
	process.exit(EXIT_FAILURE);
}

function readArgs(argv) {
	const args = { dryRun: false, help: false };
	for (const value of argv) {
		if (value === "--dry-run") args.dryRun = true;
		else if (value === "--help" || value === "-h") args.help = true;
		else throw new GuardError(`Argumento desconocido: ${value}`);
	}
	return args;
}

const HELP = [
	"Uso: node scripts/load-live-lobby.mjs [--dry-run] [--help]",
	"",
	"  (sin argumentos)  corre el escenario completo contra los emuladores locales y sale",
	"                    con 0 (todo pasó), 1 (una afirmación falló) o 2 (entorno/uso).",
	"  --dry-run         imprime el plan y el comando exacto; no importa el SDK ni toca la base.",
	"  --help            esta ayuda.",
	"",
	"Escenario: anfitrión crea la sala, 30 jugadores entran en paralelo (`joinRoom`), una",
	"pantalla pública, presencia de los 31, una ronda de sopa de 30 s con los 30 envíos, el",
	"jugador 31 rechazado con LIVE_ROOM_FULL, y fin de partida con descarga del ranking y",
	"borrado total (sala + código + índice). Mide conexiones simultáneas, bytes guardados y",
	"descarga estimada por partida; pronostica un juego de 10 rondas de 30 s.",
	"",
	"Sólo loopback y proyecto demo-jla-live-lobby. Nunca Firebase real, nunca despliegue.",
].join("\n");

/**
 * Guardia de entorno: proyecto demo exacto, puertos y namespace de emulador. Se ejecuta
 * antes de importar el SDK. Devuelve los destinos ya validados.
 */
function readGuard(env = process.env) {
	let project;
	try {
		project = assertExactDemoProject(env);
	} catch (error) {
		throw new GuardError(error.message);
	}
	if (project !== LIVE_DEMO_PROJECT_ID || project !== PROJECT_ID) {
		throw new GuardError(`El proyecto ${JSON.stringify(project)} no es ${LIVE_DEMO_PROJECT_ID}.`);
	}
	// Los puertos del runner de la suite y los del módulo de configuración tienen que ser
	// los mismos: si alguien cambia uno solo, la corrida se detiene en vez de medir otro destino.
	if (
		PORTS.auth !== LIVE_EMULATOR_PORTS.auth ||
		PORTS.database !== LIVE_EMULATOR_PORTS.database ||
		PORTS.hub !== LIVE_EMULATOR_PORTS.hub
	) {
		throw new GuardError("Los puertos del runner y los de src/live/lobby/config.js no coinciden.");
	}
	let hosts;
	try {
		hosts = emulatorHosts(env);
	} catch (error) {
		throw new GuardError(error.message);
	}
	return { project, auth: hosts.auth, database: hosts.database };
}

function describeGuard(guard) {
	return [
		`proyecto: ${guard.project}`,
		`auth: ${guard.auth.host}:${guard.auth.port}`,
		`database: ${guard.database.host}:${guard.database.port}`,
	].join(" · ");
}

// ---------------------------------------------------------------------------
// Medición
// ---------------------------------------------------------------------------

/** Bytes de contenido de un valor (0 si el nodo no existe). Estimación, no protocolo. */
function jsonBytes(value) {
	if (value === null || value === undefined) return 0;
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function diffTotals(before, after) {
	return { bytes: after.bytes - before.bytes, events: after.events - before.events };
}

function percentile(values, fraction) {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((left, right) => left - right);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
	return sorted[index];
}

function byRole(totals) {
	const roles = new Map();
	for (const entry of totals.paths) {
		const role = roles.get(entry.label) ?? { label: entry.label, bytes: 0, events: 0 };
		role.bytes += entry.bytes;
		role.events += entry.events;
		roles.set(entry.label, role);
	}
	return [...roles.values()].sort((left, right) => right.bytes - left.bytes);
}

const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const percent = (part, whole) => `${((100 * part) / whole).toFixed(part * 100 > whole ? 1 : 4)}%`;
const ms = (value) => `${Math.round(value)} ms`;

/** Byte sizes of the game's own data: room node + code entry + host index. */
async function readStoredBytes({ roomId, code, hostUid }) {
	const [room, roomCode, hostRoom] = await Promise.all([
		deadline(() => ownerGet(`rooms/${roomId}`), "la lectura de la sala (dueño)", READ_TIMEOUT_MS),
		deadline(() => ownerGet(`roomCodes/${code}`), "la lectura del código (dueño)", READ_TIMEOUT_MS),
		deadline(() => ownerGet(`hostRooms/${hostUid}/${roomId}`), "la lectura del índice (dueño)", READ_TIMEOUT_MS),
	]);
	const parts = { room: jsonBytes(room), roomCode: jsonBytes(roomCode), hostRoom: jsonBytes(hostRoom) };
	return { total: parts.room + parts.roomCode + parts.hostRoom, ...parts };
}

/** Estima `{start,end}` a partir de una clave de selección del servidor (`r3c4-r3c9`). */
function parseSelection(key) {
	const match = /^r(\d+)c(\d+)-r(\d+)c(\d+)$/u.exec(String(key ?? ""));
	if (!match) throw new Error(`La clave de selección ${JSON.stringify(key)} no es válida.`);
	const [, row1, col1, row2, col2] = match;
	return { start: { row: Number(row1), col: Number(col1) }, end: { row: Number(row2), col: Number(col2) } };
}

/** Selección recta válida que **no** es la respuesta: la usan los reintentos. */
function wrongSelection(answerKeys) {
	const candidates = [];
	for (let row = 0; row < 20 && candidates.length < 40; row += 1) {
		for (let col = 0; col < 19 && candidates.length < 40; col += 1) {
			candidates.push({ start: { row, col }, end: { row, col: col + 1 } });
		}
	}
	for (const candidate of candidates) {
		const key = `r${candidate.start.row}c${candidate.start.col}-r${candidate.end.row}c${candidate.end.col}`;
		if (!answerKeys.includes(key)) return { key, ...candidate };
	}
	throw new Error("No se encontró una selección incorrecta distinta de la respuesta.");
}

// ---------------------------------------------------------------------------
// Clientes y listeners (mismo conjunto que usa la pantalla real)
// ---------------------------------------------------------------------------

function newClient(role, meter, label) {
	return createLiveClient({ ...liveOptions({ role }), firebase: loadFirebase({ meter, label }) });
}

/**
 * Mismos listeners que `src/live/lobby-screen.js`: tres rutas acotadas de lobby para todos,
 * offset del servidor, ronda pública para todos, comprobantes para el anfitrión y
 * comprobante propio + membresía propia para el jugador. Cada valor entregado lo cuenta el
 * medidor, así la descarga estimada sale de lo que el cliente realmente abre.
 */
function attachListeners(client, role, roomId, state, report) {
	const stops = [];
	const onError = (error) => report.push(`${role}: ${error?.message ?? error}`);
	stops.push(client.subscribeLobby(roomId, (value) => { state.lobby = value; }, onError));
	stops.push(client.subscribeServerOffset(() => {}, onError));
	stops.push(client.subscribeRound(roomId, (value) => { state.round = value; }, onError));
	if (role === "admin") {
		stops.push(client.subscribeRoundReceipts(roomId, (value) => { state.receipts = value ?? {}; }, onError));
	}
	if (role === "player") {
		stops.push(client.subscribeOwnReceipt(roomId, (value) => { state.receipt = value; }, onError));
		stops.push(client.subscribeOwnMember(roomId, (value) => { state.member = value; }, onError));
	}
	return stops;
}

async function disposeAll(clients) {
	const failures = await Promise.all(clients.map(async (client) => {
		try {
			await deadline(() => client.dispose(), "el cierre de un cliente del SDK", READ_TIMEOUT_MS);
			return 0;
		} catch {
			return 1;
		}
	}));
	const failed = failures.reduce((total, value) => total + value, 0);
	if (failed > 0) console.error(`# ${failed} clientes del SDK no se cerraron limpiamente`);
}

// ---------------------------------------------------------------------------
// Escenario
// ---------------------------------------------------------------------------

async function runScenario(meter) {
	const checks = { count: 0 };
	const ok = (condition, message) => {
		checks.count += 1;
		assert.ok(condition, message);
	};
	const equal = (actual, expected, message) => {
		checks.count += 1;
		assert.deepEqual(actual, expected, message);
	};

	const stage = { name: "preparación" };
	const clients = [];
	const listenerErrors = [];
	const timings = {};
	const startedAt = Date.now();
	let liveConnections = 0;
	let peakConnections = 0;

	const track = async (factory, label, timeout) => {
		const client = await deadline(factory, label, timeout);
		clients.push(client);
		// Cada app del SDK abre su propia conexión: las instancias vivas son las conexiones
		// simultáneas del escenario en ese instante (`dispose()` la libera).
		liveConnections += 1;
		peakConnections = Math.max(peakConnections, liveConnections);
		return client;
	};

	const release = async (client, label) => {
		await deadline(() => client.dispose(), label, READ_TIMEOUT_MS);
		liveConnections -= 1;
	};

	let result;
	try {
		await deadline(() => resetDatabase(), "la limpieza inicial del emulador", READ_TIMEOUT_MS);
		// La configuración aprobada del tablero es la misma que usa la pantalla (20×20, 10 palabras).
		const setup = approvedSetup();
		const prepared = prepareBoardArtifact(setup);
		if (!prepared.ok) throw new Error(prepared.error);
		const wordId = setup.words[0].id;
		const plan = prepareRound({ board: prepared.board, wordId, durationMs: ROUND_DURATION_MS });
		if (!plan.ok) throw new Error(plan.error);
		ok(ROUND_DURATION_MS >= ROUND_MIN_DURATION_MS, `la ronda de ${ROUND_DURATION_MS} ms respeta el mínimo editable (${ROUND_MIN_DURATION_MS} ms)`);

		// (1) Anfitrión y sala.
		stage.name = "anfitrión y sala";
		const hostState = {};
		let sessionStarted = Date.now();
		const host = await track(() => newClient("admin", meter, "host"), "la creación del cliente del anfitrión");
		await deadline(() => host.signInHost({ subject: "jla-demo-host" }), "el ingreso del anfitrión");
		await deadline(() => seedAllowlist(host.uid()), "la habilitación del anfitrión en el emulador", READ_TIMEOUT_MS);
		const room = await deadline(() => host.createRoom({ setup, title: "Carga T5" }), "la creación de la sala");
		const { roomId, code } = room;
		const hostUid = host.uid();
		attachListeners(host, "admin", roomId, hostState, listenerErrors);
		timings.hostMs = Date.now() - sessionStarted;

		// (2) 30 jugadores, cada uno con su sesión anónima, y su ingreso en paralelo.
		stage.name = "sesiones de los jugadores";
		sessionStarted = Date.now();
		const players = await Promise.all(Array.from({ length: PLAYERS }, async (_, index) => {
			const client = await track(() => newClient("player", meter, "player"), `la creación del cliente del jugador ${index + 1}`);
			await deadline(() => client.signInPlayer(), `el ingreso anónimo del jugador ${index + 1}`);
			return {
				index,
				client,
				alias: `Jugador ${String(index + 1).padStart(2, "0")}`,
				avatar: AVATAR_IDS[index % AVATAR_IDS.length],
				state: {},
			};
		}));
		timings.sessionsMs = Date.now() - sessionStarted;

		stage.name = "ingreso de los 30 jugadores";
		const joinStarted = Date.now();
		const joins = await Promise.all(players.map(async (player) => {
			const before = performance.now();
			const joined = await deadline(
				() => player.client.joinRoom({ code, alias: player.alias, avatar: player.avatar }),
				`el ingreso del jugador ${player.index + 1}`,
				JOIN_TIMEOUT_MS,
			);
			const latencyMs = performance.now() - before;
			// La pantalla se suscribe apenas entra; así recibe el resto del fan-out del ingreso.
			attachListeners(player.client, "player", roomId, player.state, listenerErrors);
			return { ...player, joined, latencyMs };
		}));
		timings.joinMs = Date.now() - joinStarted;
		const joinLatencies = joins.map((join) => join.latencyMs);

		// Butacas, membresías y duplicados: estado real del servidor (lectura del dueño).
		const roomAtLobby = await deadline(() => ownerGet(`rooms/${roomId}`), "la lectura de la sala (dueño)", READ_TIMEOUT_MS);
		const seatEntries = Object.entries(roomAtLobby?.seats ?? {});
		equal(seatEntries.length, PLAYERS, "hay 30 butacas ocupadas");
		equal(seatEntries.map(([seat]) => Number(seat)).sort((left, right) => left - right), Array.from({ length: PLAYERS }, (_, index) => index), "las butacas son distintas (0..29)");
		const seatUids = seatEntries.map(([, seat]) => seat.uid);
		equal(new Set(seatUids).size, PLAYERS, "no hay UID duplicado en las butacas");
		const memberUids = Object.keys(roomAtLobby?.members ?? {});
		equal(memberUids.length, PLAYERS, "hay 30 membresías");
		equal(new Set(memberUids).size, PLAYERS, "no hay membresías duplicadas");
		equal([...memberUids].sort(), [...seatUids].sort(), "cada membresía tiene su butaca y ninguna sobra");
		equal(joins.map((join) => join.joined.seat).sort((left, right) => left - right), Array.from({ length: PLAYERS }, (_, index) => index), "el cliente devuelve 30 butacas distintas");
		equal(new Set(joins.map((join) => join.joined.uid)).size, PLAYERS, "cada jugador tiene su propia identidad");

		// (3) El jugador 31: el servidor no concede una butaca de más.
		stage.name = "cupo del jugador 31";
		const overflow = await track(() => newClient("player", meter, "overflow"), "la creación del cliente del jugador 31");
		await deadline(() => overflow.signInPlayer(), "el ingreso anónimo del jugador 31");
		const overflowError = await deadline(
			() => overflow.joinRoom({ code, alias: "Jugador 31", avatar: "lion" }),
			"el ingreso del jugador 31",
			JOIN_TIMEOUT_MS,
		).then(() => null, (error) => error);
		ok(Boolean(overflowError), "el jugador 31 no entra a la sala llena");
		equal(overflowError?.code, LIVE_ERROR.roomFull, `el jugador 31 recibe ${LIVE_ERROR.roomFull}`);
		await release(overflow, "el cierre del jugador 31");

		// (3b) Pantalla pública y presencia de los 31 participantes.
		stage.name = "pantalla pública";
		const viewerState = {};
		const viewer = await track(() => newClient("viewer", meter, "viewer"), "la creación del cliente de la pantalla pública");
		await deadline(() => viewer.signInViewer(), "el ingreso anónimo de la pantalla pública");
		const viewerJoin = await deadline(() => viewer.joinViewer({ code }), "el registro de la pantalla pública", JOIN_TIMEOUT_MS);
		equal(viewerJoin.slot, "0", "la pantalla pública toma el primer cupo");
		attachListeners(viewer, "viewer", roomId, viewerState, listenerErrors);

		stage.name = "presencia de los participantes";
		const presenceStarted = Date.now();
		const participants = [...joins.map((join) => join.client), viewer];
		const presences = await Promise.all(participants.map((client, index) =>
			deadline(() => client.registerPresence(roomId), `el registro de presencia ${index + 1}`)));
		timings.presenceMs = Date.now() - presenceStarted;
		equal(presences.length, PLAYERS + 1, "se registra la presencia de 30 jugadores y de la pantalla");
		await waitFor(
			async () => Object.keys((await ownerGet(`rooms/${roomId}/presence`)) ?? {}).length === PLAYERS + 1,
			{ label: "la presencia de los 31 participantes", timeout: 30_000 },
		);
		// Deja asentar los últimos eventos de listener antes de marcar el corte de fase.
		await deadline(() => new Promise((resolve) => setTimeout(resolve, 200)), "la estabilización de los listeners", READ_TIMEOUT_MS);
		const lobbyStored = await readStoredBytes({ roomId, code, hostUid });
		const beforeRound = meter.totals();

		// (4) Una ronda completa de sopa: los 30 responden.
		stage.name = "ronda";
		const roundStartedAt = Date.now();
		const roundPublic = await deadline(() => host.startRound(roomId, { wordId, durationMs: ROUND_DURATION_MS }), "el inicio de la ronda");
		equal(roundPublic.durationMs, ROUND_DURATION_MS, "la ronda dura 30 s");
		ok(Number.isFinite(roundPublic.openedAt), "el servidor fija el inicio de la ronda");
		const correct = parseSelection(plan.private.answerKeys[0]);
		const wrong = wrongSelection(plan.private.answerKeys);

		const answer = (player, selection) =>
			deadline(
				() => player.client.submitAnswer(roomId, selection.start, selection.end),
				`la respuesta del jugador ${player.index + 1}`,
			);

		// Reintento acotado: la regla exige ≥1 s entre dos intentos de la misma identidad, así
		// que un rechazo por enfriamiento se reintenta (nunca se convierte en éxito silencioso).
		const answerUntilCredited = async (player, selection, attempts = 4) => {
			let submitted;
			for (let attempt = 0; attempt < attempts; attempt += 1) {
				submitted = await answer(player, selection);
				if (submitted.accepted) return submitted;
				await deadline(
					() => new Promise((resolve) => setTimeout(resolve, RETRY_COOLDOWN_MS)),
					"el enfriamiento entre intentos",
					READ_TIMEOUT_MS,
				);
			}
			return submitted;
		};

		// Primera oleada en paralelo: 15 aciertos y 15 selecciones incorrectas.
		const firstWave = await Promise.all(joins.map(async (player, index) => {
			const retry = index % 2 === 1;
			const selection = retry ? wrong : correct;
			const submitted = await answer(player, selection);
			return { player, retry, submitted };
		}));
		for (const entry of firstWave) {
			if (entry.retry) {
				equal(entry.submitted.accepted, false, `el jugador ${entry.player.index + 1} no obtiene comprobante con una selección incorrecta`);
				ok(entry.submitted.receipt === undefined, "una selección incorrecta no escribe comprobante");
			} else {
				equal(entry.submitted.accepted, true, `el jugador ${entry.player.index + 1} acierta al primer intento`);
			}
		}
		// Reintento de los que fallaron: la regla exige ≥1 s entre intentos de la misma identidad.
		const retries = firstWave.filter((entry) => entry.retry);
		equal(retries.length, RETRY_PLAYERS, `hay ${RETRY_PLAYERS} jugadores con reintento`);
		await deadline(() => new Promise((resolve) => setTimeout(resolve, RETRY_COOLDOWN_MS)), "el enfriamiento entre intentos", READ_TIMEOUT_MS);
		const secondWave = await Promise.all(retries.map(async (entry) => ({
			player: entry.player,
			submitted: await answerUntilCredited(entry.player, correct),
		})));
		for (const entry of secondWave) {
			equal(entry.submitted.accepted, true, `el jugador ${entry.player.index + 1} acierta al reintentar`);
			equal(entry.submitted.alreadyCredited, false, `el comprobante del jugador ${entry.player.index + 1} es nuevo`);
		}

		stage.name = "comprobantes";
		await waitFor(
			() => Object.keys(hostState.receipts ?? {}).length === PLAYERS,
			{ label: "los 30 comprobantes de la ronda", timeout: 30_000 },
		);
		const receipts = hostState.receipts ?? {};
		equal(Object.keys(receipts).length, PLAYERS, "hay exactamente 30 comprobantes");
		equal(Object.keys(receipts).sort(), joins.map((join) => join.joined.uid).sort(), "cada jugador tiene su comprobante y ninguno sobra");
		const scores = new Map();
		for (const [uid, receipt] of Object.entries(receipts)) {
			const calculated = host.roundScore(roundPublic, receipt);
			ok(calculated.ok === true, `el comprobante de ${uid} se puntúa una vez`);
			ok(calculated.score >= 500 && calculated.score <= 1000, "el puntaje del servidor queda entre 500 y 1000");
			scores.set(uid, calculated.score);
		}
		// Un segundo envío del que ya tiene comprobante no vuelve a puntuar.
		const repeat = await answer(joins[0], correct);
		equal(repeat.accepted, true, "reenviar la respuesta correcta no falla");
		equal(repeat.alreadyCredited, true, "el comprobante ya estaba registrado: no se puntúa dos veces");
		timings.roundMs = Date.now() - roundStartedAt;
		const afterRound = meter.totals();
		const roundDownload = diffTotals(beforeRound, afterRound);
		// Ingreso + presencia: todo lo entregado antes del corte de la ronda.
		const sessionDownload = { bytes: beforeRound.bytes, events: beforeRound.events };

		// (5) Punto máximo de datos guardados y evidencia de una sola ronda por sala.
		stage.name = "estado máximo";
		const roundNode = await deadline(() => ownerGet(`rooms/${roomId}/round`), "la lectura de la ronda (dueño)", READ_TIMEOUT_MS);
		const peakStored = await readStoredBytes({ roomId, code, hostUid });
		ok(peakStored.total > lobbyStored.total, "el guardado crece al jugar la ronda");
		const secondRound = await deadline(() => host.startRound(roomId, { wordId, durationMs: ROUND_DURATION_MS }), "el segundo inicio de ronda")
			.then(() => null, (error) => error);
		ok(Boolean(secondRound), "una segunda ronda en la misma sala no se inicia");
		equal(secondRound?.code, LIVE_ERROR.permissionDenied, `la segunda ronda se rechaza con ${LIVE_ERROR.permissionDenied}`);
		ok(listenerErrors.length === 0, `ningún listener de la partida falló (${listenerErrors.join("; ")})`);

		// (6) Fin de partida: descargar el ranking y borrar todo (S12).
		stage.name = "fin y borrado";
		const deleteStartedAt = Date.now();
		const roster = hostState.lobby?.roster ?? [];
		equal(roster.length, PLAYERS, "el anfitrión ve los 30 jugadores en el roster");
		const csv = buildRankingCsv(roster.map((person) => ({ alias: person.alias, score: scores.get(person.uid) ?? 0 })));
		const csvLines = csv.replace(/^\uFEFF/u, "").split("\r\n");
		equal(csvLines.length, PLAYERS + 1, "el ranking descargado tiene encabezado y 30 filas");
		ok(csv.startsWith("\uFEFF"), "el CSV del ranking lleva BOM para la planilla");
		const deleted = await deadline(() => host.deleteRoom({ roomId, code }), "el borrado de la partida");
		equal(deleted.deleted, true, "el anfitrión borra la partida");
		timings.deleteMs = Date.now() - deleteStartedAt;

		stage.name = "datos borrados";
		const afterDelete = await readStoredBytes({ roomId, code, hostUid });
		equal(afterDelete.total, 0, "el guardado de esa partida queda en 0 B tras el borrado");
		for (const path of [`rooms/${roomId}`, `roomCodes/${code}`, `hostRooms/${hostUid}/${roomId}`]) {
			equal(await deadline(() => ownerGet(path), `la lectura de ${path} (dueño)`, READ_TIMEOUT_MS), null, `${path} ya no existe`);
		}
		for (const root of ["rooms", "roomCodes", "hostRooms"]) {
			equal(await deadline(() => ownerGet(root), `la lectura de ${root} (dueño)`, READ_TIMEOUT_MS), null, `no quedan datos bajo ${root}`);
		}
		// Evidencia, no fallo: los intentos de código de cada participante (una hoja por UID)
		// se descartan con `clearStaleCodeAttempt` pasados 20 s; no son datos de la partida.
		const [attempts, claims] = await Promise.all([
			deadline(() => ownerGet("codeAttempts"), "la lectura de codeAttempts (dueño)", READ_TIMEOUT_MS),
			deadline(() => ownerGet("codeClaims"), "la lectura de codeClaims (dueño)", READ_TIMEOUT_MS),
		]);
		const residual = {
			codeAttempts: Object.keys(attempts ?? {}).length,
			codeClaims: Object.keys(claims ?? {}).length,
			bytes: jsonBytes(attempts) + jsonBytes(claims),
		};
		const downloadTotal = meter.totals();
		timings.totalMs = Date.now() - startedAt;

		result = {
			roomId,
			code,
			hostUid,
			checks: checks.count,
			timings: {
				...timings,
				join: { p50: percentile(joinLatencies, 0.5), p95: percentile(joinLatencies, 0.95), min: Math.min(...joinLatencies), max: Math.max(...joinLatencies) },
			},
			connections: { peak: peakConnections, steady: PLAYERS + 2 },
			stored: {
				lobby: lobbyStored.total,
				lobbyParts: lobbyStored,
				peak: peakStored.total,
				peakParts: peakStored,
				roundNode: jsonBytes(roundNode),
				afterDelete: afterDelete.total,
				residual,
			},
			download: {
				session: sessionDownload,
				round: roundDownload,
				total: { bytes: downloadTotal.bytes, events: downloadTotal.events },
				byRole: byRole(downloadTotal),
				paths: downloadTotal.paths,
			},
			counts: { players: PLAYERS, seats: seatEntries.length, members: memberUids.length, presence: PLAYERS + 1, receipts: Object.keys(receipts).length },
		};
	} finally {
		await disposeAll(clients);
		// Deja el emulador limpio para la próxima corrida (incluye la lista blanca sembrada).
		await deadline(() => resetDatabase(), "la limpieza final del emulador", READ_TIMEOUT_MS).catch(() => {});
	}
	return result;
}

// ---------------------------------------------------------------------------
// Pronóstico de cuotas
// ---------------------------------------------------------------------------

/**
 * Traduce la medición de una ronda a las dos formas de un juego de 10 preguntas:
 * A) extrapolado (una sala, 10 rondas reusando la membresía) y B) lo que las reglas de
 * hoy permiten (una sola ronda por sala ⇒ 10 salas, con su ingreso y presencia).
 * No se duerme 30 s por ronda: el reloj de la ronda es del servidor y no hay tráfico
 * periódico (S7); la duración sólo alarga la ventana, no los bytes.
 */
function buildForecast(metrics) {
	const session = metrics.download.session.bytes;
	const round = metrics.download.round.bytes;
	const single = session + round;
	const tenRoundsOneRoom = session + FORECAST_ROUNDS * round;
	const tenRooms = FORECAST_ROUNDS * single;
	const gamesPerMonth = (perGame) => Math.floor(SPARK.downloadedBytesPerMonth / perGame);
	const storedOneRoomTenRounds = metrics.stored.lobbyParts.total + FORECAST_ROUNDS * metrics.stored.roundNode;
	const storedTenRooms = FORECAST_ROUNDS * metrics.stored.peak;
	return {
		overheadFactor: OVERHEAD_FACTOR,
		single: {
			content: single,
			withOverhead: single * OVERHEAD_FACTOR,
			gamesPerMonth: gamesPerMonth(single * OVERHEAD_FACTOR),
		},
		tenRoundsOneRoom: {
			content: tenRoundsOneRoom,
			withOverhead: tenRoundsOneRoom * OVERHEAD_FACTOR,
			gamesPerMonth: gamesPerMonth(tenRoundsOneRoom * OVERHEAD_FACTOR),
			stored: storedOneRoomTenRounds,
		},
		tenRooms: {
			content: tenRooms,
			withOverhead: tenRooms * OVERHEAD_FACTOR,
			gamesPerMonth: gamesPerMonth(tenRooms * OVERHEAD_FACTOR),
			stored: storedTenRooms,
		},
	};
}

function printReport(metrics, forecast) {
	const lines = [];
	lines.push("");
	lines.push("== Carga del lobby en vivo (emuladores locales; nunca Firebase real) ==");
	lines.push(`sala ${metrics.roomId} · código ${metrics.code} · anfitrión ${metrics.hostUid}`);
	lines.push(`verificaciones: ${metrics.checks} (todas pasaron)`);
	lines.push("");
	lines.push("participantes");
	lines.push(`  30 de 30 butacas distintas (0..29) · 0 membresías duplicadas · 1 pantalla pública (cupo 0)`);
	lines.push(`  presencia: ${metrics.counts.presence} conexiones registradas (30 jugadores + 1 pantalla; el anfitrión no registra presencia)`);
	lines.push(`  jugador 31: ${LIVE_ERROR.roomFull}`);
	lines.push(`  ronda: ${metrics.counts.receipts} comprobantes, 15 al primer intento y 15 tras un reintento; 1 ronda por sala (2.ª rechazada: ${LIVE_ERROR.permissionDenied})`);
	lines.push(`  fin de partida: ranking CSV de ${metrics.counts.players} filas, borrado total, 0 B guardados`);
	lines.push("");
	lines.push("tiempos del emulador (no son latencia de red real)");
	lines.push(`  ingreso (joinRoom, 30 en paralelo): p50 ${ms(metrics.timings.join.p50)} · p95 ${ms(metrics.timings.join.p95)} · mín ${ms(metrics.timings.join.min)} · máx ${ms(metrics.timings.join.max)}`);
	lines.push(`  sesiones de los 30 jugadores: ${ms(metrics.timings.sessionsMs)} · ingreso total: ${ms(metrics.timings.joinMs)} · presencia (31): ${ms(metrics.timings.presenceMs)}`);
	lines.push(`  ronda (inicio + 30 envíos + reintentos): ${ms(metrics.timings.roundMs)} · borrado: ${ms(metrics.timings.deleteMs)} · total: ${ms(metrics.timings.totalMs)}`);
	lines.push("");
	lines.push("cuotas Spark (100 conexiones simultáneas · 1 GB guardado · 10 GB/mes descargados)");
	lines.push(`  (a) conexiones simultáneas del SDK: pico ${metrics.connections.peak} de ${SPARK.connections} (${percent(metrics.connections.peak, SPARK.connections)})`);
	lines.push(`      ${metrics.connections.steady} sostenidas durante la partida (anfitrión + 30 jugadores + 1 pantalla); cada app del SDK abre su propia conexión`);
	lines.push(`  (b) guardado en el punto máximo: ${kB(metrics.stored.peak)} de 1 GB (${percent(metrics.stored.peak, SPARK.storedBytes)})`);
	lines.push(`      sala ${kB(metrics.stored.peakParts.room)} · código ${kB(metrics.stored.peakParts.roomCode)} · índice ${kB(metrics.stored.peakParts.hostRoom)} · sala en el vestíbulo ${kB(metrics.stored.lobby)}`);
	lines.push(`      tras terminar y borrar: ${metrics.stored.afterDelete} B (S12)`);
	lines.push(`      resto no-partida: ${metrics.stored.residual.codeAttempts} codeAttempts + ${metrics.stored.residual.codeClaims} codeClaims = ${kB(metrics.stored.residual.bytes)} (se descartan con el intento vencido)`);
	lines.push(`  (c) descarga estimada de una partida de 1 ronda: ${kB(metrics.download.total.bytes)} de contenido`);
	lines.push(`      ingreso + presencia ${kB(metrics.download.session.bytes)} · ronda ${kB(metrics.download.round.bytes)} · ${metrics.download.total.events} valores entregados`);
	lines.push(`      por rol: ${metrics.download.byRole.map((role) => `${role.label} ${kB(role.bytes)} (${role.events})`).join(" · ")}`);
	const shorten = (path) => path.replace(metrics.roomId, "<sala>").replace(metrics.code, "<código>").replace(metrics.hostUid, "<anfitrión>");
	const topPaths = metrics.download.paths.slice(0, 6).filter((entry) => entry.bytes > 0);
	lines.push(`      rutas que más descargan: ${topPaths.map((entry) => `${shorten(entry.path) || "(raíz)"} [${entry.label}/${entry.kind}] ${kB(entry.bytes)}`).join(" · ")}`);
	lines.push(`      SIN protocolo, TLS ni apretado: ×${forecast.overheadFactor} conservador ⇒ ${kB(forecast.single.withOverhead)} por partida`);
	lines.push(`      partidas de 1 ronda por mes con 10 GB: ${forecast.single.gamesPerMonth}`);
	lines.push("");
	lines.push(`pronóstico: 30 conectados × 10 preguntas × 30 s (una palabra por ronda)`);
	lines.push(`  supuesto: la ronda de 30 s no escribe nada por segundo (el reloj lo calcula el cliente, S7);`);
	lines.push(`  la presencia es por evento. Se midió 1 ronda real con envíos inmediatos y se multiplicó ×${FORECAST_ROUNDS}.`);
	lines.push(`  A) extrapolado en una sala (10 rondas reusando membresía): ${kB(forecast.tenRoundsOneRoom.content)} de contenido ×${forecast.overheadFactor} = ${kB(forecast.tenRoundsOneRoom.withOverhead)} ⇒ ${forecast.tenRoundsOneRoom.gamesPerMonth} juegos/mes`);
	lines.push(`     guardado pico estimado: ${kB(forecast.tenRoundsOneRoom.stored)} (${percent(forecast.tenRoundsOneRoom.stored, SPARK.storedBytes)} de 1 GB)`);
	lines.push(`  B) reglas de hoy (1 ronda por sala ⇒ 10 salas con su ingreso y presencia): ${kB(forecast.tenRooms.content)} ×${forecast.overheadFactor} = ${kB(forecast.tenRooms.withOverhead)} ⇒ ${forecast.tenRooms.gamesPerMonth} juegos/mes`);
	lines.push(`     guardado pico si las 10 salas vivieran a la vez: ${kB(forecast.tenRooms.stored)} (${percent(forecast.tenRooms.stored, SPARK.storedBytes)} de 1 GB); borrando cada una, el pico real es 1 sala`);
	lines.push("");
	lines.push(`datos: ${JSON.stringify({
		sala: metrics.roomId,
		codigo: metrics.code,
		verificaciones: metrics.checks,
		joinP50: Math.round(metrics.timings.join.p50),
		joinP95: Math.round(metrics.timings.join.p95),
		conexionesPico: metrics.connections.peak,
		guardadoPico: metrics.stored.peak,
		guardadoTrasBorrar: metrics.stored.afterDelete,
		descargaUnaRonda: metrics.download.total.bytes,
		descargaUnaRondaConSobrecarga: forecast.single.withOverhead,
		partidasUnaRondaMes: forecast.single.gamesPerMonth,
		descargaDiezRondas: forecast.tenRoundsOneRoom.content,
		descargaDiezRondasConSobrecarga: forecast.tenRoundsOneRoom.withOverhead,
		juegosDiezRondasMes: forecast.tenRoundsOneRoom.gamesPerMonth,
		juegosDiezRondasMesDiezSalas: forecast.tenRooms.gamesPerMonth,
		guardadoDiezRondas: forecast.tenRoundsOneRoom.stored,
		guardadoDiezSalas: forecast.tenRooms.stored,
		totalMs: metrics.timings.totalMs,
	})}`);
	console.log(lines.join("\n"));
}

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------

async function main() {
	const args = readArgs(process.argv.slice(2));
	if (args.help) {
		console.log(HELP);
		return EXIT_OK;
	}
	if (args.dryRun) {
		const command = [
			"cd firebase/live && ../spark-proof/node_modules/.bin/firebase emulators:exec",
			"--only auth,database --project demo-jla-live-lobby",
			`"node ../../scripts/load-live-lobby.mjs"`,
		].join(" ");
		console.log(`plan: anfitrión + ${PLAYERS} jugadores (paralelo) + 1 pantalla pública + 1 jugador rechazado`);
		console.log(`ronda: 1 ronda de ${ROUND_DURATION_MS / 1000} s (mínimo editable ${ROUND_MIN_DURATION_MS / 1000} s), ${PLAYERS} envíos con ${RETRY_PLAYERS} reintentos`);
		console.log(`pronóstico: ${FORECAST_ROUNDS} rondas de ${ROUND_DURATION_MS / 1000} s con ${PLAYERS} conectados`);
		console.log(`mediciones: conexiones del SDK, bytes guardados (antes/después del borrado), descarga por listener ×${OVERHEAD_FACTOR}`);
		console.log(`vencimientos: llamada ${CALL_TIMEOUT_MS} ms, ingreso ${JOIN_TIMEOUT_MS} ms, corrida ${RUN_DEADLINE_MS} ms`);
		console.log(`comando exacto: ${command}`);
		return EXIT_OK;
	}
	let guard;
	try {
		guard = readGuard();
	} catch (error) {
		if (error instanceof GuardError) throw error;
		throw new GuardError(error.message);
	}
	console.log(`▶ carga del lobby en vivo · ${describeGuard(guard)}`);
	// Perro guardián total: no mantiene vivo el proceso; si el escenario se pasa del plazo,
	// informa y sale con 1 (nunca queda colgado).
	const watchdog = setTimeout(() => {
		console.error(`\n✖ La corrida superó el plazo de ${RUN_DEADLINE_MS} ms.`);
		process.exit(EXIT_FAILURE);
	}, RUN_DEADLINE_MS);
	watchdog.unref?.();

	const meter = createDownloadMeter();
	const metrics = await runScenario(meter);
	clearTimeout(watchdog);
	const forecast = buildForecast(metrics);
	printReport(metrics, forecast);
	return EXIT_OK;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			if (error instanceof GuardError) {
				console.error(`\n✖ ${error.message}\n`);
				process.exitCode = EXIT_GUARD;
				return;
			}
			fail(error?.stack ?? error?.message ?? String(error));
		});
}
