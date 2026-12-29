// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { GateView, ScriptFinding } from "../../shared/types.js";
import { ConsoleContext, type ConsoleData } from "../../src/api.js";
import { Gate } from "../../src/pages/Gate.js";
import { NO_PRESETS_LINE } from "../../src/projections.js";

/** The Gate page's order, rendered (Ryan's ruling, 2026-10-15, at the s02e01 script gate).
 *
 *  **Why the whole page and not a component below it.** Every fact the ruling is about is a fact
 *  about document order — the artifact's text before the message's text, the answer between them,
 *  the message's expander closed — and there is no component that holds two of those at once. The
 *  helper underneath is asserted as a projection in `test/client/projections.test.ts`
 *  (`describe("gateSummaryLine")`); what is left for a DOM is whether the page puts the pieces in
 *  the ruled order and whether the `details` starts closed.
 *
 *  **The four stubs, and why each is needed.** This is the first test in the suite to mount a page
 *  rather than a component, so it is the first to pay for a page's surrounding dependencies:
 *
 *  - `fetch` is stubbed and keyed on the url, because the page reads two things over the network —
 *    the gate view as JSON and the artifact's text — through `getJson` and `getText` (`src/api.ts`),
 *    which are left entirely alone here. Each assertion therefore waits for the fetch it depends on.
 *  - `EventSource` is stubbed because jsdom implements none and `useSSE` opens the channel on mount
 *    (`src/api.ts`'s `connect`). Without it the first render throws a `ReferenceError`, and the
 *    channel is not what is being tested: an SSE notice on this page raises a banner and changes
 *    nothing else, by the page's own ruling about `expectedAttempt`.
 *  - `MemoryRouter` with a real route, because the page reads `:show`, `:id` and `:run` off
 *    `useParams` and builds every url it fetches from them.
 *  - `ConsoleContext.Provider`, because `canAct` is what decides whether Approve and Reject exist
 *    at all (ruling H-03), and the context's default is `canAct: false` — which is the read-only
 *    case, and would otherwise be the only case reachable.
 *
 *  The `// @vitest-environment jsdom` pragma on line 1 and the hand-registered `cleanup` are
 *  explained in `test/client/ProgressBar.test.tsx`'s header. Harbor Lights is the fixture show's
 *  world, as everywhere else in this suite. */
afterEach(cleanup);
// The edit-link test spies on `window.confirm`; vitest is not configured to restore mocks between
// tests, so a spy left standing would answer the next test's confirm as well.
afterEach(() => { vi.restoreAllMocks(); });

/** The run the fixture gate belongs to. One constant, because three things have to agree about
 *  it: the view's `runId`, the `:run` segment of the route the page is mounted at, and the `runId`
 *  on a `file` notice — the page drops a notice whose run is not the one it is drawing. */
const RUN_ID = "20261015-120000-abcd";

/** The gate's one artifact: a markdown script, served by the artifact route. */
const SCRIPT_URL = "/api/shows/harbor/episodes/s02e01/files/Episodes/s02e01/script.md";

/** The script's show-relative path: the editor's address is built from it, and a `file` notice
 *  names it. */
const SCRIPT_PATH = "Episodes/s02e01/script.md";

/** Where the pane's edit link goes — `api.ts`'s `editHref` for this run and this path, which is
 *  `App.tsx`'s `/shows/:show/episodes/:id/runs/:run/edit/*` route. */
const EDIT_HREF = `/shows/harbor/episodes/s02e01/runs/${RUN_ID}/edit/${SCRIPT_PATH}`;

/** A line of the script the gate is about — the text that must reach the screen *before* anything
 *  the message says. */
const SCRIPT_LINE = "INT. HARBOR OFFICE — DAWN";

/** The message as the script gate's own template renders it
 *  (`tools/templates/prompts/script-gate.gate.md`): three lines — the script's path, what the panel
 *  cost to turn green, and the approve/reject line. The fixture used to carry the pre-Plan-J
 *  message, which interpolated the seven verdicts as raw JSON and which this engine can no longer
 *  produce; the tests only need *a* message, so nothing failed, and the cost was a reader taking the
 *  fixture for the current shape (the whole-branch review of 2026-10-15). */
const MESSAGE = [
  "Script drafted: Episodes/s02e01/script.md",
  "The panel is green after 2 round(s) ($12.1320 of review and revision).",
  "Approve to commit. Reject with notes for a targeted revision.",
].join("\n");

/** The message's second line — the one inside the collapse, since the first is the summary. It is
 *  what the order assertions below measure the message's position by. */
const MESSAGE_BODY = "The panel is green after 2 round(s)";

/** The first line as the summary says it, which is `gateSummaryLine`'s answer for `MESSAGE`. */
const SUMMARY = "Script drafted: Episodes/s02e01/script.md";

