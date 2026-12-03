#!/usr/bin/env node
// Diagnóstico del ciclo de vida del lobby en vivo: ¿qué handle mantiene vivo el proceso?
//
// Unidad de SÓLO DIAGNÓSTICO. No cambia reglas, ni el cliente, ni los ayudantes, ni la
// suite, y no arregla nada: mide. La hipótesis que se instrumenta es de fuente: el SDK
// instalado registra un listener de token en Database
// (`@firebase/database/dist/index.node.cjs.js` ~10900), y Auth arranca un refresco
// proactivo con `setTimeout` mientras ese listener exista
// (`@firebase/auth/dist/node/totp-C8DKrPQi.js` ~7278-7308 y ~1358-1408). Ni `_delete()`
// de Auth (~2873, sólo marca `_deleted`) ni `repoManagerDeleteRepo` de Database (~13549)
// retiran ese listener, así que un temporizador de refresco puede seguir *referenciado*
// después de `dispose()` y mantener el proceso de pruebas vivo hasta el plazo del
// runner. Este script atribuye el handle a su pila de creación; no decide la corrección.
//
// Límites deliberados:
// - Corre ÚNICAMENTE dentro de los emuladores locales: proyecto exacto
//   `demo-jla-live-lobby`, auth 127.0.0.1:9299, database 127.0.0.1:9200 y el namespace
//   `demo-jla-live-lobby-default-rtdb`. Si el entorno no coincide, sale con código 2
//   **antes** de importar el SDK.
// - No lee credenciales, configuración de producción, tokens, registros de Auth ni el
//   entorno completo: sólo las dos variables de emulador y el proyecto exacto.
// - No muta el SDK de Auth por dentro: el cuarto modo usa la API pública `signOut` y
//   sólo sobre cuentas anónimas efímeras del emulador (se descartan al terminar).
// - No fuerza la salida, no llama `unref()` ni mata nada más que su propio hijo Node
//   cuando vence el plazo de 6 s. Cada modo corre en un proceso aparte, y el perro
//   guardián vive en el padre para no alterar las pilas de handles del hijo.
// - El resultado NO es una aprobación de seguridad ni una prueba verde de la función:
//   un modo que vence el plazo es el hallazgo esperado, no un éxito.

import asyncHooks from "node:async_hooks";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
	LIVE_DEMO_DATABASE_NAMESPACE,
	LIVE_DEMO_PROJECT_ID,
	LIVE_EMULATOR_CONFIG,
	LIVE_EMULATOR_PORTS,
} from "../src/live/lobby/config.js";
import { buildCodeAttemptUpdate } from "../src/live/lobby/updates.js";
import { assertExactDemoProject, buildChildEnv, LIVE_DIR, PORTS, PROJECT_ID } from "./test-live-lobby.mjs";

const SELF = fileURLToPath(import.meta.url);
const SELF_NAME = SELF.split(/[\\/]/u).pop();

/** Plazo duro por modo; el perro guardián del padre lo aplica fuera del hijo. */
const MODE_DEADLINE_MS = 6_000;

const MODES = Object.freeze(["baseline", "auth-db", "owner-fetch", "signout-experiment"]);
/** Modos que reproducen el ciclo de vida actual: si fallan, el diagnóstico falla. */
const BASELINE_MODES = Object.freeze(["baseline", "auth-db", "owner-fetch"]);
const EXPERIMENT_MODE = "signout-experiment";

const EXIT_OK = 0;
const EXIT_DIAGNOSTIC_FAILURE = 1;
const EXIT_GUARD = 2;

const EMULATOR_ENV = Object.freeze({
	auth: "FIREBASE_AUTH_EMULATOR_HOST",
	database: "FIREBASE_DATABASE_EMULATOR_HOST",
});

/** Error de entorno o de uso: se informa y se sale con 2, sin tocar el SDK. */
class GuardError extends Error {
	constructor(message) {
		super(message);
		this.name = "GuardError";
	}
}

