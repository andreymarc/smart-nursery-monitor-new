# Smart Kid Monitor

Real-time temperature, humidity and light monitoring for baby rooms. Raspberry Pi + Enviro+ HAT, React dashboard, 3 Docker containers.

**[Landing Page](https://andreymarc.github.io/smart-nursery-monitor-new/)** · **[Demo Video](https://www.veed.io/view/0210935e-6e70-416f-9f9e-5e023bd87537?source=ai-studio&panel=share)** · **[Presentation](https://docs.google.com/presentation/d/1drkrQ38NPMh8pf-PtUCYfqOFo66xBPvW/edit?usp=sharing&ouid=115442176103936675037&rtpof=true&sd=true)**

## What is this?

A Raspberry Pi sits in the baby's room with a BME280 (temperature, humidity) and TSL2591 (light) sensor. Every 5 seconds it reads the sensors over I2C and pushes the data through ZMQ to a Python backend, which stores everything in SQLite and broadcasts to a React dashboard via WebSocket. If the temperature goes outside 20–26°C or humidity outside 40–60%, you get a warning on the dashboard and can send yourself an email alert through Gmail SMTP.

Tested in a real nursery. It works.

## Architecture

Three Docker containers orchestrated with docker-compose (v2.4):

```
BME280 + TSL2591 (I2C)
    → sensor/sensor_reader.py     ZMQ PUB :5555
    → backend/app.py              ZMQ SUB → SQLite + WebSocket broadcast
    → React Dashboard             WebSocket client → charts + alerts
    → Gmail SMTP                  on-demand email alerts
```

**sensor/** — Python script that reads I2C sensors on the Pi. Applies a -10°C offset to compensate for Pi self-heating. Publishes JSON readings via ZMQ PUB socket every 5 seconds. Runs privileged with access to `/dev/i2c-1`.

**backend/** — FastAPI server. Subscribes to sensor data via ZMQ, stores readings in SQLite (`/data/readings.db`), retains 14 days of history. Exposes REST endpoints (`/api/latest`, `/api/history`, `/api/health`, `/api/send-alert`) and a WebSocket at `/ws` that pushes live data and sends up to 2,000 downsampled historical points on connect. Port 8000.

**dashboard/** — React + Vite app served via nginx. Connects over WebSocket to the backend. Shows 3 stat panels (current value, min/max/avg, gauge bar, sparkline) and 3 time-series charts with threshold reference lines. Has a light/dark theme toggle, auto-reconnect on disconnect, and an alert popup with "Send to Email" button. Port 3333 on host.

## Running it

Raspberry Pi 3B+ or later, with BME280 and TSL2591 connected over I2C. Docker and Docker Compose installed.

```bash
git clone https://github.com/andreymarc/smart-nursery-monitor-new.git
cd smart-nursery-monitor-new
docker-compose up --build
```

Dashboard at `http://<pi-ip>:3333`

A Docker named volume (`nursery_data`) keeps the SQLite database alive across container restarts.

## Project structure

```
sensor/
  sensor_reader.py       — reads I2C sensors, publishes via ZMQ
  Dockerfile
  requirements.txt       — pyzmq, adafruit BME280/TSL2591, blinka, RPi.GPIO

backend/
  app.py                 — ZMQ subscriber + SQLite + REST API + WebSocket
  Dockerfile
  requirements.txt       — fastapi, uvicorn, pyzmq

dashboard/
  src/App.jsx            — main dashboard component
  src/index.css          — light/dark themes, grid layout
  Dockerfile             — multi-stage: node build → nginx serve
  vite.config.js

docker-compose.yml
docs/                    — GitHub Pages landing page
```

## Config

- Read interval: 5 seconds
- Temperature compensation: -10°C (Pi self-heating)
- Data retention: 14 days
- Chart points: up to 2,000 (downsampled)
- Safe ranges: 20–26°C temperature, 40–60% humidity
- SMTP: Gmail (smtp.gmail.com:587, App Password)

## What we learned

Docker Compose was the best decision — three services, one command, done. We originally had AWS IoT Core + DynamoDB in the plan but got hit with charges we didn't expect, so we ripped it out and went with local SQLite. Should have done that from the start.

ZMQ handled inter-container messaging without any issues. The I2C stuff with the sensors was the biggest time sink — getting reliable readings and figuring out the temperature offset took a lot of trial and error.

## Team

Alex F and Andrey M

Supervised by Dr. Lior Noy and Dr. Sofia Amdor — IoT course, Ono Academic College (2025–2026)
