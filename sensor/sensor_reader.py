import time
import json
import os
from datetime import datetime, timezone

import zmq
import board
import busio
import adafruit_bme280.basic as adafruit_bme280
import adafruit_tsl2591

# ── Config (from environment, with defaults) ────────────────────────
ZMQ_PUB_PORT = int(os.getenv("ZMQ_PUB_PORT", "5555"))
READ_INTERVAL = int(os.getenv("READ_INTERVAL", "5"))

# ── Sensor init ─────────────────────────────────────────────────────
i2c = busio.I2C(board.SCL, board.SDA)

bme280 = adafruit_bme280.Adafruit_BME280_I2C(i2c, address=0x76)
light = adafruit_tsl2591.TSL2591(i2c)

# ── ZMQ PUB socket ──────────────────────────────────────────────────
def create_publisher():
    ctx = zmq.Context()
    pub = ctx.socket(zmq.PUB)
    pub.bind(f"tcp://0.0.0.0:{ZMQ_PUB_PORT}")
    print(f"[ZMQ] Publishing on tcp://0.0.0.0:{ZMQ_PUB_PORT}")
    # Give subscribers time to connect
    time.sleep(1)
    return pub

# ── Read sensors and build JSON payload ─────────────────────────────
def read_sensors():
    temp = bme280.temperature - 10  # compensate for Pi heat
    hum = bme280.humidity
    lux = light.lux

    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "temperature_c": round(temp, 2),
        "humidity_pct": round(hum, 2),
        "light_lux": round(lux, 4),
    }

# ── Main loop ───────────────────────────────────────────────────────
def main():
    print("[SENSOR] Starting Smart Nursery sensor service...")
    pub = create_publisher()

    while True:
        try:
            data = read_sensors()
            json_bytes = json.dumps(data).encode("utf-8")
            pub.send_multipart([b"sensors", json_bytes])
            print(f"[SENSOR] Published: temp={data['temperature_c']}C "
                  f"hum={data['humidity_pct']}% lux={data['light_lux']}")
        except Exception as e:
            print(f"[SENSOR] Error: {e}")

        time.sleep(READ_INTERVAL)

if __name__ == "__main__":
    main()
