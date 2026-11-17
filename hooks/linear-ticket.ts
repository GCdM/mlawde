// UserPromptSubmit: a prompt naming a Linear ticket gets the start-of-work rule injected,
// since agents told "do BDG-123" go straight to code without loading the linear skill.
export function tickets(prompt: string): string[] {
  const ids = prompt.match(/\bBDG-\d+\b/gi) ?? [];
  const urls = [...prompt.matchAll(/linear\.app\/[^\s\/]+\/issue\/([A-Z]+-\d+)/gi)].map((m) => m[1]);
  return [...new Set([...ids, ...urls].map((t) => t.toUpperCase()))];
}

if (import.meta.main) {
  const { prompt } = JSON.parse(await Bun.stdin.text());
  const found = tickets(String(prompt ?? ""));
  if (found.length) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: `This prompt references Linear ticket ${found.join(", ")}. Load the linear skill. If you work on it, first assign it to "me" and set it to In Progress, before reading or writing code.`,
      },
    }));
  }
}
