#!/usr/bin/env node
// Prueba del sitio publicado **sin** tocar Firebase real ni Google.
//
//   node tests/live-public-browser.mjs
//
// El modo público se resuelve por origen y ruta exactos más el interruptor de compilación
// (`LIVE_PUBLIC_ENABLED`, **`true`** en el repositorio desde la publicación). Este archivo
// intercepta con Playwright el origen publicado `https://d-yanez.github.io/jla-dinamicas-biblicas/`,
// sirve el checkout local desde el repositorio y, para probar el camino fallido sin encender nada,
// reescribe **sólo en la prueba** la respuesta de `src/live/lobby/config.js` para que el
// interruptor llegue al navegador apagado (no hay override de producción ni parámetro de enlace).
// Después comprueba, contra la red observada:
//
// 1. Con el interruptor apagado, las rutas Live del sitio publicado fallan cerradas con el mensaje
//    del interruptor y **no piden** ningún recurso de Firebase ni de Google; con el interruptor
//    encendido ninguna comprobación de este archivo abre el SDK, y todo pedido a
//    firebaseio.com, firebaseapp.com, googleapis.com, gstatic.com o google.com se aborta y se
//    informa como fallo si alguno hubiera salido.
// 2. La portada y los juegos clásicos siguen funcionando en ese origen sin cargar el SDK.
// 3. Los textos del modo público son neutros, el anfitrión entra con Google y la cuenta no
//    autorizada muestra su UID con un botón de copiar.
// 4. El QR del modo público codifica exactamente el enlace de ingreso publicado.
// 5. 360x640 y 390x844 no desbordan horizontalmente en la vista fallida.
//
// No se publica nada y ningún pedido sale de la máquina: todo lo que no sea el sitio
// interceptado se aborta y se informa como fallo.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SITE_ORIGIN = "https://d-yanez.github.io";
const BASE_PATH = "/jla-dinamicas-biblicas/";
const SITE = `${SITE_ORIGIN}${BASE_PATH}`;
const DISABLED_MESSAGE = "El modo en vivo todavía no está habilitado";
// Endpoints reales del SDK y servicios de Google; nunca el módulo local `lobby/firebase.js`.
const FORBIDDEN = /(?:firebaseio\.com|firebaseapp\.com|googleapis\.com|gstatic\.com|google\.com|jla-live-firebase\.js)/iu;
// Hosts que se abortan explícitamente, uno por uno, antes de resolver el pedido local.
const FORBIDDEN_HOSTS = /^(?:[\w-]+\.)*(?:firebaseio\.com|firebaseapp\.com|googleapis\.com|gstatic\.com|google\.com)$/iu;
const PUBLIC_CONFIG_PATH = "/src/live/lobby/config.js";
const PUBLIC_SWITCH_ON = "export const LIVE_PUBLIC_ENABLED = true;";
const PUBLIC_SWITCH_OFF = "export const LIVE_PUBLIC_ENABLED = false;";
const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".webmanifest": "application/manifest+json",
	".woff2": "font/woff2",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
};

const served = [];
const external = [];
const problems = [];
const passed = [];

async function step(name, run) {
	await run();
	passed.push(name);
	console.log(`ok - ${name}`);
}

/** Copia servida con el interruptor apagado: reescritura de la prueba, nunca del repositorio. */
function withPublicSwitchOff(target, body) {
	if (target !== PUBLIC_CONFIG_PATH) return body;
	const text = body.toString("utf8");
	if (!text.includes(PUBLIC_SWITCH_ON)) {
		problems.push(`${PUBLIC_CONFIG_PATH}: no se encontró el interruptor encendido para apagarlo en la prueba`);
		return body;
	}
	return Buffer.from(text.replace(PUBLIC_SWITCH_ON, PUBLIC_SWITCH_OFF), "utf8");
}

/** Sirve el build local bajo el origen publicado; aborta y registra cualquier otro pedido. */
async function servePublishedSite(route) {
	const url = new URL(route.request().url());
	const path = decodeURIComponent(url.pathname);
	if (FORBIDDEN_HOSTS.test(url.hostname)) {
		external.push(url.href);
		await route.abort();
		return;
	}
	if (url.origin !== SITE_ORIGIN || !path.startsWith(BASE_PATH)) {
		external.push(url.href);
		await route.abort();
		return;
	}
	const relative = path.slice(BASE_PATH.length - 1);
	const target = relative === "/" ? "/index.html" : relative;
	const file = resolve(ROOT, `.${target}`);
	const allowed =
		file.startsWith(ROOT) &&
		!file.includes(`${sep}node_modules${sep}`) &&
		!target.split("/").some((part) => part.startsWith("."));
	if (!allowed) {
		problems.push(`pedido fuera del build local: ${target}`);
		await route.abort();
		return;
	}
	try {
		const body = withPublicSwitchOff(target, await readFile(file));
		served.push(url.href);
		await route.fulfill({
			status: 200,
			headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" },
			body,
		});
	} catch {
		await route.fulfill({ status: 404, headers: { "content-type": "text/plain; charset=utf-8" }, body: "No encontrado" });
	}
}

