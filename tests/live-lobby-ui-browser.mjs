#!/usr/bin/env node
// Real browser + public DOM + local SDK/emulators. No production endpoints or fake UI data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PROJECT = "demo-jla-live-lobby";
let server;
let browser;
let closeFixtures;
const passed = [];
const problems = [];
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".wav": "audio/wav" };

async function step(name, run) { await run(); passed.push(name); console.log(`ok - ${name}`); }
// RTDB returns dense numeric child maps as arrays. Preserve every key and value.
function canonical(value) {
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, canonical(child)]));
	return value;
}
async function staticServer() {
	server = createServer(async (request, response) => {
		try {
			const path = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
			const relative = path === "/" ? "/index.html" : path;
			const file = resolve(ROOT, `.${relative}`);
			const roots = ["/src/", "/assets/", "/config/", "/data/", "/published/"];
			const allowed = roots.some((prefix) => relative.startsWith(prefix)) || ["/index.html", "/version.json", "/manifest.webmanifest", "/favicon.svg"].includes(relative);
			if (!allowed || relative.split("/").some((part) => part.startsWith(".")) || !file.startsWith(ROOT) || file.includes(`${sep}node_modules${sep}`)) {
				response.writeHead(403).end("Forbidden"); return;
			}
			const body = await readFile(file);
			response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
			response.end(body);
		} catch { response.writeHead(404).end("Not found"); }
	});
	await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
	return `http://127.0.0.1:${server.address().port}`;
}

async function publicPlayerUid(page) {
	return page.evaluate(async () => {
		const api = await import("/src/live/lobby/index.js");
		const sdk = await api.loadLiveFirebase();
		const c = api.LIVE_EMULATOR_CONFIG;
		const app = sdk.app.initializeApp({ apiKey: c.apiKey, authDomain: c.authDomain, projectId: c.projectId, databaseURL: c.databaseURL }, `jla-live-${c.projectId}-player-default`);
		return sdk.auth.initializeAuth(app, { persistence: sdk.auth.browserLocalPersistence }).currentUser?.uid;
	});
}

async function transport(page, online) {
	await page.evaluate(async (goOnline) => {
		const api = await import("/src/live/lobby/index.js");
		const sdk = await api.loadLiveFirebase();
		const c = api.LIVE_EMULATOR_CONFIG;
		const app = sdk.app.initializeApp({ apiKey: c.apiKey, authDomain: c.authDomain, projectId: c.projectId, databaseURL: c.databaseURL }, `jla-live-${c.projectId}-player-default`);
		const db = sdk.database.getDatabase(app);
		if (goOnline) sdk.database.goOnline(db); else sdk.database.goOffline(db);
	}, online);
}

