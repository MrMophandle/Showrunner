// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ConsoleContext, type ConsoleData } from "../../src/api.js";
import type { EpisodeRow } from "../../shared/types.js";
import { Casting } from "../../src/pages/Casting.js";
import { CastingCharacter } from "../../src/pages/CastingCharacter.js";

/** The guided casting flow: a needs list that links out, and one character's screen whose voice
 *  rows walk audition → rendering → takes → cast. The pages fetch, so `fetch` is a stub routed on
 *  the request path over a mutable `served` record — a POST handler can advance the served state,
 *  which is exactly what the real server does between two polls. */
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

interface Job { kind: string; state: string; voice_id: string; error?: string }
interface Served {
  needs: { slug: string; name: string; episodeId: string; tags: string[] }[];
  takes: Record<string, {
    takes: { file: string; voice_id: string | null }[];
    log: unknown; shortlist: { voices?: unknown[] } | null;
    jobs: Job[]; lines: { source: string; lines: string[] }; filed: boolean;
  }>;
  posts: { path: string; body: unknown }[];
  onPost?: (path: string, body: unknown) => void;
  search?: unknown[];
  postError?: { status: number; error: string };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stubFetch(served: Served): void {
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as unknown;
      served.posts.push({ path: url, body });
      if (served.postError !== undefined) return json({ error: served.postError.error }, served.postError.status);
      served.onPost?.(url, body);
      return json({ job: { kind: "render", state: "queued" } }, 202);
    }
    if (url.includes("/casting/search?")) return json({ voices: served.search ?? [] });
    const takes = /\/casting\/([^/]+)\/takes$/.exec(url);
    if (takes !== null) return json(served.takes[takes[1]!] ?? { takes: [], log: null, shortlist: null, jobs: [], lines: { source: "none", lines: [] }, filed: false });
    if (/\/casting$/.test(url)) return json({ needs: served.needs });
    throw new Error(`unstubbed fetch: ${url}`);
  }) as typeof fetch);
}

const FENN = { slug: "fenn", name: "Fenn", episodeId: "s02e04", tags: ["guest", "speaks"] };
const WARD = { slug: "ward-tech", name: "Ward Tech", episodeId: "s02e04", tags: ["guest", "speaks"] };
const SPEND = "each audition is one billed ElevenLabs render; casting bills one more, the calibration take. nothing retries itself — a failed job waits for your click.";
const UNKNOWN = "no character by this name is awaiting a voice — check the address against the casting list.";
const ALICE = { voice_id: "Abc123", public_owner_id: "o1", name: "Alice", description: null, labels: null, preview_url: null };

function panel(over: Partial<Served["takes"][string]> = {}): Served["takes"][string] {
  return { takes: [], log: null, shortlist: { voices: [ALICE] }, jobs: [], lines: { source: "script", lines: ["A line,"] }, filed: false, ...over };
}

function row(over: Partial<EpisodeRow> = {}): EpisodeRow {
  return {
    id: "s02e04", title: "Low Tide", stage: "NEEDS_REFS", status: "failed",
    needs: { ideaMissing: false, refsMissing: [], imagesMissing: [] },
    ...over,
  };
}

