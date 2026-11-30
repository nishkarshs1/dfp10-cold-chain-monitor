# DFP-10 Cold Chain Monitoring Cloud Backend & Dashboard

Web application for the **Adaptive and Secure Cold Chain Monitoring System (Group: DFP-10)** aligned strictly to the finalized 3-subsystem hardware BOM:

1. **Detachable Sensor Pod (`ESP32-S3-WROOM-1-N8`)**: `SHT31`, `SGP40` (VOC Gas Index), `MLX90614ESF` (35° FOV surface IR), `ADXL345`, `ATECC608C` (ECDSA-P256 + SHA-256 chain), `W25Q128` (16 MB NOR ring buffer), `ER14505 + TPS63020 + 5.5 V Supercap`, `+5 V` pogo dock rail, `D1–D4` light-pipe LEDs, `UART` + `BLE/ESP-NOW`.
2. **Stationary Universal Docking Cradle**: 4-pin gold pogo pins (`+5V/GND/TX/RX`), `Omron D2F-01L` rear wall-contact anti-tamper plunger, mechanical hinged retaining flap.
3. **In-Cab Telematics Gateway (`ESP32-WROOM-32D`)**: Pogo UART bridge, `BLE/ESP-NOW`, `SX1262/SX1278` (433 MHz LoRa), `A7672S/SIM7080G` cellular + active GPS, `85 dB` piezo buzzer, RGB cab LED.

*(Excluded/removed components are omitted by design: no E-Paper, no PN532 NFC, no solenoid latch, no MG90S servo/switches, no TMP117/DS3231/SD card.)*

## Quick Start

```bash
python cloud-dashboard/run_dashboard.py
```

Open **http://127.0.0.1:8000** in any desktop or mobile browser.

## Key Capabilities

- **3-Subsystem Digital Twin:** Real-time visualization of Pod `D1–D4` LEDs, cradle `D2F-01L` plunger & pogo continuity, and Gateway `85 dB` piezo buzzer / RGB status / cellular & GPS fix.
- **Cryptographic Verification:** Pure-Python NIST P-256 (`secp256r1`) ECDSA signature verification and SHA-256 `prev_hash` ledger audit matching `ATECC608C` raw 64-byte `r||s` signatures and 142-byte / 184-byte binary packets.
- **Interactive Evaluator Scenarios:** One-click simulation for thermal excursion (`PRODUCT -> FAST` escalation), thermos fraud (`SHT31` vs `MLX90614` delta), `SGP40` VOC spoilage spike, `ADXL345` impact, Pod undock + `W25Q128` flash replay sync, `D2F-01L` wall pry, and forged-packet attack detection.
- **REST + WebSocket API:** Full OpenAPI docs at `http://127.0.0.1:8000/docs`, binary ingest at `POST /api/ingest/binary`, JSON ingest at `POST /api/ingest/telemetry`, CSV export at `/api/export/{pod_id}.csv`, and live updates at `WS /ws/live`.
