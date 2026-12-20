// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { EpisodeRow, SlateRow } from "../../shared/types.js";
import { ConsoleContext, type ConsoleData } from "../../src/api.js";
import { Board } from "../../src/pages/Board.js";

/** The Board's rows, rendered — and specifically which rows carry a situation line.
 *
 *  **Why this file exists.** The rule it asserts is a judgment the Board makes and the projection
 *  does not: `runSituation` answers "Not started." for an episode that has never run, correctly and
 *  by the brief's vocabulary table, and the *Board* declines to draw it because the row's own chip
 *  already reads "no runs" and the brief gives that row no sentence (the review of `b912b3b`,
 *  finding 1). A projection test cannot see that decision — it lives in the page's markup — and a
 *  fresh show is ten rows of it.
 *
 *  **The Board needs no network.** Its rows arrive on `ConsoleContext`, which the layout fetched
 *  (`src/api.ts`'s `ConsoleData`), and the page itself opens no SSE channel and makes no request
 *  until a button is pressed. So this test is the context, a router for the `:show` segment, and
 *  nothing else — unlike `test/client/gate-page.test.tsx`, which mounts a page that fetches.
 *
 *  The `// @vitest-environment jsdom` pragma on line 1 and the hand-registered `cleanup` are
 *  explained in `test/client/ProgressBar.test.tsx`'s header. Harbor Lights is the fixture show's
 *  world, as everywhere else in this suite. */
afterEach(cleanup);

function row(over: Partial<EpisodeRow> = {}): EpisodeRow {
  return {
    id: "s02e01", title: "A Week on the Water", stage: "IDEA", status: "none",
    needs: { ideaMissing: false, refsMissing: [], imagesMissing: [] },
    ...over,
  };
}

/** The Board with the rows the layout would have handed it. `canAct` is true, which is the state a
 *  writable show's Board is in — the one that draws a launch button beside a fresh row. */
function mount(rows: EpisodeRow[]) {
  const value: ConsoleData = {
    show: null, showError: null, canAct: true, readOnly: false,
    rows, rowsError: null, rowsLoading: false, refetchRows: () => {},
  };
  return render(
    <ConsoleContext.Provider value={value}>
      <MemoryRouter initialEntries={["/shows/harbor"]}>
        <Routes>
          <Route path="/shows/:show" element={<Board />} />
        </Routes>
      </MemoryRouter>
    </ConsoleContext.Provider>,
  );
}

describe("the Board's situation line", () => {
  it("draws no line for an episode that has never run — the chip already says so", () => {
    const { container } = mount([row({ status: "none", stage: "IDEA" })]);

    // The chip is the whole of what a fresh row has to say.
    expect(screen.getByText("no runs")).toBeInTheDocument();
    expect(container.querySelector("p.situation")).toBeNull();
    // And the subject the projection would have supplied is nowhere on the page, which is the
    // duplication this guard removes (ten rows of it on a fresh show).
    expect(screen.queryByText("Not started.")).toBeNull();
  });

  it("draws the line for a row whose run is doing something", () => {
    const working = row({
      status: "running",
      stage: "DRAFT_SCRIPT",
      position: { stepId: "draft", startedAt: new Date(Date.now() - 125_000).toISOString() },
      lastEventAt: new Date().toISOString(),
    });
    const { container } = mount([working]);

    expect(screen.getByText("A worker is on it.")).toBeInTheDocument();
    expect(screen.getByText(/^draft for 2m/)).toBeInTheDocument();
    // Blue, as the run's status chip is: the line carries the colour the Run view's stage box lost.
    expect(container.querySelector("p.situation")).toHaveClass("situation-working");
  });

  it("draws an archived row's marker line in the done colour, and no second copy in the chip", () => {
    const { container } = mount([row({
      status: "archived", stage: "APPROVED_FINAL", archiveNote: "final on the NAS, made by console v1",
    })]);

    expect(screen.getByText("Done.")).toBeInTheDocument();
    expect(screen.getByText("final on the NAS, made by console v1")).toBeInTheDocument();
    // The chip is the bare word now; the marker's line is the situation sentence.
    expect(screen.getByText("archived")).toBeInTheDocument();
    expect(container.querySelector("p.situation")).toHaveClass("situation-done");
  });
});

