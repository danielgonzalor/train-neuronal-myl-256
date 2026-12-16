"""MCP server for editing Google Colab notebooks and syncing Google Drive."""

from __future__ import annotations

import io
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload, MediaIoBaseDownload
from mcp.server.fastmcp import FastMCP

SCOPES = ["https://www.googleapis.com/auth/drive"]
DEFAULT_NOTEBOOK_ID = "1B7c1vYYKCp80wJ0GbADRoCzPHmNLX_r0"
DEFAULT_REMOTE_FOLDER = "train-neuronal-myl-256"

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MCP_DIR = Path(__file__).resolve().parent
CREDENTIALS_PATH = MCP_DIR / "credentials.json"
TOKEN_PATH = MCP_DIR / "token.json"

mcp = FastMCP("myl-colab-drive")


def _resolve_local_path(path_str: str) -> Path:
    p = Path(path_str)
    return p if p.is_absolute() else (PROJECT_ROOT / p)


def get_drive_service():
    """Authenticate via Desktop OAuth2 and return a Google Drive v3 service."""
    creds: Credentials | None = None
    if TOKEN_PATH.exists():
        creds = Credentials.from_authorized_user_file(str(TOKEN_PATH), SCOPES)

    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            if not CREDENTIALS_PATH.exists():
                raise FileNotFoundError(
                    f"No se encontró {CREDENTIALS_PATH}. Descarga el JSON de cliente OAuth2 "
                    "de escritorio desde Google Cloud Console y guárdalo en esa ruta."
                )
            flow = InstalledAppFlow.from_client_secrets_file(str(CREDENTIALS_PATH), SCOPES)
            creds = flow.run_local_server(port=0)
        TOKEN_PATH.write_text(creds.to_json(), encoding="utf-8")

    return build("drive", "v3", credentials=creds)


def _find_folder_id(service, folder_name: str, parent_id: str | None = None) -> str | None:
    clean_name = folder_name.strip("/")
    if clean_name.startswith("MyDrive/"):
        clean_name = clean_name[len("MyDrive/") :]

    parts = [p for p in clean_name.split("/") if p]
    current_parent = parent_id or "root"

    for part in parts:
        escaped = part.replace("'", "\\'")
        q = (
            f"name = '{escaped}' and mimeType = 'application/vnd.google-apps.folder' "
            f"and '{current_parent}' in parents and trashed = false"
        )
        res = service.files().list(q=q, fields="files(id, name)", pageSize=5).execute()
        files = res.get("files", [])
        if not files:
            return None
        current_parent = files[0]["id"]
    return current_parent


def _ensure_folder_id(service, folder_name: str, parent_id: str = "root") -> str:
    clean_name = folder_name.strip("/")
    if clean_name.startswith("MyDrive/"):
        clean_name = clean_name[len("MyDrive/") :]

    current_parent = parent_id
    for part in [p for p in clean_name.split("/") if p]:
        existing = _find_folder_id(service, part, parent_id=current_parent)
        if existing:
            current_parent = existing
        else:
            meta = {
                "name": part,
                "mimeType": "application/vnd.google-apps.folder",
                "parents": [current_parent],
            }
            created = service.files().create(body=meta, fields="id").execute()
            current_parent = created["id"]
    return current_parent


def _download_drive_file(service, file_id: str, dest_path: Path) -> None:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    request = service.files().get_media(fileId=file_id)
    fh = io.BytesIO()
    downloader = MediaIoBaseDownload(fh, request)
    done = False
    while not done:
        _, done = downloader.next_chunk()
    dest_path.write_bytes(fh.getvalue())


def _parse_drive_mtime(mtime_str: str | None) -> float:
    if not mtime_str:
        return 0.0
    dt = datetime.fromisoformat(mtime_str.replace("Z", "+00:00"))
    return dt.timestamp()


