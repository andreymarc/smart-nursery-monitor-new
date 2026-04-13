import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  ReferenceLine, Area, AreaChart,
} from "recharts";

const WS_URL = `ws://${window.location.hostname}:8000/ws`;

const TEMP_HIGH = 26;
const TEMP_LOW = 20;
const HUM_HIGH = 60;
const HUM_LOW = 40;
const LUX_DARK = 5;

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const diffMs = Date.now() - d.getTime();
  if (diffMs > 24 * 3600 * 1000) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
           d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function stats(arr, key) {
  const vals = arr.map((d) => d[key]).filter((v) => v != null);
  if (!vals.length) return { min: 0, max: 0, avg: 0, current: 0 };
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { min: +min.toFixed(2), max: +max.toFixed(2), avg: +avg.toFixed(2), current: +vals[vals.length - 1].toFixed(2) };
}

function clamp(v, lo, hi) {
  return Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
}

function getAlerts(d) {
  const a = [];
  if (d.temperature_c > TEMP_HIGH) a.push({ type: "temp_high", msg: `Temperature is ${d.temperature_c}°C — above ${TEMP_HIGH}°C` });
  if (d.temperature_c < TEMP_LOW) a.push({ type: "temp_low", msg: `Temperature is ${d.temperature_c}°C — below ${TEMP_LOW}°C` });
  if (d.humidity_pct > HUM_HIGH) a.push({ type: "hum_high", msg: `Humidity is ${d.humidity_pct}% — above ${HUM_HIGH}%` });
  if (d.humidity_pct < HUM_LOW) a.push({ type: "hum_low", msg: `Humidity is ${d.humidity_pct}% — below ${HUM_LOW}%` });
  return a;
}

const tipStyle = {
  contentStyle: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 4, fontSize: 12, color: "var(--text)" },
  labelStyle: { color: "var(--text-secondary)", fontSize: 11 },
};

