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