function assertNoForbiddenTraffic(label) {
	const forbidden = [...served, ...external].filter((href) => FORBIDDEN.test(href));
	assert.deepEqual(forbidden, [], `${label}: tráfico prohibido`);
	assert.deepEqual(external, [], `${label}: pedidos fuera del sitio interceptado`);
}

let browser;
try {
	const { chromium } = await import("playwright");
	const channel = process.env.JLA_BROWSER_CHANNEL ?? "chrome";
	browser = await chromium.launch(channel === "chromium" ? {} : { channel });
	const contexts = [];
	async function newPage(viewport = { width: 1100, height: 900 }) {
		const context = await browser.newContext({ viewport, serviceWorkers: "block" });
		contexts.push(context);
		context.setDefaultTimeout(15_000);
		await context.route("**/*", servePublishedSite);
		const page = await context.newPage();
		page.on("pageerror", (error) => problems.push(error.message));
		page.on("dialog", (dialog) => { void dialog.accept(); });
		return page;
	}

	const page = await newPage();
	await step("las rutas en vivo del sitio publicado fallan cerradas y no piden Firebase", async () => {
		for (const route of ["#/juego/sopa/sala/123456", "#/juego/sopa/admin", "#/juego/sopa/pantalla/123456"]) {
			await page.goto(`${SITE}${route}`);
			await page.getByRole("alert").filter({ hasText: DISABLED_MESSAGE }).waitFor();
			assert.equal(await page.locator("main.live-lobby").count(), 1, `la vista Live existe en ${route}`);
			assert.equal(await page.locator("[data-live-qr]").isVisible(), false, `no hay QR visible sin sala en ${route}`);
		}
		// Ningún enlace habilita el modo público: sólo el origen, la ruta y el interruptor.
		for (const requested of ["#/juego/sopa/sala/123456?modo=publico", "#/juego/sopa/admin?modo=production"]) {
			await page.goto(`${SITE}${requested}`);
			await page.getByRole("alert").filter({ hasText: DISABLED_MESSAGE }).waitFor();
		}
		await page.goto(`${SITE}#/juego/sopa/sala/123456?modo=emulador`);
		await page.getByRole("alert").filter({ hasText: "El lobby en vivo sólo se conecta al emulador local" }).waitFor();
		assert.ok(served.some((href) => href.endsWith("/src/live/lobby-screen.js")), "el build local se sirvió desde el origen publicado");
		assertNoForbiddenTraffic("rutas Live");
	});

	await step("la portada y los juegos clásicos funcionan en el sitio publicado sin cargar el SDK", async () => {
		await page.goto(SITE);
		await page.getByRole("heading", { name: "JLA Dinámicas Bíblicas" }).waitFor();
		assert.equal(await page.locator(".game-card").count(), 2);
		assert.equal(await page.getByRole("link", { name: "Jugar" }).count(), 2);
		assert.equal(await page.getByRole("link", { name: "Administrar" }).isVisible(), true);
		// Con la semilla publicada del repositorio, la sopa clásica abre su tablero real.
		await page.getByRole("link", { name: "Jugar" }).first().click();
		await page.locator(".sopa-grid__cell").first().waitFor();
		assert.equal(await page.locator(".sopa-grid__cell").count(), 400);
		assert.equal(new URL(page.url()).hash, "#/juego/sopa");
		await page.getByRole("link", { name: "Volver al inicio" }).first().click();
		await page.getByRole("heading", { name: "JLA Dinámicas Bíblicas" }).waitFor();
		await page.getByRole("link", { name: "Jugar" }).nth(1).click();
		await page.locator(".play-stage").first().waitFor();
		assert.match(await page.locator(".play-eyebrow").first().innerText(), /palabras desordenadas/iu);
		assert.ok((await page.locator(".play-stage").count()) >= 1, "el juego clásico de palabras abre");
		assert.equal(await page.locator(".sopa-grid__cell").count(), 0, "no se mezcla con la sopa");
		assert.equal(new URL(page.url()).hash, "#/juego/palabras");
		await page.goto(`${SITE}#/juego/sopa/multijugador`);
		await page.getByRole("heading", { name: "Configurar tablero de sopa de letras" }).waitFor();
		assert.equal(served.some((href) => /jla-live-(firebase|qr)\.js/u.test(href)), false, "sin bundles del SDK Live");
		assertNoForbiddenTraffic("clásico");
	});

	await step("el lobby del modo público usa texto neutro, Google y el UID con botón de copiar", async () => {
		await page.goto(`${SITE}#/juego/sopa/admin`);
		await page.getByRole("alert").filter({ hasText: DISABLED_MESSAGE }).waitFor();
		const view = await page.evaluate(async () => {
			const { createLobbyView } = await import("/jla-dinamicas-biblicas/src/ui/live-lobby.js");
			const actions = {};
			for (const name of ["authenticate", "create", "join", "startRound", "selectAnswer", "lock", "release", "end", "kick", "copy", "copyUid"]) actions[name] = () => {};
			const copy = { uid: null, url: null };
			window.__jlaCopiedUid = null;
			actions.copyUid = (uid) => { window.__jlaCopiedUid = uid; };
			actions.copy = (url) => { copy.url = url; };
			const mounted = createLobbyView({ role: "admin", mode: "publico", actions });
			document.getElementById("app").replaceChildren(mounted.root);
			mounted.notAllowlisted({ uid: "UidAnfitrion123", message: "Tu cuenta de Google no está en la lista de anfitriones autorizados." });
			return {
				badge: document.querySelector(".badge")?.textContent ?? "",
				hint: document.querySelector(".live-lobby .field__hint")?.textContent ?? "",
				login: document.querySelector("[data-action=authenticate]")?.textContent ?? "",
				announcement: document.querySelector(".notice")?.textContent ?? "",
				body: document.body.innerText,
			};
		});
		assert.equal(/emulad|localhost|127\.0\.0\.1/iu.test(`${view.badge} ${view.hint} ${view.login}`), false, "el modo público no afirma que Firebase está emulado");
		assert.equal(view.login, "Entrar con Google");
		await page.locator("[data-action=copy-uid]").waitFor();
		assert.equal(await page.locator("[data-live-host-uid]").inputValue(), "UidAnfitrion123");
		assert.equal(await page.locator("[data-live-host-uid]").isEditable(), false, "el UID se muestra, no se edita");
		assert.equal(await page.getByLabel("UID de esta cuenta").inputValue(), "UidAnfitrion123");
		await page.locator("[data-action=copy-uid]").click();
		assert.equal(await page.evaluate(() => window.__jlaCopiedUid), "UidAnfitrion123", "el botón copia el UID mostrado");
		await page.screenshot({ path: "/tmp/jla-public-lobby-host.png", fullPage: true });
		assertNoForbiddenTraffic("textos públicos");
	});

	await step("el QR del modo público codifica exactamente el enlace de ingreso publicado", async () => {
		const qr = await page.evaluate(async () => {
			const api = await import("/jla-dinamicas-biblicas/src/live/lobby/index.js");
			const links = api.liveRoomLinks({ mode: "publico", origin: location.origin, basePath: "/jla-dinamicas-biblicas/", code: "000042" });
			const dataUrl = await api.createJoinQrDataUrl({ text: links.joinUrl, width: 256 });
			const image = new Image();
			image.src = dataUrl;
			await image.decode();
			const canvas = document.createElement("canvas");
			canvas.width = image.naturalWidth;
			canvas.height = image.naturalHeight;
			const context = canvas.getContext("2d");
			context.drawImage(image, 0, 0);
			return {
				joinUrl: links.joinUrl,
				projectorUrl: links.projectorUrl,
				decoded: await api.readQrFromImageData(context.getImageData(0, 0, canvas.width, canvas.height)),
			};
		});
		assert.equal(qr.joinUrl, `${SITE}#/juego/sopa/sala/000042`);
		assert.equal(qr.projectorUrl, `${SITE}#/juego/sopa/pantalla/000042`);
		assert.equal(qr.decoded, qr.joinUrl, "el QR debe abrir exactamente el enlace de ingreso");
		assert.equal(/modo=emulador|127\.0\.0\.1|localhost/u.test(qr.decoded), false);
		assertNoForbiddenTraffic("QR");
	});

	await step("360x640 y 390x844 no desbordan en la vista Live fallida", async () => {
		for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }]) {
			await page.setViewportSize(size);
			await page.goto(`${SITE}#/juego/sopa/sala/123456`);
			await page.getByRole("alert").filter({ hasText: DISABLED_MESSAGE }).waitFor();
			assert.equal(
				await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
				true,
				`desborde horizontal a ${size.width}x${size.height}`,
			);
			await page.screenshot({ path: `/tmp/jla-public-live-${size.width}x${size.height}.png`, fullPage: true });
		}
		assertNoForbiddenTraffic("móvil");
	});

	assert.deepEqual(problems, [], `errores de página: ${problems.join(" | ")}`);
	console.log(`PASS - ${passed.length} comprobaciones del sitio publicado; interruptor reescrito a apagado en la prueba y sin tráfico externo.`);
} catch (error) {
	console.error(`FAIL después de ${passed.length} comprobaciones: ${error.message}`);
	process.exitCode = 1;
} finally {
	try { await browser?.close(); } catch (error) { console.error(`FAIL browser cleanup: ${error.message}`); process.exitCode = 1; }
}