/** The gate's standing purpose, which the page prints under "what the gate is about". This is
 *  `script-gate`'s own text from the engine's pipeline, verbatim (`engine/src/pipelines/episode.ts`,
 *  Ryan's ruling of 2026-11-06), since the server fills the field from the pipeline and every show
 *  gets the same wording. */
const PURPOSE = "The script is drafted and the review panel is green. Read it as the listener will hear it; edit it in place, or reject with notes. Approval sends it to casting and synthesis.";

function gateView(over: Partial<GateView> = {}): GateView {
  return {
    episodeId: "s02e01",
    runId: RUN_ID,
    stepId: "script-gate",
    attempt: 1,
    maxAttempts: 10,
    openedAt: "2026-10-15T14:05:00.000Z",
    purpose: PURPOSE,
    message: MESSAGE,
    artifacts: [{ kind: "markdown", label: "script.md", path: SCRIPT_PATH, url: SCRIPT_URL }],
    verdicts: {},
    rejections: [],
    warnings: [],
    returnable: [],
    handEdits: [],
    ...over,
  };
}

/** The gate as `casting-gate` arrives: the TTS manifest as its one artifact. Every voice is a
 *  hosted voice_id in `Canon/cast.json`, so the gate offers no take directory and no choice. */
const MANIFEST_PATH = "Production/s02e01/tts-script.json";
const MANIFEST_URL = `/api/shows/harbor/episodes/s02e01/files/${MANIFEST_PATH}`;
const MANIFEST_TEXT = '{"cast":{"Pim":{"voice_id":"v1","guest":true}}}';
function castingView(over: Partial<GateView> = {}): GateView {
  return gateView({
    stepId: "casting-gate",
    message: "Casting ready: Production/s02e01/tts-script.json",
    artifacts: [{ kind: "json", label: "tts-script.json", path: MANIFEST_PATH, url: MANIFEST_URL }],
    ...over,
  });
}

/** jsdom has no `EventSource`; the page opens the console's channel on mount. The instance is
 *  kept so a test can hand the page a notice, the way `test/client/edit-page.test.tsx` does. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeEventSource.last = this; }
  close(): void { /* nothing to close */ }
}

/** Delivers one line on the channel, as `api.ts`'s `connect` would receive it. */
function deliver(message: unknown): void {
  act(() => {
    FakeEventSource.last?.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  });
}

/** What the artifact route is serving at this moment, as a mutable object rather than a constant,
 *  so a test can change the bytes on "disk" between the pane's first read and its refetch — which
 *  is the whole of what "the pane follows the save" means. Reset to `SCRIPT_LINE` in `beforeEach`,
 *  so every other test reads the same script it always did. `test/client/edit-page.test.tsx` keeps
 *  its file the same way. */
const disk = { script: SCRIPT_LINE };

/** The network, answered from the view under test: the gate route, the artifact as `disk` holds it,
 *  the casting manifest, the answer's own POST, and 404 for anything this page
 *  should not be asking for.
 *
 *  **The mock is returned** so a test can read what the page posted. The answer is the one thing
 *  this page sends rather than reads, and the body it sends is the whole of what "Approve carries
 *  the picks" means; `mount` hands the same object back, because `mount` is what installs the stub
 *  and a second `stubFetch` call would replace the mock the page is actually calling.
 *
 *  The POST is matched on the method and not on a different url: the gate's answer route is the
 *  same address as the gate's view (`server/app.ts`), so the method is the only thing that tells
 *  the read from the write. It answers `{runId, pid}`, which is what the real route answers, and
 *  the page then navigates away from the gate. The go-back route answers `GO_BACK_PREVIEW` to its
 *  GET and the same `{runId, pid}` shape to its POST. */
/** The go-back preview the GET route answers for any target: what a return to `script-gate` from
 *  a later gate would redo on the real pipeline. */
const GO_BACK_PREVIEW = { ok: true, reset: ["publish-copy", "tts-script"], crossedGates: ["casting-gate"], agents: ["publish-copy", "tts-script"], sweeps: ["tts-generate", "audio-mix"] };

/** What the script-check route answers at this moment: mutable, like `disk`, so a test can clear
 *  the findings between the page's first read and its refetch. Reset in `beforeEach` rather than in
 *  `stubFetch`, because each test sets it before `mount` and `mount` is what calls `stubFetch`. */
let findings: ScriptFinding[] = [];
/** The check's `notices` at this moment, mutable and reset in `beforeEach` like `findings`. */
let notices: string[] = [];
const CHECK_SUFFIX = `/runs/${RUN_ID}/script-check`;