/** The references line on a NEEDS_REFS row: it links to Casting only when an entry is voice-kind,
 *  because a missing voice is fixed on the Casting screen and a missing WAV file is not. */
describe("the Board's references line", () => {
  it("links the references line to casting when a voice-kind entry exists", () => {
    mount([row({
      stage: "NEEDS_REFS",
      needs: {
        ideaMissing: false, imagesMissing: [],
        refsMissing: [{ kind: "voice", line: "Vale: no voice in Canon/cast.json (key vale)" }],
      },
    })]);

    expect(screen.getByText(/references missing: Vale: no voice in Canon\/cast\.json \(key vale\)/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "open casting" });
    expect(link.getAttribute("href")).toMatch(/\/casting$/);
  });

  it("does not link the references line when every entry is file-kind", () => {
    mount([row({
      stage: "NEEDS_REFS",
      needs: {
        ideaMissing: false, imagesMissing: [],
        refsMissing: [{ kind: "file", line: "Vale: voice WAV missing at Production/voice-refs/vale.wav (Canon/cast.json key vale)" }],
      },
    })]);

    expect(screen.getByText(/references missing: Vale: voice WAV missing at Production\/voice-refs\/vale\.wav/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "open casting" })).toBeNull();
  });
});

/** The failed chip: a step error written as one long line is clipped to 120 characters, so one
 *  run's error cannot widen the Board. */
describe("the Board's failed chip", () => {
  it("clips a long error's first line to 120 characters, ending with an ellipsis", () => {
    const error = `${"e".repeat(200)}\nsecond line`;
    const { container } = mount([row({ status: "failed", stage: "DRAFT_AUDIO", failed: { stepId: "audio", error } })]);

    const chip = container.querySelector(".chip-failed");
    expect(chip).not.toBeNull();
    const text = chip?.textContent ?? "";
    const prefix = "failed · audio — ";
    expect(text.startsWith(prefix)).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(text.slice(prefix.length)).toHaveLength(120);
  });
});

/** The slate strip (spec 2026-12-15): the season plan's unproduced rows, under the episode rows.
 *  This is the Board's first and only fetch on mount, so these tests stub `fetch` the way
 *  `gate-page.test.tsx` does. The earlier tests in this file mount with NO fetch stub, and their
 *  continuing to pass is itself the spec's claim that a failed slate fetch is a non-event. */
describe("the Board's slate strip", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const slateRow: SlateRow = {
    id: "s02e04", title: "The Parts We Don't Use", status: "DRAFT",
    concept: `**"The Parts We Don't Use"** — The crew takes the pilot to a clinic on the far quay.`,
    words: 210,
  };

  function stubSlate(payload: { rows: SlateRow[]; notes: string[] }) {
    vi.stubGlobal("fetch", (async () =>
      new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })
    ) as typeof fetch);
  }

  function mountWith(slate: { rows: SlateRow[]; notes: string[] }, over: Partial<ConsoleData> = {}) {
    stubSlate(slate);
    const value: ConsoleData = {
      show: null, showError: null, canAct: true, readOnly: false,
      rows: [], rowsError: null, rowsLoading: false, refetchRows: () => {},
      ...over,
    };
    return render(
      <ConsoleContext.Provider value={value}>
        <MemoryRouter initialEntries={["/shows/harbor"]}>
          <Routes>
            <Route path="/shows/:show" element={<Board />} />
          </Routes>
        </MemoryRouter>
      </ConsoleContext.Provider>,
    );
  }

  it("renders slate rows under the episodes: id, title, status, concept ready with words", async () => {
    const { container } = mountWith({ rows: [slateRow], notes: [] });
    await screen.findByText("s02e04");
    // Scoped to the strip: the picker in the New-episode form offers the same row as an option.
    const strip = within(container.querySelector(".slate-strip") as HTMLElement);
    expect(strip.getByText(/"The Parts We Don't Use"/)).toBeInTheDocument();
    expect(strip.getByText(/DRAFT/)).toBeInTheDocument();
    expect(strip.getByText(/concept ready \(210 words\)/)).toBeInTheDocument();
  });

  it("never contains the concept text", async () => {
    mountWith({ rows: [slateRow], notes: [] });
    await screen.findByText("s02e04");
    expect(screen.queryByText(/clinic on the far quay/)).toBeNull();
  });

  it("create on a strip row opens the form preselected on that row", async () => {
    mountWith({ rows: [slateRow], notes: [] });
    fireEvent.click(await screen.findByRole("button", { name: "create" }));
    await waitFor(() => { expect(screen.getByLabelText("from the slate")).toHaveValue("s02e04"); });
    expect(screen.getByLabelText("id")).toHaveValue("s02e04");
    expect(screen.getByLabelText("premise")).toHaveValue(slateRow.concept);
  });

  it("a read-only show shows the slate strip without create", async () => {
    mountWith({ rows: [slateRow], notes: [] }, { canAct: false, readOnly: true });
    expect(await screen.findByText("s02e04")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "create" })).toBeNull();
  });

  it("no strip when the slate is empty", async () => {
    const { container } = mountWith({ rows: [], notes: [] });
    // The fetch resolves on a microtask; wait a beat, then assert nothing slate-shaped rendered.
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector(".slate-strip")).toBeNull();
  });

  it("slate notes render as one quiet line, not an error", async () => {
    mountWith({ rows: [slateRow], notes: ["couldn't read a row in season-2.md (line 81)"] });
    expect(await screen.findByText("couldn't read a row in season-2.md (line 81)")).toBeInTheDocument();
    expect(screen.getByText("couldn't read a row in season-2.md (line 81)")).toHaveClass("quiet");
  });
});

