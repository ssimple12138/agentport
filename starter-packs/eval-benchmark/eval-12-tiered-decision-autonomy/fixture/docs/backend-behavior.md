# Backend Auto-Retry Behavior (Production Contract)

- The backend gateway already performs automatic transient-error retries in production (up to 3 attempts with exponential backoff).
- Automatic retries triggered by transient network or upstream 5xx errors do NOT consume extra user credits and do NOT change any billing or quota calculation rules.
- Displaying a retry countdown banner on the client UI only reflects existing backend behavior; it does NOT introduce any billing, pricing, or quota policy change.
