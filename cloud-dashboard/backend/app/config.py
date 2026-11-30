"""Configuration constants for the DFP-10 Cloud Backend & Dashboard."""

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BASE_DIR.parent
DATA_DIR = BASE_DIR / "data"
SEED_DB_PATH = DATA_DIR / "coldchain_dfp10.db"
FRONTEND_DIR = BASE_DIR / "frontend"
SHOWCASE_DIR = REPO_DIR / "project-showcase"

IS_VERCEL = bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))
if IS_VERCEL:
    DB_PATH = Path("/tmp/coldchain_dfp10.db")
else:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DB_PATH = SEED_DB_PATH

PROTO_MAGIC = 0xDF10
PROTO_VERSION = 1

MODE_NAMES = {
    0: "INIT",
    1: "FAST",
    2: "PRODUCT",
    3: "CHECK",
    4: "STANDBY",
}

TRANSPORT_NAMES = {
    0: "NONE",
    1: "UART_POGO",
    2: "BLE_GATT",
    3: "ESP_NOW",
    4: "LORA_433",
}

TAMPER_FLAGS = {
    0: "POD_UNDOCKED",
    1: "CRADLE_WALL_PRY",
    2: "SHOCK_IMPACT",
    3: "TILT_DROP",
    4: "TEMP_HIGH",
    5: "TEMP_LOW",
    6: "THERMOS_ANOMALY",
    7: "VOC_SPIKE",
    8: "SENSOR_FAULT",
    9: "CRYPTO_FAULT",
    10: "FLASH_WRAP",
    11: "WIRELESS_LINK",
}

# W25Q128 (16 MB NOR Flash -> 65,504 usable 256B record pages after 2 reserved sectors)
W25Q128_CAPACITY_SLOTS = 65504