function stubFetch(view: GateView) {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(CHECK_SUFFIX)) return new Response(JSON.stringify({ findings, notices }), { status: 200 });
    if (url.endsWith("/cast-line") && init?.method === "POST") return new Response(JSON.stringify({ path: "Episodes/s02e01/outline.md", hash: "c".repeat(64), bytes: 1 }), { status: 200 });
    if (url.endsWith("/go-back") && init?.method === "POST") return new Response(JSON.stringify({ runId: RUN_ID, pid: 4242, reset: [], crossedGates: [], agents: [] }), { status: 200 });
    if (url.includes("/go-back?to=")) return new Response(JSON.stringify(GO_BACK_PREVIEW), { status: 200 });
    if (url.endsWith("/gate") && init?.method === "POST") return new Response(JSON.stringify({ runId: RUN_ID, pid: 4242 }), { status: 200 });
    if (url.endsWith("/gate")) return new Response(JSON.stringify(view), { status: 200 });
    if (url === SCRIPT_URL) return new Response(disk.script, { status: 200 });
    if (url === MANIFEST_URL) return new Response(MANIFEST_TEXT, { status: 200 });
    return new Response(JSON.stringify({ error: `no stub for ${url}` }), { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The body of the answer the page posted, or undefined while it has posted nothing. */
function postedBody(fetchMock: ReturnType<typeof stubFetch>): Record<string, unknown> | undefined {
  const init = fetchMock.mock.calls.find((call) => call[1]?.method === "POST")?.[1];
  return init === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
}

/** The page at its own route, with the show's writability as the layout would have resolved it. */
function mount(view: GateView, console_: Partial<ConsoleData> = {}) {
  const fetchMock = stubFetch(view);
  const value: ConsoleData = {
    show: null, showError: null, canAct: true, readOnly: false,
    rows: null, rowsError: null, rowsLoading: false, refetchRows: () => {},
    ...console_,
  };
  return {
    ...render(
      <ConsoleContext.Provider value={value}>
        <MemoryRouter initialEntries={[`/shows/harbor/episodes/s02e01/runs/${RUN_ID}/gate`]}>
          <Routes>
            <Route path="/shows/:show/episodes/:id/runs/:run/gate" element={<Gate />} />
          </Routes>
        </MemoryRouter>
      </ConsoleContext.Provider>,
    ),
    fetchMock,
  };
}

/** Where a string sits in the rendered page, so two of them can be put in order. A closed
 *  `details` still has its children in the DOM under jsdom, which is what makes this measurement of
 *  *order* independent of the measurement of *collapse* below. */
function positionOf(container: HTMLElement, text: string): number {
  const index = (container.textContent ?? "").indexOf(text);
  expect(index, `"${text}" is not on the page`).toBeGreaterThan(-1);
  return index;
}

beforeEach(() => {
  disk.script = SCRIPT_LINE;
  findings = [];
  notices = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("the verdict board at the gate", () => {
  /** A craft reviewer's verdict in the shape Plan J's six schemas now require: object issues with
   *  stable ids, the non-failing `notes`, and the by-id `prior` accounting. */
  const verdict = (over: Record<string, unknown> = {}) => ({
    pass: true,
    verdict: "DRAFT PASSED",
    issues: [] as unknown[],
    notes: [] as unknown[],
    prior: { resolved: [] as string[], unresolved: [] as string[] },
    ...over,
  });

  it("says what a reviewer noted and what it closed, so a green by declaration is visible", async () => {
    // The case the whole-branch review of 2026-10-15 named (I-4, I-5): the reviewers' close rule is
    // unconditional, so a writer that lists every finding under its round report's deliberate
    // exceptions turns the panel green in one round with nothing fixed in the text. The ids go to
    // `prior.resolved` and out of `issues`, the advisory findings go to `notes`, and the gate's
    // message no longer prints the verdicts — so before this the page showed `pass` and a cost, and
    // the one way a green can be false was invisible at the gate it opens.
    const { container } = mount(gateView({
      verdicts: {
        "tone-check": verdict({
          notes: [
            "Scene Nine reads a shade warmer than the register asks.",
            "The narrator's second paragraph could lose a clause.",
            "Two adjacent lines open on the same preposition.",
          ],
          prior: { resolved: ["tone-1", "tone-2", "tone-3"], unresolved: [] },
        }),
      },
    }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    // The chip: the issue count prints at zero, because `pass · 0 issues · 3 notes` is a reviewer
    // that found three things and blocked on none, which is not the same fact as finding nothing.
    const chip = container.querySelector(".verdict-chip");
    expect(chip?.textContent).toContain("pass");
    expect(container.querySelector(".verdict-count")?.textContent).toBe("0 issues · 3 notes");

    // And the detail, which is where the three notes and the three closed ids are readable.
    chip?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => { expect(container.querySelector(".verdict-detail")).not.toBeNull(); });
    const detail = container.querySelector(".verdict-detail");
    expect(detail?.textContent).toContain("3 notes, which fail nothing");
    expect(detail?.textContent).toContain("Scene Nine reads a shade warmer");
    expect(detail?.textContent).toContain("Two adjacent lines open on the same preposition");
    expect(detail?.textContent).toContain("closed this round: tone-1, tone-2, tone-3");
  });

  it("a verdict with neither notes nor a prior reads as nothing raised, and draws neither block", async () => {
    const { container } = mount(gateView({ verdicts: { "flow-check": verdict() } }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    expect(container.querySelector(".verdict-count")?.textContent).toBe("0 issues");
    container.querySelector(".verdict-chip")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => { expect(container.querySelector(".verdict-detail")).not.toBeNull(); });
    expect(container.querySelector(".verdict-notes")).toBeNull();
    expect(container.querySelector(".verdict-closed")).toBeNull();
    expect(container.querySelector(".verdict-detail")?.textContent).toContain("this reviewer listed no issues");
  });

  it("counts an issue and a note in the singular, and keeps the issues quotable", async () => {
    const { container } = mount(gateView({
      verdicts: {
        "tone-check": verdict({
          pass: false,
          verdict: "DRAFT FAILED",
          issues: [{ id: "tone-1", law: "Canon/style-guide.md:## Cadence", line: "Scene Four — line 212", text: "The sentence runs past the cap that section sets." }],
          notes: ["One note, which fails nothing."],
          prior: { resolved: ["tone-2"], unresolved: ["tone-1"] },
        }),
      },
    }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    expect(container.querySelector(".verdict-count")?.textContent).toBe("1 issue · 1 note");
    container.querySelector(".verdict-chip")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => { expect(container.querySelector(".verdict-detail")).not.toBeNull(); });
    // The issue reads as the board's one-line form, and the quote button is still on it alone: a
    // note fails nothing, and quoting one into a rejection would read as though it had.
    expect(container.querySelector(".verdict-issues")?.textContent).toContain("Scene Four — line 212: The sentence runs past the cap");
    expect(container.querySelectorAll(".verdict-issues .btn-quote")).toHaveLength(1);
    expect(container.querySelectorAll(".verdict-notes .btn-quote")).toHaveLength(0);
    expect(container.querySelector(".verdict-closed")?.textContent).toContain("closed this round: tone-2");
  });
});

describe("the Gate page's order", () => {
  it("draws the artifact before the message, and the answer between them", async () => {
    const { container } = mount(gateView());

    // Two fetches, so both are waited for: the view, which carries the message, and the artifact's
    // own text, which arrives on a second request made by the pane.
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    // The answer section is anchored on its own heading and not on the textarea's placeholder,
    // which is an attribute and not text in the document.
    const script = positionOf(container, SCRIPT_LINE);
    const answer = positionOf(container, "your answer");
    const message = positionOf(container, MESSAGE_BODY);
    expect(script).toBeLessThan(answer);
    expect(answer).toBeLessThan(message);
  });

  it("starts with the message collapsed, its first line as the summary", async () => {
    const { container } = mount(gateView());
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);

    // The label and the message's first sentence, so the collapsed state still says what the gate
    // is about. One element, read as one string, because that is how it is read on the screen.
    const summary = container.querySelector("details > summary");
    expect(summary?.textContent).toBe(`the gate's message — ${SUMMARY}`);
  });

  it("opens the message for a gate that names no artifact, which has nothing else to show", async () => {
    const { container } = mount(gateView({ artifacts: [] }));
    await waitFor(() => { expect(screen.getByText(/this gate names no artifacts/)).toBeInTheDocument(); });

    expect(container.querySelector("details")?.open).toBe(true);
  });

  it("prints the gate's standing purpose under the heading, above the artifact", async () => {
    // Ryan's ruling of 2026-11-06, made at s02e01's canon gate: the heading "what the gate is
    // about" introduced only the artifacts, so the page read as blank. The purpose is the
    // heading's own answer and sits between the two.
    const { container } = mount(gateView());
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    const purpose = container.querySelector("p.gate-purpose");
    expect(purpose?.textContent).toBe(PURPOSE);
    expect(positionOf(container, "what the gate is about")).toBeLessThan(positionOf(container, PURPOSE));
    expect(positionOf(container, PURPOSE)).toBeLessThan(positionOf(container, SCRIPT_LINE));
  });

  it("opens the message at canon-gate and keeps it collapsed at image-gate", async () => {
    // At `canon-gate` the message is the content — the librarian's account of the canon edits it
    // proposes — and the patch is the support, so the message opens. At `image-gate` the artifact
    // is something to look at, so the message stays one click away. Both fixtures carry the same
    // one markdown artifact, because the rule turns on the step id alone.
    const canon = mount(gateView({ stepId: "canon-gate" }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });
    expect(canon.container.querySelector<HTMLDetailsElement>("details.gate-message")?.open).toBe(true);
    cleanup();

    const image = mount(gateView({ stepId: "image-gate" }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });
    expect(image.container.querySelector<HTMLDetailsElement>("details.gate-message")?.open).toBe(false);
  });

  it("puts the casting gate's message on the page, inside what the gate is about, with no bottom expander", async () => {
    // The 2026-10-15 ruling put the message last because at a script gate the message is log-like
    // and the artifact is the thing to read. At the casting gate the relationship inverts: the
    // manifest JSON is reference and opens collapsed, and the message — the production editor's
    // casting report — is the review material (Ryan, 2026-12-18, at the s02e04 casting gate: "I
    // see nothing to review"). So there the message joins the artifacts section in full, above
    // the manifest's pane, and the bottom expander would be a second copy of what is already on
    // the page.
    const { container } = mount(castingView({
      message: "Casting ready: Production/s02e01/tts-script.json\n\nEvery speaker has the voice you filed.",
    }));
    const body = await screen.findByText("Every speaker has the voice you filed.");
    expect(body.closest(".gate-artifacts")).not.toBeNull();
    expect(body.closest("details")).toBeNull();
    expect(screen.queryByText(/the gate's message/)).toBeNull();
    expect(positionOf(container, "Every speaker has the voice you filed.")).toBeLessThan(positionOf(container, "lines, collapsed"));
  });

  it("lists what the manifest check flagged, between the artifacts and the reviewers", async () => {
    const { container } = mount(castingView({
      warnings: ["seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range"],
    }));
    await screen.findByRole("heading", { name: "what the manifest check flagged" });
    expect(screen.getByText("seg 18: authored pause 0.05s is outside the show's 0.2-3.5s range")).toBeInTheDocument();
    expect(positionOf(container, "what the gate is about")).toBeLessThan(positionOf(container, "what the manifest check flagged"));
    expect(positionOf(container, "what the manifest check flagged")).toBeLessThan(positionOf(container, "what the reviewers found"));
  });

  it("renders no flagged section when the manifest check flagged nothing", async () => {
    mount(castingView());
    await screen.findByText(/tts-script\.json — \d+ lines, collapsed/);
    expect(screen.queryByRole("heading", { name: "what the manifest check flagged" })).toBeNull();
  });

  it("keeps the order on a read-only show and offers no answer", async () => {
    const { container } = mount(gateView(), { canAct: false, readOnly: true });
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    // The same page, read rather than answered (ruling H-03): the artifact still comes first and
    // the message is still last, and neither button exists to be pressed.
    expect(positionOf(container, SCRIPT_LINE)).toBeLessThan(positionOf(container, MESSAGE_BODY));
    expect(screen.getByText(/answered where the show is writable/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve attempt/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /reject attempt/ })).toBeNull();
    // Nor the edit link: the file route refuses a write to a read-only show the same way the gate
    // refuses an answer (ruling H-03), and `canAct` is the only thing the link's existence hangs
    // on, so this is the assertion that exercises that guard.
    expect(screen.queryByRole("link", { name: /^edit$/i })).toBeNull();
  });

  it("prints the round the panel took and its cost beside the attempt, and nothing when no panel ran", async () => {
    // Plan J: `script-gate` opens only on a green panel, so the approver's first question beside
    // "which attempt is this" is "how many rounds did it take and what did it cost". Both live in
    // the head, which is the one part of the page the ruling of 2026-10-15 keeps above the fold.
    // Four decimals, the format `src/pages/WhatHappened.tsx` already prints a money figure in.
    const { container } = mount(gateView({ round: { n: 3, costUsd: 19.4812 } }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    const head = container.querySelector(".gate-meta");
    expect(head?.textContent).toContain("attempt 1 of 10 · round 3 · $19.4812 · opened");

    cleanup();

    // A gate no panel precedes — every gate but `script-gate`, and a `script-gate` whose panel went
    // green on its first round — reads exactly as it did before Plan J.
    const plain = mount(gateView());
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });
    const plainHead = plain.container.querySelector(".gate-meta");
    expect(plainHead?.textContent).toContain("attempt 1 of 10 · opened");
    expect(plainHead?.textContent).not.toContain("round");
  });

  it("puts the notes of previous rejections above the answer and outside the collapse", async () => {
    const { container } = mount(gateView({ rejections: ["scene 4 reads as two scenes — split it"] }));
    await waitFor(() => { expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument(); });

    const rejection = positionOf(container, "scene 4 reads as two scenes");
    expect(positionOf(container, SCRIPT_LINE)).toBeLessThan(rejection);
    expect(rejection).toBeLessThan(positionOf(container, "your answer"));
    // The operator's own words are not behind the expander: they are short, and they are the half
    // of the page that says what was already asked for.
    const details = container.querySelector("details");
    expect(details?.textContent).not.toContain("scene 4 reads as two scenes");
  });

  it("offers an edit link on the script's pane, to the editor's address", async () => {
    // Ryan's ruling of 2026-10-27: a markdown artifact is editable from the gate's own pane, so the
    // operator who finds a typo at the gate does not go to a terminal and lose the open gate.
    mount(gateView());
    await screen.findByText(SCRIPT_LINE);

    expect(screen.getByRole("link", { name: /^edit$/i })).toHaveAttribute("href", EDIT_HREF);
  });

  it("refetches the script's pane when a file message names it", async () => {
    // One file, one version (Ryan, 2026-10-27): the editor saved, the server published a `file`
    // notice naming this pane's path, and the pane shows the saved text without a reload. The
    // notice carries a hash and no text, so what the pane does with it is refetch.
    mount(gateView());
    await screen.findByText(SCRIPT_LINE);

    disk.script = "INT. HARBOR OFFICE — DUSK";
    deliver({ type: "file", show: "harbor", episodeId: "s02e01", runId: RUN_ID, path: SCRIPT_PATH, hash: "c".repeat(64) });

    await waitFor(() => { expect(screen.getByText("INT. HARBOR OFFICE — DUSK")).toBeInTheDocument(); });
  });

  it("asks before the edit link throws away typed rejection notes", async () => {
    // Opening the editor unmounts this page, and the notes box is the one place a rejection's
    // words exist — nothing has posted them yet. So the link asks, and a no leaves the page and
    // the words exactly where they were.
    mount(gateView());
    await screen.findByText(SCRIPT_LINE);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    fireEvent.change(screen.getByLabelText("notes"), { target: { value: "scene 4 reads as two scenes — split it" } });
    fireEvent.click(screen.getByRole("link", { name: /^edit$/i }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("notes")).toHaveValue("scene 4 reads as two scenes — split it");
    expect(screen.getByText(SCRIPT_LINE)).toBeInTheDocument();
  });
});

describe("going back from the gate", () => {
  it("posts the return with the open gate, the target, revise off and the attempt the page was drawn at", async () => {
    // The view is opened at attempt 3, so an expectedAttempt of 3 in the body can only have come
    // from the view and not from a default.
    const { fetchMock } = mount(gateView({
      stepId: "audio-gate",
      attempt: 3,
      returnable: [{ stepId: "script-gate", purpose: "Read the script as the listener will hear it." }],
    }));
    await screen.findByText(SCRIPT_LINE);
    fireEvent.change(screen.getByLabelText("to"), { target: { value: "script-gate" } });
    await screen.findByText(/these run again: publish-copy, tts-script/);
    expect(screen.getByText(/agent steps are never served from cache: publish-copy, tts-script/)).toBeInTheDocument();
    expect(screen.getByText(/a re-asked casting gate simply re-confirms the TTS manifest/)).toBeInTheDocument();
    expect(screen.getByText(/the generated files of tts-generate, audio-mix are deleted and remade — for the audio stage that is every TTS segment and the mix/)).toBeInTheDocument();
    expect(screen.getByText(/asked again on the way forward, each with your earlier answer shown: casting-gate/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("notes"), { target: { value: "Maeve's line in scene two reads wrong aloud" } });
    fireEvent.click(screen.getByRole("button", { name: "go back to script-gate" }));
    await waitFor(() => { expect(postedBody(fetchMock)).not.toBeUndefined(); });
    expect(postedBody(fetchMock)).toEqual({
      from: "audio-gate",
      to: "script-gate",
      notes: "Maeve's line in scene two reads wrong aloud",
      revise: false,
      expectedAttempt: 3,
    });
  });

  it("says beside an artifact edited after its step wrote it that the review panel did not see this version", async () => {
    mount(gateView({ handEdits: [{ path: SCRIPT_PATH, recordedBy: "draft" }] }));
    await screen.findByText(SCRIPT_LINE);
    expect(screen.getByText("edited after draft wrote it — the review panel did not see this version")).toBeInTheDocument();
  });
});

/** The casting gate is a pre-render manifest checkpoint: it shows the TTS manifest and nothing to
 *  choose. Approve answers the gate with no casting payload, and no radio is ever drawn. */
describe("the casting gate", () => {
  it("shows the manifest, draws no take choice, and approves with no picks", async () => {
    const { fetchMock, container } = mount(castingView());
    expect(await screen.findByText(/"voice_id"/)).toBeInTheDocument();
    expect(container.querySelector(".error-line")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.queryByText(/Approve casts/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /approve/i }));
    await waitFor(() => { expect(postedBody(fetchMock)).not.toBeUndefined(); });
    const body = postedBody(fetchMock)!;
    expect(body["approved"]).toBe(true);
    expect(body["expectedAttempt"]).toBe(1);
    expect("picks" in body).toBe(false);
  });
});

describe("the script gate's runtime estimate", () => {
  /** The words-and-runtime line (spec of 2026-12-16): at `script-gate` only, the script pane is
   *  headed by its whole-file word count and a rough audio runtime at the calibrated
   *  0.36 s/word — the ratio s02e01–03's mixed WAVs measured against `wc -w script.md`. */

  it("heads the script with its word count and a rough runtime", async () => {
    // 1,200 words at 0.36 s/word is 432 s, which rounds to 7 min. Four digits, so the
    // thousands separator is pinned too.
    disk.script = Array.from({ length: 1200 }, (_, i) => `w${i}`).join(" ");
    mount(gateView());
    expect(await screen.findByText("1,200 words · ≈7 min of audio")).toBeInTheDocument();
  });

  it("offers no estimate at a gate that is not the script gate", async () => {
    // The same markdown artifact, a different step: the line turns on the step id alone.
    mount(gateView({ stepId: "canon-gate" }));
    await screen.findByText(SCRIPT_LINE);
    expect(screen.queryByText(/min of audio/)).toBeNull();
    expect(screen.queryByText(/\bwords\b/)).toBeNull();
  });

  it("reads 0 words and no estimate on an empty script", async () => {
    // A made-up minimum on an empty script would be a lie, so the clause is dropped.
    disk.script = "  \n  ";
    mount(gateView());
    expect(await screen.findByText("0 words")).toBeInTheDocument();
    expect(screen.queryByText(/min of audio/)).toBeNull();
  });
});

describe("the script-gate check", () => {
  /** Every POST the page sent to a url ending in `suffix`, as parsed bodies. */
  const postsTo = (fetchMock: ReturnType<typeof stubFetch>, suffix: string) =>
    fetchMock.mock.calls
      .filter((call) => String(call[0]).endsWith(suffix) && call[1]?.method === "POST")
      .map((call) => JSON.parse(String(call[1]?.body)) as Record<string, unknown>);
  /** A `file` notice for this run's script, as the store publishes one after an editor save. */
  const fileNotice = (hash: string) => ({ type: "file", show: "harbor", episodeId: "s02e01", runId: RUN_ID, path: SCRIPT_PATH, hash });

  it("asks about an unknown speaker at the script gate, and 'Add' posts the name then refetches the check", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    const { fetchMock } = mount(gateView());
    expect(await screen.findByText(/The script names \[JOHNNY\], who is not in the cast/)).toBeInTheDocument();
    findings = [];
    fireEvent.click(screen.getByRole("button", { name: "Add Johnny to this episode's cast" }));
    await waitFor(() => expect(postsTo(fetchMock, "/cast-line")).toEqual([{ name: "Johnny" }]));
    await waitFor(() => expect(screen.queryByText(/who is not in the cast/)).toBeNull());
  });
  it("asks about a cast entry with no LOCKED voice in its own words, and 'Add … as a speaker' posts the entry's name", async () => {
    findings = [{ kind: "speaker", why: "no-voice", tag: "WARDEN", name: "The Warden", line: 4 }];
    const { fetchMock } = mount(gateView());
    expect(await screen.findByText(/The script names \[WARDEN\], who is in the cast but has no LOCKED voice\./)).toBeInTheDocument();
    expect(screen.getByText("The casting stop will ask for the voice.")).toBeInTheDocument();
    findings = [];
    fireEvent.click(screen.getByRole("button", { name: "Add The Warden as a speaker in this episode's cast" }));
    await waitFor(() => expect(postsTo(fetchMock, "/cast-line")).toEqual([{ name: "The Warden" }]));
    await waitFor(() => expect(screen.queryByText(/has no LOCKED voice/)).toBeNull());
  });
  it("names the presets for an unknown preset and offers only the editor", async () => {
    findings = [{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 3, presets: ["COMMS", "HALL"] }];
    mount(gateView());
    expect(await screen.findByText(/The script names preset BOMMS, which is not in audio\.fxPresets/)).toBeInTheDocument();
    expect(screen.getByText("Presets: COMMS, HALL")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.getByRole("link", { name: "It's a typo — open the editor" })).toHaveAttribute("href", EDIT_HREF);
  });
  it("names no preset for an over mark that names none, followed by the table", async () => {
    findings = [{ kind: "preset", preset: "", tag: "VALE", line: 3, presets: ["COMMS", "HALL"] }];
    mount(gateView());
    expect(await screen.findByText("The script's over mark on [VALE] names no preset.")).toBeInTheDocument();
    expect(screen.getByText("Presets: COMMS, HALL")).toBeInTheDocument();
  });
  it("says the table is empty, in the legend's own words, when the show defines no presets", async () => {
    findings = [{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 3, presets: [] }];
    mount(gateView());
    await screen.findByText(/The script names preset BOMMS/);
    expect(screen.getByText(`Presets: ${NO_PRESETS_LINE}`)).toBeInTheDocument();
  });
  it("refetches the check when the outline is saved, as an Add from another tab does", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    mount(gateView());
    await screen.findByText(/\[JOHNNY\]/);
    findings = [];
    deliver({ type: "file", show: "harbor", episodeId: "s02e01", runId: RUN_ID, path: "Episodes/s02e01/outline.md", hash: "e".repeat(64) });
    await waitFor(() => expect(screen.queryByText(/\[JOHNNY\]/)).toBeNull());
  });
  it("does not ask from stale findings once a reload has moved the page off the script gate", async () => {
    // The check's last answer survives a path that turns null, so the confirm must count findings
    // only while the gate on the page is the script gate.
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = gateView();
    const { fetchMock } = mount(view);
    await screen.findByText(/\[JOHNNY\]/);
    deliver({ type: "run", show: "harbor", episodeId: "s02e01", runId: RUN_ID, offset: 1 });
    view.stepId = "outline-gate";   // what the /gate stub answers from here on
    fireEvent.click(await screen.findByRole("button", { name: "reload the gate" }));
    await waitFor(() => expect(screen.queryByText(/\[JOHNNY\]/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    await waitFor(() => expect(postsTo(fetchMock, "/gate")).toHaveLength(1));
    expect(postsTo(fetchMock, "/gate")[0]).toMatchObject({ stepId: "outline-gate", approved: true });
    expect(confirm).not.toHaveBeenCalled();
  });
  it("refetches the check when the script is saved", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    mount(gateView());
    await screen.findByText(/\[JOHNNY\]/);
    findings = [];
    deliver(fileNotice("d".repeat(64)));
    await waitFor(() => expect(screen.queryByText(/\[JOHNNY\]/)).toBeNull());
  });
  it("shows one row per name with the paragraph count, and the confirm counts names", async () => {
    findings = [1, 3, 5].map((line) => ({ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line }));
    const { fetchMock } = mount(gateView());
    expect(await screen.findByText("The script names [JOHNNY] in 3 paragraphs, and [JOHNNY] is not in the cast.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add Johnny to this episode's cast" })).toHaveLength(1);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    expect(confirm).toHaveBeenCalledWith("The script still names 1 speaker or preset that is not ready. Approve anyway?");
    expect(postsTo(fetchMock, "/gate")).toEqual([]);
  });
  it("names the entry a tag is part of, and offers no Add", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "PIM", name: "Pim", line: 12, suggest: "Dock Hand Pim" }];
    const { fetchMock } = mount(gateView());
    expect(await screen.findByText(/The script names \[PIM\], who is not in the cast/)).toBeInTheDocument();
    expect(screen.getByText("The cast index has Dock Hand Pim: tag the full name, [DOCK HAND PIM].")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.getByRole("link", { name: /open the editor/ })).toBeInTheDocument();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    expect(confirm).toHaveBeenCalledWith("The script still names 1 speaker or preset that is not ready. Approve anyway?");
    expect(postsTo(fetchMock, "/gate")).toEqual([]);
  });
  it("counts two paragraphs of one preset as one row, in the preset sentence", async () => {
    findings = [{ kind: "preset", preset: "BOMMS", tag: "VALE", line: 2, presets: ["COMMS"] }, { kind: "preset", preset: "bomms", tag: "PIM", line: 9, presets: ["COMMS"] }];
    mount(gateView());
    expect(await screen.findByText("The script names preset BOMMS in 2 paragraphs, and BOMMS is not in audio.fxPresets.")).toBeInTheDocument();
  });
  it("asks once before approving with findings standing, and does not post when the answer is no", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { fetchMock } = mount(gateView());
    await screen.findByText(/\[JOHNNY\]/);
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledWith("The script still names 1 speaker or preset that is not ready. Approve anyway?");
    expect(postsTo(fetchMock, "/gate")).toEqual([]);
  });
  it("counts in the plural when more than one finding stands", async () => {
    findings = [
      { kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 },
      { kind: "preset", preset: "BOMMS", tag: "JOHNNY", line: 12, presets: ["COMMS", "HALL"] },
    ];
    vi.spyOn(window, "confirm").mockReturnValue(false);
    mount(gateView());
    await screen.findByText(/\[JOHNNY\]/);
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    expect(window.confirm).toHaveBeenCalledWith("The script still names 2 speakers or presets that are not ready. Approve anyway?");
  });
  it("shows a config notice above the findings, with findings or without", async () => {
    const notice = "showrunner.json did not load, so this is the table from startup: showrunner.json at /tmp/x/showrunner.json is not valid JSON: Unexpected token";
    findings = [];
    notices = [notice];
    const without = mount(gateView());
    expect(await screen.findByText(notice)).toHaveClass("quiet");
    expect(screen.getByRole("button", { name: "approve attempt 1" })).toBeEnabled();
    without.unmount();
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    const { container } = mount(gateView());
    await screen.findByText(/The script names \[JOHNNY\]/);
    expect(positionOf(container, notice)).toBeLessThan(positionOf(container, "The script names [JOHNNY]"));
  });
  it("asks nothing at a gate that is not the script gate", async () => {
    findings = [{ kind: "speaker", why: "no-entry", tag: "JOHNNY", name: "Johnny", line: 12 }];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { fetchMock } = mount(gateView({ stepId: "outline-gate", artifacts: [{ kind: "markdown", label: "script.md", path: SCRIPT_PATH, url: SCRIPT_URL }] }));
    await screen.findByText(SCRIPT_LINE);
    fireEvent.click(screen.getByRole("button", { name: "approve attempt 1" }));
    await waitFor(() => expect(postsTo(fetchMock, "/gate")).toHaveLength(1));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByText(/\[JOHNNY\]/)).toBeNull();
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith(CHECK_SUFFIX))).toBe(false);
  });
});
