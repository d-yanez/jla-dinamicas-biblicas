import assert from "node:assert/strict";
import { test } from "node:test";

import {
	ADMIN_SECTIONS,
	GAMES,
	isAdminRoute,
	parseRoute,
	shouldLockOnNavigation,
	toHash,
} from "../src/core/router.js";

test("parseRoute reconoce la portada en todas sus formas", () => {
	for (const hash of ["", "#", "#/", "#//", null, undefined]) {
		assert.deepEqual(parseRoute(hash), { name: "home", params: {} }, `hash ${JSON.stringify(hash)}`);
	}
});

test("parseRoute reconoce las rutas de juego", () => {
	assert.deepEqual(GAMES, ["sopa", "palabras"]);
	assert.deepEqual(parseRoute("#/juego/sopa"), { name: "game", params: { game: "sopa" } });
	assert.deepEqual(parseRoute("#/juego/palabras/"), { name: "game", params: { game: "palabras" } });
	assert.deepEqual(parseRoute("#/juego/ajedrez"), { name: "notFound", params: { raw: "#/juego/ajedrez" } });
	assert.deepEqual(parseRoute("#/juego"), { name: "notFound", params: { raw: "#/juego" } });
});

test("parseRoute reconoce el administrador y sus secciones", () => {
	assert.deepEqual(ADMIN_SECTIONS, ["sopa", "palabras", "config"]);
	assert.deepEqual(parseRoute("#/admin"), { name: "admin", params: { section: "sopa" } });
	assert.deepEqual(parseRoute("#/admin/"), { name: "admin", params: { section: "sopa" } });
	assert.deepEqual(parseRoute("#/admin/palabras"), { name: "admin", params: { section: "palabras" } });
	assert.deepEqual(parseRoute("#/admin/config"), { name: "admin", params: { section: "config" } });
	assert.deepEqual(parseRoute("#/admin/inventada"), { name: "notFound", params: { raw: "#/admin/inventada" } });
});

test("parseRoute ignora query y espacios sobrantes", () => {
	assert.deepEqual(parseRoute("  #/admin/config?x=1  "), { name: "admin", params: { section: "config" } });
	assert.deepEqual(parseRoute("#/desconocido"), { name: "notFound", params: { raw: "#/desconocido" } });
});

test("toHash y parseRoute son inversos para rutas conocidas", () => {
	const routes = [
		{ name: "home", params: {} },
		{ name: "game", params: { game: "sopa" } },
		{ name: "admin", params: { section: "config" } },
	];
	for (const route of routes) {
		assert.deepEqual(parseRoute(toHash(route)), route);
	}
});

test("isAdminRoute distingue administración del resto", () => {
	assert.equal(isAdminRoute({ name: "admin", params: { section: "sopa" } }), true);
	assert.equal(isAdminRoute({ name: "home", params: {} }), false);
	assert.equal(isAdminRoute({ name: "game", params: { game: "sopa" } }), false);
});

test("la ruta exacta de configuración local de sopa no altera las rutas clásicas", () => {
	// Preservation: one new exact route. GAMES, the two game routes and admin keep
	// parsing and serializing exactly as before.
	const multiplayer = { name: "sopaMultiplayer", params: {} };
	assert.deepEqual(parseRoute("#/juego/sopa/multijugador"), multiplayer);
	assert.deepEqual(parseRoute("#/juego/sopa/multijugador/"), multiplayer);
	assert.deepEqual(parseRoute("#/juego/sopa/multijugador?desde=inicio"), multiplayer);
	assert.equal(toHash(multiplayer), "#/juego/sopa/multijugador");
	assert.deepEqual(parseRoute(toHash(multiplayer)), multiplayer);

	assert.deepEqual(GAMES, ["sopa", "palabras"]);
	assert.deepEqual(parseRoute("#/juego/sopa"), { name: "game", params: { game: "sopa" } });
	assert.deepEqual(parseRoute("#/admin/config"), { name: "admin", params: { section: "config" } });
	assert.deepEqual(parseRoute("#/juego/palabras/multijugador"), { name: "notFound", params: { raw: "#/juego/palabras/multijugador" } });
	assert.equal(shouldLockOnNavigation({ name: "admin", params: {} }, multiplayer), true, "salir de admin bloquea igual que antes");
});

