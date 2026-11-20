/**
 * The environment for provider CLIs and their tools: everything Jarvis inherited except its own JARVIS_* settings,
 * which hold the Telegram bot token and SMTP credentials on a server executor. Agents never need them.
 */
export function childEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^JARVIS_/i.test(key))), ...extra };
}
