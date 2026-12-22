"""Build the portable plugin ZIP for a selected BeShare HTTPS endpoint."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("endpoint", help="HTTPS URL of the deployed MCP route")
parser.add_argument("output", type=Path, help="Destination ZIP file")
args = parser.parse_args()
url = urlsplit(args.endpoint)
host = url.hostname or ""
if (url.scheme != "https" or not (host == "beshareaisolution.com" or host.endswith(".beshareaisolution.com"))
        or url.username is not None or url.password is not None or url.port not in (None, 443)
        or url.query or url.fragment or url.path != "/mcp"):
    parser.error("Use the BeShare HTTPS endpoint ending in /mcp.")
config = {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    "mcpServers": {
        "beshare": {
            "type": "streamable-http",
            "url": args.endpoint,
            "extensions": {"com.openai": {"auth": {"type": "none"}}},
        }
    },
}
with ZipFile(args.output, "w", compression=ZIP_DEFLATED) as package:
    package.write(ROOT / "manifest/plugin.json", "plugin.json")
    package.writestr("mcp.json", json.dumps(config, indent=2) + "\n")
