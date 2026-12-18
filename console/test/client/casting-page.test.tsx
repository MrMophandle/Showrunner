// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ConsoleContext, type ConsoleData } from "../../src/api.js";
import { Casting } from "../../src/pages/Casting.js";
import { CastingCharacter } from "../../src/pages/CastingCharacter.js";

/** The guided casting flow: a needs list that links out, and one character's screen whose voice
 *  rows walk audition → rendering → takes → cast. The pages fetch, so `fetch` is a stub routed on
 *  the request path over a mutable `served` record — a POST handler can advance the served state,
 *  which is exactly what the real server does between two polls. */
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

interface Job { kind: string; state: string; voice_id: string; error?: string }
interface Served {
  needs: { slug: string; name: string; episodeId: string; tags: string[] }[];
  takes: Record<string, {
    takes: { file: string; voice_id: string | null }[];
    log: unknown; shortlist: { voices?: unknown[] } | null;
    jobs: Job[]; lines: { source: string; lines: string[] };
  }>;
  posts: { path: string; body: unknown }[];
  onPost?: (path: string, body: unknown) => void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stubFetch(served: Served): void {
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as unknown;
      served.posts.push({ path: url, body });
      served.onPost?.(url, body);
      return json({ job: { kind: "render", state: "queued" } }, 202);
    }
    const takes = /\/casting\/([^/]+)\/takes$/.exec(url);
    if (takes !== null) return json(served.takes[takes[1]!] ?? { takes: [], log: null, shortlist: null, jobs: [], lines: { source: "none", lines: [] } });
    if (/\/casting$/.test(url)) return json({ needs: served.needs });
    throw new Error(`unstubbed fetch: ${url}`);
  }) as typeof fetch);
}

const FENN = { slug: "fenn", name: "Fenn", episodeId: "s02e04", tags: ["guest", "speaks"] };
const WARD = { slug: "ward-tech", name: "Ward Tech", episodeId: "s02e04", tags: ["guest", "speaks"] };
const ALICE = { voice_id: "Abc123", public_owner_id: "o1", name: "Alice", description: null, labels: null, preview_url: null };

function panel(over: Partial<Served["takes"][string]> = {}): Served["takes"][string] {
  return { takes: [], log: null, shortlist: { voices: [ALICE] }, jobs: [], lines: { source: "script", lines: ["A line,"] }, ...over };
}

function mountAt(path: string): void {
  const value: ConsoleData = {
    show: null, showError: null, canAct: true, readOnly: false,
    rows: [], rowsError: null, rowsLoading: false, refetchRows: () => {},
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

  it("a character who already has a voice gets a cleared screen with no spending buttons", async () => {
    stubFetch({ needs: [], posts: [], takes: { fenn: panel() } });
    mountAt("/shows/harbor/casting/fenn");
    await screen.findByText("this character has a filed voice.");
    expect(screen.queryByRole("button", { name: /audition/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Cast as/ })).toBeNull();
    expect(screen.queryByLabelText("search")).toBeNull();
  });
});
