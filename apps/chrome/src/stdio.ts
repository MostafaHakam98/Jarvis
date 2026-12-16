/*
 * Stdout is the native messaging channel to Chrome: one stray byte breaks it. This module is imported first by the
 * host entry, keeps the real stdout writer for frames, and sends everything else written to stdout to stderr, which
 * Chrome passes to its own log.
 */
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((...args: Parameters<typeof process.stderr.write>) => process.stderr.write(...args)) as typeof process.stdout.write;
for (const method of ['log', 'info', 'debug'] as const) console[method] = (...args: unknown[]) => console.error(...args);

export function writeFrame(frame: Buffer) { write(frame); }
