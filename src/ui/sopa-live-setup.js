// Local board configurator: ten editable words, a difficulty level, three previews and
// one approved board. It reuses the existing grid renderer and variant chrome and only
// talks to the model through its public functions; persistence is a callback, so this
// module never touches storage itself.
//
// The screen is preparatory: it configures a local board. It does not create a room,
// connect players or talk to Firebase.

import { normalizeWord } from "../core/letters.js";
import {
	LIVE_BOARD_SIZE,
	LIVE_DIFFICULTIES,
	LIVE_MAX_WORD_LENGTH,
	PREVIEW_COUNT,
	approveLivePreview,
	changeLiveDifficulty,
	editLiveWord,
	generateLivePreviews,
	selectLivePreview,
	validateLiveWords,
} from "../core/sopa-live-setup.js";
import { clear, el, uniqueId } from "./dom.js";
import { renderSopaGrid, solutionHighlights, solutionRows } from "./grid.js";

export function renderSopaLiveSetup({ initial, warnings = [], storageError = "", onSave, onLaunch, launchHint = "Piloto de lobby en localhost, con emuladores. No usa Firebase real." }) {
	const uid = uniqueId("sopa-live");
	const state = {
		setup: initial,
		showSolution: false,
		// Whether the browser confirmed the current setup is stored. A read failure or a
		// repair means the in-memory state is not what storage holds, so it starts false.
		persisted: !storageError && warnings.length === 0,
		status: storageError
			? { ok: false, message: storageError }
			: { ok: true, message: "Guardado en este navegador." },
	};

	const inputs = [];
	const hints = [];
	const messagesBox = el("div", { class: "live-setup__messages", role: "status", "aria-live": "polite" });
	const wordsBox = el("ol", { class: "word-list live-setup__word-list" });
	const errorsBox = el("div", { class: "live-setup__errors", role: "status", "aria-live": "polite" });
	const statusLine = el("p", { class: "live-setup__status", role: "status", "aria-live": "polite" });
	const previewsBox = el("div", { class: "live-setup__previews" });
	const generateButton = el("button", { class: "btn btn--primary", type: "button", onclick: () => generate() });
	const launchButton = onLaunch ? el("button", {
		class: "btn btn--primary", type: "button", "data-live-launch": "",
		onclick: async () => {
			launchButton.disabled = true;
			try { await onLaunch(state.setup); }
			catch (error) {
				state.status = { ok: false, message: error.message ?? "No se pudo abrir el piloto local." };
				syncStatus();
			}
			finally { launchButton.disabled = !state.persisted; }
		},
	}, "Continuar: crear sala de prueba") : null;

	function persist(successMessage) {
		const result = onSave(state.setup) ?? { ok: false, error: "No hay guardado disponible." };
		// The approved board may only claim persistence when this very write succeeded.
		state.persisted = Boolean(result.ok);
		state.status = result.ok
			? { ok: true, message: successMessage ?? "Guardado en este navegador." }
			: { ok: false, message: `No se guardó: ${result.error} Tus cambios siguen a la vista para que no los pierdas.` };
		syncStatus();
	}

	function syncStatus() {
		statusLine.textContent = state.status.message;
		statusLine.dataset.ok = state.status.ok ? "true" : "false";
		statusLine.classList.toggle("live-setup__status--error", !state.status.ok);
	}

	// --------------------------------------------------------------------- words

	function syncWords() {
		const validation = validateLiveWords(state.setup.words);
		const byIndex = new Map();
		for (const error of validation.errors) if (error.index >= 0) byIndex.set(error.index, error.message);
		inputs.forEach((input, index) => {
			const message = byIndex.get(index);
			input.setAttribute("aria-invalid", message ? "true" : "false");
			const hint = hints[index];
			hint.textContent = message ?? (normalizeWord(input.value) ?? "—");
			hint.dataset.ok = message ? "false" : "true";
			hint.classList.toggle("live-setup__word-hint--error", Boolean(message));
		});
		clear(errorsBox);
		if (!validation.ok) {
			errorsBox.append(el("p", { class: "form-error" }, "Revisá las palabras antes de generar:"));
			const list = el("ul", { class: "live-setup__error-list" });
			for (const error of validation.errors) list.append(el("li", {}, error.message));
			errorsBox.append(list);
		}
		generateButton.disabled = !validation.ok;
		generateButton.textContent =
			state.setup.previews.length > 0 ? `Generar ${PREVIEW_COUNT} variantes nuevas` : `Generar ${PREVIEW_COUNT} variantes`;
	}

	function renderWords() {
		clear(wordsBox);
		inputs.length = 0;
		hints.length = 0;
		state.setup.words.forEach((word, index) => {
			const normalizedHint = el("span", { class: "word-row__normalized" });
			const input = el("input", {
				class: "input live-setup__word-input",
				type: "text",
				value: word.text,
				autocomplete: "off",
				spellcheck: "false",
				"aria-label": `Palabra ${index + 1}`,
			});
			input.addEventListener("input", () => {
				const hadPreviews = state.setup.previews.length > 0;
				state.setup = editLiveWord(state.setup, index, input.value);
				if (hadPreviews) {
					state.showSolution = false;
					renderVariants();
				}
				syncWords();
				persist();
			});
			inputs.push(input);
			hints.push(normalizedHint);
			wordsBox.append(
				el(
					"li",
					{ class: "word-row live-setup__word-row" },
					el("span", { class: "word-row__index" }, String(index + 1)),
					input,
					normalizedHint,
				),
			);
		});
	}

	// ---------------------------------------------------------------- difficulty

	const difficultyBox = el("fieldset", { class: "live-setup__difficulty" });
	function renderDifficulty() {
		clear(difficultyBox);
		difficultyBox.append(el("legend", { class: "field__label" }, "Dificultad: direcciones permitidas"));
		const levels = el("div", { class: "live-setup__levels" });
		for (const level of LIVE_DIFFICULTIES) {
			const checked = level.id === state.setup.difficulty;
			const radio = el("input", {
				class: "live-setup__level-input",
				type: "radio",
				name: `${uid}-dificultad`,
				value: level.id,
				checked,
			});
			radio.addEventListener("change", () => {
				if (!radio.checked) return;
				const hadPreviews = state.setup.previews.length > 0;
				state.setup = changeLiveDifficulty(state.setup, level.id);
				state.showSolution = false;
				renderDifficulty();
				if (hadPreviews) renderVariants();
				syncWords();
				persist(`Nivel ${level.label}: ${level.description} Generá ${PREVIEW_COUNT} variantes para continuar.`);
			});
			levels.append(
				el(
					"label",
					{ class: "live-setup__level" },
					radio,
					el("span", { class: "live-setup__level-name" }, level.label),
					el("span", { class: "live-setup__level-arrows", "aria-hidden": "true" }, level.arrows),
					el("span", { class: "live-setup__level-desc" }, level.description),
				),
			);
		}
		difficultyBox.append(levels);
	}

	// ---------------------------------------------------------------- previews

	function selectPreview(variantId) {
		state.setup = selectLivePreview(state.setup, variantId);
		state.showSolution = false;
		persist();
		renderVariants();
	}

	function approve(variantId) {
		const result = approveLivePreview(state.setup, variantId);
		if (!result.ok) {
			state.status = { ok: false, message: result.error };
			syncStatus();
			return;
		}
		state.setup = result.state;
		persist("Tablero aprobado: se guardaron la cuadrícula, las ubicaciones y la semilla.");
		renderVariants();
	}

	function generate() {
		const result = generateLivePreviews(state.setup);
		if (!result.ok) {
			state.status = { ok: false, message: result.error };
			syncStatus();
			return;
		}
		state.setup = result.state;
		state.showSolution = false;
		persist(`Se generaron ${PREVIEW_COUNT} variantes distintas. Elegí una y aprobala.`);
		renderVariants();
		syncWords();
	}

	function renderVariants() {
		clear(previewsBox);
		const setup = state.setup;
		if (setup.previews.length === 0) {
			previewsBox.append(
				el(
					"p",
					{ class: "field__hint live-setup__empty" },
					"Todavía no hay tableros generados. Completá las diez palabras, elegí la dificultad y generá las tres variantes para elegir una.",
				),
			);
			return;
		}
		const strip = el("div", { class: "variant-strip", role: "group", "aria-label": "Variantes generadas" });
		setup.previews.forEach((variant, index) => {
			const selected = variant.id === setup.selectedVariantId;
			const chip = el(
				"button",
				{
					class: `variant-chip${selected ? " variant-chip--selected" : ""}`,
					type: "button",
					"aria-pressed": selected,
					onclick: () => selectPreview(variant.id),
				},
				`Variante ${index + 1}`,
			);
			if (variant.id === setup.approvedVariantId) chip.append(el("span", { class: "badge badge--gold" }, "Aprobada"));
			strip.append(chip);
		});
		previewsBox.append(strip);

		const variant = setup.previews.find((candidate) => candidate.id === setup.selectedVariantId) ?? setup.previews[0];
		const approved = variant.id === setup.approvedVariantId;
		const actions = el("div", { class: "row live-setup__variant-actions" });
		actions.append(
			el(
				"button",
				{
					class: "btn btn--ghost btn--small",
					type: "button",
					"aria-pressed": state.showSolution,
					onclick: () => {
						state.showSolution = !state.showSolution;
						renderVariants();
					},
				},
				state.showSolution ? "Ocultar solución" : "Ver solución",
			),
		);
		const badge = approved
			? el("span", { class: "badge badge--gold" }, state.persisted ? "Tablero aprobado" : "Aprobado en esta pantalla")
			: el("button", { class: "btn btn--primary btn--small", type: "button", onclick: () => approve(variant.id) }, "Aprobar esta variante");
		actions.append(badge);
		previewsBox.append(actions);
		const approvedSaved = approved && state.persisted;
		if (approved && launchButton) {
			launchButton.disabled = !approvedSaved;
			previewsBox.append(launchButton, el("p", { class: "field__hint" }, launchHint));
		}
		previewsBox.append(
			el(
				"div",
				{ class: "grid-scroll live-setup__grid" },
				renderSopaGrid({
					variant,
					highlights: state.showSolution ? solutionHighlights(variant) : new Map(),
					label: `Variante ${setup.previews.indexOf(variant) + 1} del tablero local`,
				}),
			),
		);
		if (state.showSolution) {
			const rows = solutionRows(variant, setup.words);
			previewsBox.append(
				el(
					"div",
					{ class: "table-scroll" },
					el(
						"table",
						{ class: "solution-table" },
						el(
							"thead",
							{},
							el("tr", {}, ...["#", "Palabra", "Dirección", "Inicio", "Fin"].map((heading) => el("th", { scope: "col" }, heading))),
						),
						el(
							"tbody",
							{},
							...rows.map((row) =>
								el(
									"tr",
									{},
									el("td", {}, String(row.index + 1)),
									el("td", {}, row.text),
									el("td", {}, row.direction),
									el("td", {}, row.start),
									el("td", {}, row.end),
								),
							),
						),
					),
				),
			);
		}
		if (approved) {
			previewsBox.append(
				el(
					"p",
					{
						class: approvedSaved ? "live-setup__frozen" : "live-setup__frozen live-setup__frozen--unsaved",
						role: approvedSaved ? "status" : "alert",
					},
					approvedSaved
						? "Tablero aprobado y guardado: la cuadrícula, las ubicaciones y la semilla quedan tal cual. No se regenera al recargar ni al volver a esta pantalla."
						: "Tablero aprobado solo en esta pantalla: el navegador no guardó el cambio, así que se pierde al recargar o al salir. Tus palabras, la selección y la aprobación siguen a la vista para que puedas reintentar.",
				),
			);
		}
	}

	// ------------------------------------------------------------------- mount

	renderWords();
	renderDifficulty();
	renderVariants();
	syncWords();
	syncStatus();

	for (const warning of warnings) {
		messagesBox.append(el("p", { class: "notice notice--warn" }, warning));
	}
	if (warnings.length === 0) messagesBox.append(el("p", { class: "notice notice--info" }, "Se guarda solo en este navegador."));

	return el(
		"div",
		{ class: "live-setup stack" },
		el(
			"header",
			{ class: "live-setup__head" },
			el("p", { class: "live-setup__eyebrow" }, "Modo local"),
			el("h1", { class: "live-setup__title" }, "Configurar tablero de sopa de letras"),
			el(
				"p",
				{ class: "live-setup__lead" },
				"Elegí las diez palabras y el nivel de dificultad, generá tres tableros y aprobá uno. El tablero aprobado queda guardado en este navegador.",
			),
			el(
				"p",
				{ class: "notice notice--info" },
				"Configuración local y preparatoria: no crea salas, no conecta jugadores y todavía no usa Firebase ni multijugador en línea. La versión clásica de la sopa sigue funcionando igual.",
			),
		),
		messagesBox,
		el(
			"div",
			{ class: "live-setup__columns" },
			el(
				"section",
				{ class: "panel live-setup__words" },
				el("h2", { class: "panel__title" }, "Las diez palabras"),
				el(
					"p",
					{ class: "field__hint" },
					`Podés escribir acentos: en la cuadrícula de ${LIVE_BOARD_SIZE} × ${LIVE_BOARD_SIZE} se ubican sin tildes. Cada palabra tiene que ser distinta y tener hasta ${LIVE_MAX_WORD_LENGTH} letras: si se pasa, el aviso dice cuántas entran.`,
				),
				wordsBox,
				errorsBox,
				difficultyBox,
				el(
					"div",
					{ class: "live-setup__generate" },
					generateButton,
					el(
						"p",
						{ class: "field__hint" },
						`Se generan ${PREVIEW_COUNT} tableros distintos con las direcciones del nivel elegido. Si una falla, no se cambia nada.`,
					),
				),
				statusLine,
			),
			el(
				"section",
				{ class: "panel live-setup__variants" },
				el("h2", { class: "panel__title" }, "Tableros generados"),
				previewsBox,
			),
		),
		el(
			"p",
			{ class: "field__hint live-setup__caveat" },
			"Las letras de relleno pueden formar la misma palabra por casualidad: la solución muestra la ubicación que la app colocó a propósito.",
		),
		el(
			"div",
			{ class: "form-actions" },
			el("a", { class: "btn btn--ghost", href: "#/" }, "Volver al inicio"),
			el("a", { class: "btn btn--ghost", href: "#/juego/sopa" }, "Jugar la sopa clásica"),
		),
	);
}
