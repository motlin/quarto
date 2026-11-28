import {readFile} from "node:fs/promises";
import {extname, resolve} from "node:path";
import {chromium} from "playwright";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {runnerImport, type InlineConfig} from "vite";
import {asCell, type Cell} from "../src/game/cells.ts";
import {shortValue} from "../src/game/evaluation.ts";
import {asPiece, type Piece} from "../src/game/pieces.ts";
import {initSync, WasmSolver} from "../src/solver/pkg/quarto_solver.js";

// Renders public/og.jpg, the 1200x630 card link previews show: the title and tagline beside the game's own board,
// drawn by Board.tsx and dressed by src/styles, holding a midgame position whose move labels come from the real
// solver. The fonts are the fontsource files in node_modules, so it needs no network. Run it with `just og-image`
// after changing the board, the pieces or the palette.
const WEB = resolve(import.meta.dirname, "..");
const OUT = resolve(WEB, "public/og.jpg");
// The felt's gradient makes a PNG of the card several times larger than this JPEG, which some apps refuse to fetch.
const QUALITY = 85;
// The page loads from a made-up origin whose every request is answered from web/, so src/styles/index.css and its
// @imports resolve exactly as they do in the app.
const ORIGIN = "http://og.invalid";
const TYPES: Readonly<Record<string, string>> =
{
	".css": "text/css",
	".woff2": "font/woff2",
	".woff": "font/woff",
};
/** The wasm side's sentinel for an empty cell. */
const NO_PIECE = 16;

// A squares-rules game seven placements in, as [piece, cell] pairs, with light square tall solid in hand. Its labels
// cover all three outcomes, and its pieces mix both woods, both shapes, both heights and hollow tops.
const MOVES: readonly (readonly [Piece, Cell])[] = [
	[8, 15],
	[11, 8],
	[13, 12],
	[5, 7],
	[7, 2],
	[14, 5],
	[0, 9],
];
const LAST_CELL: Cell = 9;
const HAND: Piece = 6;

// Node runs the plain modules above itself; the components are TSX, so Vite's module runner transforms them.
const VITE: InlineConfig =
{
	root: WEB,
	configFile: false,
	logLevel: "error",
};
const {Board} = (await runnerImport<typeof import("../src/ui/Board.tsx")>("/src/ui/Board.tsx", VITE)).module;
const {Chip} = (await runnerImport<typeof import("../src/ui/Hint.tsx")>("/src/ui/Hint.tsx", VITE)).module;

initSync(
	{
		module: await readFile(resolve(WEB, "src/solver/pkg/quarto_solver_bg.wasm")),
	},
);
const solver = new WasmSolver(true);
solver.loadBook(await readFile(resolve(WEB, "src/solver/books/squares.qbk")));
for (const [piece, cell] of MOVES)
{
	if (!solver.applySelect(piece) || !solver.applyPlace(cell))
	{
		throw new Error(`Illegal move: piece ${piece} to cell ${cell}`);
	}
}
if (!solver.applySelect(HAND))
{
	throw new Error(`Piece ${HAND} is not available`);
}
const movesLeft = solver.movesLeft();
const board = Array.from(
	{
		length: 16,
	},
	(_, cell) => (solver.pieceAt(cell) === NO_PIECE ? null : asPiece(solver.pieceAt(cell))),
);
const legal = board.flatMap((piece, cell) => (piece === null ? [asCell(cell)] : []));
const hints = new Map(legal.map((cell) => [cell, shortValue(solver.evaluatePlace(cell), movesLeft)]));
solver.free();

const boardMarkup = renderToStaticMarkup(
	createElement(
		Board,
		{
			board,
			legalCells: new Set(legal),
			onPlace: () =>
			{
			},
			lastCell: LAST_CELL,
			pendingCell: null,
			winningCells: new Set<Cell>(),
			hints,
			dropCell: null,
		},
	),
);
const chip = (label: string): string =>
	renderToStaticMarkup(
		createElement(
			Chip,
			{
				label,
			},
		),
	);

const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/src/styles/index.css">
<style>
	html, body { width: 1200px; height: 630px; overflow: hidden; }
	body { display: grid; grid-template-columns: 1fr 570px; align-items: center; gap: 56px; padding: 0 30px 0 84px;
		background: radial-gradient(90% 120% at 0% 0%, var(--panel) 0%, transparent 70%), var(--ground); }
	h1 { font-size: 112px; letter-spacing: -0.035em; }
	.tagline { font-family: var(--display); font-weight: 600; font-size: 40px; line-height: 1.15; letter-spacing: -0.015em;
		margin: 26px 0 0; color: var(--ink); text-wrap: balance; }
	.legend { margin: 34px 0 0; font-size: 25px; line-height: 1.6; color: var(--ink-muted); }
	.legend .chip { font-size: 23px; font-weight: 500; padding: 2px 9px; border-radius: 5px; }
	.board { max-width: none; width: 570px; gap: 9px; padding: 18px; border-width: 11px; }
	.board .hint { font-size: 19px; left: 7px; top: 6px; padding: 1px 6px; border-radius: 4px; }
</style>
</head>
<body>
<main>
	<h1>QuartoBot</h1>
	<p class="tagline">Play Quarto against a perfect-play bot.</p>
	<p class="legend">Every move labelled with its outcome:<br>${chip("W3")} win in 3 &nbsp; ${chip("L4")} lose in 4 &nbsp; ${chip("=")} draw</p>
</main>
${boardMarkup}
</body>
</html>`;

const browser = await chromium.launch();
try
{
	const page = await browser.newPage(
		{
			viewport:
			{
				width: 1200,
				height: 630,
			},
			colorScheme: "light",
		},
	);
	await page.route(`${ORIGIN}/**`, async (route) =>
	{
		const path = new URL(route.request().url()).pathname;
		if (path === "/")
		{
			await route.fulfill(
				{
					contentType: "text/html",
					body: html,
				},
			);
			return;
		}
		// A bare @import "@fontsource/..." in index.css resolves next to it, under /src/styles/.
		const fontsource = path.indexOf("/@fontsource");
		const file =
			fontsource === -1 ? resolve(WEB, `.${path}`) : resolve(WEB, `node_modules${path.slice(fontsource)}`);
		await route.fulfill(
			{
				contentType: TYPES[extname(file)] ?? "application/octet-stream",
				body: await readFile(file),
			},
		);
	});
	await page.goto(
		`${ORIGIN}/`,
		{
			waitUntil: "networkidle",
		},
	);
	const loaded = await page.evaluate(async () =>
	{
		const faces = await Promise.all(
			[
				"700 40px 'Bricolage Grotesque Variable'",
				"600 40px 'Bricolage Grotesque Variable'",
				"400 40px 'IBM Plex Sans'",
				"500 40px 'IBM Plex Mono'",
			].map(async (font) => document.fonts.load(font, "QuartoBot W3")),
		);
		return faces.every((face) => face.length > 0);
	});
	if (!loaded)
	{
		throw new Error("A font did not load, so the card would show a fallback face");
	}
	await page.screenshot(
		{
			path: OUT,
			type: "jpeg",
			quality: QUALITY,
		},
	);
	console.log(`wrote ${OUT}`);
}
finally
{
	await browser.close();
}
