#!/usr/bin/env node
// Interaction checks for the local JLA live mobile prototype.
//
//   node tests/live-mobile/browser.mjs
//
// Playwright is an optional developer tool, exactly like tests/browser-smoke.mjs: the
// application ships with zero dependencies. This suite starts its own finite static
// server, uses Playwright's Chrome channel by default (a Chrome install is enough, no
// download) and drives only the public interface of
// design/jla-live-mobile/01-participant.html: roles, labels, real pointer/touch events
// and rendered styles. It never reads prototype internals.
//
// Environment:
//   JLA_MOBILE_CHANNEL=chrome     (default) installed Google Chrome
//   JLA_MOBILE_CHANNEL=chromium   Playwright's bundled Chromium, if installed
//   JLA_MOBILE_SCREENSHOTS=1      also write design/jla-live-mobile/.screenshots/*.png
//
// This is browser emulation (viewport + touch input). It is not an iOS or Android
// device: no claim is made about real hardware, Safari or assistive-technology stacks.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const PAGE_PATH = "/design/jla-live-mobile/01-participant.html";
const MANIFEST_PATH = join(ROOT, "design/jla-live-mobile/design.json");
const SCREENSHOT_DIR = join(ROOT, "design/jla-live-mobile/.screenshots");
const SIZE = 20;

const MIME = {
	".html": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
};

let chromium;
try {
	({ chromium } = await import("playwright"));
} catch {
	console.error(
		"Playwright no está disponible. Es una herramienta de desarrollo opcional; instalala con: npm i -g playwright && playwright install chromium",
	);
	process.exitCode = 2;
	process.exit();
}

