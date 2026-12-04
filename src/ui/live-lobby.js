// Lobby presentation only. Untrusted aliases and messages are always text nodes.
import { el } from "./dom.js";
import { AVATAR_IDS, lobbyCopy } from "../live/lobby/index.js";
import { createRoundView } from "./live-round.js";

const AVATARS = {
	dove: ["🕊️", "Paloma"], cross: ["✝️", "Cruz"], fire: ["🔥", "Fuego"], sheep: ["🐑", "Oveja"],
	lion: ["🦁", "León"], bible: ["📖", "Biblia"], crown: ["👑", "Corona"], fish: ["🐟", "Pez"],
	olive: ["🫒", "Olivo"], anchor: ["⚓", "Ancla"], light: ["💡", "Luz"], heart: ["❤️", "Corazón"],
};

function saveCsv(filename, text) {
	const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	link.rel = "noopener";
	link.style.display = "none";
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export function createLobbyView({ role, code = "", mode, actions }) {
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
	const share = el("section", { class: "panel live-lobby__share" }, el("h2", {}, "Compartir sala"), codeDisplay, qr, joinLink, copyButton);
	if (admin) share.append(projectorLink);
	const people = el("section", { class: "panel" }, el("h2", {}, "Sala de espera"), mine, count, roomStatus, roster);
	const room = el("div", { class: "live-lobby__layout", hidden: true }, people);
	if (admin || projector) room.append(share);
	const round = createRoundView({
		role,
		onStart: actions.startRound,
		onSelect: actions.selectAnswer,
		onClose: actions.closeRound,
		onNext: actions.nextRound,
	});
	room.append(round.root);
	const lock = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "lock", onclick: () => actions.lock() }, "Bloquear ingreso") : null;
	// S12: primero se descarga el ranking y recién después se borra la partida (dos pasos).
	const end = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "end", onclick: () => actions.end() }, "Terminar y borrar la partida") : null;
	const release = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "release", onclick: () => actions.release() }, "Liberar pantallas públicas") : null;
	if (admin) people.append(el("div", { class: "form-actions" }, lock, release, end));
	root.append(room, el("a", { class: "btn btn--ghost", href: "#/" }, "Volver al inicio"));

	function setBusy(value) {
		busy = value;
		root.setAttribute("aria-busy", String(value));
		for (const button of root.querySelectorAll("button")) button.disabled = value || button.dataset.ineligible === "true";
	}
	function say(message, error = false) {
		status.textContent = message;
		status.className = `notice ${error ? "notice--warn" : "notice--info"}`;
		status.setAttribute("role", error ? "alert" : "status");
	}
	return {
		root, say, setBusy,
		/** Descarga local del ranking: Blob + object URL, sin red ni servicios. */
		downloadRanking(filename, text) { saveCsv(filename, text); },
		roundWords: (words) => round.words(words),
		drawRound: (value) => {
			round.draw(value);
			if (round.root.hidden) return;
			roundStarted = true;
			if (lock) { lock.textContent = "Ingreso cerrado durante la ronda"; lock.dataset.ineligible = "true"; lock.disabled = true; }
			if (!admin && round.root.parentNode === room) room.prepend(round.root);
		},
		tickRound: (now) => round.tick(now),
		roundBetween: () => round.betweenRounds(),
		roundRanking: (entries) => round.ranking(entries),
		roundAccumulated: (text) => round.accumulated(text),
		roundResult: (message, score) => round.result(message, score),
		roundScores: (entries) => round.leaderboard(entries),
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
		block(message) {
			say(message, true); joinForm.hidden = true; createForm.hidden = true; if (login) login.hidden = true;
			connection.textContent = "Esta sala no está disponible para esta sesión.";
			roomStatus.textContent = "Sala no disponible";
			for (const button of root.querySelectorAll("button")) { button.dataset.ineligible = "true"; button.disabled = true; }
		},
		showRoom({ code: roomCode, joinUrl, projectorUrl, member }) {
			joinForm.hidden = true; createForm.hidden = true; if (login) login.hidden = true;
			room.hidden = false; codeDisplay.textContent = roomCode;
			joinLink.href = joinUrl; joinLink.textContent = joinUrl;
			projectorLink.href = projectorUrl;
			if (member) mine.textContent = `${member.alias} · tu lugar es el ${Number(member.seat) + 1}.`;
		},
		showQr(dataUrl) { qr.src = dataUrl; qr.hidden = false; },
		draw(snapshot, uid) {
			title.textContent = snapshot.title || "JLA Live · sala de espera";
			count.textContent = `${snapshot.seatsTaken ?? 0}/30 participantes · ${snapshot.connectedCount ?? 0} conectados`;
			const closed = snapshot.status === "GAME_CANCELLED";
			if (closed) roomStatus.textContent = "Sala cerrada";
			else if (snapshot.locked) roomStatus.textContent = "Ingreso bloqueado · quienes ya entraron pueden reconectarse";
			else roomStatus.textContent = "Ingreso abierto · esperando a los participantes";
			if (lock) {
				if (roundStarted) lock.textContent = "Ingreso cerrado durante la ronda";
				else lock.textContent = snapshot.locked ? "Permitir ingreso" : "Bloquear ingreso";
				lock.dataset.ineligible = String(closed || roundStarted);
				if (end) end.dataset.ineligible = String(closed);
				if (release) release.dataset.ineligible = String(closed);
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
