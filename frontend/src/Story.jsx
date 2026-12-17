import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

async function api(path, body) {
  const opts = body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined;
  const r = await fetch(`/api/story${path}`, opts);
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(typeof e.detail === "string" ? e.detail : "שגיאה");
  }
  return r.json();
}

export async function createStoryGame() {
  const g = await api("/games", {});
  localStorage.setItem("tl_story_host", JSON.stringify(g));
}

function usePoll(code, hostToken) {
  const [s, setS] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const q = hostToken ? `?host_token=${hostToken}` : "";
        const d = await api(`/games/${code}/state${q}`);
        if (alive) { setS(d); setErr(""); }
      } catch (e) {
        if (alive) setErr(e.message);
      }
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => { alive = false; clearInterval(t); };
  }, [code, hostToken]);
  return [s, err];
}

/* ---------- Host (TV) ---------- */
export function StoryHost() {
  const host = JSON.parse(localStorage.getItem("tl_story_host") || "null");
  if (!host) { location.hash = "#/"; return null; }
  return <StoryHostGame host={host} />;
}

function StoryHostGame({ host }) {
  const { code, host_token } = host;
  const [s, err] = usePoll(code, host_token);
  const [msg, setMsg] = useState("");
  const area = useRef(null);

  const finish = async () => {
    try { setMsg(""); await api(`/games/${code}/finish`, { host_token }); }
    catch (e) { setMsg(e.message); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s.text);
    } catch {
      area.current.select();           // fallback for non-https addresses
      document.execCommand("copy");
    }
    setMsg("הועתק ✅");
  };
  const download = () => {
    const blob = new Blob(["\ufeff" + s.text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "story-prompt.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!s) return <div className="wrap tv">{err || "טוען..."}</div>;
  const joinUrl = `${location.origin}${location.pathname}#/story/${code}`;

  return (
    <div className="wrap tv">
      {s.phase === "writing" && (
        <>
          <div className="row">
            <div>
              <h1>📖 משחק הסיפור</h1>
              <div className="big">קוד חדר:</div>
              <div className="code">{code}</div>
            </div>
            <div className="qr"><QRCodeSVG value={joinUrl} size={260} /></div>
          </div>
          <div className="card chips">
            <h2>שלחו משפטים ({s.names.length})</h2>
            {s.names.map((n) => <span key={n} className="big">{n} ✓</span>)}
          </div>
          <button disabled={!s.names.length} onClick={finish}>כולם סיימו – צור קובץ</button>
        </>
      )}
      {s.phase === "done" && (
        <>
          <h1>הקובץ מוכן 🎉</h1>
          <textarea ref={area} readOnly value={s.text || ""} rows={16}
            style={{ width: "100%", fontSize: "1.2rem", borderRadius: 12, padding: 14, direction: "rtl" }} />
          <div className="row">
            <button onClick={copy}>העתק</button>
            <button className="alt" onClick={download}>הורד כקובץ txt</button>
            <button className="alt" onClick={() => (location.hash = "#/")}>למסך הבית</button>
          </div>
        </>
      )}
      {msg && <p className="err">{msg}</p>}
    </div>
  );
}

/* ---------- Player (phone) ---------- */
export function StoryPlayer({ code }) {
  const key = `tl_story_sent_${code}`;
  const [sent, setSent] = useState(!!sessionStorage.getItem(key));
  const [s, err] = usePoll(code);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const box = useRef(null);

  // make the text box grow with its content
  useEffect(() => {
    const el = box.current;
    if (el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; }
  }, [text, sent, s]);

  const submit = async () => {
    try {
      await api(`/games/${code}/submit`, { name, text });
      sessionStorage.setItem(key, "1");
      setSent(true);
    } catch (e) { setMsg(e.message); }
  };

  if (!s) return <div className="wrap">{err || "טוען..."}</div>;

  if (!sent) {
    if (s.phase !== "writing") return <div className="wrap"><h2>הכתיבה כבר הסתיימה</h2></div>;
    const ready = name.trim() && text.trim();
    return (
      <div className="wrap">
        <h1>📖 משחק הסיפור – חדר {code}</h1>
        <input placeholder="השם שלך" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="card">
          <p>כתבו את הסיפור שלכם:</p>
          <textarea ref={box} className="grow" rows={3} maxLength={1000} value={text}
            placeholder="כתבו כאן..." onChange={(e) => setText(e.target.value)} />
        </div>
        <button disabled={!ready} onClick={submit}>שלח</button>
        {msg && <p className="err">{msg}</p>}
      </div>
    );
  }

  return (
    <div className="wrap">
      <div className="card">
        <h2>{s.phase === "done" ? "המנחה יצר את הסיפור 🎉" : "נשלח! ✅"}</h2>
        {s.phase !== "done" && <p>ממתינים שכולם יסיימו לכתוב...</p>}
      </div>
    </div>
  );
}
