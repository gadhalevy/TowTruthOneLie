import random
import secrets
import string

from fastapi import APIRouter, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/story")

PROMPT = (
    "אנא צור סיפור קוהרנטי המורכב מהפסקאות הבאות. אנא השתדל לכלול את כולם. "
    "כדי להוסיף עניין לסיפורים תוכל לפרק פסקאות למשפטים בודדים. "
    "כל משפט מצוטט בסיפור יכתב באותיות בולטות (מוקף בסימני ** משני צדדיו), "
    "לאחר סיום המשפט המצוטט יופיע שם מחבר המשפט בסוגריים לאחר המשפט."
)


def col():
    return firestore.client().collection("story_games")


def get_game(code: str) -> dict:
    snap = col().document(code).get()
    if not snap.exists:
        raise HTTPException(404, "החדר לא נמצא")
    return snap.to_dict()


def get_entries(code: str) -> list:
    docs = col().document(code).collection("players").order_by("created").stream()
    return [d.to_dict() for d in docs]


def check_host(game: dict, token: str | None):
    if not token or not secrets.compare_digest(game["host_token"], token):
        raise HTTPException(403, "אין הרשאת מנחה")


def build_text(entries: list) -> str:
    quotes = [(e["name"], " ".join((e.get("text") or " ".join(e.get("sentences", []))).split())) for e in entries]
    random.shuffle(quotes)
    lines = [f"{name} - {text}" for name, text in quotes]
    return PROMPT + "\n\n" + "\n".join(lines) + "\n"


class Submit(BaseModel):
    name: str = Field(min_length=1, max_length=30)
    text: str


class HostAct(BaseModel):
    host_token: str


@router.post("/games")
def create_game():
    # Story games use 5-digit codes (two-truths games use 4), so the home screen can tell them apart.
    for _ in range(50):
        code = "".join(random.choices(string.digits, k=5))
        if not col().document(code).get().exists:
            break
    else:
        raise HTTPException(500, "לא נמצא קוד פנוי")
    token = secrets.token_hex(16)
    col().document(code).set({"host_token": token, "phase": "writing"})
    return {"code": code, "host_token": token}


@router.get("/games/{code}/state")
def state(code: str, host_token: str | None = None):
    game = get_game(code)
    entries = get_entries(code)
    out = {
        "code": code,
        "phase": game["phase"],
        "names": [e["name"] for e in entries],
    }
    if game["phase"] == "done" and host_token:
        check_host(game, host_token)
        out["text"] = game["text"]
    return out


@router.post("/games/{code}/submit")
def submit(code: str, body: Submit):
    game = get_game(code)
    if game["phase"] != "writing":
        raise HTTPException(400, "הכתיבה הסתיימה")
    name = body.name.strip()
    text = body.text.strip()
    if not name:
        raise HTTPException(400, "יש להזין שם")
    if not text or len(text) > 1000:
        raise HTTPException(400, "יש לכתוב טקסט (עד 1000 תווים)")
    if any(e["name"] == name for e in get_entries(code)):
        raise HTTPException(400, "השם כבר תפוס")
    col().document(code).collection("players").document(secrets.token_hex(6)).set(
        {"name": name, "text": text, "created": firestore.SERVER_TIMESTAMP}
    )
    return {"ok": True}


@router.post("/games/{code}/finish")
def finish(code: str, body: HostAct):
    game = get_game(code)
    check_host(game, body.host_token)
    if game["phase"] != "writing":
        raise HTTPException(400, "הקובץ כבר נוצר")
    entries = get_entries(code)
    if not entries:
        raise HTTPException(400, "אף משתתף עוד לא שלח משפטים")
    col().document(code).update({"phase": "done", "text": build_text(entries)})
    return {"ok": True}
