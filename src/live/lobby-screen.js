// Owns one mounted Live view, its SDK lease, subscriptions and asynchronous results.
import { createLobbyView } from "../ui/live-lobby.js";
import { toHash } from "../core/router.js";
import {
	createLiveClient, createJoinQrDataUrl, hostAllowlistMessage, hostReadyMessage, liveRoomLinks,
	prepareBoardArtifact, resolveLiveMode, isRoomId, buildCumulativeRanking, LIVE_ERROR, ROOM_STATUS,
	chooseHostBoard, mergeLiveRound, ownReceiptEntry, podiumEntries, receiptsByUid, resultLine,
} from "./lobby/index.js";
import { HOST_SIGN_IN_TIMEOUT_MS, OPERATION_TIMEOUT_MS } from "./lobby/timeouts.js";

/**
 * S29: la pista automática aparece cuando faltan cinco segundos. El servidor repite el mismo
 * margen en la regla de escritura, así que adelantarla se rechaza igual.
 */
const HINT_LEAD_MS = 5_000;

/** Ruta base de la página (la del sitio publicado incluye la barra final). */
function pageBasePath() {
	const path = globalThis.location?.pathname ?? "/";
	return path.endsWith("/") ? path : path.replace(/[^/]*$/u, "");
}

export function renderLobbyScreen({ role, params, setup }) {
	let client;
	let pendingClient;
	let playerLogin;
	let room;
	let snapshot;
	let disposed = false;
	let terminal = false;
	let busy = false;
	let operation = 0;
	let connected = false;
	let watchingConnection = false;
	let presencePending = false;
	let presence;
	let expiryTimer;
	let roundTimer;
	let roundSnapshot;
	let receipts;
	let ownReceipt;
	let archives;
	let liveReveal;
	let liveHint;
	let hintTimer;
	let hintScheduleKey;
	let hintPending = false;
	// S27: cuántos la encontraron, ya publicado por este anfitrión y para qué ronda.
	let foundRoundKey = "";
	let foundPublished = 0;
	let lastRanking = [];
	let serverOffset = 0;
	let lastGuessAt = 0;
	const stops = new Set();
	// El modo se resuelve antes de armar la vista: los textos y los enlaces dependen de él. Si
	// falla cerrado (interruptor apagado, origen o ruta ajenos), la vista usa texto neutro y el
	// bloqueo se muestra con el mensaje exacto del modo.
	let liveConfig;
	let modeError;
	try {
		liveConfig = resolveLiveMode({ mode: params.mode, hostname: location.hostname, origin: location.origin, basePath: pageBasePath() });
	} catch (error) { modeError = error; }
	const view = createLobbyView({ role, code: params.code, mode: liveConfig?.mode, audioBase: pageBasePath(), now: () => Date.now() + serverOffset, actions: {
		authenticate: () => run(authenticate, { timeoutMs: HOST_SIGN_IN_TIMEOUT_MS }), create: (title) => run(async (alive) => {
			await create(title, alive);
			if (alive()) view.say("Sala creada con el tablero aprobado. Compartí el código o el QR.");
		}),
		join: (input) => run((alive) => join(input, alive)),
		startRound: (input) => run(async () => {
			await client.startRound(room.roomId, input);
			view.say("Ronda iniciada. El servidor registra el tiempo y valida las respuestas.");
		}),
		// S13: el anfitrión cierra la palabra en curso y, al terminar, archiva y anuncia la siguiente.
		closeRound: () => run(async () => {
			await client.closeRound(room.roomId);
			view.say("Ronda cerrada. Cuando quieras, anunciá la siguiente palabra.");
		}),
		// S15: la palabra terminó y el anfitrión publica su ubicación para todos.
		revealSolution: () => run(async () => {
			await client.revealSolution(room.roomId);
			view.say("Solución revelada: todos la ven marcada en el tablero.");
		}),
		nextRound: () => run(async (alive) => {
			const archived = await client.archiveRound(room.roomId);
			if (!alive()) return;
			await refreshWords();
			if (!alive()) return;
			view.say(`Ronda ${archived.index + 1} guardada en el ranking acumulado (${archived.receipts} respuesta(s)). Elegí la próxima palabra del tablero aprobado.`);
		}),
		selectAnswer: (start, end) => run(async () => {
			if (!roundSnapshot) return;
			if (Date.now() - lastGuessAt < 1_000) { view.roundResult("Esperá un segundo antes de intentar otra selección."); return; }
			lastGuessAt = Date.now();
			const result = await client.submitAnswer(room.roomId, start, end);
			if (!result.accepted) {
				// S21: una selección equivocada suena grave y suave; el resto son sólo avisos.
				if (result.wrong) view.roundWrong(result.reason);
				else view.roundResult(result.reason);
				return;
			}
			const calculated = client.roundScore(roundSnapshot, result.receipt);
			if (calculated.ok) {
				// S21: el acierto del jugador lleva su propio texto, sonido y confeti; el anfitrión
				// y la pantalla pública conservan el texto de siempre y nunca reproducen audio.
				if (role === "player" && !result.alreadyCredited) view.roundCorrect(calculated.score);
				else view.roundResult(result.alreadyCredited ? "Respuesta ya registrada:" : "¡Correcto!", calculated.score);
			}
			showCumulative();
		}),
		lock: () => run(async () => { await client.setLocked(room.roomId, !snapshot?.locked); view.say("Se actualizó el ingreso a la sala."); }),
		// S24: antes de la primera palabra se puede cambiar de tablero. La sala vacía se borra
		// entera con el borrado de siempre y se abre el configurador; al volver, la sala se crea
		// sola con el tablero nuevo (nunca queda una sala vacía huérfana).
		changeBoard: () => run(async () => {
			if (!room) return;
			if (roundSnapshot || Object.keys(archives ?? {}).length > 0) {
				throw new Error("Ya empezó la partida: no se puede cambiar el tablero.");
			}
			const current = room;
			await client.deleteRoom({ roomId: current.roomId, code: current.code });
			// La sala ya no existe: sus oyentes fallarían, así que esta vista termina acá.
			terminal = true;
			location.hash = toHash({ name: "sopaMultiplayer" });
		}),
		release: () => run(async () => {
			const { released } = await client.releaseViewers(room.roomId);
			view.say(released === 0
				? "No había pantallas públicas ocupadas."
				: `Se liberaron ${released} pantalla(s) pública(s). Recargá esa pantalla para volver a entrar.`);
		}),
		// S25: el anfitrión finaliza el juego en cualquier momento. Con una ronda viva primero la
		// cierra (reloj del servidor) y la archiva, para que los aciertos ya acreditados cuenten;
		// recién entonces la sala pasa a FINISHED. No hay descarga de CSV.
		finishGame: () => run(async (alive) => {
			if (!room) return;
			const confirmed = globalThis.confirm?.("¿Finalizar el juego y mostrar los resultados?");
			if (!confirmed) return;
			const current = room;
			if (roundSnapshot) {
				if (typeof roundSnapshot.closedAt !== "number") await client.closeRound(current.roomId);
				if (!alive()) return;
				await client.archiveRound(current.roomId);
				if (!alive()) return;
			}
			clearHintTimer();
			hintScheduleKey = undefined;
			await client.finishGame(current.roomId);
			if (!alive()) return;
			view.say("Juego finalizado. La pantalla pública muestra el podio y cada teléfono su puesto.");
		}),
		// S25/S12: después de finalizar (o en cualquier momento) se borra la partida entera
		// —sala, código y puntajes— en una sola escritura, sin descarga previa.
		deleteGame: () => run(async (alive) => {
			if (!room) return;
			const confirmed = globalThis.confirm?.("¿Borrar la partida? Se eliminan la sala, el código y los puntajes.");
			if (!confirmed) return;
			const current = room;
			const result = await client.deleteRoom({ roomId: current.roomId, code: current.code });
			if (!alive()) return;
			block(result.deleted
				? "La partida se borró: sala, código y puntajes eliminados."
				: "La partida ya estaba borrada.");
		}),
		kick: (uid, alias) => { if (confirm(`¿Expulsar a ${alias} de esta sala?`)) void run(async () => { await client.kick(room.roomId, uid); view.say("Participante expulsado; el cupo quedó libre."); }); },
		copy: (url) => run(async () => {
			if (!navigator.clipboard?.writeText) throw new Error("Copiá el enlace visible: este navegador no permite copiar automáticamente.");
			await navigator.clipboard.writeText(url); view.say("Enlace copiado.");
		}),
		copyUid: (uid) => run(async () => {
			if (!navigator.clipboard?.writeText) throw new Error("Copiá el UID visible: este navegador no permite copiar automáticamente.");
			await navigator.clipboard.writeText(uid); view.say("UID copiado.");
		}),
	} });

	function block(message) { terminal = true; view.block(message); }
	/**
	 * Final de la partida para el jugador y la pantalla pública (S16): el agradecimiento, el
	 * mensaje del estado y el último puntaje conocido. No hay «Volver al inicio» ni enlaces al
	 * resto del sitio; el anfitrión conserva su salida.
	 */
	function finish(message) {
		if (disposed || terminal) return;
		terminal = true;
		view.finished({ message, score: role === "player" ? finalScoreText() : null });
	}
	function finalScoreText() {
		const uid = client?.uid?.();
		const mine = lastRanking.find((row) => row.uid === uid);
		return mine ? `Tu puntaje final: ${mine.score} puntos · puesto ${mine.position} de ${lastRanking.length}` : null;
	}
	// Un participante o una pantalla pública pierde el acceso cuando la sala se borra (S12) o
	// cuando el anfitrión libera su cupo. La relectura de metadatos distingue esa pérdida de un
	// error transitorio: la sala viva sigue siendo legible para sus miembros.
	let lostAccess;
	function handleLostAccess(error) {
		if (disposed || terminal) return;
		if (!room) { view.say(error?.message ?? "No se pudo comprobar la sala.", true); return; }
		if (lostAccess) return;
		const currentRoom = room;
		lostAccess = (async () => {
			const alive = await client.readRoomMeta(currentRoom.roomId).then((meta) => meta !== null).catch(() => false);
			if (disposed || terminal || room !== currentRoom) return;
			if (alive) { lostAccess = undefined; view.say(error?.message ?? "No se pudo comprobar la sala.", true); return; }
			if (role === "player") {
				const ban = await client.readOwnBan(currentRoom.roomId).catch(() => null);
				if (disposed || terminal) return;
				if (ban) { finish("El administrador te sacó de esta sala. Esta identidad no puede volver a entrar."); return; }
				// Mejor esfuerzo: el intento de código vencido propio no queda guardado (S12).
				void client.clearStaleCodeAttempt().catch(() => {});
				finish("La partida terminó: el anfitrión cerró la sala y borró sus datos. Pedile el código de la próxima.");
				return;
			}
			finish("La partida terminó o el anfitrión liberó esta pantalla pública. Gracias por acompañar la partida.");
		})();
	}
	function reportError(error) {
		if (disposed || terminal) return;
		if (role !== "admin" && error?.code === LIVE_ERROR.permissionDenied) { handleLostAccess(error); return; }
		view.say(error?.message ?? "No se pudo completar la operación local.", true);
	}

	async function run(action, { timeoutMs = OPERATION_TIMEOUT_MS } = {}) {
		if (disposed || terminal || busy) return;
		busy = true;
		const current = ++operation;
		let timer;
		const alive = () => !disposed && operation === current;
		view.setBusy(true);
		try {
			await Promise.race([
				action(alive),
				new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("La conexión tarda demasiado. No pudimos confirmar la operación; revisá la sala antes de reintentar.")), timeoutMs); }),
			]);
		} catch (error) {
			if (alive()) {
				// Una identidad expulsada también termina en el agradecimiento (S16): no vuelve a
				// ver la sala ni recibe enlaces al resto del sitio.
				if (error?.code === LIVE_ERROR.banned) {
					if (role === "admin") block(error.message);
					else finish(error.message);
				} else view.say(error?.message ?? "No se pudo completar la operación local.", true);
			}
		} finally {
			clearTimeout(timer);
			if (alive()) { operation += 1; busy = false; view.setBusy(false); }
		}
	}

	async function getClient() {
		if (!pendingClient) pendingClient = createLiveClient({
			mode: params.mode,
			hostname: location.hostname,
			origin: location.origin,
			basePath: pageBasePath(),
			role,
		}).then(async (created) => {
			if (disposed) { await created.dispose(); throw new Error("La pantalla ya fue cerrada."); }
			client = created;
			return client;
		}).catch((error) => { pendingClient = undefined; throw error; });
		return pendingClient;
	}

	function watchConnection() {
		if (watchingConnection || disposed) return;
		watchingConnection = true;
		stops.add(client.subscribeConnectionState((value) => {
			if (disposed || terminal) return;
			const reconnected = value && !connected;
			connected = value; view.connected(value);
			if (reconnected && room && role !== "admin") void refreshPresence();
			// S7/S17: al reconectar no se repite el reloj; sólo se re-evalúa si falta la pista.
			if (reconnected) scheduleHint();
		}, reportError));
	}

	function getPlayer() {
		if (!playerLogin) playerLogin = getClient().then(async (created) => {
			await created.signInPlayer(); watchConnection(); return created;
		}).catch((error) => { playerLogin = undefined; throw error; });
		return playerLogin;
	}

	const hintKey = (uid, code) => `jla.v2.live.member.${uid}.${code}`;
	function readHint(uid, code) {
		try {
			const hint = JSON.parse(localStorage.getItem(hintKey(uid, code)) ?? "null");
			return hint?.code === code && isRoomId(hint.roomId) ? hint : null;
		} catch { return null; }
	}
	function remember(uid, code, roomId) {
		try { localStorage.setItem(hintKey(uid, code), JSON.stringify({ code, roomId })); return true; }
		catch { return false; }
	}

	function showOwnScore() {
		if (role !== "player" || !roundSnapshot || !ownReceipt || disposed || terminal) return;
		const calculated = client.roundScore(roundSnapshot, ownReceipt);
		if (calculated.ok) view.roundResult("Tu respuesta ya estaba registrada:", calculated.score);
	}

	function showScores() {
		if (role !== "admin" || !roundSnapshot || !receipts) return;
		const names = new Map((snapshot?.roster ?? []).map((person) => [person.uid, person.alias]));
		view.roundScores(Object.entries(receipts).map(([uid, receipt]) => ({
			name: names.get(uid) ?? "Jugador",
			score: client.roundScore(roundSnapshot, receipt).score ?? 0,
		})).sort((a, b) => b.score - a.score));
	}

	/**
	 * Rondas que cuenta el ranking acumulado: las archivadas más la ronda viva (L26). El anfitrión
	 * ve los comprobantes de todos; el jugador sólo el propio, que es lo único que puede leer; la
	 * pantalla pública no ve comprobantes y no suma a nadie.
	 */
	function cumulativeArchives() {
		let liveReceipts = null;
		if (role === "admin") liveReceipts = receiptsByUid(receipts);
		else if (role === "player") liveReceipts = ownReceiptEntry({ uid: client?.uid?.(), receipt: ownReceipt });
		return mergeLiveRound({ archives, round: roundSnapshot, receipts: liveReceipts });
	}

	/** Ranking acumulado con posiciones de competencia: lo usan la pantalla y el CSV final. */
	function cumulativeRanking() {
		return buildCumulativeRanking({ archives: cumulativeArchives(), roster: snapshot?.roster ?? [] });
	}

	/** Ranking de los resultados: cada fila con el avatar que sólo el roster conoce (S25). */
	function resultsRanking(ranking) {
		const avatars = new Map((snapshot?.roster ?? []).map((person) => [person.uid, person.avatar]));
		return ranking.map((row) => ({ ...row, avatar: avatars.get(row.uid) ?? "" }));
	}

	/**
	 * Fase de resultados (S25): el jugador termina en el agradecimiento con su puesto y su
	 * puntaje (S16, sin contenido vivo); la pantalla pública y el anfitrión ven el podio y el
	 * ranking completo. No es terminal para el anfitrión ni para la pantalla: el borrado de la
	 * partida sigue disponible y, al borrarla, la pantalla pública pasa al agradecimiento.
	 */
	function showResults() {
		if (disposed || terminal || !room) return;
		const ranking = resultsRanking(cumulativeRanking());
		if (ranking.some((row) => row.score > 0)) lastRanking = ranking;
		if (role === "player") {
			terminal = true;
			view.finished({ message: null, score: resultLine({ ranking, uid: client?.uid?.() }) });
			return;
		}
		view.results({ ranking, podium: podiumEntries(ranking) });
	}

	function showCumulative() {
		if (disposed || terminal) return;
		const ranking = cumulativeRanking();
		// Se recuerda el último ranking con puntaje: cuando la sala se borra, el jugador igual
		// ve su total final en la pantalla de agradecimiento (S16).
		if (ranking.some((row) => row.score > 0)) lastRanking = ranking;
		view.roundRanking(ranking);
		if (role !== "player") return;
		const uid = client?.uid?.();
		const mine = ranking.find((row) => row.uid === uid);
		const own = roundSnapshot && ownReceipt ? client.roundScore(roundSnapshot, ownReceipt) : null;
		const current = own?.ok ? ` · en esta ronda: ${own.score}` : "";
		view.roundAccumulated(mine
			? `Tu acumulado: ${mine.score} puntos · puesto ${mine.position} de ${ranking.length}${current}`
			: `Tu acumulado: 0 puntos${current}`);
	}

	/** Palabras del tablero aprobado que todavía no se anunciaron (y cuáles sí). */
	async function refreshWords() {
		if (role !== "admin" || disposed || terminal || !room) return;
		try {
			const words = await client.listRoundWords(room.roomId);
			if (!disposed && !terminal) view.roundWords(words);
		} catch (error) {
			reportError(error);
		}
	}

	/**
	 * Solución revelada (S15): con una ronda viva se marca la de esa ronda; entre rondas se
	 * mantiene la última revelación archivada hasta que empieza la palabra siguiente.
	 */
	function latestArchiveReveal() {
		const entries = Object.values(archives ?? {})
			.filter((archive) => archive && typeof archive === "object" && Number.isFinite(archive.openedAt))
			.sort((left, right) => right.openedAt - left.openedAt);
		for (const archive of entries) {
			if (typeof archive?.reveal?.answer === "string") return archive.reveal;
		}
		return null;
	}
	function applyReveal() {
		if (disposed || terminal) return;
		const reveal = roundSnapshot ? liveReveal : latestArchiveReveal();
		view.roundReveal(reveal?.answer ?? null);
	}

	/**
	 * Pista de los últimos segundos (S17, S29): celdas que el servidor ya validó contra su
	 * solución privada. Se marcan con un estilo propio, distinto del de la solución revelada.
	 */
	function applyHint() {
		if (disposed || terminal) return;
		const node = liveHint && typeof liveHint === "object" ? liveHint : null;
		const cells = node ? [node.cell0, node.cell1].filter((cell) => Number.isInteger(cell)) : [];
		view.roundHint(cells);
	}

	function clearHintTimer() {
		if (hintTimer === undefined) return;
		clearTimeout(hintTimer);
		hintTimer = undefined;
	}

	/**
	 * S7 y S29: una sola escritura, nunca por segundo, cuando faltan cinco segundos. Un único
	 * temporizador apunta a `openedAt + durationMs - 5000` con el reloj del servidor
	 * (`serverTimeOffset` + reloj local). Al reconectar se reprograma y, si ya faltan cinco
	 * segundos o menos y la pista no existe, se publica en ese momento; si ya está publicada no
	 * se vuelve a escribir.
	 */
	function scheduleHint() {
		if (role !== "admin" || disposed || terminal) return;
		const round = roundSnapshot;
		const pending = round && typeof round.openedAt === "number" && typeof round.durationMs === "number"
			&& typeof round.closedAt !== "number" && !liveHint;
		if (!pending) { clearHintTimer(); hintScheduleKey = undefined; return; }
		const key = `${round.openedAt}:${round.durationMs}`;
		if (hintScheduleKey === key && hintTimer !== undefined) return;
		clearHintTimer();
		hintScheduleKey = key;
		const hintAt = round.openedAt + round.durationMs - HINT_LEAD_MS;
		const wait = Math.max(0, hintAt - (Date.now() + serverOffset));
		hintTimer = setTimeout(() => { hintTimer = undefined; void publishHint(); }, wait);
	}

	/**
	 * S27: publica cuántos la encontraron: sólo el número, sólo cuando crece y sólo con la ronda
	 * abierta. El servidor rechaza una bajada o un valor fuera de rango, así que el contador no
	 * puede mentir hacia atrás ni exponer quién acertó.
	 */
	async function publishFound(roomId) {
		if (role !== "admin" || disposed || terminal || !room || !roundSnapshot || !client) return;
		if (typeof roundSnapshot.closedAt === "number") return;
		const count = Object.keys(receipts ?? {}).length;
		// Sólo cuando el contador crece: ni una escritura repetida ni una que baje.
		const shown = Number(roundSnapshot.found) || 0;
		if (count === 0 || count <= Math.max(foundPublished, shown)) { foundPublished = Math.max(foundPublished, shown); return; }
		foundPublished = count;
		try {
			await client.publishFoundCount(roomId, count);
		} catch (error) {
			// La ronda pudo cerrarse entre el comprobante y el contador: no es un error de nadie.
			if (error?.code !== LIVE_ERROR.permissionDenied) view.say(error?.message ?? "No se pudo publicar cuántos la encontraron.", true);
		}
	}

	/** Publica la pista una sola vez; el servidor rechaza una segunda escritura o una temprana. */
	async function publishHint() {
		if (role !== "admin" || disposed || terminal || !room || liveHint || hintPending) return;
		hintPending = true;
		try {
			const hint = await client.publishHint(room.roomId);
			if (hint && !disposed && !terminal) { liveHint = hint; applyHint(); }
		} catch (error) {
			// Otra pestaña pudo publicarla antes o la ronda ya cerró: no es un error para la persona.
			if (!disposed && !terminal && error?.code !== LIVE_ERROR.permissionDenied) view.say(error?.message ?? "No se pudo publicar la pista.", true);
		} finally {
			hintPending = false;
		}
	}

	function links(code) {
		const basePath = location.pathname.endsWith("/") ? location.pathname : location.pathname.replace(/[^/]*$/u, "");
		// Enlaces y QR según el modo: el emulador conserva loopback + `?modo=emulador`; el sitio
		// publicado comparte el enlace público, alcanzable desde un teléfono.
		return liveRoomLinks({ mode: liveConfig?.mode, origin: location.origin, basePath, code });
	}

	async function refreshPresence() {
		if (disposed || terminal || presencePending || !room || role === "admin") return;
		presencePending = true;
		const currentRoom = room;
		try {
			const next = await client.registerPresence(currentRoom.roomId);
			if (disposed || room !== currentRoom) { await next.clear(); return; }
			const previous = presence; presence = next;
			if (previous) await previous.clear();
		} catch (error) { if (!disposed && !terminal) view.say(error.message, true); }
		finally { presencePending = false; }
	}

	async function activate({ roomId, code, member, recovered = false }) {
		if (disposed) return;
		room = { roomId, code };
		liveReveal = null;
		const urls = links(code);
		view.showRoom({ code, member, ...urls });
		stops.add(client.subscribeLobby(roomId, (state) => {
			if (disposed || terminal) return;
			snapshot = state; view.draw(state, client.uid()); showScores(); showCumulative();
			// S25: con la sala finalizada se muestran los resultados y cada cambio de roster o de
			// archivo los vuelve a pintar. No es terminal: el anfitrión todavía borra la partida.
			if (state.status === ROOM_STATUS.finished) { showResults(); return; }
			if (state.status === "GAME_CANCELLED") {
				if (role !== "player" && role !== "viewer") view.say("El administrador cerró la sala.");
				else finish("El administrador cerró la sala.");
			}
			clearTimeout(expiryTimer);
			if (Number.isFinite(state.expiresAt)) expiryTimer = setTimeout(() => {
				if (disposed || terminal) return;
				if (role === "admin") block("La sala venció. Pedile al administrador un código nuevo.");
				else finish("La sala venció. Pedile al administrador un código nuevo.");
			}, Math.max(0, state.expiresAt - Date.now()));
		}, reportError));
		stops.add(client.subscribeServerOffset((value) => {
			serverOffset = value;
			// Con el reloj del servidor corregido, los últimos cinco segundos se agendan exactos.
			scheduleHint();
		}, reportError));
		// Ranking parcial entre rondas: lo leen el anfitrión, los jugadores y la pantalla (S13).
		stops.add(client.subscribeRoundArchives(roomId, (value) => {
			archives = value ?? {};
			showCumulative();
			if (snapshot?.status === ROOM_STATUS.finished) showResults();
			else if (!roundSnapshot) applyReveal();
		}, reportError));
		stops.add(client.subscribeRoundReveal(roomId, (value) => {
			if (disposed || terminal) return;
			liveReveal = value ?? null;
			applyReveal();
		}, reportError));
		stops.add(client.subscribeRoundHint(roomId, (value) => {
			if (disposed || terminal) return;
			liveHint = value ?? null;
			applyHint();
			scheduleHint();
		}, reportError));
		stops.add(client.subscribeRound(roomId, (value) => {
			if (disposed || terminal) return;
			roundSnapshot = value ?? null;
			// El contador de encontrados es de la ronda: otra palabra empieza de cero (S27).
			const roundKey = roundSnapshot ? `${roundSnapshot.openedAt}:${roundSnapshot.durationMs}` : "";
			if (roundKey !== foundRoundKey) { foundRoundKey = roundKey; foundPublished = 0; }
			view.roundFound(roundSnapshot?.found);
			if (!roundSnapshot) {
				// La ronda terminó y se archivó: no hay ronda viva y todos ven el acumulado.
				clearInterval(roundTimer); roundTimer = undefined;
				clearHintTimer(); hintScheduleKey = undefined; liveHint = null;
				view.roundBetween();
				showCumulative();
				applyReveal();
				return;
			}
			view.drawRound(roundSnapshot);
			applyReveal();
			applyHint();
			scheduleHint();
			view.tickRound(Date.now() + serverOffset);
			showScores(); showOwnScore(); showCumulative();
			if (!roundTimer) roundTimer = setInterval(() => {
				if (!disposed && !terminal) view.tickRound(Date.now() + serverOffset);
			}, 1_000);
		}, reportError));
		if (role === "admin") {
			void refreshWords();
			stops.add(client.subscribeRoundReceipts(roomId, (value) => {
				receipts = value ?? {}; showScores(); showCumulative();
				// S27: la pantalla pública no puede leer comprobantes, así que el anfitrión
				// publica sólo el número y sólo cuando crece.
				void publishFound(roomId);
			}, reportError));
		}
		if (role === "player") {
			stops.add(client.subscribeOwnReceipt(roomId, (receipt) => {
				ownReceipt = receipt ?? null;
				showOwnScore(); showCumulative();
			}, reportError));
			const checkBan = () => {
				if (disposed || terminal) return;
				void client.readOwnBan(roomId).then((ban) => {
					if (ban && !disposed && !terminal) finish("El administrador te sacó de esta sala. Esta identidad no puede volver a entrar.");
				}).catch(reportError);
			};
			stops.add(client.subscribeOwnMember(roomId, (current) => {
				if (!current) checkBan();
			}, (error) => {
				// Revoking membership also revokes the members/ read listener before it can emit null.
				// The own-ban leaf remains readable; distinguish a kick from an ordinary listener failure.
				if (disposed || terminal) return;
				void client.readOwnBan(roomId).then((ban) => {
					if (disposed || terminal) return;
					if (ban) finish("El administrador te sacó de esta sala. Esta identidad no puede volver a entrar.");
					else reportError(error);
				}).catch(reportError);
			}));
		}
		if (role !== "player") void createJoinQrDataUrl({ text: urls.joinUrl, width: 256 }).then((dataUrl) => {
			if (!disposed && room?.roomId === roomId) view.showQr(dataUrl);
		}).catch((error) => reportError(new Error(`No se pudo generar el QR: ${error.message}`)));
		if (role !== "admin" && !recovered) await refreshPresence();
	}

	const HOST_ROOM_MESSAGES = Object.freeze({
		local: "Sala creada con el tablero aprobado en este navegador. Compartí el código o el QR.",
		saved: "Sala creada con el tablero guardado en tu cuenta. Compartí el código o el QR.",
		default: "Sala creada con las diez palabras por defecto en Fácil: podés cambiarlas cuando quieras. Compartí el código o el QR.",
	});
	const DEFAULT_HOST_TITLE = "Sopa de letras · JLA";

	/**
	 * S24: entrar como anfitrión termina con una sala lista. Si esta cuenta ya tiene una sala
	 * activa se recupera (nunca se crea una segunda); si no, se usa su tablero —el aprobado en
	 * este navegador, el guardado en su cuenta o las palabras de S20 en Fácil— y la sala se crea
	 * sola. La aprobación local se guarda en la cuenta (S23) para poder jugar desde otro equipo.
	 */
	async function startHostSession(created, alive) {
		const active = await created.findActiveHostRoom();
		if (!alive()) return;
		if (active) {
			await activate({ roomId: active.roomId, code: active.code, recovered: true });
			if (alive()) view.say("Administrador autorizado. Sala recuperada.");
			return;
		}
		const choice = chooseHostBoard({ localSetup: setup, saved: await created.readHostBoard() });
		if (!alive()) return;
		if (!choice.ok) {
			const approved = prepareBoardArtifact(setup).ok;
			view.adminReady(approved);
			view.say(`${choice.error} ${hostReadyMessage(created.config.mode)}`, true);
			return;
		}
		let syncError = "";
		if (choice.source !== "saved") {
			// Best effort: la sala se crea igual si la cuenta no acepta el guardado.
			try {
				await created.saveHostBoard({ setup: choice.setup });
			} catch (error) {
				syncError = error?.message ?? "No se pudo guardar el tablero en tu cuenta.";
			}
			if (!alive()) return;
		}
		await create(DEFAULT_HOST_TITLE, alive, choice.setup);
		if (!alive()) return;
		view.hostBoardSummary(choice.summary);
		const message = HOST_ROOM_MESSAGES[choice.source] ?? HOST_ROOM_MESSAGES.local;
		view.say(syncError ? `${message} El tablero no se pudo guardar en tu cuenta: ${syncError}` : message, Boolean(syncError));
	}

	async function authenticate(alive) {
		const created = await getClient();
		if (!alive()) return;
		await created.signInHost();
		if (!alive()) return;
		watchConnection();
		if (!(await created.isAllowlisted())) {
			// Sin lista de anfitriones: en el sitio publicado el mensaje trae el UID junto a un
			// botón para copiarlo; en el emulador se conserva el mensaje del paso local.
			const message = hostAllowlistMessage({ mode: created.config.mode, uid: created.uid() });
			if (created.config.mode === "publico") { view.notAllowlisted({ uid: created.uid(), message }); return; }
			throw new Error(message);
		}
		if (!alive()) return;
		if (params.code) {
			const found = await created.lookupCode(params.code);
			if (!alive()) return;
			if (found.meta?.hostUid !== created.uid()) throw new Error("Esta sala pertenece a otro administrador.");
			await activate({ roomId: found.roomId, code: params.code });
			view.say("Administrador autorizado. Sala recuperada.");
			return;
		}
		await startHostSession(created, alive);
	}

	async function create(title, alive, boardSetup = setup) {
		const created = await client.createRoom({ setup: boardSetup, title });
		if (!alive()) return created;
		history.replaceState(null, "", toHash({ name: "liveAdmin", params: { code: created.code, mode: params.mode } }));
		await activate(created);
		return created;
	}

	async function join(input, alive) {
		const created = await getPlayer();
		if (!alive()) return;
		const joined = await created.joinRoom(input);
		if (!alive()) return;
		const stored = remember(created.uid(), input.code, joined.roomId);
		history.replaceState(null, "", toHash({ name: "livePlayer", params: { code: input.code, mode: params.mode } }));
		await activate({ ...joined, code: input.code });
		if (alive()) view.say(stored ? "Ya tenés tu lugar. Esperá al administrador." : "Entraste, pero no se pudo guardar el reingreso automático en este navegador.", !stored);
	}

	async function startPlayer(alive) {
		const created = await getPlayer();
		if (!alive()) return;
		const hint = params.code && readHint(created.uid(), params.code);
		if (hint) {
			try {
				const member = await created.resumeMembership(hint.roomId);
				if (!alive()) return;
				await activate({ ...hint, member, recovered: true });
				view.say("Volviste a tu lugar con la misma identidad y alias.");
				return;
			} catch (error) { if (error.code !== LIVE_ERROR.notAMember) throw error; }
		}
		if (alive()) view.say("Ingresá el código, tu alias y tu avatar. No necesitás registrarte.");
	}

	async function startViewer(alive) {
		const created = await getClient();
		await created.signInViewer();
		if (!alive()) return;
		watchConnection();
		const joined = await created.joinViewer({ code: params.code });
		if (!alive()) return;
		await activate({ ...joined, code: params.code });
		if (alive()) view.say("Pantalla pública de solo lectura. Esperando participantes.");
	}

	view.root.dispose = async () => {
		if (disposed) return;
		disposed = true; operation += 1;
		clearTimeout(expiryTimer);
		clearInterval(roundTimer);
		clearHintTimer();
		view.dispose?.();
		for (const stop of stops) stop();
		stops.clear();
		await client?.dispose();
	};
	if (modeError) block(modeError.message);
	else if (role === "admin") {
		view.say(liveConfig.mode === "publico"
			? "Entrá con tu cuenta de Google autorizada. Sólo las cuentas de la lista de anfitriones pueden crear salas."
			: "Usá la cuenta de prueba autorizada del emulador; no es un acceso a producción.");
	} else queueMicrotask(() => { void run(role === "viewer" ? startViewer : startPlayer); });
	return view.root;
}