function startStaticServer() {
	const server = createServer(async (request, response) => {
		try {
			const url = new URL(request.url, "http://127.0.0.1");
			const requested = decodeURIComponent(url.pathname);
			const candidate = requested === "/" ? "/index.html" : requested;
			const filePath = normalize(join(ROOT, candidate));
			if (!filePath.startsWith(ROOT + sep)) {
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
	const chosen = (process.env.JLA_MOBILE_CHANNEL ?? "chrome").trim();
	const options = { args: ["--autoplay-policy=no-user-gesture-required"] };
	if (chosen !== "" && chosen !== "chromium" && chosen !== "none") options.channel = chosen;
	try {
		return await chromium.launch(options);
	} catch (error) {
		console.error(`No se pudo abrir el navegador (${chosen || "chromium"}): ${error.message}`);
		console.error(
			"Usá un Chrome instalado con `JLA_MOBILE_CHANNEL=chrome node tests/live-mobile/browser.mjs` o el Chromium de Playwright con `JLA_MOBILE_CHANNEL=chromium`.",
		);
		process.exitCode = 2;
		process.exit();
	}
}

/** All straight-line appearances of a word in the visible grid, in the 8 directions. */
function findMatches(letters, words) {
	const directions = [
		[0, 1],
		[0, -1],
		[1, 0],
		[-1, 0],
		[1, 1],
		[1, -1],
		[-1, 1],
		[-1, -1],
	];
	const matches = [];
	for (const word of words) {
		for (const [dr, dc] of directions) {
			for (let row = 0; row < SIZE; row += 1) {
				for (let col = 0; col < SIZE; col += 1) {
					const cells = [];
					for (let step = 0; step < word.length; step += 1) {
						const r = row + dr * step;
						const c = col + dc * step;
						if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) break;
						cells.push([r, c]);
					}
					if (cells.length !== word.length) continue;
					if (cells.map(([r, c]) => letters[r * SIZE + c]).join("") !== word) continue;
					matches.push({ word, dr, dc, cells });
				}
			}
		}
	}
	return matches;
}

function geometry(match) {
	if (match.dr === 0 || match.dc === 0) return match.dr === 0 ? "horizontal" : "vertical";
	return "diagonal";
}

const results = [];
async function check(name, run) {
	try {
		await run();
		results.push({ name, ok: true });
		console.log(`ok - ${name}`);
	} catch (error) {
		results.push({ name, ok: false, error });
		console.log(`not ok - ${name}`);
		console.log(String(error?.stack ?? error).replace(/^/gm, "  "));
	}
}

const cellSelector = (row, col) => `[role="gridcell"][data-row="${row}"][data-col="${col}"]`;
const cell = (page, row, col) => page.locator(cellSelector(row, col));

async function readGrid(page) {
	const raw = await page.evaluate((size) => {
		const cells = [...document.querySelectorAll('[role="gridcell"]')];
		return {
			cells: cells.map((node) => ({
				row: Number(node.dataset.row),
				col: Number(node.dataset.col),
				text: (node.textContent ?? "").trim(),
				label: node.getAttribute("aria-label") ?? "",
			})),
			size,
		};
	}, SIZE);
	const letters = new Array(raw.size * raw.size).fill("");
	for (const entry of raw.cells) letters[entry.row * raw.size + entry.col] = entry.text;
	return { letters, cells: raw.cells };
}

async function readWords(page) {
	return page.evaluate(() => [...document.querySelectorAll(".word-chip")].map((node) => node.dataset.word));
}

async function selectedCells(page) {
	return page.evaluate(() =>
		[...document.querySelectorAll('[role="gridcell"][aria-selected="true"]')].map((node) => [
			Number(node.dataset.row),
			Number(node.dataset.col),
		]),
	);
}

async function foundWords(page) {
	return page.evaluate(() =>
		[...document.querySelectorAll('.word-chip[data-found="true"]')].map((node) => node.dataset.word),
	);
}

async function announcement(page) {
	return (await page.locator("#announce").textContent())?.trim() ?? "";
}

async function centerOf(page, row, col) {
	await cell(page, row, col).scrollIntoViewIfNeeded();
	const box = await cell(page, row, col).boundingBox();
	assert.ok(box, `la celda ${row},${col} no tiene caja visible`);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function tapCell(page, row, col) {
	const point = await centerOf(page, row, col);
	await page.touchscreen.tap(point.x, point.y);
}

async function mouseDrag(page, from, to, steps = 10) {
	const start = await centerOf(page, ...from);
	const end = await centerOf(page, ...to);
	await page.mouse.move(start.x, start.y);
	await page.mouse.down();
	for (let step = 1; step <= steps; step += 1) {
		await page.mouse.move(start.x + ((end.x - start.x) * step) / steps, start.y + ((end.y - start.y) * step) / steps);
	}
	await page.mouse.up();
}

async function touchDrag(cdp, page, from, to, steps = 10) {
	const start = await centerOf(page, ...from);
	const end = await centerOf(page, ...to);
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x, y: start.y }] });
	for (let step = 1; step <= steps; step += 1) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [{ x: start.x + ((end.x - start.x) * step) / steps, y: start.y + ((end.y - start.y) * step) / steps }],
		});
	}
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

