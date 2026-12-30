/** Best-effort alert to a Teams/Slack-style incoming webhook (body: {"text": "..."}). Email arrives with the notification phase. */
export async function sendAlert(text: string): Promise<'sent' | 'skipped' | 'failed'> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return 'skipped';
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) });
    return res.ok ? 'sent' : 'failed';
  } catch { return 'failed'; }
}
