// Lobby presentation only. Untrusted aliases and messages are always text nodes.
import { el } from "./dom.js";
import { AVATAR_IDS, ROOM_STATUS, formatScore, lobbyCopy } from "../live/lobby/index.js";
import {
	MUSIC_DEFAULT_VOLUME,
	initialMusicState,
	musicSource,
	musicTrack,
	readStoredVolume,
	reduceMusicState,
	writeStoredVolume,
} from "../live/audio/music.js";
import { createRoundView } from "./live-round.js";

const AVATARS = {
	dove: ["🕊️", "Paloma"], cross: ["✝️", "Cruz"], fire: ["🔥", "Fuego"], sheep: ["🐑", "Oveja"],
	lion: ["🦁", "León"], bible: ["📖", "Biblia"], crown: ["👑", "Corona"], fish: ["🐟", "Pez"],
	olive: ["🫒", "Olivo"], anchor: ["⚓", "Ancla"], light: ["💡", "Luz"], heart: ["❤️", "Corazón"],
};

/** Medallas del podio (S25): una por puesto, no por fila, así dos terceros comparten el bronce. */
const MEDALS = { 1: "🥇", 2: "🥈", 3: "🥉" };

/**
 * Música de fondo (S14): sólo en la pantalla pública y en el anfitrión, nunca en el teléfono
 * del jugador. Arranca en pausa y muda porque los navegadores bloquean el autoplay; el volumen
 * se recuerda en este navegador y cada pista se repite en bucle. Los archivos son del mismo
 * sitio: no hay pedidos a ninguna otra red.
 */
function createMusicControls({ audioBase = "" } = {}) {
	let storage;
	try { storage = globalThis.localStorage; } catch { storage = undefined; }
	let state = initialMusicState({ volume: readStoredVolume(storage) });
	let shownIndex = 0;
	const audio = el("audio", {
		"data-music-audio": "", src: musicSource(musicTrack(state.index), audioBase),
		loop: true, preload: "none", muted: true, hidden: true,
	});
	const title = el("p", { class: "live-music__title", "data-music-title": "", "aria-live": "polite" });
	const toggle = el("button", {
		class: "btn btn--ghost live-music__button", type: "button", "data-action": "music-toggle",
		"aria-label": "Reproducir música", onclick: () => dispatch({ type: "toggle" }),
	}, "Reproducir música");
	const next = el("button", {
		class: "btn btn--ghost live-music__button", type: "button", "data-action": "music-next",
		"aria-label": "Siguiente pista", onclick: () => dispatch({ type: "next" }),
	}, "Siguiente pista");
	const volume = el("input", {
		class: "live-music__volume", id: "live-music-volume", "data-music-volume": "", type: "range",
		min: "0", max: "100", step: "5", value: String(Math.round(state.volume * 100)),
		oninput: () => dispatch({ type: "volume", value: Number(volume.value) / 100 }),
	});
	const volumeValue = el("output", { for: "live-music-volume", "data-music-volume-value": "", "aria-live": "off" });
	const root = el("section", { class: "panel live-music", "data-music": "", "aria-label": "Música de fondo" },
		el("h2", { class: "live-music__heading" }, "Música de fondo"), title,
		audio,
		el("div", { class: "live-music__actions" }, toggle, next),
		el("div", { class: "live-music__volume-row" },
			el("label", { class: "field__label", for: "live-music-volume" }, "Volumen de la música"), volume, volumeValue));

	function describeTrack() {
		const track = musicTrack(state.index);
		title.textContent = `${track.title} — ${track.artist} · ${track.license}`;
		title.dataset.musicTrack = track.id;
	}
	function apply() {
		if (state.index !== shownIndex) {
			shownIndex = state.index;
			audio.src = musicSource(musicTrack(state.index), audioBase);
			describeTrack();
		}
		audio.loop = true;
		audio.muted = state.muted;
		audio.volume = state.volume;
		toggle.textContent = state.playing ? "Pausar música" : "Reproducir música";
		toggle.setAttribute("aria-label", toggle.textContent);
		volume.value = String(Math.round(state.volume * 100));
		volumeValue.textContent = `${Math.round(state.volume * 100)} %`;
	}
	function dispatch(action) {
		state = reduceMusicState(state, action);
		if (action.type === "volume") writeStoredVolume(storage, state.volume);
		apply();
		if (state.playing) {
			// Un toque real habilita el audio; si el navegador igual lo bloquea, los controles siguen.
			Promise.resolve(audio.play?.()).catch(() => {});
		} else {
			audio.pause?.();
		}
	}
	describeTrack();
	apply();
	return {
		root,
		dispose() {
			audio.pause?.();
			audio.removeAttribute("src");
		},
	};
}