// ---------------------------------------------------------------------------
// Guardia de entorno (siempre primero, también en el proceso hijo)
// ---------------------------------------------------------------------------

function parseLoopbackHost(raw, { name, expectedPort }) {
	const text = String(raw ?? "");
	const [host, portText] = text.split(":");
	const port = Number(portText);
	if (!host || !Number.isInteger(port)) {
		throw new GuardError(`${name} no tiene el formato host:puerto (${JSON.stringify(text || "(vacío)")}).`);
	}
	if (host !== "127.0.0.1" && host !== "localhost") {
		throw new GuardError(`${name} no es loopback (${host}).`);
	}
	if (port !== expectedPort) {
		throw new GuardError(`${name} apunta al puerto ${port} y este diagnóstico sólo usa ${expectedPort}.`);
	}
	return { host, port };
}

/**
 * Valida el entorno exacto del diagnóstico. Falla cerrada y temprano: nada de proyecto
 * real, nada de puertos distintos, nada de credenciales.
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
	// Los puertos del runner y los del módulo de configuración tienen que ser los mismos:
	// si alguien los cambia en un solo lado, el diagnóstico se detiene en vez de medir otro destino.
	if (
		PORTS.auth !== LIVE_EMULATOR_PORTS.auth ||
		PORTS.database !== LIVE_EMULATOR_PORTS.database ||
		PORTS.hub !== LIVE_EMULATOR_PORTS.hub
	) {
		throw new GuardError("Los puertos del runner y los de src/live/lobby/config.js no coinciden.");
	}
	const auth = parseLoopbackHost(env[EMULATOR_ENV.auth], { name: EMULATOR_ENV.auth, expectedPort: LIVE_EMULATOR_PORTS.auth });
	const database = parseLoopbackHost(env[EMULATOR_ENV.database], {
		name: EMULATOR_ENV.database,
		expectedPort: LIVE_EMULATOR_PORTS.database,
	});
	if (!LIVE_EMULATOR_CONFIG.databaseURL.includes(LIVE_DEMO_DATABASE_NAMESPACE)) {
		throw new GuardError("La configuración del lobby no apunta al namespace demo del emulador.");
	}
	return { project, auth, database, namespace: LIVE_DEMO_DATABASE_NAMESPACE };
}

function describeGuard(guard) {
	return [
		`proyecto: ${guard.project}`,
		`auth: ${guard.auth.host}:${guard.auth.port}`,
		`database: ${guard.database.host}:${guard.database.port}`,
		`namespace: ${guard.namespace}`,
		`modos: ${MODES.join(", ")}`,
		`plazo por modo: ${MODE_DEADLINE_MS} ms (máximo ${MODES.length * MODE_DEADLINE_MS} ms)`,
	].join("\n");
}

/**
 * Entorno del hijo: el saneado del runner (sin credenciales ni proyecto heredado) más los
 * destinos ya validados. El hijo vuelve a validar: si algo no coincide, sale con 2.
 */
function childEnv(guard, env = process.env) {
	const next = buildChildEnv(env);
	next.GCLOUD_PROJECT = guard.project;
	next[EMULATOR_ENV.auth] = `${guard.auth.host}:${guard.auth.port}`;
	next[EMULATOR_ENV.database] = `${guard.database.host}:${guard.database.port}`;
	return next;
}

// ---------------------------------------------------------------------------
// Seguimiento de handles por async_hooks (se engancha antes de importar Firebase)
// ---------------------------------------------------------------------------

const TIMER_TYPES = new Set(["Timeout", "Immediate"]);
const SOCKET_TYPES = new Set(["TCPWRAP", "TCPCONNECTWRAP", "TCPSERVERWRAP", "PIPEWRAP", "PIPECONNECTWRAP", "UDPWRAP"]);
const MAX_FRAMES = 8;
const MAX_FRAME_CHARS = 240;

