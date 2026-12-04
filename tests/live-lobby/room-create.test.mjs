// Creación de sala: la sala, su tablero privado y el código de seis dígitos se escriben
// en una sola operación, y el servidor rechaza cualquier versión a medias.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { prepareBoardArtifact } from "../../src/live/lobby/board.js";
import { LIVE_ERROR } from "../../src/live/lobby/errors.js";
import { buildRoomCreateUpdate } from "../../src/live/lobby/updates.js";
import { approvedSetup, closeAllSessions, createRoomFor, openHost, openSession, ownerGet, resetDatabase, seedAllowlist } from "./helpers.mjs";

// Cierre garantizado: aunque una prueba falle, no quedan apps del SDK ni listeners
// abiertos que puedan mantener vivo el proceso de pruebas.
after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

function payloadFor({ roomId, code, hostUid, title = "Sala de prueba", board, createdAt }) {
	const update = buildRoomCreateUpdate({ roomId, code, title, hostUid, board });
	if (createdAt !== undefined) update[`rooms/${roomId}/meta/createdAt`] = createdAt;
	return update;
}

test("crea sala, tablero y código en una escritura y el código resuelve a la sala", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const { roomId, code, board } = await createRoomFor(host);

	const meta = await ownerGet(`rooms/${roomId}/meta`);
	assert.equal(meta.code, code);
	assert.equal(meta.hostUid, host.uid);
	assert.equal(meta.status, "LOBBY");
	assert.equal(meta.locked, false);
	assert.equal(meta.capacity, 30);
	assert.equal(meta.ttlMs, 24 * 60 * 60 * 1000);
	assert.equal(meta.schema, "jla.live.room.v1");
	assert.ok(Math.abs(meta.createdAt - Date.now()) < 60_000, "createdAt debe ser del servidor");
	assert.match(code, /^[0-9]{6}$/u);

	const record = await ownerGet(`roomCodes/${code}`);
	assert.equal(record.roomId, roomId);
	assert.equal(record.hostUid, host.uid);
	assert.equal(record.ttlMs, meta.ttlMs);

	const storedBoard = await ownerGet(`rooms/${roomId}/board`);
	assert.equal(storedBoard.grid, board.grid);
	assert.equal(storedBoard.size, 12, "S19: la sala guarda un tablero de 12 × 12");
	assert.equal(storedBoard.wordCount, 10);
	assert.equal(Object.keys(storedBoard.placements).length, 10);
	// Sólo el tablero aprobado: nada de las otras dos propuestas.
	const whole = await ownerGet(`rooms/${roomId}`);
	assert.equal("previews" in whole, false);
});

test("el servidor rechaza un tablero de 20 × 20: la sala no queda creada", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const prepared = prepareBoardArtifact(approvedSetup());
	assert.equal(prepared.ok, true);
	const board = prepared.board;
	const cases = [
		["tamaño 20", { ...board, size: 20 }],
		["cuadrícula de 400", { ...board, grid: "A".repeat(400) }],
		[
			"inicio en la fila 12",
			{ ...board, placements: { ...board.placements, 0: { ...board.placements[0], start: { row: 12, col: 0 } } } },
		],
		[
			"inicio en la columna 12",
			{ ...board, placements: { ...board.placements, 0: { ...board.placements[0], start: { row: 0, col: 12 } } } },
		],
	];
	let code = 100000;
	for (const [label, forged] of cases) {
		const roomId = `room-board-${code}`;
		const update = payloadFor({ roomId, code: String(code), hostUid: host.uid, board: forged });
		await assert.rejects(() => host.update(update), (error) => error.code === "PERMISSION_DENIED", label);
		assert.equal(await ownerGet(`rooms/${roomId}`), null, `${label}: no debe quedar una sala a medio crear`);
		assert.equal(await ownerGet(`roomCodes/${code}`), null, `${label}: tampoco su código`);
		code += 1;
	}
});

test("sin el código no se crea la sala: no queda nada a medias", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const prepared = prepareBoardArtifact(approvedSetup());
	assert.equal(prepared.ok, true);
	const roomId = "room-no-code";
	const update = payloadFor({ roomId, code: "000111", hostUid: host.uid, board: prepared.board });
	for (const key of Object.keys(update)) if (key.startsWith("roomCodes/")) delete update[key];

	await assert.rejects(() => host.update(update), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`rooms/${roomId}`), null);
	assert.equal(await ownerGet(`roomCodes/000111`), null);
});

