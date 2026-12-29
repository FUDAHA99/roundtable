<p align="center">
  <img src="packages/web/public/brand/lockup-horizontal.svg" width="340" alt="Roundtable">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="https://github.com/FUDAHA99/roundtable/releases/latest"><img src="https://img.shields.io/github/v/release/FUDAHA99/roundtable?style=flat-square&color=B45309" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-157347?style=flat-square" alt="License: Apache-2.0"></a>
  <a href="https://github.com/FUDAHA99/roundtable/pkgs/container/roundtable"><img src="https://img.shields.io/badge/docker-ghcr.io%2Ffudaha99%2Froundtable-1E56A0?style=flat-square" alt="Docker Image"></a>
</p>

# Roundtable

**One founder, a roomful of AI roles: evidence-backed debate, branchable what-if simulations, DAG task dispatch, isolated Git Worktree execution, self-healing verification, and mobile remote control — all in one local-first app.**

Roundtable is a decision war-room and multi-agent delivery workbench built for indie hackers and one-person companies. Define a one-page company profile and assemble domain roles — PM, Architect, Backend, Frontend, QA, Growth, Finance/Legal — around real topics. During meetings, roles inspect your live codebase, search company knowledge, and query whitelisted local or remote MCP tools before challenging each other. Once converged, Roundtable extracts structured decisions and dependency-aware (DAG) action items: coding tasks run in isolated Git Worktrees via your existing CLI agents (Claude Code, Codex, OpenCode, Gemini CLI, Qwen Code, etc.), while non-code deliverables are drafted directly by built-in AI roles. Completed work goes through automated test verification with self-healing retries and peer AI diff pre-review before you inspect diffs, batch-merge in topological order, or push a clean GitHub Pull Request.

Everything runs locally on plain-text files. Only model API requests leave your machine.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-light.png" alt="Roundtable Digital HQ (Warm Linen Light Theme)" />
      <br />
      <sub>Warm Linen (Light) · Virtual Office & 4-Stage Decision-to-Delivery Swimlanes</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dashboard-dark.png" alt="Roundtable Digital HQ (Warm Obsidian Dark Theme)" />
      <br />
      <sub>Warm Obsidian (Dark) · Live Seat Bubbles & Isolated Git Worktree Desks</sub>
    </td>
  </tr>
</table>

## Key Highlights

- **Evidence-Backed Discussions & Fine-Grained MCP Whitelists**: AI roles don't guess blindly — they invoke read-only workspace probes (directory tree, regex search, file reader), company knowledge retrieval, and opt-in local `stdio` or remote `Streamable HTTP / SSE` MCP servers with **per-tool read-only whitelists** and automatic credential redaction.
- **Forkable What-If Rooms (`Fork Room`)**: Facing an "Architecture A vs. Architecture B" trade-off? Fork any room from any historical turn or decision memo to explore parallel hypotheses with full roster, workspace, and multimodal attachment context preserved.
- **DAG Task Dispatch & Lossless Git Snapshot Chaining**: Extracted action items carry predicted `target_files` and `depends_on` edges. Independent tasks run concurrently across up to 4 isolated Git Worktree desks; dependent tasks inherit unmerged upstream changes via `git commit-tree` / `merge-tree` snapshots without mutating local staged-diff invariants.
- **Self-Healing Verification, Peer AI Pre-Review & 1-Click GitHub PRs**: Desks automatically run your workspace `typecheck / test` commands and feed failures back for self-healing fixes, invite a non-author QA/Tech role to pre-review the diff, and let you batch-merge topologically or push & open a GitHub PR in one click.
- **Code & Non-Code Full-Company Loop**: Alongside 8 coding CLI adapters, the built-in `builtin` deliverable writer lets Product, Marketing, Operations, and Legal roles produce rich Markdown specs and reports without external CLIs — ready to archive back into your knowledge base.
- **Daily Token Budget Circuit Breakers & Telegram / Feishu / WeCom Remote Control**: Protect your API spend with soft warnings and hard daily token limits that automatically pause runaway cron/webhook workflows while allowing manual founder overrides. Connect a zero-approval **Telegram Bot** in 60 seconds to answer agent questions, dispatch tasks, and merge safe sandbox diffs from your phone.

## Installation

### Desktop App (Windows / macOS)

Download from [GitHub Releases](https://github.com/FUDAHA99/roundtable/releases/latest):

- **Windows**: `Roundtable-<version>-win-x64.exe` (NSIS installer) or `Roundtable-<version>-portable.exe` (portable executable).
- **macOS**: `Roundtable-<version>-mac-arm64.dmg` (Apple Silicon) or `Roundtable-<version>-mac-x64.dmg` (Intel). Builds are not yet Apple-notarized; on first launch, **Control-click the app in Finder → Open**.

No Node.js installation is required for the desktop app.

### Self-Hosted Server (Docker)

Run the exact same backend and mobile-responsive web UI on a dedicated VPS or container (see [deploy/README.md](deploy/README.md)):

```bash
docker pull ghcr.io/fudaha99/roundtable:latest
```

> **Security Note**: Coding agents execute commands on the host/container where Roundtable runs. Always deploy server mode inside a dedicated VPS or isolated container.

### Run from Source

Requires Node.js 22+:

```bash
npm install
npx tsx packages/server/bin/roundtable-server.ts --mode server --port 8787 --data-dir ./data
```

In a second terminal, start Vite dev server: `npm -w @roundtable/web run dev`. For Electron desktop dev: `npm -w @roundtable/desktop run dev`.

## Mobile Remote Control & Group Chat Bridge

Connect **Telegram** (1-minute setup via `@BotFather`, outbound long-polling, no public IP or domain needed), **Feishu / Lark**, or **WeCom**:

- **Private Founder Remote Control**: Enable _Remote Control_ on a connection and send `/control 123456` in a private chat with your bot. Desk questions and workflow gates push privately to you — reply with `/status`, `/reply #T1 use SQLite`, `/dispatch all`, `/merge #T1`, or `/continue #W1`.
- **Customer / Team Group Bridge**: Bind a group chat to a room with `/bind 123456`. External messages enter the room as guest feedback, and customer-facing summaries require your approval by default before being posted back.

## Security & Data Ownership

- **Plain-Text Local Storage**: Desktop data lives under `%APPDATA%\@roundtable\desktop\data` (Windows) or `~/Library/Application Support/@roundtable/desktop/data` (macOS); Docker uses `/data`. Back up by copying the folder or exporting a `.roundtable-company.json` bundle.
- **Encrypted Secrets & Redaction**: API keys and per-company secrets use OS-native encryption (Windows DPAPI / macOS Keychain) on desktop or `DATA_KEY`-derived encryption on server, with automatic `***` scrubbing across logs and MCP tool outputs.
- **Strict Read-Only Discussion Sandbox**: Workspace probes enforce `realpath` boundary checks and block `.env*`, private keys, and credential files.

## Contributing & License

Issues and Pull Requests are welcome! Please check [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

Licensed under the [Apache License 2.0](LICENSE).
