// Hash router.
//
// GitHub Pages serves this app from a repository subdirectory and cannot rewrite
// unknown paths, so every route lives after "#". That keeps deep links working on
// reload, on a subpath deployment and offline, with no server configuration.

export const GAMES = Object.freeze(["sopa", "palabras"]);
export const ADMIN_SECTIONS = Object.freeze(["sopa", "palabras", "config"]);

// One exact public route, so `#/juego/sopa` and every other classic shape keep parsing
// as before. The screen behind it is a local board configurator: no room, no server.
const SOPA_MULTIPLAYER_HASH = "#/juego/sopa/multijugador";
const LIVE_ROUTE_SEGMENTS = Object.freeze({ liveAdmin: "admin", livePlayer: "sala", liveProjector: "pantalla" });

const DEFAULT_ADMIN_SECTION = "sopa";

export const GAME_LABELS = Object.freeze({
	sopa: "Sopa de letras",
	palabras: "Palabras desordenadas",
});

export const SECTION_LABELS = Object.freeze({
	sopa: "Sopa de letras",
	palabras: "Palabras desordenadas",
	config: "Configuración general",
});

const ADMIN_HASH = "#/admin";

function rawHash(hash) {
	if (typeof hash !== "string") return "";
	return hash.trim();
}

/** Parses a location hash into a route. Unknown shapes become "notFound". */
export function parseRoute(hash) {
	const raw = rawHash(hash);
	const path = raw.replace(/^#/, "").split("?")[0];
	const segments = path.split("/").filter((segment) => segment.length > 0);
	if (segments.length === 0) return { name: "home", params: {} };
	if (segments[0] === "juego" && segments.length === 3 && segments[1] === "sopa" && segments[2] === "multijugador") {
		return { name: "sopaMultiplayer", params: {} };
	}
	if (segments[0] === "juego" && segments[1] === "sopa") {
		const kind = segments[2];
		const query = new URLSearchParams(raw.split("?")[1] ?? "");
		const mode = query.get("modo") === "emulador" ? "emulator" : "disabled";
		if (kind === "admin" && segments.length === 3) {
			const code = query.get("sala") ?? "";
			if (code === "" || /^[0-9]{6}$/u.test(code)) return { name: "liveAdmin", params: { code, mode } };
		}
		if ((kind === "sala" || kind === "pantalla") && (segments.length === 4 || (kind === "sala" && segments.length === 3))) {
			const code = segments[3] ?? "";
			if ((kind === "sala" && code === "") || /^[0-9]{6}$/u.test(code)) {
				return { name: kind === "sala" ? "livePlayer" : "liveProjector", params: { code, mode } };
			}
		}
	}
	if (segments[0] === "juego" && segments.length === 2 && GAMES.includes(segments[1])) {
		return { name: "game", params: { game: segments[1] } };
	}
	if (segments[0] === "admin" && segments.length <= 2) {
		const section = segments[1] ?? DEFAULT_ADMIN_SECTION;
		if (ADMIN_SECTIONS.includes(section)) return { name: "admin", params: { section } };
	}
	return { name: "notFound", params: { raw } };
}

const LOOPBACK_HOSTS = Object.freeze(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Route the configurator's "create room" button opens. Only a loopback page asks for the
 * emulator; any other host leaves the mode unset so the lobby resolves the published site.
 */
export function liveAdminLaunchRoute(hostname) {
	const loopback = typeof hostname === "string" && LOOPBACK_HOSTS.includes(hostname.toLowerCase());
	return { name: "liveAdmin", params: { code: "", mode: loopback ? "emulator" : "disabled" } };
}

/** Serializes a route back to its canonical hash. */
export function toHash(route) {
	if (!route || route.name === "home") return "#/";
	if (route.name === "sopaMultiplayer") return SOPA_MULTIPLAYER_HASH;
	if (Object.hasOwn(LIVE_ROUTE_SEGMENTS, route.name)) {
		const code = route.params?.code ?? "";
		if ((code && !/^[0-9]{6}$/u.test(code)) || (route.name === "liveProjector" && !code)) return "#/";
		const query = new URLSearchParams();
		if (route.params?.mode === "emulator") query.set("modo", "emulador");
		if (route.name === "liveAdmin" && code) query.set("sala", code);
		const kind = LIVE_ROUTE_SEGMENTS[route.name];
		const suffix = route.name !== "liveAdmin" && code ? `/${code}` : "";
		return `#/juego/sopa/${kind}${suffix}${query.size ? `?${query}` : ""}`;
	}
	if (route.name === "game") return `#/juego/${route.params?.game ?? GAMES[0]}`;
	if (route.name === "admin") {
		const section = route.params?.section ?? DEFAULT_ADMIN_SECTION;
		return section === DEFAULT_ADMIN_SECTION ? ADMIN_HASH : `${ADMIN_HASH}/${section}`;
	}
	return "#/";
}

export function isAdminRoute(route) {
	return route?.name === "admin";
}

/**
 * The admin unlock lives in memory, so leaving the administration area must
 * forget it: coming back from the home screen asks for the PIN again, while
 * moving between admin sections does not.
 */
export function shouldLockOnNavigation(from, to) {
	return isAdminRoute(from) && !isAdminRoute(to);
}
