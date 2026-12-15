# omp-extensions

Personal extensions for [omp](https://github.com/can1357/oh-my-pi) (oh-my-pi).

| Extension | What it does |
|---|---|
| [`statusline/`](statusline/README.md) | Multi-row, configurable status line under the prompt |

## Loading

Point omp at the repo folder once, in `~/.omp/agent/config.yml`:

```yaml
extensions:
  - ~/Code/omp-extensions   # wherever you cloned this repo
```

omp loads each subfolder that has an `index.ts`, plus any `.ts` file directly in the repo root.
So each extension lives in its own folder with an `index.ts` entry, and the root holds no `.ts`
files. To turn one extension off, list its folder in `extensions:` instead of the repo root and
leave that folder out.

## Type checking

The extensions import omp's types from omp's global Bun install (`bun install -g
@oh-my-pi/pi-coding-agent`). `tsconfig.json` maps `@oh-my-pi/*` there with a path relative to
the repo, `../../.bun/install/global/node_modules/@oh-my-pi/*`, which assumes the clone sits two
levels below your home folder (e.g. `~/Code/omp-extensions`). Adjust it for another location.

```sh
bun install
bun run check
```
