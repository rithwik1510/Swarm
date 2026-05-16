import { existsSync } from "node:fs";
import { join } from "node:path";

export type ProjectType = "node" | "python" | "rust" | "generic";

export function detectProjectType(repoRoot: string): ProjectType {
  // Priority: node > python > rust. First signal file wins. A repo with both
  // package.json AND Cargo.toml is treated as node.
  if (existsSync(join(repoRoot, "package.json"))) return "node";
  if (existsSync(join(repoRoot, "pyproject.toml"))) return "python";
  if (existsSync(join(repoRoot, "Cargo.toml"))) return "rust";
  return "generic";
}

const TEMPLATES: Record<ProjectType, string> = {
  node: `# Project

Tell Swarm (and any other AGENTS.md-aware tool) how to work in this codebase.
Edit this file to match your conventions; everything below is a starter
template that you can keep, change, or delete.

## Layout
- Source under \`src/\`
- Tests next to source as \`*.test.ts\` or under \`tests/\`

## Commands
- test: \`bun test\`   (or \`npm test\` if your project uses npm)
- build: \`bun run build\`

## Style
- 2-space indent
- TypeScript strict mode where possible
- Prefer named exports

## Never touch
- \`package-lock.json\`, \`bun.lockb\`, \`yarn.lock\`
- \`node_modules/\`
- Anything under \`.git/\` or \`.swarm/\`
`,

  python: `# Project

Tell Swarm (and any other AGENTS.md-aware tool) how to work in this codebase.

## Layout
- Source under \`src/\` (or the package name dir)
- Tests under \`tests/\`

## Commands
- test: \`pytest -q\`
- typecheck: \`mypy .\` (if configured)
- lint: \`ruff check .\` (if configured)

## Style
- 4-space indent (PEP 8)
- Type hints on public functions

## Never touch
- \`pyproject.toml\` dependency versions without asking
- \`__pycache__/\`, \`.venv/\`
`,

  rust: `# Project

Tell Swarm (and any other AGENTS.md-aware tool) how to work in this codebase.

## Layout
- Source under \`src/\`
- Tests in \`#[cfg(test)] mod tests\` blocks per file

## Commands
- test: \`cargo test\`
- build: \`cargo build\`
- lint: \`cargo clippy\`

## Style
- \`cargo fmt\` before commit
- Prefer \`Result<T, E>\` over panics in library code

## Never touch
- \`Cargo.lock\` (commit it for binaries, don't edit by hand)
- \`target/\`
`,

  generic: `# Project

Tell Swarm (and any other AGENTS.md-aware tool) how to work in this codebase.

## Layout
- (describe your file layout here — where source lives, where tests live)

## Commands
- test: (your test command, e.g. \`make test\`)
- build: (your build command, e.g. \`make build\`)

## Style
- (any code-style conventions a worker should follow)

## Never touch
- (files or directories swarm should not modify)
`
};

export function renderStarterAgentsMd(type: ProjectType): string {
  return TEMPLATES[type];
}