function mountAt(
  path: string, rows: EpisodeRow[] = [],
  access: { canAct: boolean; readOnly: boolean } = { canAct: true, readOnly: false },
): void {
  const value: ConsoleData = {
    show: null, showError: null, canAct: access.canAct, readOnly: access.readOnly,
    rows, rowsError: null, rowsLoading: false, refetchRows: () => {},
  };
  render(
    <ConsoleContext.Provider value={value}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/shows/:show">
            <Route path="casting" element={<Casting />} />
            <Route path="casting/:slug" element={<CastingCharacter />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ConsoleContext.Provider>,
  );
}

describe("the casting list", () => {
  it("links each character to their own screen", async () => {
    stubFetch({ needs: [FENN, WARD], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting");
    const fenn = await screen.findByRole("link", { name: /Fenn/ });
    expect(fenn).toHaveAttribute("href", "/shows/harbor/casting/fenn");
    expect(screen.getByRole("link", { name: /Ward Tech/ })).toHaveAttribute("href", "/shows/harbor/casting/ward-tech");
  });
});

describe("the casting landing's loop back to the parked run", () => {
  it("shows reading the cast… while the needs fetch is in flight", () => {
    vi.stubGlobal("fetch", (() => new Promise(() => {})) as typeof fetch);
    mountAt("/shows/harbor/casting");
    screen.getByText("reading the cast…");
  });

  it("links back to the board from the clear state", async () => {
    stubFetch({ needs: [], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting");
    await screen.findByText("casting is clear: every speaking character has a filed voice.");
    expect(screen.getByRole("link", { name: "back to the board" })).toHaveAttribute("href", "/shows/harbor");
    expect(screen.queryByText("reading the cast…")).toBeNull();
  });

  it("lists a run parked on file-kind references with its file lines only and the run link", async () => {
    stubFetch({ needs: [FENN], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting", [row({
      runId: "r1",
      failed: { stepId: "refs-ready", error: "NEEDS_REFS: references missing" },
      needs: { ideaMissing: false, imagesMissing: [], refsMissing: [
        { kind: "voice", line: "Mara: no voice in Canon/cast.json (key mara)" },
        { kind: "file", line: "Vale: voice WAV missing at Production/voice-refs/vale.wav" },
      ] },
    })]);
    await screen.findByRole("heading", { name: "parked on references" });
    screen.getByText("Vale: voice WAV missing at Production/voice-refs/vale.wav");
    expect(screen.queryByText(/Mara: no voice/)).toBeNull();
    expect(screen.getByRole("link", { name: "open the run" })).toHaveAttribute("href", "/shows/harbor/episodes/s02e04/runs/r1");
  });

  it("tells a refs-ready run with clear references to resume", async () => {
    stubFetch({ needs: [], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting", [row({ runId: "r1", failed: { stepId: "refs-ready", error: "NEEDS_REFS: x" } })]);
    await screen.findByText("every reference is in place — open the run and resume it.");
    screen.getByRole("heading", { name: "parked on references" });
  });

  it("does not tell a refs-ready run still waiting on voices that every reference is in place", async () => {
    // The commonest parked state: failed at refs-ready with voices still awaiting casting. The
    // voice lines live in the needs list above, so the row shows only its id and the run link.
    stubFetch({ needs: [FENN], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting", [row({
      runId: "r1",
      failed: { stepId: "refs-ready", error: "NEEDS_REFS: references missing" },
      needs: { ideaMissing: false, imagesMissing: [], refsMissing: [{ kind: "voice", line: "Mara: no voice in Canon/cast.json (key mara)" }] },
    })]);
    await screen.findByRole("heading", { name: "parked on references" });
    expect(screen.queryByText("every reference is in place — open the run and resume it.")).toBeNull();
    expect(screen.queryByText(/Mara: no voice/)).toBeNull();
    expect(screen.getByRole("link", { name: "open the run" })).toHaveAttribute("href", "/shows/harbor/episodes/s02e04/runs/r1");
  });

  it("keeps voice-kind-only rows out of the parked section", async () => {
    stubFetch({ needs: [FENN], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting", [row({
      status: "none", needs: { ideaMissing: false, imagesMissing: [], refsMissing: [{ kind: "voice", line: "Mara: no voice" }] },
    })]);
    await screen.findByRole("link", { name: /Fenn/ });
    expect(screen.queryByRole("heading", { name: "parked on references" })).toBeNull();
  });

  it("opens the script in a new tab", async () => {
    stubFetch({ needs: [FENN], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting");
    const script = await screen.findByRole("link", { name: "script" });
    expect(script).toHaveAttribute("target", "_blank");
    expect(script).toHaveAttribute("rel", "noopener");
  });

  it("does not nest a main landmark", async () => {
    stubFetch({ needs: [FENN], takes: {}, posts: [] });
    mountAt("/shows/harbor/casting");
    await screen.findByRole("link", { name: /Fenn/ });
    expect(document.querySelector("main")).toBeNull();
  });
});

describe("one character's casting screen", () => {
  it("an audition click posts the voice and the row says rendering", async () => {
    const served: Served = { needs: [FENN], takes: { fenn: panel() }, posts: [] };
    served.onPost = () => {
      served.takes["fenn"] = panel({ jobs: [{ kind: "render", state: "running", voice_id: "Abc123" }] });
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    fireEvent.click(await screen.findByRole("button", { name: "audition this voice" }));
    await screen.findByText("rendering…");
    expect(served.posts).toHaveLength(1);
    expect(served.posts[0]!.path).toContain("/casting/fenn/auditions");
    expect(served.posts[0]!.body).toEqual({ voice: ALICE });
  });

  it("a finished render shows the take player and casting needs a direction", async () => {
    const served: Served = {
      needs: [FENN], posts: [],
      takes: { fenn: panel({
        takes: [{ file: "Abc123-take1.wav", voice_id: "Abc123" }],
        jobs: [{ kind: "render", state: "done", voice_id: "Abc123" }],
      }) },
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    const cast = await screen.findByRole("button", { name: "Cast as Fenn" });
    expect(cast).toBeDisabled();
    expect(document.querySelector(`audio[src*="Abc123-take1.wav"]`)).not.toBeNull();
    fireEvent.change(screen.getByLabelText("delivery direction"), { target: { value: "clipped and terse" } });
    expect(cast).toBeEnabled();
    fireEvent.click(cast);
    await waitFor(() => { expect(served.posts).toHaveLength(1); });
    expect(served.posts[0]!.path).toContain("/casting/fenn/cast");
    expect(served.posts[0]!.body).toEqual({ voice_id: "Abc123", direction: "clipped and terse" });
  });

  it("a character the script never names gets the lines box and no audition until it is filled", async () => {
    const served: Served = { needs: [WARD], posts: [], takes: { "ward-tech": panel({ lines: { source: "none", lines: [] } }) } };
    stubFetch(served);
    mountAt("/shows/harbor/casting/ward-tech");
    const button = await screen.findByRole("button", { name: "audition this voice" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("audition lines"), { target: { value: "This is the defended shape." } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => { expect(served.posts).toHaveLength(1); });
    expect(served.posts[0]!.body).toEqual({ voice: ALICE, lines: "This is the defended shape." });
  });

  it("a failed render shows the error and waits for the operator", async () => {
    const served: Served = {
      needs: [FENN], posts: [],
      takes: { fenn: panel({ jobs: [{ kind: "render", state: "failed", voice_id: "Abc123", error: "exit 2: boom" }] }) },
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText(/exit 2: boom/);
    expect(screen.getByRole("button", { name: "audition again" })).toBeEnabled();
    expect(served.posts).toHaveLength(0);
  });

  it("the back link returns to the casting list, not the Board", async () => {
    stubFetch({ needs: [FENN], posts: [], takes: { fenn: panel() } });
    mountAt("/shows/harbor/casting/fenn");
    const back = await screen.findByRole("link", { name: "◂ casting" });
    expect(back).toHaveAttribute("href", "/shows/harbor/casting");
  });

  it("a finished cast returns to the casting list", async () => {
    const take = { file: "Abc123-take1.wav", voice_id: "Abc123" };
    const served: Served = {
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [take], jobs: [{ kind: "render", state: "done", voice_id: "Abc123" }] }) },
    };
    served.onPost = () => {
      served.takes["fenn"] = panel({ takes: [take], jobs: [
        { kind: "render", state: "done", voice_id: "Abc123" },
        { kind: "file", state: "done", voice_id: "Abc123" },
      ] });
      served.needs = [];
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    fireEvent.change(await screen.findByLabelText("delivery direction"), { target: { value: "d" } });
    fireEvent.click(screen.getByRole("button", { name: "Cast as Fenn" }));
    await screen.findByText("casting is clear: every speaking character has a filed voice.");
  });

  it("a stale done cast record does not bounce a recast screen", async () => {
    const take = { file: "Abc123-take1.wav", voice_id: "Abc123" };
    stubFetch({
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [take], jobs: [{ kind: "file", state: "done", voice_id: "OldPick" }] }) },
    });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByRole("button", { name: "Cast as Fenn" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("heading", { name: "Fenn" })).toBeInTheDocument();
  });

  it("a failed cast shows its error and frees the cast button", async () => {
    const take = { file: "Abc123-take1.wav", voice_id: "Abc123" };
    const served: Served = {
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [take], jobs: [{ kind: "render", state: "done", voice_id: "Abc123" }] }) },
    };
    served.onPost = () => {
      served.takes["fenn"] = panel({ takes: [take], jobs: [
        { kind: "render", state: "done", voice_id: "Abc123" },
        { kind: "file", state: "failed", voice_id: "Abc123", error: "exit 1: seat refused" },
      ] });
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    fireEvent.change(await screen.findByLabelText("delivery direction"), { target: { value: "d" } });
    fireEvent.click(screen.getByRole("button", { name: "Cast as Fenn" }));
    await screen.findByText(/seat refused/);
    const button = screen.getByRole("button", { name: "Cast as Fenn" });
    expect(button).toBeEnabled();
  });

  it("pasted lines come back after a reload and travel with the next audition", async () => {
    const served: Served = {
      needs: [WARD], posts: [],
      takes: { "ward-tech": panel({ lines: { source: "pasted", lines: ["Scan the band, please.", "Hold still a moment."] } }) },
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/ward-tech");
    const box = await screen.findByLabelText("audition lines");
    await waitFor(() => { expect(box).toHaveValue("Scan the band, please.\nHold still a moment."); });
    screen.getByText("auditions already rendered read the lines pasted at the time; changing the lines changes only new auditions.");
    const button = screen.getByRole("button", { name: "audition this voice" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => { expect(served.posts).toHaveLength(1); });
    expect(served.posts[0]!.body).toEqual({ voice: ALICE, lines: "Scan the band, please.\nHold still a moment." });
  });

  it("the dimmed cast button names its gate", async () => {
    stubFetch({
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [{ file: "Abc123-take1.wav", voice_id: "Abc123" }] }) },
    });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("write the delivery direction above first");
    fireEvent.change(screen.getByLabelText("delivery direction"), { target: { value: "dry" } });
    expect(screen.queryByText("write the delivery direction above first")).toBeNull();
  });

  it("the cast hint states the deletion", async () => {
    stubFetch({
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [{ file: "Abc123-take1.wav", voice_id: "Abc123" }] }) },
    });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("casting locks this voice in and deletes the other auditioned voices.");
  });

  it("a refused audition shows its error on its row", async () => {
    const served: Served = {
      needs: [FENN], posts: [],
      takes: { fenn: panel() },
      postError: { status: 409, error: "casting is underway for this character; nothing else renders until it finishes" },
    };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    fireEvent.click(await screen.findByRole("button", { name: "audition this voice" }));
    const row = screen.getByText("Alice").closest("li")!;
    await waitFor(() => { within(row).getByText(/casting is underway for this character/); });
  });

  it("rows group under auditioned voices and search results", async () => {
    const bob = { voice_id: "Bob456", public_owner_id: "o2", name: "Bob", description: null, labels: null, preview_url: null };
    const served: Served = { needs: [FENN], posts: [], takes: { fenn: panel() }, search: [bob] };
    stubFetch(served);
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("Alice");
    expect(screen.queryByText("search results")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "search" }));
    await screen.findByText("Bob");
    screen.getByText("the library returned one voice; it is listed below.");
    const auditioned = screen.getByRole("heading", { name: "auditioned voices" });
    const results = screen.getByRole("heading", { name: "search results" });
    // Document order: auditioned heading, then Alice; results heading, then Bob.
    expect(auditioned.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(results.compareDocumentPosition(screen.getByText("Bob")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(auditioned.compareDocumentPosition(screen.getByText("Alice")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Alice").compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a saved direction draft survives reload", async () => {
    localStorage.setItem("casting-direction:harbor:fenn", "dry and clipped");
    stubFetch({
      needs: [FENN], posts: [],
      takes: { fenn: panel({ takes: [{ file: "Abc123-take1.wav", voice_id: "Abc123" }] }) },
    });
    mountAt("/shows/harbor/casting/fenn");
    expect(await screen.findByLabelText("delivery direction")).toHaveValue("dry and clipped");
    expect(await screen.findByRole("button", { name: "Cast as Fenn" })).toBeEnabled();
  });

  it("a filed character's leftover direction draft is cleared", async () => {
    localStorage.setItem("casting-direction:harbor:fenn", "stale direction from before the cast");
    stubFetch({ needs: [], posts: [], takes: { fenn: panel({ filed: true }) } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("this character has a filed voice.");
    await waitFor(() => { expect(localStorage.getItem("casting-direction:harbor:fenn")).toBeNull(); });
  });

  it("a character who already has a voice gets a cleared screen with no spending buttons", async () => {
    stubFetch({ needs: [], posts: [], takes: { fenn: panel({ filed: true }) } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("this character has a filed voice.");
    expect(screen.queryByRole("button", { name: /audition/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cast as/ })).toBeNull();
    expect(screen.queryByLabelText("search")).toBeNull();
  });

  it("names the spend above the voice rows", async () => {
    stubFetch({ needs: [FENN], posts: [], takes: { fenn: panel() } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("Alice");
    expect(screen.getAllByText(SPEND)).toHaveLength(1);
  });

  it("stays quiet about spend when no voice row is on screen", async () => {
    stubFetch({ needs: [FENN], posts: [], takes: { fenn: panel({ shortlist: null }) } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("auditions render these script lines");
    expect(screen.queryByText(SPEND)).toBeNull();
  });

  it("says filed only when the server says filed", async () => {
    stubFetch({ needs: [], posts: [], takes: { fenn: panel({ filed: true }) } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("this character has a filed voice.");
    expect(screen.queryByText(UNKNOWN)).toBeNull();
  });

  it("tells a bad address to check the casting list", async () => {
    localStorage.setItem("casting-direction:harbor:fenm", "a draft under a typo'd address");
    stubFetch({ needs: [FENN], posts: [], takes: { fenm: panel({ filed: false }) } });
    mountAt("/shows/harbor/casting/fenm");
    await screen.findByText(UNKNOWN);
    expect(screen.queryByText("this character has a filed voice.")).toBeNull();
    expect(screen.getByRole("link", { name: "◂ casting" })).toHaveAttribute("href", "/shows/harbor/casting");
    expect(screen.queryByRole("button", { name: /audition/ })).toBeNull();
    expect(screen.queryByLabelText("search")).toBeNull();
    // Not filed, so the draft-removal backstop does not fire.
    expect(localStorage.getItem("casting-direction:harbor:fenm")).toBe("a draft under a typo'd address");
  });

  it("makes no claim before the panel has landed", async () => {
    vi.stubGlobal("fetch", (async (input: unknown) => {
      if (/\/casting$/.test(String(input))) return json({ needs: [] });
      return new Promise<Response>(() => {});
    }) as typeof fetch);
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByRole("heading", { name: "fenn" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("link", { name: "◂ casting" })).toBeInTheDocument();
    expect(screen.queryByText("this character has a filed voice.")).toBeNull();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.queryByLabelText("search")).toBeNull();
    expect(screen.queryByLabelText("delivery direction")).toBeNull();
  });

  it("offers no audition and no search before the needs list has landed", async () => {
    // The takes panel can land first; until the needs list says the slug is awaiting a voice, the
    // screen shows only its shell, so no billed click is offered on an unconfirmed address.
    vi.stubGlobal("fetch", (async (input: unknown) => {
      const url = String(input);
      if (/\/casting\/fenn\/takes$/.test(url)) return json(panel());
      return new Promise<Response>(() => {});
    }) as typeof fetch);
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByRole("heading", { name: "fenn" });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole("link", { name: "◂ casting" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "audition this voice" })).toBeNull();
    expect(screen.queryByLabelText("search")).toBeNull();
  });

  it("shows a failed takes fetch on a slug the needs list does not hold", async () => {
    vi.stubGlobal("fetch", (async (input: unknown) => {
      const url = String(input);
      if (/\/casting$/.test(url)) return json({ needs: [FENN] });
      if (/\/casting\/fenm\/takes$/.test(url)) return json({ error: "takes route exploded" }, 500);
      throw new Error(`unstubbed fetch: ${url}`);
    }) as typeof fetch);
    mountAt("/shows/harbor/casting/fenm");
    await screen.findByText(/takes route exploded/);
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.queryByText("this character has a filed voice.")).toBeNull();
  });

  it("renders the read-only line and no audition or cast button on a read-only show", async () => {
    stubFetch({
      needs: [FENN], posts: [],
      takes: { fenn: panel({
        shortlist: { voices: [ALICE, { ...ALICE, voice_id: "Bob456", name: "Bob" }] },
        takes: [{ file: "Abc123-take1.wav", voice_id: "Abc123" }],
        jobs: [{ kind: "render", state: "failed", voice_id: "Bob456", error: "exit 2: boom" }],
      }) },
    });
    mountAt("/shows/harbor/casting/fenn", [], { canAct: false, readOnly: true });
    await screen.findByText("harbor is read-only: no audition or cast is started here. Two registered shows can name one NAS root, and a write in the wrong tree would overwrite a finished season.");
    await screen.findByText(/exit 2: boom/);
    expect(screen.queryByRole("button", { name: /audition/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cast as/ })).toBeNull();
    expect(screen.queryByText(/write the delivery direction above first/)).toBeNull();
    expect(document.querySelector(`audio[src*="Abc123-take1.wav"]`)).not.toBeNull();
    expect(screen.getByLabelText("search")).toBeInTheDocument();
  });

  it("hides the audition button's lines hint on a read-only show", async () => {
    stubFetch({ needs: [WARD], posts: [], takes: { "ward-tech": panel({ lines: { source: "none", lines: [] } }) } });
    mountAt("/shows/harbor/casting/ward-tech", [], { canAct: false, readOnly: true });
    await screen.findByText("Alice");
    expect(screen.queryByRole("button", { name: "audition this voice" })).toBeNull();
    expect(screen.queryByText(/paste the audition lines above first/)).toBeNull();
  });

  it("opens the character screen's script link in a new tab", async () => {
    stubFetch({ needs: [FENN], posts: [], takes: { fenn: panel() } });
    mountAt("/shows/harbor/casting/fenn");
    const script = await screen.findByRole("link", { name: "script" });
    expect(script).toHaveAttribute("target", "_blank");
    expect(script).toHaveAttribute("rel", "noopener");
  });

  it("does not nest a main landmark on the character screen", async () => {
    stubFetch({ needs: [FENN], posts: [], takes: { fenn: panel() } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("Alice");
    expect(document.querySelector("main")).toBeNull();
  });
});
