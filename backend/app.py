import os
import json
import asyncio
import sqlite3
from datetime import datetime

import smtplib
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart

import zmq
import zmq.asyncio
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse

# ── Config ──────────────────────────────────────────────────────────
ZMQ_SENSOR_ADDR = os.getenv("ZMQ_SENSOR_ADDR", "tcp://sensor:5555")
DB_PATH = os.getenv("DB_PATH", "/data/readings.db")
MAX_DB_DAYS = 14          # keep 2 weeks of readings
MAX_CHART_POINTS = 2000   # max points sent to frontend

SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASS = os.getenv("SMTP_PASS", "")
ALERT_EMAIL_TO = os.getenv("ALERT_EMAIL_TO", "dano2229@proton.me")

app = FastAPI(title="Smart Kid Tracker API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── State ───────────────────────────────────────────────────────────
latest: dict = {}
ws_clients: set = set()

# ── SQLite helpers ──────────────────────────────────────────────────
def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS readings (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT    NOT NULL,
            temperature_c REAL,
            humidity_pct  REAL,
            light_lux     REAL
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_ts ON readings(timestamp)")
    conn.commit()
    conn.close()


def _save_reading(data: dict):
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "INSERT INTO readings (timestamp, temperature_c, humidity_pct, light_lux) VALUES (?,?,?,?)",
        (data["timestamp"], data.get("temperature_c"), data.get("humidity_pct"), data.get("light_lux")),
    )
    conn.commit()
    conn.close()


def _prune_old_readings():
    conn = sqlite3.connect(DB_PATH)
    conn.execute(f"DELETE FROM readings WHERE timestamp < datetime('now', '-{MAX_DB_DAYS} days')")
    conn.commit()
    conn.close()


def _get_history_downsampled() -> list:
    conn = sqlite3.connect(DB_PATH)
    total = conn.execute(
        f"SELECT COUNT(*) FROM readings WHERE timestamp >= datetime('now', '-{MAX_DB_DAYS} days')"
    ).fetchone()[0]

    if total == 0:
        conn.close()
        return []

    step = max(1, total // MAX_CHART_POINTS)

    rows = conn.execute(f"""
        SELECT timestamp, temperature_c, humidity_pct, light_lux
        FROM (
            SELECT timestamp, temperature_c, humidity_pct, light_lux,
                   (ROW_NUMBER() OVER (ORDER BY timestamp) - 1) AS rn
            FROM readings
            WHERE timestamp >= datetime('now', '-{MAX_DB_DAYS} days')
        )
        WHERE rn % {step} = 0
        ORDER BY timestamp
    """).fetchall()
    conn.close()

    return [
        {"timestamp": r[0], "temperature_c": r[1], "humidity_pct": r[2], "light_lux": r[3]}
        for r in rows
    ]


# ── Background tasks ────────────────────────────────────────────────
async def zmq_subscriber():
    global latest, ws_clients
    ctx = zmq.asyncio.Context()
    sub = ctx.socket(zmq.SUB)
    sub.connect(ZMQ_SENSOR_ADDR)
    sub.setsockopt(zmq.SUBSCRIBE, b"sensors")
    print(f"[KID-TRACKER] Subscribed to {ZMQ_SENSOR_ADDR}")
    loop = asyncio.get_event_loop()

    while True:
        try:
            topic, payload = await sub.recv_multipart()
            data = json.loads(payload.decode("utf-8"))
            latest = data

            await loop.run_in_executor(None, _save_reading, data)

            message = json.dumps(data)
            dead = set()
            for ws in ws_clients:
                try:
                    await ws.send_text(message)
                except Exception:
                    dead.add(ws)
            ws_clients -= dead

        except Exception as e:
            print(f"[KID-TRACKER] ZMQ error: {e}")
            await asyncio.sleep(1)


async def daily_prune():
    loop = asyncio.get_event_loop()
    while True:
        await asyncio.sleep(24 * 3600)
        await loop.run_in_executor(None, _prune_old_readings)
        print("[KID-TRACKER] Pruned readings older than 14 days")


@app.on_event("startup")
async def startup():
    init_db()
    asyncio.create_task(zmq_subscriber())
    asyncio.create_task(daily_prune())


# ── Root redirect to dashboard ───────────────────────────────────────
@app.get("/")
async def root(request: Request):
    host = request.headers.get("host", "localhost:8000").split(":")[0]
    return RedirectResponse(url=f"http://{host}:3333")


# ── REST endpoints ──────────────────────────────────────────────────
@app.get("/api/latest")
async def get_latest():
    return latest or {"message": "No data yet"}


@app.get("/api/history")
async def get_history():
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, _get_history_downsampled)


@app.get("/api/health")
async def health():
    conn = sqlite3.connect(DB_PATH)
    total = conn.execute("SELECT COUNT(*) FROM readings").fetchone()[0]
    conn.close()
    return {
        "status": "ok",
        "clients": len(ws_clients),
        "readings_stored": total,
    }


# ── Email alert endpoint ────────────────────────────────────────────
@app.post("/api/send-alert")
async def send_alert_email(request: Request):
    body = await request.json()
    alert_msgs = body.get("alerts", [])
    reading = body.get("reading", {})

    if not alert_msgs:
        return {"status": "error", "message": "No alerts to send"}
    if not SMTP_HOST or not SMTP_USER:
        return {"status": "error", "message": "SMTP not configured — set SMTP_HOST, SMTP_USER, SMTP_PASS in docker-compose.yml"}

    subject = f"Smart Kid Tracker — {len(alert_msgs)} Alert(s)"
    lines = ["The following alerts were triggered:", ""]
    for a in alert_msgs:
        lines.append(f"  • {a}")
    lines += [
        "",
        f"Temperature: {reading.get('temperature_c', 'N/A')}°C",
        f"Humidity:    {reading.get('humidity_pct', 'N/A')}%",
        f"Light:       {reading.get('light_lux', 'N/A')} lux",
        f"Timestamp:   {reading.get('timestamp', 'N/A')}",
    ]

    try:
        msg = MIMEMultipart()
        msg["From"] = SMTP_USER
        msg["To"] = ALERT_EMAIL_TO
        msg["Subject"] = subject
        msg.attach(MIMEText("\n".join(lines), "plain"))

        with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
            server.starttls()
            server.login(SMTP_USER, SMTP_PASS)
            server.send_message(msg)

        return {"status": "ok", "message": f"Alert sent to {ALERT_EMAIL_TO}"}
    except Exception as e:
        print(f"[KID-TRACKER] Email error: {e}")
        return {"status": "error", "message": str(e)}


# ── WebSocket endpoint ──────────────────────────────────────────────
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    ws_clients.add(ws)
    print(f"[WS] Client connected ({len(ws_clients)} total)")

    # Send 2-week history on connect so dashboard has data immediately
    try:
        loop = asyncio.get_event_loop()
        history = await loop.run_in_executor(None, _get_history_downsampled)
        await ws.send_text(json.dumps({"type": "history", "data": history}))
    except Exception:
        pass

    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_clients.discard(ws)
        print(f"[WS] Client disconnected ({len(ws_clients)} total)")
