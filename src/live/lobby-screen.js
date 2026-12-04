// Owns one mounted Live view, its SDK lease, subscriptions and asynchronous results.
import { createLobbyView } from "../ui/live-lobby.js";
import { toHash } from "../core/router.js";
import {
	createLiveClient, createJoinQrDataUrl, hostAllowlistMessage, hostReadyMessage, liveRoomLinks,
	prepareBoardArtifact, resolveLiveMode, isRoomId, buildCumulativeRanking, buildRankingCsv, LIVE_ERROR,
} from "./lobby/index.js";
import { HOST_SIGN_IN_TIMEOUT_MS, OPERATION_TIMEOUT_MS } from "./lobby/timeouts.js";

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
		authenticate: () => run(authenticate, { timeoutMs: HOST_SIGN_IN_TIMEOUT_MS }), create: (title) => run((alive) => create(title, alive)),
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
		release: () => run(async () => {
			const { released } = await client.releaseViewers(room.roomId);
			view.say(released === 0
				? "No había pantallas públicas ocupadas."
				: `Se liberaron ${released} pantalla(s) pública(s). Recargá esa pantalla para volver a entrar.`);
		}),
		// S12: el ranking se descarga al equipo y sólo después, con confirmación explícita, se
		// borra la partida entera (sala, código e índice) en una sola escritura.
		end: () => run(async (alive) => {
			if (!room) return;
			const filename = `jla-live-ranking-${room.code}.csv`;
			view.downloadRanking(filename, buildRankingCsv(cumulativeRanking()));
			const confirmed = globalThis.confirm?.(
				`El ranking se descargó como ${filename}. ¿Borrar ahora todos los datos de la partida (sala, código y puntajes)?`,
			);
			if (!confirmed) {
				view.say("El ranking se descargó. La partida sigue guardada: podés terminar y borrar cuando quieras.");
				return;
			}
			const result = await client.deleteRoom({ roomId: room.roomId, code: room.code });
			if (!alive()) return;
			block(result.deleted
				? "La partida terminó y se borraron los datos de la sala y sus puntajes."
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
	 * Rondas que cuenta el ranking acumulado. El anfitrión ve además la ronda viva (tiene sus
	 * comprobantes); jugadores y pantalla ven las rondas ya archivadas, que es el ranking
	 * parcial entre rondas que pide S13.
	 */
	function cumulativeArchives() {
		const merged = { ...(archives ?? {}) };
		if (role === "admin" && roundSnapshot && receipts && typeof roundSnapshot.openedAt === "number") {
			merged.live = {
				target: roundSnapshot.target,
				openedAt: roundSnapshot.openedAt,
				durationMs: roundSnapshot.durationMs,
				receipts: Object.fromEntries(Object.entries(receipts).map(([uid, receipt]) => [uid, receipt?.receivedAt])),
			};
		}
		return merged;
	}

	/** Ranking acumulado con posiciones de competencia: lo usan la pantalla y el CSV final. */
	function cumulativeRanking() {
		return buildCumulativeRanking({ archives: cumulativeArchives(), roster: snapshot?.roster ?? [] });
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
	 * Pista de mitad de ronda (S17): celdas de la palabra que el servidor ya validó contra su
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
	 * S7: una sola escritura a mitad de ronda, nunca por segundo. Un único temporizador apunta
	 * a `openedAt + durationMs / 2` con el reloj del servidor (`serverTimeOffset` + reloj
	 * local). Al reconectar se reprograma y, si la mitad ya pasó y la pista no existe, se
	 * publica en ese momento; si ya está publicada no se vuelve a escribir.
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
		const halfAt = round.openedAt + Math.floor(round.durationMs / 2);
		const wait = Math.max(0, halfAt - (Date.now() + serverOffset));
		hintTimer = setTimeout(() => { hintTimer = undefined; void publishHint(); }, wait);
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
			// Con el reloj del servidor corregido, la mitad de ronda se agenda exacta.
			scheduleHint();
		}, reportError));
		// Ranking parcial entre rondas: lo leen el anfitrión, los jugadores y la pantalla (S13).
		stops.add(client.subscribeRoundArchives(roomId, (value) => {
			archives = value ?? {};
			showCumulative();
			if (!roundSnapshot) applyReveal();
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
		} else {
			const approved = prepareBoardArtifact(setup).ok;
			view.adminReady(approved);
			view.say(approved ? hostReadyMessage(created.config.mode) : "Primero configurá y aprobá un tablero en este navegador.", !approved);
		}
	}

	async function create(title, alive) {
		const created = await client.createRoom({ setup, title });
		if (!alive()) return;
		history.replaceState(null, "", toHash({ name: "liveAdmin", params: { code: created.code, mode: params.mode } }));
		await activate(created);
		if (alive()) view.say("Sala creada con el tablero aprobado. Compartí el código o el QR.");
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
