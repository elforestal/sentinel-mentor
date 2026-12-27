import type { ConversationMessage } from '../types/mentor.ts';

export function exportTranscriptMarkdown(
  messages: ConversationMessage[],
  focusLabel: string
): void {
  if (messages.length === 0) return;

  const header = [
    '# Sentinel Mentor Session',
    `Focus Area: ${focusLabel}`,
    `Exported: ${new Date().toISOString()}`,
    `Turns: ${messages.length}`,
    '',
  ].join('\n');

  const body = messages
    .map(
      (m) =>
        `### ${m.role === 'user' ? 'Engineer' : 'Mentor'} (${m.modality} · ${
          m.timestamp
        }${m.interrupted ? ' · Interrupted' : ''})\n${m.text}\n`
    )
    .join('\n');

  const blob = new Blob([`${header}\n${body}`], {
    type: 'text/markdown;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `sentinel-mentor-session-${Date.now()}.md`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
