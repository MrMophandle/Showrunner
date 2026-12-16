// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SlateRow } from "../../shared/types.js";
import { NewEpisode } from "../../src/components/NewEpisode.js";

/** The New-episode form's slate picker (spec 2026-12-15). The form itself is unchanged when no
 *  slate is offered; a picked row prefills id and premise as an editable snapshot — what posts
 *  is the textarea's content, never the row re-read. `fetch` is stubbed the way
 *  `gate-page.test.tsx` stubs it; the form's own `post` helper is left alone. Harbor Lights is
 *  the fixture world, as everywhere in this suite. */

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const DRAFT_NOTE = "This row is still DRAFT in the season plan — pending an episode-by-episode walkthrough.";

const ROWS: SlateRow[] = [
  { id: "s02e04", title: "The Parts We Don't Use", status: "DRAFT",
    concept: `**"The Parts We Don't Use"** — The crew takes the pilot to a clinic on the far quay.`, words: 14 },
  { id: "s02e06", title: "Still Warm", status: "RULED",
    concept: `**"Still Warm"** — The first full run of the new method.`, words: 10 },
];

function mount(props: { slate?: SlateRow[]; preselect?: string | null } = {}) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    posts.push({ url: String(input), body: JSON.parse(String(init?.body ?? "null")) });
    return new Response(JSON.stringify({ id: "x" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  render(<NewEpisode showKey="harbor-lights" episodesDir="Episodes" onCreated={() => {}} {...props} />);
  return posts;
}

describe("NewEpisode slate picker", () => {
  it("renders no picker without a slate prop — the form is unchanged", () => {
    mount();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("choosing a row prefills id and premise, both still editable", () => {
    mount({ slate: ROWS });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "s02e04" } });
    expect(screen.getByLabelText("id")).toHaveValue("s02e04");
    expect(screen.getByLabelText("premise")).toHaveValue(ROWS[0]!.concept);
    fireEvent.change(screen.getByLabelText("premise"), { target: { value: "my own words" } });
    expect(screen.getByLabelText("premise")).toHaveValue("my own words");
  });

  it("posts the edited premise, not the slate row's", async () => {
    const posts = mount({ slate: ROWS });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "s02e04" } });
    fireEvent.change(screen.getByLabelText("premise"), { target: { value: "my own words" } });
    fireEvent.submit(screen.getByRole("button", { name: /create the episode/ }).closest("form")!);
    await screen.findByText(/premise\.md written/);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ id: "s02e04", premise: "my own words" });
  });

  it("a DRAFT row shows the non-blocking note; a RULED row shows none", () => {
    mount({ slate: ROWS });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "s02e04" } });
    expect(screen.getByText(DRAFT_NOTE)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "s02e06" } });
    expect(screen.queryByText(DRAFT_NOTE)).not.toBeInTheDocument();
  });

  it("preselect starts the form on that row, prefilled", () => {
    mount({ slate: ROWS, preselect: "s02e06" });
    expect(screen.getByRole("combobox")).toHaveValue("s02e06");
    expect(screen.getByLabelText("id")).toHaveValue("s02e06");
    expect(screen.getByLabelText("premise")).toHaveValue(ROWS[1]!.concept);
  });
});
