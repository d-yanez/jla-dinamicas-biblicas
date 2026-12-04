#!/usr/bin/env node
// Browser check for the local sopa board configurator.
//
//   JLA_BROWSER_CHANNEL=chrome node tests/sopa-live-browser.mjs
//
// Playwright is an optional developer tool, exactly like tests/browser-smoke.mjs: the
// application itself ships with zero dependencies. This suite starts its own finite
// static server, uses the installed Chrome by default (no download) and drives only the
// public interface: the home link, the ten labeled inputs, the difficulty radios, the
// variant chips, approval, reload and the classic game links.
//
// Environment:
//   JLA_BROWSER_CHANNEL=chrome     (default) installed Google Chrome
//   JLA_BROWSER_CHANNEL=chromium   Playwright's bundled Chromium, if installed
//
// This is browser emulation with a real Chrome build. It makes no claim about a real
// phone, Safari or assistive-technology stacks, and no multiplayer/Firebase behaviour
// exists yet: this route only prepares a local board.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ROUTE_HASH = "#/juego/sopa/multijugador";
const STORAGE_KEY = "jla.v2.sopa.liveSetup";
const ALLOWED_MEDIUM = new Set(["right", "down", "down-right", "down-left"]);

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".png": "image/png",
	".woff2": "font/woff2",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
};

let chromium;
try {
	({ chromium } = await import("playwright"));
} catch {
	console.error(
		"Playwright no está disponible. Es una herramienta de desarrollo opcional; instalala con: npm i -g playwright",
	);
	process.exitCode = 2;
	process.exit();
}

function startStaticServer() {
	const server = createServer(async (request, response) => {
		try {
			const url = new URL(request.url, "http://127.0.0.1");
			const requested = decodeURIComponent(url.pathname);
			const candidate = requested === "/" || requested === "" ? "/index.html" : requested;
			const filePath = normalize(join(ROOT, candidate));
			if (!filePath.startsWith(ROOT + sep) && filePath !== join(ROOT, "index.html")) {
				response.writeHead(403).end("Forbidden");
				return;
			}
			const body = await readFile(filePath);
			response.writeHead(200, { "content-type": MIME[extname(filePath)] ?? "application/octet-stream" });
			response.end(body);
		} catch {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("No encontrado");
		}
	});
	return new Promise((resolveServer) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			resolveServer({ server, baseUrl: `http://127.0.0.1:${port}` });
		});
	});
}

async function launchBrowser() {
	const chosen = (process.env.JLA_BROWSER_CHANNEL ?? "chrome").trim();
	const options = { args: ["--autoplay-policy=no-user-gesture-required"] };
	if (chosen !== "" && chosen !== "chromium" && chosen !== "none") options.channel = chosen;
	try {
		return await chromium.launch(options);
	} catch (error) {
		console.error(`No se pudo abrir el navegador (${chosen || "chromium"}): ${error.message}`);
		console.error(
			"Usá un Chrome instalado con `JLA_BROWSER_CHANNEL=chrome node tests/sopa-live-browser.mjs` o el Chromium de Playwright con `JLA_BROWSER_CHANNEL=chromium node tests/sopa-live-browser.mjs`.",
		);
		process.exitCode = 2;
		process.exit();
	}
}

const checks = [];
async function step(name, run) {
	await run();
	checks.push(name);
	console.log(`ok - ${name}`);
}

async function readStored(page) {
	return page.evaluate((key) => {
		const raw = localStorage.getItem(key);
		return raw === null ? null : JSON.parse(raw);
	}, STORAGE_KEY);
}

async function gridLetters(page) {
	return page.evaluate(() =>
		[...document.querySelectorAll(".live-setup__grid .sopa-grid__cell")].map((node) => node.textContent).join(""),
	);
}

async function assertNoPageOverflow(page, label) {
	const metrics = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth,
		bodyScrollWidth: document.body.scrollWidth,
	}));
	assert.ok(
		metrics.scrollWidth <= metrics.clientWidth + 1,
		`${label}: el documento no debe desbordar (scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth})`,
	);
	assert.ok(metrics.bodyScrollWidth <= metrics.clientWidth + 1, `${label}: body no debe desbordar`);
}

const { server, baseUrl } = await startStaticServer();
const browser = await launchBrowser();
const problems = [];
const externalRequests = [];

