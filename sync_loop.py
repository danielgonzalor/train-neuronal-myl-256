"""Background sync loop: polls Google Drive every 30s to feed local SSR server."""

from __future__ import annotations

import argparse
import time

from mcp_colab.server import DEFAULT_REMOTE_FOLDER, drive_sync_down


def main() -> None:
    parser = argparse.ArgumentParser(description="Sincroniza checkpoints y logs desde Google Drive.")
    parser.add_argument("--folder", type=str, default=DEFAULT_REMOTE_FOLDER, help="Carpeta remota en Drive")
    parser.add_argument("--interval", type=int, default=30, help="Intervalo en segundos")
    args = parser.parse_args()

    print(f"[sync_loop] Iniciando sincronización cada {args.interval}s desde '{args.folder}'...")
    while True:
        try:
            res = drive_sync_down(remote_folder_name=args.folder)
            downloaded = res.get("downloaded", [])
            if downloaded:
                print(f"[sync_loop] Descargados: {', '.join(downloaded)}")
            else:
                print(f"[sync_loop] Sin cambios ({res.get('status')})")
        except KeyboardInterrupt:
            print("\n[sync_loop] Detenido por el usuario.")
            break
        except Exception as exc:
            print(f"[sync_loop] Error al sincronizar: {exc}")

        time.sleep(args.interval)


if __name__ == "__main__":
    main()
