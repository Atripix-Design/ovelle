# Docker-hosted Penpot

Ovelle's local Penpot stack is managed by the Docker Compose configuration at
`~/.local/share/ovelle-penpot/docker-compose.yaml`. Check its services with
`docker compose --env-file ~/.local/share/ovelle-penpot/.env -f ~/.local/share/ovelle-penpot/docker-compose.yaml ps`.
The frontend also responds locally at `http://127.0.0.1:9001/`; the configured
browser origin is shown in the Compose configuration. Do not expose the stack
or change its public URI, authentication settings, or existing data for a task.

The frontend proxies the Docker MCP service at `/mcp/stream`. Its multi-user
mode needs a local user token and an editor session connected to the same token;
an HTTP response from the endpoint alone does not establish editor access.
Use the editor's MCP connection flow, keep tokens out of logs and commits, and
verify the active project, file and page before reading or writing. Preserve
other users' sessions and design work. The local Ovelle workspace is a separate
instance; check its source and currency before treating it as equivalent to a
file on another instance. Do not overwrite or import designs without checking
the existing local state and preserving data.