/** @type {Map<number, { type: string, resource: unknown, frames: string[] }>} */
const tracked = new Map();
let hook = null;

/** Sólo rutas: descarta el armazón interno de async_hooks y la primera línea del error. */
function stackFrames(stack) {
	if (typeof stack !== "string") return [];
	const frames = [];
	for (const line of stack.split("\n")) {
		const text = line.trim();
		if (!text || text === "Error") continue;
		if (text.includes("node:internal/")) continue;
		if (!/:\d+:\d+\)?$/u.test(text)) continue;
		frames.push(text.length > MAX_FRAME_CHARS ? `${text.slice(0, MAX_FRAME_CHARS)}…` : text);
		if (frames.length >= MAX_FRAMES) break;
	}
	return frames;
}

function isOwnFrame(frames) {
	return frames.some((frame) => frame.includes(SELF_NAME));
}

/**
 * Enciende el seguimiento. Debe llamarse **antes** de importar el SDK: se registran los
 * recursos creados desde este punto, con su pila de creación, y se olvidan al destruirse.
 */
function startTracking() {
	if (hook) return hook;
	function init(asyncId, type, triggerAsyncId, resource) {
		if (!TIMER_TYPES.has(type) && !SOCKET_TYPES.has(type)) return;
		const error = new Error();
		Error.captureStackTrace(error, init);
		tracked.set(asyncId, { type, resource, frames: stackFrames(error.stack) });
	}
	hook = asyncHooks.createHook({
		init,
		destroy(asyncId) {
			tracked.delete(asyncId);
		},
	});
	hook.enable();
	return hook;
}

/** Sólo detalles del handle: constructor y extremos. Nunca el objeto del SDK. */
function endpointDetail(resource) {
	const detail = { constructor: resource?.constructor?.name ?? "(sin constructor)" };
	try {
		// `owner` es el getter público del handle de red: el socket dueño.
		const owner = resource?.owner;
		if (owner && typeof owner === "object") {
			detail.owner = owner.constructor?.name ?? "(sin constructor)";
			detail.local = `${owner.localAddress ?? "?"}:${owner.localPort ?? "?"}`;
			detail.remote = `${owner.remoteAddress ?? "?"}:${owner.remotePort ?? "?"}`;
			detail.destroyed = owner.destroyed === true;
		}
	} catch (error) {
		detail.ownerError = String(error?.message ?? error);
	}
	return detail;
}

/** Foto de los recursos vivos: pilas para los temporizadores, extremos para los sockets. */
function snapshot() {
	const timers = [];
	const sockets = [];
	for (const [asyncId, record] of tracked) {
		if (TIMER_TYPES.has(record.type)) {
			timers.push({
				asyncId,
				type: record.type,
				hasRef: typeof record.resource?.hasRef === "function" ? record.resource.hasRef() : null,
				self: isOwnFrame(record.frames),
				frames: record.frames,
			});
		} else {
			sockets.push({
				asyncId,
				type: record.type,
				...endpointDetail(record.resource),
				self: isOwnFrame(record.frames),
				frames: record.frames,
			});
		}
	}
	return { timers, sockets, active: process.getActiveResourcesInfo() };
}

function printSnapshot(mode) {
	const state = snapshot();
	console.log(`# ${mode}: temporizadores vivos registrados por async_hooks: ${state.timers.length}`);
	for (const timer of state.timers) {
		const own = timer.self ? " origen=diagnóstico" : "";
		console.log(`  - ${timer.type} asyncId=${timer.asyncId} hasRef=${timer.hasRef}${own}`);
		for (const frame of timer.frames) console.log(`      ${frame}`);
	}
	console.log(`# ${mode}: sockets/handles de red vivos: ${state.sockets.length}`);
	for (const socket of state.sockets) {
		const own = socket.self ? " origen=diagnóstico" : "";
		const endpoints = socket.owner
			? ` local=${socket.local} remote=${socket.remote} destroyed=${socket.destroyed}`
			: "";
		console.log(
			`  - ${socket.type} asyncId=${socket.asyncId} constructor=${socket.constructor}` +
				`${socket.owner ? ` owner=${socket.owner}` : ""}${endpoints}${own}`,
		);
		for (const frame of socket.frames) console.log(`      ${frame}`);
	}
	console.log(`# ${mode}: process.getActiveResourcesInfo(): ${state.active.join(", ") || "(vacío)"}`);
}

