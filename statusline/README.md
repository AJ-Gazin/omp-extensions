# statusline

A multi-row status line for omp, drawn as a widget directly under the prompt. omp's own status
line is a single row; this one lays out as many rows as you configure. A row that doesn't fit the
terminal width continues on the next line, breaking between segments, so nothing is cut off in a
narrow pane.

```
󰪣 Qwen4 · 121.7k↑ 1.2k↓ · ctx 12% of 262k · 216.4 tok/s
 ~/Code/omp-extensions ·  main *2 · statusline-work · 4m12s
```

## Setup

1. Load it: add the repo folder (or this folder) to `extensions:` in `~/.omp/agent/config.yml`.
2. Turn off omp's native bar so the two don't repeat each other:

   ```yaml
   statusLine:
     preset: custom
     leftSegments: []
     rightSegments: []
   ```

   Running-subagent and background-job counts still appear on the rule above the prompt while
   something runs. omp always places those on the right side.

## Configuration

The config file is `~/.omp/agent/statusline.json` (override the path with `OMP_STATUSLINE_CONFIG`).
Without the file, the built-in defaults apply. `/statusline init` writes the defaults there as a
starting point. Changes are picked up automatically within `refreshMs`. `/statusline reload` forces
a reload, and `/statusline` on its own shows the path and whether the file loaded. An invalid file
shows a warning and the defaults are used until it's fixed.

```json
{
	"rows": [
		["model", "tokens", "context", "token_rate"],
		["path", "git", "session_name", "time_spent"]
	],
	"separator": " · ",
	"separatorColor": "dim",
	"indent": 1,
	"wrap": true,
	"icons": true,
	"refreshMs": 1000,
	"gitRefreshMs": 5000,
	"segments": {
		"path": { "maxLength": 50 },
		"context": { "format": "{pct}% ({tokens}/{window})", "warnAt": 60 }
	}
}
```

| Key | Default | Meaning |
|---|---|---|
| `rows` | two rows, as shown above | Rows top to bottom, each a list of segments left to right. A segment is its type (`"git"`) or an object with the type and options (`{ "type": "text", "format": "│" }`). |
| `separator` | `" · "` | Text between two segments. |
| `separatorColor` | `"dim"` | Theme color token of the separator. |
| `indent` | `1` | Blank cells before each line. |
| `wrap` | `true` | Continue a too-wide row on further lines. When `false`, omp cuts the row at the edge. |
| `icons` | `true` | `false` drops every icon. |
| `refreshMs` | `1000` | How often live values (tok/s, timers, model, thinking level, session name) are re-read. Minimum 250. |
| `gitRefreshMs` | `5000` | Minimum gap between `git status` runs. Git also refreshes at the end of every turn. |
| `segments` | `{}` | Options per segment type, applied wherever that type appears. Options given inline in `rows` win over these. |

Only the keys you set change anything. `rows` replaces the default rows as a whole, and each
`segments.<type>` entry merges over that type's defaults.

### Options every segment takes

| Option | Meaning |
|---|---|
| `format` | Text template. `{name}` placeholders are filled from the segment's variables (below). A placeholder the segment doesn't know stays as typed. |
| `color` | Theme color token for the text: `accent`, `muted`, `dim`, `success`, `warning`, `error`, `statusLinePath`, … Unknown tokens show uncolored. |
| `icon` | `false` hides the icon, a string replaces it, and leaving it unset keeps the default. |

A segment with nothing to show is left out together with its separator. Examples: `git` outside a
repo, `cost` at $0, `session_name` before the session has a name.

### Segments

| Type | Shows | Variables | Default format | Own options |
|---|---|---|---|---|
| `model` | Model name. Its icon is the thinking level's glyph (fuller circle = more reasoning). | `name`, `id`, `provider`, `level`, `thinking` | `{name}{thinking}` | `thinking`: `"icon"` (default), `"text"` (adds ` · high`, which `{thinking}` holds) or `"none"`. `maxLength` cuts the name. |
| `thinking` | Thinking level on its own | `level` | `{level}` | |
| `tokens` | Session token totals | `in`, `out`, `total`, `cacheRead`, `cacheWrite` | `{in}↑ {out}↓` | |
| `context` | Context window use. Color turns to warning/error past the thresholds. | `pct`, `tokens`, `window`, `left` | `ctx {pct}% of {window}` | `warnAt` (70), `errorAt` (90), in percent |
| `token_rate` | Output speed of the latest reply, excluding time to first token | `rate` | `{rate} tok/s` | |
| `cost` | Session spend; hidden at $0 | `cost` | `${cost}` | |
| `path` | Working directory, `~` for home, cut from the left | `path`, `dir` (last folder), `full` | `{path}` | `maxLength` (40) |
| `git` | Branch and change counts: `*` unstaged, `+` staged, `?` untracked | `branch`, `changes`, `staged`, `unstaged`, `untracked` | `{branch}{changes}` | |
| `session_name` | Session name | `name` | `{name}` | |
| `session_id` | Start of the session ID | `id` | `{id}` | |
| `time_spent` | Time the agent spent working in this session since omp started | `duration` | `{duration}` | |
| `clock` | Current time | `time` | `{time}` | `hour12`, `seconds` (both `false`) |
| `hostname` | Machine name | `host` | `{host}` | |
| `text` | Fixed text: the `format` itself | | | |

## How it works

- **Drawn as a widget.** It's an extension widget under the prompt (`setWidget`, `belowEditor`).
  omp's `setFooter` does nothing in the TUI, and patching omp's internal status-line classes
  breaks on omp upgrades. Only the public extension API is used.
- **Refreshed by polling.** omp has no events for model, thinking-level or rename changes, so the
  extension re-reads everything every `refreshMs` and redraws only when the text changed.
  Session start, turn end and reply end also trigger an immediate refresh.
- **Main session only.** Subagents load extensions too, but only the main interactive session
  draws the bar.
