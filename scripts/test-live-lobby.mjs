#!/usr/bin/env node
// Ejecuta la suite del lobby en vivo contra los emuladores locales de Auth y Database.
//
// - Reutiliza el Firebase CLI 14.27 que ya está en `firebase/spark-proof` (o el del
//   proyecto, si está instalado). No instala nada, no usa npx y no cae a producción.
// - Sólo levanta `auth` y `database` en los puertos documentados (9299 / 9200 / 9400) del
//   proyecto demo `demo-jla-live-lobby`.
// - Los cinco archivos comparten el mismo namespace de base de datos y cada uno limpia la
//   base antes de cada prueba, así que se ejecutan **de a uno** (`--test-concurrency=1`).
//   En paralelo se pisarían la lista blanca y las salas entre archivos.
// - Cada prueba tiene un límite finito (`--test-timeout`). Al vencer, la prueba FALLA: no
//   se salta, no se reintenta y no se convierte en éxito.
// - Antes de arrancar se comprueba que los puertos estén libres. Si un puerto está tomado,
//   el script se detiene y lo informa; nunca mata procesos ni cambia de puerto.
// - Esta suite NO forma parte de `npm test`: no arranca emuladores ni toca la red.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { connect } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIVE_DIR = join(ROOT, "firebase", "live");
const PROJECT_ID = "demo-jla-live-lobby";
const PORTS = Object.freeze({ auth: 9299, database: 9200, hub: 9400 });
const DEFAULT_TEST_TIMEOUT_MS = 90_000;
const PORT_PROBE_TIMEOUT_MS = 400;

// El CLI se busca en rutas conocidas; nunca se descarga ni se ejecuta `npx`.
const CLI_CANDIDATES = [
	join(ROOT, "firebase", "spark-proof", "node_modules", ".bin", "firebase"),
	join(ROOT, "node_modules", ".bin", "firebase"),
];

// Variables que nunca deben viajar al CLI ni a las pruebas: credenciales y proyecto real.
const STRIPPED_ENV = [
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GOOGLE_CLOUD_PROJECT",
	"GCLOUD_PROJECT",
	"FIREBASE_TOKEN",
	"FIREBASE_CONFIG",
	"FIREBASE_PROJECT",
	"FIREBASE_DATABASE_EMULATOR_HOST",
	"FIREBASE_AUTH_EMULATOR_HOST",
	"FIREBASE_EMULATOR_HUB",
];

function fail(message) {
	console.error(`\n✖ ${message}\n`);
	process.exit(1);
}

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		fail(`No se pudo leer ${path}: ${error.message}`);
	}
}

/**
 * Proyecto declarado por el entorno, sin adivinar: sólo el `projectId` exacto de
 * `FIREBASE_CONFIG` o el valor completo de `GCLOUD_PROJECT` / `FIREBASE_PROJECT`.
 * Nunca se acepta un prefijo `demo-` ni una coincidencia parcial.
 */
export function readProjectId(env = process.env) {
	if (typeof env.FIREBASE_CONFIG === "string" && env.FIREBASE_CONFIG.trim().length > 0) {
		let parsed;
		try {
			parsed = JSON.parse(env.FIREBASE_CONFIG);
		} catch (error) {
			throw new Error(`FIREBASE_CONFIG no es JSON válido: ${error.message}`, { cause: error });
		}
		if (typeof parsed?.projectId !== "string" || parsed.projectId.length === 0) return "";
		return parsed.projectId;
	}
	const fromCloud = typeof env.GCLOUD_PROJECT === "string" ? env.GCLOUD_PROJECT : "";
	const fromFirebase = typeof env.FIREBASE_PROJECT === "string" ? env.FIREBASE_PROJECT : "";
	return fromCloud || fromFirebase;
}

/** Exige el proyecto demo exacto antes de inicializar cualquier SDK. */
export function assertExactDemoProject(env = process.env) {
	const projectId = readProjectId(env);
	if (projectId !== PROJECT_ID) {
		throw new Error(
			`El entorno apunta al proyecto ${JSON.stringify(projectId || "(sin proyecto)")} y esta suite sólo corre en ${PROJECT_ID}.`,
		);
	}
	return projectId;
}

/** Comando de pruebas: archivos secuenciales, límite finito y salida TAP atribuible. */
export function composeTestCommand(testGlob, { timeoutMs = DEFAULT_TEST_TIMEOUT_MS } = {}) {
	if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
		throw new TypeError("El límite por prueba debe ser un entero positivo en milisegundos.");
	}
	return [
		"node",
		"--test",
		`--test-concurrency=1`,
		`--test-timeout=${timeoutMs}`,
		"--test-reporter=tap",
		JSON.stringify(testGlob),
	].join(" ");
}

/** Entorno del CLI: sin credenciales ni proyecto heredado, sin tocar el resto. */
export function buildChildEnv(env = process.env) {
	const next = { ...env };
	for (const name of STRIPPED_ENV) delete next[name];
	return next;
}