test("una colisión de código rechaza la sala entera y deja intacto el código original", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const first = await createRoomFor(host);
	const prepared = prepareBoardArtifact(approvedSetup());
	const roomId = "room-collision";
	const update = payloadFor({ roomId, code: first.code, hostUid: host.uid, board: prepared.board });

	await assert.rejects(() => host.update(update), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`rooms/${roomId}`), null, "no debe quedar una sala a medio crear");
	const record = await ownerGet(`roomCodes/${first.code}`);
	assert.equal(record.roomId, first.roomId);
});

test("el código es de creación: no se reescribe y sólo su anfitrión lo borra", async (t) => {
	const host = await openHost();
	const other = await openHost({ subject: "jla-demo-host-b" });
	const player = await openSession();
	t.after(async () => {
		await host.close();
		await other.close();
		await player.close();
	});
	const { code, roomId } = await createRoomFor(host);

	await assert.rejects(() => host.update({ [`roomCodes/${code}/roomId`]: "otra-sala" }), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.remove(`roomCodes/${code}`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => other.remove(`roomCodes/${code}`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal((await ownerGet(`roomCodes/${code}`)).roomId, roomId);

	// S12: el fin de partida del anfitrión dueño sí borra el código, junto con la sala y su
	// índice (cubierto en cleanup.test.mjs). Aquí se fija que nadie más puede hacerlo.
	await host.remove(`roomCodes/${code}`);
	assert.equal(await ownerGet(`roomCodes/${code}`), null);
});

test("sin lista blanca o sin identidad de Google no se crea ninguna sala", async (t) => {
	const anonymous = await openSession();
	const googleUnknown = await openSession({ kind: "google", subject: "intruso-sin-alta" });
	const allowlistedAnonymous = await openSession();
	await seedAllowlist(allowlistedAnonymous.uid);
	t.after(async () => {
		await anonymous.close();
		await googleUnknown.close();
		await allowlistedAnonymous.close();
	});
	const prepared = prepareBoardArtifact(approvedSetup());

	for (const [label, session] of [
		["anónimo sin alta", anonymous],
		["Google sin alta", googleUnknown],
		["con alta pero anónimo", allowlistedAnonymous],
	]) {
		const roomId = `room-denied-${label.length}`;
		await assert.rejects(
			() => session.update(payloadFor({ roomId, code: "111111", hostUid: session.uid, board: prepared.board })),
			(error) => error.code === "PERMISSION_DENIED",
			`${label} no debería poder crear salas`,
		);
		assert.equal(await ownerGet(`rooms/${roomId}`), null);
	}
});

test("las hojas desconocidas y las escrituras de contenedor se rechazan", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const prepared = prepareBoardArtifact(approvedSetup());
	const roomId = "room-strict";
	const update = payloadFor({ roomId, code: "222222", hostUid: host.uid, board: prepared.board });
	await host.update(update);

	for (const [label, payload] of [
		["campo desconocido en meta", { [`rooms/${roomId}/meta/extra`]: "x" }],
		["campo desconocido en tablero", { [`rooms/${roomId}/board/extra`]: "x" }],
		["objeto meta completo", { [`rooms/${roomId}/meta`]: { status: "LOBBY" } }],
		["sala completa", { [`rooms/${roomId}`]: { meta: { title: "otra" } } }],
		["estado de ronda inexistente", { [`rooms/${roomId}/state`]: { timer: 1 } }],
		["raíz de códigos", { "roomCodes": { 999999: { roomId } } }],
	]) {
		await assert.rejects(() => host.update(payload), (error) => error.code === "PERMISSION_DENIED", label);
	}
});

test("el código debe tener seis dígitos y el createdAt no se puede falsificar", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const prepared = prepareBoardArtifact(approvedSetup());

	// El armador de producción exige seis dígitos (validación previa, cubierta en las
	// pruebas puras). El sondeo adversarial escribe las mismas hojas a mano para que la
	// negativa la decida el servidor y no quede ninguna sala creada.
	const rekeyedCode = (payload, roomId, invalidCode) => {
		const out = {};
		for (const [path, value] of Object.entries(payload)) {
			if (path.startsWith("roomCodes/")) {
				const field = path.split("/").pop();
				out[`roomCodes/${invalidCode}/${field}`] = field === "code" ? invalidCode : value;
			} else if (path === `rooms/${roomId}/meta/code`) {
				out[path] = invalidCode;
			} else {
				out[path] = value;
			}
		}
		return out;
	};

	// Ids independientes y ASCII: el id de la sala no debe volverse inválido por culpa de
	// la etiqueta del caso (eso mediría otra regla y no la del código).
	for (const [index, [label, code]] of [
		["cinco dígitos", "12345"],
		["siete dígitos", "1234567"],
		["con letras", "12345a"],
	].entries()) {
		const roomId = `room-bad-code-${index + 1}`;
		const malformed = rekeyedCode(
			buildRoomCreateUpdate({ roomId, code: "333333", title: "Sala de prueba", hostUid: host.uid, board: prepared.board }),
			roomId,
			code,
		);
		await assert.rejects(() => host.update(malformed), (error) => error.code === "PERMISSION_DENIED", label);
		assert.equal(await ownerGet(`rooms/${roomId}`), null, `${label}: no debe quedar sala creada`);
	}

	await assert.rejects(
		() => host.update(payloadFor({ roomId: "room-clock", code: "333333", hostUid: host.uid, board: prepared.board, createdAt: Date.now() })),
		(error) => error.code === "PERMISSION_DENIED",
		"el createdAt del cliente no puede reemplazar al del servidor",
	);
	assert.equal(await ownerGet("rooms/room-clock"), null);
});

test("un tablero sin aprobar no produce ninguna escritura", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const { createLiveClient } = await import("../../src/live/lobby/client.js");
	const { loadFirebase, liveOptions } = await import("./helpers.mjs");
	const client = await createLiveClient({ ...liveOptions({ role: "admin" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInHost({ subject: "jla-demo-host" });
	await seedAllowlist(client.uid());

	const result = await client.createRoom({ title: "Sala", setup: { ...approvedSetup(), approvedVariantId: "" } }).then(
		() => null,
		(error) => error,
	);
	assert.equal(result?.code, LIVE_ERROR.noApprovedBoard);
	assert.equal(await ownerGet("rooms"), null);

	const badTitle = await client.createRoom({ title: "<script>", setup: approvedSetup() }).then(
		() => null,
		(error) => error,
	);
	assert.equal(badTitle?.code, LIVE_ERROR.invalidTitle);
	assert.equal(await ownerGet("rooms"), null);
});

test("el cliente crea la sala una sola vez aunque el código esté tomado", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const { createLiveClient } = await import("../../src/live/lobby/client.js");
	const { loadFirebase, liveOptions } = await import("./helpers.mjs");
	const client = await createLiveClient({ ...liveOptions({ role: "admin" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInHost({ subject: "jla-solo-una-vez" });
	await seedAllowlist(client.uid());
	const original = await createRoomFor(host, { setup: approvedSetup() });

	// Se fuerza que el primer código candidato sea el ya tomado: el servidor rechaza la
	// escritura completa y el cliente reintenta con otro código, dejando una sola sala.
	const taken = await ownerGet("roomCodes");
	const takenCode = Object.keys(taken)[0];
	const takenValue = Number(takenCode);
	let draws = 0;
	const clientWithTakenCode = await createLiveClient({
		...liveOptions({ role: "admin" }),
		firebase: loadFirebase(),
		randomUint32: () => (draws++ === 0 ? takenValue : 777_777),
	});
	t.after(() => clientWithTakenCode.dispose());
	await clientWithTakenCode.signInHost({ subject: "jla-solo-una-vez" });
	const created = await clientWithTakenCode.createRoom({ title: "Sala nueva", setup: approvedSetup() });
	assert.notEqual(created.code, takenCode);
	assert.equal((await ownerGet(`roomCodes/${created.code}`)).roomId, created.roomId);
	assert.equal((await ownerGet(`roomCodes/${takenCode}`)).roomId, original.roomId);
	assert.equal(takenCode, original.code);
});
