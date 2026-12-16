"""Two guessing games on one engine.

kind "who":    players write a crazy story; everyone guesses WHO wrote it.
kind "figure": players describe a historical figure; everyone guesses WHICH figure it is.
Stories are shown in random order, each with a picture found by keyword search
on Hebrew Wikipedia (no AI model).
"""
import random
import re
import secrets
import string
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from fastapi import APIRouter, BackgroundTasks, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/guess")

KINDS = ("who", "figure")
WIKI_API = "https://he.wikipedia.org/w/api.php"
WIKI_HEADERS = {"User-Agent": "PartyGames/1.0 (Hebrew party games; educational use)"}
STOP = set(
    "של על עם את הוא היא הם הן אני אנחנו אתה את אתם זה זאת זו אבל או גם כי אם לא כל מה מי איך למה "
    "כמו אל מן עד אחרי לפני בין ליד שלי שלך שלו שלה לנו היה הייתה היתה היו יש אין רק כבר עוד מאוד "
    "ואז אז כך שם פה הזה הזאת האלה ואני והוא והיא אותו אותה אותי אליו אליה ממנו ממנה בגלל כאשר כש "
    "אחד אחת שני שתי".split()
)


# ---------- storage helpers ----------
def col():
    return firestore.client().collection("guess_games")


def get_game(code: str) -> dict:
    snap = col().document(code).get()
    if not snap.exists:
        raise HTTPException(404, "החדר לא נמצא")
    return snap.to_dict()


def get_players(code: str) -> dict:
    docs = col().document(code).collection("players").order_by("created").stream()
    return {d.id: d.to_dict() for d in docs}


# Phones poll often. A short cache keeps Firestore reads low no matter how many phones are connected.
_cache: dict = {}
TTL = 1.5


def snapshot(code: str):
    hit = _cache.get(code)
    if hit and time.time() - hit[0] < TTL:
        return hit[1], hit[2]
    game, players = get_game(code), get_players(code)
    _cache[code] = (time.time(), game, players)
    return game, players


def invalidate(code: str):
    _cache.pop(code, None)


def check_host(game: dict, token: str):
    if not secrets.compare_digest(game["host_token"], token):
        raise HTTPException(403, "אין הרשאת מנחה")


# ---------- game logic ----------
def norm(s) -> str:
    return " ".join(str(s).split()).casefold()


def is_correct(kind: str, target_id: str, target: dict, guess) -> bool:
    if kind == "who":
        return guess == target_id
    return norm(guess) == norm(target.get("answer", ""))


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
    pts = {pid: 0 for pid in players}
    for voter_id, v in players.items():
        for target_id, guess in v.get("votes", {}).items():
            t = players.get(target_id)
            if target_id in done and t and is_correct(game["kind"], target_id, t, guess):
                pts[voter_id] += 1
    scores = [{"id": pid, "name": p["name"], "points": pts[pid]} for pid, p in players.items()]
    return sorted(scores, key=lambda s: -s["points"])


def build_state(code: str, player_id: str | None) -> dict:
    game, players = snapshot(code)
    kind, phase = game["kind"], game["phase"]
    order, cur = game.get("order", []), game.get("current", 0)
    out = {
        "code": code,
        "kind": kind,
        "phase": phase,
        "current": cur,
        "total": len(order),
        "names": [p["name"] for p in players.values()],
    }
    if kind == "who" and player_id in players:
        out["options"] = sorted(
            ({"id": i, "name": p["name"]} for i, p in players.items() if i != player_id),
            key=lambda o: o["name"],
        )
    if phase in ("playing", "reveal"):
        tid = order[cur]
        t = players[tid]
        story = {"text": t["text"], "image": t.get("image") or None}
        out["voted_count"] = sum(1 for p in players.values() if tid in p.get("votes", {}))
        out["voters_needed"] = len(players) - 1
        if player_id in players:
            story["mine"] = tid == player_id
            out["my_vote"] = players[player_id].get("votes", {}).get(tid)
        if phase == "reveal":
            story["author"] = t["name"]
            if kind == "figure":
                story["answer"] = t["answer"]
            story["correct_names"] = [
                p["name"]
                for pid, p in players.items()
                if pid != tid and tid in p.get("votes", {}) and is_correct(kind, tid, t, p["votes"][tid])
            ]
            if player_id in players and tid != player_id:
                g = players[player_id].get("votes", {}).get(tid)
                out["my_correct"] = None if g is None else is_correct(kind, tid, t, g)
        out["story"] = story
    if phase in ("reveal", "finished"):
        out["scores"] = compute_scores(game, players)
        if phase == "finished":
            best = max((s["points"] for s in out["scores"]), default=0)
            out["winners"] = [s["name"] for s in out["scores"] if best > 0 and s["points"] == best]
    return out


