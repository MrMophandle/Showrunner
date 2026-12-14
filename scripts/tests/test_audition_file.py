"""audition.py file (spec 2026-12-13 cast-audition §6.3, plan Task 4).

Each test runs on a copy of the fixture show in a tmp dir. The account transport (el.transport)
and subprocess.run (calibrate and git-commit spawns) are replaced, so none touches the network
or a real API key."""
import json
import shutil
import subprocess

import pytest

from conftest import FIXTURES_DIR, load_script
from lib.engines import elevenlabs as el

audition = load_script("audition.py")


@pytest.fixture
def show(tmp_path, monkeypatch):
    shutil.copytree(FIXTURES_DIR / "audition", tmp_path, dirs_exist_ok=True)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key-not-real")
    return tmp_path


@pytest.fixture
def spawned(monkeypatch):
    """Captures every subprocess.run argv; each succeeds unless a test sets spawned.rc."""
    class Spawns(list):
        rc = 0
    calls = Spawns()

    def fake_run(cmd, **kw):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, calls.rc)
    monkeypatch.setattr(audition.subprocess, "run", fake_run)
    return calls


@pytest.fixture
def deletes(monkeypatch):
    calls = []

    def fake_transport(url, body, headers, method=None):
        calls.append((method, url))
        return 200, {}, b"{}"
    monkeypatch.setattr(el, "transport", fake_transport)
    return calls


def cast_path(show):
    return show / "Canon" / "cast.json"


def read_cast(show) -> dict:
    return json.loads(cast_path(show).read_text())["cast"]


def write_cast(show, seats: dict) -> None:
    doc = json.loads(cast_path(show).read_text())
    doc["cast"].update(seats)
    cast_path(show).write_text(json.dumps(doc, indent=2))


def write_log(show, slug, entries) -> None:
    d = show / "Production" / "casting" / slug
    d.mkdir(parents=True, exist_ok=True)
    (d / "audition-log.json").write_text(json.dumps({"auditions": entries}))


def read_log(show, slug) -> list:
    return json.loads((show / "Production" / "casting" / slug / "audition-log.json").read_text())["auditions"]


def logged(voice_id, added=True, name=None, verdict=None) -> dict:
    return {"voice_id": voice_id, "name": name, "public_owner_id": "o1", "added": added,
            "date": "2026-12-13T00:00:00+00:00", "lines": ["x"], "fx": None, "verdict": verdict}


def run_file(show, *extra, character="marle-venn", voice="vox-pick"):
    audition.main(["file", "--character", character, "--voice", voice, "--direction", "dry, wary",
                   "--episode", "s09e01", "--show-root", str(show), "--no-calibrate", *extra])


def test_file_creates_full_entry_from_outline(show, spawned, deletes):
    run_file(show)
    seat = read_cast(show)["marle-venn"]
    assert seat["name"] == "Marle Venn" and seat["kind"] == "guest" and seat["speaks"] is True
    assert seat["debut"] == "s09e01"
    assert seat["voice"] == {"voice_id": "vox-pick", "direction": "dry, wary", "status": "LOCKED"}
    assert "status" not in seat
    assert "sheet" not in seat


def test_file_writes_fx_and_model_when_given(show, spawned, deletes):
    run_file(show, "--fx", "highpass=f=300", "--model", "eleven_v3")
    assert read_cast(show)["marle-venn"]["voice"] == {
        "voice_id": "vox-pick", "direction": "dry, wary", "fx": "highpass=f=300",
        "model": "eleven_v3", "status": "LOCKED"}


def test_file_refuses_character_not_in_outline(show, spawned, deletes):
    with pytest.raises(SystemExit) as exc:
        run_file(show, character="nobody")
    assert "outline" in str(exc.value)
    assert "nobody" not in read_cast(show)


def test_file_refuses_locked_seat_without_force(show, spawned, deletes):
    before = cast_path(show).read_text()
    with pytest.raises(SystemExit) as exc:
        run_file(show, character="sable")
    assert "--force" in str(exc.value) and "voice-sable" in str(exc.value)
    assert cast_path(show).read_text() == before


