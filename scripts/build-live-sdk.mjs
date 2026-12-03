#!/usr/bin/env node
// Empaqueta el SDK del lobby en vivo en archivos locales versionados.
//
// - `src/vendor/jla-live-firebase.js`: App + Auth + Database en un solo ESM.
// - `src/vendor/jla-live-qr.js`: generador de QR y lector de QR, en otro archivo.
// - `src/vendor/jla-live-sdk.manifest.json`: pines exactos, tamaños y hashes.
//
// Nada de CDN y nada de red en tiempo de ejecución: la app clásica sigue sin build. Los
// archivos generados se commitean; `--check` falla si quedaron desactualizados.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(ROOT, "src", "vendor");
const MANIFEST_PATH = join(OUT_DIR, "jla-live-sdk.manifest.json");
const MANIFEST_GENERATOR = 1;

const BUNDLES = Object.freeze([
	{
		file: "jla-live-firebase.js",
		label: "firebase-app-auth-database",
		entry: [
			'import * as app from "firebase/app";',
			'import * as auth from "firebase/auth";',
			'import * as database from "firebase/database";',
			"export { app, auth, database };",
		].join("\n"),
		pins: ["firebase"],
	},
	{
		file: "jla-live-qr.js",
		label: "qr-encode-decode",
		entry: ['import * as qrcode from "qrcode";', 'import jsQR from "jsqr";', "export { qrcode, jsQR };"].join("\n"),
		pins: ["qrcode", "jsqr"],
	},
]);

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`No se pudo leer JSON válido en ${path}: ${error.message}`, { cause: error });
	}
}

function installedVersion(name) {
	const manifest = join(ROOT, "node_modules", name, "package.json");
	if (!existsSync(manifest)) {
		throw new Error(`Falta ${name} en node_modules. Instalá las dependencias exactas antes de empaquetar.`);
	}
	return readJson(manifest).version;
}

function sha256(text) {
	return createHash("sha256").update(text).digest("hex");
}

async function bundle(definition, pins) {
	const result = await build({
		absWorkingDir: ROOT,
		stdin: { contents: definition.entry, resolveDir: ROOT, sourcefile: `${definition.label}.entry.js`, loader: "js" },
		bundle: true,
		format: "esm",
		platform: "browser",
		target: ["es2020"],
		minify: true,
		legalComments: "none",
		write: false,
		logLevel: "silent",
	});
	const output = result.outputFiles?.[0];
	if (!output) throw new Error(`esbuild no generó salida para ${definition.file}.`);
	const banner = [
		"// Archivo generado por scripts/build-live-sdk.mjs: no editar a mano.",
		`// ${definition.label} · ${Object.entries(pins).map(([name, version]) => `${name}@${version}`).join(" + ")}`,
		"// Se carga sólo desde el lobby en vivo, con import() dinámico. Sin CDN.",
		"",
	].join("\n");
	return `${banner}${output.text}`;
}

function verifyPins(pkg) {
	const dev = pkg.devDependencies ?? {};
	const problems = [];
	const versions = {};
	for (const definition of BUNDLES) {
		for (const name of definition.pins) {
			const pinned = dev[name];
			if (!pinned || !/^\d+\.\d+\.\d+$/u.test(pinned)) {
				problems.push(`${name} no está fijado con versión exacta en devDependencies.`);
				continue;
			}
			const installed = installedVersion(name);
			if (installed !== pinned) problems.push(`${name} instalado (${installed}) no coincide con el pin (${pinned}).`);
			versions[name] = pinned;
		}
	}
	if (problems.length > 0) throw new Error(`Pines inválidos:\n- ${problems.join("\n- ")}`);
	return versions;
}

async function main() {
	const check = process.argv.includes("--check");
	const pkg = readJson(join(ROOT, "package.json"));
	const versions = verifyPins(pkg);
	if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });

	const manifest = {
		generatedBy: "scripts/build-live-sdk.mjs",
		generatorVersion: MANIFEST_GENERATOR,
		note: "Artefactos locales del lobby en vivo. La app clásica no los usa ni los necesita.",
		bundles: {},
	};
	const stale = [];
	for (const definition of BUNDLES) {
		const pins = Object.fromEntries(definition.pins.map((name) => [name, versions[name]]));
		const text = await bundle(definition, pins);
		const target = join(OUT_DIR, definition.file);
		const current = existsSync(target) ? readFileSync(target, "utf8") : "";
		if (current !== text) {
			stale.push(definition.file);
			if (!check) writeFileSync(target, text, "utf8");
		}
		manifest.bundles[definition.file] = {
			label: definition.label,
			dependencies: pins,
			bytes: Buffer.byteLength(text, "utf8"),
			sha256: sha256(text),
		};
	}

	const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
	const currentManifest = existsSync(MANIFEST_PATH) ? readFileSync(MANIFEST_PATH, "utf8") : "";
	if (currentManifest !== manifestText) {
		stale.push("jla-live-sdk.manifest.json");
		if (!check) writeFileSync(MANIFEST_PATH, manifestText, "utf8");
	}

	if (check) {
		if (stale.length > 0) {
			console.error(`Los bundles locales están desactualizados: ${stale.join(", ")}. Corré npm run build:live-sdk.`);
			process.exit(1);
		}
		console.log("Bundles locales del lobby al día.");
		return;
	}
	console.log(`Bundles locales generados: ${Object.keys(manifest.bundles).join(", ")}${stale.length > 0 ? "" : " (sin cambios)"}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	main().catch((error) => {
		console.error(`No se pudo empaquetar el SDK del lobby: ${error.message}`);
		process.exit(1);
	});
}