try {
	assert.equal(process.env.GCLOUD_PROJECT, PROJECT);
	assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9299");
	assert.equal(process.env.FIREBASE_DATABASE_EMULATOR_HOST, "127.0.0.1:9200");
	const { chromium } = await import("playwright");
	const fixtures = await import("./live-lobby/helpers.mjs");
	closeFixtures = fixtures.closeAllSessions;
	await fixtures.resetDatabase();
	const host = await fixtures.openHost(); // Allowlist setup only; browser still authenticates and the server authorizes every action.
	const origin = await staticServer();
	const channel = process.env.JLA_BROWSER_CHANNEL ?? "chrome";
	browser = await chromium.launch(channel === "chromium" ? {} : { channel });
	const contexts = [];
	async function newPage(viewport = { width: 1100, height: 900 }) {
		const context = await browser.newContext({ viewport, serviceWorkers: "block" });
		contexts.push(context);
		context.setDefaultTimeout(15_000);
		await context.route("**/*", async (route) => {
			const url = new URL(route.request().url());
			if (url.hostname !== "127.0.0.1" || ![new URL(origin).port, "9299", "9200"].includes(url.port)) {
				problems.push("request outside the permitted local services"); await route.abort();
			} else await route.continue();
		});
		const page = await context.newPage();
		page.on("pageerror", (error) => problems.push(error.message));
		page.on("dialog", (dialog) => { void dialog.accept(); }); // App confirmations, isolated emulator fixtures only.
		return { page, context };
	}
	const { page: admin } = await newPage();
	const requests = [];
	admin.on("request", (request) => requests.push(request.url()));
	let expectedBoard;
	let code;
	let roomId;
	await step("rutas clásicas y configuración arrancan sin SDK ni tráfico Firebase", async () => {
		await admin.goto(`${origin}/#/juego/sopa`);
		await admin.locator("main#contenido").waitFor();
		await admin.goto(`${origin}/#/juego/sopa/multijugador`);
		await admin.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(requests.some((url) => /jla-live-(firebase|qr)\.js|127\.0\.0\.1:(9299|9200)/u.test(url)), false);
	});
	await step("aprobación y traspaso del tablero exacto al administrador autorizado", async () => {
		await admin.getByRole("textbox", { name: "Palabra 1", exact: true }).fill("PRIVADAPRUEB");
		await admin.getByRole("button", { name: "Generar 3 variantes", exact: true }).click();
		await admin.getByRole("button", { name: "Aprobar esta variante", exact: true }).click();
		expectedBoard = await admin.evaluate(async () => {
			const storage = await import("/src/core/sopa-live-storage.js");
			const api = await import("/src/live/lobby/index.js");
			return api.prepareBoardArtifact(storage.readStoredLiveSetup().state).board;
		});
		assert.ok(expectedBoard);
		await admin.locator("[data-live-launch]").click();
		await admin.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		// S24: después de entrar con Google la sala se crea sola con el tablero aprobado: no hay
		// un segundo toque para crearla ni una segunda sala mientras esta siga activa.
		await admin.locator("[data-live-code]").waitFor({ state: "visible" });
		code = (await admin.locator("[data-live-code]").innerText()).trim();
		assert.match(code, /^[0-9]{6}$/u);
		// S23: la aprobación del configurador quedó guardada en la cuenta del anfitrión.
		const savedRecord = await fixtures.ownerGet(`hostBoards/${host.uid}`);
		assert.equal(savedRecord.grid, expectedBoard.grid, "hostBoards guarda el tablero aprobado");
		assert.equal(savedRecord.words.length, 10, "y sus diez palabras para el resumen");
		assert.equal(typeof savedRecord.updatedAt, "number", "con marca de tiempo del servidor");
		await admin.locator("[data-live-board-summary]").filter({ hasText: "PRIVADAPRUEB" }).waitFor();
		assert.match(await admin.locator("[data-live-board-summary]").innerText(), /Fácil/u, "el resumen trae la dificultad");
		// Correlation fixture read, not authorization evidence; the actual board read uses the authorized public SDK.
		roomId = (await fixtures.ownerGet(`roomCodes/${code}`)).roomId;
		const stored = await host.get(`rooms/${roomId}/board`);
		assert.equal(stored.grid, expectedBoard.grid);
		assert.deepEqual(canonical(stored), canonical(expectedBoard));
	});
	let joinUrl;
	let projectorUrl;
	await step("QR real decodifica la URL con subruta y modo explícito", async () => {
		const image = admin.locator("[data-live-qr]");
		await image.waitFor({ state: "visible" });
		joinUrl = await admin.locator("[data-live-join-url]").getAttribute("href");
		projectorUrl = await admin.locator("[data-live-projector-url]").getAttribute("href");
		assert.equal(joinUrl, `${origin}/#/juego/sopa/sala/${code}?modo=emulador`);
		assert.equal(projectorUrl, `${origin}/#/juego/sopa/pantalla/${code}?modo=emulador`);
		// El modo emulador conserva su texto de siempre (el sitio publicado usa texto neutro).
		await admin.getByText("Piloto local · Firebase emulado", { exact: true }).waitFor();
		const decoded = await image.evaluate(async (img) => {
			await img.decode();
			const canvas = document.createElement("canvas"); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
			const ctx = canvas.getContext("2d"); ctx.drawImage(img, 0, 0);
			const api = await import("/src/live/lobby/index.js");
			return api.readQrFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
		});
		assert.equal(decoded, joinUrl);
		const subpath = await admin.evaluate(async () => (await import("/src/live/lobby/index.js")).joinUrlFor({ origin: location.origin, basePath: "/jla/", code: "123456" }));
		assert.equal(subpath, `${origin}/jla/#/juego/sopa/sala/123456`);
	});
	const ana = await newPage({ width: 390, height: 844 });
	let anaUid;
	await step("participante móvil entra con avatar y sin recibir el tablero privado", async () => {
		await ana.page.setViewportSize({ width: 360, height: 640 });
		await ana.page.goto(joinUrl);
		await ana.page.getByRole("textbox", { name: "Nombre o alias" }).waitFor();
		assert.equal(await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "sin desborde horizontal a 360x640");
		const targets = await ana.page.locator("[data-action=join], #live-code, #live-alias, .live-lobby__avatar-choice").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
		assert.ok(targets.length > 0 && targets.every((height) => height >= 44), `objetivos táctiles de 44px: ${targets.join(", ")}`);
		await ana.page.screenshot({ path: "/tmp/jla-live-lobby-player-join-360x640.png", fullPage: true });
		await ana.page.setViewportSize({ width: 390, height: 844 });
		await ana.page.getByRole("textbox", { name: "Nombre o alias" }).fill("Ana");
		await ana.page.getByRole("radio", { name: "Cruz", exact: true }).check();
		await ana.page.getByRole("button", { name: "Entrar a la sala", exact: true }).click();
		await ana.page.locator("[data-live-member]").filter({ hasText: "Ana" }).waitFor();
		await admin.getByText("1/30 participantes · 1 conectados", { exact: true }).waitFor();
		anaUid = await publicPlayerUid(ana.page);
		assert.ok(anaUid);
		assert.equal((await ana.page.locator("body").innerText()).includes("PRIVADAPRUEB"), false);
		assert.equal(await ana.page.locator(".sopa-grid__cell").count(), 0);
		assert.equal(await ana.page.evaluate(() => localStorage.getItem("jla.v2.sopa.liveSetup")), null);
		assert.equal(await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
		await ana.page.screenshot({ path: "/tmp/jla-live-lobby-player.png", fullPage: true });
	});
	await step("reload conserva UID, alias y único cupo incluso con ingreso bloqueado", async () => {
		await admin.getByRole("button", { name: "Bloquear ingreso", exact: true }).click();
		await admin.getByRole("button", { name: "Permitir ingreso", exact: true }).waitFor();
		await ana.page.reload();
		await ana.page.getByText("Volviste a tu lugar con la misma identidad y alias.", { exact: true }).waitFor();
		assert.ok((await publicPlayerUid(ana.page)) === anaUid);
		assert.equal(Object.keys(await host.get(`rooms/${roomId}/members`)).length, 1);
	});
	await step("desconexión real del SDK y reconexión vuelven a registrar presencia", async () => {
		await transport(ana.page, false);
		await admin.getByText("1/30 participantes · 0 conectados", { exact: true }).waitFor();
		await transport(ana.page, true);
		await admin.getByText("1/30 participantes · 1 conectados", { exact: true }).waitFor();
		assert.ok((await publicPlayerUid(ana.page)) === anaUid);
	});
	const denied = await newPage();
	await step("bloqueo rechaza un participante nuevo y conserva todos los datos de sala", async () => {
		await denied.page.goto(joinUrl);
		await denied.page.getByRole("textbox", { name: "Nombre o alias" }).fill("Bruno");
		// Fixture snapshot uses the test-only emulator owner bypass; the browser rejection remains public.
		const before = fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}`));
		await denied.page.getByRole("button", { name: "Entrar a la sala", exact: true }).click();
		await denied.page.getByRole("alert").filter({ hasText: "La sala está bloqueada" }).waitFor();
		assert.equal(fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}`)), before);
		await denied.context.close();
		await admin.getByRole("button", { name: "Permitir ingreso", exact: true }).click();
	});
	const bruno = await newPage({ width: 360, height: 780 });
	await step("otro dispositivo recibe su propia identidad y el proyector no recibe controles administrativos", async () => {
		await bruno.page.goto(joinUrl);
		await bruno.page.getByRole("textbox", { name: "Nombre o alias" }).fill("Bruno");
		await bruno.page.getByRole("button", { name: "Entrar a la sala", exact: true }).click();
		await admin.getByText("2/30 participantes · 2 conectados", { exact: true }).waitFor();
		assert.ok((await publicPlayerUid(bruno.page)) !== anaUid);
	});
	const projector = await newPage({ width: 1280, height: 800 });
	await step("pantalla pública muestra el roster, sin PIN, soluciones ni acciones de anfitrión", async () => {
		await projector.page.goto(projectorUrl);
		await projector.page.getByText("2/30 participantes · 2 conectados", { exact: true }).waitFor();
		assert.equal(await projector.page.locator("[data-action=lock],[data-action=kick],[data-action=release],[data-action=create],[data-action=authenticate],[data-action=finish],[data-action=delete-game]").count(), 0);
		assert.equal((await projector.page.locator("body").innerText()).includes("PRIVADAPRUEB"), false);
		await projector.page.screenshot({ path: "/tmp/jla-live-lobby-projector.png", fullPage: true });
		await admin.screenshot({ path: "/tmp/jla-live-lobby-admin.png", fullPage: true });
	});
	// S14: la música de fondo suena sólo en la pantalla pública y en el anfitrión. El teléfono
	// del jugador no tiene reproductor y nunca pide el archivo.
	await step("la música de fondo está sólo en la pantalla pública y en el anfitrión", async () => {
		assert.equal(await ana.page.locator("[data-music]").count(), 0, "el teléfono del jugador no tiene reproductor");
		assert.equal(await bruno.page.locator("[data-music]").count(), 0);
		assert.equal(await projector.page.locator("[data-music]").count(), 1);
		await admin.locator("[data-music]").waitFor();
		const audio = await projector.page.evaluate(() => {
			const element = document.querySelector("[data-music-audio]");
			return { paused: element.paused, muted: element.muted, loop: element.loop, preload: element.preload, sources: [...element.querySelectorAll("source")].map((node) => node.getAttribute("src")), src: element.getAttribute("src") };
		});
		assert.equal(audio.paused, true, "arranca en pausa hasta que alguien toque");
		assert.equal(audio.muted, true, "arranca muda: los navegadores bloquean el autoplay");
		assert.equal(audio.loop, true, "la pista se repite");
		assert.equal(audio.preload, "none");
		const src = audio.src ?? audio.sources[0];
		assert.match(src, /^\/?([a-z0-9-]+\/)?assets\/audio\/[a-z0-9-]+\.mp3$/u, "el audio es un archivo del mismo sitio");
		const toggle = projector.page.locator("[data-action=music-toggle]");
		assert.equal(await toggle.getAttribute("aria-label"), "Reproducir música");
		const targets = await projector.page.locator("[data-music] button, [data-music] input").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
		assert.ok(targets.length >= 3 && targets.every((height) => height >= 44), `controles táctiles de 44px: ${targets.join(", ")}`);
		await toggle.click();
		await projector.page.getByRole("button", { name: "Pausar música", exact: true }).waitFor();
		assert.equal(await projector.page.evaluate(() => document.querySelector("[data-music-audio]").muted), false, "al tocar se escucha con el volumen recordado");
		const firstTitle = await projector.page.locator("[data-music-title]").innerText();
		await projector.page.locator("[data-action=music-next]").click();
		const secondTitle = await projector.page.locator("[data-music-title]").innerText();
		assert.notEqual(secondTitle, firstTitle, "el botón siguiente cambia de pista");
		assert.equal(await projector.page.locator("[data-action=music-next]").getAttribute("aria-label"), "Siguiente pista");
		assert.equal(await projector.page.getByLabel("Volumen de la música").count(), 1);
		await projector.page.evaluate(() => {
			const input = document.querySelector("[data-music-volume]");
			input.value = "30";
			input.dispatchEvent(new Event("input", { bubbles: true }));
		});
		assert.equal(await projector.page.evaluate(() => localStorage.getItem("jla.v2.live.music.volume")), "0.3", "el volumen se recuerda en este navegador");
		assert.equal(await projector.page.evaluate(() => document.querySelector("[data-music-audio]").volume), 0.3);
		await projector.page.getByRole("button", { name: "Pausar música", exact: true }).click();
		await projector.page.screenshot({ path: "/tmp/jla-live-lobby-projector-music.png", fullPage: true });
		// El anfitrión también tiene los controles y no desborda a 360/390.
		for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
			await admin.setViewportSize(size);
			await admin.locator("[data-music]").waitFor();
			assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `sin desborde en el anfitrión a ${size.width}x${size.height}`);
			const hostTargets = await admin.locator("[data-music] button, [data-music] input").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
			assert.ok(hostTargets.every((height) => height >= 44), `controles del anfitrión de 44px a ${size.width}: ${hostTargets.join(", ")}`);
			await admin.screenshot({ path: `/tmp/jla-live-lobby-admin-music-${size.width}.png`, fullPage: true });
		}
		await admin.setViewportSize({ width: 1100, height: 900 });
	});
	await step("ronda local: el jugador elige y deselecciona y sólo envía con «Confirmar» (S26)", async () => {
		const chosen = Object.values(expectedBoard.placements)[0];
		const direction = (await import("../src/core/sopa.js")).directionById(chosen.direction);
		await admin.locator("#round-word").selectOption(chosen.wordId);
		// Tres minutos: la primera palabra recibe a dos jugadores, dos recargas y el contador.
		await admin.locator("#round-duration").fill("180");
		await admin.getByRole("button", { name: "Iniciar ronda" }).click();
		await ana.page.locator("[data-round-target]").filter({ hasText: chosen.normalized }).waitFor();
		await admin.getByRole("button", { name: "Ingreso cerrado durante la ronda" }).waitFor();
		assert.equal(await admin.getByRole("button", { name: "Ingreso cerrado durante la ronda" }).isDisabled(), true);
		// S24: «Cambiar tablero» sólo existe antes de la primera ronda.
		assert.equal(await admin.getByRole("button", { name: "Cambiar tablero", exact: true }).isDisabled(), true, "con una palabra jugada ya no se cambia el tablero");
		await projector.page.locator("[data-round-target]").filter({ hasText: chosen.normalized }).waitFor();
		assert.equal(await ana.page.locator("[data-round-cell]").count(), 144);
		const firstRow = await ana.page.locator('[data-round-cell="0"]').boundingBox();
		assert.ok(firstRow && firstRow.y < 844, "la primera fila debe verse en el viewport móvil al iniciar la ronda");
		// S21/S22: el teléfono del jugador tiene el fuego junto al reloj y el botón de silencio.
		await ana.page.locator("[data-round-flame]").waitFor({ state: "visible" });
		assert.match(await ana.page.locator("[data-round-flame]").getAttribute("data-flame-stage"), /^(yellow|orange|red|ember)$/u);
		const mute = ana.page.locator("[data-action=feedback-mute]");
		await mute.waitFor({ state: "visible" });
		assert.equal(await mute.innerText(), "🔊");
		assert.equal(await mute.getAttribute("aria-label"), "Silenciar los sonidos");
		assert.equal(await mute.getAttribute("aria-pressed"), "false");
		const muteBox = await mute.boundingBox();
		assert.ok(muteBox.width >= 44 && muteBox.height >= 44, `el silencio es un objetivo de 44 px: ${muteBox.width}x${muteBox.height}`);
		await mute.click();
		assert.equal(await ana.page.evaluate(() => localStorage.getItem("jla.v2.live.feedback.muted")), "true", "el silencio se recuerda en este navegador");
		assert.equal(await mute.getAttribute("aria-pressed"), "true");
		assert.equal(await mute.innerText(), "🔇");
		assert.equal(await mute.getAttribute("aria-label"), "Activar los sonidos");
		await ana.page.reload();
		await ana.page.locator("[data-round-flame]").waitFor({ state: "visible" });
		await ana.page.getByRole("button", { name: "Activar los sonidos", exact: true }).waitFor();
		assert.equal(await ana.page.locator("[data-action=feedback-mute]").getAttribute("aria-pressed"), "true", "el silencio sobrevive a la recarga");
		await ana.page.locator("[data-action=feedback-mute]").click();
		assert.equal(await ana.page.evaluate(() => localStorage.getItem("jla.v2.live.feedback.muted")), "false");
		assert.equal(await ana.page.getByRole("button", { name: "Silenciar los sonidos", exact: true }).getAttribute("aria-pressed"), "false");
		assert.equal(await projector.page.locator("[data-action=start-round],[data-round-scores]").count(), 0);
		const publicRound = await host.get(`rooms/${roomId}/round/public`);
		assert.equal(publicRound.grid, expectedBoard.grid);
		assert.equal(JSON.stringify(publicRound).includes("placements"), false);
		const cell = (point) => ana.page.locator(`[data-round-cell="${point.row * 12 + point.col}"]`);
		const confirm = ana.page.getByRole("button", { name: "Confirmar", exact: true });
		const clear = ana.page.getByRole("button", { name: "Limpiar", exact: true });
		// S26: tocar elige, volver a tocar deselecciona y nada sale hasta «Confirmar».
		await confirm.waitFor({ state: "visible" });
		assert.equal(await confirm.isDisabled(), true, "sin ninguna letra elegida no se puede confirmar");
		assert.equal(await clear.isDisabled(), true, "sin selección no hay nada que limpiar");
		const confirmBox = await confirm.boundingBox();
		assert.ok(confirmBox.width >= 44 && confirmBox.height >= 44, `«Confirmar» es un objetivo de 44 px: ${confirmBox.width}x${confirmBox.height}`);
		await cell({ row: 0, col: 0 }).click();
		assert.equal(await cell({ row: 0, col: 0 }).getAttribute("aria-pressed"), "true", "la letra tocada queda seleccionada");
		assert.equal(await ana.page.locator('[data-round-cell][aria-pressed="true"]').count(), 1);
		assert.equal(await confirm.isEnabled(), true, "con una selección se habilita «Confirmar»");
		assert.equal(await clear.isEnabled(), true);
		await cell({ row: 0, col: 0 }).click();
		assert.equal(await cell({ row: 0, col: 0 }).getAttribute("aria-pressed"), "false", "tocar de nuevo deselecciona la letra");
		assert.equal(await confirm.isDisabled(), true, "sin selección vuelve a deshabilitarse");
		// Una forma doblada no es una línea: se avisa y no se escribe ningún intento.
		for (const point of [{ row: 0, col: 0 }, { row: 0, col: 1 }, { row: 1, col: 0 }]) await cell(point).click();
		const attemptsBefore = fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}/round/attempts/${anaUid}`));
		await confirm.click();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: "no forman una línea recta" }).waitFor();
		assert.equal(fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}/round/attempts/${anaUid}`)), attemptsBefore, "una selección que no es recta no envía nada al servidor");
		await clear.click();
		assert.equal(await ana.page.locator('[data-round-cell][aria-pressed="true"]').count(), 0, "«Limpiar» quita toda la selección");
		assert.equal(await confirm.isDisabled(), true);
		// Una línea recta equivocada: se elige, se confirma y el servidor la rechaza.
		await cell({ row: 0, col: 0 }).click();
		await cell({ row: 0, col: 1 }).click();
		await confirm.click();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: "No coincide" }).waitFor();
		assert.equal(await ana.page.locator("[data-round-feedback]").getAttribute("data-feedback-kind"), "wrong", "el error tiene su propio tono suave");
		assert.equal(await host.get(`rooms/${roomId}/round/receipts/${anaUid}`), null);
		assert.equal((await host.get(`rooms/${roomId}/round/attempts/${anaUid}`)).answerKey, "r0c0-r0c1");
		assert.equal(await ana.page.locator('[data-round-cell][aria-pressed="true"]').count(), 0, "tras confirmar la selección queda vacía");
		// S21/S26: el acierto se confirma con la palabra completa elegida letra por letra.
		const confettiAppears = ana.page.waitForSelector("[data-round-confetti]", { timeout: 15_000 });
		await new Promise((done) => setTimeout(done, 1_100)); // Server-enforced per-UID cooldown, not a test retry.
		const wordCells = Array.from({ length: chosen.normalized.length }, (_, step) => ({ row: chosen.start.row + direction.dr * step, col: chosen.start.col + direction.dc * step }));
		for (const point of wordCells) await cell(point).click();
		assert.equal(await ana.page.locator('[data-round-cell][aria-pressed="true"]').count(), wordCells.length, "toda la palabra queda marcada antes de confirmar");
		await ana.page.screenshot({ path: "/tmp/jla-live-select-player-390x844.png", fullPage: false });
		await confirm.click();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: /puntos/u }).waitFor();
		const confetti = await confettiAppears;
		assert.equal(await confetti.evaluate((node) => node.querySelectorAll("[data-confetti-piece]").length), 12, "el confeti es sólo DOM y CSS, sin librerías");
		// S27: el acierto avisa que la ronda sigue para los demás.
		assert.match(await ana.page.locator("[data-round-feedback]").innerText(), /^¡Correcto! \+[0-9]+ puntos · los demás siguen buscando$/u, "el acierto muestra «¡Correcto! +N puntos · los demás siguen buscando»");
		assert.equal(await ana.page.locator("[data-round-feedback]").getAttribute("data-feedback-kind"), "correct");
		await ana.page.screenshot({ path: "/tmp/jla-live-feedback-player-confetti-390x844.png", fullPage: true });
		assert.equal(await ana.page.locator("[data-round-confetti]").count(), 1, "hay un solo confeti a la vez");
		await ana.page.locator("[data-round-confetti]").waitFor({ state: "detached", timeout: 15_000 });
		assert.equal(await ana.page.locator("[data-round-confetti]").count(), 0, "el confeti se quita solo");
		assert.equal(Object.keys(await host.get(`rooms/${roomId}/round/receipts`)).length, 1);
		// S27: el anfitrión publica el número y la pantalla pública lo ve sin leer comprobantes.
		await admin.locator("[data-round-found]").filter({ hasText: "1 la encontraron" }).waitFor();
		await projector.page.locator("[data-round-found]").filter({ hasText: "1 la encontraron" }).waitFor();
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/round/public/found`), 1, "el contador publicado es un número");
		await ana.page.screenshot({ path: "/tmp/jla-live-round-player.png", fullPage: true });
		await ana.page.reload();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: /puntos/u }).waitFor();
		assert.equal((await publicPlayerUid(ana.page)), anaUid);
		await admin.locator("[data-round-scores]").filter({ hasText: "Ana:" }).waitFor();
		await admin.reload();
		await admin.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await admin.getByText("Administrador autorizado. Sala recuperada.", { exact: true }).waitFor();
		await admin.locator("[data-round-target]").filter({ hasText: chosen.normalized }).waitFor();
		assert.equal(await admin.getByRole("button", { name: "Iniciar ronda", exact: true }).isVisible(), false);
	});
	await step("S27: el segundo jugador también encuentra la palabra en la misma ronda y el contador llega a 2", async () => {
		const chosen = Object.values(expectedBoard.placements)[0];
		const direction = (await import("../src/core/sopa.js")).directionById(chosen.direction);
		const wordCells = Array.from({ length: chosen.normalized.length }, (_, step) => ({ row: chosen.start.row + direction.dr * step, col: chosen.start.col + direction.dc * step }));
		const brunoUid = await publicPlayerUid(bruno.page);
		const first = bruno.page.locator('[data-round-cell="0"]');
		const second = bruno.page.locator('[data-round-cell="1"]');
		await first.scrollIntoViewIfNeeded();
		const a = await first.boundingBox(); const b = await second.boundingBox();
		await bruno.page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
		await bruno.page.mouse.down();
		await bruno.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
		await bruno.page.mouse.up();
		// S26: el arrastre elige la línea completa y recién «Confirmar» la envía.
		await bruno.page.getByRole("button", { name: "Confirmar", exact: true }).click();
		await bruno.page.locator("[data-round-feedback]").filter({ hasText: "No coincide" }).waitFor();
		assert.equal((await host.get(`rooms/${roomId}/round/attempts/${brunoUid}`)).answerKey, "r0c0-r0c1", "el arrastre elegía la línea r0c0-r0c1 y «Confirmar» la envió");
		assert.equal(await bruno.page.locator('[data-round-cell][aria-pressed="true"]').count(), 0);
		// S27: el segundo jugador también encuentra la misma palabra en la misma ronda y suma
		// menos puntos, porque el reloj del servidor le da menos tiempo restante (S18).
		await new Promise((done) => setTimeout(done, 1_100)); // Enfriamiento por identidad del servidor.
		for (const point of wordCells) await bruno.page.locator(`[data-round-cell="${point.row * 12 + point.col}"]`).click();
		await bruno.page.getByRole("button", { name: "Confirmar", exact: true }).click();
		await bruno.page.locator("[data-round-feedback]").filter({ hasText: "los demás siguen buscando" }).waitFor();
		const roundReceipts = await host.get(`rooms/${roomId}/round/receipts`);
		assert.deepEqual(Object.keys(roundReceipts).sort(), [anaUid, brunoUid].sort(), "los dos comprobantes de la misma ronda existen");
		const { scoreReceipt } = await import("../src/live/round/model.js");
		const roundTimes = await host.get(`rooms/${roomId}/round/public`);
		const anaScore = scoreReceipt(roundTimes, roundReceipts[anaUid].receivedAt);
		const brunoScore = scoreReceipt(roundTimes, roundReceipts[brunoUid].receivedAt);
		assert.equal(anaScore.ok && brunoScore.ok, true, "los dos comprobantes caen dentro de la ventana");
		assert.ok(anaScore.score > brunoScore.score, `el que llega después suma menos (${anaScore.score} > ${brunoScore.score})`);
		await admin.locator("[data-round-found]").filter({ hasText: "2 la encontraron" }).waitFor();
		await projector.page.locator("[data-round-found]").filter({ hasText: "2 la encontraron" }).waitFor();
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/round/public/found`), 2, "el contador creció con el segundo acierto");
		const publicFound = await fixtures.ownerGet(`rooms/${roomId}/round/public`);
		assert.equal(JSON.stringify(publicFound).includes(anaUid), false, "el contador no expone identidades");
		// Captura completa: el contador «2 la encontraron» vive arriba, junto al reloj.
		await projector.page.screenshot({ path: "/tmp/jla-live-found-projector.png", fullPage: true });
	});
	await step("la ronda del jugador no desborda en 360x640 ni en 390x844", async () => {
		for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
			await ana.page.setViewportSize(size);
			await ana.page.locator('[data-round-cell="0"]').waitFor();
			assert.equal(await ana.page.locator("[data-round-flame]").count(), 1, "el fuego está en pantalla mientras se mide el desborde");
			assert.equal(
				await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
				true,
				`desborde horizontal a ${size.width}x${size.height}`,
			);
			// S19: el tablero de 12 × 12 tiene que verse completo, sin desplazamiento horizontal,
			// con celdas de al menos ~26 px.
			const metrics = await ana.page.evaluate(() => {
				const viewport = document.querySelector(".live-round__viewport");
				const first = document.querySelector('[data-round-cell="0"]').getBoundingClientRect();
				const last = document.querySelector('[data-round-cell="143"]').getBoundingClientRect();
				return {
					board: { width: viewport.clientWidth, scrollWidth: viewport.scrollWidth },
					cell: { width: first.width, height: first.height },
					last: { right: last.right, bottom: last.bottom, top: last.top },
					innerWidth,
				};
			});
			assert.ok(
				metrics.board.scrollWidth <= metrics.board.width + 1,
				`el tablero no necesita desplazamiento horizontal a ${size.width}px (${metrics.board.scrollWidth} > ${metrics.board.width})`,
			);
			assert.ok(metrics.cell.width >= 26, `celda de al menos 26 px a ${size.width}px: ${metrics.cell.width}`);
			assert.ok(metrics.cell.height >= 26, `celda de al menos 26 px de alto a ${size.width}px: ${metrics.cell.height}`);
			assert.ok(metrics.last.right <= metrics.innerWidth + 1, `la última columna entra en ${size.width}px: ${metrics.last.right}`);
			assert.ok(metrics.last.top >= 0, "la última fila no queda por encima del viewport");
			await ana.page.screenshot({ path: `/tmp/jla-live-round-player-${size.width}x${size.height}.png`, fullPage: true });
		}
		await ana.page.setViewportSize({ width: 390, height: 844 });
	});
	let revealedCells;
	// S21/S22: el fuego y el silencio son del teléfono del jugador y de la pantalla pública;
	// el anfitrión no tiene sonido de respuestas y la pantalla pública nunca tiene ese audio.
	await step("el fuego es chico en el teléfono, grande en la pantalla pública y el silencio es sólo del jugador", async () => {
		assert.equal(await admin.locator("[data-round-flame]").count(), 0, "el anfitrión no dibuja el fuego del jugador");
		assert.equal(await admin.locator("[data-action=feedback-mute]").count(), 0, "el anfitrión no recibe el botón de silencio del jugador");
		assert.equal(await admin.locator("[data-round-confetti]").count(), 0);
		assert.equal(await projector.page.locator("[data-action=feedback-mute]").count(), 0, "la pantalla pública nunca tiene el audio del jugador");
		const playerFlame = await ana.page.locator("[data-round-flame]").boundingBox();
		const projectorFlame = await projector.page.locator("[data-round-flame]").boundingBox();
		assert.ok(playerFlame && playerFlame.height > 0 && playerFlame.width > 0, "el teléfono dibuja su fuego");
		assert.ok(projectorFlame && projectorFlame.height >= playerFlame.height * 2, `fuego grande en la pantalla pública (${projectorFlame?.height} vs ${playerFlame?.height})`);
		const firstCell = await ana.page.locator('[data-round-cell="0"]').boundingBox();
		assert.ok(playerFlame.y + playerFlame.height <= firstCell.y + 1, "el fuego va sobre el tablero en el flujo, no encima de las celdas");
		assert.equal(await ana.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "sin desborde horizontal con el fuego a 390x844");
		const flame = await ana.page.locator("[data-round-flame]").evaluate((node) => ({
			scale: Number(node.style.getPropertyValue("--flame-scale")),
			flicker: node.style.getPropertyValue("--flame-flicker"),
			stage: node.dataset.flameStage,
		}));
		assert.match(flame.stage, /^(yellow|orange|red|ember)$/u, `etapa del fuego: ${flame.stage}`);
		assert.ok(flame.scale > 0 && flame.scale <= 1, `tamaño acotado del fuego: ${flame.scale}`);
		assert.match(flame.flicker, /^[0-9]+ms$/u);
		// El fuego se recalcula con el reloj local: no hay ninguna escritura por segundo (S7).
		const roundBefore = fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}/round/hint`));
		// La primera palabra dura 180 s para recibir a los dos jugadores, así que el tamaño
		// cuantizado a dos decimales necesita unos segundos para mostrar que encoge.
		await new Promise((done) => setTimeout(done, 4_000));
		const after = await ana.page.locator("[data-round-flame]").evaluate((node) => ({ scale: Number(node.style.getPropertyValue("--flame-scale")), stage: node.dataset.flameStage }));
		if (after.stage !== "ember") assert.ok(after.scale < flame.scale, `el fuego encoge con el reloj local (${flame.scale} -> ${after.scale})`);
		assert.equal(fixtures.snapshotHash(await fixtures.ownerGet(`rooms/${roomId}/round/hint`)), roundBefore, "el fuego no escribe nada en la base");
		await ana.page.screenshot({ path: "/tmp/jla-live-flame-player-390x844.png", fullPage: true });
		await projector.page.screenshot({ path: "/tmp/jla-live-flame-projector.png", fullPage: true });
		// S22: con movimiento reducido no hay parpadeo ni destello; tamaño y color siguen.
		await projector.page.emulateMedia({ reducedMotion: "reduce" });
		await projector.page.waitForFunction(() => getComputedStyle(document.querySelector(".live-round__flame-core")).animationName === "none", null, { timeout: 10_000 });
		const reducedScale = await projector.page.locator("[data-round-flame]").evaluate((node) => node.style.getPropertyValue("--flame-scale"));
		assert.ok(Number(reducedScale) > 0, "con movimiento reducido el tamaño del fuego sigue cambiando");
		await projector.page.emulateMedia({ reducedMotion: "no-preference" });
		await projector.page.waitForFunction(() => getComputedStyle(document.querySelector(".live-round__flame-core")).animationName !== "none", null, { timeout: 10_000 });
	});
	await step("la solución revelada aparece en el teléfono y en la pantalla pública", async () => {
		const chosen = Object.values(expectedBoard.placements)[0];
		const direction = (await import("../src/core/sopa.js")).directionById(chosen.direction);
		revealedCells = Array.from({ length: chosen.normalized.length }, (_, step) => (chosen.start.row + direction.dr * step) * 12 + chosen.start.col + direction.dc * step);
		// El anfitrión termina la palabra y recién entonces puede revelar la ubicación (S15).
		assert.equal(await admin.getByRole("button", { name: "Mostrar solución", exact: true }).isVisible(), false, "no se revela con la ronda en curso");
		await admin.getByRole("button", { name: "Terminar la ronda ahora", exact: true }).click();
		assert.equal(await ana.page.locator("[data-reveal=true]").count(), 0, "antes de revelar el jugador no ve la ubicación");
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/round/reveal`), null, "nada se escribe antes de la acción del anfitrión");
		await admin.getByRole("button", { name: "Mostrar solución", exact: true }).click();
		const markedCells = (page) => page.evaluate(() => [...document.querySelectorAll("[data-round-cell]")].map((cell, index) => cell.dataset.reveal === "true" ? index : -1).filter((index) => index >= 0));
		await ana.page.waitForFunction((expected) => {
			const marked = [...document.querySelectorAll("[data-round-cell]")].map((cell, index) => cell.dataset.reveal === "true" ? index : -1).filter((index) => index >= 0);
			return JSON.stringify(marked) === JSON.stringify(expected);
		}, revealedCells);
		assert.deepEqual(await markedCells(ana.page), revealedCells, "el teléfono marca exactamente las celdas de la palabra");
		await projector.page.waitForFunction((expected) => {
			const marked = [...document.querySelectorAll("[data-round-cell]")].map((cell, index) => cell.dataset.reveal === "true" ? index : -1).filter((index) => index >= 0);
			return JSON.stringify(marked) === JSON.stringify(expected);
		}, revealedCells);
		assert.deepEqual(await markedCells(projector.page), revealedCells, "la pantalla pública marca las mismas celdas");
		const end = { row: chosen.start.row + direction.dr * (chosen.normalized.length - 1), col: chosen.start.col + direction.dc * (chosen.normalized.length - 1) };
		const storedReveal = await fixtures.ownerGet(`rooms/${roomId}/round/reveal`);
		assert.equal(storedReveal.answer, `r${chosen.start.row}c${chosen.start.col}-r${end.row}c${end.col}`, "la revelación es la solución privada del servidor");
		assert.equal(typeof storedReveal.at, "number");
		assert.equal(await admin.getByRole("button", { name: "Mostrar solución", exact: true }).isVisible(), false, "revelar no se repite");
		assert.equal((await ana.page.locator("[data-round-cell]").count()), 144);
		await ana.page.screenshot({ path: "/tmp/jla-live-round-revealed-player.png", fullPage: true });
		await projector.page.screenshot({ path: "/tmp/jla-live-round-revealed-projector.png", fullPage: true });
	});
	let totalScore;
	await step("segunda palabra: ranking parcial entre rondas y acumulado del jugador", async () => {
		const firstRoundScore = Number((await admin.locator("[data-round-scores]").innerText()).match(/([0-9]+) puntos/u)[1]);
		const chosen = Object.values(expectedBoard.placements)[0];
		// La ronda ya está cerrada y revelada: el anfitrión archiva y anuncia la siguiente (S13).
		await admin.getByRole("button", { name: "Siguiente palabra", exact: true }).click();
		await admin.locator("[data-round-progress]").filter({ hasText: "Palabra 2 de 10" }).waitFor();
		assert.equal(await admin.locator("#round-word option").allInnerTexts().then((texts) => texts.includes(Object.values(expectedBoard.placements)[0].normalized)), false, "la palabra jugada ya no se ofrece");
		assert.equal(await host.get(`rooms/${roomId}/round/public`), null, "la ronda archivada ya no vive en la sala");
		assert.equal(Object.keys(await host.get(`rooms/${roomId}/rounds`)).length, 1, "la primera ronda quedó archivada");

		// Ranking parcial en la pantalla pública y acumulado propio en el teléfono.
		await projector.page.locator("[data-round-ranking]").filter({ hasText: "Ana" }).waitFor();
		assert.match(await projector.page.locator("[data-round-ranking]").innerText(), /^1\. Ana · [0-9]+ puntos$/mu);
		await ana.page.locator("[data-round-accumulated]").filter({ hasText: `Tu acumulado: ${firstRoundScore} puntos` }).waitFor();
		await ana.page.locator("[data-round-status]").filter({ hasText: "Esperando la próxima palabra" }).waitFor();
		// Entre rondas la palabra revelada sigue visible hasta que empieza la próxima (S15).
		assert.deepEqual(
			await ana.page.evaluate(() => [...document.querySelectorAll("[data-round-cell]")].map((cell, index) => cell.dataset.reveal === "true" ? index : -1).filter((index) => index >= 0)),
			revealedCells,
			"la revelación archivada sigue marcada entre rondas",
		);
		assert.equal(typeof (await fixtures.ownerGet(`rooms/${roomId}/rounds/0/reveal`)).answer, "string", "el archivo conserva la revelación");

		// Segunda palabra del tablero aprobado, con la misma duración editable.
		const second = Object.values(expectedBoard.placements)[1];
		const direction = (await import("../src/core/sopa.js")).directionById(second.direction);
		const end = { row: second.start.row + direction.dr * (second.normalized.length - 1), col: second.start.col + direction.dc * (second.normalized.length - 1) };
		await admin.locator("#round-word").selectOption(second.wordId);
		await admin.getByRole("button", { name: "Iniciar ronda" }).click();
		await ana.page.locator("[data-round-target]").filter({ hasText: second.normalized }).waitFor();
		assert.equal((await host.get(`rooms/${roomId}/round/public`)).target, second.normalized);
		assert.equal(await ana.page.locator("[data-reveal=true]").count(), 0, "la palabra nueva no hereda la solución anterior");
		assert.equal(chosen.normalized === second.normalized, false);
		await new Promise((done) => setTimeout(done, 1_100)); // Enfriamiento por identidad del servidor.
		// S26: la palabra entera se elige letra por letra y se envía con «Confirmar».
		const secondCells = Array.from({ length: second.normalized.length }, (_, step) => ({ row: second.start.row + direction.dr * step, col: second.start.col + direction.dc * step }));
		for (const point of secondCells) await ana.page.locator(`[data-round-cell="${point.row * 12 + point.col}"]`).click();
		await ana.page.getByRole("button", { name: "Confirmar", exact: true }).click();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: /puntos/u }).waitFor();
		await admin.locator("[data-round-scores]").filter({ hasText: "Ana:" }).waitFor();
		// L26: el acumulado del jugador incluye el puntaje ya acreditado de la ronda en curso.
		const liveAccumulated = Number((await ana.page.locator("[data-round-accumulated]").innerText()).match(/Tu acumulado: ([0-9]+) puntos/u)[1]);
		assert.ok(liveAccumulated > firstRoundScore, `el acumulado incluye la ronda viva (${firstRoundScore} → ${liveAccumulated})`);

		// Se archiva también la segunda palabra: el acumulado ya es el total de la partida.
		await admin.getByRole("button", { name: "Terminar la ronda ahora", exact: true }).click();
		await admin.getByRole("button", { name: "Siguiente palabra", exact: true }).click();
		await admin.locator("[data-round-progress]").filter({ hasText: "Palabra 3 de 10" }).waitFor();
		assert.equal(Object.keys(await host.get(`rooms/${roomId}/rounds`)).length, 2, "las dos rondas quedaron archivadas");
		await ana.page.locator("[data-round-accumulated]").filter({ hasText: "Tu acumulado" }).waitFor();
		totalScore = Number((await ana.page.locator("[data-round-accumulated]").innerText()).match(/Tu acumulado: ([0-9]+) puntos/u)[1]);
		assert.ok(totalScore > firstRoundScore, `el acumulado crece con la segunda palabra (${firstRoundScore} → ${totalScore})`);
		assert.match(await projector.page.locator("[data-round-ranking]").innerText(), new RegExp(`1\\. Ana · ${totalScore} puntos`, "u"));
		await ana.page.screenshot({ path: "/tmp/jla-live-round-player-acumulado.png", fullPage: true });
	});
	await step("en los últimos cinco segundos el teléfono que no respondió ve la pista sin ver la solución", async () => {
		// S17/S29: palabra corta (12 s) para que los últimos cinco segundos lleguen a los 7 s.
		// Bruno no respondió esta ronda, así que es quien tiene que ver la pista marcada.
		const third = Object.values(expectedBoard.placements)[2];
		const direction = (await import("../src/core/sopa.js")).directionById(third.direction);
		const wordCells = Array.from({ length: third.normalized.length }, (_, index) => (third.start.row + direction.dr * index) * 12 + third.start.col + direction.dc * index);
		const markedCells = (page) => page.evaluate(() => [...document.querySelectorAll("[data-round-cell]")]
			.map((cell, index) => (cell.dataset.hint === "true" ? index : -1)).filter((index) => index >= 0));
		await admin.locator("#round-word").selectOption(third.wordId);
		await admin.locator("#round-duration").fill("12");
		await admin.getByRole("button", { name: "Iniciar ronda" }).click();
		await bruno.page.locator("[data-round-target]").filter({ hasText: third.normalized }).waitFor();
		assert.equal(await bruno.page.locator("[data-hint=true]").count(), 0, "al abrir la palabra todavía no hay pista");
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/round/hint`), null, "la pista no se escribe antes de los últimos cinco segundos");
		// S29: al abrir la palabra quedan más de cinco segundos, así que la pista no puede existir.
		const openedRound = await fixtures.ownerGet(`rooms/${roomId}/round/public`);
		const remainingAtOpen = openedRound.openedAt + openedRound.durationMs - Date.now();
		assert.ok(remainingAtOpen > 5_000, `al abrir la ronda quedan más de cinco segundos (${remainingAtOpen} ms)`);
		// Una sola escritura del anfitrión a mitad de ronda: el servidor la valida y el jugador la ve.
		await bruno.page.waitForFunction((expected) => {
			const marked = [...document.querySelectorAll("[data-round-cell]")]
				.map((cell, index) => (cell.dataset.hint === "true" ? index : -1)).filter((index) => index >= 0);
			return marked.length >= 1 && marked.length <= 2 && marked.every((index) => expected.includes(index));
		}, wordCells, { timeout: 20_000 });
		// S29: la pista aparece recién cuando faltan cinco segundos, no antes.
		const hintedRound = await fixtures.ownerGet(`rooms/${roomId}/round/public`);
		const remainingAtHint = hintedRound.openedAt + hintedRound.durationMs - Date.now();
		assert.ok(remainingAtHint <= 5_500, `la pista aparece en los últimos cinco segundos (${remainingAtHint} ms)`);
		const hintOnPlayer = await markedCells(bruno.page);
		assert.ok(hintOnPlayer.length >= 1 && hintOnPlayer.length <= 2, `una o dos celdas marcadas: ${hintOnPlayer.join(", ")}`);
		assert.equal(hintOnPlayer.every((index) => wordCells.includes(index)), true, "sólo celdas de la palabra anunciada");
		if (hintOnPlayer.length === 2) {
			const [first, second] = hintOnPlayer.map((index) => wordCells.indexOf(index));
			assert.ok(Math.abs(first - second) >= 2, "las dos celdas de la pista no son contiguas");
		}
		assert.equal(await bruno.page.locator("[data-reveal=true]").count(), 0, "la pista no es la solución revelada");
		await bruno.page.locator("[data-round-hint-note]").filter({ hasText: "Pista de los últimos segundos" }).waitFor();
		await projector.page.waitForFunction((expected) => {
			const marked = [...document.querySelectorAll("[data-round-cell]")]
				.map((cell, index) => (cell.dataset.hint === "true" ? index : -1)).filter((index) => index >= 0);
			return marked.length >= 1 && marked.every((index) => expected.includes(index));
		}, wordCells, { timeout: 20_000 });
		assert.deepEqual(await markedCells(projector.page), hintOnPlayer, "la pantalla pública marca las mismas celdas");
		const storedHint = await fixtures.ownerGet(`rooms/${roomId}/round/hint`);
		assert.equal(typeof storedHint.at, "number", "la marca de la pista la pone el servidor");
		assert.deepEqual([storedHint.cell0, storedHint.cell1].filter((cell) => Number.isInteger(cell)), hintOnPlayer);
		assert.equal(storedHint.cell2, undefined, "nunca hay una tercera celda");
		await bruno.page.screenshot({ path: "/tmp/jla-live-round-hint-player.png", fullPage: true });

		// La pista desaparece cuando empieza la palabra siguiente: se archiva la ronda y se apaga.
		const closeButton = admin.getByRole("button", { name: "Terminar la ronda ahora", exact: true });
		if (await closeButton.isVisible()) await closeButton.click();
		await admin.getByRole("button", { name: "Siguiente palabra", exact: true }).click();
		await admin.locator("[data-round-progress]").filter({ hasText: "Palabra 4 de 10" }).waitFor();
		await bruno.page.waitForFunction(() => document.querySelectorAll("[data-hint=true]").length === 0, null, { timeout: 10_000 });
		assert.equal(await bruno.page.locator("[data-hint=true]").count(), 0, "la pista de la ronda archivada se apaga");
		assert.equal(await bruno.page.locator("[data-round-hint-note]").isVisible(), false);
	});
	await step("expulsión libera cupo y no cambia la identidad expulsada al recargar", async () => {
		const uid = await publicPlayerUid(bruno.page);
		await admin.getByRole("button", { name: "Expulsar a Bruno", exact: true }).click();
		await bruno.page.getByRole("alert").filter({ hasText: "sacó de esta sala" }).waitFor();
		await bruno.page.reload();
		await bruno.page.getByRole("alert").filter({ hasText: "sacó de esta sala" }).waitFor();
		assert.ok((await publicPlayerUid(bruno.page)) === uid);
		assert.equal(Object.keys(await host.get(`rooms/${roomId}/members`)).length, 1);
		// T6b/S16: la expulsión también es un final sin salida al resto de la aplicación.
		await bruno.page.getByText("¡Gracias por tu participación!", { exact: true }).waitFor();
		assert.equal(await bruno.page.locator('a[href^="#/"]').count(), 0, "la identidad expulsada no recibe enlaces de navegación");
	});
	await step("fin de partida: finaliza con ronda viva, muestra el podio y borra sin descarga", async () => {
		// Ana vuelve a su lugar para comprobar el estado final del participante.
		await ana.page.goto(joinUrl);
		await ana.page.getByText("Volviste a tu lugar con la misma identidad y alias.", { exact: true }).waitFor();
		await admin.getByText("1/30 participantes · 1 conectados", { exact: true }).waitFor();

		// S25: se finaliza a mitad de ronda. La ronda viva se cierra con el reloj del servidor y se
		// archiva con los aciertos ya acreditados; recién entonces la sala pasa a FINISHED.
		const fourth = Object.values(expectedBoard.placements)[3];
		const direction = (await import("../src/core/sopa.js")).directionById(fourth.direction);
		const end = { row: fourth.start.row + direction.dr * (fourth.normalized.length - 1), col: fourth.start.col + direction.dc * (fourth.normalized.length - 1) };
		await admin.locator("#round-word").selectOption(fourth.wordId);
		await admin.locator("#round-duration").fill("60");
		await admin.getByRole("button", { name: "Iniciar ronda" }).click();
		await ana.page.locator("[data-round-target]").filter({ hasText: fourth.normalized }).waitFor();
		await new Promise((done) => setTimeout(done, 1_100)); // Enfriamiento por identidad del servidor.
		// S26: también la última palabra se elige completa y se envía con «Confirmar».
		const fourthCells = Array.from({ length: fourth.normalized.length }, (_, step) => ({ row: fourth.start.row + direction.dr * step, col: fourth.start.col + direction.dc * step }));
		for (const point of fourthCells) await ana.page.locator(`[data-round-cell="${point.row * 12 + point.col}"]`).click();
		await ana.page.getByRole("button", { name: "Confirmar", exact: true }).click();
		await ana.page.locator("[data-round-feedback]").filter({ hasText: /puntos/u }).waitFor();
		const livePoints = Number((await ana.page.locator("[data-round-feedback]").innerText()).match(/\+\s?([0-9]+)/u)[1]);
		const finalTotal = totalScore + livePoints;
		const esCl = (value) => new Intl.NumberFormat("es-CL").format(value);

		// S25: ya no hay descarga de CSV. El botón nuevo finaliza y muestra los resultados.
		let downloads = 0;
		const countDownload = () => { downloads += 1; };
		admin.on("download", countDownload);
		await admin.getByRole("button", { name: "Finalizar juego", exact: true }).click();
		await admin.getByRole("heading", { name: "Resultados finales", exact: true }).waitFor();
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/meta/status`), "FINISHED", "la sala queda finalizada");
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/meta/locked`), true, "finalizada y bloqueada en una sola escritura");
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}/round`), null, "la ronda viva se cerró y archivó antes de finalizar");
		assert.equal(Object.keys(await fixtures.ownerGet(`rooms/${roomId}/rounds`)).length, 4, "la ronda en curso cuenta en el archivo");
		assert.equal(await admin.getByRole("button", { name: "Borrar partida", exact: true }).isVisible(), true);

		// El podio del proyector trae a Ana con su total; el teléfono ve su puesto y su puntaje.
		await projector.page.locator("[data-live-podium]").filter({ hasText: "Ana" }).waitFor();
		await projector.page.locator("[data-live-podium]").filter({ hasText: esCl(finalTotal) }).waitFor();
		assert.match(await projector.page.locator("[data-live-podium]").innerText(), /🥇/u, "el podio muestra la medalla del primer puesto");
		assert.match(await projector.page.locator("[data-live-results]").innerText(), new RegExp(`1\\. Ana · ${esCl(finalTotal)} puntos`, "u"));
		await ana.page.getByText("¡Gracias por tu participación!", { exact: true }).waitFor();
		assert.equal(await ana.page.locator("[data-live-final-score]").innerText(), `Quedaste 1º de 1 · ${esCl(finalTotal)} puntos`);
		// S16/S25: los resultados no dejan nada vivo en el DOM y la pantalla pública no recibe
		// ninguna acción del anfitrión.
		assert.equal(await projector.page.locator("[data-action=finish],[data-action=delete-game]").count(), 0, "la pantalla pública no recibe acciones del anfitrión");
		assert.equal(await admin.getByRole("button", { name: "Finalizar juego", exact: true }).count(), 0, "en los resultados ya no se vuelve a finalizar");
		assert.equal(await projector.page.locator("[data-round-cell]").count(), 0, "sin grilla en los resultados");
		assert.equal(await projector.page.locator("[data-round-target]").count(), 0, "sin palabra anunciada en los resultados");
		assert.equal(await projector.page.locator("[data-round-timer]").count(), 0, "sin reloj en los resultados");
		assert.equal(await projector.page.locator("[data-round-flame]").count(), 0, "sin fuego en los resultados");
		assert.equal(await projector.page.locator("[data-live-code]").count(), 0, "sin código de sala en los resultados");
		assert.equal(await projector.page.locator("[data-live-qr]").count(), 0, "sin QR en los resultados");
		await projector.page.screenshot({ path: "/tmp/jla-live-results-projector-1280x800.png", fullPage: true });
		await ana.page.screenshot({ path: "/tmp/jla-live-results-player-390x844.png", fullPage: true });
		await admin.screenshot({ path: "/tmp/jla-live-results-admin.png", fullPage: true });
		assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, "los resultados del anfitrión no desbordan");

		// Un anfitrión que vuelve con el código de una sala finalizada ve los resultados y el
		// borrado, nunca una sala en vivo (S25).
		const reenter = await newPage();
		await reenter.page.goto(`${origin}/#/juego/sopa/admin?modo=emulador&sala=${code}`);
		await reenter.page.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await reenter.page.getByRole("heading", { name: "Resultados finales", exact: true }).waitFor();
		assert.equal(await reenter.page.getByRole("button", { name: "Borrar partida", exact: true }).isVisible(), true);
		assert.equal(await reenter.page.locator("[data-round-cell]").count(), 0, "la sala finalizada no vuelve a mostrar la grilla");
		await reenter.context.close();

		// «Borrar partida» borra sala, código e índice directamente, sin descarga previa.
		await admin.getByRole("button", { name: "Borrar partida", exact: true }).click();
		await admin.getByRole("alert").filter({ hasText: "La partida se borró" }).waitFor();
		await projector.page.getByRole("alert").filter({ hasText: "La partida terminó" }).waitFor();
		assert.equal(downloads, 0, "S25: nunca se descarga el ranking");
		admin.off("download", countDownload);
		// S16: jugador y pantalla ven un final sin «Volver al inicio», sin acceso a los juegos y
		// sin restos de la partida: la grilla, la palabra, el reloj, el ranking, el código y el QR
		// se quitan del DOM, no se tapan.
		for (const page of [ana.page, projector.page]) {
			await page.getByText("¡Gracias por tu participación!", { exact: true }).waitFor();
			assert.equal(await page.locator('a[href^="#/"]').count(), 0, "ni la portada ni los juegos clásicos están enlazados");
			assert.equal(await page.locator('a[href*="/juego/"]').count(), 0, "ningún enlace a los juegos clásicos");
			assert.equal(await page.locator("header a, header .brand-mark a").count(), 0, "el logo del encabezado no navega");
			assert.equal(await page.getByRole("link", { name: "Volver al inicio" }).count(), 0);
			assert.equal(await page.getByRole("button", { name: "Volver al inicio" }).count(), 0);
			assert.equal(await page.locator("[data-round-cell]").count(), 0, "la grilla no queda en el DOM");
			assert.equal(await page.locator("[data-round-target]").count(), 0, "la palabra anunciada no queda en el DOM");
			assert.equal(await page.locator("[data-round-timer]").count(), 0, "el reloj no queda en el DOM");
			assert.equal(await page.locator("[data-round-ranking]").count(), 0, "el ranking no queda en el DOM");
			assert.equal(await page.locator("[data-live-code]").count(), 0, "el código de la sala no queda en el DOM");
			assert.equal(await page.locator("[data-live-qr]").count(), 0, "el QR no queda en el DOM");
			assert.equal(await page.locator("[data-music]").count(), 0, "los controles de la partida se retiran");
		}
		assert.match(await ana.page.locator("[data-live-final-score]").innerText(), new RegExp(`^Quedaste 1º de 1 · ${esCl(finalTotal)} puntos$`, "u"));
		await ana.page.screenshot({ path: "/tmp/jla-live-final-player.png", fullPage: true });
		await projector.page.screenshot({ path: "/tmp/jla-live-final-projector.png", fullPage: true });
		assert.equal(await admin.getByRole("link", { name: "Volver al inicio" }).isVisible(), true, "el anfitrión conserva su salida al inicio");
		assert.equal(await fixtures.ownerGet(`rooms/${roomId}`), null, "la sala y sus puntajes ya no existen");
		assert.equal(await fixtures.ownerGet(`roomCodes/${code}`), null, "el código queda libre");
		assert.equal(await fixtures.ownerGet(`hostRooms/${host.uid}/${roomId}`), null, "el índice no queda huérfano");

		await admin.goto(`${origin}/#/juego/sopa`);
		await admin.locator("main#contenido").waitFor();
		assert.equal(await admin.locator(".live-lobby").count(), 0);
	});
	// S24/S23: un navegador nuevo (sin tablero local) entra con Google y recibe la sala sola,
	// con el tablero que quedó guardado en la cuenta del anfitrión.
	let fresh;
	let savedRoomCode;
	await step("un navegador nuevo sin tablero local recibe la sala automática desde la cuenta", async () => {
		fresh = await newPage();
		await fresh.page.goto(`${origin}/#/juego/sopa/admin?modo=emulador`);
		assert.equal(await fresh.page.evaluate(() => localStorage.getItem("jla.v2.sopa.liveSetup")), null, "este navegador no tiene tablero local");
		await fresh.page.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await fresh.page.locator("[data-live-code]").waitFor({ state: "visible" });
		savedRoomCode = (await fresh.page.locator("[data-live-code]").innerText()).trim();
		assert.match(savedRoomCode, /^[0-9]{6}$/u, "el código aparece solo después de entrar");
		await fresh.page.locator("[data-live-qr]").waitFor({ state: "visible" });
		const summary = await fresh.page.locator("[data-live-board-summary]").innerText();
		assert.match(summary, /Fácil/u, "el resumen dice la dificultad");
		assert.match(summary, /PRIVADAPRUEB/u, "el resumen muestra las palabras del tablero guardado");
		await fresh.page.screenshot({ path: "/tmp/jla-live-host-auto-room.png", fullPage: true });
		await fresh.page.setViewportSize({ width: 1280, height: 900 });
		await fresh.page.screenshot({ path: "/tmp/jla-live-host-auto-room-1280x900.png", fullPage: true });
		// Nunca una segunda sala: la sesión del anfitrión tiene una sola sala activa.
		assert.deepEqual(Object.keys(await fixtures.ownerGet(`hostRooms/${host.uid}`)), [
			(await fixtures.ownerGet(`roomCodes/${savedRoomCode}`)).roomId,
		]);
	});
	await step("una segunda sesión del anfitrión recupera la sala activa en vez de crear otra", async () => {
		const second = await newPage();
		await second.page.goto(`${origin}/#/juego/sopa/admin?modo=emulador`);
		await second.page.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await second.page.getByText("Administrador autorizado. Sala recuperada.", { exact: true }).waitFor();
		assert.equal((await second.page.locator("[data-live-code]").innerText()).trim(), savedRoomCode, "reutiliza la sala activa");
		assert.deepEqual(Object.keys(await fixtures.ownerGet(`hostRooms/${host.uid}`)), [
			(await fixtures.ownerGet(`roomCodes/${savedRoomCode}`)).roomId,
		]);
	});
	await step("«Cambiar tablero» borra la sala vacía y abre el configurador", async () => {
		const oldRoomId = (await fixtures.ownerGet(`roomCodes/${savedRoomCode}`)).roomId;
		const before = fixtures.snapshotHash(await fixtures.ownerGet(`hostBoards/${host.uid}`));
		await fresh.page.getByRole("button", { name: "Cambiar tablero", exact: true }).click();
		await fresh.page.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(new URL(fresh.page.url()).hash, "#/juego/sopa/multijugador");
		assert.equal(await fixtures.ownerGet(`rooms/${oldRoomId}`), null, "la sala vacía se borra entera");
		assert.equal(await fixtures.ownerGet(`roomCodes/${savedRoomCode}`), null, "el código queda libre");
		assert.equal(await fixtures.ownerGet(`hostRooms/${host.uid}/${oldRoomId}`), null, "el índice no queda huérfano");
		assert.equal(fixtures.snapshotHash(await fixtures.ownerGet(`hostBoards/${host.uid}`)), before, "el tablero de la cuenta no se borra");
	});
	await step("volver del configurador crea una sala nueva con el tablero nuevo", async () => {
		await fresh.page.getByRole("textbox", { name: "Palabra 2", exact: true }).fill("CAMBIADA");
		await fresh.page.getByRole("button", { name: /Generar 3 variantes/u }).click();
		await fresh.page.getByRole("button", { name: "Aprobar esta variante", exact: true }).click();
		const newBoard = await fresh.page.evaluate(async () => {
			const storage = await import("/src/core/sopa-live-storage.js");
			const api = await import("/src/live/lobby/index.js");
			return api.prepareBoardArtifact(storage.readStoredLiveSetup().state).board;
		});
		await fresh.page.locator("[data-live-launch]").click();
		await fresh.page.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await fresh.page.locator("[data-live-code]").waitFor({ state: "visible" });
		const newCode = (await fresh.page.locator("[data-live-code]").innerText()).trim();
		assert.match(newCode, /^[0-9]{6}$/u);
		assert.notEqual(newCode, savedRoomCode, "vuelve con una sala nueva y su propio código");
		await fresh.page.locator("[data-live-board-summary]").filter({ hasText: "CAMBIADA" }).waitFor();
		const newRoomId = (await fixtures.ownerGet(`roomCodes/${newCode}`)).roomId;
		const stored = await host.get(`rooms/${newRoomId}/board`);
		assert.equal(stored.grid, newBoard.grid, "la sala nueva usa el tablero recién aprobado");
		assert.notEqual(stored.grid, expectedBoard.grid);
		assert.equal((await fixtures.ownerGet(`hostBoards/${host.uid}`)).grid, newBoard.grid, "la cuenta guardó el tablero nuevo");
		assert.equal(await fresh.page.getByRole("button", { name: "Cambiar tablero", exact: true }).isDisabled(), false, "antes de la primera ronda todavía se puede cambiar");
	});
	await step("un anfitrión sin nada guardado recibe el tablero por defecto de S20 en Fácil", async () => {
		// Fixture: se borran la sala activa y el tablero de la cuenta (bypass del dueño) para
		// representar la primera vez de un anfitrión recién autorizado.
		const activeCode = (await fresh.page.locator("[data-live-code]").innerText()).trim();
		const activeRoomId = (await fixtures.ownerGet(`roomCodes/${activeCode}`)).roomId;
		await fixtures.ownerSet(`hostBoards/${host.uid}`, null);
		await fixtures.ownerSet(`hostRooms/${host.uid}/${activeRoomId}`, null);
		await fixtures.ownerSet(`roomCodes/${activeCode}`, null);
		await fixtures.ownerSet(`rooms/${activeRoomId}`, null);
		const first = await newPage();
		await first.page.goto(`${origin}/#/juego/sopa/admin?modo=emulador`);
		assert.equal(await first.page.evaluate(() => localStorage.getItem("jla.v2.sopa.liveSetup")), null);
		await first.page.getByRole("button", { name: "Entrar como administrador de prueba" }).click();
		await first.page.locator("[data-live-code]").waitFor({ state: "visible" });
		const summary = await first.page.locator("[data-live-board-summary]").innerText();
		assert.match(summary, /Fácil/u);
		for (const word of ["LUCAS", "ISAIAS", "GRACIA", "JUICIO", "URGENCIA", "COMA", "PREDICAR", "MENSAJE", "TIEMPO", "PAUSA"]) {
			assert.equal(summary.includes(word), true, `el tablero por defecto trae ${word}`);
		}
		const firstCode = (await first.page.locator("[data-live-code]").innerText()).trim();
		const firstRoomId = (await fixtures.ownerGet(`roomCodes/${firstCode}`)).roomId;
		const board = await host.get(`rooms/${firstRoomId}/board`);
		assert.equal(board.size, 12);
		assert.deepEqual(
			Object.values(board.placements).map((placement) => placement.normalized).sort(),
			["COMA", "GRACIA", "ISAIAS", "JUICIO", "LUCAS", "MENSAJE", "PAUSA", "PREDICAR", "TIEMPO", "URGENCIA"],
			"la sala por defecto usa las diez palabras de S20",
		);
		assert.equal((await fixtures.ownerGet(`hostBoards/${host.uid}`)).grid, board.grid, "el tablero por defecto también se guarda en la cuenta");
		await first.page.screenshot({ path: "/tmp/jla-live-host-default-room.png", fullPage: true });
	});
	assert.deepEqual(problems, [], "sin errores de página ni tráfico fuera de los servicios locales");
	console.log(`PASS - ${passed.length} comprobaciones públicas de lobby local; no prueba de hardware ni aprobación de producción.`);
} catch (error) {
	console.error(`FAIL después de ${passed.length} comprobaciones: ${error.message}`);
	process.exitCode = 1;
} finally {
	try { await browser?.close(); } catch (error) { console.error(`FAIL browser cleanup: ${error.message}`); process.exitCode = 1; }
	try { await closeFixtures?.(); } catch (error) { console.error(`FAIL fixture cleanup: ${error.message}`); process.exitCode = 1; }
	if (server) {
		server.closeAllConnections();
		await new Promise((done, reject) => server.close((error) => error ? reject(error) : done())).catch((error) => { console.error(`FAIL server cleanup: ${error.message}`); process.exitCode = 1; });
	}
}
