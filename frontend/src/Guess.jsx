import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

async function api(path, body) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined;
  const r = await fetch(`/api/guess${path}`, opts);
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(typeof e.detail === "string" ? e.detail : "שגיאה");
  }
  return r.json();
}

export async function createGuessGame(kind) {
  const g = await api("/games", { kind });
  localStorage.setItem("tl_guess_host", JSON.stringify(g));
}

const TEXTS = {
  who: {
    title: "🕵️ מי אני?",
    write: "כתבו את הדבר הכי מטורף שקרה לכם:",
    ask: "מי כתב את הסיפור?",
    min: 3,
  },
  figure: {
    title: "🏛️ מי היה האיש?",
    write: "תארו דמות היסטורית בלי לחשוף את שמה:",
    ask: "מי הדמות המתוארת? חפשו בוויקיפדיה ובחרו מהרשימה:",
    min: 2,
  },
};

function usePoll(code, playerId) {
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

function useAutoGrow(value) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; }
  }, [value]);
  return ref;
}

/* Story picture; a colourful placeholder is shown when no picture was found (or it fails to load) */
const EMOJIS = ["🎭", "🌟", "🚀", "🎲", "🦄", "🌈", "🎪", "🔮", "🎈", "🧩", "🎬", "🌍"];
function StoryPic({ src, seed }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (src && !failed) return <img className="pic" src={src} alt="" onError={() => setFailed(true)} />;
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <div className="pic pic-ph"
      style={{ background: `linear-gradient(135deg, hsl(${h},70%,45%), hsl(${(h + 60) % 360},70%,35%))` }}>
      {EMOJIS[h % EMOJIS.length]}
    </div>
  );
}

/* Search Hebrew Wikipedia and pick a title from the list */
function WikiPicker({ value, onPick }) {
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setOpts([]); return; }
    const t = setTimeout(async () => {
      try { setOpts((await api(`/wiki?q=${encodeURIComponent(q)}`)).titles); }
      catch { setOpts([]); }
    }, 400);
    return () => clearTimeout(t);
  }, [q]);

  if (value) {
    return (
      <div className="card">
        נבחר: <b>{value}</b>
        <button className="alt" onClick={() => onPick("")}>שנה</button>
      </div>
    );
  }
  return (
    <div>
      <input placeholder="חפשו בוויקיפדיה..." value={q} onChange={(e) => setQ(e.target.value)} />
      {opts.map((o) => (
        <button key={o} className="opt" onClick={() => { onPick(o); setQ(""); setOpts([]); }}>{o}</button>
      ))}
    </div>
  );
}

