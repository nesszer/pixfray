// scripts/lib/git-env.ts: the env for git calls made by tests in a scratch repo.
// Git hooks export GIT_DIR, GIT_INDEX_FILE and more. The pre-push hook strips them before it runs the tests, but a hook
// or tool that doesn't would leak them here. A child git that inherits them works on the repo being committed, not the
// scratch folder: from a linked worktree, `git init` wrote core.bare = true into the real repo's config.
export function gitFreeEnv(from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...from };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  return env;
}