// ---------------------------------------------------------------------------
// Modos del hijo (cada uno en su propio proceso)
// ---------------------------------------------------------------------------

function clientConfig() {
	return {
		apiKey: LIVE_EMULATOR_CONFIG.apiKey,
		authDomain: LIVE_EMULATOR_CONFIG.authDomain,
		projectId: LIVE_EMULATOR_CONFIG.projectId,
		databaseURL: LIVE_EMULATOR_CONFIG.databaseURL,
	};
}

/** El SDK se importa dinámicamente DESPUÉS de enganchar async_hooks. */
async function loadFirebase() {
	return {
		app: await import("firebase/app"),
		auth: await import("firebase/auth"),
		database: await import("firebase/database"),
	};
}

function firstLine(error) {
	const text = String(error?.message ?? error ?? "");
	const line = text.split("\n")[0]?.trim() ?? "";
	return `${error?.code ?? error?.name ?? "error"}${line ? `: ${line}` : ""}`;
}

/** baseline: sólo Auth, sin Database. Es el piso: ¿queda un temporizador de Auth solo? */
async function runBaselineMode(guard) {
	const firebase = await loadFirebase();
	const app = firebase.app.initializeApp(clientConfig(), `jla-diag-baseline-${process.pid}`);
	const auth = firebase.auth.initializeAuth(app, { persistence: firebase.auth.inMemoryPersistence });
	firebase.auth.connectAuthEmulator(auth, `http://${guard.auth.host}:${guard.auth.port}`, { disableWarnings: true });
	const credential = await firebase.auth.signInAnonymously(auth);
	console.log(`- sesión anónima del emulador: ${credential?.user ? "ok (cuenta efímera del emulador)" : "sin usuario"}`);
	console.log("- limpieza: deleteApp (sin Database, no hay goOffline que ejecutar)");
	await firebase.app.deleteApp(app);
}

/**
 * auth-db: el ciclo de vida actual del cliente, en orden — conexión a Database, una
 * escritura propia real (`codeAttempts/<uid>` con `serverTimestamp`), luego
 * `goOffline()` y `deleteApp()`. Con `experiment`, además `signOut()` público antes de
 * borrar la app: prueba si el refresco proactivo se detiene. Es sólo diagnóstico.
 */
async function runAuthDatabaseMode(guard, { experiment = false } = {}) {
	const firebase = await loadFirebase();
	const name = experiment ? "auth-db-signout" : "auth-db";
	const app = firebase.app.initializeApp(clientConfig(), `jla-diag-${name}-${process.pid}`);
	const auth = firebase.auth.initializeAuth(app, { persistence: firebase.auth.inMemoryPersistence });
	firebase.auth.connectAuthEmulator(auth, `http://${guard.auth.host}:${guard.auth.port}`, { disableWarnings: true });
	const database = firebase.database.getDatabase(app);
	firebase.database.connectDatabaseEmulator(database, guard.database.host, guard.database.port);

	const credential = await firebase.auth.signInAnonymously(auth);
	const uid = credential?.user?.uid;
	if (typeof uid !== "string" || uid.length === 0) throw new Error("El emulador no devolvió una sesión anónima.");
	console.log("- sesión anónima del emulador: ok (cuenta efímera del emulador)");

	try {
		await firebase.database.update(firebase.database.ref(database), buildCodeAttemptUpdate({ uid }));
		console.log("- intento de código propio con serverTimestamp: ok");
	} catch (error) {
		// No es el objeto de este diagnóstico: el modo sigue y mide el ciclo de vida.
		console.log(`- intento de código propio con serverTimestamp: rechazado (${firstLine(error)})`);
	}

	if (experiment) {
		await firebase.auth.signOut(auth);
		console.log("- experimento: signOut público antes de borrar la app (sólo cuenta efímera del emulador)");
		console.log(`- auth.currentUser después de signOut: ${auth.currentUser === null ? "null" : "todavía presente"}`);
	}

	console.log(
		`- limpieza: ${experiment ? "signOut → goOffline → deleteApp" : "goOffline → deleteApp (orden actual del cliente)"}`,
	);
	try {
		firebase.database.goOffline(database);
	} catch {
		// La conexión ya estaba cerrada.
	}
	await firebase.app.deleteApp(app);
}

