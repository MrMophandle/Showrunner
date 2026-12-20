// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { EpisodeRow, ShowInfo } from "../../shared/types.js";
import { Shows } from "../../src/pages/Shows.js";

/** The Shows page's situation line: each writable show's row names the one episode that most wants
 *  the operator, in the Board's own words (`attentionRow` → `runSituation` → `SituationLine`), so
 *  the front door answers "what needs me" without the operator opening every board.
 *
 *  **The page fetches**, unlike the Board: `/api/shows` for the list, and one
 *  `/api/shows/<key>/episodes` per writable show. Both are answered by the stub below, and an
 *  episodes request for a read-only show is answered 404 and counted, because a read-only show must
 *  get no line and no request. `EventSource` is stubbed because jsdom implements none and `useSSE`
 *  opens the channel on mount; the instance is kept so a test can hand the page a notice, the way
 *  `test/client/gate-page.test.tsx` does.
 *
 *  The `// @vitest-environment jsdom` pragma on line 1 and the hand-registered `cleanup` are
 *  explained in `test/client/ProgressBar.test.tsx`'s header. Harbor Lights is the fixture show's
 *  world, as everywhere else in this suite. */
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(over: Partial<ShowInfo> = {}): ShowInfo {
  return {
    key: "harbor", readOnly: false, showName: "Harbor Lights", showSlug: "harbor-lights", operator: "ryan",
    episodesDir: "Episodes", productionDir: "Production", stages: [], engineVersion: "2",
    ...over,
  };
}

function row(over: Partial<EpisodeRow> = {}): EpisodeRow {
  return {
    id: "s02e01", title: "A Week on the Water", stage: "IDEA", status: "none",
    needs: { ideaMissing: false, refsMissing: [], imagesMissing: [] },
    ...over,
  };
}

const waiting = row({
  id: "s02e02", status: "waiting", stage: "SCRIPT_GATE",
  openGate: { stepId: "script-gate", attempt: 1, openedAt: new Date().toISOString() },
});

/** jsdom has no `EventSource`; the page opens the console's channel on mount. */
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The network: the registry list, and each show's episodes as `episodes` answers them (a
 *  `Response` is served as-is, an array as a 200). Anything else is a 404 the test can see. */
function stubFetch(shows: ShowInfo[], episodes: Record<string, () => EpisodeRow[] | Response>) {
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === "/api/shows") return json({ shows, failed: [] });
    const match = /^\/api\/shows\/([^/]+)\/episodes$/.exec(url);
    const answer = match === null ? undefined : episodes[decodeURIComponent(match[1] ?? "")];
    if (answer !== undefined) {
      const value = answer();
      return value instanceof Response ? value : json(value);
    }
    return json({ error: `no stub for ${url}` }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  return fetchMock;
}

function mount() {
  return render(<MemoryRouter><Shows /></MemoryRouter>);
}

/** The `<li>` of the show whose key is `key`, once the list has rendered. */
async function rowOf(key: string): Promise<HTMLElement> {
  const keySpan = await screen.findByText(key, { selector: ".row-id" });
  return keySpan.closest("li") as HTMLElement;
}

describe("the Shows page's situation line", () => {
  it("names the waiting episode on a writable show's row", async () => {
    stubFetch([show()], { harbor: () => [row(), waiting] });
    mount();
    const li = await rowOf("harbor");
    const inRow = within(li);
    expect(await inRow.findByText("s02e02")).toBeInTheDocument();
    expect(inRow.getByText("Needs you.")).toBeInTheDocument();
    expect(inRow.getByText(/^script-gate has been waiting for an answer since /)).toBeInTheDocument();
  });

  it("says nothing needs you when every row is quiet", async () => {
    stubFetch([show()], { harbor: () => [row({ status: "completed", stage: "APPROVED_FINAL" })] });
    mount();
    const li = await rowOf("harbor");
    expect(await within(li).findByText("nothing needs you.")).toBeInTheDocument();
    expect(li.querySelector("p.situation")).toBeNull();
  });

  it("renders no situation line for a read-only show", async () => {
    const fetchMock = stubFetch(
      [show(), show({ key: "retired", readOnly: true, showName: "Harbor Lights (retired)" })],
      { harbor: () => [row({ status: "completed", stage: "APPROVED_FINAL" })] },
    );
    mount();
    // Wait for the writable show's line, so the page has finished everything it was going to do.
    const writable = await rowOf("harbor");
    await within(writable).findByText("nothing needs you.");
    const readOnly = await rowOf("retired");
    expect(within(readOnly).queryByText("nothing needs you.")).toBeNull();
    expect(readOnly.querySelector("p.situation")).toBeNull();
    expect(within(readOnly).queryByText(/could not read the episodes/)).toBeNull();
    // And no request was made for its episodes: the line is absent because it was never asked for.
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).not.toContain("/api/shows/retired/episodes");
  });

  it("says the episodes could not be read instead of going silent", async () => {
    stubFetch([show()], { harbor: () => json({ error: "the episodes directory is unreadable" }, 500) });
    mount();
    const li = await rowOf("harbor");
    expect(await within(li).findByText(/could not read the episodes:/)).toHaveClass("quiet");
  });

  it("re-reads the show's episodes on its own notices and not on another show's", async () => {
    let answer: EpisodeRow[] = [row({ status: "completed", stage: "APPROVED_FINAL" })];
    const fetchMock = stubFetch([show()], { harbor: () => answer });
    mount();
    const li = await rowOf("harbor");
    await within(li).findByText("nothing needs you.");
    const episodeGets = () => fetchMock.mock.calls.filter((c) => String(c[0]) === "/api/shows/harbor/episodes").length;
    expect(episodeGets()).toBe(1);

    // Another show's notice is dropped: the two shows can each hold an `s02e02`.
    deliver({ type: "episodes", show: "other" });
    await new Promise((r) => setTimeout(r, 300));
    expect(episodeGets()).toBe(1);

    // This show's notice is a refetch, and the line follows the new rows.
    answer = [waiting];
    deliver({ type: "episodes", show: "harbor" });
    await waitFor(() => { expect(within(li).getByText("Needs you.")).toBeInTheDocument(); });
    expect(episodeGets()).toBe(2);
  });
});