# ---------- pictures: keyword search on Hebrew Wikipedia ----------
def candidates(text: str, limit: int = 5) -> list:
    words = []
    for w in re.findall(r"[א-ת]{2,}", text):
        if w not in STOP and w not in words:
            words.append(w)
    words.sort(key=len, reverse=True)  # longer words tend to be more specific
    out = []
    for w in words:
        out.append(w)
        if len(w) >= 5 and w[0] in "והבלכמ":  # also try without a one-letter prefix
            out.append(w[1:])
    return out[:limit]


def _search_pages(q: str) -> list:
    try:
        r = requests.get(
            WIKI_API,
            params={
                "action": "query", "generator": "search", "gsrsearch": q, "gsrlimit": 6,
                "gsrnamespace": 0, "prop": "pageimages", "piprop": "thumbnail",
                "pithumbsize": 800, "format": "json",
            },
            headers=WIKI_HEADERS,
            timeout=4,
        )
        r.raise_for_status()
        pages = r.json().get("query", {}).get("pages", {})
    except Exception:
        return []
    return sorted(pages.values(), key=lambda p: p.get("index", 99))


def find_image(text: str):
    """Search every keyword at once. Prefer an article whose title IS the word (a concrete noun
    such as "כלב"), otherwise take the first picture found, in keyword order."""
    cands = candidates(text, limit=8)
    if not cands:
        return None
    with ThreadPoolExecutor(max_workers=4) as ex:
        results = list(ex.map(_search_pages, cands))
    fallback = None
    for q, pages in zip(cands, results):
        for p in pages:
            src = (p.get("thumbnail") or {}).get("source")
            if not src:
                continue
            if p.get("title") == q:
                return src
            fallback = fallback or src
    return fallback


def ensure_image(code: str, pid: str):
    ref = col().document(code).collection("players").document(pid)
    data = ref.get().to_dict() or {}
    if "image" in data:
        return
    ref.update({"image": find_image(data.get("text", "")) or ""})
    invalidate(code)


def prefetch_images(code: str, ids: list):
    for pid in ids:
        try:
            ensure_image(code, pid)
        except Exception:
            pass


# ---------- models ----------
class Create(BaseModel):
    kind: str


class Join(BaseModel):
    name: str = Field(min_length=1, max_length=30)
    text: str
    answer: str | None = None


class HostAct(BaseModel):
    host_token: str


class Vote(BaseModel):
    player_id: str
    guess: str


# ---------- routes ----------
@router.post("/games")
def create_game(body: Create):
    if body.kind not in KINDS:
        raise HTTPException(400, "סוג משחק לא מוכר")
    # Guess games use 6-digit codes (two-truths 4, story 5) so the home screen can tell them apart.
    for _ in range(50):
        code = "".join(random.choices(string.digits, k=6))
        if not col().document(code).get().exists:
            break
    else:
        raise HTTPException(500, "לא נמצא קוד פנוי")
    token = secrets.token_hex(16)
    col().document(code).set(
        {"kind": body.kind, "host_token": token, "phase": "lobby", "order": [], "current": 0}
    )
    return {"code": code, "host_token": token}


