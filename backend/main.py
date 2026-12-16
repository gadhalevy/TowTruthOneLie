import random
import secrets
import string
try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11
    import tomli as tomllib
from pathlib import Path

import firebase_admin
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from firebase_admin import credentials, firestore
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent.parent


def load_secrets() -> dict:
    for p in (
        ROOT / ".streamlit" / "secrets.toml",
        ROOT / "streamlit" / "secrets.toml",
        Path("/etc/secrets/secrets.toml"),  # Render "Secret File"
    ):
        if p.exists():
            with open(p, "rb") as f:
                return tomllib.load(f)
    raise RuntimeError("secrets.toml not found in .streamlit/ or streamlit/")


firebase_admin.initialize_app(credentials.Certificate(dict(load_secrets()["firebase"])))
db = firestore.client()
app = FastAPI()

from .story import router as story_router  # noqa: E402

app.include_router(story_router)

from .guess import router as guess_router  # noqa: E402

app.include_router(guess_router)


# ---------- helpers ----------
def game_ref(code: str):
    return db.collection("games").document(code)


def get_game(code: str) -> dict:
    snap = game_ref(code).get()
    if not snap.exists:
        raise HTTPException(404, "החדר לא נמצא")
    return snap.to_dict()


def get_players(code: str) -> dict:
    return {d.id: d.to_dict() for d in game_ref(code).collection("players").stream()}


def check_host(game: dict, token: str):
    if not secrets.compare_digest(game["host_token"], token):
        raise HTTPException(403, "אין הרשאת מנחה")


def revealed_ids(game: dict) -> list:
    order, cur, phase = game.get("order", []), game.get("current", 0), game["phase"]
    if phase == "finished":
        return order
    if phase == "reveal":
        return order[: cur + 1]
    if phase == "playing":
        return order[:cur]
    return []


def compute_scores(game: dict, players: dict) -> list:
    done = set(revealed_ids(game))
    fooled = {pid: 0 for pid in players}
    found = {pid: 0 for pid in players}
    for voter_id, v in players.items():
        for target_id, guess in v.get("votes", {}).items():
            t = players.get(target_id)
            if target_id not in done or not t:
                continue
            if guess == t["lie_index"]:
                found[voter_id] += 1
            else:
                fooled[target_id] += 1
    return [
        {"id": pid, "name": p["name"], "fooled": fooled[pid], "found": found[pid]}
        for pid, p in players.items()
    ]


def winners(scores: list, key: str) -> list:
    best = max((s[key] for s in scores), default=0)
    return [s["name"] for s in scores if best > 0 and s[key] == best]


def build_state(code: str, player_id: str | None) -> dict:
    game, players = get_game(code), get_players(code)
    phase, order, cur = game["phase"], game.get("order", []), game.get("current", 0)
    out = {
        "code": code,
        "phase": phase,
        "current": cur,
        "total": len(order),
        "players": [{"id": i, "name": p["name"]} for i, p in players.items()],
    }
    if phase in ("playing", "reveal"):
        tid = order[cur]
        t = players[tid]
        out["story"] = {"id": tid, "name": t["name"], "statements": t["statements"]}
        out["voted_count"] = sum(1 for p in players.values() if tid in p.get("votes", {}))
        out["voters_needed"] = len(players) - 1
        if player_id in players:
            out["my_vote"] = players[player_id].get("votes", {}).get(tid)
        if phase == "reveal":
            out["story"]["lie_index"] = t["lie_index"]
            out["story"]["fooled"] = sum(
                1 for p in players.values() if p.get("votes", {}).get(tid, t["lie_index"]) != t["lie_index"]
            )
    if phase in ("reveal", "finished"):
        scores = compute_scores(game, players)
        out["scores"] = sorted(scores, key=lambda s: (-s["fooled"], -s["found"]))
        if phase == "finished":
            out["winners"] = {"fooled": winners(scores, "fooled"), "found": winners(scores, "found")}
    return out