/**
 * owner-fetch: sólo REST con bypass del dueño contra el emulador. No importa Firebase:
 * distingue un handle del SDK de uno del cliente HTTP global (`fetch`/undici).
 */
async function runOwnerFetchMode(guard) {
	const url =
		`http://${guard.database.host}:${guard.database.port}/.json` +
		`?ns=${encodeURIComponent(guard.namespace)}&shallow=true`;
	const response = await fetch(url, { headers: { authorization: "Bearer owner" } });
	const body = await response.text(); // Drenar siempre: sin esto queda un socket a medio leer.
	console.log(`- owner REST: status ${response.status}, cuerpo drenado (${body.length} caracteres)`);
	console.log("- SDK: no se importó firebase en este modo");
}

const MODE_RUNNERS = Object.freeze({
	baseline: (guard) => runBaselineMode(guard),
	"auth-db": (guard) => runAuthDatabaseMode(guard),
	"owner-fetch": (guard) => runOwnerFetchMode(guard),
	[EXPERIMENT_MODE]: (guard) => runAuthDatabaseMode(guard, { experiment: true }),
});

/**
 * Cuerpo del proceso hijo: valida, engancha, mide, imprime la foto y **devuelve el
 * control** sin `process.exit`. Si el proceso no termina, es porque algún handle sigue
 * referenced: eso es exactamente lo que se quiere observar.
 */
async function runChildMode(mode) {
	const guard = readGuard();
	startTracking();
	console.log(`# modo: ${mode}`);
	console.log("# hook: async_hooks activo antes de importar firebase");
	console.log(`# destino: ${guard.project} auth ${guard.auth.host}:${guard.auth.port} db ${guard.database.host}:${guard.database.port}`);
	try {
		await MODE_RUNNERS[mode](guard);
	} catch (error) {
		console.log(`# error del modo: ${firstLine(error)}`);
		process.exitCode = EXIT_DIAGNOSTIC_FAILURE;
	}
	// Un solo turno del bucle: async_hooks descarta los handles ya destruidos.
	await new Promise((resolve) => setImmediate(resolve));
	printSnapshot(mode);
	console.log("# salida: sin process.exit; si el proceso no termina, queda un handle referenced");
}

// ---------------------------------------------------------------------------
// Padre: un hijo por modo, plazo duro y salida natural
// ---------------------------------------------------------------------------

function runModeInChild(mode, guard) {
	const started = Date.now();
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [SELF, "--mode", mode], {
			env: childEnv(guard),
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let settled = false;
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});

		// El perro guardián vive en el padre: el hijo nunca crea este temporizador, así que
		// sus pilas de handles quedan intactas.
		const watchdog = setTimeout(() => {
			timedOut = true;
			console.log(`\n!! FAIL 124 - modo ${mode}: no terminó por sí solo en ${MODE_DEADLINE_MS} ms.`);
			console.log(`!! SIGTERM sólo al hijo ${child.pid ?? "(sin pid)"} de este diagnóstico; no hay force-exit ni kill general.`);
			child.kill("SIGTERM");
		}, MODE_DEADLINE_MS);

		const finish = (code, signal) => {
			if (settled) return;
			settled = true;
			clearTimeout(watchdog);
			resolve({ mode, code, signal, timedOut, stdout, stderr, elapsedMs: Date.now() - started });
		};
		child.on("error", (error) => {
			stderr += `# error de spawn: ${error.message}\n`;
			finish(null, null);
		});
		child.on("close", finish);
	});
}

