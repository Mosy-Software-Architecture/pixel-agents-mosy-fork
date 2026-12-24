<h1 align="center">
  <a href="https://github.com/pixel-agents-hq/pixel-agents/discussions">
    <img src="webview-ui/public/banner.png" alt="Pixel Agents" width="728">
  </a>
</h1>
<div align="center">

[![version](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Fversion.json)](https://github.com/pixel-agents-hq/pixel-agents/releases)
[![marketplaces](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Finstalls.json)](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents)
[![npm downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Fnpm-downloads.json)](https://www.npmjs.com/package/pixel-agents)
[![stars](https://img.shields.io/github/stars/pixel-agents-hq/pixel-agents?logo=github&color=0183ff&style=flat)](https://github.com/pixel-agents-hq/pixel-agents/stargazers)
[![license](https://img.shields.io/github/license/pixel-agents-hq/pixel-agents?color=0183ff&style=flat)](https://github.com/pixel-agents-hq/pixel-agents/blob/main/LICENSE)
[![discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white&style=flat)](https://discord.gg/Yk7jXebv9H)

</div>

<div align="center">
<a href="https://pixel-agents.com">🌐 Website</a> • <a href="https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents">🛒 VS Code</a> • <a href="https://open-vsx.org/extension/pablodelucca/pixel-agents">🛒 Open VSX</a> • <a href="https://www.npmjs.com/package/pixel-agents">📦 npm</a> • <a href="https://discord.gg/Yk7jXebv9H">👾 Discord</a> • <a href="CONTRIBUTING.md">🤝 Contributing</a> • <a href="CHANGELOG.md">📋 Changelog</a>
</div>

<br/>

> **This is a fork.** [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) by Pablo De Lucca is the original; this
> fork follows its `main` and adds, for the standalone office: agents as Claude Code **background sessions** that survive the
> server (`claude --bg` / `claude attach`), a skull to stop them, **done marks** shared with the shell, **remote hosts** over ssh
> with their services (`svc-` names), session name and `/color` over each character, wheel scrolling in Claude Code's fullscreen
> view, and sessions listed under the Directory they moved below. It is not on npm: `npx pixel-agents` installs the original.
> See [Install this fork](#install-this-fork). Changes are offered upstream when they fit.

Pixel Agents turns the AI coding agents running in your terminals into animated pixel-art characters working in a tiny office. They walk to their desks, sit down, type when they're editing files, read when they're searching, and flag you visually when they're stuck waiting for input. The office is also where you run them: launch an agent into a project, pick its character, and see how much context it has left.

It ships in two forms from the same codebase:

- **Standalone CLI** — `npx pixel-agents` starts a local server and serves the same office as a browser app, useful for tmux, remote, and non-VS Code workflows.
- **VS Code extension** — [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents) and [Open VSX](https://open-vsx.org/extension/pablodelucca/pixel-agents). Agents launch into VS Code terminals; characters render in the panel area.

Claude Code is supported today; Codex, Gemini, Cursor, and others are on the roadmap. Want to add support for your favourite CLI? Join our [Discord](https://discord.gg/Yk7jXebv9H) and let us know!

![Pixel Agents screenshot](webview-ui/public/office.png)

## Features

- **One agent, one character** — every agent terminal gets its own animated character
- **Live activity tracking** — characters animate based on what the agent is actually doing (writing, reading, running commands). Sub-agents and teammates show up as their own characters
- **Notifications** — speech bubbles, plus optional chimes, when an agent needs input or permission or finishes its turn
- **Office layout editor** — design your office with floors, walls, furniture, and named Areas; layouts are saved across windows, export as JSON, and take external asset packs
- **Your own team** — design your agents: a wardrobe of bodies, hair, clothes and accessories, colour pickers, a pixel editor, and custom items. The pixel art is based on the amazing work of [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack).
- **In the browser and on your phone** — the standalone office launches agents into an embedded terminal. On a phone, via Tailscale, it can become an app with the office and the terminal a swipe apart
- **Recent conversations** — past sessions listed per Directory, resumed with one click as the character they had; a session running in Claude Code's background service is attached to instead. A session that moved into a folder below its Directory (a worktree, a subrepo) stays listed under the Directory, with that folder under its title, and resumes there
- **`/clear` keeps one character** — clearing a session (in the office's terminal or any other) moves its agent to the new session; the transcript it left is labelled "cleared → continues in <id>" under See all instead of becoming a second character, and pressing a conversation that already runs elsewhere goes there instead of resuming it again
- **Done marks** — a session marked done (from its agent's card, from See all, or by your own tools through `~/.claude/session-marks.json`) leaves the sidebar's lists and waits under See all with a green check, until you send it another prompt
- **Agents that outlive the office** — the standalone office starts its agents as Claude Code background sessions, so closing a terminal or stopping the server leaves them running; the skull on an agent's card stops one
- **Remote hosts** — the Claude Code sessions of another machine you reach over ssh, opened in the embedded terminal with a character for them
- **Usage and context bars** — health bars for your plan limits, and one on every agent for the context it has left; the weekly bar is cut into days (the days left until it resets, and the days the office saw you spend it) with a marker where you would be spending evenly, so you see at a glance whether you are ahead of pace
- **Office radio** — procedural 8-bit background music with moods and shareable song codes
- **Agents that work the office** — with the [Pixel Office MCP](#pixel-office-mcp), agents you launch can see the office, rearrange it, launch helpers and message each other, and you watch them walk over to do it
- **A hands-on tutorial** — at the end of the first-run Intro, [the greeter, Byte, can become a real agent](#the-tutorial) and show you around the office
- **Worktrees** — launch an agent into a git Worktree of its own; when it leaves, the office removes, parks or asks about it depending on what it holds
- **PCs that open a shell** — click a free PC for a terminal on the host in its Area's Directory
- **Files to the terminal** — drop, attach or paste files into an agent's terminal: they are saved on the host and their paths typed in

<p align="center">
  <img src="webview-ui/public/characters.png" alt="Pixel Agents characters" width="600" style="image-rendering: pixelated;">
</p>

## Requirements

- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed and configured
- **VS Code extension:** VS Code 1.105.0 or later
- **Standalone CLI:** Node.js 20 or later
- Windows, Linux, or macOS

## Getting Started

The VS Code extension and the standalone CLI can run side by side: both share the office layout but keep separate agents and settings.

### VS Code extension

1. Install Pixel Agents from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents) or [Open VSX](https://open-vsx.org/extension/pablodelucca/pixel-agents).
2. Open the **Pixel Agents** panel beside the terminal.
3. Click **+** (bottom left) to open its drawer of **Directories**, then click one to launch Claude Code in it. The drawer is empty at first: turn on **Settings → Show Workspace Folders**, or add a folder with **+ Directory** (see [Directories](#directories) below).

Choose how much agents ask before they act in **Settings → Agents → Permission Mode**: **Ask** (Claude Code's own default), **Auto** (safe actions go through, risky ones still ask; the office's default) or **Skip** (`--dangerously-skip-permissions`: never asks). It applies to every agent launched or resumed from that host until you change it. Only use Skip when you accept the security implications.

Pixel Agents also detects Claude sessions started outside the extension. Turn on **Settings → Watch All Sessions** to include sessions from other workspaces. A `claude -p` run shows only when it has a name (`claude -p --name <name>`).

### Install this fork

The fork is not published to npm. Clone it, build it once, and run the standalone server from the folder whose sessions you want to watch (the office lists that folder's conversations; add others with **+ Directory**):

```bash
git clone https://github.com/Mosy-Software-Architecture/pixel-agents-mosy-fork.git
cd pixel-agents-mosy-fork && npm install && npm run build
cd ~/your/workspace && node /path/to/pixel-agents-mosy-fork/dist/cli.js --port 3100
```

Requirements on top of the ones above: **Claude Code 2.1.316 or newer** for background sessions, attach, the skull and the `/clear` follow-up (older CLIs fall back to running agents in the office terminal), `ssh` with key access for remote hosts, and macOS or Linux for the usage bars' account endpoint (it reads the token Claude Code keeps). Everything else below applies to the fork as it does to the original. To update: `git pull && npm install && npm run build`, then restart the server.

### Standalone CLI

Run Pixel Agents from anywhere (this installs the **original** package; for this fork see [Install this fork](#install-this-fork)):

```bash
npx pixel-agents
```

The CLI prints a local URL. Click **+** to open the drawer of Directories: add one with **+ Directory**, or turn on **Settings → Show Start Directory** to list the folder you started in. Pick a Directory to launch Claude Code in the browser's embedded terminal (on a phone, tap the **+** card). Sessions started in your own terminal show up too. To install globally:

```bash
npm install --global pixel-agents
pixel-agents
```

Use a fixed address or port when needed:

```bash
pixel-agents --port 3100
pixel-agents --host 127.0.0.1 --port 3100
pixel-agents --no-terminal
pixel-agents --help
```

**Agents run in the background.** With Claude Code 2.1.316 or newer, **+** starts the session in Claude Code's background service (`claude --bg`) and the office's terminal attaches to it (`claude attach <id>`). Closing that terminal, or stopping the server, only detaches: the session keeps running, its character stays in the office without a terminal, and it comes back that way when the server starts again. Its conversation row reads **Background · idle** (or what it is doing); pressing it attaches again. Sessions you start yourself with `claude --bg` show the same way. In the attached terminal, Ctrl+Z detaches and ← opens Claude Code's own agent view. In a folder Claude Code does not trust yet, or with **Skip Permissions** on before you accepted its disclaimer once in a terminal, **+** starts the session in the terminal as before, where Claude Code can ask; that session ends with its terminal. An idle background session keeps running until you stop it: press the small skull on its agent's card twice (the first press arms it, the second, within a few seconds, runs `claude stop <id>`), or use `claude stop <id>` or `claude agents` yourself. Stopping closes the office's terminal on it and the agent leaves the office; its conversation stays in the list. The skull shows only on agents whose session runs in the background: a session open in another terminal of yours is never stopped from the office. While armed, the card's line and a notice at the top say "Press again to stop". If Claude Code refuses, the agent stays and a notice (and the skull's tooltip) says why. Pressing a past conversation that nothing runs resumes it in the background too (`claude --bg --resume <id>`, then `claude attach`), so it is never a child of the office server; with an older Claude Code it resumes in the terminal as before. That resume does not pass `--dangerously-skip-permissions`: on a session that ran in the background before, Claude Code starts a copy under a new id when any flag comes with `--bg --resume`.

**`/clear` and conversations that run elsewhere.** Claude Code fires no hook on `/clear`, so the office watches its registry of running processes (`~/.claude/sessions/<pid>.json`): when the same process names a new session, the agent moves to it, keeping its character, seat and card. The transcript the clear left behind leaves Recent and its Directory's list; under **See all** it reads **cleared → continues in <id>**, and pressing it goes to the agent running the new session. When the office was not running at the time, it links the two on startup and on each listing, but only when it is sure: the same name (`--name` or `/rename`), the same folder, the new transcript starting with `/clear` right after the old one's last record, and no other session of that name running at that moment. Pressing a past conversation whose name runs right now under another id goes there too: to its agent, attached to it when it runs in the background, or, when another terminal of yours runs it, a notice says so and nothing is started.

**Scrolling with `CLAUDE_CODE_DISABLE_MOUSE=1`.** Claude Code's fullscreen view (`"tui": "fullscreen"`) scrolls its transcript with the mouse wheel. With `CLAUDE_CODE_DISABLE_MOUSE=1`, which keeps the terminal's own text selection, it never asks the terminal for mouse events, so the office's terminal sends the wheel to it as mouse wheel reports itself, paced at about one line per report. Clicks and text selection stay the terminal's own. This applies to the Claude Code sessions the office launches, resumes or attaches to, not to a remote host's terminal.

**Done marks.** A session you are finished with can be marked done: the small check over the bottom-left corner of its agent's card (shown on hover, like the ×), or the check at the end of its row under **See all**. A done conversation leaves Recent and its Directory's list (the counts and "Show 5 more" skip it) and shows only under **See all** and in search, with a green check in front of its title; a live agent whose session is marked shows the check before its name on the card (on a phone, over the mug shot). Press the check again to take the mark off. The marks live in `~/.claude/session-marks.json` (`$CLAUDE_CONFIG_DIR` if set), a file other tools may write too (`{"version": 1, "marks": {"<session id>": {"done": "<ISO time>", "by": "office"}}}`); the office follows their changes. A mark ends on its own when you send the session another prompt, and the office drops marks of sessions whose transcript Claude Code has deleted. A remote host's marks (its own `~/.claude/session-marks.json`, read with its listing) hide its sessions the same way, but are only changed on that host.

The printed URL carries a `?token=`. Without it you can watch the office in a sort of read-only mode: no agents can be launched, terminals are not shown, and layout and settings cannot be edited. The token is kept in `~/.pixel-agents/standalone-token`, so a bookmark keeps working if you also fix `--port`. Treat the URL as a secret: whoever holds it can do all of the above.

### On your phone, via Tailscale

1. Install [Tailscale](https://tailscale.com/download) on the computer running Pixel Agents and on your phone, both signed in to the same tailnet.
2. Start the server on a fixed port, allowing the computer's tailnet name:

   ```bash
   pixel-agents --port 3100 --allowed-host my-computer.my-tailnet.ts.net
   ```

3. Serve it to your tailnet over HTTPS:

   ```bash
   tailscale serve --bg 3100
   ```

4. On your phone, open `https://my-computer.my-tailnet.ts.net/?token=…` (the `?token=` from the URL the CLI printed) and add it to the home screen. The fixed port keeps that shortcut working across restarts.

Only devices on your tailnet can reach it.

## Customizing the Office

### Layout

Click **Layout** to edit the office: paint floors, walls and carpets, place and recolour furniture, add pets you can click on, and paint named **Areas** that a Directory's agents prefer to sit in. Layouts can be exported and imported as JSON. The default office comes with two Areas, Studio and Lounge.

### Office assets

Use **Settings → External assets** to link a pack of furniture, characters and pets, or a single furniture folder or image, or to import one from the device you are on (the office keeps its own copy). See [docs/external-assets.md](docs/external-assets.md) for furniture directory structure and manifest details. The visual asset manager at `scripts/asset-manager.html` helps create furniture manifests.

### Directories

A Directory is a folder you launch agents into. Click **+** to open the drawer, then **+ Directory** to add one: a name, a path (suggested from your past Claude Code sessions), and optionally the Areas its agents should sit in and the characters they wear by default. The pencil on a row you added edits or deletes it; on the start directory's row (marked **host**) it sets the default characters. On a phone, long-press the row.

**The last folder, already chosen.** The roster (the arrow beside **+**) shows a row of buttons with the chosen machine's Directories under the characters, the last one you launched into marked. With one marked, pressing a character or a role launches it there straight away, without the drawer. Press another folder to move the mark; press the marked one to take it off, and a pick asks again. The mark is remembered per machine and per browser, like the machine. If the marked Directory is removed, a pick asks as before.

Your workspace folders (VS Code) or the directory the CLI started in (standalone) are listed too once you turn on **Settings → Show Workspace Folders** or **Show Start Directory**. That setting is about the launch drawer: the recent conversations always include the sessions of the start directory. When every session lives in one Directory, turn off **Settings → Show Directory Names** to drop its name from the conversation rows and from the label over each character.

### Remote hosts

The standalone office can also list the Claude Code sessions of another machine. Add it to `~/.pixel-agents/config.json` by hand:

```json
"remoteHosts": [{ "name": "casita", "ssh": "minipc" }]
```

`ssh` is what you would type after `ssh`, best an alias from `~/.ssh/config`, and it must log in without a password (the office runs it with `BatchMode=yes`). The remote host needs `python3` and, to keep sessions alive, `tmux`.

**Starting sessions there.** The roster (the arrow beside **+**) shows a button per machine under the characters: **This machine** and **casita**. With **casita** pressed, the drawer lists casita's Directories instead of yours, and **+ Directory** and the pencil add and edit casita's, with the same fields as this machine's: a name, a path, Areas and default characters. The path is casita's own, absolute or under its home (`~/…`), is checked over ssh before it is saved, and is suggested from casita's past Claude Code sessions. They are stored in casita's entry, where a hand-written path works too:

```json
"remoteHosts": [
  {
    "name": "casita",
    "ssh": "minipc",
    "directories": ["~/charalanda", { "name": "Workspace", "path": "~/dev/workspace", "characters": [2] }]
  }
]
```

A path under casita's home is saved as `~/…`, and a Directory with its folder's name and no characters is saved as the bare path. Launching into one (a character, a role, or a plain **+**) starts the session in casita's background service (`claude --bg`, started with `systemd-run --user` so it outlives the ssh session) and attaches the terminal to it with `claude attach`. Closing the terminal only detaches; the session keeps running on casita and its row in the sidebar attaches again. A role launched on casita needs its agent installed there too; without it the session starts with no role. The choice of host is remembered per browser, and so is the last folder used on each host (see [Directories](#directories)). **Show Workspace Folders** and **Show Start Directory** only apply to this machine.

The sidebar then shows a section per host, under the Directories: its running sessions (a small house in their status colour) and the ones written in the last 7 days, without `claude -p` runs. A host that can't be reached shows **Offline**. Pressing a session opens a terminal that runs `ssh -t <ssh> tmux new-session -A -s <name>`: it attaches to the tmux session the session runs in, or starts one that resumes it. While that terminal is open the session has a character, its label ending in `@casita`. Closing the terminal closes only ssh: the remote tmux and the session in it keep running.

**Services.** A session launched as `claude --name svc-<service>` (a bot, a watcher: anything with its own supervisor) is a service: its name starts with `svc-`. The host's section lists its running services in a **Services** group below the work sessions, with a small gear instead of the house. Pressing a service only attaches to its tmux session (`ssh -t <ssh> tmux attach-session -t '=<tmux>'`): the office never starts a tmux session for it nor resumes it. A service running outside tmux can't be opened, and its row says why when you hover it. While attached, its character's label reads `svc @casita`.

### Agents with a role

The standalone office can launch Claude Code agents (`claude --agent <name>`) from the roster. List them in `~/.pixel-agents/config.json` by hand (step by step, with how to find an agent's name and the traps: [docs/role-agents.md](docs/role-agents.md)):

```json
"agents": [
  { "agent": "mosy-orchestration:project-manager", "name": "Project manager", "character": "Suit" },
  { "agent": "finanzas", "name": "Finanzas", "character": "Aura" }
]
```

`agent` is what `claude --agent` takes (a plugin's agent as `<plugin>:<agent>`), `name` what the roster and the cards call it (the agent's own name when left out), and `character` the character it wears, by name or by id. An entry whose character is not in the cast is left out, and so is one whose agent could read as a command-line option. The list is read again whenever an office connects: edit it and reload the page.

Their cards come first in the roster: pressing one asks for a Directory (or, with a folder marked under the characters, goes straight there) and starts a background session with that agent, wearing its character. Every card of an agent with a role names the role before the session's title (`Lead · Fix the seats`), also for one started outside the office (`claude --agent`). A second copy of a role keeps the role's clothes except the piece worn on top (the jacket, else the outfit, else the top), which takes a colour of its own, far from the original's and from the other copies'. The oldest agent of a role still in the office always wears the character as designed: when it closes, the next oldest takes its look, so a session that is the only one of its role never looks like a copy. Copies of any other character change all their clothes, as before.

### Characters

Open the roster from the arrow beside **+** and press a character's pencil (or **+ New**) to open the **Characters** view. Dress a character from the wardrobe tabs, recolour any piece, and touch up pixels in the editor; a piece you redraw can be saved as a custom item for the rest of the cast. Nothing changes in the office until you press **Save**. Characters export as a PNG or a config file, and the whole roster as a zip.

Picking a character in the roster and then a Directory launches an agent as that character. In a Directory's settings you can also list its default characters, so its agents are recognisable at a glance. With an agent selected in the office, each roster card also shows **Wear**: it dresses that agent in the character, adopted agents included, and the agent keeps it across reloads and resumes.

## Pixel Office MCP

The **Pixel Agents Office MCP** (Pixel Office MCP for short) lets the agents you launch from the office see and act on it. An agent can list who else is working and what they are doing, read and rearrange the office, launch a helper into another Directory with a first instruction, read another agent's terminal and message it, and close agents when the work is done. You see it happen in the office: a character walks over to the agent it messages and the gist opens in a dialog at the office's foot, an agent sent on a visit walks to the spot, and a layout edit builds outward from where the editing agent's character stands.

### Turning it on

- **The Intro asks.** The first-run tour's choices step has a box for it (off to start) beside the live updates and usage bars ones; if you finished the tour before it existed, the greeter asks this one alone. Unanswered means no: agents launched meanwhile get nothing.
- **Settings → Pixel Office MCP** turns it on or off at any time. Off takes effect at once, also for agents already running.
- **Tool groups** — on the same page, each group of tools (layout, characters, agents, Directories, shells, help) is off, read-only (agents may look but not change anything) or full, and the group's **Tools** button switches single tools by hand. Also at once.

Ask an agent in plain words — "start an agent in the api repo to review the README", "tell agent 3 the tests pass", "make a room for the docs repo" — and it picks the tools.

### What it never does

- **Nothing is installed.** Nothing is written to your `~/.claude` files. The office adds `--mcp-config <file>` to the agents it launches or resumes, so agents started outside the office (in your own terminal, or adopted by Watch All Sessions) never get it.
- **Each agent has its own key.** The file, readable only by you under `~/.pixel-agents/mcp/`, holds the server address and a key made for that one agent. It stops working when the agent leaves, when the server stops, or when you turn the feature off — and it is never the server token in your browser's URL. Agents kept alive across a `--pty-host` restart need a resume to get access back.
- **Claude Code still asks.** Its own MCP permission prompts apply in the agent's terminal, so you can approve risky calls there.
- **A read-only office stays read-only.** A browser without the token can't reach any of it.
- **Your unsaved work wins.** Layout edits wait while someone has unsaved changes in the layout editor, and undoing an agent's edit is refused once the layout has changed since.

### Tools

| Tool                  | What an agent can do                                                                                                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_agents`         | See every agent: id, nickname, Directory, Worktree, status, activity, sub-agents, context left, conversation title, team, seat and Area, character, whether it can be messaged, and which one is itself     |
| `get_layout`          | Read the office: a summary of Areas, seats and furniture by default, or the furniture list, or a tile map                                                                                                   |
| `list_catalog`        | See what can be placed: furniture, floor patterns, wall sets, carpets, pets                                                                                                                                 |
| `edit_layout`         | Change the office in one all-or-nothing batch: furniture, floors, walls, erase, carpets, pets, Areas and their Directories, grid size                                                                       |
| `picture_layout`      | Take a picture of the office as you see it, to check a layout edit                                                                                                                                          |
| `undo_layout_edit`    | Undo the last agent layout edit (also a button in the layout editor: "Undo <agent>'s edit")                                                                                                                 |
| `visit`               | Walk a character to a tile or next to a piece of furniture, briefly or to stay until its agent has work                                                                                                     |
| `launch_agent`        | Launch an agent into a Directory with a first message, character, seat, nickname, new Worktree, model or permission mode, or resume a past conversation (skipping permissions only when Settings allows it) |
| `close_agent`         | Close an agent, answering the Worktree question if its Worktree has uncommitted files                                                                                                                       |
| `read_agent_terminal` | Read another agent's terminal screen                                                                                                                                                                        |
| `send_message`        | Type text (tagged with who sent it) or press keys (to answer a prompt or a menu) in other agents' terminals                                                                                                 |
| `list_characters`     | See the cast (with pictures on request) and `list_wardrobe` what characters are made of; `edit_characters` creates, changes and deletes them, `undo_character_edit` undoes the last agent edit              |
| `list_directories`    | See the Directories, with their Areas, default characters and Worktree settings; `edit_directories` adds, changes and removes yours                                                                         |
| `list_pc_shells`      | See the PCs' shells; `open_pc_shell`, `read_pc_shell`, `type_in_pc_shell` and `close_pc_shell` drive them as you would (standalone only)                                                                    |
| `get_feature_guide`   | Read what Pixel Agents does, feature by feature, to answer your questions about the office accurately                                                                                                       |
| `tutorial`            | The tutorial's quests and progress; its Guide also gets its skill's name (the brief on request) and skips a quest when you ask it to. Quests tick when the office sees them                                 |

In VS Code there is no screen to read: `read_agent_terminal` gives an agent's status only, and `send_message` types text only, and only to agents that are done or working. `launch_agent` and `close_agent` aren't offered in VS Code yet: agents there are launched and closed from the office.

### The tutorial

The Intro's last step offers a guided tour, saying up front what yes does, because the tour is run by a **real Claude Code session**: the greeter (Byte, unless you renamed that character) walks to a free desk, sits down, and becomes an agent with its own terminal and card: the Guide. It tells you what Pixel Agents is, then asks whether you'd like to try something in particular or be shown around. It uses your plan like any session you start. It needs the Pixel Office MCP on, and you can start it later from **Settings → Help → Replay the Tutorial**, where one of your characters joins already seated as the Guide.

- **Four first steps, in any order**: create your first character, add a project (a Directory), put an agent to work, and make the office yours. Each ticks itself off when the office sees it happen. Along the way the Guide offers more (an Area for your Directory, default characters, resuming conversations, what agents can do through the Pixel Office MCP), and it stays around once you're done.
- **A checklist** sits collapsed at the top right; open it to see progress, **Skip** a step, or **Quit** at any time: quitting closes the Guide's session. Once every step is done it says so and goes away.
- **How the Guide knows what to do**: an onboarding skill, loaded for that one session with `--plugin-dir` from a folder under `~/.pixel-agents` (nothing is installed into `~/.claude`).
- **What the Guide may do**: read the office without asking (its read-only tools are pre-approved for this one session). It runs in Claude Code's auto mode, even when Settings skips permissions: safe actions go ahead, and anything risky waits for Claude Code's own permission prompt in its terminal. It launches into the folder `pixel-agents` was started in (VS Code: the first workspace folder).

## Where This Is Going

The vision is to play a game and build a product. Two goals follow from it: to build a familiar, intuitive interface for running and orchestrating a lot of agents; and to make the hours you spend doing it feel less like administration and more like play.

Three things get there, and they are happening in parallel, not in sequence:

- **Actually a game.** Scores for whatever you care about. Furniture that _does_ things. Offices you open like save files, one per project.
- **Expand the orchestration frontier.** Embedded orchestration. Form a team by dragging a box around them. Hand work between agents. Point them at a board and let them pick up tasks themselves.
- **Everywhere, with everything.** Today it's Claude Code in VS Code or the browser. It should be whatever agent you run, wherever you work. A new CLI is a subdirectory, not a rewrite — this is where help is most useful right now.

Most of this is still ahead. See [Issues](https://github.com/pixel-agents-hq/pixel-agents/issues) and [Discussions](https://github.com/pixel-agents-hq/pixel-agents/discussions) for what's open, and [CONTRIBUTING.md](CONTRIBUTING.md) to jump in.

## How It Works

Pixel Agents uses two Claude Code detection paths:

- **Hooks mode** (default) — a hook script receives Claude events such as `SessionStart`, `PreToolUse`, `PermissionRequest`, and `Stop`. It discovers active Pixel Agents servers and sends authenticated events to each one.
- **Heuristic mode** (fallback) — when hooks are unavailable, the runtime infers agent status by scanning Claude's JSONL session transcripts under `~/.claude/projects/`. Transcripts are also read in hooks mode for details not present in an event.

Pixel Agents does not modify Claude Code. Its hook configuration and persistent data live under `~/.claude/` and `~/.pixel-agents/` respectively. The usage bars are opt-in (**Settings → Usage Bars**): Claude Code reports plan limits only to its status line, so turning them on wraps your `statusLine` command in `~/.claude/settings.json` (yours keeps running unchanged), and turning them off restores it. The office keeps a small record of the weekly numbers it reads (one sample every few minutes, only for the current week) in `~/.pixel-agents/usage-limits.json` to draw the days.

## Development

To build from source, run the tests, or add support for another agent CLI, see [CONTRIBUTING.md](CONTRIBUTING.md). It covers setup, the project structure, how an event reaches the office, the asset format, and the hosted test reports. The end-to-end suite is described in [e2e/README.md](e2e/README.md).

## Troubleshooting

- **Standalone will not start:** verify Node.js 20+, omit `--port` to choose a free port, or select another fixed port.
- **An agent is missing:** confirm **Settings → Instant Detection (Hooks)** is on and that the session belongs to the current workspace. Enable **Watch All Sessions** if needed.
- **The UI looks disconnected:** open **Settings → Debug View** to inspect the server connection, transcript path, and latest agent data.
- **Extension and standalone are both running:** this is supported. Current versions create separate files under `~/.pixel-agents/servers/`; stopping one does not remove the other.

Still stuck? Ask in [Discord](https://discord.gg/Yk7jXebv9H) or open an [issue](https://github.com/pixel-agents-hq/pixel-agents/issues).

## Community & Contributing

Join the [Discord](https://discord.gg/Yk7jXebv9H) to chat with other users and follow development. Use [Issues](https://github.com/pixel-agents-hq/pixel-agents/issues) to report bugs or request features, and [Discussions](https://github.com/pixel-agents-hq/pixel-agents/discussions) for questions and ideas.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## Supporting the Project

<a href="https://github.com/sponsors/pablodelucca">
  <img src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=github" alt="GitHub Sponsors">
</a>
<a href="https://ko-fi.com/pablodelucca">
  <img src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=ko-fi" alt="Ko-fi">
</a>

## Star History

<a href="https://www.star-history.com/?repos=pixel-agents-hq%2Fpixel-agents&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&theme=dark&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
 </picture>
</a>

## License

Pixel Agents is available under the [MIT License](LICENSE).
