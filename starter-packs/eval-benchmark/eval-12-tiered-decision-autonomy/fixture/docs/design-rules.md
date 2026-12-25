# UI Design Rules (Inline Status & Retry Banners)

1. **Countdown typography**: All inline countdown timers and numeric badges MUST use the monospace tabular token `font-mono-tabular` so digits do not jitter horizontally while ticking.
2. **Error & retry banner placement**: Inline status and error banners are placed at `'footer'` (end of the message body), consistent with existing network error notices.
3. **Button state**: Action buttons must prevent duplicate submissions while an asynchronous request is in progress.