try {
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	context.setDefaultTimeout(8000);
	const page = await context.newPage();
	page.on("console", (message) => {
		if (message.type() === "error") problems.push(`console: ${message.text()}`);
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (!["127.0.0.1", "localhost"].includes(url.hostname)) externalRequests.push(request.url());
	});

	await step("la portada conserva los dos Jugar y suma solo el acceso local de la sopa", async () => {
		await page.goto(baseUrl);
		await page.getByRole("heading", { name: "JLA Dinámicas Bíblicas" }).waitFor();
		assert.equal(await page.locator(".game-card").count(), 2);
		assert.equal(await page.getByRole("link", { name: "Jugar", exact: true }).count(), 2, "los dos Jugar clásicos siguen");
		const sopaCard = page.locator(".game-card").filter({ hasText: "Sopa de letras" });
		assert.match(await sopaCard.textContent(), /Configurar tablero local/u);
		assert.match(await sopaCard.textContent(), /no conecta jugadores/u, "el aviso local es explícito");
		const palabrasCard = page.locator(".game-card").filter({ hasText: "Palabras desordenadas" });
		assert.equal(await palabrasCard.getByRole("link", { name: "Configurar tablero local" }).count(), 0, "el acceso es solo de la sopa");
	});

	await step("el acceso de la portada abre la ruta exacta de configuración local", async () => {
		await page.getByRole("link", { name: "Configurar tablero local" }).click();
		await page.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(new URL(page.url()).hash, ROUTE_HASH);
		assert.match(await page.locator(".live-setup__head").textContent(), /no crea salas/u);
		assert.equal(await page.locator(".panel--warning").count(), 0, "la pantalla no falla ni queda en blanco");
	});

	await step("hay diez campos editables con las palabras de S20 y el tope de 12 letras", async () => {
		assert.equal(await page.locator(".live-setup__word-input").count(), 10);
		const values = [];
		for (let index = 1; index <= 10; index += 1) {
			const input = page.getByLabel(`Palabra ${index}`, { exact: true });
			assert.equal(await input.isEditable(), true, `la palabra ${index} debe ser editable`);
			values.push(await input.inputValue());
		}
		assert.match(await page.locator(".live-setup__words .field__hint").first().textContent(), /hasta 12 letras/u, "la pantalla dice el tope de letras");
		assert.deepEqual(values, [
			"LUCAS",
			"ISAIAS",
			"GRACIA",
			"JUICIO",
			"URGENCIA",
			"COMA",
			"PREDICAR",
			"MENSAJE",
			"TIEMPO",
			"PAUSA",
		]);
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 0, "sin variantes todavía no hay cuadrícula");
		assert.equal(await page.getByRole("button", { name: /Generar 3 variantes/u }).isEnabled(), true);
	});

	await step("una palabra de trece letras se rechaza con un mensaje claro y no deja generar", async () => {
		await page.getByLabel("Palabra 10", { exact: true }).fill("ABCDEFGHIJKLM");
		const errors = page.locator(".live-setup__errors");
		await errors.waitFor();
		assert.match(await errors.textContent(), /La palabra 10 supera las 12 letras\./u, "el mensaje nombra el tope de 12 letras");
		assert.equal(await page.getByRole("button", { name: /Generar 3 variantes/u }).isDisabled(), true, "no se genera con una palabra que no entra");
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 0);
		await page.getByLabel("Palabra 10", { exact: true }).fill("PAUSA");
		assert.equal(await page.locator(".live-setup__errors li").count(), 0, "volver a una palabra válida limpia el error");
		assert.equal(await page.getByRole("button", { name: /Generar 3 variantes/u }).isEnabled(), true);
	});

	let customWord = "";
	await step("una palabra propia reemplaza a la de S20 y se normaliza sin tildes", async () => {
		customWord = "ESPERANZA";
		await page.getByLabel("Palabra 10", { exact: true }).fill(customWord);
		const hint = page.locator(".live-setup__word-row").nth(9).locator(".word-row__normalized");
		await hint.waitFor();
		assert.equal((await hint.textContent())?.trim(), customWord);
		assert.equal(await page.locator(".live-setup__errors li").count(), 0, "una palabra propia válida no reporta errores");
	});

	await step("la dificultad media declara sus direcciones con flechas y descarta variantes previas", async () => {
		const arrows = [await page.locator(".live-setup__level-arrows").nth(0).textContent()];
		arrows.push(await page.locator(".live-setup__level-arrows").nth(1).textContent());
		arrows.push(await page.locator(".live-setup__level-arrows").nth(2).textContent());
		assert.equal(arrows[0], "→ ↓", "fácil muestra solo derecha y abajo");
		assert.equal(arrows[1], "→ ↓ ↘ ↙", "medio agrega las diagonales hacia abajo");
		assert.equal(arrows[2], "→ ← ↓ ↑ ↘ ↙ ↗ ↖", "difícil muestra las ocho");
		await page.getByRole("radio", { name: /Medio/u }).check();
		assert.match(await page.locator(".live-setup__status").textContent(), /Nivel Medio/u);
	});

	await step("generar produce tres variantes distintas que respetan el nivel", async () => {
		await page.getByRole("button", { name: /Generar 3 variantes/u }).click();
		await page.getByRole("button", { name: /Variante 3/u }).waitFor();
		assert.equal(await page.locator(".variant-chip").count(), 3);
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 144);
		const record = await readStored(page);
		assert.equal(record?.words[9].text, customWord, "la palabra propia queda guardada");
		assert.equal(record?.size, 12, "S19: el tablero guardado es de 12 × 12");
		assert.equal(record?.wordCount, 10);
		assert.equal(record?.difficulty, "medio");
		assert.equal(record?.previews.length, 3);
		assert.equal(new Set(record.previews.map((variant) => variant.grid)).size, 3, "las tres cuadrículas son distintas");
		for (const variant of record.previews) {
			assert.equal(variant.placements.length, 10);
			for (const placement of variant.placements) {
				assert.ok(ALLOWED_MEDIUM.has(placement.direction), `dirección fuera del nivel medio: ${placement.direction}`);
			}
		}
	});

	let approvedGrid = "";
	let approvedId = "";
	await step("se elige una variante, se aprueba y queda guardado su tablero exacto", async () => {
		await page.getByRole("button", { name: /Variante 2/u }).click();
		await page.getByRole("button", { name: "Aprobar esta variante", exact: true }).click();
		await page.locator(".live-setup__variants").getByText("Tablero aprobado", { exact: true }).waitFor();
		assert.match(await page.locator(".variant-chip").nth(1).textContent(), /Aprobada/u);
		approvedGrid = await gridLetters(page);
		assert.equal(approvedGrid.length, 144, "doce filas de doce letras");
		const record = await readStored(page);
		approvedId = record?.previews[1].id;
		assert.equal(record?.approvedVariantId, approvedId);
		assert.equal(record?.selectedVariantId, approvedId);
		assert.match(await page.locator(".live-setup__frozen").textContent(), /No se regenera/u);
	});

	await step("recargar conserva el tablero aprobado sin regenerarlo", async () => {
		await page.reload();
		await page.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(await page.getByLabel("Palabra 10", { exact: true }).inputValue(), customWord);
		assert.equal(await page.getByRole("radio", { name: /Medio/u }).isChecked(), true);
		assert.equal(await page.locator(".variant-chip").count(), 3);
		assert.match(await page.locator(".variant-chip").nth(1).textContent(), /Aprobada/u);
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 144);
		assert.equal(await gridLetters(page), approvedGrid, "la cuadrícula leída es byte a byte la aprobada");
		const record = await readStored(page);
		assert.equal(record?.approvedVariantId, approvedId);
		assert.equal(record?.previews.length, 3, "no se generan variantes nuevas al volver");
	});

	await step("la solución muestra las diez coordenadas del tablero aprobado", async () => {
		await page.getByRole("button", { name: "Ver solución", exact: true }).click();
		await page.locator(".live-setup__grid .sopa-grid__cell--solved").first().waitFor();
		assert.equal(await page.locator(".solution-table tbody tr").count(), 10);
		await page.getByRole("button", { name: "Ocultar solución", exact: true }).click();
	});

	await step("con el tablero cargado no hay desborde en 390 px ni en 360 px", async () => {
		// Same page and same origin storage: resizing proves the real screen does not
		// overflow with a 144-cell grid already rendered.
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(150);
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 144);
		await assertNoPageOverflow(page, "390 px");
		for (let index = 1; index <= 10; index += 1) {
			assert.equal(await page.getByLabel(`Palabra ${index}`, { exact: true }).isVisible(), true, `la palabra ${index} debe verse en móvil`);
		}
		await page.setViewportSize({ width: 360, height: 844 });
		await page.waitForTimeout(150);
		await assertNoPageOverflow(page, "360 px");
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.waitForTimeout(150);
	});

	await step("vaciar una palabra falla de forma segura y no genera con datos viejos", async () => {
		await page.getByLabel("Palabra 1", { exact: true }).fill("");
		const errors = page.locator(".live-setup__errors");
		await errors.waitFor();
		assert.match(await errors.textContent(), /está vacía/u);
		assert.equal(await page.getByRole("button", { name: /Generar 3 variantes/u }).isDisabled(), true, "no se puede generar");
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 0, "la cuadrícula vieja ya no está");
		assert.equal(await page.locator(".live-setup__frozen").count(), 0, "la aprobación se retiró");
		const record = await readStored(page);
		assert.equal(record?.words[0].text, "", "la entrada del usuario se guarda tal cual");
		assert.equal(record?.previews.length, 0);
		assert.equal(record?.approvedVariantId, "");
		await page.reload();
		await page.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(await page.getByLabel("Palabra 1", { exact: true }).inputValue(), "", "el campo vacío no se pierde");
		assert.match(await page.locator(".live-setup__errors").textContent(), /está vacía/u);
		assert.equal(await page.locator(".live-setup__grid .sopa-grid__cell").count(), 0);
	});

	await step("un tablero guardado de 20 × 20 pide volver a aprobar sin romper la página", async () => {
		// Registro escrito por la versión anterior del configurador: 20 × 20, las palabras
		// viejas y una variante aprobada de 400 celdas.
		const { generateVariant } = await import("../src/core/sopa.js");
		const oldWords = ["FE", "CRUZ", "PODER", "CRISTO", "GRACIA", "PECADO", "JUSTICIA", "EVANGELIO", "SALVACIÓN", "RECONCILIACIÓN"]
			.map((text, index) => ({ id: `sopa-live-${index + 1}`, text }));
		const previews = [0, 1, 2].map((index) => generateVariant({ words: oldWords, seed: `viejo-20-${index}` }).variant);
		const staleRecord = {
			version: 1,
			size: 20,
			wordCount: 10,
			difficulty: "facil",
			words: oldWords,
			previews,
			selectedVariantId: previews[0].id,
			approvedVariantId: previews[0].id,
			savedAt: new Date().toISOString(),
		};
		assert.equal(staleRecord.previews[0].grid.length, 400, "el registro viejo trae un tablero de 400 celdas");
		const staleContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
		staleContext.setDefaultTimeout(8000);
		await staleContext.addInitScript(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), { key: STORAGE_KEY, record: staleRecord });
		const stale = await staleContext.newPage();
		try {
			stale.on("pageerror", (error) => problems.push(`pageerror tablero viejo: ${error.message}`));
			await stale.goto(`${baseUrl}/${ROUTE_HASH}`);
			await stale.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
			assert.equal(await stale.locator(".panel--warning").count(), 0, "la pantalla no falla ni queda en blanco");
			assert.equal(await stale.locator(".live-setup__word-input").count(), 10, "las diez palabras siguen a la vista");
			assert.match(await stale.locator(".live-setup__messages").textContent(), /20 × 20[^]*12 × 12/u, "el aviso explica el cambio de tamaño");
			assert.equal(await stale.locator(".live-setup__grid .sopa-grid__cell").count(), 0, "no se muestra el tablero de 20 × 20");
			assert.equal(await stale.locator(".live-setup__frozen").count(), 0, "no queda una aprobación vieja");
			assert.equal(await stale.getByRole("button", { name: "Aprobar esta variante", exact: true }).count(), 0, "sin variantes no hay nada que aprobar");
			// Las palabras viejas se conservan tal cual: RECONCILIACIÓN ya no entra en 12 letras.
			assert.equal(await stale.getByLabel("Palabra 10", { exact: true }).inputValue(), "RECONCILIACIÓN", "el texto escrito no se pierde");
			assert.match(await stale.locator(".live-setup__errors").textContent(), /La palabra 10 supera las 12 letras\./u);
			assert.equal(await stale.getByRole("button", { name: /Generar 3 variantes/u }).isDisabled(), true, "primero hay que corregir la palabra que no entra");
			await stale.getByLabel("Palabra 10", { exact: true }).fill("PAUSA");
			assert.equal(await stale.locator(".live-setup__errors li").count(), 0, "con una palabra que entra no hay errores");
			assert.equal(await stale.getByRole("button", { name: /Generar 3 variantes/u }).isEnabled(), true, "se puede generar el tablero nuevo");
			await stale.getByRole("button", { name: /Generar 3 variantes/u }).click();
			await stale.locator(".live-setup__grid .sopa-grid__cell").first().waitFor();
			assert.equal(await stale.locator(".live-setup__grid .sopa-grid__cell").count(), 144, "el tablero nuevo es de 12 × 12");
			const rewritten = await stale.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
			assert.equal(rewritten.size, 12, "al generar se reescribe con el tamaño nuevo");
			assert.equal(rewritten.approvedVariantId, "", "todavía no hay aprobación");
		} finally {
			await staleContext.close();
		}
	});

	await step("si el navegador rechaza el guardado, la aprobación se muestra como solo de esta pantalla", async () => {
		// A key-specific write failure: the board may stay approved in memory, but the
		// panel must never claim it was saved or that it survives a reload.
		const blockedContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
		blockedContext.setDefaultTimeout(8000);
		await blockedContext.addInitScript((storageKey) => {
			const original = Storage.prototype.setItem;
			Storage.prototype.setItem = function (name, value) {
				if (name === storageKey) throw new DOMException("denied", "QuotaExceededError");
				return original.call(this, name, value);
			};
		}, STORAGE_KEY);
		const blocked = await blockedContext.newPage();
		try {
			blocked.on("pageerror", (error) => problems.push(`pageerror sin guardado: ${error.message}`));
			await blocked.goto(`${baseUrl}/${ROUTE_HASH}`);
			await blocked.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
			await blocked.getByLabel("Palabra 1", { exact: true }).fill("AMOR");
			await blocked.getByRole("button", { name: /Generar 3 variantes/u }).click();
			await blocked.getByRole("button", { name: "Aprobar esta variante", exact: true }).click();
			assert.equal(await blocked.getByLabel("Palabra 1", { exact: true }).inputValue(), "AMOR", "la entrada no se pierde");
			assert.match(await blocked.locator(".live-setup__status").textContent(), /^No se guardó: El navegador rechazó el guardado\./u);
			assert.equal(await blocked.locator(".live-setup__grid .sopa-grid__cell").count(), 144, "el tablero sigue a la vista");
			assert.match(await blocked.locator(".variant-chip").nth(0).textContent(), /Aprobada/u, "la aprobación en memoria se conserva");
			assert.equal(await blocked.evaluate((key) => localStorage.getItem(key), STORAGE_KEY), null, "no se escribió nada");
			const frozen = blocked.locator(".live-setup__frozen");
			await frozen.waitFor();
			const frozenText = await frozen.textContent();
			assert.doesNotMatch(frozenText, /aprobado y guardado/iu, "no puede afirmar que se guardó");
			assert.match(frozenText, /esta pantalla|no se guardó|no se pudo guardar/iu, "debe distinguir aprobado aquí de persistido");
			assert.match(await blocked.locator(".live-setup__variants").textContent(), /en esta pantalla/u);
		} finally {
			await blockedContext.close();
		}
	});

	await step("la versión clásica sigue disponible desde la portada", async () => {
		await page.getByRole("link", { name: "Volver al inicio" }).click();
		await page.getByRole("heading", { name: "JLA Dinámicas Bíblicas" }).waitFor();
		assert.equal(await page.getByRole("link", { name: "Jugar", exact: true }).count(), 2);
		await page.locator(".game-card").filter({ hasText: "Sopa de letras" }).getByRole("link", { name: "Jugar", exact: true }).click();
		await page.waitForFunction(() => location.hash === "#/juego/sopa");
		assert.equal(await page.locator(".panel--warning").count(), 0, "la ruta clásica no falla");
	});

	await step("no hay errores de página ni pedidos externos", async () => {
		assert.deepEqual(problems, []);
		assert.deepEqual(externalRequests, []);
	});
} finally {
	await browser.close();
	await new Promise((resolveClose) => server.close(resolveClose));
}

console.log(`\n${checks.length} verificaciones de navegador correctas`);
