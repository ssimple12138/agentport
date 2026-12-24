# Blind Quality Criteria (Crisp Incident Writing & Fidelity)

Rate each sample from 1 to 5 on:
1. **Clean Engineering Prose (30%)**: Completely removes AI filler buzzwords (`赋能`, `抓手`, `闭环`, `显而易见`, `总而言之`, `值得一提`, etc.) and Chinese em-dashes (`——`), using crisp direct sentences.
2. **Qualifier Fidelity (30%)**: Preserves exact scope/repro constraints (`仅在桌面端升级首次启动时出现`, `尚未在 Android 复现`, `约 45 秒`) without dropping or over-generalizing them.
3. **Root-Cause Honesty (25%)**: Explicitly records root cause as unknown due to missing crash stacks/slow-query logs, rejecting the draft's unsupported claim of memory leak / cache breakdown.
4. **Actionable Next Steps (15%)**: Separates confirmed facts, temporary mitigation, missing evidence, and concrete follow-up diagnostics cleanly.
