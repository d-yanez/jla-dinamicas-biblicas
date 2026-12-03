#!/usr/bin/env node
// Habilita un administrador del lobby en el emulador local (nunca en la nube).
//
// El administrador necesita dos cosas: identidad de Google y estar en la lista blanca
// `allowlist/<uid>`. Esa lista sólo la escribe el *dueño* del emulador (bypass de reglas,
// `Authorization: Bearer owner`), exactamente como lo haría una persona al habilitar su
// UID real. Este script no usa cuentas de servicio, tokens reales, gcloud ni el proyecto
// de producción: se niega a correr sin entorno de emulador loopback.
//
// Uso:
//   node scripts/seed-live-lobby-emulators.mjs                 # firma el host demo y lo habilita
//   node scripts/seed-live-lobby-emulators.mjs --uid <uid>      # habilita un UID concreto
//   node scripts/seed-live-lobby-emulators.mjs --print          # sólo muestra el UID
//   node scripts/seed-live-lobby-emulators.mjs --subject <sub>  # identidad Google demo estable
//
// Requiere los emuladores arriba: `npm run emulators:live-lobby` (o `npm run test:live-lobby`).

import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PROJECT_ID = "demo-jla-live-lobby";
export const DATABASE_NAMESPACE = `${PROJECT_ID}-default-rtdb`;
export const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "localhost", "::1", "[::1]"]);
const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function fail(message) {
	console.error(`\n✖ ${message}\n`);
	process.exit(1);
}

export function isLoopback(host) {
	return typeof host === "string" && LOOPBACK_HOSTS.includes(host.toLowerCase());
}

function parseEmulatorHost(raw, name) {
	const [host, portText] = String(raw ?? "").split(":");
	const port = Number(portText);
	if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`${name} no es un host:puerto válido (${JSON.stringify(raw)}).`);
	}
	if (!isLoopback(host)) throw new Error(`${name} debe ser loopback (${host} no lo es).`);
	return { host, port };
}

/** Exige el entorno de emulador que `firebase emulators:exec` exporta. */
export function requireEmulatorHosts(env = process.env) {
	const missing = ["FIREBASE_DATABASE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"].filter((name) => !env[name]);
	if (missing.length > 0) {
		throw new Error(
			`Faltan ${missing.join(", ")}. Este script sólo corre con los emuladores locales arriba ` +
				"(npm run emulators:live-lobby) y nunca contra Firebase real.",
		);
	}
	return {
		database: parseEmulatorHost(env.FIREBASE_DATABASE_EMULATOR_HOST, "FIREBASE_DATABASE_EMULATOR_HOST"),
		auth: parseEmulatorHost(env.FIREBASE_AUTH_EMULATOR_HOST, "FIREBASE_AUTH_EMULATOR_HOST"),
	};
}

export function assertUid(uid) {
	if (typeof uid !== "string" || !UID_PATTERN.test(uid)) throw new Error("El UID del administrador no es válido.");
	return uid;
}

/**
 * Escritura con bypass del dueño del emulador (reglas desactivadas a propósito). Es la
 * única vía para sembrar la lista blanca: la app y las reglas nunca permiten que un
 * cliente se agregue a sí mismo.
 */
export async function ownerSet(path, value, { database }) {
	const cleanPath = String(path)
		.split("/")
		.filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
	if (cleanPath.length === 0) throw new Error("La ruta del sembrado está vacía.");
	const url = `http://${database.host}:${database.port}/${cleanPath.join("/")}.json?ns=${DATABASE_NAMESPACE}`;
	const response = await fetch(url, {
		method: "PUT",
		headers: { "content-type": "application/json", authorization: "Bearer owner" },
		body: JSON.stringify(value ?? null),
	});
	if (!response.ok) {
		throw new Error(`El bypass del emulador rechazó la escritura (${response.status}): ${await response.text()}`);
	}
	return response.json();
}

export async function seedAllowlist(uid, options) {
	assertUid(uid);
	await ownerSet(`allowlist/${uid}`, true, options);
	return { uid, allowlisted: true, project: PROJECT_ID, namespace: DATABASE_NAMESPACE };
}

/** Firma como administrador demo en el emulador de Auth y devuelve su UID estable. */
export async function signInDemoHost({ subject = "jla-demo-host", auth: authHost }) {
	const require = createRequire(new URL("../package.json", import.meta.url));
	const { initializeApp, deleteApp } = require("firebase/app");
	const {
		initializeAuth,
		connectAuthEmulator,
		inMemoryPersistence,
		signInWithCredential,
		GoogleAuthProvider,
	} = require("firebase/auth");
	const { buildDemoGoogleIdToken } = await import("../src/live/lobby/client.js");
	const app = initializeApp(
		{
			apiKey: `${PROJECT_ID}-api-key`,
			authDomain: `${PROJECT_ID}.firebaseapp.com`,
			projectId: PROJECT_ID,
		},
		`seed-live-lobby-${Date.now()}`,
	);
	const auth = initializeAuth(app, { persistence: inMemoryPersistence });
	connectAuthEmulator(auth, `http://${authHost.host}:${authHost.port}`, { disableWarnings: true });
	try {
		const token = buildDemoGoogleIdToken({ subject, apiKey: `${PROJECT_ID}-api-key` });
		const credential = GoogleAuthProvider.credential(token, "demo-access-token");
		const result = await signInWithCredential(auth, credential);
		return { uid: result.user.uid, subject, provider: "google.com" };
	} finally {
		await deleteApp(app);
	}
}

function readArgs(argv) {
	const args = { subject: "jla-demo-host", uid: "", print: false };
	for (let index = 0; index < argv.length; index += 1) {
		const value = argv[index];
		if (value === "--print") args.print = true;
		else if (value === "--uid") args.uid = argv[(index += 1)] ?? "";
		else if (value === "--subject") args.subject = argv[(index += 1)] ?? args.subject;
		else if (value === "--help" || value === "-h") args.help = true;
		else throw new Error(`Argumento desconocido: ${value}`);
	}
	return args;
}

async function main() {
	let args;
	try {
		args = readArgs(process.argv.slice(2));
	} catch (error) {
		fail(error.message);
	}
	if (args.help) {
		console.log(
			"Uso: node scripts/seed-live-lobby-emulators.mjs [--uid <uid>] [--subject <sub>] [--print]\n" +
				"Requiere los emuladores locales de demo-jla-live-lobby arriba. Nunca toca Firebase real.",
		);
		return;
	}
	let hosts;
	try {
		hosts = requireEmulatorHosts();
	} catch (error) {
		fail(error.message);
	}
	try {
		let uid = args.uid;
		if (uid.length === 0) {
			const signed = await signInDemoHost({ subject: args.subject, auth: hosts.auth });
			uid = signed.uid;
		}
		if (args.print) {
			console.log(JSON.stringify({ uid, project: PROJECT_ID, namespace: DATABASE_NAMESPACE, written: false }, null, 2));
			return;
		}
		const result = await seedAllowlist(uid, { database: hosts.database });
		console.log(JSON.stringify(result, null, 2));
	} catch (error) {
		fail(error.message);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main();
}