function Results({ s }) {
  return (
    <div>
      <div className="card">
        <h2>🏆 {s.winners.length > 1 ? "המנצחים" : "המנצח"}</h2>
        <p className="big">{s.winners.join(", ") || "אף אחד לא ניחש נכון"}</p>
      </div>
      <div className="card">
        <table>
          <thead><tr><th>שם</th><th>ניחושים נכונים</th></tr></thead>
          <tbody>
            {s.scores.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.points}</td></tr>)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Host (TV) ---------- */
export function GuessHost() {
  const host = JSON.parse(localStorage.getItem("tl_guess_host") || "null");
  if (!host) { location.hash = "#/"; return null; }
  return <HostGame host={host} />;
}

function HostGame({ host }) {
  const { code, host_token } = host;
  const [s, err] = usePoll(code);
  const [msg, setMsg] = useState("");
  const act = async (name) => {
    try { setMsg(""); await api(`/games/${code}/${name}`, { host_token }); }
    catch (e) { setMsg(e.message); }
  };
  if (!s) return <div className="wrap tv">{err || "טוען..."}</div>;
  const T = TEXTS[s.kind];
  const joinUrl = `${location.origin}${location.pathname}#/guess/${code}`;
  const st = s.story;

  return (
    <div className="wrap tv">
      {s.phase === "lobby" && (
        <>
          <div className="row">
            <div>
              <h1>{T.title}</h1>
              <div className="big">קוד חדר:</div>
              <div className="code">{code}</div>
            </div>
            <div className="qr"><QRCodeSVG value={joinUrl} size={260} /></div>
          </div>
          <div className="card chips">
            <h2>משתתפים ({s.names.length})</h2>
            {s.names.map((n) => <span key={n} className="big">{n} ✓</span>)}
          </div>
          <button disabled={s.names.length < T.min} onClick={() => act("start")}>
            {s.names.length < T.min ? `צריך לפחות ${T.min} משתתפים` : "התחל משחק"}
          </button>
        </>
      )}
      {(s.phase === "playing" || s.phase === "reveal") && (
        <>
          <p>{T.title} · סיפור {s.current + 1} מתוך {s.total}</p>
          <div className="card big">{st.text}</div>
          <StoryPic src={st.image} seed={st.text} />
          {s.phase === "playing" ? (
            <div className="row">
              <p className="big">{T.ask.split("?")[0]}? ניחושים: {s.voted_count}/{s.voters_needed}</p>
              <button onClick={() => act("reveal")}>חשוף את התשובה</button>
            </div>
          ) : (
            <>
              <div className="card big">
                {s.kind === "figure" ? `🏛️ הדמות: ${st.answer} (כתב/ה: ${st.author})` : `✍️ הסיפור של: ${st.author}`}
              </div>
              <p className="big">
                {st.correct_names.length ? `ניחשו נכון: ${st.correct_names.join(", ")}` : "אף אחד לא ניחש נכון"}
              </p>
              <button onClick={() => act("next")}>{s.current + 1 < s.total ? "לסיפור הבא" : "לתוצאות"}</button>
            </>
          )}
        </>
      )}
      {s.phase === "finished" && <Results s={s} />}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}

/* ---------- Player (phone) ---------- */
export function GuessPlayer({ code }) {
  const key = `tl_guess_${code}`;
  const [pid, setPid] = useState(sessionStorage.getItem(key) || "");
  const [s, err] = usePoll(code, pid);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState("");
  const [pick, setPick] = useState(null);
  const [msg, setMsg] = useState("");
  const box = useAutoGrow(text);

  const join = async () => {
    try {
      const r = await api(`/games/${code}/join`, { name, text, answer });
      sessionStorage.setItem(key, r.player_id);
      setPid(r.player_id);
    } catch (e) { setMsg(e.message); }
  };
  const vote = async (v) => {
    setPick({ n: s.current, v });
    if (!v) return;
    try { await api(`/games/${code}/vote`, { player_id: pid, guess: v }); setMsg(""); }
    catch (e) { setMsg(e.message); }
  };

  if (!s) return <div className="wrap">{err || "טוען..."}</div>;
  const T = TEXTS[s.kind];

  if (!pid) {
    if (s.phase !== "lobby") return <div className="wrap"><h2>המשחק כבר התחיל</h2></div>;
    const ready = name.trim() && text.trim() && (s.kind === "who" || answer);
    return (
      <div className="wrap">
        <h1>{T.title}</h1>
        <input placeholder="השם שלך" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="card">
          <p>{T.write}</p>
          <textarea ref={box} className="grow" rows={3} maxLength={1000} value={text}
            placeholder="כתבו כאן..." onChange={(e) => setText(e.target.value)} />
        </div>
        {s.kind === "figure" && (
          <div className="card">
            <p>מי הדמות? (רק המנחה והמשחק יראו את זה בסוף)</p>
            <WikiPicker value={answer} onPick={setAnswer} />
          </div>
        )}
        <button disabled={!ready} onClick={join}>שלח</button>
        {msg && <p className="err">{msg}</p>}
      </div>
    );
  }

  const st = s.story;
  const myPick = pick && pick.n === s.current ? pick.v : s.my_vote;
  return (
    <div className="wrap">
      {s.phase === "lobby" && <div className="card"><h2>נרשמת! ✅</h2><p>ממתינים שהמנחה יתחיל את המשחק...</p></div>}
      {(s.phase === "playing" || s.phase === "reveal") && (
        <>
          <p>סיפור {s.current + 1} מתוך {s.total}</p>
          <div className="card">{st.text}</div>
          {st.mine ? (
            <div className="card">
              {s.phase === "playing" ? "זה הסיפור שלך. מחכים שהאחרים ינחשו 🤫"
                : `ניחשו נכון: ${st.correct_names.length ? st.correct_names.join(", ") : "אף אחד"}`}
            </div>
          ) : s.phase === "playing" ? (
            <>
              <h2>{T.ask}</h2>
              {s.kind === "who" ? (
                s.options.map((o) => (
                  <button key={o.id} className={"opt" + (myPick === o.id ? " sel" : "")} onClick={() => vote(o.id)}>
                    {o.name}
                  </button>
                ))
              ) : (
                <WikiPicker value={myPick} onPick={vote} />
              )}
            </>
          ) : (
            <div className="card">
              {s.kind === "figure" ? `הדמות: ${st.answer}` : `הסיפור של: ${st.author}`}
              <p>{s.my_correct === true ? "צדקת! 🎯" : s.my_correct === false ? "טעית 😅" : "לא ניחשת"}</p>
            </div>
          )}
        </>
      )}
      {s.phase === "finished" && <Results s={s} />}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}
