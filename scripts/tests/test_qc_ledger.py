import json, os
from conftest import load_script  # noqa: F401  (puts scripts/ on sys.path)
from lib import qcledger


def test_spend_accumulates_and_refuses_the_call_that_crosses_the_cap(tmp_path):
    base = str(tmp_path)
    assert qcledger.spend(base, 40.0, 100.0) is True
    assert qcledger.spend(base, 50.0, 100.0) is True
    assert qcledger.spend(base, 20.0, 100.0) is False
    # the refused call recorded nothing; the file holds only the two accepted spends
    assert json.load(open(f"{base}/audio/qc-credits.json")) == {"spent": 90.0}


def test_spend_allows_landing_exactly_on_the_cap(tmp_path):
    assert qcledger.spend(str(tmp_path), 100.0, 100.0) is True


def test_ledger_survives_between_calls(tmp_path):
    qcledger.spend(str(tmp_path), 30.0, 100.0)
    assert qcledger.spend(str(tmp_path), 80.0, 100.0) is False
    assert qcledger.spend(str(tmp_path), 70.0, 100.0) is True


def test_corrupt_ledger_loads_as_zero(tmp_path):
    os.makedirs(tmp_path / "audio")
    (tmp_path / "audio/qc-credits.json").write_text("{trunc")
    assert qcledger.spend(str(tmp_path), 10.0, 100.0) is True
    assert json.load(open(tmp_path / "audio/qc-credits.json")) == {"spent": 10.0}


def test_corrupt_ledger_warns_on_stderr(tmp_path, capsys):
    os.makedirs(tmp_path / "audio")
    (tmp_path / "audio/qc-credits.json").write_text("{trunc")
    qcledger.spend(str(tmp_path), 10.0, 100.0)
    assert "qc-credits.json unreadable; resetting episode QC spend to 0" in capsys.readouterr().err


def test_absent_ledger_does_not_warn(tmp_path, capsys):
    qcledger.spend(str(tmp_path), 10.0, 100.0)
    assert capsys.readouterr().err == ""


def test_zero_cap_refuses_everything_and_writes_nothing(tmp_path):
    assert qcledger.spend(str(tmp_path), 1.0, 0.0) is False
    assert not os.path.exists(tmp_path / "audio/qc-credits.json")
