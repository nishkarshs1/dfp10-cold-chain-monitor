"""FastAPI Application for DFP-10 Adaptive & Secure Cold Chain Monitoring System."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import shutil
from typing import Any

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .config import DB_PATH, FRONTEND_DIR, IS_VERCEL, SEED_DB_PATH, SHOWCASE_DIR, W25Q128_CAPACITY_SLOTS
from .database import db_session, init_db, row_to_dict
from .models import (
    BinaryIngestRequest,
    CommandCreateRequest,
    JsonTelemetryIngestRequest,
    PodCreateRequest,
    SimScenarioRequest,
    ThresholdUpdateRequest,
)
from .simulator import (
    CORRIDOR_WAYPOINTS,
    run_scenario,
    seed_demo_data_if_empty,
    set_sim_mode,
    step_simulation,
)
from .telemetry_service import (
    export_pod_csv,
    ingest_binary_frame,
    ingest_json_telemetry,
    issue_command,
    register_pod,
    update_pod_thresholds,
    verify_pod_ledger,
)


class ConnectionManager:
    def __init__(self) -> None:
        self.active: list[WebSocket] = []
        self.sse_queues: list[asyncio.Queue[str]] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.active.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        if ws in self.active:
            self.active.remove(ws)

    def subscribe_sse(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=64)
        self.sse_queues.append(q)
        return q

    def unsubscribe_sse(self, q: asyncio.Queue[str]) -> None:
        if q in self.sse_queues:
            self.sse_queues.remove(q)

    async def broadcast(self, message: dict[str, Any]) -> None:
        import json

        payload_str = json.dumps(message)
        for q in list(self.sse_queues):
            try:
                if q.full():
                    q.get_nowait()
                q.put_nowait(payload_str)
            except Exception:
                self.unsubscribe_sse(q)

        stale: list[WebSocket] = []
        for ws in self.active:
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self.disconnect(ws)


ws_manager = ConnectionManager()


def ensure_db_ready() -> None:
    if IS_VERCEL and not DB_PATH.exists() and SEED_DB_PATH.exists():
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(SEED_DB_PATH, DB_PATH)
    init_db(DB_PATH)
    seed_demo_data_if_empty(DB_PATH)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_db_ready()
    yield


ensure_db_ready()


app = FastAPI(
    title="DFP-10 Adaptive & Secure Cold Chain Monitoring API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    with db_session(DB_PATH) as conn:
        pod_cnt = conn.execute("SELECT COUNT(*) FROM pods").fetchone()[0]
        rec_cnt = conn.execute("SELECT COUNT(*) FROM telemetry_records").fetchone()[0]
        evt_cnt = conn.execute("SELECT COUNT(*) FROM tamper_events WHERE acknowledged = 0").fetchone()[0]
    return {
        "status": "ok",
        "project": "DFP-10 Cold Chain Guard",
        "pods_registered": pod_cnt,
        "telemetry_records": rec_cnt,
        "unacked_alerts": evt_cnt,
        "live_clients": len(ws_manager.active) + len(ws_manager.sse_queues),
    }


@app.get("/api/overview")
def get_overview() -> dict[str, Any]:
    with db_session(DB_PATH) as conn:
        pods = [dict(r) for r in conn.execute("SELECT * FROM pods ORDER BY pod_id ASC").fetchall()]
        total_records = conn.execute("SELECT COUNT(*) FROM telemetry_records").fetchone()[0]
        verified_records = conn.execute(
            "SELECT COUNT(*) FROM telemetry_records WHERE sig_verified = 1 AND chain_ok = 1"
        ).fetchone()[0]
        compliant_records = conn.execute(
            """
            SELECT COUNT(*) FROM telemetry_records t
            JOIN pods p ON t.pod_id = p.pod_id
            WHERE t.amb_temp_c BETWEEN p.temp_min_c AND p.temp_max_c
              AND t.ir_obj_temp_c BETWEEN p.temp_min_c AND p.temp_max_c
            """
        ).fetchone()[0]
        active_alerts = conn.execute(
            "SELECT COUNT(*) FROM tamper_events WHERE acknowledged = 0 AND severity != 'INFO'"
        ).fetchone()[0]

        pod_summaries = []
        for p in pods:
            p.pop("sim_privkey_hex", None)
            latest_row = conn.execute(
                "SELECT * FROM telemetry_records WHERE pod_id = ? ORDER BY seq DESC, id DESC LIMIT 1",
                (p["pod_id"],),
            ).fetchone()
            latest = row_to_dict(latest_row)
            pod_count = conn.execute(
                "SELECT COUNT(*) FROM telemetry_records WHERE pod_id = ?", (p["pod_id"],)
            ).fetchone()[0]
            p["latest"] = latest
            p["record_count"] = pod_count
            p["w25q128_used_pct"] = round((pod_count / W25Q128_CAPACITY_SLOTS) * 100.0, 3)
            pod_summaries.append(p)

    compliance_pct = round((compliant_records / total_records) * 100.0, 1) if total_records else 100.0
    crypto_pct = round((verified_records / total_records) * 100.0, 1) if total_records else 100.0

    return {
        "kpis": {
            "total_pods": len(pod_summaries),
            "total_records": total_records,
            "verified_records": verified_records,
            "crypto_integrity_pct": crypto_pct,
            "thermal_compliance_pct": compliance_pct,
            "active_alerts": active_alerts,
        },
        "pods": pod_summaries,
        "corridor_waypoints": [
            {"lat": lat, "lon": lon, "label": lbl} for lat, lon, lbl in CORRIDOR_WAYPOINTS
        ],
    }


@app.get("/api/pods")
def list_pods() -> list[dict[str, Any]]:
    with db_session(DB_PATH) as conn:
        rows = conn.execute("SELECT * FROM pods ORDER BY pod_id ASC").fetchall()
    res = []
    for r in rows:
        d = dict(r)
        d.pop("sim_privkey_hex", None)
        res.append(d)
    return res


@app.post("/api/pods", status_code=201)
def create_pod(req: PodCreateRequest) -> dict[str, Any]:
    return register_pod(req, db_path=DB_PATH)


@app.put("/api/pods/{pod_id}/thresholds")
def put_thresholds(pod_id: str, req: ThresholdUpdateRequest) -> dict[str, Any]:
    updated = update_pod_thresholds(pod_id, req, db_path=DB_PATH)
    if updated is None:
        raise HTTPException(status_code=404, detail="Pod not found")
    return updated


@app.post("/api/ingest/binary")
async def post_binary_ingest(req: BinaryIngestRequest) -> dict[str, Any]:
    try:
        res = ingest_binary_frame(req, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await ws_manager.broadcast({"type": "telemetry", "data": res})
    return res


@app.post("/api/ingest/telemetry")
async def post_json_ingest(req: JsonTelemetryIngestRequest) -> dict[str, Any]:
    try:
        res = ingest_json_telemetry(req, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await ws_manager.broadcast({"type": "telemetry", "data": res})
    return res


@app.get("/api/pods/{pod_id}/telemetry")
def get_pod_telemetry(pod_id: str, limit: int = Query(default=80, ge=1, le=500)) -> list[dict[str, Any]]:
    with db_session(DB_PATH) as conn:
        rows = conn.execute(
            """
            SELECT * FROM telemetry_records
            WHERE pod_id = ?
            ORDER BY seq DESC, id DESC
            LIMIT ?
            """,
            (pod_id, limit),
        ).fetchall()
    items = [row_to_dict(r) for r in reversed(rows)]
    return [i for i in items if i is not None]


@app.get("/api/pods/{pod_id}/audit-chain")
def get_audit_chain(pod_id: str, limit: int = Query(default=40, ge=1, le=200)) -> dict[str, Any]:
    with db_session(db_path=DB_PATH) as conn:
        pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod_id,)).fetchone()
        if pod_row is None:
            raise HTTPException(status_code=404, detail="Pod not found")
        rows = conn.execute(
            """
            SELECT id, pod_id, seq, timestamp_s, mode, transport, source,
                   amb_temp_c, ir_obj_temp_c, voc_index,
                   prev_hash_hex, record_digest_hex, atca_sig_hex,
                   crc_ok, sig_verified, chain_ok, raw_frame_hex
            FROM telemetry_records
            WHERE pod_id = ?
            ORDER BY seq DESC, id DESC
            LIMIT ?
            """,
            (pod_id, limit),
        ).fetchall()
    summary = verify_pod_ledger(pod_id, db_path=DB_PATH)
    return {
        "summary": summary,
        "pubkey_xy_hex": pod_row["pubkey_xy_hex"],
        "atecc608c_serial_hex": pod_row["atecc608c_serial_hex"],
        "records": [dict(r) for r in rows],
    }


@app.post("/api/pods/{pod_id}/verify-chain")
def post_verify_chain(pod_id: str) -> dict[str, Any]:
    try:
        return verify_pod_ledger(pod_id, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/events")
def list_events(
    pod_id: str | None = None,
    severity: str | None = None,
    limit: int = Query(default=60, ge=1, le=300),
) -> list[dict[str, Any]]:
    clauses = []
    params: list[Any] = []
    if pod_id:
        clauses.append("pod_id = ?")
        params.append(pod_id)
    if severity:
        clauses.append("severity = ?")
        params.append(severity.upper())

    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params.append(limit)
    with db_session(DB_PATH) as conn:
        rows = conn.execute(
            f"SELECT * FROM tamper_events {where_sql} ORDER BY timestamp_s DESC, id DESC LIMIT ?",
            params,
        ).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/events/{event_id}/acknowledge")
async def ack_event(event_id: int) -> dict[str, Any]:
    import time

    with db_session(DB_PATH) as conn:
        cur = conn.execute(
            "UPDATE tamper_events SET acknowledged = 1, acked_at = ? WHERE id = ?",
            (int(time.time()), event_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Event not found")
        row = conn.execute("SELECT * FROM tamper_events WHERE id = ?", (event_id,)).fetchone()
    res = dict(row)
    await ws_manager.broadcast({"type": "event_acked", "data": res})
    return res


@app.get("/api/pods/{pod_id}/commands")
def get_commands(pod_id: str, limit: int = Query(default=25, ge=1, le=100)) -> list[dict[str, Any]]:
    with db_session(DB_PATH) as conn:
        rows = conn.execute(
            "SELECT * FROM commands WHERE pod_id = ? ORDER BY id DESC LIMIT ?",
            (pod_id, limit),
        ).fetchall()
    items = [row_to_dict(r) for r in rows]
    return [i for i in items if i is not None]


@app.post("/api/pods/{pod_id}/commands")
async def post_command(pod_id: str, req: CommandCreateRequest) -> dict[str, Any]:
    try:
        cmd = issue_command(pod_id, req, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if req.cmd_type == "SET_MODE" and req.mode:
        set_sim_mode(pod_id, req.mode)
        # Emit an immediate telemetry sample reflecting the new mode & D1-D4 LED state
        res = step_simulation(pod_id, db_path=DB_PATH)
        await ws_manager.broadcast({"type": "telemetry", "data": res})
    elif req.cmd_type == "REQ_FLASH_REPLAY":
        res = run_scenario(pod_id, "REDOCK_FLASH_REPLAY", db_path=DB_PATH)
        await ws_manager.broadcast({"type": "telemetry", "data": res})
    elif req.cmd_type == "CLEAR_ALERTS":
        res = run_scenario(pod_id, "RECOVER_NORMAL", db_path=DB_PATH)
        await ws_manager.broadcast({"type": "telemetry", "data": res})

    await ws_manager.broadcast({"type": "command", "data": cmd})
    return cmd


@app.post("/api/sim/step/{pod_id}")
async def post_sim_step(pod_id: str) -> dict[str, Any]:
    try:
        res = step_simulation(pod_id, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    await ws_manager.broadcast({"type": "telemetry", "data": res})
    return res


@app.post("/api/sim/scenario")
async def post_sim_scenario(req: SimScenarioRequest) -> dict[str, Any]:
    try:
        res = run_scenario(req.pod_id, req.scenario, db_path=DB_PATH)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await ws_manager.broadcast({"type": "telemetry", "data": res})
    return res


@app.get("/api/export/{pod_id}.csv")
def get_export_csv(pod_id: str) -> PlainTextResponse:
    csv_text = export_pod_csv(pod_id, db_path=DB_PATH)
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{pod_id}_coldchain_audit.csv"'},
    )


@app.get("/api/stream")
async def sse_stream() -> StreamingResponse:
    if IS_VERCEL:
        async def serverless_ping():
            yield 'data: {"type":"connected","serverless":true}\n\n'

        return StreamingResponse(
            serverless_ping(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    q = ws_manager.subscribe_sse()

    async def event_gen():
        try:
            yield 'data: {"type":"connected"}\n\n'
            while True:
                try:
                    payload = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield 'data: {"type":"keepalive"}\n\n'
        finally:
            ws_manager.unsubscribe_sse(q)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.websocket("/ws/live")
async def websocket_live(ws: WebSocket) -> None:
    await ws_manager.connect(ws)
    try:
        while True:
            # Keep socket alive and allow optional client ping
            msg = await asyncio.wait_for(ws.receive_text(), timeout=30.0)
            if msg == "ping":
                await ws.send_json({"type": "pong"})
    except asyncio.TimeoutError:
        try:
            await ws.send_json({"type": "keepalive"})
        except Exception:
            ws_manager.disconnect(ws)
    except WebSocketDisconnect:
        ws_manager.disconnect(ws)
    except Exception:
        ws_manager.disconnect(ws)


if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    @app.get("/")
    def serve_index() -> FileResponse:
        return FileResponse(str(FRONTEND_DIR / "index.html"))

if SHOWCASE_DIR.exists():
    @app.get("/showcase")
    def redirect_showcase() -> RedirectResponse:
        return RedirectResponse(url="/showcase/", status_code=308)

    app.mount("/showcase", StaticFiles(directory=str(SHOWCASE_DIR), html=True), name="showcase")