test("shouldLockOnNavigation cierra la sesión solo al salir de administración", () => {
	const admin = { name: "admin", params: { section: "sopa" } };
	const adminConfig = { name: "admin", params: { section: "config" } };
	const home = { name: "home", params: {} };
	const game = { name: "game", params: { game: "sopa" } };
	assert.equal(shouldLockOnNavigation(admin, adminConfig), false, "navegar dentro de admin no pide PIN");
	assert.equal(shouldLockOnNavigation(admin, home), true);
	assert.equal(shouldLockOnNavigation(admin, game), true);
	assert.equal(shouldLockOnNavigation(home, admin), false);
	assert.equal(shouldLockOnNavigation(game, game), false);
});

test("Live separa anfitrión, participante y proyector con modo explícito", () => {
	assert.deepEqual(parseRoute("#/juego/sopa/admin?modo=emulador"), { name: "liveAdmin", params: { code: "", mode: "emulator" } });
	assert.deepEqual(parseRoute("#/juego/sopa/admin?modo=emulador&sala=123456"), { name: "liveAdmin", params: { code: "123456", mode: "emulator" } });
	assert.deepEqual(parseRoute("#/juego/sopa/sala/123456?modo=emulador"), { name: "livePlayer", params: { code: "123456", mode: "emulator" } });
	assert.deepEqual(parseRoute("#/juego/sopa/sala?modo=emulador"), { name: "livePlayer", params: { code: "", mode: "emulator" } });
	assert.deepEqual(parseRoute("#/juego/sopa/pantalla/123456?modo=emulador"), { name: "liveProjector", params: { code: "123456", mode: "emulator" } });
	assert.equal(parseRoute("#/juego/sopa/pantalla/no-es-codigo?modo=emulador").name, "notFound");
	assert.equal(parseRoute("#/juego/sopa/sala/123456/extra?modo=emulador").name, "notFound");
});

test("Live no activa el modo implícitamente ni hereda el PIN clásico", () => {
	const live = parseRoute("#/juego/sopa/admin");
	assert.equal(live.params.mode, "disabled");
	assert.equal(isAdminRoute(live), false);
	assert.equal(shouldLockOnNavigation({ name: "admin", params: {} }, live), true);
	assert.deepEqual(parseRoute("#/juego/sopa?modo=emulador"), { name: "game", params: { game: "sopa" } });
	assert.deepEqual(parseRoute("#/admin/config?modo=emulador"), { name: "admin", params: { section: "config" } });
	assert.deepEqual(parseRoute("#/juego/sopa/multijugador?modo=emulador"), { name: "sopaMultiplayer", params: {} });
});

test("Live serializa códigos y modo sin alterar las rutas anteriores", () => {
	for (const name of ["liveAdmin", "livePlayer", "liveProjector"]) {
		const route = { name, params: { code: "123456", mode: "emulator" } };
		assert.deepEqual(parseRoute(toHash(route)), route);
	}
	const disabled = { name: "livePlayer", params: { code: "123456", mode: "disabled" } };
	assert.deepEqual(parseRoute(toHash(disabled)), disabled);
	assert.equal(toHash({ name: "livePlayer", params: { code: "<bad>", mode: "emulator" } }), "#/");
});

test("el botón de crear sala elige el emulador sólo en loopback y el sitio publicado en otro host", async () => {
	const { liveAdminLaunchRoute } = await import("../src/core/router.js");
	for (const hostname of ["localhost", "127.0.0.1", "::1", "[::1]"]) {
		const route = liveAdminLaunchRoute(hostname);
		assert.deepEqual(route, { name: "liveAdmin", params: { code: "", mode: "emulator" } }, hostname);
		assert.equal(toHash(route), "#/juego/sopa/admin?modo=emulador", hostname);
	}
	for (const hostname of ["d-yanez.github.io", "192.168.1.20", "example.com", "", undefined]) {
		const route = liveAdminLaunchRoute(hostname);
		assert.deepEqual(route, { name: "liveAdmin", params: { code: "", mode: "disabled" } }, String(hostname));
		assert.equal(toHash(route).includes("modo=emulador"), false, String(hostname));
	}
});

test("fuera de loopback el botón abre el lobby del anfitrión sin modo emulador", async () => {
	const { liveAdminLaunchRoute } = await import("../src/core/router.js");
	assert.equal(toHash(liveAdminLaunchRoute("d-yanez.github.io")), "#/juego/sopa/admin");
	assert.deepEqual(parseRoute(toHash(liveAdminLaunchRoute("d-yanez.github.io"))), { name: "liveAdmin", params: { code: "", mode: "disabled" } });
});