export function createLobbyView({ role, code = "", mode, actions, audioBase = "", now }) {
	const admin = role === "admin";
	const projector = role === "viewer";
	// Los textos salen del modo resuelto (T4): el emulador avisa que Firebase está emulado y el
	// sitio publicado usa texto neutro con ingreso de Google para el anfitrión.
	const copy = lobbyCopy(mode);
	let busy = false;
	let roundStarted = false;
	const status = el("p", { class: "notice notice--info", role: "status", "aria-live": "polite" }, copy.status);
	const connection = el("p", { class: "live-lobby__connection", role: "status" }, "Sin conexión iniciada");
	const headings = { admin: "Administrar sala", viewer: "JLA Live · pantalla pública", player: "Entrar a JLA Live" };
	const title = el("h1", {}, headings[role]);
	const root = el("main", { class: `page live-lobby${projector ? " live-lobby--projector play" : ""}`, id: "contenido", tabindex: "-1" },
		el("p", { class: "badge badge--gold" }, copy.badge), title,
		el("p", { class: "field__hint" }, copy.hint), connection, status);
	const login = admin ? el("button", { type: "button", class: "btn btn--primary", "data-action": "authenticate", onclick: () => actions.authenticate() }, copy.login) : null;
	if (login) root.append(login);
	const titleInput = el("input", { class: "input", id: "live-title", value: "Sopa de letras · JLA", maxlength: "80", required: true });
	const createButton = el("button", { type: "submit", class: "btn btn--primary", "data-action": "create" }, "Crear sala con el tablero aprobado");
	const createForm = el("form", { class: "panel live-lobby__form", hidden: true },
		el("label", { for: "live-title", class: "field__label" }, "Título de la sala"), titleInput,
		el("p", { class: "field__hint" }, "Se usa exactamente el tablero aprobado, sin regenerarlo ni compartir sus soluciones."), createButton);
	createForm.addEventListener("submit", (event) => { event.preventDefault(); void actions.create(titleInput.value); });
	if (admin) root.append(createForm);
	const codeInput = el("input", { class: "input", id: "live-code", value: code, type: "text", inputmode: "numeric", pattern: "[0-9]{6}", maxlength: "6", required: true, autocomplete: "off" });
	const aliasInput = el("input", { class: "input", id: "live-alias", type: "text", minlength: "2", maxlength: "20", required: true, autocomplete: "nickname" });
	const avatars = el("fieldset", { class: "live-lobby__avatars" }, el("legend", {}, "Elegí tu avatar"));
	for (const id of AVATAR_IDS) {
		const [glyph, label] = AVATARS[id];
		avatars.append(el("label", { class: "live-lobby__avatar-choice" },
			el("input", { type: "radio", name: "live-avatar", value: id, checked: id === "dove" }),
			el("span", { "aria-hidden": "true" }, glyph), el("span", { class: "live-lobby__avatar-label" }, label)));
	}
	// Cuenta no autorizada: el UID se muestra en un campo de sólo lectura y se puede copiar.
	// La aplicación nunca escribe la lista de anfitriones.
	const hostUid = el("input", { class: "input live-lobby__uid", id: "live-host-uid", type: "text", readonly: true, "data-live-host-uid": "", value: "" });
	const hostAllowlist = el("section", { class: "panel live-lobby__allowlist", hidden: true, "aria-labelledby": "live-allowlist-title" },
		el("h2", { id: "live-allowlist-title" }, copy.allowlistTitle),
		el("p", { class: "field__hint" }, copy.allowlistHint),
		el("label", { class: "field__label", for: "live-host-uid" }, copy.allowlistUidLabel), hostUid,
		el("div", { class: "form-actions" },
			el("button", { class: "btn btn--ghost", type: "button", "data-action": "copy-uid", onclick: () => actions.copyUid(hostUid.value) }, copy.copyUid)));
	const joinForm = el("form", { class: "panel live-lobby__form" },
		el("label", { class: "field__label", for: "live-code" }, "Código de seis dígitos"), codeInput,
		el("label", { class: "field__label", for: "live-alias" }, "Nombre o alias"), aliasInput, avatars,
		el("button", { type: "submit", class: "btn btn--primary", "data-action": "join" }, "Entrar a la sala"));
	joinForm.addEventListener("submit", (event) => {
		event.preventDefault();
		void actions.join({ code: codeInput.value, alias: aliasInput.value, avatar: joinForm.querySelector("input[name=live-avatar]:checked").value });
	});
	if (role === "player") root.append(joinForm);
	if (admin) root.append(hostAllowlist);
	const codeDisplay = el("p", { class: "live-lobby__code", "data-live-code": "", "aria-label": "Código de la sala" });
	const roomStatus = el("p", { class: "live-lobby__state", role: "status" });
	const mine = el("p", { class: "live-lobby__mine", "data-live-member": "" });
	const count = el("p", { class: "live-lobby__count", "data-live-count": "" });
	const roster = el("ul", { class: "live-lobby__roster", "aria-label": "Participantes", "data-live-roster": "" });
	const joinLink = el("a", { class: "live-lobby__link", target: "_blank", rel: "noopener noreferrer", "data-live-join-url": "" });
	const projectorLink = el("a", { class: "btn btn--ghost", target: "_blank", rel: "noopener noreferrer", "data-live-projector-url": "" }, "Abrir pantalla pública");
	const qr = el("img", { class: "live-lobby__qr", alt: "QR con el enlace de ingreso a esta sala", width: "256", height: "256", "data-live-qr": "", hidden: true });
	const copyButton = el("button", { class: "btn btn--ghost", type: "button", "data-action": "copy", onclick: () => actions.copy(joinLink.href) }, "Copiar enlace");
	// S24: resumen compacto del tablero con el que se creó la sala (dificultad y palabras).
	const boardSummary = el("p", { class: "live-lobby__board-summary", "data-live-board-summary": "", role: "status", hidden: true });
	const share = el("section", { class: "panel live-lobby__share" }, el("h2", {}, "Compartir sala"), codeDisplay, qr, joinLink, copyButton, boardSummary);
	if (admin) share.append(projectorLink);
	const people = el("section", { class: "panel" }, el("h2", {}, "Sala de espera"), mine, count, roomStatus, roster);
	const room = el("div", { class: "live-lobby__layout", hidden: true }, people);
	if (admin || projector) room.append(share);
	const round = createRoundView({
		role,
		now,
		onStart: actions.startRound,
		onSelect: actions.selectAnswer,
		onClose: actions.closeRound,
		onNext: actions.nextRound,
		onReveal: actions.revealSolution,
	});
	room.append(round.root);
	// S14: la música sólo vive en la pantalla pública y en el anfitrión.
	const music = admin || projector ? createMusicControls({ audioBase }) : null;
	if (music) room.append(music.root);
	const lock = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "lock", onclick: () => actions.lock() }, "Bloquear ingreso") : null;
	// S24: cambiar el tablero sólo vale antes de la primera ronda: la sala vacía se borra y se
	// abre el configurador.
	const changeBoard = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "change-board", onclick: () => actions.changeBoard() }, "Cambiar tablero") : null;
	// S25: finalizar el juego en cualquier momento (también con una ronda viva). Deja de valer
	// con la sala cerrada; después de finalizar, la pantalla pasa a los resultados.
	const finish = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "finish", onclick: () => actions.finishGame() }, "Finalizar juego") : null;
	// S25: borrar la partida entera ya sin descarga de CSV, desde los resultados.
	const deleteGame = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "delete-game", onclick: () => actions.deleteGame() }, "Borrar partida") : null;
	const release = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "release", onclick: () => actions.release() }, "Liberar pantallas públicas") : null;
	if (admin) people.append(el("div", { class: "form-actions" }, changeBoard, lock, release, finish));
	root.append(room);
	// T6b/S16: el jugador y la pantalla pública no reciben ninguna salida al resto del sitio.
	const backHome = admin ? el("a", { class: "btn btn--ghost", href: "#/" }, "Volver al inicio") : null;
	if (backHome) root.append(backHome);
	// S25: la pantalla de resultados reemplaza la sala entera (nada de grilla, palabra, reloj,
	// fuego, QR ni código). El anfitrión conserva el borrado y su salida al inicio; la pantalla
	// pública conserva la música.
	const resultsPanel = el("section", { class: "panel live-lobby__results", "data-live-results-panel": "", "aria-labelledby": "live-results-title" },
		el("h2", { class: "live-lobby__results-title", id: "live-results-title" }, "Resultados finales"),
		el("ol", { class: "live-lobby__podium", "data-live-podium": "", "aria-label": "Podio de la partida" }),
		el("h3", { class: "live-lobby__results-subtitle" }, "Ranking completo"),
		el("ol", { class: "live-lobby__results-list", "data-live-results": "", "aria-label": "Ranking completo de la partida" }));
	const podiumList = resultsPanel.querySelector("[data-live-podium]");
	const resultsList = resultsPanel.querySelector("[data-live-results]");
	if (admin) resultsPanel.append(el("div", { class: "form-actions" }, deleteGame));
	if (backHome) resultsPanel.append(backHome);
	let resultsShown = false;

	function setBusy(value) {
		busy = value;
		root.setAttribute("aria-busy", String(value));
		for (const button of root.querySelectorAll("button")) {
			// S30: las letras del tablero nunca se bloquean por una operación en curso. Su estado
			// lo decide sólo la ronda: deshabilitadas para quien no juega, después de acertar, con
			// un resultado que ya tiene puntaje y al terminar.
			if (button.matches("[data-round-cell]")) continue;
			button.disabled = value || button.dataset.ineligible === "true";
		}
	}
	function say(message, error = false) {
		status.textContent = message;
		status.className = `notice ${error ? "notice--warn" : "notice--info"}`;
		status.setAttribute("role", error ? "alert" : "status");
	}
	return {
		root, say, setBusy,
		roundWords: (words) => round.words(words),
		drawRound: (value) => {
			round.draw(value);
			if (round.root.hidden) return;
			roundStarted = true;
			if (lock) { lock.textContent = "Ingreso cerrado durante la ronda"; lock.dataset.ineligible = "true"; lock.disabled = true; }
			// S24: con la primera palabra jugada ya no se cambia el tablero de la sala.
			if (changeBoard) { changeBoard.dataset.ineligible = "true"; changeBoard.disabled = true; }
			if (!admin && round.root.parentNode === room) room.prepend(round.root);
		},
		tickRound: (now) => round.tick(now),
		roundBetween: () => round.betweenRounds(),
		/** Solución revelada (S15): la clave que ya validó el servidor contra la privada. */
		roundReveal: (answerKey) => round.reveal(answerKey),
		/** S27: cuántos la encontraron, para el anfitrión y la pantalla pública. */
		roundFound: (count) => round.found(count),
		roundRanking: (entries) => round.ranking(entries),
		roundAccumulated: (text) => round.accumulated(text),
		roundResult: (message, score) => round.result(message, score),
		/** Acierto del jugador (S21): texto con los puntos, sonido, vibración y confeti. */
		roundCorrect: (score) => round.correct(score),
		/** Selección equivocada: tono grave y suave, sin confeti ni vibración. */
		roundWrong: (message) => round.wrong(message),
		roundScores: (entries) => round.leaderboard(entries),
		/**
		 * Resultados finales (S25): el podio y el ranking completo reemplazan la sala entera, así
		 * que no queda grilla, palabra, reloj, fuego, QR ni código en el DOM. El anfitrión
		 * conserva «Borrar partida» y «Volver al inicio»; el jugador nunca llega acá (S16).
		 */
		results({ ranking = [], podium = [] } = {}) {
			podiumList.replaceChildren(...podium.map((row) => el("li", {
				class: "live-lobby__podium-row", "data-position": String(row.position),
			},
			el("span", { class: "live-lobby__podium-medal", "aria-hidden": "true" }, MEDALS[row.position] ?? ""),
			el("span", { class: "live-lobby__glyph", "aria-hidden": "true" }, AVATARS[row.avatar]?.[0] ?? "👤"),
			el("span", { class: "live-lobby__podium-name" }, row.alias || "Jugador"),
			el("span", { class: "live-lobby__podium-points" }, `${formatScore(row.score)} puntos`))));
			resultsList.replaceChildren(...ranking.map((row) => el("li", { class: "live-lobby__results-row", "data-position": String(row.position) },
				`${row.position}. ${row.alias || "Jugador"} · ${formatScore(row.score)} ${row.score === 1 ? "punto" : "puntos"}`)));
			if (!resultsShown) {
				resultsShown = true;
				round.dispose();
				if (music) resultsPanel.append(music.root);
				root.replaceChildren(resultsPanel);
			}
			setBusy(busy);
		},
		connected(value) { connection.textContent = value ? copy.connected : copy.reconnecting; },
		adminReady(approved) {
			login.hidden = true;
			createForm.hidden = false;
			createButton.dataset.ineligible = String(!approved);
			createButton.disabled = !approved || busy;
		},
		/** Cuenta de Google fuera de `allowlist`: mensaje y UID copiable, sin auto-habilitarse. */
		notAllowlisted({ uid, message }) {
			hostUid.value = typeof uid === "string" ? uid : "";
			hostAllowlist.hidden = false;
			say(message ?? "Tu cuenta de Google no está en la lista de anfitriones autorizados.", true);
			createForm.hidden = true;
		},
		/**
		 * Final de la partida para el jugador y la pantalla pública (S16): sólo el agradecimiento,
		 * el mensaje del estado y, si se conoce, el puntaje final. Sin «Volver al inicio», sin
		 * enlaces a los juegos clásicos y sin controles de la partida.
		 */
		finished({ message, score = null } = {}) {
			const panel = el("section", {
				class: "panel live-lobby__final", "data-live-finished": "", "aria-labelledby": "live-final-title",
			},
			el("h2", { class: "live-lobby__final-title", id: "live-final-title" }, "¡Gracias por tu participación!"),
			message ? el("p", { class: "notice notice--warn", role: "alert" }, message) : null,
			score ? el("p", { class: "live-lobby__final-score", "data-live-final-score": "", role: "status" }, score) : null);
			music?.dispose();
			root.replaceChildren(panel);
			root.setAttribute("aria-busy", "false");
		},
		block(message) {
			say(message, true); joinForm.hidden = true; createForm.hidden = true; if (login) login.hidden = true;
			connection.textContent = "Esta sala no está disponible para esta sesión.";
			roomStatus.textContent = "Sala no disponible";
			// S25: en los resultados el aviso del estado vive fuera de la sala que ya no se ve; se
			// mueve al panel para que la confirmación del borrado sea visible, y no se puede borrar
			// dos veces con el mismo botón.
			if (resultsShown) resultsPanel.prepend(status);
			for (const button of root.querySelectorAll("button")) { button.dataset.ineligible = "true"; button.disabled = true; }
		},
		showRoom({ code: roomCode, joinUrl, projectorUrl, member }) {
			joinForm.hidden = true; createForm.hidden = true; if (login) login.hidden = true;
			room.hidden = false; codeDisplay.textContent = roomCode;
			joinLink.href = joinUrl; joinLink.textContent = joinUrl;
			projectorLink.href = projectorUrl;
			if (member) mine.textContent = `${member.alias} · tu lugar es el ${Number(member.seat) + 1}.`;
		},
		hostBoardSummary({ difficultyLabel, words }) {
			const list = Array.isArray(words) ? words : [];
			boardSummary.hidden = false;
			boardSummary.textContent = `Tablero: ${difficultyLabel || "—"} · ${list.join(", ")}`;
		},
		showQr(dataUrl) { qr.src = dataUrl; qr.hidden = false; },
		disposeMusic() { music?.dispose(); },
		/** Cierre de la vista: música, fuego, audio del jugador y temporizadores propios. */
		dispose() { round.dispose(); music?.dispose(); },
		draw(snapshot, uid) {
			title.textContent = snapshot.title || "JLA Live · sala de espera";
			count.textContent = `${snapshot.seatsTaken ?? 0}/30 participantes · ${snapshot.connectedCount ?? 0} conectados`;
			const closed = snapshot.status === ROOM_STATUS.cancelled;
			const finished = snapshot.status === ROOM_STATUS.finished;
			if (closed) roomStatus.textContent = "Sala cerrada";
			else if (finished) roomStatus.textContent = "Juego finalizado";
			else if (snapshot.locked) roomStatus.textContent = "Ingreso bloqueado · quienes ya entraron pueden reconectarse";
			else roomStatus.textContent = "Ingreso abierto · esperando a los participantes";
			if (lock) {
				if (roundStarted) lock.textContent = "Ingreso cerrado durante la ronda";
				else lock.textContent = snapshot.locked ? "Permitir ingreso" : "Bloquear ingreso";
				lock.dataset.ineligible = String(closed || roundStarted);
				if (finish) finish.dataset.ineligible = String(closed || finished);
				if (release) release.dataset.ineligible = String(closed);
				if (changeBoard) changeBoard.dataset.ineligible = String(closed || roundStarted);
			}
			const connected = new Set(snapshot.connectedUids ?? []);
			roster.replaceChildren(...(snapshot.roster ?? []).map((person) => {
				const row = el("li", { class: "live-lobby__person" },
					el("span", { class: "live-lobby__glyph", "aria-hidden": "true" }, AVATARS[person.avatar]?.[0] ?? "👤"),
					el("span", { class: "live-lobby__person-name" }, person.alias),
					el("span", { class: "live-lobby__presence" }, connected.has(person.uid) ? "Conectado" : "Sin conexión"));
				if (admin && !closed) row.append(el("button", { class: "btn btn--ghost btn--small", type: "button", "data-action": "kick", "aria-label": `Expulsar a ${person.alias}`, onclick: () => actions.kick(person.uid, person.alias) }, "Expulsar"));
				if (person.uid === uid) row.dataset.self = "true";
				return row;
			}));
			setBusy(busy);
		},
	};
}