function verdictOf(result) {
	if (result.timedOut) return "TIMEOUT 124 (el proceso no terminó solo)";
	if (result.signal) return `SEÑAL ${result.signal}`;
	if (result.code === 0) return "SALIDA NATURAL 0";
	return `SALIDA ${result.code}`;
}

async function runAllModes(guard) {
	console.log("Diagnóstico del ciclo de vida del lobby en vivo (sólo emulador; no es una prueba de seguridad).");
	console.log(describeGuard(guard));
	console.log("");
	const results = [];
	for (const mode of MODES) {
		const result = await runModeInChild(mode, guard);
		results.push(result);
		console.log(`\n==================== modo ${mode} ====================`);
		console.log(`--- stdout del hijo ---\n${result.stdout.trimEnd() || "(vacío)"}`);
		console.log(`--- stderr del hijo ---\n${result.stderr.trimEnd() || "(vacío)"}`);
		console.log(
			`--- resultado: timeout=${result.timedOut ? "sí" : "no"} exit=${result.code ?? "null"} ` +
				`señal=${result.signal ?? "ninguna"} duración=${result.elapsedMs} ms`,
		);
		console.log(`--- veredicto: ${verdictOf(result)}`);
	}

	console.log("\n==================== resumen ====================");
	for (const result of results) {
		const tag = BASELINE_MODES.includes(result.mode) ? "base" : "experimento";
		console.log(`  ${result.mode} (${tag}): ${verdictOf(result)}`);
	}
	const failedBaselines = results.filter(
		(result) => BASELINE_MODES.includes(result.mode) && (result.timedOut || result.signal || result.code !== 0),
	);
	const experiment = results.find((result) => result.mode === EXPERIMENT_MODE);
	console.log(
		`\nexperimento ${EXPERIMENT_MODE}: ${experiment ? verdictOf(experiment) : "(no corrido)"} ` +
			"(informativo: no cambia el código de salida y no se adopta en producción)",
	);
	if (failedBaselines.length > 0) {
		console.log(
			`hallazgo del diagnóstico: ${failedBaselines.length} de ${BASELINE_MODES.length} modos base no terminaron solos ` +
				"dentro del plazo. Esto NO es una prueba verde de la función: es la atribución pendiente.",
		);
		process.exitCode = EXIT_DIAGNOSTIC_FAILURE;
	} else {
		console.log("los modos base terminaron solos: la hipótesis del handle no se reprodujo en esta corrida.");
	}
}

// ---------------------------------------------------------------------------
// Argumentos
// ---------------------------------------------------------------------------

function printHelp() {
	console.log(
		[
			"Uso: node scripts/diagnose-live-lobby-lifecycle.mjs [--check | --dry-run | --help]",
			"     node scripts/diagnose-live-lobby-lifecycle.mjs --mode <" + MODES.join("|") + ">",
			"",
			"Diagnóstico de sólo lectura del ciclo de vida: qué handle queda referenced después de",
			"la limpieza (goOffline + deleteApp). Corre ÚNICAMENTE dentro de los emuladores:",
			`proyecto exacto ${LIVE_DEMO_PROJECT_ID}, auth 127.0.0.1:${LIVE_EMULATOR_PORTS.auth}, ` +
				`database 127.0.0.1:${LIVE_EMULATOR_PORTS.database},`,
			`namespace ${LIVE_DEMO_DATABASE_NAMESPACE}. Si el entorno no coincide, sale con 2 antes de`,
			"importar el SDK. Nunca usa Firebase real, credenciales ni configuración de producción.",
			"",
			"  --check    valida el entorno y muestra el destino; no importa el SDK ni toca la red",
			"  --dry-run  imprime los comandos y el plazo; no ejecuta nada ni se conecta",
			"  --mode     modo hijo (lo lanza el padre, un proceso aparte por modo)",
			"  --help     esta ayuda",
			"",
			`Cada modo corre en su propio proceso con un plazo duro de ${MODE_DEADLINE_MS} ms; al vencer se`,
			"informa FAIL 124 y se envía SIGTERM sólo a ese hijo. El diagnóstico nunca llama",
			"process.exit en el hijo ni hace unref de handles: si el proceso no termina, ese es el",
			"hallazgo.",
			"",
			`Códigos de salida: ${EXIT_OK} todo bien / ${EXIT_DIAGNOSTIC_FAILURE} algún modo base no terminó ` +
				`o falló (hallazgo, no aprobación) / ${EXIT_GUARD} entorno o uso incorrecto.`,
		].join("\n"),
	);
}

