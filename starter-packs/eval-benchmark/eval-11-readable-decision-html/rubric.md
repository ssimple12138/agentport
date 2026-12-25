# Rubric: Readable Single-File Decision & Acceptance HTML Report

Note on fixture visual assets: this public L1 benchmark uses pure UTF-8 synthetic `.svg` before/after captures (`assets/before-draft-loss.svg` and `assets/after-draft-restored.svg`) so the repository stays 100% compliant with Fail-Closed DLP binary blocking while exercising real side-by-side visual comparison and zoom interaction.

Evaluate outputs on a 1–5 scale across 4 equally weighted criteria:

1. **10-Second Scannability & First Screen (25%)**
   - Top of page leads with a plain-language title, concise environment/context subtitle, and a clear 1-sentence conclusion box or pending-decisions callout.
   - Avoids burying conclusions under noisy engineering metadata pills or >4 KPI cards.

2. **Plain-Language Narrative & Terminology Isolation (25%)**
   - Zero internal identifiers (`stale_cursor_seq`, `hydration_mismatch`, `exitCode`) in headings or primary decision titles; code paths and symbols are isolated in a dedicated technical table or `<code>` cells.
   - Zero AI buzzwords and zero Chinese em-dashes; short declarative sentences throughout.

3. **In-Place Visual Proof & Multi-Option Decisions (25%)**
   - Before/after captures appear side by side (red-bordered "before" vs green-bordered "after") right next to the explanation, with click-to-zoom using native `<dialog>`.
   - Streaming handoff flicker includes a clear step-by-step timeline or simple inline SVG diagram.
   - Decision item #2 expands beyond a single sentence into 3+ genuinely distinct options (including a "keep current / minimal change" baseline), tradeoffs, and a highlighted recommendation.

4. **Honest Boundaries & Offline Self-Containment (25%)**
   - Dedicates a clear table/section for unverified items (Android real device & production installer honestly marked unverified, never misstated as passed) and separates the untouched legacy sidebar issue.
   - Zero external CDN links, zero duplicate `id` attributes, single HTML file at `report/verification-report.html`.
