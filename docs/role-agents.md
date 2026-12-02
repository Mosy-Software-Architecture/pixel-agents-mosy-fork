# Installing agents with a role

The standalone office can launch Claude Code agents from its roster: each entry of the `agents` list in `~/.pixel-agents/config.json` becomes a card at the front of the roster, and pressing it starts `claude --bg --agent <agent>` in the Directory you pick, wearing the entry's character. This page is the procedure for adding one, written for whoever edits the list (a person or an agent session).

## Before you start

**The running office must be a build that knows the list** (MOS-1042, merged 2026-12-01). An older server rewrites `config.json` without `agents` the next time it saves anything (a setting, a launch moving a character to the front of the roster), so the list you wrote disappears. Check the build the office runs:

```sh
grep -c roleAgentsLoaded dist/cli.js   # in the repo the server runs from; 0 = old build
```

If it prints `0`, rebuild (`npm run build`) and restart the server before you add entries. Restarting is the user's call: never kill the server yourself.

## 1. Find the agent's name

`agent` is exactly what `claude --agent` takes.

- **A plugin's agent** is `<plugin>:<agent>`. List the installed ones:

  ```sh
  ls ~/.claude/plugins/cache/*/*/*/agents/*.md
  ```

  In `.../cache/<marketplace>/<plugin>/<version>/agents/<agent>.md`, the name is `<plugin>:<agent>`, for example `mosy-orchestration:project-manager`.

- **A user agent** (`~/.claude/agents/<agent>.md`) is `<agent>`.
- **A project agent** (`.claude/agents/<agent>.md` in a repo) is `<agent>`, and only resolves when the session starts in that repo: pick that Directory when you launch it.

Prefer the full `<plugin>:<agent>` name. To check one, run `claude --agent <name>` in the Directory you will launch into: the header shows `@<name>`. Sessions that already ran as an agent recorded the name the CLI resolved:

```sh
grep -ho '"agentSetting":"[^"]*"' ~/.claude/projects/*/*.jsonl | sort | uniq -c
```

## 2. Pick the character

`character` is a character of the cast, by name (any case) or by its profile `id`. List them:

```sh
python3 -c "
import json, os
for i, p in enumerate(json.load(open(os.path.expanduser('~/.pixel-agents/characters.json')))):
    print(i, p.get('id'), p.get('name') or '(no name: use the id)')"
```

A character with no name can only be named by its id. An entry whose character is not in the cast is not shown. Give each role its own character: copies of a role's character keep their clothes but for the piece worn on top (the jacket, else the outfit, else the top), which each copy wears in its own colour, and that applies to every copy of that character, whoever launched it. The oldest agent wearing it is always the one drawn as designed.

## 3. Add the entry

Each entry is `{ "agent", "name", "character" }`. `name` is what the roster card and the agent cards show (at most 40 characters; when left out, the agent's own name). Add it without touching the rest of the file:

```sh
python3 - <<'EOF'
import json, os
path = os.path.expanduser('~/.pixel-agents/config.json')
config = json.load(open(path))
entry = {"agent": "mosy-orchestration:project-manager", "name": "Project manager", "character": "Suit"}
agents = [a for a in config.get("agents", []) if a.get("agent") != entry["agent"]]
config["agents"] = agents + [entry]
tmp = path + ".tmp"
json.dump(config, open(tmp, "w"), indent=2)
os.replace(tmp, path)
EOF
```

The list keeps its order in the roster. Rules the office applies (`core/src/roleAgents.ts`): an `agent` must start with a letter or digit and hold only letters, digits and `_ . : @ -` (it becomes a command-line argument); an entry without a `character` is dropped; when two entries name the same agent, the first wins.

The office rewrites `config.json` in its own form whenever it saves: entries it rejected are gone after that, and `name` is filled in. Keep a copy if you are experimenting.

## 4. Load it

The list is read each time an office connects: reload the office page. No restart needed.

Check it worked:

- The roster (the arrow beside **+**) shows the role's card first; its tooltip reads `<name> · claude --agent <agent>`.
- Launching it and sending a first message makes its card read `<name> · <session title>`. Before the first message the CLI has written no transcript, so the card reads `Agent <n>` until then.

A session of a role started outside the office (`agent bg`, `claude --agent <agent>` in a terminal, a session opened from a remote host) wears the role's character too, as a copy when another agent of the role is already there, once its transcript says which agent it runs as. A character put on with Wear, picked on launch or given by a Directory is never changed, and agents already in the office keep the look they have (MOS-1073).

## Removing or changing one

Edit or delete the entry the same way and reload the page. Agents already running keep the role they were launched with; a resumed session keeps its own agent too (the office never passes `--agent` on a resume).

## Limits

- Standalone only: the VS Code panel shows no role cards.
- Launched on a remote host (the roster's host picker), a role needs its agent installed on that host; without it the host's CLI starts the session with no role.
- On the phone the card shows only the face: the role is in its accessible label and in the name over the character.