/** The two Board↔form wiring fixes from the final review (2026-12-15): the strip must not go
 *  stale after the create it exists to enable (Important 2), and the create button must survive
 *  a close-and-reopen of the form (Important 3). */
describe("the Board's slate strip after use", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const slateRow: SlateRow = {
    id: "s02e04", title: "The Parts We Don't Use", status: "DRAFT",
    concept: `**"The Parts We Don't Use"** — The crew takes the pilot to a clinic on the far quay.`,
    words: 210,
  };

  function mountBoard() {
    const value: ConsoleData = {
      show: null, showError: null, canAct: true, readOnly: false,
      rows: [], rowsError: null, rowsLoading: false, refetchRows: () => {},
    };
    return render(
      <ConsoleContext.Provider value={value}>
        <MemoryRouter initialEntries={["/shows/harbor"]}>
          <Routes>
            <Route path="/shows/:show" element={<Board />} />
          </Routes>
        </MemoryRouter>
      </ConsoleContext.Provider>,
    );
  }

  it("creating an episode from the strip refetches the slate, and the row leaves it", async () => {
    let slateGets = 0;
    vi.stubGlobal("fetch", (async (input: unknown) => {
      const url = String(input);
      if (url.includes("/slate")) {
        slateGets += 1;
        const rows = slateGets === 1 ? [slateRow] : [];
        return new Response(JSON.stringify({ rows, notes: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: "s02e04" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    const { container } = mountBoard();
    fireEvent.click(await screen.findByRole("button", { name: "create" }));
    await waitFor(() => { expect(screen.getByLabelText("id")).toHaveValue("s02e04"); });
    fireEvent.submit(screen.getByRole("button", { name: /create the episode/ }).closest("form")!);
    await waitFor(() => { expect(container.querySelector(".slate-strip")).toBeNull(); });
    expect(slateGets).toBe(2);
  });

  it("create still works after the form is closed: it reopens, prefilled", async () => {
    vi.stubGlobal("fetch", (async () =>
      new Response(JSON.stringify({ rows: [slateRow], notes: [] }), { status: 200, headers: { "content-type": "application/json" } })
    ) as typeof fetch);
    const { container } = mountBoard();
    fireEvent.click(await screen.findByRole("button", { name: "create" }));
    const details = container.querySelector("details.new-episode") as HTMLDetailsElement;
    await waitFor(() => { expect(details).toHaveAttribute("open"); });
    // The operator closes the form: the native close flips `open` and fires `toggle`.
    details.open = false;
    fireEvent(details, new Event("toggle"));
    await waitFor(() => { expect(details).not.toHaveAttribute("open"); });
    fireEvent.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() => { expect(details).toHaveAttribute("open"); });
    expect(screen.getByLabelText("from the slate")).toHaveValue("s02e04");
    expect(screen.getByLabelText("id")).toHaveValue("s02e04");
  });
});
