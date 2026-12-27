"""The owner's command line: clear reasons, and never a secret in the output."""

from unittest.mock import Mock

import psycopg2
import pytest
import requests

from web import admin

SECRETS = {
    "DATABASE_URL": "postgresql://postgres.ref:SENTINEL-db@pooler.example.com:5432/postgres",
    "ITAD_API_KEY": "SENTINEL-itad",
    "WEB_SECRET_KEY": "SENTINEL-signing",
}


@pytest.fixture(autouse=True)
def settings(monkeypatch):
    monkeypatch.setattr(admin, "load_dotenv", lambda: None)
    for name, value in {
        **SECRETS,
        "DB_SCHEMA": "public",
        "OWNER_ID": "123456789012345678",
        "SUPABASE_URL": "https://ref.supabase.co",
        "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_example",
    }.items():
        monkeypatch.setenv(name, value)


def run(capsys, *args):
    """Exit status and output of one command. No command may print a secret."""
    status = admin.main(list(args))
    captured = capsys.readouterr()
    assert "SENTINEL" not in captured.out + captured.err
    return status, captured.out


def answer(monkeypatch, status=200, body=None, error=None):
    response = requests.Response()
    response.status_code = status
    response.json = lambda: body
    get = Mock(return_value=response, side_effect=error)
    monkeypatch.setattr(requests, "get", get)
    return get


@pytest.mark.parametrize(
    "error, reason",
    [
        (
            psycopg2.OperationalError('FATAL:  password authentication failed for user "postgres"'),
            "refused the password",
        ),
        (psycopg2.OperationalError("FATAL:  Tenant or user not found"), "user name"),
        (
            psycopg2.OperationalError('could not translate host name "SENTINEL-db@pooler"'),
            "host name",
        ),
        (psycopg2.OperationalError("Network is unreachable"), "could not be reached"),
        (psycopg2.OperationalError("timeout expired"), "could not be reached"),
        (psycopg2.ProgrammingError('invalid dsn: "SENTINEL-db"'), "not a valid PostgreSQL"),
    ],
)
def test_database_check_explains_a_failed_connection(monkeypatch, capsys, error, reason):
    monkeypatch.setattr(psycopg2, "connect", Mock(side_effect=error))
    status, out = run(capsys, "check", "database")
    assert status == 1
    assert out.startswith("Database: ") and reason in out


@pytest.mark.parametrize(
    "answered, status, line",
    [
        (200, 0, "working"),
        (403, 1, "IsThereAnyDeal refused the key (ITAD_API_KEY)"),
        (500, 1, "IsThereAnyDeal could not be reached; try again later"),
    ],
)
def test_price_lookup_check(monkeypatch, capsys, answered, status, line):
    answer(monkeypatch, answered, [{"id": "1", "title": "Portal"}])
    assert run(capsys, "check", "prices") == (status, f"Price lookups: {line}\n")


def test_price_lookup_error_never_shows_the_key(monkeypatch, capsys):
    # The library puts the whole address, key included, into its error messages.
    failure = requests.ConnectionError("https://api.example.com/?key=SENTINEL-itad")
    answer(monkeypatch, error=failure)
    status, out = run(capsys, "check", "prices")
    assert status == 1 and "could not be reached" in out


def test_supabase_and_google_are_separate_checks(monkeypatch, capsys):
    get = answer(monkeypatch, 200, {"external": {"google": False, "email": True}})
    assert run(capsys, "check", "supabase")[0] == 0
    status, out = run(capsys, "check", "google")
    assert status == 1 and "turned off" in out
    assert get.call_args.args[0] == "https://ref.supabase.co/auth/v1/settings"
    assert get.call_args.kwargs["headers"] == {"apikey": "sb_publishable_example"}

    answer(monkeypatch, 200, {"external": {"google": True}})
    assert run(capsys, "check", "google")[0] == 0


@pytest.mark.parametrize(
    "response, words",
    [
        ({"status": 401}, "refused the publishable key"),
        ({"status": 200, "body": "not what was expected"}, "could not be reached"),
        ({"error": requests.Timeout()}, "could not be reached"),
    ],
)
def test_supabase_check_explains_failures(monkeypatch, capsys, response, words):
    answer(monkeypatch, **response)
    for name in ("supabase", "google"):
        status, out = run(capsys, "check", name)
        assert status == 1 and words in out


def test_supabase_check_refuses_a_secret_key(monkeypatch, capsys):
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "sb_secret_SENTINEL")
    get = answer(monkeypatch)
    status, out = run(capsys, "check", "supabase")
    assert status == 1 and "sb_publishable_" in out
    get.assert_not_called()


def test_every_check_runs_and_one_failure_is_enough(monkeypatch, capsys):
    monkeypatch.setattr(psycopg2, "connect", Mock(side_effect=psycopg2.OperationalError("no")))
    answer(monkeypatch, 200, {"external": {"google": True}})
    status, out = run(capsys, "check")
    assert status == 1
    names = [line.split(":")[0] for line in out.splitlines()]
    assert names == ["Database", "Price lookups", "Supabase", "Google sign-in"]


def test_approval_needs_a_discord_id(capsys):
    with pytest.raises(SystemExit):
        admin.main(["approve", "b08b0d32-9b0d-4ac7-b45b-c460853d7023", "--by", "owner"])
    assert "--discord-id" in capsys.readouterr().err