export default function App() {
  const [data, setData] = useState([]);
  const [connected, setConnected] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem("theme") || "light");
  const [popupOpen, setPopupOpen] = useState(false);
  const [dismissedTypes, setDismissedTypes] = useState(new Set());
  const [emailSending, setEmailSending] = useState(false);
  const [emailStatus, setEmailStatus] = useState(null);
  const ws = useRef(null);

  const latest = data.length ? data[data.length - 1] : null;
  const alerts = latest ? getAlerts(latest) : [];
  const hasNewAlerts = alerts.some((a) => !dismissedTypes.has(a.type));
  const hasDismissed = dismissedTypes.size > 0;

  useEffect(() => {
    if (alerts.length === 0) {
      setDismissedTypes(new Set());
      setPopupOpen(false);
    }
  }, [alerts.length]);

  useEffect(() => {
    if (!hasNewAlerts || popupOpen) return;
    const delay = hasDismissed ? 5000 : 0;
    const timer = setTimeout(() => setPopupOpen(true), delay);
    return () => clearTimeout(timer);
  }, [hasNewAlerts, popupOpen, hasDismissed]);

  // Apply theme
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("theme", theme);
  }, [theme]);

  const chart = useMemo(() => data.map((d) => ({ ...d, t: fmtTime(d.timestamp) })), [data]);

  const tempS = useMemo(() => stats(data, "temperature_c"), [data]);
  const humS = useMemo(() => stats(data, "humidity_pct"), [data]);
  const luxS = useMemo(() => stats(data, "light_lux"), [data]);

  const connect = useCallback(() => {
    const s = new WebSocket(WS_URL);
    ws.current = s;
    s.onopen = () => setConnected(true);
    s.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "history" && Array.isArray(msg.data)) {
        setData(msg.data);
      } else if (msg.timestamp) {
        setData((p) => [...p, msg]);
      }
    };
    s.onclose = () => { setConnected(false); setTimeout(connect, 3000); };
    s.onerror = () => s.close();
  }, []);

  useEffect(() => { connect(); return () => ws.current?.close(); }, [connect]);

  function toggleTheme() {
    setTheme((t) => (t === "light" ? "dark" : "light"));
  }

  function dismissPopup() {
    setPopupOpen(false);
    setEmailStatus(null);
    setDismissedTypes(new Set(alerts.map((a) => a.type)));
  }

  async function sendAlertEmail() {
    setEmailSending(true);
    setEmailStatus(null);
    try {
      const res = await fetch(`http://${window.location.hostname}:8000/api/send-alert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alerts: alerts.map((a) => a.msg), reading: latest }),
      });
      const result = await res.json();
      setEmailStatus(result.status === "ok" ? "sent" : result.message || "error");
    } catch {
      setEmailStatus("Failed to connect to server");
    }
    setEmailSending(false);
  }

  /* ── Stat Panel ─────────────────────────────────────────────────── */
  function StatPanel({ title, value, unit, s, lo, hi, color, dangerLo, dangerHi }) {
    let state = "ok";
    if (dangerHi != null && value > dangerHi) state = "danger";
    else if (dangerLo != null && value < dangerLo) state = "danger";
    else if (dangerHi != null && value > dangerHi - 1.5) state = "warn";
    else if (dangerLo != null && value < dangerLo + 1.5) state = "warn";

    const sparkData = data.slice(-30).map((d, i) => ({ i, v: d[s?.key] }));

    return (
      <div className={`panel ${state} span-4`}>
        <div className="panel-header">
          <span className="panel-title">{title}</span>
        </div>
        <div className="panel-body">
          <div className="stat-value">{value ?? "—"}<span className="stat-unit">{unit}</span></div>
          {s && (
            <div className="stat-row">
              <span className="stat-mini">Min <b>{s.min}</b></span>
              <span className="stat-mini">Max <b>{s.max}</b></span>
              <span className="stat-mini">Avg <b>{s.avg}</b></span>
            </div>
          )}
          {lo != null && hi != null && (
            <div className="gauge-bar-container">
              <div className="gauge-bar-labels"><span>{lo}</span><span>{hi}</span></div>
              <div className="gauge-bar">
                <div className="gauge-fill" style={{
                  width: `${clamp(value, lo, hi)}%`,
                  background: state === "danger" ? "#ef5350" : state === "warn" ? "#ffa726" : color || "#4caf50",
                }} />
              </div>
            </div>
          )}
          {sparkData.length > 2 && (
            <div className="stat-spark">
              <ResponsiveContainer width="100%" height={30}>
                <AreaChart data={sparkData}>
                  <Area type="monotone" dataKey="v" stroke={color || "#4caf50"} fill={color || "#4caf50"} fillOpacity={0.1} strokeWidth={1} dot={false} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ── Chart Panel ────────────────────────────────────────────────── */
  function ChartPanel({ title, dataKey, color, unit, s, thresholds, span }) {
    return (
      <div className={`panel ${span || "span-6"}`}>
        <div className="panel-header">
          <span className="panel-title">{title}</span>
          {s && (
            <div className="chart-stats">
              <span>Min <b>{s.min}</b></span>
              <span>Max <b>{s.max}</b></span>
              <span>Avg <b>{s.avg}</b></span>
              <span>Current <b>{s.current}</b></span>
            </div>
          )}
        </div>
        <div className="panel-chart">
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={chart}>
              <XAxis dataKey="t" tick={{ fill: "var(--text-muted)", fontSize: 10 }} interval="preserveStartEnd" />
              <YAxis tick={{ fill: "var(--text-muted)", fontSize: 10 }} domain={["auto", "auto"]} />
              <Tooltip {...tipStyle} formatter={(v) => [`${v} ${unit}`, title]} />
              {thresholds?.map((th, i) => (
                <ReferenceLine key={i} y={th.y} stroke={th.color || "#ef5350"} strokeDasharray="4 3" strokeWidth={1} label={{ value: th.label, fill: th.color || "#ef5350", fontSize: 10, position: "right" }} />
              ))}
              <Line type="monotone" dataKey={dataKey} stroke={color} strokeWidth={1.5} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  /* ── Popup Warning ──────────────────────────────────────────────── */
  function WarningPopup() {
    if (!popupOpen || alerts.length === 0) return null;
    return (
      <div className="popup-overlay" onClick={dismissPopup}>
        <div className="popup" onClick={(e) => e.stopPropagation()}>
          <div className="popup-header">
            <h2>Warning — {alerts.length} Alert{alerts.length > 1 ? "s" : ""}</h2>
            <button className="popup-close" onClick={dismissPopup}>x</button>
          </div>
          <div className="popup-body">
            {alerts.map((a, i) => (
              <div key={i} className="popup-alert">{a.msg}</div>
            ))}
          </div>
          <div className="popup-footer">
            <button className="popup-email" onClick={sendAlertEmail} disabled={emailSending}>
              {emailSending ? "Sending..." : "Send to Email"}
            </button>
            {emailStatus && (
              <span className={`email-status ${emailStatus === "sent" ? "ok" : "err"}`}>
                {emailStatus === "sent" ? "Email sent!" : emailStatus}
              </span>
            )}
            <button className="popup-dismiss" onClick={dismissPopup}>Dismiss</button>
          </div>
        </div>
      </div>
    );
  }

  /* ── Render ─────────────────────────────────────────────────────── */
  return (
    <>
      <WarningPopup />

      <div className="topbar">
        <div className="topbar-left">
          <h1>Smart Kid Tracker</h1>
          <span className={`topbar-badge ${connected ? "" : "off"}`}>
            {connected ? "LIVE" : "OFFLINE"}
          </span>
        </div>
        <div className="topbar-right">
          {latest && <span>Last update: {fmtTime(latest.timestamp)}</span>}
          <span>Readings: {data.length}</span>
          <span>Interval: 5s</span>
          <button className="theme-btn" onClick={toggleTheme}>
            {theme === "light" ? "Dark" : "Light"}
          </button>
        </div>
      </div>

      {alerts.length > 0 && (
        <div className="alerts-strip" onClick={() => setPopupOpen(true)}>
          {alerts.map((a, i) => <span key={i} className="alert-item">! {a.msg}</span>)}
        </div>
      )}

      {!latest ? (
        <div className="grid">
          <div className="empty">
            <p>No data yet</p>
            <p>Waiting for sensor readings...</p>
          </div>
        </div>
      ) : (
        <div className="grid">
          <StatPanel title="Temperature / טמפרטורה" value={latest.temperature_c} unit="°C"
            s={{ ...tempS, key: "temperature_c" }} lo={TEMP_LOW} hi={TEMP_HIGH}
            color="#e57373" dangerLo={TEMP_LOW} dangerHi={TEMP_HIGH} />

          <StatPanel title="Humidity / לחות" value={latest.humidity_pct} unit="%"
            s={{ ...humS, key: "humidity_pct" }} lo={HUM_LOW} hi={HUM_HIGH}
            color="#64b5f6" dangerLo={HUM_LOW} dangerHi={HUM_HIGH} />

          <StatPanel title="Light / אור" value={latest.light_lux} unit="lux"
            s={{ ...luxS, key: "light_lux" }} lo={0} hi={500}
            color="#ffb74d" />

          <ChartPanel title="Temperature / טמפרטורה" dataKey="temperature_c" color="#e57373" unit="°C"
            s={tempS} span="span-4" thresholds={[
              { y: TEMP_HIGH, label: `${TEMP_HIGH}°C`, color: "#ef5350" },
              { y: TEMP_LOW, label: `${TEMP_LOW}°C`, color: "#42a5f5" },
            ]} />

          <ChartPanel title="Humidity / לחות" dataKey="humidity_pct" color="#64b5f6" unit="%"
            s={humS} span="span-4" thresholds={[
              { y: HUM_HIGH, label: `${HUM_HIGH}%`, color: "#ef5350" },
              { y: HUM_LOW, label: `${HUM_LOW}%`, color: "#42a5f5" },
            ]} />

          <ChartPanel title="Light / אור" dataKey="light_lux" color="#ffb74d" unit="lux"
            s={luxS} span="span-4" />
        </div>
      )}
    </>
  );
}