# ---------- models ----------
class Join(BaseModel):
    name: str = Field(min_length=1, max_length=30)
    statements: list[str]
    lie_index: int


class HostAct(BaseModel):
    host_token: str


class Vote(BaseModel):
    player_id: str
    target_id: str
    guess: int


# ---------- routes ----------
@app.post("/api/games")
def create_game():
    for _ in range(50):
        code = "".join(random.choices(string.digits, k=4))
        if not game_ref(code).get().exists:
            break
    else:
        raise HTTPException(500, "לא נמצא קוד פנוי")
    token = secrets.token_hex(16)
    game_ref(code).set({"host_token": token, "phase": "lobby", "order": [], "current": 0})
    return {"code": code, "host_token": token}


@app.get("/api/games/{code}/state")
def state(code: str, player_id: str | None = None):
    return build_state(code, player_id)


@app.post("/api/games/{code}/join")
def join(code: str, body: Join):
    game, players = get_game(code), get_players(code)
    if game["phase"] != "lobby":
        raise HTTPException(400, "המשחק כבר התחיל")
    name = body.name.strip()
    sts = [s.strip() for s in body.statements]
    if not name or len(sts) != 3 or any(not s or len(s) > 120 for s in sts):
        raise HTTPException(400, "יש למלא שם ושלושה משפטים (עד 120 תווים)")
    if body.lie_index not in (0, 1, 2):
        raise HTTPException(400, "יש לסמן את המשפט השקרי")
    if any(p["name"] == name for p in players.values()):
        raise HTTPException(400, "השם כבר תפוס")
    pid = secrets.token_hex(6)
    game_ref(code).collection("players").document(pid).set(
        {"name": name, "statements": sts, "lie_index": body.lie_index, "votes": {}}
    )
    return {"player_id": pid}


@app.post("/api/games/{code}/start")
def start(code: str, body: HostAct):
    game, players = get_game(code), get_players(code)
    check_host(game, body.host_token)
    if game["phase"] != "lobby":
        raise HTTPException(400, "המשחק כבר התחיל")
    if len(players) < 2:
        raise HTTPException(400, "צריך לפחות 2 משתתפים")
    order = list(players)
    random.shuffle(order)
    game_ref(code).update({"phase": "playing", "order": order, "current": 0})
    return {"ok": True}


@app.post("/api/games/{code}/vote")
def vote(code: str, body: Vote):
    game, players = get_game(code), get_players(code)
    if game["phase"] != "playing":
        raise HTTPException(400, "ההצבעה סגורה")
    if body.player_id not in players:
        raise HTTPException(403, "משתתף לא מוכר")
    if body.target_id != game["order"][game["current"]] or body.target_id == body.player_id:
        raise HTTPException(400, "לא ניתן להצביע על סיפור זה")
    if body.guess not in (0, 1, 2):
        raise HTTPException(400, "בחירה לא תקינה")
    game_ref(code).collection("players").document(body.player_id).update(
        {f"votes.{body.target_id}": body.guess}
    )
    return {"ok": True}


@app.post("/api/games/{code}/reveal")
def reveal(code: str, body: HostAct):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "playing":
        raise HTTPException(400, "לא ניתן לחשוף כעת")
    game_ref(code).update({"phase": "reveal"})
    return {"ok": True}


@app.post("/api/games/{code}/next")
def next_story(code: str, body: HostAct):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "reveal":
        raise HTTPException(400, "יש לחשוף את התשובה קודם")
    if game["current"] + 1 < len(game["order"]):
        game_ref(code).update({"phase": "playing", "current": game["current"] + 1})
    else:
        game_ref(code).update({"phase": "finished"})
    return {"ok": True}


# Serve the built React app (run `npm run build` in frontend/)
dist = ROOT / "frontend" / "dist"
if dist.exists():
    app.mount("/", StaticFiles(directory=dist, html=True), name="static")
