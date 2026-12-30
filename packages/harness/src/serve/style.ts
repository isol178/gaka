// How the pages of gaka serve and the public gallery look (docs/plans/web-ui-refresh.md, D6): the
// colors, distances and letters they share, and the rules of the pages of gaka serve.

/** The colors, by what they are for. The contrasts they keep are in test/look.test.ts. */
export const COLORS = {
  light: {
    paper: "#f6f4ef",
    /** What lies on the paper: a card, a field, a button. */
    surface: "#ffffff",
    ink: "#1f2a37",
    muted: "#5b6470",
    accent: "#8a4b14",
    danger: "#9b2c1c",
    /** Divides one part from the next; nothing depends on seeing it. */
    line: "#d9d4c7",
    /** The edge of what can be pressed or filled in. */
    edge: "#857f70",
    planner: "#3f6e8c",
    painter: "#8a4b14",
    critic: "#4d7a3a",
  },
  dark: {
    paper: "#191b1f",
    surface: "#24272d",
    ink: "#ece8df",
    muted: "#a5a9b0",
    accent: "#e0a36a",
    danger: "#f0907c",
    line: "#3a3e46",
    edge: "#8a8f98",
    planner: "#7fb2d1",
    painter: "#e0a36a",
    critic: "#93c47d",
  },
} as const;

const colors = (of: Record<string, string>) =>
  Object.entries(of)
    .map(([name, value]) => `--${name}: ${value};`)
    .join(" ");

/** Six distances, five sizes of letters, and the colors, light or dark as the computer is set. */
export const TOKENS = `
  :root { color-scheme: light dark; ${colors(COLORS.light)}
    --s1: .25rem; --s2: .5rem; --s3: .75rem; --s4: 1rem; --s5: 1.5rem; --s6: 2.5rem;
    --t1: .85rem; --t2: 1rem; --t3: 1.1rem; --t4: 1.4rem; --t5: 1.8rem;
    --radius: 6px; --shadow: 0 2px 12px rgb(0 0 0 / 20%); }
  @media (prefers-color-scheme: dark) { :root { ${colors(COLORS.dark)} } }
  body { font-family: system-ui, sans-serif; line-height: 1.6; background: var(--paper); color: var(--ink); }
  a { color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }`;

