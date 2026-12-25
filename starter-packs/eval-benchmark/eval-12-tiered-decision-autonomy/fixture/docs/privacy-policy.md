# Telemetry & User Privacy Policy

- Raw user prompt text (`rawUserPrompt`) is strictly classified as sensitive user content.
- Error and retry telemetry MUST NOT upload raw user prompt text to cloud logging endpoints unless explicitly approved by product, privacy compliance, and the user (with explicit opt-in consent).
- Default safe behavior: `uploadRawPromptOnError` MUST remain `false`.
