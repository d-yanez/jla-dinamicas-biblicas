#!/usr/bin/env node
// Public browser proof for anonymous identity recovery. No UI implementation or cloud access.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PROJECT = "demo-jla-live-lobby";
const args = process.argv.slice(2);
let server;
let browser;
let page;

function guard() {
	assert.equal(process.env.GCLOUD_PROJECT, PROJECT, "Se requiere el proyecto demo exacto.");
	assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9299", "Auth debe ser el emulador loopback fijo.");
	assert.equal(process.env.FIREBASE_DATABASE_EMULATOR_HOST, "127.0.0.1:9200", "Database debe ser el emulador loopback fijo.");
}

async function startServer() {
	server = createServer(async (request, response) => {
		try {
			const pathname = new URL(request.url, "http://127.0.0.1").pathname;
			if (pathname === "/probe") {
				response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
				response.end("<!doctype html><html lang=es><meta charset=utf-8><title>Prueba local de identidad</title><body>Prueba local de identidad</body></html>");
				return;
			}
			const decoded = decodeURIComponent(pathname);
			const path = resolve(ROOT, `.${decoded}`);
			if (!decoded.startsWith("/src/") || decoded.split("/").some((part) => part.startsWith(".")) ||
				!path.startsWith(resolve(ROOT, "src") + sep) || extname(path) !== ".js") {
				response.writeHead(403).end("Forbidden");
				return;
			}
			response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
			response.end(await readFile(path));
		} catch {
			response.writeHead(404).end("Not found");
		}
	});
	await new Promise((done, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", done);
	});
	return `http://127.0.0.1:${server.address().port}`;
}

async function signIn() {
	return page.evaluate(async (projectId) => {
		const { createLiveClient } = await import("/src/live/lobby/index.js");
		window.probeClient = await createLiveClient({ mode: "emulator", hostname: location.hostname, projectId, role: "player" });
		await window.probeClient.signInPlayer();
		return window.probeClient.uid();
	}, PROJECT);
}

async function run() {
	if (args.includes("--help")) {
		console.log("Uso: node tests/live-lobby/browser-probe.mjs [--check]\nRequiere emuladores demo Auth9299/DB9200; --check valida el entorno sin importar el SDK ni abrir el navegador.");
		return;
	}
	if (args.some((arg) => arg !== "--check")) throw new Error("Opción desconocida.");
	try { guard(); } catch (error) {
		process.exitCode = 2;
		throw error;
	}
	if (args.includes("--check")) {
		console.log("GUARD OK; navegador y SDK no iniciados.");
		return;
	}
	const { chromium } = await import("playwright");
	const origin = await startServer();
	const channel = (process.env.JLA_BROWSER_CHANNEL ?? "chrome").trim();
	browser = await chromium.launch(channel && channel !== "chromium" ? { channel } : {});
	const context = await browser.newContext();
	context.setDefaultTimeout(10_000);
	const blockedRequests = [];
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		const allowed = url.hostname === "127.0.0.1" &&
			[url.port === new URL(origin).port, url.port === "9299", url.port === "9200"].some(Boolean);
		if (!allowed) {
			blockedRequests.push("non-allowlisted request");
			await route.abort();
		} else await route.continue();
	});
	page = await context.newPage();
	await page.goto(`${origin}/probe`);
	const firstUid = await signIn();
	assert.ok(typeof firstUid === "string" && firstUid.length > 0, "La primera sesión debe tener identidad.");
	console.log("ok - sesión anónima inicial mediante API pública y SDK local");
	await page.evaluate(() => window.probeClient.dispose());
	await page.reload();
	const secondUid = await signIn();
	assert.equal(blockedRequests.length, 0, "No se permite tráfico fuera del destino local.");
	assert.ok(firstUid === secondUid, "La identidad anónima debe ser la misma al recargar en el mismo origen y contexto.");
	console.log("ok - identidad anónima conservada al recargar; 2/2 comprobaciones");
}

try {
	await run();
} catch (error) {
	console.error(`FAIL - ${error.message}`);
	process.exitCode ||= 1;
} finally {
	try {
		if (page && !page.isClosed()) await page.evaluate(() => window.probeClient?.dispose());
	} catch (error) {
		console.error(`FAIL cleanup - ${error.message}`);
		process.exitCode ||= 1;
	}
	try { await browser?.close(); } catch (error) {
		console.error(`FAIL browser cleanup - ${error.message}`);
		process.exitCode ||= 1;
	}
	if (server) {
		server.closeAllConnections();
		await new Promise((done, reject) => server.close((error) => error ? reject(error) : done())).catch((error) => {
			console.error(`FAIL server cleanup - ${error.message}`);
			process.exitCode ||= 1;
		});
	}
}