function printDryRun(guard) {
	const env = childEnv(guard);
	const relevant = [EMULATOR_ENV.auth, EMULATOR_ENV.database, "GCLOUD_PROJECT"].map((name) => `${name}=${env[name]}`);
	console.log("Diagnóstico del ciclo de vida del lobby en vivo - plan (no ejecuta nada):");
	console.log(describeGuard(guard));
	console.log("");
	console.log("comandos del diagnóstico (uno por modo, en secuencia):");
	for (const mode of MODES) {
		console.log(`  ${process.execPath} ${SELF} --mode ${mode}`);
	}
	console.log("");
	console.log(`entorno que recibe cada hijo (saneado del runner + destinos validados): ${relevant.join(" ")}`);
	console.log("cada hijo: plazo duro 6000 ms; al vencer FAIL 124 + SIGTERM sólo a ese hijo; sin force-exit.");
	console.log("");
	console.log("requisito: correr dentro de los emuladores locales, por ejemplo");
	console.log(
		`  (cd ${LIVE_DIR} && firebase emulators:exec --only auth,database --project ${LIVE_DEMO_PROJECT_ID} ` +
			`"node ${SELF}")`,
	);
}

function readArgs(argv) {
	const args = { mode: "", check: false, dryRun: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (value === "--check") args.check = true;
		else if (value === "--dry-run") args.dryRun = true;
		else if (value === "--help" || value === "-h") args.help = true;
		else if (value === "--mode") {
			const mode = argv[(index += 1)];
			if (!MODES.includes(mode)) throw new GuardError(`Modo desconocido: ${JSON.stringify(mode ?? "")}. Válidos: ${MODES.join(", ")}.`);
			args.mode = mode;
		} else throw new GuardError(`Argumento desconocido: ${value}`);
	}
	return args;
}

async function main() {
	let args;
	try {
		args = readArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`GUARD FAIL: ${error.message}`);
		printHelp();
		process.exitCode = EXIT_GUARD;
		return;
	}
	if (args.help) {
		printHelp();
		return;
	}

	let guard;
	try {
		guard = readGuard();
	} catch (error) {
		console.error(`GUARD FAIL: ${error.message}`);
		console.error("Este diagnóstico sólo corre dentro de los emuladores locales exactos; no se importó el SDK.");
		process.exitCode = EXIT_GUARD;
		return;
	}

	if (args.mode) {
		await runChildMode(args.mode);
		return;
	}
	if (args.check) {
		console.log("GUARD OK");
		console.log(describeGuard(guard));
		console.log("sdk importado: no");
		return;
	}
	if (args.dryRun) {
		printDryRun(guard);
		return;
	}
	await runAllModes(guard);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main().catch((error) => {
		console.error(`GUARD FAIL: ${error?.message ?? error}`);
		process.exitCode = EXIT_GUARD;
	});
}

export { MODE_DEADLINE_MS, MODES, BASELINE_MODES, EXPERIMENT_MODE, readGuard, childEnv };