def test_file_force_drops_stale_gain_db_and_prints_old_voice(show, spawned, deletes, capsys):
    write_cast(show, {"sable": {"name": "Sable", "kind": "recurring", "speaks": True,
                                "voice": {"voice_id": "voice-sable", "direction": "old",
                                          "gain_db": -3.2, "status": "LOCKED"}}})
    run_file(show, "--force", character="sable")
    voice = read_cast(show)["sable"]["voice"]
    assert voice["voice_id"] == "vox-pick" and voice["direction"] == "dry, wary"
    assert "gain_db" not in voice
    assert "voice-sable" in capsys.readouterr().out


def test_file_promotes_silent_seat_with_loud_print(show, spawned, deletes, capsys):
    write_cast(show, {"cricket": {"name": "Cricket", "kind": "guest", "voice": None, "silent": True,
                                  "debut": "s08e02"}})
    run_file(show, character="cricket")
    seat = read_cast(show)["cricket"]
    assert seat["voice"]["voice_id"] == "vox-pick" and seat["speaks"] is True
    assert seat["voice"]["status"] == "LOCKED" and "status" not in seat
    assert seat["debut"] == "s08e02" and "silent" not in seat
    out = capsys.readouterr().out
    assert "silent" in out.lower() and "ruled" in out.lower()


def test_file_warns_on_missing_sheet_but_files(show, spawned, deletes, capsys):
    run_file(show)
    captured = capsys.readouterr()
    assert "no sheet" in (captured.out + captured.err) and "cast-audit" in (captured.out + captured.err)
    assert read_cast(show)["marle-venn"]["voice"]["voice_id"] == "vox-pick"


def test_file_keeps_existing_sheet_and_does_not_warn(show, spawned, deletes, capsys):
    (show / "Canon" / "characters").mkdir()
    (show / "Canon" / "characters" / "marle.md").write_text("sheet")
    write_cast(show, {"marle-venn": {"name": "Marle Venn", "kind": "guest", "voice": None,
                                     "sheet": "Canon/characters/marle.md"}})
    run_file(show)
    assert read_cast(show)["marle-venn"]["sheet"] == "Canon/characters/marle.md"
    assert "no sheet" not in capsys.readouterr().err


def test_file_cleanup_removes_losers_and_writes_verdicts(show, spawned, deletes):
    write_log(show, "marle-venn", [logged("vox-pick", name="Pick"), logged("vox-loser"),
                                   logged("vox-loser"), logged("vox-lookup", added=False)])
    run_file(show)
    assert deletes == [("DELETE", "https://api.elevenlabs.io/v1/voices/vox-loser")]
    assert [e["verdict"] for e in read_log(show, "marle-venn")] == ["filed", "removed", "removed", None]


def test_file_cleanup_skips_voice_filed_on_another_seat(show, spawned, deletes):
    write_cast(show, {"ilvaren": {"name": "Ilvaren", "kind": "guest", "speaks": True,
                                  "voice": {"voice_id": "vox-shared", "direction": "x"}}})
    write_log(show, "marle-venn", [logged("vox-pick"), logged("vox-shared"), logged("vox-loser")])
    run_file(show)
    assert deletes == [("DELETE", "https://api.elevenlabs.io/v1/voices/vox-loser")]
    assert [e["verdict"] for e in read_log(show, "marle-venn")] == ["filed", "kept", "removed"]


def test_file_keep_voices_deletes_nothing(show, spawned, deletes):
    write_log(show, "marle-venn", [logged("vox-pick"), logged("vox-loser")])
    run_file(show, "--keep-voices")
    assert deletes == []
    assert [e["verdict"] for e in read_log(show, "marle-venn")] == ["filed", "kept"]