function findCli() {
	for (const candidate of CLI_CANDIDATES) {
		if (existsSync(candidate)) return candidate;
	}
	fail(
		`No encontramos el Firebase CLI local. Buscado en:\n- ${CLI_CANDIDATES.join("\n- ")}\n` +
			"Instalá el CLI del proof local o copiá su carpeta; este script no lo descarga ni usa npx.",
	);
}

function assertLoopbackConfig() {
	const configPath = join(LIVE_DIR, "firebase.json");
	if (!existsSync(configPath)) fail(`Falta ${configPath}.`);
	const config = readJson(configPath);
	const emulators = config.emulators ?? {};
	for (const [name, expected] of [
		["auth", PORTS.auth],
		["database", PORTS.database],
		["hub", PORTS.hub],
	]) {
		const entry = emulators[name];
		if (!entry || entry.host !== "127.0.0.1" || entry.port !== expected) {
			fail(`El emulador ${name} debe escuchar en 127.0.0.1:${expected} (revisá firebase/live/firebase.json).`);
		}
	}
	if (config.database?.rules !== "database.rules.json") fail("firebase/live/firebase.json debe apuntar a database.rules.json.");
	if (emulators.singleProjectMode !== true) fail("firebase/live/firebase.json debe usar singleProjectMode: true.");
}

function probePort(port) {
	return new Promise((resolve) => {
		const socket = connect({ host: "127.0.0.1", port });
		const done = (busy) => {
			socket.removeAllListeners();
			socket.destroy();
			resolve(busy);
		};
		socket.setTimeout(PORT_PROBE_TIMEOUT_MS, () => done(false));
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});
}

/** Detecta puertos ocupados y se detiene: no mata procesos ni reasigna puertos. */
async function assertPortsFree() {
	const busy = [];
	for (const [name, port] of Object.entries(PORTS)) {
		if (await probePort(port)) busy.push(`${name}:${port}`);
	}
	if (busy.length > 0) {
		fail(
			`Los puertos del emulador ya están ocupados (${busy.join(", ")}). ` +
				"Puede quedar un emulador de una corrida anterior: identificá el proceso y cerralo vos antes de reintentar. " +
				"Este script no mata procesos ni cambia de puerto.",
		);
	}
}

function readArgs(argv) {
	const args = { start: false, dryRun: false, timeoutMs: DEFAULT_TEST_TIMEOUT_MS };
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (value === "--start") args.start = true;
		else if (value === "--dry-run") args.dryRun = true;
		else if (value === "--test-timeout") {
			const parsed = Number(argv[(index += 1)]);
			if (!Number.isInteger(parsed) || parsed <= 0) fail("--test-timeout necesita milisegundos enteros positivos.");
			args.timeoutMs = parsed;
		} else if (value === "--help" || value === "-h") args.help = true;
		else fail(`Argumento desconocido: ${value}`);
	}
	return args;
}

async function main() {
	const args = readArgs(process.argv.slice(2));
	if (args.help) {
		console.log(
			"Uso: node scripts/test-live-lobby.mjs [--start] [--dry-run] [--test-timeout <ms>]\n" +
				"  --start        levanta los emuladores demo (auth 9299, database 9200, hub 9400)\n" +
				"  --dry-run      imprime el comando exacto y no ejecuta nada\n" +
				`  --test-timeout límite por prueba en ms (por defecto ${DEFAULT_TEST_TIMEOUT_MS}; vencer = FALLAR)\n` +
				"Sólo loopback y proyecto demo-jla-live-lobby. Nunca Firebase real.",
		);
		return;
	}
	const cli = findCli();
	assertLoopbackConfig();
	const testGlob = join(ROOT, "tests", "live-lobby", "*.test.mjs");
	if (!args.start && !existsSync(join(ROOT, "tests", "live-lobby"))) fail("No existe tests/live-lobby.");

	const inner = composeTestCommand(testGlob, { timeoutMs: args.timeoutMs });
	const cliArgs = args.start
		? ["emulators:start", "--only", "auth,database", "--project", PROJECT_ID]
		: ["emulators:exec", "--only", "auth,database", "--project", PROJECT_ID, inner];
	const commandLine = `${cli} ${cliArgs.map((argument) => (argument.includes(" ") ? JSON.stringify(argument) : argument)).join(" ")}`;

	if (args.dryRun) {
		console.log(`cwd: ${LIVE_DIR}`);
		console.log(commandLine);
		console.log(`inner: ${inner}`);
		return;
	}

	await assertPortsFree();
	console.log(`▶ ${commandLine}\n  (cwd: ${LIVE_DIR})`);
	const result = spawnSync(cli, cliArgs, { cwd: LIVE_DIR, stdio: "inherit", env: buildChildEnv() });
	if (result.error) fail(`No se pudo ejecutar el Firebase CLI: ${result.error.message}`);
	if (result.signal) fail(`El Firebase CLI terminó por señal ${result.signal}.`);
	process.exit(result.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main().catch((error) => fail(error.message));
}

export { DEFAULT_TEST_TIMEOUT_MS, LIVE_DIR, PORTS, PROJECT_ID };
