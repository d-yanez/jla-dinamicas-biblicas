import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createLiveClient } from "../../src/live/lobby/client.js";
import { closeAllSessions, liveOptions, loadFirebase, waitFor } from "./helpers.mjs";

after(closeAllSessions);

test("la conexión publica estados offline/online y deja de emitir al disponer", async (t) => {
	const firebase = loadFirebase();
	let database;
	const paths = [];
	const sdk = { ...firebase, database: { ...firebase.database,
		getDatabase(app) { database = firebase.database.getDatabase(app); return database; },
		ref(db, path) { paths.push(path); return firebase.database.ref(db, path); },
	} };
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: sdk });
	t.after(() => client.dispose());
	await client.signInPlayer();
	assert.equal(typeof client.subscribeConnectionState, "function", "el contrato debe exponer el estado de conexión");
	const states = [];
	const stop = client.subscribeConnectionState((connected) => states.push(connected));
	t.after(stop);
	await waitFor(() => states.at(-1) === true, { label: "conexión inicial" });
	firebase.database.goOffline(database);
	await waitFor(() => states.at(-1) === false, { label: "conexión interrumpida" });
	firebase.database.goOnline(database);
	await waitFor(() => states.at(-1) === true, { label: "conexión recuperada" });
	assert.deepEqual(paths, [".info/connected"], "no escucha raíz, salas ni soluciones");
	await client.dispose();
	const count = states.length;
	await new Promise((done) => setImmediate(done));
	assert.equal(states.length, count, "el propietario dispuesto no recibe más eventos");
});