def _load_ipynb(path: Path) -> dict[str, Any]:
    if not path.exists():
        raise FileNotFoundError(f"Notebook no encontrado: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def _save_ipynb(path: Path, nb: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(nb, indent=2, ensure_ascii=False), encoding="utf-8")


def _to_source_lines(source: str | list[str]) -> list[str]:
    if isinstance(source, list):
        return source
    if not source:
        return []
    lines = source.splitlines(keepends=True)
    return lines


@mcp.tool()
def colab_pull_notebook(
    file_id: str = DEFAULT_NOTEBOOK_ID,
    dest: str = "colab\\Untitled1.ipynb",
) -> dict[str, Any]:
    """Descarga el archivo .ipynb actual desde Google Drive a una ruta local."""
    service = get_drive_service()
    dest_path = _resolve_local_path(dest)
    meta = service.files().get(fileId=file_id, fields="id, name, modifiedTime").execute()
    _download_drive_file(service, file_id, dest_path)
    return {
        "status": "ok",
        "file_id": file_id,
        "remote_name": meta.get("name"),
        "modified_time": meta.get("modifiedTime"),
        "local_path": str(dest_path),
    }


@mcp.tool()
def colab_list_cells(path: str = "colab\\Untitled1.ipynb") -> list[dict[str, Any]]:
    """Lista índice, tipo (code/markdown) y primeras 3 líneas de cada celda."""
    nb_path = _resolve_local_path(path)
    nb = _load_ipynb(nb_path)
    cells_out: list[dict[str, Any]] = []
    for idx, cell in enumerate(nb.get("cells", [])):
        raw_src = cell.get("source", [])
        src_text = "".join(raw_src) if isinstance(raw_src, list) else str(raw_src)
        preview = src_text.splitlines()[:3]
        cells_out.append(
            {
                "index": idx,
                "cell_type": cell.get("cell_type", "code"),
                "preview_lines": preview,
            }
        )
    return cells_out


@mcp.tool()
def colab_edit_cell(
    index: int,
    new_source: str,
    cell_type: str = "code",
    path: str = "colab\\Untitled1.ipynb",
) -> dict[str, Any]:
    """Reemplaza el contenido y tipo de una celda específica del notebook local."""
    nb_path = _resolve_local_path(path)
    nb = _load_ipynb(nb_path)
    cells = nb.get("cells", [])
    if index < 0 or index >= len(cells):
        raise IndexError(f"Índice de celda fuera de rango: {index} (total={len(cells)})")

    cells[index]["cell_type"] = cell_type
    cells[index]["source"] = _to_source_lines(new_source)
    if cell_type == "code":
        cells[index].setdefault("outputs", [])
        cells[index].setdefault("execution_count", None)
    _save_ipynb(nb_path, nb)
    return {"status": "ok", "index": index, "cell_type": cell_type, "path": str(nb_path)}


@mcp.tool()
def colab_add_cell(
    index: int,
    source: str,
    cell_type: str = "code",
    path: str = "colab\\Untitled1.ipynb",
) -> dict[str, Any]:
    """Agrega una nueva celda en el índice indicado (o al final si index >= len)."""
    nb_path = _resolve_local_path(path)
    nb = _load_ipynb(nb_path)
    cells = nb.setdefault("cells", [])

    new_cell: dict[str, Any] = {
        "cell_type": cell_type,
        "metadata": {},
        "source": _to_source_lines(source),
    }
    if cell_type == "code":
        new_cell["outputs"] = []
        new_cell["execution_count"] = None

    insert_idx = max(0, min(index, len(cells)))
    cells.insert(insert_idx, new_cell)
    _save_ipynb(nb_path, nb)
    return {"status": "ok", "inserted_index": insert_idx, "total_cells": len(cells)}


@mcp.tool()
def colab_delete_cell(
    index: int,
    path: str = "colab\\Untitled1.ipynb",
) -> dict[str, Any]:
    """Elimina la celda en el índice indicado del notebook local."""
    nb_path = _resolve_local_path(path)
    nb = _load_ipynb(nb_path)
    cells = nb.get("cells", [])
    if index < 0 or index >= len(cells):
        raise IndexError(f"Índice de celda fuera de rango: {index} (total={len(cells)})")

    removed = cells.pop(index)
    _save_ipynb(nb_path, nb)
    return {
        "status": "ok",
        "removed_index": index,
        "removed_type": removed.get("cell_type"),
        "total_cells": len(cells),
    }


@mcp.tool()
def colab_push_notebook(
    file_id: str = DEFAULT_NOTEBOOK_ID,
    src: str = "colab\\Untitled1.ipynb",
) -> dict[str, Any]:
    """Sube el .ipynb editado actualizando el archivo en Google Drive."""
    service = get_drive_service()
    src_path = _resolve_local_path(src)
    if not src_path.exists():
        raise FileNotFoundError(f"No existe el archivo local: {src_path}")

    media = MediaFileUpload(str(src_path), mimetype="application/x-ipynb+json", resumable=True)
    updated = (
        service.files()
        .update(fileId=file_id, media_body=media, fields="id, name, modifiedTime")
        .execute()
    )
    return {
        "status": "ok",
        "file_id": updated.get("id"),
        "name": updated.get("name"),
        "modified_time": updated.get("modifiedTime"),
    }


@mcp.tool()
def drive_sync_down(remote_folder_name: str = DEFAULT_REMOTE_FOLDER) -> dict[str, Any]:
    """Descarga archivos nuevos o modificados de checkpoints/ y logs/ desde Drive a local."""
    service = get_drive_service()
    root_folder_id = _find_folder_id(service, remote_folder_name)
    if not root_folder_id:
        return {
            "status": "not_found",
            "message": f"No se encontró la carpeta remota '{remote_folder_name}' en Google Drive.",
            "downloaded": [],
        }

    targets = {
        "checkpoints": (".pt", ".meta.json", "meta.json"),
        "logs": ("epochs.jsonl", "events.jsonl", ".jsonl"),
    }
    downloaded: list[str] = []
    skipped: list[str] = []

    for sub_name, suffixes in targets.items():
        sub_id = _find_folder_id(service, sub_name, parent_id=root_folder_id)
        if not sub_id:
            continue

        q = f"'{sub_id}' in parents and trashed = false"
        res = (
            service.files()
            .list(q=q, fields="files(id, name, modifiedTime, size)", pageSize=200)
            .execute()
        )
        for f in res.get("files", []):
            fname = f["name"]
            if not any(fname.endswith(suf) for suf in suffixes):
                continue

            local_path = PROJECT_ROOT / sub_name / fname
            remote_mtime = _parse_drive_mtime(f.get("modifiedTime"))
            local_mtime = local_path.stat().st_mtime if local_path.exists() else 0.0

            if not local_path.exists() or remote_mtime > local_mtime + 1.0:
                _download_drive_file(service, f["id"], local_path)
                downloaded.append(f"{sub_name}/{fname}")
            else:
                skipped.append(f"{sub_name}/{fname}")

    return {
        "status": "ok",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "downloaded": downloaded,
        "skipped_up_to_date": len(skipped),
    }


@mcp.tool()
def drive_push_scripts(remote_folder_name: str = DEFAULT_REMOTE_FOLDER) -> dict[str, Any]:
    """Sube model.py, telemetry.py y train.py locales a la carpeta de Google Drive."""
    service = get_drive_service()
    folder_id = _ensure_folder_id(service, remote_folder_name)

    scripts = ["model.py", "telemetry.py", "train.py"]
    uploaded: list[dict[str, Any]] = []

    for script_name in scripts:
        local_path = PROJECT_ROOT / script_name
        if not local_path.exists():
            continue

        escaped = script_name.replace("'", "\\'")
        q = f"name = '{escaped}' and '{folder_id}' in parents and trashed = false"
        res = service.files().list(q=q, fields="files(id, name)", pageSize=5).execute()
        existing = res.get("files", [])

        media = MediaFileUpload(str(local_path), mimetype="text/x-python", resumable=False)
        if existing:
            file_id = existing[0]["id"]
            updated = (
                service.files()
                .update(fileId=file_id, media_body=media, fields="id, name, modifiedTime")
                .execute()
            )
            uploaded.append({"file": script_name, "action": "updated", "id": updated["id"]})
        else:
            meta = {"name": script_name, "parents": [folder_id]}
            created = (
                service.files()
                .create(body=meta, media_body=media, fields="id, name, modifiedTime")
                .execute()
            )
            uploaded.append({"file": script_name, "action": "created", "id": created["id"]})

    return {"status": "ok", "remote_folder": remote_folder_name, "uploaded": uploaded}


if __name__ == "__main__":
    mcp.run(transport="stdio")