def test_file_cleanup_failure_warns_and_keeps(show, spawned, monkeypatch, capsys):
    monkeypatch.setattr(el, "transport", lambda *a, **k: (500, {}, b"boom"))
    write_log(show, "marle-venn", [logged("vox-pick"), logged("vox-loser")])
    run_file(show)
    assert read_cast(show)["marle-venn"]["voice"]["voice_id"] == "vox-pick"
    assert [e["verdict"] for e in read_log(show, "marle-venn")] == ["filed", "kept"]
    assert "vox-loser" in capsys.readouterr().err


def test_file_runs_calibrate_and_git_commit(show, spawned, deletes):
    write_log(show, "marle-venn", [logged("vox-pick", name="Gruff Man")])
    audition.main(["file", "--character", "marle-venn", "--voice", "vox-pick", "--direction", "d",
                   "--episode", "s09e01", "--show-root", str(show)])
    calibrate, commit = spawned
    assert calibrate[1].endswith("elevenlabs-setup.py")
    assert calibrate[2:] == ["calibrate", "--seat", "marle-venn", "--show-root", str(show)]
    assert commit[1].endswith("git-commit.py") and commit[2] == "s09e01"
    msg = commit[commit.index("--message") + 1]
    assert msg == ("cast: marle-venn voiced (Gruff Man)\n\n"
                   "Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>")
    assert commit[commit.index("--show-root") + 1] == str(show)
    assert commit[commit.index("--") + 1:] == [
        "Canon/cast.json", "Production/casting/marle-venn/audition-log.json"]


def test_file_no_calibrate_skips_calibrate_only(show, spawned, deletes):
    run_file(show)
    assert len(spawned) == 1 and spawned[0][1].endswith("git-commit.py")


def test_file_calibrate_failure_names_what_succeeded(show, spawned, deletes):
    spawned.rc = 3
    with pytest.raises(SystemExit) as exc:
        audition.main(["file", "--character", "marle-venn", "--voice", "vox-pick", "--direction", "d",
                       "--episode", "s09e01", "--show-root", str(show)])
    assert "filed" in str(exc.value) and "calibrate" in str(exc.value)
    assert read_cast(show)["marle-venn"]["voice"]["voice_id"] == "vox-pick"


def test_file_refuses_legacy_cloned_locked_seat_without_force(show, spawned, deletes, capsys):
    write_cast(show, {"sable": {"name": "Sable", "kind": "recurring", "speaks": True,
                                "voice": {"ref": "refs/sable.wav", "ref_text": "hi",
                                          "status": "LOCKED"}}})
    before = cast_path(show).read_text()
    with pytest.raises(SystemExit) as exc:
        run_file(show, character="sable")
    assert "--force" in str(exc.value)
    assert cast_path(show).read_text() == before
    run_file(show, "--force", character="sable")
    voice = read_cast(show)["sable"]["voice"]
    assert voice["voice_id"] == "vox-pick" and "ref" not in voice
    assert "replacing" in capsys.readouterr().out


def test_file_uses_slug_for_casting_dir_and_key_for_the_seat(show, spawned, deletes):
    outline = show / "Episodes" / "s09e01" / "outline.md"
    outline.write_text(outline.read_text() + "- Dock Hand Pim (guest, speaks)\n")
    write_cast(show, {"pim": {"name": "Dock Hand Pim", "kind": "guest", "voice": None}})
    write_log(show, "dock-hand-pim", [logged("vox-pick", name="Pick"), logged("vox-loser")])
    run_file(show, character="dock-hand-pim")
    cast = read_cast(show)
    assert cast["pim"]["voice"]["voice_id"] == "vox-pick" and "dock-hand-pim" not in cast
    assert [e["verdict"] for e in read_log(show, "dock-hand-pim")] == ["filed", "removed"]
    assert deletes == [("DELETE", "https://api.elevenlabs.io/v1/voices/vox-loser")]


def test_file_refuses_a_voice_id_with_path_characters(show, spawned, deletes):
    with pytest.raises(SystemExit) as exc:
        run_file(show, voice="https://elevenlabs.io/app/voice-library?voiceId=../evil")
    assert "../evil" in str(exc.value)
    assert "marle-venn" not in read_cast(show)