function sortedCells(cells) {
	return [...cells].map(([r, c]) => `${r},${c}`).sort();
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

async function readViewportMetrics(page) {
	return page.evaluate(() => {
		const board = document.getElementById("tablero");
		const viewport = document.getElementById("board-viewport");
		return {
			boardWidth: board.getBoundingClientRect().width,
			viewportWidth: viewport.clientWidth,
			scrollWidth: viewport.scrollWidth,
			touchAction: getComputedStyle(viewport).touchAction,
			zoom: getComputedStyle(viewport).getPropertyValue("--zoom").trim(),
		};
	});
}

const { server, baseUrl } = await startStaticServer();
const browser = await launchBrowser();
const problems = [];

try {
	await check("el manifiesto declara el prototipo móvil y su vista objetivo", async () => {
		const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
		assert.equal(manifest.feature, "odd/tasks/jla-v2-spark-foundation.md");
		assert.deepEqual(manifest.viewport, { width: 390, height: 844 });
		assert.equal(manifest.entry, "01-participant.html");
		assert.deepEqual(manifest.externalResources, []);
		for (const spec of ["S1", "S2", "S3", "S7", "S8", "S9", "S15"]) assert.ok(manifest.specs.includes(spec), `falta ${spec}`);
	});

	await check("el prototipo es autocontenido: sin CDN, fuentes ni scripts externos", async () => {
		const html = await readFile(join(ROOT, "design/jla-live-mobile/01-participant.html"), "utf8");
		assert.doesNotMatch(html, /(?:src|href)\s*=\s*["']https?:/iu, "no debe cargar recursos externos");
		assert.doesNotMatch(html, /<script[^>]+src=/iu, "no debe tener scripts externos");
		assert.doesNotMatch(html, /<link[^>]+rel=["']?stylesheet/iu, "no debe tener hojas externas");
		assert.match(html, /Prototipo local · sin sala real/u);
		const viewportMeta = html.match(/<meta[^>]+name="viewport"[^>]*>/iu)?.[0] ?? "";
		assert.match(viewportMeta, /width=device-width/u, "debe declarar un viewport de dispositivo");
		assert.doesNotMatch(viewportMeta, /user-scalable=no|maximum-scale/iu, "el zoom de accesibilidad no debe bloquearse");
	});

	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
	// A missing element is a failing check, not a 30 second wait: the prototype is local.
	context.setDefaultTimeout(6000);
	context.setDefaultNavigationTimeout(10000);
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	const externalRequests = [];
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (!["127.0.0.1", "localhost"].includes(url.hostname)) externalRequests.push(request.url());
	});
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (message) => {
		if (message.type() === "error") problems.push(`console: ${message.text()}`);
	});

	let letters;
	let words;
	let matches;
	const used = new Set();
	const shapeWords = new Map();

	await check("la pantalla carga y declara que es un prototipo local sin sala real", async () => {
		await page.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
		await page.getByText("Prototipo local · sin sala real", { exact: true }).waitFor();
		await page.getByRole("heading", { name: "El Desafío de la Cruz" }).waitFor();
		assert.match(await page.locator(".session__notice").textContent(), /no hay sala, servidor ni puntajes reales/iu);
	});

	await check("la primera fila jugable y sus controles quedan a la vista sin desplazar (390×844 y 360×640)", async () => {
		const readFirstRow = (target) =>
			target.evaluate(() => {
				const cell = document.querySelector('[role="gridcell"][data-row="0"][data-col="0"]');
				const box = cell.getBoundingClientRect();
				return {
					top: box.top,
					bottom: box.bottom,
					left: box.left,
					right: box.right,
					height: box.height,
					viewportHeight: window.innerHeight,
					viewportWidth: window.innerWidth,
					scrollY: window.scrollY,
				};
			});
		const assertFirstRowVisible = (metrics, label) => {
			assert.equal(metrics.scrollY, 0, `${label}: la medición debe ser sin desplazamiento`);
			assert.ok(metrics.height > 0, `${label}: la celda debe tener tamaño`);
			assert.ok(metrics.top >= 0, `${label}: la primera fila empieza fuera de pantalla (${metrics.top})`);
			assert.ok(
				metrics.bottom <= metrics.viewportHeight,
				`${label}: la primera fila termina debajo del pliegue (${metrics.bottom} > ${metrics.viewportHeight})`,
			);
			assert.ok(metrics.left >= 0, `${label}: la primera celda empieza fuera de pantalla (${metrics.left})`);
			assert.ok(metrics.right <= metrics.viewportWidth, `${label}: la primera celda termina fuera de pantalla`);
		};
		assertFirstRowVisible(await readFirstRow(page), "390×844");
		const order = await page.evaluate(() => {
			const board = document.getElementById("tablero");
			const words = document.getElementById("word-list");
			const notice = document.querySelector(".session__notice");
			return {
				boardBeforeWords: Boolean(board.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING),
				boardBeforeNotice: Boolean(board.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING),
			};
		});
		assert.equal(order.boardBeforeWords, true, "el tablero debe ir antes de la lista completa de palabras");
		assert.equal(order.boardBeforeNotice, true, "el tablero debe ir antes del aviso explicativo");

		const compactContext = await browser.newContext({ viewport: { width: 360, height: 640 } });
		compactContext.setDefaultTimeout(6000);
		const compact = await compactContext.newPage();
		try {
			await compact.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
			await compact.getByText("Prototipo local · sin sala real", { exact: true }).waitFor();
			assertFirstRowVisible(await readFirstRow(compact), "360×640");
		} finally {
			await compactContext.close();
		}
	});

	await check("el tablero tiene 400 celdas y un único punto de tabulación", async () => {
		const { cells } = await readGrid(page);
		assert.equal(cells.length, 400);
		const coordinates = new Set(cells.map((entry) => `${entry.row},${entry.col}`));
		assert.equal(coordinates.size, 400, "cada fila y columna debe aparecer una vez");
		for (const entry of cells) {
			assert.match(entry.text, /^[A-Z]$/u, `la celda ${entry.row},${entry.col} debe tener una letra`);
			assert.equal(entry.label, `Fila ${entry.row + 1}, columna ${entry.col + 1}: ${entry.text}`);
		}
		const tabStops = await page.evaluate(
			() => [...document.querySelectorAll('[role="gridcell"]')].filter((node) => node.tabIndex === 0).length,
		);
		assert.equal(tabStops, 1, "la cuadrícula debe ser un solo tab stop con foco móvil");
		await assertNoPageOverflow(page, "390 px");
	});

	await check("las diez palabras visibles existen en la cuadrícula en línea recta", async () => {
		({ letters } = await readGrid(page));
		words = await readWords(page);
		assert.equal(words.length, 10);
		matches = findMatches(letters, words);
		for (const word of words) {
			assert.ok(matches.some((match) => match.word === word), `${word} debe aparecer derecha, al revés en línea recta`);
		}
		for (const shape of ["horizontal", "vertical", "diagonal"]) {
			const available = [...new Set(matches.filter((match) => geometry(match) === shape).map((match) => match.word))];
			assert.ok(available.length >= 2, `debe haber al menos dos palabras ${shape} para probar ambos sentidos`);
			shapeWords.set(shape, available);
		}
	});

	await check("la página se desplaza fuera del tablero (el gesto sólo se bloquea dentro)", async () => {
		await page.evaluate(() => window.scrollTo(0, 0));
		await page.mouse.move(20, 80);
		await page.mouse.wheel(0, 320);
		await page.waitForFunction(() => window.scrollY > 0, undefined, { timeout: 3000 });
		assert.ok((await page.evaluate(() => window.scrollY)) > 0);
		await page.evaluate(() => window.scrollTo(0, 0));
	});

	await check("el zoom Ajustar deja la cuadrícula completa sin desbordar la página", async () => {
		await page.locator("#zoom-fit").click();
		const metrics = await readViewportMetrics(page);
		assert.ok(metrics.boardWidth <= metrics.viewportWidth + 1, `la cuadrícula debe entrar: ${metrics.boardWidth} > ${metrics.viewportWidth}`);
		await assertNoPageOverflow(page, "390 px con zoom ajustar");
	});

	const geometryPairs = [
		["horizontal", false],
		["horizontal", true],
		["vertical", false],
		["vertical", true],
		["diagonal", false],
		["diagonal", true],
	];
	const shapeUse = { horizontal: 0, vertical: 0, diagonal: 0 };
	for (const [shape, reverse] of geometryPairs) {
		await check(`selección con primera y última letra: ${shape} ${reverse ? "inversa" : "directa"}`, async () => {
			const available = shapeWords.get(shape);
			const word = available[shapeUse[shape] % available.length];
			shapeUse[shape] += 1;
			const match = matches.find((candidate) => candidate.word === word && geometry(candidate) === shape);
			assert.ok(match, `no hay ubicación ${shape} para ${word}`);
			used.add(match.word);
			const first = reverse ? match.cells.at(-1) : match.cells[0];
			const last = reverse ? match.cells[0] : match.cells.at(-1);
			await page.locator("#clear").click();
			await tapCell(page, ...first);
			assert.match(await announcement(page), /Inicio: fila \d+, columna \d+/u);
			await tapCell(page, ...last);
			const selected = await selectedCells(page);
			assert.deepEqual(sortedCells(selected), sortedCells(match.cells), "el resaltado debe ser exactamente la línea recta");
			const highlighted = await page.evaluate((selector) => {
				const selectedNode = document.querySelector(selector);
				const plainNode = document.querySelector('[role="gridcell"]:not([aria-selected="true"])');
				return {
					selected: getComputedStyle(selectedNode).backgroundColor,
					plain: getComputedStyle(plainNode).backgroundColor,
					animation: getComputedStyle(selectedNode).animationDuration,
				};
			}, cellSelector(...match.cells[0]));
			assert.notEqual(highlighted.selected, highlighted.plain, "las letras elegidas deben verse resaltadas");
			assert.notEqual(highlighted.animation, "0s", "con movimiento normal el resaltado se anima");
			assert.match(await announcement(page), /Selección de \d+ letras: [A-Z]+/u);
			await page.locator("#confirm").click();
			const found = await foundWords(page);
			assert.ok(found.includes(match.word), `${match.word} debe quedar marcada como encontrada`);
			assert.match(await page.locator(".demo-result").textContent(), /Acierto simulado/iu);
			assert.match(await page.locator("#progress").textContent(), /sin puntaje oficial/iu);
			assert.equal((await selectedCells(page)).length, 0, "confirmar limpia la selección pendiente");
		});
	}

	await check("los anuncios no dependen de un reloj: no hay temporizador y el texto no cambia solo", async () => {
		assert.equal(await page.locator('[role="timer"], [data-countdown]').count(), 0, "no debe haber un reloj en la interfaz");
		await page.locator("#clear").click();
		await tapCell(page, 0, 0);
		await tapCell(page, 0, 1);
		const first = await announcement(page);
		assert.match(first, /Selección de 2 letras/u);
		await page.waitForTimeout(700);
		assert.equal(await announcement(page), first, "el anuncio debe ser estable, sin cuenta regresiva");
		await page.locator("#clear").click();
	});

	await check("un trazo torcido se rechaza y no marca ninguna palabra", async () => {
		const before = (await foundWords(page)).sort();
		await page.locator("#clear").click();
		await tapCell(page, 5, 5);
		await tapCell(page, 7, 6);
		const error = page.locator("#selection-error");
		await error.waitFor();
		assert.match(await error.textContent(), /línea recta/iu);
		assert.ok((await selectedCells(page)).length <= 1, "no debe resaltarse una línea torcida");
		assert.deepEqual((await foundWords(page)).sort(), before, "un rechazo no cambia las palabras encontradas");
		assert.match(await announcement(page), /no forma una línea recta/iu);
	});

	await check("Limpiar borra el resaltado pendiente sin tocar lo encontrado", async () => {
		const before = (await foundWords(page)).sort();
		await page.locator("#clear").click();
		assert.equal((await selectedCells(page)).length, 0);
		assert.equal(await page.locator("#selection-error").isHidden(), true);
		assert.match(await announcement(page), /Selección borrada/iu);
		assert.deepEqual((await foundWords(page)).sort(), before);
	});

	await check("arrastrar con el puntero selecciona una palabra recta", async () => {
		const candidates = matches.filter((match) => geometry(match) === "horizontal" && !used.has(match.word));
		assert.ok(candidates.length > 0, "debe quedar una palabra horizontal sin usar");
		const match = candidates[0];
		used.add(match.word);
		await page.locator("#clear").click();
		await mouseDrag(page, match.cells[0], match.cells.at(-1));
		assert.deepEqual(sortedCells(await selectedCells(page)), sortedCells(match.cells));
		await page.locator("#confirm").click();
		assert.ok((await foundWords(page)).includes(match.word));
	});

	await check("arrastrar con el dedo (touch) selecciona una palabra vertical", async () => {
		const candidates = matches.filter((match) => geometry(match) === "vertical" && !used.has(match.word));
		assert.ok(candidates.length > 0, "debe quedar una palabra vertical sin usar");
		const match = candidates[0];
		used.add(match.word);
		await page.locator("#clear").click();
		await touchDrag(cdp, page, match.cells[0], match.cells.at(-1));
		assert.deepEqual(sortedCells(await selectedCells(page)), sortedCells(match.cells));
		assert.match(await announcement(page), /Selección de \d+ letras: [A-Z]+/u);
		await page.locator("#confirm").click();
		assert.ok((await foundWords(page)).includes(match.word));
	});

	await check("arrastrar fuera del tablero no produce celdas fuera de rango", async () => {
		await page.locator("#clear").click();
		const from = await centerOf(page, 10, 10);
		const viewportBox = await page.locator("#board-viewport").boundingBox();
		const windowWidth = await page.evaluate(() => window.innerWidth);
		const outside = Math.min(windowWidth - 3, viewportBox.x + viewportBox.width + 15);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		for (let step = 1; step <= 8; step += 1) {
			await page.mouse.move(from.x + ((outside - from.x) * step) / 8, from.y);
		}
		await page.mouse.up();
		const selected = await selectedCells(page);
		assert.ok(selected.length > 1, "el trazo debe seleccionar hasta el borde");
		for (const [row, col] of selected) {
			assert.ok(row >= 0 && row < SIZE && col >= 0 && col < SIZE, `celda fuera de rango: ${row},${col}`);
		}
		assert.ok(selected.every(([row]) => row === 10), "el trazo horizontal no debe torcerse");
		assert.ok(selected.some(([, col]) => col === SIZE - 1), "debe llegar a la última columna");
		assert.equal(await page.locator("#selection-error").isHidden(), true);
	});

	await check("pointercancel cancela la selección sin marcar nada", async () => {
		await page.locator("#clear").click();
		const before = (await foundWords(page)).sort();
		const start = await centerOf(page, 3, 3);
		const next = await centerOf(page, 3, 6);
		await page.mouse.move(start.x, start.y);
		await page.mouse.down();
		await page.mouse.move(next.x, next.y);
		assert.ok((await selectedCells(page)).length > 1, "el arrastre debe estar en curso");
		await page.evaluate(() => {
			document.getElementById("tablero").dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 }));
		});
		await page.mouse.up();
		assert.equal((await selectedCells(page)).length, 0, "la cancelación debe limpiar el resaltado");
		assert.match(await announcement(page), /Selección cancelada/iu);
		assert.deepEqual((await foundWords(page)).sort(), before, "cancelar no debe marcar palabras");
	});

	await check("el modo Mover desplaza el tablero y devuelve el gesto a la página", async () => {
		await page.locator("#zoom-close").click();
		await page.locator("#mode-move").click();
		const metrics = await readViewportMetrics(page);
		assert.notEqual(metrics.touchAction, "none", "en Mover el tablero no debe bloquear el gesto táctil");
		const viewport = page.locator("#board-viewport");
		const box = await viewport.boundingBox();
		const before = await page.evaluate(() => document.getElementById("board-viewport").scrollLeft);
		await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 8 });
		await page.mouse.up();
		const after = await page.evaluate(() => document.getElementById("board-viewport").scrollLeft);
		assert.ok(after > before, `el arrastre en Mover debe desplazar el tablero (${before} → ${after})`);
		assert.equal((await selectedCells(page)).length, 0, "mover no debe seleccionar letras");
		await page.locator("#mode-select").click();
		assert.equal((await readViewportMetrics(page)).touchAction, "none", "en Seleccionar el tablero bloquea el scroll de la página");
	});

	await check("el zoom 2,2× agranda la cuadrícula con scroll interno, sin desbordar la página", async () => {
		await page.locator("#zoom-close").click();
		const metrics = await readViewportMetrics(page);
		assert.ok(metrics.boardWidth > metrics.viewportWidth, "con zoom grande el tablero debe pedir scroll interno");
		assert.ok(metrics.scrollWidth > metrics.viewportWidth, "el scroll interno debe ser intencional");
		await assertNoPageOverflow(page, "390 px con zoom 2,2×");
		await page.locator("#zoom-detail").click();
	});

	await check("una respuesta forzada como incorrecta se rechaza y no suma palabras", async () => {
		await page.locator("#clear").click();
		const before = (await foundWords(page)).sort();
		const candidates = matches.filter((match) => !used.has(match.word));
		assert.ok(candidates.length > 0, "debe quedar alguna palabra sin usar");
		const match = candidates[0];
		await page.locator("#force-incorrect").check();
		await page.locator("#zoom-fit").click();
		await tapCell(page, ...match.cells[0]);
		await tapCell(page, ...match.cells.at(-1));
		await page.locator("#confirm").click();
		assert.match(await page.locator(".demo-result").textContent(), /Rechazo simulado/iu);
		assert.match(await page.locator(".demo-result").textContent(), /no hay validación del servidor/iu);
		assert.deepEqual((await foundWords(page)).sort(), before, "el rechazo simulado no debe marcar la palabra");
		await page.locator("#force-incorrect").uncheck();
	});

	await check("la demo no muestra puntajes ni rankings reales", async () => {
		const forbidden = await page.evaluate(() => ({
			score: document.querySelectorAll('[data-score], .score, .ranking, #ranking, .leaderboard').length,
			text: document.body.innerText,
		}));
		assert.equal(forbidden.score, 0);
		assert.doesNotMatch(forbidden.text, /\b(?:puntaje real|ranking real|posición real)\b/iu);
		assert.match(forbidden.text, /sin puntaje oficial/iu);
	});

	await check("el teclado navega con foco móvil, marca inicio y fin, y confirma", async () => {
		await page.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
		await page.locator("#zoom-fit").click();
		await page.evaluate(() => window.scrollTo(0, 0));
		await page.locator("body").click({ position: { x: 4, y: 4 } });
		let focusedRole = "";
		let tabs = 0;
		while (tabs < 15 && focusedRole !== "gridcell") {
			await page.keyboard.press("Tab");
			focusedRole = await page.evaluate(() => document.activeElement?.getAttribute("role") ?? "");
			tabs += 1;
		}
		assert.equal(focusedRole, "gridcell", "Tab debe llegar a una celda de la cuadrícula");
		assert.ok(tabs < 12, `la cuadrícula no debe ser cientos de tab stops (llegó en ${tabs})`);
		const focusRing = await page.evaluate(() => {
			const style = getComputedStyle(document.activeElement);
			return { width: style.outlineWidth, style: style.outlineStyle };
		});
		assert.equal(focusRing.width, "3px", `el foco debe verse con 3 px (fue ${focusRing.width})`);
		assert.equal(focusRing.style, "solid");
		const startCell = await page.evaluate(() => ({
			row: Number(document.activeElement.dataset.row),
			col: Number(document.activeElement.dataset.col),
		}));
		const target = matches.find((match) => match.word === "GRACIA") ?? matches[0];
		const press = async (key, times = 1) => {
			for (let index = 0; index < times; index += 1) await page.keyboard.press(key);
		};
		await press(target.cells[0][0] > startCell.row ? "ArrowDown" : "ArrowUp", Math.abs(target.cells[0][0] - startCell.row));
		await press(target.cells[0][1] > startCell.col ? "ArrowRight" : "ArrowLeft", Math.abs(target.cells[0][1] - startCell.col));
		await page.keyboard.press("Enter");
		assert.match(await announcement(page), /Inicio: fila \d+, columna \d+/u);
		await press("ArrowRight", target.cells.length - 1);
		await page.keyboard.press("Enter");
		assert.deepEqual(sortedCells(await selectedCells(page)), sortedCells(target.cells));
		await page.keyboard.press("Escape");
		assert.equal((await selectedCells(page)).length, 0, "Escape debe limpiar desde el teclado");
		assert.match(await announcement(page), /Selección borrada/iu);
		const back = await page.evaluate(() => ({
			row: Number(document.activeElement.dataset.row),
			col: Number(document.activeElement.dataset.col),
		}));
		await press(back.row > target.cells[0][0] ? "ArrowUp" : "ArrowDown", Math.abs(target.cells[0][0] - back.row));
		await press(back.col > target.cells[0][1] ? "ArrowLeft" : "ArrowRight", Math.abs(target.cells[0][1] - back.col));
		await page.keyboard.press("Enter");
		await press("ArrowRight", target.cells.length - 1);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		assert.equal(await page.evaluate(() => document.activeElement?.id ?? ""), "confirm");
		await page.keyboard.press("Enter");
		assert.ok((await foundWords(page)).includes(target.word), "confirmar con Enter debe marcar la palabra");
	});

	await check("no se registran errores de página ni pedidos externos", async () => {
		assert.deepEqual(problems, []);
		assert.deepEqual(externalRequests, []);
	});

	const small = await context.newPage();
	await small.setViewportSize({ width: 360, height: 844 });
	await check("a 360 px no hay desbordes y todos los controles son alcanzables", async () => {
		await small.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
		await small.getByText("Prototipo local · sin sala real", { exact: true }).waitFor();
		await assertNoPageOverflow(small, "360 px");
		const controls = await small.evaluate(() => {
			const nodes = [...document.querySelectorAll("button, input[type=checkbox]")];
			return nodes.map((node) => {
				const box = node.getBoundingClientRect();
				return {
					text: (node.textContent || node.getAttribute("aria-label") || node.id).trim(),
					x: box.x,
					right: box.right,
					height: box.height,
					fontSize: Number.parseFloat(getComputedStyle(node).fontSize),
				};
			});
		});
		assert.ok(controls.length >= 8);
		for (const control of controls) {
			assert.ok(control.x >= -1, `${control.text} empieza fuera de pantalla (${control.x})`);
			assert.ok(control.right <= 361, `${control.text} termina fuera de pantalla (${control.right})`);
			assert.ok(control.height >= 24, `${control.text} es demasiado bajo (${control.height})`);
			assert.ok(control.fontSize >= 12, `${control.text} tiene letra ilegible (${control.fontSize}px)`);
		}
		assert.ok((await readViewportMetrics(small)).boardWidth >= 300, "a 360 px la cuadrícula debe seguir siendo visible");
	});

	await check("con prefers-reduced-motion el movimiento se desactiva", async () => {
		const reducedContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
		const reduced = await reducedContext.newPage();
		try {
			await reduced.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
			await reduced.locator("#zoom-fit").click();
			await reduced.locator(cellSelector(0, 0)).click();
			const durations = await reduced.evaluate(() => {
				const node = document.querySelector('[role="gridcell"][aria-selected="true"]');
				const style = getComputedStyle(node);
				return { animation: style.animationDuration, transition: style.transitionDuration };
			});
			assert.equal(durations.animation, "0s", `sin movimiento la animación debe ser 0s (fue ${durations.animation})`);
			assert.ok(["0s", "0.000001s"].includes(durations.transition) || durations.transition.startsWith("0s"), "las transiciones deben desactivarse");
		} finally {
			await reducedContext.close();
		}
	});

	if (process.env.JLA_MOBILE_SCREENSHOTS === "1") {
		await check("se guardan capturas de evidencia del prototipo", async () => {
			await mkdir(SCREENSHOT_DIR, { recursive: true });
			await page.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
			await page.screenshot({ path: join(SCREENSHOT_DIR, "390-participante.png"), fullPage: false });
			await small.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
			await small.screenshot({ path: join(SCREENSHOT_DIR, "360-participante.png"), fullPage: false });
			await small.setViewportSize({ width: 360, height: 640 });
			await small.goto(baseUrl + PAGE_PATH, { waitUntil: "domcontentloaded" });
			await small.screenshot({ path: join(SCREENSHOT_DIR, "360x640-participante.png"), fullPage: false });
			await page.locator("#zoom-close").click();
			await page.screenshot({ path: join(SCREENSHOT_DIR, "390-zoom-2x.png"), fullPage: false });
		});
	}
} finally {
	await browser.close();
	await new Promise((resolveClose) => server.close(resolveClose));
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} ok, ${failed.length} fallidos de ${results.length}`);
if (failed.length > 0) {
	for (const result of failed) console.error(`falló: ${result.name}\n${String(result.error?.message ?? result.error)}`);
	process.exitCode = 1;
}
