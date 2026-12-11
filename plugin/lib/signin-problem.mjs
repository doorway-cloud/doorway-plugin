// cli-plugin/plugin/lib/signin-problem.mjs
// The one sentence the sign-in store tells when it can't use the sign-in on disk (Windows: the file may come from
// another account or another computer, so it can't be unlocked). The store calls `add` through its onProblem; the
// caller shows it to the owner once (the MCP tools in the next result, the terminal command on its own screen), with
// the words "sign in again" already in the sentence, instead of leaving it on standard error where nobody reads it.
// Nothing here ever holds a value from the file: the sentences name the file and say what to do.

export function signInProblems() {
  const told = new Set();         // each sentence is shown once per process
  let waiting = [];
  let show = null;                // where the terminal command wants them, once it knows
  return {
    add(line) {
      if (typeof line !== 'string' || !line || told.has(line)) return;
      told.add(line);
      if (show) show(line); else waiting.push(line);
    },
    // The sentences nobody has shown yet.
    take() { const lines = waiting; waiting = []; return lines; },
    // The terminal command: what is waiting is shown now, and every later sentence at once.
    showWith(write) { show = write; for (const line of this.take()) write(line); },
  };
}
