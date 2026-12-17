import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { StoryHost, StoryPlayer, createStoryGame } from "./Story.jsx";
import { GuessHost, GuessPlayer, createGuessGame } from "./Guess.jsx";

async function api(path, body) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined;
  const r = await fetch(`/api${path}`, opts);
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(typeof e.detail === "string" ? e.detail : "שגיאה");
  }
  return r.json();
}

function useHash() {
  const [h, setH] = useState(location.hash || "#/");
  useEffect(() => {
    const f = () => setH(location.hash || "#/");
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return h;
}

function useGame(code, playerId) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const d = await api(`/games/${code}/state${playerId ? `?player_id=${playerId}` : ""}`);
        if (alive) { setS(d); setErr(""); }
      } catch (e) {
        if (alive) setErr(e.message);
      }
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => { alive = false; clearInterval(t); };
  }, [code, playerId]);
  return [s, err];
}

function Results({ s }) {
  return (
    <div>
      <div className="card">
        <h2>🏆 המנצחים</h2>
        <p className="big">🎭 השקרן הטוב ביותר: {s.winners.fooled.join(", ") || "אין"}</p>
        <p className="big">🕵️ גלאי השקרים הטוב ביותר: {s.winners.found.join(", ") || "אין"}</p>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>שם</th><th>שיטה</th><th>גילה</th></tr></thead>
          <tbody>
            {s.scores.map((r) => (
              <tr key={r.id}><td>{r.name}</td><td>{r.fooled}</td><td>{r.found}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Statements({ story, onPick, picked }) {
  const revealed = story.lie_index !== undefined;
  return story.statements.map((t, i) => {
    let cls = "opt";
    if (revealed) cls += i === story.lie_index ? " lie" : " truth";
    else if (picked === i) cls += " sel";
    return (
      <button key={i} className={cls} disabled={!onPick} onClick={() => onPick && onPick(i)}>
        {i + 1}. {t}
      </button>
    );
  });
}

/* ---------- Home ---------- */
function Home() {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const create = async () => {
    try {
      const g = await api("/games", {});
      localStorage.setItem("tl_host", JSON.stringify(g));
      location.hash = "#/host";
    } catch (e) { setErr(e.message); }
  };
  return (
    <div className="wrap">
      <h1>🎭 שתי אמיתות ושקר</h1>
      <div className="card">
        <h2>הצטרפות למשחק</h2>
        <input inputMode="numeric" placeholder="קוד חדר" value={code} onChange={(e) => setCode(e.target.value)} />
        <button disabled={!code.trim()} onClick={() => { const c = code.trim(); location.hash = c.length === 6 ? `#/guess/${c}` : c.length === 5 ? `#/story/${c}` : `#/join/${c}`; }}>הצטרף</button>
      </div>
      <div className="card">
        <h2>אני המנחה</h2>
        <button className="alt" onClick={create}>🎭 שתי אמיתות ושקר – משחק חדש</button>
        <button className="alt" onClick={async () => { try { await createStoryGame(); location.hash = "#/story-host"; } catch (e) { setErr(e.message); } }}>📖 משחק הסיפור – משחק חדש</button>
        <button className="alt" onClick={async () => { try { await createGuessGame("who"); location.hash = "#/guess-host"; } catch (e) { setErr(e.message); } }}>🕵️ מי אני? – משחק חדש</button>
        <button className="alt" onClick={async () => { try { await createGuessGame("figure"); location.hash = "#/guess-host"; } catch (e) { setErr(e.message); } }}>🏛️ מי היה האיש? – משחק חדש</button>
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  );
}

/* ---------- Host (TV) ---------- */
function Host() {
  const host = JSON.parse(localStorage.getItem("tl_host") || "null");
  if (!host) { location.hash = "#/"; return null; }
  return <HostGame host={host} />;
}

function HostGame({ host }) {
  const { code, host_token } = host;
  const [s, err] = useGame(code);
  const [msg, setMsg] = useState("");
  const act = async (name) => {
    try { setMsg(""); await api(`/games/${code}/${name}`, { host_token }); }
    catch (e) { setMsg(e.message); }
  };
  if (!s) return <div className="wrap tv">{err || "טוען..."}</div>;
  const joinUrl = `${location.origin}${location.pathname}#/join/${code}`;
  return (
    <div className="wrap tv">
      {s.phase === "lobby" && (
        <>
          <div className="row">
            <div>
              <h1>הצטרפו למשחק</h1>
              <div className="big">קוד חדר:</div>
              <div className="code">{code}</div>
            </div>
            <div className="qr"><QRCodeSVG value={joinUrl} size={260} /></div>
          </div>
          <div className="card chips">
            <h2>משתתפים ({s.players.length})</h2>
            {s.players.map((p) => <span key={p.id} className="big">{p.name}</span>)}
          </div>
          <button disabled={s.players.length < 2} onClick={() => act("start")}>התחל משחק</button>
        </>
      )}
      {(s.phase === "playing" || s.phase === "reveal") && (
        <>
          <p>סיפור {s.current + 1} מתוך {s.total}</p>
          <h1 className="big">הסיפור של {s.story.name}</h1>
          <Statements story={s.story} />
          {s.phase === "playing" ? (
            <div className="row">
              <p className="big">הצביעו: {s.voted_count}/{s.voters_needed}</p>
              <button onClick={() => act("reveal")}>חשוף את השקר</button>
            </div>
          ) : (
            <div className="row">
              <p className="big">{s.story.name} שיטה {s.story.fooled} משתתפים</p>
              <button onClick={() => act("next")}>{s.current + 1 < s.total ? "לסיפור הבא" : "לתוצאות"}</button>
            </div>
          )}
        </>
      )}
      {s.phase === "finished" && <Results s={s} />}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}

/* ---------- Player (phone) ---------- */
function Player({ code }) {
  const key = `tl_player_${code}`;
  const [pid, setPid] = useState(sessionStorage.getItem(key) || "");
  const [s, err] = useGame(code, pid);
  const [name, setName] = useState("");
  const [sts, setSts] = useState(["", "", ""]);
  const [lie, setLie] = useState(null);
  const [picked, setPicked] = useState(null);
  const [msg, setMsg] = useState("");

  const join = async () => {
    try {
      const r = await api(`/games/${code}/join`, { name, statements: sts, lie_index: lie });
      sessionStorage.setItem(key, r.player_id);
      setPid(r.player_id);
    } catch (e) { setMsg(e.message); }
  };
  const vote = async (i) => {
    setPicked({ id: s.story.id, i });
    try { await api(`/games/${code}/vote`, { player_id: pid, target_id: s.story.id, guess: i }); }
    catch (e) { setMsg(e.message); }
  };

  if (!s) return <div className="wrap">{err || "טוען..."}</div>;

  if (!pid) {
    if (s.phase !== "lobby") return <div className="wrap"><h2>המשחק כבר התחיל</h2></div>;
    const ready = name.trim() && sts.every((t) => t.trim()) && lie !== null;
    return (
      <div className="wrap">
        <h1>הצטרפות לחדר {code}</h1>
        <input placeholder="השם שלך" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="card">
          <p>כתבו 3 משפטים על עצמכם, 2 אמיתיים ואחד שקרי, וסמנו את השקרי:</p>
          {sts.map((t, i) => (
            <div className="lieform" key={i}>
              <input placeholder={`משפט ${i + 1}`} maxLength={120} value={t}
                onChange={(e) => setSts(sts.map((x, j) => (j === i ? e.target.value : x)))} />
              <button className={lie === i ? "" : "alt"} onClick={() => setLie(i)}>
                {lie === i ? "✓ שקר" : "שקר?"}
              </button>
            </div>
          ))}
        </div>
        <button disabled={!ready} onClick={join}>שלח</button>
        {msg && <p className="err">{msg}</p>}
      </div>
    );
  }

  const mine = s.story && s.story.id === pid;
  const myPick = picked && s.story && picked.id === s.story.id ? picked.i : s.my_vote;
  return (
    <div className="wrap">
      {s.phase === "lobby" && <div className="card"><h2>נרשמת! ✅</h2><p>ממתינים שהמנחה יתחיל את המשחק...</p></div>}
      {(s.phase === "playing" || s.phase === "reveal") && (
        <>
          <p>סיפור {s.current + 1} מתוך {s.total}</p>
          <h2>הסיפור של {s.story.name}</h2>
          {mine ? (
            <div className="card">
              {s.phase === "playing" ? "זה הסיפור שלך. מחכים שהאחרים יצביעו 🤫"
                : `שיטית ${s.story.fooled} משתתפים!`}
            </div>
          ) : (
            <>
              <p>{s.phase === "playing" ? "איזה משפט שקרי?" : ""}</p>
              <Statements story={s.story} picked={myPick}
                onPick={s.phase === "playing" ? vote : null} />
              {s.phase === "reveal" && (
                <div className="card">{myPick === s.story.lie_index ? "צדקת! 🎯" : myPick === undefined || myPick === null ? "לא הצבעת" : "טעית 😅"}</div>
              )}
            </>
          )}
        </>
      )}
      {s.phase === "finished" && <Results s={s} />}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}

export default function App() {
  const h = useHash();
  if (h.startsWith("#/guess-host")) return <GuessHost />;
  if (h.startsWith("#/guess/")) return <GuessPlayer code={h.slice(8)} />;
  if (h.startsWith("#/story-host")) return <StoryHost />;
  if (h.startsWith("#/story/")) return <StoryPlayer code={h.slice(8)} />;
  if (h.startsWith("#/host")) return <Host />;
  if (h.startsWith("#/join/")) return <Player code={h.slice(7)} />;
  return <Home />;
}