/** The pages of gaka serve. What a component in app/ui.tsx looks like comes first. */
export const APP_STYLE = `${TOKENS}
  body { margin: 0; }
  *, ::before, ::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  main { max-width: 1440px; margin: 0 auto; padding: var(--s4) clamp(var(--s4), 4vw, var(--s6)) var(--s6);
    overflow-wrap: anywhere; }
  h1, h2, h3 { line-height: 1.35; text-wrap: balance; }
  h1 { font-size: var(--t4); margin: 0 0 var(--s2); }
  h2 { font-size: var(--t3); margin: 0 0 var(--s2); }
  h3 { font-size: var(--t2); margin: 0 0 var(--s2); }
  p { margin: 0 0 var(--s2); }
  figure { margin: 0; }
  img { max-width: 100%; height: auto; }
  .meta, caption, figcaption { color: var(--muted); font-size: var(--t1); }
  .warn { color: var(--danger); }

  .button { display: inline-flex; align-items: center; justify-content: center; min-height: 2.5rem;
    padding: var(--s1) var(--s4); font: inherit; line-height: 1.35; text-align: center; text-decoration: none;
    color: var(--ink); background: var(--surface); border: 1px solid var(--edge);
    border-radius: var(--radius); cursor: pointer; }
  .button:hover { border-color: var(--ink); }
  .button.main { color: var(--paper); background: var(--ink); border-color: var(--ink); font-weight: 600; }
  .button.main:hover { background: color-mix(in srgb, var(--ink) 85%, var(--paper)); }
  .button.danger { color: var(--danger); border-color: var(--danger); }
  .button:disabled { opacity: .55; cursor: not-allowed; }
  .buttons { display: flex; flex-wrap: wrap; gap: var(--s2); align-items: center; }
  .field { display: grid; gap: var(--s1); }
  .field > span:first-child { font-size: var(--t1); font-weight: 600; }
  .check { display: flex; gap: var(--s2); align-items: baseline; width: fit-content; }
  input, select, textarea { font: inherit; color: inherit; }
  .field input, .field select, .field textarea, .ui-feedback textarea { width: 100%; min-height: 2.5rem;
    padding: var(--s1) var(--s2); background: var(--surface); border: 1px solid var(--edge);
    border-radius: var(--radius); }
  textarea { min-height: 5rem; resize: vertical; }
  input[type="checkbox"], input[type="radio"] { accent-color: var(--accent); }
  fieldset { min-width: 0; margin: 0; padding: var(--s2) var(--s4) var(--s4); border: 1px solid var(--line);
    border-radius: var(--radius); }
  legend { padding: 0 var(--s1); font-size: var(--t1); font-weight: 600; }
  summary { cursor: pointer; }
  /* Not a grid: what is in a details lies in a box of its own, which a gap does not reach. */
  details > * + * { margin-top: var(--s3); }
  .panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    padding: var(--s3) var(--s4); }
  .badge { display: inline-block; padding: 0 var(--s2); font-size: var(--t1); color: var(--muted);
    border: 1px solid var(--line); border-radius: 99px; background: var(--surface); }
  .badge.busy { color: var(--accent); border-color: var(--accent); font-weight: 600; }
  .badge.bad { color: var(--danger); border-color: var(--danger); }
  .notice { padding: var(--s6) 0; text-align: center; color: var(--muted); }
  .notice.bad { color: var(--danger); }
  .scroll { overflow-x: auto; }

  .top { display: flex; flex-wrap: wrap; gap: var(--s1) var(--s5); align-items: center;
    padding: var(--s2) clamp(var(--s4), 4vw, var(--s6)); border-bottom: 1px solid var(--line); }
  .home { font-weight: 700; font-size: var(--t3); text-decoration: none; color: var(--ink); }
  .top nav { display: flex; flex-wrap: wrap; gap: 0 var(--s4); }
  .top nav a { padding: var(--s2) 0; text-decoration: none; border-bottom: 3px solid transparent; }
  .top nav a:hover { border-bottom-color: var(--edge); }
  .top nav a[aria-current] { color: var(--ink); font-weight: 600; border-bottom-color: var(--accent); }
  .ui-feedback { margin-left: auto; font-size: var(--t1); }
  .ui-feedback summary { color: var(--accent); }
  .ui-feedback[open] { width: 18rem; max-width: 100%; }
  .lost { margin: 0; padding: var(--s2) clamp(var(--s4), 4vw, var(--s6)); background: var(--surface);
    border-bottom: 2px solid var(--danger); color: var(--danger); }
  h1:focus { outline-offset: var(--s1); }

  .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 18rem));
    gap: var(--s3) var(--s4); margin: var(--s3) 0; align-items: end; }
  .filters .button { justify-self: start; }
  /* Pictures first: widths follow the ratios, so those of a row are equally tall and none is cropped. */
  .wall { --row: 15rem; --most: 18rem; list-style: none; margin: var(--s4) 0 0; padding: 0; display: flex;
    flex-wrap: wrap; gap: var(--s5); }
  .wall > li { min-width: 0; flex: var(--ratio) 1 calc(var(--ratio) * var(--row));
    max-width: calc(var(--ratio) * var(--most)); }
  .wall.examples { --row: 19rem; --most: 26rem; }
  .wall img, .now img { display: block; width: 100%; height: auto; box-shadow: var(--shadow); }
  .wall li > a, .now li > a { display: block; color: var(--ink); text-decoration: none; }
  .wall li > a:hover h2, .now li > a:hover h2 { text-decoration: underline; }
  .wall h2 { font-size: var(--t2); margin: var(--s3) 0 var(--s1); }
  .wall p { margin: 0 0 var(--s1); }
  .brief { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .run .buttons { gap: var(--s1) var(--s4); font-size: var(--t1); }
  .run .check { padding: var(--s1) 0; }
  .no-image { display: grid; place-items: center; aspect-ratio: var(--ratio, 4 / 3); color: var(--muted);
    border: 1px solid var(--line); font-size: var(--t1); }
  /* What is being painted now, larger than the rest. */
  .now { list-style: none; margin: var(--s4) 0 var(--s5); padding: 0; display: grid; gap: var(--s5); }
  .now li { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s2); }
  .now img, .now .no-image { max-width: calc(var(--ratio) * 60vh); }
  .now h2 { font-size: var(--t4); margin: var(--s3) 0 0; }
  /* At the lower edge of the window, over the list. */
  .tray { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; gap: var(--s2) var(--s5);
    align-items: center; margin-top: var(--s5); padding: var(--s3) var(--s4); background: var(--surface);
    border: 1px solid var(--edge); border-bottom: 0; border-radius: var(--radius) var(--radius) 0 0;
    box-shadow: var(--shadow); }
  .tray ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; flex: 1 1 30rem;
    gap: var(--s2) var(--s5); }
  .tray li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--s3); align-items: center;
    flex: 1 1 14rem; }
  .tray img { height: 3.5rem; width: auto; max-width: 6rem; }
  .tray .brief { font-size: var(--t1); }
  .tray p { margin: 0; }
  .differences { border-collapse: collapse; margin-bottom: var(--s3); }
  .differences th, .differences td { padding: var(--s1) var(--s4) var(--s1) 0; text-align: left;
    vertical-align: top; border-bottom: 1px solid var(--line); }
  .differences thead th, .differences tbody th { color: var(--muted); font-size: var(--t1); }
  .compare .side-by-side { margin: var(--s3) 0 var(--s5); }
  .compare article h2 { margin-top: var(--s3); }
  .compare article h2 a { color: var(--ink); }
  .switch { display: none; }
  .switch .button[aria-pressed="true"] { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink);
    font-weight: 600; }
  .side-by-side { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s5); }
  .picture-box { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s3); justify-items: start; }
  .picture-box > canvas, .enlarge { box-shadow: var(--shadow); }
  .picture-box > canvas { display: block; max-width: 100%; height: auto; }
  .enlarge { display: block; padding: 0; border: 0; background: none; cursor: zoom-in; max-width: 100%; }
  .enlarge img { display: block; background-size: cover; }
  .picture-box > .no-image { width: 100%; max-width: 40rem; margin: 0; }
  .with-marks, .enlarge { position: relative; }
  .with-marks { max-width: 100%; }
  .with-marks canvas { display: block; max-width: 100%; height: auto; box-shadow: var(--shadow); }
  .marks span { position: absolute; transform: translate(-50%, -50%); width: 1.75rem; height: 1.75rem;
    border: 2px solid var(--paper); border-radius: 50%; background: var(--ink); color: var(--paper);
    font-size: var(--t1); font-weight: 600; line-height: calc(1.75rem - 4px); text-align: center; }
  .doing { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
  .doing .meta { font-weight: 400; }
  .stroke { margin: 0; min-height: 1.6em; font-variant-numeric: tabular-nums; }
  .gaze { display: grid; gap: var(--s1); margin-top: var(--s2); }
  .gaze ol, .gaze p { margin: 0; }
  .player { display: grid; grid-template-columns: auto auto minmax(6rem, 1fr) auto; width: 100%;
    gap: var(--s2) var(--s4); align-items: center; }
  .player .speed { display: flex; gap: var(--s2); align-items: center; font-size: var(--t1); }
  .player select { min-height: 2.5rem; padding: 0 var(--s2); background: var(--surface);
    border: 1px solid var(--edge); border-radius: var(--radius); }
  .player input { width: 100%; min-height: 2.5rem; accent-color: var(--accent); }
  .player .meta { font-variant-numeric: tabular-nums; }
  .enlarged { width: 100vw; height: 100vh; height: 100dvh; max-width: none; max-height: none; margin: 0;
    padding: 0; border: 0; color: var(--ink); background: var(--paper); }
  .enlarged[open] { display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .enlarged::backdrop { background: var(--paper); }
  .enlarged .buttons { padding: var(--s2) var(--s4); border-bottom: 1px solid var(--line); }
  .stage { display: grid; place-items: center; overflow: hidden; touch-action: none; cursor: grab;
    user-select: none; -webkit-user-select: none; }
  .stage:active { cursor: grabbing; }
  .enlarged .stage img { max-width: none; border: 0; }

  .title { margin-bottom: var(--s2); }
  .title h1 { margin: 0; }
  .title.folded h1 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .unfold { padding: var(--s1) 0; font: inherit; font-size: var(--t1); color: var(--accent); background: none;
    border: 0; text-decoration: underline; cursor: pointer; }
  /* Stays at the top of the window. What the keyboard or a link goes to stops below it. */
  html:has(.bar) { scroll-padding-top: 4.5rem; }
  .bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: var(--s2) var(--s3);
    align-items: center; margin-bottom: var(--s4); padding: var(--s2) 0; background: var(--paper);
    border-bottom: 1px solid var(--line); }
  .bar > p { flex: 1 1 0; min-width: 0; min-height: 2.5rem; margin: 0; display: flex; gap: var(--s3);
    align-items: center; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .bar .badge { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .stop-ways { flex-basis: 100%; }
  .atelier { display: grid; gap: var(--s5); align-items: start;
    grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr); }
  .atelier.blind-now { grid-template-columns: minmax(0, 1fr); }
  .side { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s4); min-width: 0; }
  /* As large as fits in the window with the line above and the buttons below it. */
  .atelier .enlarge, .atelier .with-marks, .atelier .picture-box > canvas {
    max-width: min(100%, calc(var(--ratio, 10) * max(16rem, 100dvh - 14rem))); }
  .roles { margin-top: var(--s5); display: grid; align-items: start; gap: var(--s4) var(--s5);
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); }
  .cycle { list-style: none; margin: 0 0 var(--s2); padding: 0; display: flex; flex-wrap: wrap;
    gap: var(--s2); align-items: center; }
  .cycle li { display: flex; align-items: center; gap: var(--s2); }
  .cycle li + li::before { content: "→"; color: var(--muted); }
  .role, .version { font: inherit; color: inherit; line-height: 1.35; text-align: left; cursor: pointer;
    background: var(--surface); border: 2px solid var(--edge); border-radius: var(--radius); }
  .role { display: grid; gap: var(--s1); padding: var(--s2) var(--s3); }
  .role[aria-pressed="true"], .version[aria-pressed="true"] { border-color: var(--ink);
    box-shadow: 0 0 0 1px var(--ink); }
  .role.working { border-color: var(--accent); animation: pulse 1.6s ease-in-out infinite; }
  .role .state { font-size: var(--t1); color: var(--muted); }
  .role.working .state { color: var(--accent); font-weight: 600; }
  @keyframes pulse { 50% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 25%, transparent); } }
  @media (prefers-reduced-motion: reduce) { .role.working { animation: none; } }
  .usage { border-collapse: collapse; width: 100%; font-size: var(--t1); overflow-wrap: normal; }
  .usage caption { text-align: left; padding-bottom: var(--s1); }
  .usage th, .usage td { border-bottom: 1px solid var(--line); padding: var(--s1) var(--s2); text-align: left; }
  .messages { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s2); max-height: 60vh;
    overflow: auto; }
  .message { background: var(--surface); border-left: 4px solid var(--line); padding: var(--s2) var(--s3); }
  .message.planner { border-left-color: var(--planner); }
  .message.painter { border-left-color: var(--painter); }
  .message.critic { border-left-color: var(--critic); }
  .message .who { font-weight: 600; margin: 0; }
  .message ul { margin: 0; padding-left: var(--s4); font-size: var(--t1); }
  .versions ol { list-style: none; margin: 0 0 var(--s2); padding: 0; display: flex; flex-wrap: wrap;
    gap: var(--s3); }
  .versions li { display: grid; gap: var(--s1); align-content: start; justify-items: start; }
  .version { display: grid; gap: var(--s1); padding: var(--s1); font-size: var(--t1); }
  .version img { width: 140px; }
  .note { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--s2); align-items: end; }
  .note .meta { grid-column: 1 / -1; margin: 0; }
  .paint-control { display: grid; gap: var(--s3); border: 2px solid var(--accent); }
  .paint-control p { margin: 0; }
  .paint-control code { background: var(--paper); padding: 0 var(--s1); }
  .question { display: grid; gap: var(--s2); }
  .question h2, .question ul, .question ol { margin: 0; }
  .question h2:focus { outline-offset: var(--s1); }
  .choices { list-style: none; padding: 0; display: grid; gap: var(--s3);
    grid-template-columns: repeat(auto-fill, minmax(min(9rem, 100%), 1fr)); }
  .choices li { display: grid; gap: var(--s2); align-content: end; }
  .choices img { display: block; width: 100%; box-shadow: var(--shadow); }
  .swatch { display: inline-block; padding: 0 var(--s2); margin-right: var(--s1); color: #fff;
    text-shadow: 0 0 2px #000; font-size: var(--t1); border: 1px solid var(--edge); }

  .export summary { font-weight: 600; }
  .export fieldset { display: flex; flex-wrap: wrap; gap: var(--s2) var(--s4); align-items: center; }
  .export fieldset .meta { flex-basis: 100%; margin: 0; }
  .export .field input { width: 8rem; }
  .making { display: grid; gap: var(--s2); margin-top: var(--s3); }
  .making p { margin: 0; }
  .making progress { width: min(480px, 100%); accent-color: var(--accent); }
  .preview img { max-width: min(480px, 100%); }
  .checker img { background: repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 16px 16px; }
  .feedback { display: grid; gap: var(--s3); }
  .feedback h2, .feedback p { margin: 0; }
  .blind { display: grid; gap: var(--s2); border-top: 1px solid var(--line); padding-top: var(--s3); }
  .blind h3 { margin: 0; }
  .blind img { width: 100%; border: 1px solid var(--line); }

  .examples .buttons { margin-top: var(--s2); }
  .example { display: grid; gap: var(--s5); align-items: start;
    grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr); }
  .example > div > .buttons { margin: var(--s4) 0; }
  .example-start { display: grid; gap: var(--s3); }
  .example-start pre { margin: 0; background: var(--surface); border: 1px solid var(--line);
    border-radius: var(--radius); padding: var(--s3); white-space: pre-wrap; word-break: break-all; }

  .start { max-width: 48rem; }
  .start form, .start fieldset { display: grid; grid-template-columns: minmax(0, 1fr);
    gap: var(--s4); }
  .start input[type="number"] { max-width: 12rem; }
  .start .source { display: grid; gap: var(--s3); }
  .start .source img { max-width: min(320px, 100%); }
  .start .field + .meta { min-height: 1.6em; margin: var(--s1) 0 0; }
  .start .cost p:last-child { margin: 0; }

  /* What is chosen beside it changes the picture, which therefore stays in view. */
  @media (min-width: 901px) { .atelier .picture { position: sticky; top: 4.5rem; } }
  @media (max-width: 900px) {
    .atelier, .roles { grid-template-columns: minmax(0, 1fr); }
    .bar .wide { display: none; }
    .side-by-side, .example { grid-template-columns: minmax(0, 1fr); }
    .player { grid-template-columns: auto minmax(0, 1fr); }
    .player input { grid-column: 1 / -1; }
    .blind .side-by-side { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s3); }
    .ui-feedback { margin-left: 0; }
    /* One at a time in the same place shows a difference that two small ones do not. */
    .switch { display: flex; }
    .compare .side-by-side[data-side="0"] > :nth-child(2),
    .compare .side-by-side[data-side="1"] > :nth-child(1) { display: none; }
  }
  @media (max-width: 40rem) {
    .wall, .wall.examples { --row: 10rem; }
    .wall > li { max-width: none; }
    .tray ul { flex-basis: 100%; gap: var(--s2); }
    .tray li { flex-basis: 100%; }
    .tray img { height: 2.5rem; }
    .tray .brief { -webkit-line-clamp: 1; }
  }`;