@router.get("/games/{code}/state")
def state(code: str, player_id: str | None = None):
    return build_state(code, player_id)


@router.get("/wiki")
def wiki(q: str):
    q = q.strip()
    if len(q) < 2:
        return {"titles": []}
    try:
        r = requests.get(
            WIKI_API,
            params={"action": "opensearch", "search": q, "limit": 8, "namespace": 0,
                    "redirects": "resolve", "format": "json"},
            headers=WIKI_HEADERS,
            timeout=4,
        )
        r.raise_for_status()
        return {"titles": r.json()[1]}
    except Exception:
        raise HTTPException(502, "החיפוש בוויקיפדיה לא זמין כרגע")


@router.post("/games/{code}/join")
def join(code: str, body: Join):
    game = get_game(code)
    if game["phase"] != "lobby":
        raise HTTPException(400, "המשחק כבר התחיל")
    name, text = body.name.strip(), body.text.strip()
    if not name or not text or len(text) > 1000:
        raise HTTPException(400, "יש למלא שם וטקסט (עד 1000 תווים)")
    answer = (body.answer or "").strip()
    if game["kind"] == "figure" and (not answer or len(answer) > 100):
        raise HTTPException(400, "יש לבחור את הדמות מהרשימה של ויקיפדיה")
    if any(p["name"] == name for p in get_players(code).values()):
        raise HTTPException(400, "השם כבר תפוס")
    pid = secrets.token_hex(6)
    data = {"name": name, "text": text, "votes": {}, "created": firestore.SERVER_TIMESTAMP}
    if game["kind"] == "figure":
        data["answer"] = answer
    col().document(code).collection("players").document(pid).set(data)
    invalidate(code)
    return {"player_id": pid}


@router.post("/games/{code}/start")
def start(code: str, body: HostAct, background: BackgroundTasks):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "lobby":
        raise HTTPException(400, "המשחק כבר התחיל")
    players = get_players(code)
    need = 3 if game["kind"] == "who" else 2
    if len(players) < need:
        raise HTTPException(400, f"צריך לפחות {need} משתתפים")
    order = list(players)
    random.shuffle(order)
    col().document(code).update({"phase": "playing", "order": order, "current": 0})
    invalidate(code)
    background.add_task(prefetch_images, code, order)  # pictures appear as they are found
    return {"ok": True}


@router.post("/games/{code}/vote")
def vote(code: str, body: Vote):
    game = get_game(code)
    if game["phase"] != "playing":
        raise HTTPException(400, "ההצבעה סגורה")
    tid = game["order"][game["current"]]
    if body.player_id == tid:
        raise HTTPException(400, "זה הסיפור שלך")
    players_ref = col().document(code).collection("players")
    voter_ref = players_ref.document(body.player_id)
    if not voter_ref.get().exists:
        raise HTTPException(403, "משתתף לא מוכר")
    guess = body.guess.strip()
    if not guess or len(guess) > 100:
        raise HTTPException(400, "בחירה לא תקינה")
    if game["kind"] == "who" and (guess == body.player_id or not players_ref.document(guess).get().exists):
        raise HTTPException(400, "בחירה לא תקינה")
    voter_ref.update({f"votes.{tid}": guess})
    invalidate(code)
    return {"ok": True}


@router.post("/games/{code}/reveal")
def reveal(code: str, body: HostAct):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "playing":
        raise HTTPException(400, "לא ניתן לחשוף כעת")
    col().document(code).update({"phase": "reveal"})
    invalidate(code)
    return {"ok": True}


@router.post("/games/{code}/next")
def next_story(code: str, body: HostAct):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "reveal":
        raise HTTPException(400, "יש לחשוף את התשובה קודם")
    if game["current"] + 1 < len(game["order"]):
        col().document(code).update({"phase": "playing", "current": game["current"] + 1})
    else:
        col().document(code).update({"phase": "finished"})
    invalidate(code)
    return {"ok": True}
