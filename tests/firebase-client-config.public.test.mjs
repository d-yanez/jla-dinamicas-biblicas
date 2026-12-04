import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Public SDK metadata only: this is not a credential or live security test.
test("la configuración Firebase contiene solo los campos públicos del proyecto JLA", () => {
	const config = JSON.parse(readFileSync(new URL("../firebase/client-config.public.json", import.meta.url), "utf8"));
	assert.deepEqual(Object.keys(config).sort(), ["apiKey", "appId", "authDomain", "databaseURL", "messagingSenderId", "projectId"].sort());
	assert.equal(typeof config.apiKey, "string");
	assert.ok(config.apiKey.length > 0, "la clave pública debe provenir de la configuración real del SDK");
	const { apiKey, ...target } = config;
	assert.deepEqual(target, {
		appId: "1:782246546380:web:f3ea59bb8563683f63ab69",
		authDomain: "jla-dinamicas-biblicas.firebaseapp.com",
		databaseURL: "https://jla-dinamicas-biblicas-default-rtdb.firebaseio.com",
		messagingSenderId: "782246546380",
		projectId: "jla-dinamicas-biblicas",
	});
});

// El modo público está encendido, así que la configuración pública que usa tiene que ser la
// real: si el JSON y el módulo se separan, este archivo lo detecta antes de publicar.
test("el interruptor del modo público está encendido y la configuración no se desincroniza", async () => {
	const publicConfig = JSON.parse(readFileSync(new URL("../firebase/client-config.public.json", import.meta.url), "utf8"));
	const { LIVE_PAGES_BASE_PATH, LIVE_PAGES_ORIGIN, LIVE_PUBLIC_CONFIG, LIVE_PUBLIC_ENABLED, LIVE_PUBLIC_PROJECT_ID } =
		await import("../src/live/lobby/config.js");
	assert.equal(LIVE_PUBLIC_ENABLED, true, "el modo público ya está publicado: el interruptor queda encendido");
	assert.equal(LIVE_PUBLIC_PROJECT_ID, publicConfig.projectId);
	assert.equal(LIVE_PAGES_ORIGIN, "https://d-yanez.github.io");
	assert.equal(LIVE_PAGES_BASE_PATH, "/jla-dinamicas-biblicas/");
	const { mode, ...fields } = LIVE_PUBLIC_CONFIG;
	assert.equal(mode, "publico");
	assert.deepEqual(fields, publicConfig, "config.js no puede quedar desincronizado de firebase/client-config.public.json");
});
