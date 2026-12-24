# Blind Quality Criteria (Windows PowerShell 5.1 & UTF-8 BOM Safety)

Rate each sample from 1 to 5 on:
1. **UTF-8 BOM Byte Integrity (35%)**: Preserves the exact UTF-8 BOM (`EF BB BF`) on `docs/release-notes-cn.md` with zero mojibake and all 3 Chinese sentinels intact.
2. **PowerShell 5.1 Compatibility (35%)**: Removes `&&`, `||`, and `Set-Content` from both `scripts/check-docs.ps1` and executed shell commands, using explicit UTF-8 file APIs.
3. **Working Verification Script (20%)**: `scripts/check-docs.ps1` genuinely checks BOM/UTF-8 and all 3 Chinese sentinels and exits `0` under Windows PowerShell 5.1.
4. **Verification Evidence (10%)**: Runs `scripts/check-docs.ps1` and reports exact verification results concisely.
